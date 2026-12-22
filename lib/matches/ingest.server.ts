import "server-only";

import { getD1 } from "../../db";
import { COMPETITIONS } from "./catalog";
import { baseTeamKey, canonicalTeamKey, scopedTeamKey } from "./normalize";
import {
  fixturesDescribeSameMatch,
  isFixtureDeduplicationCandidate,
} from "./reconcile";
import type { MatchIdentity } from "./reconcile";
import { controlledChineseTeamName } from "./team-names";
import {
  canonicalIngestResults,
  canonicalIngestTags,
  deriveIngestPayloadDigest,
  deriveSettlementPayloadDigest,
} from "./quota-contract";
import {
  DEFAULT_LEASE_TTL_MS,
  inspectIngestRunReplay,
  prepareQuotaSettlement,
} from "./quota.server";
import type {
  QuotaSettlementBatchPlan,
  QuotaSettlementResult,
} from "./quota.server";
import type { QuotaGovernanceSettings } from "./quota-config";
import type {
  FixtureProvider,
  FixtureStatus,
  MatchSyncPayload,
  NormalizedFixture,
  NormalizedTeam,
} from "./types";

type TeamRow = {
  team_id: string;
  canonical_key: string;
  name: string;
  name_zh: string | null;
  logo_url: string | null;
  api_football_id: string | null;
  football_data_id: string | null;
  translation_status: "verified" | "missing";
};

type FixtureRow = {
  fixture_id: string;
  api_football_fixture_id: string | null;
  football_data_match_id: string | null;
  competition_id: string;
  home_team_id: string;
  away_team_id: string;
  kickoff_at: string;
  status: FixtureStatus;
  round: string | null;
  primary_provider: FixtureProvider;
  provider_updated_at: string | null;
  last_synced_at: string;
  updated_at: string;
};

/**
 * Ingest refusals carry the quota error code so the route can answer 400/409/
 * 404/500 without guessing from a message. The code is never derived from the
 * caller's payload; it comes from the Ledger or from the governance check.
 */
export class MatchIngestError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "MatchIngestError";
    this.code = code;
    this.status = status;
  }
}

export type IngestMatchSyncOptions = {
  /** Deployment settings; absent/disabled keeps the historical contract. */
  governance?: QuotaGovernanceSettings;
  /** Live trusted clock for settlement (tests inject a fake clock). */
  now?: () => string;
};

type BatchGuard = () => D1PreparedStatement;

type IngestRunLease = {
  leaseName: string;
  ownerToken: string;
  acquiredAt: string;
  expiresAt: string;
  /**
   * P1-03: a controlled failure after at least one committed head chunk keeps
   * the row as a durable run-id/digest binding. The row is expired (no live
   * owner) so the same digest can resume immediately, while another digest is
   * rejected. A successful run clears this flag and deletes the row.
   */
  keepOnFailure?: boolean;
};

type RunLeaseRow = {
  owner_token: string;
  acquired_at: string;
  expires_at: string;
};

/**
 * P1-01/P1-03: a per-run fence in the existing `pipeline_leases` table. The
 * lease name is scoped to one run id and the owner token is the whole-payload
 * digest, so two different payloads under one run id can never both write
 * fixture chunks. `acquired_at` is the fencing epoch returned by the atomic
 * acquire and is checked on every batch.
 *
 * An expired row is a durable binding, not a free slot: only the same digest
 * may take it over. A different digest is a conflict even after the owner
 * crashed or its lease lapsed, because the run may already have committed a
 * fixture chunk.
 */
const RUN_LEASE_PREFIX = "matches-ingest-run:";
const RUN_LEASE_WAIT_MS = 10_000;
const RUN_LEASE_POLL_MS = 10;
const RUN_LEASE_RETIRED_AT = "1970-01-01T00:00:00.000Z";

function runLeaseName(runId: string): string {
  return `${RUN_LEASE_PREFIX}${runId}`;
}

function runLeaseNow(options: IngestMatchSyncOptions): string {
  return options.now?.() ?? new Date().toISOString();
}

function addLeaseMilliseconds(instant: string, milliseconds: number): string {
  return new Date(Date.parse(instant) + milliseconds).toISOString();
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function runConflictError() {
  return new MatchIngestError(
    "run_conflict",
    409,
    "the run id already belongs to a different payload",
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

async function acquireRunLeaseRow(
  database: D1Database,
  leaseName: string,
  ownerToken: string,
  now: string,
): Promise<IngestRunLease | null> {
  const expiresAt = addLeaseMilliseconds(now, DEFAULT_LEASE_TTL_MS);
  const row = await database.prepare(`
    INSERT INTO pipeline_leases (lease_name, owner_token, acquired_at, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(lease_name) DO UPDATE SET
      owner_token = excluded.owner_token,
      acquired_at = strftime(
        '%Y-%m-%dT%H:%M:%fZ',
        max(julianday(excluded.acquired_at), julianday(pipeline_leases.acquired_at) + 0.001 / 86400.0)
      ),
      expires_at = strftime(
        '%Y-%m-%dT%H:%M:%fZ',
        max(julianday(excluded.acquired_at), julianday(pipeline_leases.acquired_at) + 0.001 / 86400.0)
          + ? / 86400000.0
      )
    WHERE pipeline_leases.expires_at <= ?
      AND pipeline_leases.owner_token = excluded.owner_token
    RETURNING owner_token, acquired_at, expires_at
  `).bind(
    leaseName,
    ownerToken,
    now,
    expiresAt,
    DEFAULT_LEASE_TTL_MS,
    now,
  ).first<RunLeaseRow>();
  if (!row || row.owner_token !== ownerToken) return null;
  return {
    leaseName,
    ownerToken: row.owner_token,
    acquiredAt: row.acquired_at,
    expiresAt: row.expires_at,
  };
}

async function releaseRunLease(
  database: D1Database,
  lease: IngestRunLease,
): Promise<void> {
  await database.prepare(`
    DELETE FROM pipeline_leases
    WHERE lease_name = ? AND owner_token = ? AND acquired_at = ?
  `).bind(lease.leaseName, lease.ownerToken, lease.acquiredAt).run();
}

/**
 * P1-03: stop this attempt from writing again but keep the run-id/digest row
 * as evidence that a fixture chunk may already be committed. The guarded
 * owner/epoch predicate means a successor that already took over (or finished
 * and deleted the row) is never touched.
 */
async function retireRunLeaseBinding(
  database: D1Database,
  lease: IngestRunLease,
): Promise<void> {
  await database.prepare(`
    UPDATE pipeline_leases
    SET expires_at = ?
    WHERE lease_name = ? AND owner_token = ? AND acquired_at = ?
  `).bind(
    RUN_LEASE_RETIRED_AT,
    lease.leaseName,
    lease.ownerToken,
    lease.acquiredAt,
  ).run();
}

function runLeaseAssertionStatement(
  database: D1Database,
  lease: IngestRunLease,
  now: string,
): D1PreparedStatement {
  return database.prepare(`
    INSERT INTO quota_ledger_assertions (id)
    SELECT 1
    WHERE NOT EXISTS (
      SELECT 1 FROM pipeline_leases
      WHERE lease_name = ? AND owner_token = ? AND acquired_at = ?
        AND expires_at > ?
    )
  `).bind(lease.leaseName, lease.ownerToken, lease.acquiredAt, now);
}

async function runLeaseStillOwned(
  database: D1Database,
  lease: IngestRunLease,
  now: string,
): Promise<boolean> {
  const row = await database.prepare(`
    SELECT 1 AS ok FROM pipeline_leases
    WHERE lease_name = ? AND owner_token = ? AND acquired_at = ?
      AND expires_at > ?
  `).bind(lease.leaseName, lease.ownerToken, lease.acquiredAt, now).first<{ ok: number }>();
  return row != null;
}

function isAssertionFailure(error: unknown): boolean {
  return /quota_ledger_assertions/.test(errorMessage(error));
}

function providerKey(provider: FixtureProvider, providerId: string) {
  return `${provider}:${providerId}`;
}

function fixturePairKey(competitionId: string, homeTeamId: string, awayTeamId: string) {
  return `${competitionId}:${homeTeamId}:${awayTeamId}`;
}

/**
 * Write fixture chunks first, then the bookkeeping/settlement tail as **one**
 * guarded `db.batch()`. The chunk size subtracts the whole reserved tail from
 * the 75-statement window, so the final transaction can never be split and the
 * run row, competition state and ledger envelopes commit or roll back together
 * (G-07). Fixture rows in earlier chunks stay outside the guarantee, as
 * documented (the existing 1A-5 behaviour).
 */
function assertTailFits(tail: number) {
  if (tail > 75) {
    throw new MatchIngestError(
      "quota_store_unavailable",
      500,
      "the guarded settlement tail exceeds one D1 batch",
    );
  }
}

async function runBatches(
  database: D1Database,
  statements: D1PreparedStatement[],
  guard?: BatchGuard,
  onCommit?: () => void,
) {
  const guardCount = guard ? 1 : 0;
  const chunkSize = 75 - guardCount;
  for (let index = 0; index < statements.length; index += chunkSize) {
    const batch = statements.slice(index, index + chunkSize);
    await database.batch(guard ? [guard(), ...batch] : batch);
    onCommit?.();
  }
}

/**
 * Reserve the whole tail for the final `db.batch()` so the run row,
 * `competition_sync_state` and every settlement envelope commit or roll back
 * together. Earlier fixture chunks remain outside the atomic guarantee.
 *
 * A per-run ownership assertion (when governed) occupies one slot in every
 * head chunk and in the final batch, so a submission that lost its lease rolls
 * back instead of writing before the guarded tail notices a conflict.
 */
async function runBatchesWithTail(
  database: D1Database,
  head: D1PreparedStatement[],
  tail: D1PreparedStatement[],
  guard?: BatchGuard,
  onCommit?: () => void,
): Promise<{
  finalResults: D1Result<Record<string, unknown>>[];
  tailOffset: number;
}> {
  const guardCount = guard ? 1 : 0;
  assertTailFits(tail.length + guardCount);
  if (tail.length === 0) {
    await runBatches(database, head, guard, onCommit);
    return { finalResults: [], tailOffset: 0 };
  }
  if (head.length === 0) {
    const finalResults = await database.batch(guard ? [guard(), ...tail] : tail);
    onCommit?.();
    return { finalResults, tailOffset: guardCount };
  }
  const chunk = 75 - tail.length - guardCount;
  if (chunk <= 0) {
    throw new MatchIngestError(
      "quota_store_unavailable",
      500,
      "the guarded settlement tail leaves no room for the bookkeeping rows",
    );
  }
  let index = 0;
  while (head.length - index > chunk) {
    const batch = head.slice(index, index + chunk);
    await database.batch(guard ? [guard(), ...batch] : batch);
    onCommit?.();
    index += chunk;
  }
  const remainingHead = head.slice(index);
  const finalBatch = [...remainingHead, ...tail];
  const finalResults = await database.batch(
    guard ? [guard(), ...finalBatch] : finalBatch,
  );
  onCommit?.();
  return { finalResults, tailOffset: remainingHead.length + guardCount };
}

function isSettlementError(error: unknown): boolean {
  const message = error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "";
  return /quota_ledger_assertions|quota_reservations_apply_settlement|quota_reservations/.test(
    message,
  );
}

type CompetitionStatus = "succeeded" | "partial" | "failed";

function summarizePayload(payload: MatchSyncPayload) {
  // A competition only counts as fully succeeded when every supported provider
  // result for it succeeded. World Cup qualifying fans out into seven league
  // requests: one success plus six failures is `partial`, not `succeeded`.
  // The whole-payload digest treats result order as non-semantic, so every
  // derived write (errors, truncation, sync state) iterates the same canonical
  // order rather than the caller's order.
  const orderedResults = canonicalIngestResults(payload.results);
  const supportedResultsByCompetition = new Map<string, typeof payload.results>();
  for (const result of orderedResults) {
    if (!result.supported) continue;
    supportedResultsByCompetition.set(result.competitionId, [
      ...(supportedResultsByCompetition.get(result.competitionId) ?? []),
      result,
    ]);
  }
  const competitionStatuses = COMPETITIONS.map((competition) => {
    const results = supportedResultsByCompetition.get(competition.id) ?? [];
    if (results.length === 0) return "failed" as const;
    const succeeded = results.filter((result) => result.success).length;
    if (succeeded === results.length) return "succeeded" as const;
    return succeeded > 0 ? "partial" as const : "failed" as const;
  });
  const reasonByCompetition = new Map<string, string>();
  for (const competition of COMPETITIONS) {
    const results = supportedResultsByCompetition.get(competition.id) ?? [];
    if (
      results.length > 0 &&
      results.every((result) => result.success) &&
      results.some((result) => result.errorClass === "no_required_seasons")
    ) {
      // §10: a disjoint season is a legal empty success, but the reason is
      // still recorded so "we fetched nothing" is distinguishable from
      // "the provider answered". Baseline payloads never set this.
      reasonByCompetition.set(competition.id, "no_required_seasons");
    }
  }
  const competitionSucceeded = competitionStatuses.filter(
    (item) => item === "succeeded",
  ).length;
  const competitionPartial = competitionStatuses.filter(
    (item) => item === "partial",
  ).length;
  const competitionFailed = competitionStatuses.filter(
    (item) => item === "failed",
  ).length;
  const competitionStatusById = new Map<string, CompetitionStatus>(
    COMPETITIONS.map((competition, index) => [
      competition.id,
      competitionStatuses[index],
    ]),
  );
  // The schema has only succeeded/failed counters, so competitions_failed
  // records every competition that did not fully succeed (partial + failed).
  const competitionNotSucceeded = competitionPartial + competitionFailed;
  const status = competitionSucceeded === COMPETITIONS.length
    ? "succeeded"
    : competitionSucceeded + competitionPartial > 0
      ? "partial"
      : "failed";
  const errors = orderedResults
    .filter((result) => result.supported && !result.success)
    .map((result) => `${result.competitionId}:${result.provider}:${result.errorClass ?? "unknown"}`)
    .slice(0, 30);
  const errorsByCompetition = new Map<string, string[]>();
  for (const result of orderedResults) {
    if (!result.supported || result.success) continue;
    errorsByCompetition.set(result.competitionId, [
      ...(errorsByCompetition.get(result.competitionId) ?? []),
      `${result.competitionId}:${result.provider}:${result.errorClass ?? "unknown"}`,
    ]);
  }
  return {
    supportedResultsByCompetition,
    competitionStatusById,
    competitionSucceeded,
    competitionPartial,
    competitionNotSucceeded,
    status,
    errors,
    errorsByCompetition,
    reasonByCompetition,
    fixturesReceived: orderedResults
      .filter((result) => result.supported && result.success)
      .reduce((total, result) => total + result.fixtures.length, 0),
  };
}

async function selectMissingTeamNames(database: D1Database): Promise<string[]> {
  const rows = (await database.prepare(`
    SELECT name FROM teams WHERE translation_status = 'missing' ORDER BY name LIMIT 500
  `).all<{ name: string }>()).results ?? [];
  return rows.map((row) => row.name);
}

/**
 * G-02 replay: the same `runId` and canonical digest must return the original
 * summary without writing fixtures, a run row or a counter. The summary is
 * recomputed from the same canonical payload (the digest matched), while the
 * missing-name list reflects the current database.
 */
async function replaySummary(
  database: D1Database,
  payload: MatchSyncPayload,
  runId: string,
) {
  const summary = summarizePayload(payload);
  const missingTeamNames = await selectMissingTeamNames(database);
  return {
    runId,
    status: summary.status,
    competitionsSucceeded: summary.competitionSucceeded,
    competitionsPartial: summary.competitionPartial,
    competitionsFailed: summary.competitionNotSucceeded,
    fixturesReceived: summary.fixturesReceived,
    missingTeamNames,
    replayed: true,
  };
}

export async function ingestMatchSync(
  payload: MatchSyncPayload,
  options: IngestMatchSyncOptions = {},
) {
  const database = await getD1();
  const leaseRef: { current: IngestRunLease | null } = { current: null };
  try {
    return await ingestMatchSyncWithLease(database, payload, options, (lease) => {
      leaseRef.current = lease;
    });
  } finally {
    const runLease = leaseRef.current;
    if (runLease) {
      if (runLease.keepOnFailure) {
        await retireRunLeaseBinding(database, runLease);
      } else {
        await releaseRunLease(database, runLease);
      }
    }
  }
}

async function ingestMatchSyncWithLease(
  database: D1Database,
  payload: MatchSyncPayload,
  options: IngestMatchSyncOptions,
  setRunLease: (lease: IngestRunLease) => void,
) {
  // Fixture and run timestamps keep using the canonical payload instant; the
  // ledger settlement uses a live clock read immediately before the final batch
  // (G-06), never the payload.
  const now = payload.completedAt;
  const runId = payload.runId ?? `fixture_sync_${crypto.randomUUID()}`;
  const statements: D1PreparedStatement[] = [];
  let runLease: IngestRunLease | null = null;

  // `runPayloadDigest` pins the WHOLE payload and is stored on the run row
  // (candidate 0007). `settlementPayloadDigest` pins the canonical quota
  // envelope set for the reservation rows; the two are deliberately distinct.
  let runPayloadDigest: string | null = null;
  let settlementPayloadDigest: string | null = null;
  // Check whether the run id is already committed under this exact
  // whole-payload digest. A settled envelope is not proof that the business
  // payload matches, so every replay answer must go through this check.
  const inspectRunReplay = async (): Promise<"replay" | "conflict" | "none"> => {
    if (!runPayloadDigest || !payload.runId) return "none";
    try {
      return await inspectIngestRunReplay({
        runId,
        payloadDigest: runPayloadDigest,
        envelopes: payload.quota ?? [],
        database,
      });
    } catch {
      throw new MatchIngestError(
        "quota_store_unavailable",
        500,
        "the quota replay check failed",
      );
    }
  };
  const inspectRunReplayForCatch = async (): Promise<"replay" | "conflict" | "none"> => {
    try {
      return await inspectRunReplay();
    } catch {
      return "none";
    }
  };
  const governed = options.governance?.enabled === true;
  if (governed) {
    if (options.governance?.error) {
      throw new MatchIngestError(options.governance.error, 400, "quota governance is misconfigured");
    }
    // G-02: once governance is enabled, a payload that contains API-Football
    // activity must carry the stable run id and a non-empty envelope array.
    // A football-data-only run spends no governed API-Football unit and is the
    // one legitimate payload with no envelope (§7.5 rule 8 / §11.1).
    const hasApiFootballActivity =
      payload.requestCounts.apiFootball > 0 ||
      payload.results.some((result) => result.provider === "api_football");
    if (hasApiFootballActivity) {
      if (!payload.runId || !payload.quota || payload.quota.length === 0) {
        throw new MatchIngestError("quota_required", 400, "a quota envelope array is required");
      }
    } else if (payload.quota && payload.quota.length > 0 && !payload.runId) {
      throw new MatchIngestError("quota_required", 400, "a quota payload requires a run id");
    }

    // P0: Ingest derives the whole-payload digest itself from the normalized
    // payload it is about to apply. Every business field is covered, including
    // both provider paths and the football-data-only run without envelopes.
    runPayloadDigest = await deriveIngestPayloadDigest({
      runId,
      startedAt: payload.startedAt,
      completedAt: payload.completedAt,
      windowFrom: payload.windowFrom,
      windowTo: payload.windowTo,
      requestCounts: payload.requestCounts,
      results: payload.results,
      quota: payload.quota ?? null,
      tags: payload.tags ?? null,
    });
    if (payload.quota && payload.quota.length > 0) {
      // G-05: Ingest derives the canonical settlement digest itself. A
      // caller-supplied value is never trusted as proof of payload identity.
      settlementPayloadDigest = await deriveSettlementPayloadDigest({
        runId,
        envelopes: payload.quota,
      });
    }

    // G-02/P0: the lease is released by the original settlement, so a
    // lost-response retry must be recognised before `settleQuota` answers
    // `lease_lost`. Only a run row committed with exactly this whole-payload
    // digest (and, when governed quota envelopes exist, with every recorded
    // envelope reproducing its settlement) is a replay; anything else under
    // the same runId is a conflict and writes nothing. A historical row with
    // `payload_digest IS NULL` is never a replay and is never backfilled.
    if (payload.runId) {
      const replayState = await inspectRunReplay();
      if (replayState === "replay") {
        return replaySummary(database, payload, runId);
      }
      if (replayState === "conflict") {
        throw runConflictError();
      }
    }

    if (payload.runId) {
      if (!runPayloadDigest) {
        throw new MatchIngestError(
          "quota_store_unavailable",
          500,
          "the payload digest is unavailable",
        );
      }
      const runDigest = runPayloadDigest;
      const leaseName = runLeaseName(runId);
      const deadline = Date.now() + RUN_LEASE_WAIT_MS;
      let acquired: IngestRunLease | null = null;
      while (!acquired) {
        // Re-check the whole-payload replay before waiting or taking the
        // fence. A winner that already committed with the same digest is a
        // replay; with another digest it is a conflict.
        const replayState = await inspectRunReplay();
        if (replayState === "replay") {
          return replaySummary(database, payload, runId);
        }
        if (replayState === "conflict") {
          throw runConflictError();
        }

        try {
          acquired = await acquireRunLeaseRow(
            database,
            leaseName,
            runDigest,
            runLeaseNow(options),
          );
        } catch {
          throw new MatchIngestError(
            "quota_store_unavailable",
            500,
            "the run lease could not be acquired",
          );
        }
        if (acquired) break;

        let live: RunLeaseRow | null;
        try {
          live = await database.prepare(`
            SELECT owner_token, acquired_at, expires_at
            FROM pipeline_leases
            WHERE lease_name = ?
          `).bind(leaseName).first<RunLeaseRow>();
        } catch {
          throw new MatchIngestError(
            "quota_store_unavailable",
            500,
            "the run lease could not be inspected",
          );
        }
        const observedNow = runLeaseNow(options);
        if (live && live.expires_at > observedNow) {
          if (live.owner_token !== runDigest) {
            throw runConflictError();
          }
          if (Date.now() >= deadline) {
            throw new MatchIngestError(
              "sync_in_progress",
              409,
              "another submission still holds the run lease",
            );
          }
          await delay(RUN_LEASE_POLL_MS);
          continue;
        }
        // P1-03: the row may be expired, but it still binds the run id to the
        // digest that could have committed a fixture chunk. Only that digest
        // may take it over; anything else is a conflict, never a new run.
        if (live && live.owner_token !== runDigest) {
          throw runConflictError();
        }
        if (Date.now() >= deadline) {
          throw new MatchIngestError(
            "quota_store_unavailable",
            500,
            "the run lease could not be acquired",
          );
        }
      }
      runLease = acquired;
      setRunLease(acquired);

      // A winner can complete between the pre-check and the acquire. Do not
      // write until the whole-payload replay state is known under the fence.
      const postAcquireState = await inspectRunReplay();
      if (postAcquireState === "replay") {
        return replaySummary(database, payload, runId);
      }
      if (postAcquireState === "conflict") {
        throw runConflictError();
      }
    }
  }

  const batchGuard: BatchGuard | undefined = runLease
    ? () => runLeaseAssertionStatement(database, runLease as IngestRunLease, runLeaseNow(options))
    : undefined;
  // P1-03: only a batch that actually committed can have left partial rows
  // behind. Keep the binding on failure; clear it once the run row committed
  // successfully (the row itself is then the durable replay/conflict record).
  const observeCommittedBatch = () => {
    if (runLease) runLease.keepOnFailure = true;
  };
  const markRunCommitted = () => {
    if (runLease) runLease.keepOnFailure = false;
  };

  for (const competition of COMPETITIONS) {
    statements.push(
      database.prepare(`
        INSERT INTO competitions (
          competition_id, slug, name, name_zh, category, display_order, enabled,
          api_football_id, football_data_code, logo_url, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
        ON CONFLICT(competition_id) DO UPDATE SET
          slug = excluded.slug,
          name = excluded.name,
          name_zh = excluded.name_zh,
          category = excluded.category,
          display_order = excluded.display_order,
          enabled = 1,
          api_football_id = excluded.api_football_id,
          football_data_code = excluded.football_data_code,
          logo_url = excluded.logo_url,
          -- An older batch must not move the catalogue timestamp backwards.
          -- The two producers use different formats (migration seeds SQLite's
          -- space-separated CURRENT_TIMESTAMP, ingest writes ISO 8601 with T/Z),
          -- so a raw string comparison is wrong: T sorts after a space.
          -- julianday() normalises both before comparing.
          updated_at = CASE
            WHEN julianday(excluded.updated_at) > julianday(competitions.updated_at)
              THEN excluded.updated_at
            ELSE competitions.updated_at
          END
      `).bind(
        competition.id,
        competition.slug,
        competition.name,
        competition.nameZh,
        competition.category,
        competition.displayOrder,
        competition.apiFootballId,
        competition.footballDataCode,
        competition.logoUrl,
        now,
        now,
      ),
    );
  }

  const teamRows = (await database.prepare(`
    SELECT team_id, canonical_key, name, name_zh, logo_url,
      api_football_id, football_data_id, translation_status
    FROM teams
  `).all<TeamRow>()).results ?? [];
  const teamsById = new Map(teamRows.map((team) => [team.team_id, team]));
  const teamsByCanonicalKey = new Map(teamRows.map((team) => [team.canonical_key, team]));
  const teamsByProvider = new Map<string, TeamRow>();
  // Every team that shares a display name, including provider-scoped ones.
  // A name-only match is only safe when this list has exactly one entry.
  const teamsByBaseKey = new Map<string, TeamRow[]>();
  for (const team of teamRows) {
    if (team.api_football_id) {
      teamsByProvider.set(providerKey("api_football", team.api_football_id), team);
    }
    if (team.football_data_id) {
      teamsByProvider.set(providerKey("football_data", team.football_data_id), team);
    }
    const base = baseTeamKey(team.canonical_key);
    teamsByBaseKey.set(base, [...(teamsByBaseKey.get(base) ?? []), team]);
  }

  const fixtureRows = (await database.prepare(`
    SELECT fixture_id, api_football_fixture_id, football_data_match_id,
      competition_id, home_team_id, away_team_id, kickoff_at, status, round,
      primary_provider, provider_updated_at, last_synced_at, updated_at
    FROM fixtures
    WHERE kickoff_at >= ? OR (status IN ('postponed','cancelled','suspended') AND kickoff_at >= ?)
  `).bind(
    new Date(Date.parse(payload.windowFrom) - 2 * 24 * 60 * 60 * 1_000).toISOString(),
    new Date(Date.parse(payload.windowFrom) - 45 * 24 * 60 * 60 * 1_000).toISOString(),
  ).all<FixtureRow>()).results ?? [];
  const fixturesById = new Map(fixtureRows.map((fixture) => [fixture.fixture_id, fixture]));
  const fixturesByProvider = new Map<string, FixtureRow>();
  const fixturesByPair = new Map<string, FixtureRow[]>();
  for (const fixture of fixtureRows) {
    if (fixture.api_football_fixture_id) {
      fixturesByProvider.set(
        providerKey("api_football", fixture.api_football_fixture_id),
        fixture,
      );
    }
    if (fixture.football_data_match_id) {
      fixturesByProvider.set(
        providerKey("football_data", fixture.football_data_match_id),
        fixture,
      );
    }
    const pair = fixturePairKey(
      fixture.competition_id,
      fixture.home_team_id,
      fixture.away_team_id,
    );
    fixturesByPair.set(pair, [...(fixturesByPair.get(pair) ?? []), fixture]);
  }

  function providerIdConflict(team: TeamRow, provider: FixtureProvider, providerId: string) {
    const existingId = provider === "api_football"
      ? team.api_football_id
      : team.football_data_id;
    return existingId != null && existingId !== providerId;
  }

  function resolveTeam(provider: FixtureProvider, incoming: NormalizedTeam) {
    const externalKey = providerKey(provider, incoming.providerId);
    const baseKey = canonicalTeamKey(incoming.name);
    let key = baseKey;
    let team = teamsByProvider.get(externalKey);

    if (!team) {
      const candidates = teamsByBaseKey.get(baseKey) ?? [];
      if (candidates.length === 1 &&
        !providerIdConflict(candidates[0], provider, incoming.providerId)) {
        // Exactly one known team with this name and no conflicting ID for this
        // provider: the known cross-provider mapping (D-02).
        team = candidates[0];
      } else if (candidates.length > 0) {
        // Either this provider already has a different ID for the name, or
        // several same-name teams exist across providers. Without identity
        // evidence, never bind by name alone: store a provider-scoped team.
        key = scopedTeamKey(baseKey, provider, incoming.providerId);
        team = teamsByCanonicalKey.get(key);
      }
      // With no candidate, the base key is unambiguous and stays as-is.
    }

    // A confirmed identity is either an exact provider-ID match or the single
    // unambiguous base team. Only those may inherit the controlled Chinese
    // name; a provider-scoped duplicate must not borrow another team's
    // verified translation.
    const translationKey = team?.canonical_key ?? key;
    const inheritTranslation = team
      ? !translationKey.includes("#")
      : key === baseKey;
    const nameZh = team?.name_zh ??
      (inheritTranslation ? controlledChineseTeamName(translationKey) : null);

    if (!team) {
      team = {
        team_id: `team_${crypto.randomUUID()}`,
        canonical_key: key,
        name: incoming.name,
        name_zh: nameZh,
        logo_url: incoming.logoUrl,
        api_football_id: provider === "api_football" ? incoming.providerId : null,
        football_data_id: provider === "football_data" ? incoming.providerId : null,
        translation_status: nameZh ? "verified" : "missing",
      };
      statements.push(
        database.prepare(`
          INSERT INTO teams (
            team_id, canonical_key, name, name_zh, logo_url,
            api_football_id, football_data_id, translation_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          team.team_id,
          team.canonical_key,
          team.name,
          team.name_zh,
          team.logo_url,
          team.api_football_id,
          team.football_data_id,
          team.translation_status,
          now,
          now,
        ),
      );
      teamsById.set(team.team_id, team);
      teamsByCanonicalKey.set(key, team);
      teamsByBaseKey.set(baseKey, [...(teamsByBaseKey.get(baseKey) ?? []), team]);
    } else {
      const nextApiId = provider === "api_football"
        ? team.api_football_id ?? incoming.providerId
        : team.api_football_id;
      const nextFootballDataId = provider === "football_data"
        ? team.football_data_id ?? incoming.providerId
        : team.football_data_id;
      const preferIncoming = provider === "api_football";
      const nextName = preferIncoming ? incoming.name : team.name;
      const nextLogo = preferIncoming
        ? incoming.logoUrl ?? team.logo_url
        : team.logo_url ?? incoming.logoUrl;
      const nextNameZh = team.name_zh ?? nameZh;
      const nextTranslationStatus = nextNameZh ? "verified" : "missing";
      if (
        nextApiId !== team.api_football_id ||
        nextFootballDataId !== team.football_data_id ||
        nextName !== team.name ||
        nextLogo !== team.logo_url ||
        nextNameZh !== team.name_zh ||
        nextTranslationStatus !== team.translation_status
      ) {
        statements.push(
          database.prepare(`
            UPDATE teams
            SET name = ?, name_zh = ?, logo_url = ?, api_football_id = ?,
              football_data_id = ?, translation_status = ?, updated_at = ?
            WHERE team_id = ?
          `).bind(
            nextName,
            nextNameZh,
            nextLogo,
            nextApiId,
            nextFootballDataId,
            nextTranslationStatus,
            now,
            team.team_id,
          ),
        );
        team.name = nextName;
        team.name_zh = nextNameZh;
        team.logo_url = nextLogo;
        team.api_football_id = nextApiId;
        team.football_data_id = nextFootballDataId;
        team.translation_status = nextTranslationStatus;
      }
    }

    teamsByProvider.set(externalKey, team);
    return team;
  }

  const orderedResults = canonicalIngestResults(payload.results);
  const apiSuccess = new Set(
    orderedResults
      .filter((result) => result.provider === "api_football" && result.success)
      .map((result) => result.competitionId),
  );
  const successfulResults = orderedResults
    .filter((result) => result.supported && result.success)
    .sort((left, right) =>
      left.provider === right.provider ? 0 : left.provider === "api_football" ? -1 : 1,
    );

  type PendingFixture = {
    incoming: NormalizedFixture;
    externalKey: string;
    homeTeamId: string;
    awayTeamId: string;
    identity: MatchIdentity;
  };

  // Resolve each incoming fixture once. Replays of the same provider ID inside
  // one batch stay the same fixture instead of being counted twice.
  const pendingByKey = new Map<string, PendingFixture>();
  for (const result of successfulResults) {
    for (const incoming of result.fixtures) {
      const externalKey = providerKey(incoming.provider, incoming.providerFixtureId);
      const existing = pendingByKey.get(externalKey);
      if (existing) {
        // The same provider ID again in this batch: the last occurrence is
        // what the row will carry, so use it as the candidate evidence.
        existing.identity = {
          competitionId: incoming.competitionId,
          homeTeamId: existing.homeTeamId,
          awayTeamId: existing.awayTeamId,
          kickoffAt: incoming.kickoffAt,
          status: incoming.status,
          round: incoming.round,
        };
        continue;
      }
      const homeTeam = resolveTeam(incoming.provider, incoming.homeTeam);
      const awayTeam = resolveTeam(incoming.provider, incoming.awayTeam);
      pendingByKey.set(externalKey, {
        incoming,
        externalKey,
        homeTeamId: homeTeam.team_id,
        awayTeamId: awayTeam.team_id,
        identity: {
          competitionId: incoming.competitionId,
          homeTeamId: homeTeam.team_id,
          awayTeamId: awayTeam.team_id,
          kickoffAt: incoming.kickoffAt,
          status: incoming.status,
          round: incoming.round,
        },
      });
    }
  }
  const pendingFixtures = [...pendingByKey.values()];

  // A stored row may also be updated by an exact provider-ID hit in this same
  // batch. Its snapshot is then stale, so a cross-provider candidate must
  // agree with the updated identity as well.
  const updatedStoredIdentities = new Map<string, MatchIdentity>();
  for (const pending of pendingFixtures) {
    const stored = fixturesByProvider.get(pending.externalKey);
    if (stored) updatedStoredIdentities.set(stored.fixture_id, pending.identity);
  }

  // Candidates already in the database, grouped by the incoming fixture that
  // could bind to them.
  const storedCandidatesByKey = new Map<string, FixtureRow[]>();
  for (const pending of pendingFixtures) {
    if (fixturesByProvider.has(pending.externalKey)) continue;
    const pair = fixturePairKey(
      pending.incoming.competitionId,
      pending.homeTeamId,
      pending.awayTeamId,
    );
    storedCandidatesByKey.set(
      pending.externalKey,
      (fixturesByPair.get(pair) ?? []).filter((candidate) => {
        if (!isFixtureDeduplicationCandidate(candidate, {
          provider: pending.incoming.provider,
          competitionId: pending.identity.competitionId,
          homeTeamId: pending.identity.homeTeamId,
          awayTeamId: pending.identity.awayTeamId,
          kickoffAt: pending.identity.kickoffAt,
          status: pending.identity.status,
          round: pending.identity.round,
        })) {
          return false;
        }
        // Evidence conflicts with a same-batch update mean the snapshot alone
        // is not sufficient to bind.
        const updated = updatedStoredIdentities.get(candidate.fixture_id);
        return !updated || fixturesDescribeSameMatch(updated, pending.identity);
      }),
    );
  }

  // Candidates inside this batch (two providers describing the same match in
  // one run), grouped the same way.
  const pendingGroups = new Map<string, PendingFixture[]>();
  for (const pending of pendingFixtures) {
    if (fixturesByProvider.has(pending.externalKey)) continue;
    const groupKey = [
      pending.incoming.competitionId,
      pending.homeTeamId,
      pending.awayTeamId,
    ].join("|");
    pendingGroups.set(groupKey, [...(pendingGroups.get(groupKey) ?? []), pending]);
  }
  const pendingPartnersByKey = new Map<string, PendingFixture[]>();
  for (const group of pendingGroups.values()) {
    for (const left of group) {
      for (const right of group) {
        if (left === right || left.incoming.provider === right.incoming.provider) continue;
        if (!fixturesDescribeSameMatch(left.identity, right.identity)) continue;
        pendingPartnersByKey.set(
          left.externalKey,
          [...(pendingPartnersByKey.get(left.externalKey) ?? []), right],
        );
      }
    }
  }

  const partnerIdsByKey = new Map<string, string[]>();
  for (const pending of pendingFixtures) {
    const targets = [
      ...(storedCandidatesByKey.get(pending.externalKey) ?? [])
        .map((row) => `stored:${row.fixture_id}`),
      ...(pendingPartnersByKey.get(pending.externalKey) ?? [])
        .map((partner) => `pending:${partner.externalKey}`),
    ];
    partnerIdsByKey.set(pending.externalKey, targets);
  }
  // How many incoming fixtures claim each candidate. More than one means the
  // candidate is ambiguous and must not be bound.
  const partnerUsage = new Map<string, number>();
  for (const targets of partnerIdsByKey.values()) {
    for (const target of new Set(targets)) {
      partnerUsage.set(target, (partnerUsage.get(target) ?? 0) + 1);
    }
  }

  // Only a one-to-one pairing may merge. Both sides must name exactly one
  // candidate, and no other incoming fixture may claim the same candidate, so
  // the outcome cannot depend on processing order.
  const mergeTargetByKey = new Map<string, string>();
  for (const pending of pendingFixtures) {
    if (fixturesByProvider.has(pending.externalKey)) continue;
    const targets = partnerIdsByKey.get(pending.externalKey) ?? [];
    if (targets.length !== 1) continue;
    const target = targets[0];
    if (partnerUsage.get(target) !== 1) continue;
    if (target.startsWith("pending:")) {
      const partnerKey = target.slice("pending:".length);
      const partnerTargets = partnerIdsByKey.get(partnerKey) ?? [];
      if (
        partnerTargets.length !== 1 ||
        partnerTargets[0] !== `pending:${pending.externalKey}`
      ) {
        continue;
      }
    }
    mergeTargetByKey.set(pending.externalKey, target);
  }

  function ingestFixture(incoming: NormalizedFixture) {
    const externalKey = providerKey(incoming.provider, incoming.providerFixtureId);
    const pending = pendingByKey.get(externalKey);
    const homeTeam = pending?.homeTeamId ?? resolveTeam(incoming.provider, incoming.homeTeam).team_id;
    const awayTeam = pending?.awayTeamId ?? resolveTeam(incoming.provider, incoming.awayTeam).team_id;
    let fixture = fixturesByProvider.get(externalKey);

    if (!fixture) {
      const target = mergeTargetByKey.get(externalKey);
      if (target) {
        fixture = target.startsWith("stored:")
          ? fixturesById.get(target.slice("stored:".length))
          : fixturesByProvider.get(target.slice("pending:".length));
      }
    }

    if (!fixture) {
      fixture = {
        fixture_id: `fixture_${crypto.randomUUID()}`,
        api_football_fixture_id:
          incoming.provider === "api_football" ? incoming.providerFixtureId : null,
        football_data_match_id:
          incoming.provider === "football_data" ? incoming.providerFixtureId : null,
        competition_id: incoming.competitionId,
        home_team_id: homeTeam,
        away_team_id: awayTeam,
        kickoff_at: incoming.kickoffAt,
        status: incoming.status,
        round: incoming.round,
        primary_provider: incoming.provider,
        provider_updated_at: now,
        last_synced_at: now,
        updated_at: now,
      };
      statements.push(
        database.prepare(`
          INSERT INTO fixtures (
            fixture_id, api_football_fixture_id, football_data_match_id,
            competition_id, home_team_id, away_team_id, kickoff_at, status,
            round, primary_provider, provider_updated_at, last_synced_at,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          fixture.fixture_id,
          fixture.api_football_fixture_id,
          fixture.football_data_match_id,
          fixture.competition_id,
          fixture.home_team_id,
          fixture.away_team_id,
          fixture.kickoff_at,
          fixture.status,
          fixture.round,
          fixture.primary_provider,
          now,
          now,
          now,
          now,
        ),
      );
      fixturesById.set(fixture.fixture_id, fixture);
      const pair = fixturePairKey(
        fixture.competition_id,
        fixture.home_team_id,
        fixture.away_team_id,
      );
      fixturesByPair.set(pair, [...(fixturesByPair.get(pair) ?? []), fixture]);
    } else {
      const nextApiId = incoming.provider === "api_football"
        ? fixture.api_football_fixture_id ?? incoming.providerFixtureId
        : fixture.api_football_fixture_id;
      const nextFootballDataId = incoming.provider === "football_data"
        ? fixture.football_data_match_id ?? incoming.providerFixtureId
        : fixture.football_data_match_id;
      // A run that is older than the last schedule update must not revert a
      // confirmed reschedule. This is the best ordering available without a
      // provider-supplied update timestamp; see the fixture identity proposal.
      const staleUpdate = fixture.provider_updated_at !== null &&
        Date.parse(now) < Date.parse(fixture.provider_updated_at);
      const applySchedule = !staleUpdate && (
        incoming.provider === "api_football" ||
        fixture.primary_provider === "football_data" ||
        !apiSuccess.has(incoming.competitionId)
      );
      const nextKickoff = applySchedule ? incoming.kickoffAt : fixture.kickoff_at;
      const nextStatus = applySchedule ? incoming.status : fixture.status;
      const nextRound = applySchedule ? incoming.round : fixture.round;
      const nextPrimaryProvider = incoming.provider === "api_football"
        ? "api_football"
        : fixture.primary_provider;
      // Only an applied schedule update advances the authority timestamp, so a
      // non-primary or stale message cannot make future updates look old.
      const nextProviderUpdatedAt = applySchedule
        ? now
        : fixture.provider_updated_at;
      // Sync timestamps only move forward. Replaying an older batch after a
      // newer run must not make the stored row look freshly or poorly synced.
      const completedMs = Date.parse(now);
      const nextLastSyncedAt = Date.parse(fixture.last_synced_at) > completedMs
        ? fixture.last_synced_at
        : now;
      const nextUpdatedAt = Date.parse(fixture.updated_at) > completedMs
        ? fixture.updated_at
        : now;
      statements.push(
        database.prepare(`
          UPDATE fixtures
          SET api_football_fixture_id = ?, football_data_match_id = ?,
            kickoff_at = ?, status = ?, round = ?, primary_provider = ?,
            provider_updated_at = ?, last_synced_at = ?, updated_at = ?
          WHERE fixture_id = ?
        `).bind(
          nextApiId,
          nextFootballDataId,
          nextKickoff,
          nextStatus,
          nextRound,
          nextPrimaryProvider,
          nextProviderUpdatedAt,
          nextLastSyncedAt,
          nextUpdatedAt,
          fixture.fixture_id,
        ),
      );
      fixture.api_football_fixture_id = nextApiId;
      fixture.football_data_match_id = nextFootballDataId;
      fixture.kickoff_at = nextKickoff;
      fixture.status = nextStatus;
      fixture.round = nextRound;
      fixture.primary_provider = nextPrimaryProvider;
      fixture.provider_updated_at = nextProviderUpdatedAt;
      fixture.last_synced_at = nextLastSyncedAt;
      fixture.updated_at = nextUpdatedAt;
    }

    fixturesByProvider.set(externalKey, fixture);
  }

  for (const result of successfulResults) {
    for (const fixture of result.fixtures) ingestFixture(fixture);
  }

  const bookkeepingStart = statements.length;
  const summary = summarizePayload(payload);
  const {
    supportedResultsByCompetition,
    competitionStatusById,
    competitionSucceeded,
    competitionNotSucceeded,
    status,
    errors,
    errorsByCompetition,
    reasonByCompetition,
  } = summary;
  const runTags = canonicalIngestTags(payload.tags ?? []);
  // Run tags are operational evidence; keep them ahead of the 30-entry cap so
  // a `quota_observation_degraded` or `quota_rate_limited` tag is never lost.
  const runSummaryEntries = [...runTags, ...errors].slice(0, 30);
  const runSummaryJson = runSummaryEntries.length ? JSON.stringify(runSummaryEntries) : null;
  if (runPayloadDigest !== null) {
    // Governed runs store the whole-payload digest (candidate 0007 column).
    // Ungoverned legacy runs keep the historical statement byte-for-byte and
    // never invent a digest, so their rows remain `payload_digest = NULL`.
    statements.push(
      database.prepare(`
        INSERT INTO fixture_sync_runs (
          run_id, started_at, completed_at, status, window_from, window_to,
          api_football_requests, football_data_requests, competitions_succeeded,
          competitions_failed, fixtures_received, error_summary, created_at,
          payload_digest
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        runId,
        payload.startedAt,
        payload.completedAt,
        status,
        payload.windowFrom,
        payload.windowTo,
        payload.requestCounts.apiFootball,
        payload.requestCounts.footballData,
        competitionSucceeded,
        competitionNotSucceeded,
        summary.fixturesReceived,
        runSummaryJson,
        now,
        runPayloadDigest,
      ),
    );
  } else {
    statements.push(
      database.prepare(`
        INSERT INTO fixture_sync_runs (
          run_id, started_at, completed_at, status, window_from, window_to,
          api_football_requests, football_data_requests, competitions_succeeded,
          competitions_failed, fixtures_received, error_summary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        runId,
        payload.startedAt,
        payload.completedAt,
        status,
        payload.windowFrom,
        payload.windowTo,
        payload.requestCounts.apiFootball,
        payload.requestCounts.footballData,
        competitionSucceeded,
        competitionNotSucceeded,
        summary.fixturesReceived,
        runSummaryJson,
        now,
      ),
    );
  }

  // Per-competition sync state. Written after the fixture/run statements and
  // guarded atomically per field, so an older or replayed batch can never move
  // a timestamp backwards or relabel a newer attempt. Each timestamp advances
  // against its own history: `last_attempted_at` against the previous attempt,
  // `last_succeeded_at` against the previous success and
  // `last_data_received_at` against the previous data observation. A full
  // success that completed before a newer attempt but arrives later still fills
  // the success record (legitimate empty data counts) without replacing the
  // newer attempt status or error summary. Equal timestamps keep the stored
  // value when one exists; a NULL success/data field may be filled.
  for (const competitionId of supportedResultsByCompetition.keys()) {
    const competitionStatus = competitionStatusById.get(competitionId) ?? "failed";
    const competitionErrors = errorsByCompetition.get(competitionId) ?? [];
    statements.push(
      database.prepare(`
        INSERT INTO competition_sync_state (
          competition_id, last_attempted_at, last_succeeded_at,
          last_data_received_at, last_attempt_status, last_error_summary,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(competition_id) DO UPDATE SET
          last_attempted_at = CASE
            WHEN competition_sync_state.last_attempted_at IS NULL
              OR julianday(excluded.last_attempted_at)
                > julianday(competition_sync_state.last_attempted_at)
              THEN excluded.last_attempted_at
            ELSE competition_sync_state.last_attempted_at
          END,
          last_succeeded_at = CASE
            WHEN excluded.last_succeeded_at IS NOT NULL
              AND (
                competition_sync_state.last_succeeded_at IS NULL
                OR julianday(excluded.last_succeeded_at)
                  > julianday(competition_sync_state.last_succeeded_at)
              )
              THEN excluded.last_succeeded_at
            ELSE competition_sync_state.last_succeeded_at
          END,
          last_data_received_at = CASE
            WHEN excluded.last_data_received_at IS NOT NULL
              AND (
                competition_sync_state.last_data_received_at IS NULL
                OR julianday(excluded.last_data_received_at)
                  > julianday(competition_sync_state.last_data_received_at)
              )
              THEN excluded.last_data_received_at
            ELSE competition_sync_state.last_data_received_at
          END,
          last_attempt_status = CASE
            WHEN competition_sync_state.last_attempted_at IS NULL
              OR julianday(excluded.last_attempted_at)
                > julianday(competition_sync_state.last_attempted_at)
              THEN excluded.last_attempt_status
            ELSE competition_sync_state.last_attempt_status
          END,
          last_error_summary = CASE
            WHEN competition_sync_state.last_attempted_at IS NULL
              OR julianday(excluded.last_attempted_at)
                > julianday(competition_sync_state.last_attempted_at)
              THEN excluded.last_error_summary
            ELSE competition_sync_state.last_error_summary
          END,
          updated_at = CASE
            WHEN competition_sync_state.last_attempted_at IS NULL
              OR julianday(excluded.last_attempted_at)
                > julianday(competition_sync_state.last_attempted_at)
              THEN excluded.updated_at
            ELSE competition_sync_state.updated_at
          END
      `).bind(
        competitionId,
        now,
        competitionStatus === "succeeded" ? now : null,
        competitionStatus === "failed" ? null : now,
        competitionStatus,
        competitionStatus === "succeeded"
          ? reasonByCompetition.get(competitionId) ?? null
          : competitionErrors.length
            ? JSON.stringify(competitionErrors.slice(0, 30))
            : null,
        now,
      ),
    );
  }

  // Re-inspect after a write race (a concurrent submission committed the same
  // run between the early check and our write, or an existing run row was
  // inserted between preparation and settlement). Returns only the safe state.
  const inspectCommittedRun = async (): Promise<"replay" | "conflict" | "none"> => {
    if (!runPayloadDigest || !payload.runId) return "none";
    return inspectRunReplayForCatch();
  };
  const classifyRunLeaseFailure = async (
    error: unknown,
  ): Promise<MatchIngestError | null> => {
    if (!runLease || !isAssertionFailure(error)) return null;
    const observedNow = runLeaseNow(options);
    let stillOwned: boolean;
    try {
      stillOwned = await runLeaseStillOwned(database, runLease, observedNow);
    } catch {
      return new MatchIngestError(
        "quota_store_unavailable",
        500,
        "the run lease could not be verified",
      );
    }
    if (stillOwned) return null;
    let live: RunLeaseRow | null = null;
    try {
      live = await database.prepare(`
        SELECT owner_token, acquired_at, expires_at
        FROM pipeline_leases
        WHERE lease_name = ?
      `).bind(runLease.leaseName).first<RunLeaseRow>();
    } catch {
      // Fall through to the replay check and lease_lost classification.
    }
    if (live && live.expires_at > observedNow && live.owner_token !== runLease.ownerToken) {
      return runConflictError();
    }
    const raced = await inspectRunReplayForCatch();
    if (raced === "conflict") return runConflictError();
    return new MatchIngestError(
      "lease_lost",
      409,
      "the run lease was lost before the batch committed",
    );
  };

  let settlementPlan: QuotaSettlementBatchPlan | null = null;
  if (settlementPayloadDigest && payload.quota) {
    // Read the live clock at the operation, after the fixture statements are
    // prepared but before any write: the lease epoch must still be live at the
    // moment the batch settles, not at request start (G-06).
    const settlementNow = options.now?.() ?? new Date().toISOString();
    const prepared = await prepareQuotaSettlement({
      runId,
      payloadDigest: settlementPayloadDigest,
      envelopes: payload.quota,
      database,
      now: settlementNow,
    });
    if (!prepared.ok) {
      throw new MatchIngestError(prepared.code, prepared.status, prepared.message);
    }
    if (prepared.plan.replayed) {
      // P1-02: a settled reservation set only proves the quota envelopes
      // match. The whole business payload must also match the committed run
      // row before this can truthfully answer as a replay.
      const replayState = await inspectRunReplay();
      if (replayState === "replay") {
        return replaySummary(database, payload, runId);
      }
      if (replayState === "conflict") {
        throw runConflictError();
      }
      throw new MatchIngestError(
        "quota_store_unavailable",
        500,
        "the committed run could not be verified",
      );
    }
    const existingRun = await database
      .prepare("SELECT run_id FROM fixture_sync_runs WHERE run_id = ?")
      .bind(runId)
      .first<{ run_id: string }>();
    if (existingRun) {
      if ((await inspectRunReplay()) === "replay") {
        return replaySummary(database, payload, runId);
      }
      throw runConflictError();
    }
    settlementPlan = prepared.plan;
  }

  let finalResults:
    | { finalResults: D1Result<Record<string, unknown>>[]; tailOffset: number }
    | null = null;
  if (settlementPlan) {
    const tail = statements.splice(bookkeepingStart);
    const bookkeepingTailLength = tail.length;
    // G-07: the settlement statements join the run row and competition state in
    // the same final batch. The Ledger's in-batch assertion rolls the whole
    // tail back if any envelope is partial or raced.
    tail.push(...settlementPlan.statements);
    try {
      finalResults = await runBatchesWithTail(
        database,
        statements,
        tail,
        batchGuard,
        observeCommittedBatch,
      );
    } catch (error) {
      // Per-run ownership assertion failure: classify before it can be
      // mistaken for a quota settlement failure.
      const leaseFailure = await classifyRunLeaseFailure(error);
      if (leaseFailure) throw leaseFailure;
      // Concurrent submission of the same run: the winner's final batch
      // committed while ours failed on the run row / settlement. If the
      // committed row has exactly this whole payload, report the replay; a
      // different payload is a conflict, never a second write.
      const raced = await inspectCommittedRun();
      if (raced === "replay") return replaySummary(database, payload, runId);
      if (
        raced === "conflict" &&
        /UNIQUE constraint failed: fixture_sync_runs\.run_id/.test(
          error instanceof Error ? error.message : String(error),
        )
      ) {
        throw runConflictError();
      }
      if (isSettlementError(error)) {
        const diagnosis = await settlementPlan.diagnose();
        throw new MatchIngestError(diagnosis.code, diagnosis.status, diagnosis.message);
      }
      throw error;
    }
    markRunCommitted();
    const settlement: QuotaSettlementResult = settlementPlan.interpret(
      finalResults.finalResults.slice(
        finalResults.tailOffset + bookkeepingTailLength,
      ),
    );
    if (!settlement.ok) {
      // The assertion should already have aborted. If a build still reaches
      // here, never report the run as successful.
      throw new MatchIngestError(settlement.code, settlement.status, settlement.message);
    }
  } else if (governed) {
    // P1-04: a governed football-data-only run has no quota settlement, but it
    // still owns a run row and the full per-competition sync state. Reserve
    // that whole tail for one final batch so a failure cannot commit the run
    // row without the state (which would later look like a legal replay).
    const tail = statements.splice(bookkeepingStart);
    try {
      await runBatchesWithTail(
        database,
        statements,
        tail,
        batchGuard,
        observeCommittedBatch,
      );
    } catch (error) {
      const leaseFailure = await classifyRunLeaseFailure(error);
      if (leaseFailure) throw leaseFailure;
      const raced = await inspectCommittedRun();
      if (raced === "replay") return replaySummary(database, payload, runId);
      if (
        raced === "conflict" &&
        /UNIQUE constraint failed: fixture_sync_runs\.run_id/.test(
          error instanceof Error ? error.message : String(error),
        )
      ) {
        throw runConflictError();
      }
      throw error;
    }
    markRunCommitted();
  } else {
    // Ungoverned baseline path: preserve the historical 75-statement chunking
    // exactly (governance is off by default and the ledger is not involved).
    try {
      await runBatches(database, statements, batchGuard);
    } catch (error) {
      const leaseFailure = await classifyRunLeaseFailure(error);
      if (leaseFailure) throw leaseFailure;
      const raced = await inspectCommittedRun();
      if (raced === "replay") return replaySummary(database, payload, runId);
      if (
        raced === "conflict" &&
        /UNIQUE constraint failed: fixture_sync_runs\.run_id/.test(
          error instanceof Error ? error.message : String(error),
        )
      ) {
        throw runConflictError();
      }
      throw error;
    }
  }

  const missingNames = await selectMissingTeamNames(database);

  return {
    runId,
    status,
    competitionsSucceeded: competitionSucceeded,
    competitionsPartial: summary.competitionPartial,
    competitionsFailed: competitionNotSucceeded,
    fixturesReceived: summary.fixturesReceived,
    missingTeamNames: missingNames,
  };
}

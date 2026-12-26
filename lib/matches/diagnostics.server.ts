import "server-only";

import { getD1 } from "../../db";
import { detectFixtureDrift } from "./drift.server";

/**
 * Phase 1A-6c — read-only run diagnostics.
 *
 * The guarded-tail failure (D-B) commits earlier fixture chunks but never the
 * run row, the per-competition sync state or the settlement. A diagnostics view
 * that only reads `fixture_sync_runs` is therefore blind to exactly the failure
 * that matters most. This module combines the recorded run rows with the
 * drift evidence (`MAX(fixtures.last_synced_at) > last_data_received_at` or no
 * state row) and open reservations to surface an unrecorded guarded-tail
 * failure as `failedStage: "guarded_tail"` / `transaction: "partial_commit"`.
 *
 * Safety: raw `error_summary`, provider messages, tags, owner tokens and
 * request digests are never returned. A recorded run's reason is reduced to an
 * allowlisted code derived from its stored tags/error classes, and anything
 * unrecognised becomes `unclassified`. The output is a plain, serialisable
 * object suitable for an operator view or alert evidence.
 *
 * Read-only: SELECT queries only. No schema change, no backfill, no writes.
 */

export type DiagnosticStage = "provider" | "guarded_tail" | null;

export type DiagnosticTransactionOutcome =
  | "committed"
  | "partial_commit"
  | "rolled_back"
  | "no_write";

export type DiagnosticStatus =
  | "succeeded"
  | "partial"
  | "failed"
  | "incomplete";

export type RunDiagnostic = {
  runId: string | null;
  recorded: boolean;
  status: DiagnosticStatus;
  failedStage: DiagnosticStage;
  reason: string | null;
  transaction: DiagnosticTransactionOutcome;
  startedAt: string | null;
  completedAt: string | null;
  requestCounts: { apiFootball: number; footballData: number } | null;
  competitions: { succeeded: number; failed: number } | null;
  fixturesReceived: number | null;
  affectedCompetitions: string[];
  /** Evidence-only (D-B) detail; null for recorded runs. */
  newestFixtureAt: string | null;
  lastDataReceivedAt: string | null;
  openReservations: { provider: string; count: number; requested: number }[];
};

export type RunDiagnostics = {
  generatedAt: string;
  readonly: true;
  recorded: RunDiagnostic[];
  evidenceOnly: RunDiagnostic[];
};

/**
 * Codes that may cross the diagnostics boundary. Provider error classes,
 * quota stop reasons, catalog failures and the evidence-only D-B codes are
 * listed explicitly; no free-form provider text is ever copied out.
 */
export const SAFE_DIAGNOSTIC_REASONS: ReadonlySet<string> = new Set([
  // Catalog / provider request stages
  "catalog_unavailable",
  "catalog_incomplete",
  "no_required_seasons",
  "subrequest_budget_exhausted",
  "quota_observation_degraded",
  "quota_denied",
  "quota_unknown",
  "cap_exceeded",
  "cap_invalid",
  "overcommitted",
  "counter_mismatch",
  "limit_reduced",
  "quota_store_unavailable",
  "quota_day_boundary",
  "quota_rate_limited",
  "quota_provider_exhausted",
  "provider_auth",
  "provider_permission",
  "provider_quota",
  "provider_timeout",
  "provider_network",
  "provider_4xx",
  "provider_5xx",
  "provider_application_error",
  "provider_competition_not_found",
  "provider_invalid_response",
  "missing_secret",
  "missing_internal_secret",
  "invalid_internal_url",
  "not_attempted",
  // Lease / ingest / transaction stages
  "lease_lost",
  "lease_expired",
  "sync_in_progress",
  "run_conflict",
  "reservation_conflict",
  "reservation_closed",
  "reservation_not_found",
  "day_mismatch",
  "plan_mismatch",
  "consumed_mismatch",
  "phase_mismatch",
  "observation_invalid",
  // Diagnostics-only classifications
  "provider_failed",
  "provider_partial",
  "guarded_tail_rolled_back",
  "settlement_uncommitted",
]);

type RunRow = {
  run_id: string;
  started_at: string;
  completed_at: string;
  status: "succeeded" | "partial" | "failed";
  api_football_requests: number;
  football_data_requests: number;
  competitions_succeeded: number;
  competitions_failed: number;
  fixtures_received: number;
  error_summary: string | null;
};

type OpenReservationSummaryRow = {
  provider: string;
  count: number;
  requested: number;
};

function extractSafeReasons(raw: string | null): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const reasons: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "string") continue;
    let candidate: string | null = null;
    if (SAFE_DIAGNOSTIC_REASONS.has(entry)) {
      candidate = entry;
    } else {
      // Ingest records provider errors as `competitionId:provider:errorClass`.
      // Only the trailing error class is considered, and only when it is an
      // allowlisted code; arbitrary tag text or message content is dropped.
      const parts = entry.split(":");
      if (parts.length >= 3) {
        const last = parts[parts.length - 1];
        if (SAFE_DIAGNOSTIC_REASONS.has(last)) candidate = last;
      }
    }
    if (candidate && !reasons.includes(candidate)) reasons.push(candidate);
  }
  return reasons;
}

function primaryReason(reasons: string[], status: "succeeded" | "partial" | "failed") {
  if (status === "succeeded") return null;
  const concrete = reasons.find((reason) => reason !== "quota_observation_degraded");
  return concrete ?? (status === "partial" ? "provider_partial" : "provider_failed");
}

function toRecordedDiagnostic(row: RunRow): RunDiagnostic {
  const reasons = extractSafeReasons(row.error_summary);
  const status: DiagnosticStatus = row.status;
  if (status === "succeeded") {
    return {
      runId: row.run_id,
      recorded: true,
      status,
      failedStage: null,
      reason: null,
      transaction: "committed",
      startedAt: row.started_at,
      completedAt: row.completed_at,
      requestCounts: {
        apiFootball: row.api_football_requests,
        footballData: row.football_data_requests,
      },
      competitions: {
        succeeded: row.competitions_succeeded,
        failed: row.competitions_failed,
      },
      fixturesReceived: row.fixtures_received,
      affectedCompetitions: [],
      newestFixtureAt: null,
      lastDataReceivedAt: null,
      openReservations: [],
    };
  }
  // Both `partial` and `failed` run rows were committed by the guarded tail:
  // the provider results themselves are incomplete, not the transaction.
  return {
    runId: row.run_id,
    recorded: true,
    status,
    failedStage: "provider",
    reason: primaryReason(reasons, status),
    transaction: "committed",
    startedAt: row.started_at,
    completedAt: row.completed_at,
    requestCounts: {
      apiFootball: row.api_football_requests,
      footballData: row.football_data_requests,
    },
    competitions: {
      succeeded: row.competitions_succeeded,
      failed: row.competitions_failed,
    },
    fixturesReceived: row.fixtures_received,
    affectedCompetitions: [],
    newestFixtureAt: null,
    lastDataReceivedAt: null,
    openReservations: [],
  };
}

async function selectRecordedRuns(
  database: D1Database,
  limit: number,
): Promise<RunRow[]> {
  return (
    (await database.prepare(`
      SELECT run_id, started_at, completed_at, status,
             api_football_requests, football_data_requests,
             competitions_succeeded, competitions_failed, fixtures_received,
             error_summary
      FROM fixture_sync_runs
      ORDER BY completed_at DESC, run_id DESC
      LIMIT ?
    `).bind(limit).all<RunRow>()).results ?? []
  );
}

async function selectOpenReservations(
  database: D1Database,
  quotaDay: string,
): Promise<OpenReservationSummaryRow[]> {
  return (
    (await database.prepare(`
      SELECT provider, COUNT(*) AS count, SUM(requested) AS requested
      FROM quota_reservations
      WHERE state = 'reserved' AND quota_day = ?
      GROUP BY provider
      ORDER BY provider ASC
    `).bind(quotaDay).all<OpenReservationSummaryRow>()).results ?? []
  );
}

export async function diagnoseSyncRuns(options: {
  database?: D1Database;
  now?: Date;
  limit?: number;
} = {}): Promise<RunDiagnostics> {
  const database = options.database ?? (await getD1());
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 20)));

  const rows = await selectRecordedRuns(database, limit);
  const recorded = rows.map(toRecordedDiagnostic);

  // D-B blind spot: fixtures newer than `last_data_received_at` (or a
  // competition with no state row) prove earlier fixture chunks committed while
  // the guarded tail — run row, state, settlement — did not. There is no run
  // row to read, so the diagnostic is derived from the evidence alone.
  const drift = await detectFixtureDrift({ database });
  const evidenceOnly: RunDiagnostic[] = [];
  for (const item of drift) {
    const quotaDay = item.newestFixtureAt.slice(0, 10);
    const openReservations = await selectOpenReservations(database, quotaDay);
    const hasOpenHold = openReservations.length > 0;
    evidenceOnly.push({
      runId: null,
      recorded: false,
      status: "incomplete",
      failedStage: "guarded_tail",
      reason: hasOpenHold
        ? "settlement_uncommitted"
        : "guarded_tail_rolled_back",
      transaction: "partial_commit",
      startedAt: null,
      completedAt: null,
      requestCounts: null,
      competitions: null,
      fixturesReceived: null,
      affectedCompetitions: [item.competitionId],
      newestFixtureAt: item.newestFixtureAt,
      lastDataReceivedAt: item.lastDataReceivedAt,
      openReservations: openReservations.map((row) => ({
        provider: row.provider,
        count: row.count,
        requested: row.requested,
      })),
    });
  }

  return {
    generatedAt: now.toISOString(),
    readonly: true,
    recorded,
    evidenceOnly,
  };
}

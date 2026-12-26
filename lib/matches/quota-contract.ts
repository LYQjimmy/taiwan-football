/**
 * Phase 1A-6b-2 — the shared quota contract.
 *
 * This module is deliberately pure: it imports neither `server-only` nor the D1
 * binding, so the Sites Worker and the matches sidecar bundle can share exactly
 * one canonicalization. The governance design (v5) requires this for G-05:
 * Ingest derives the settlement digest itself from the canonical payload it is
 * about to apply, and a caller-supplied digest is never treated as proof of
 * payload identity.
 *
 * The digest inputs are bounded primitives (ids, UTC days, integers, plan
 * pairs), so a canonical JSON encoding is unambiguous and stable across the two
 * runtimes (Node/Vite SSR and workerd).
 */

export type QuotaProvider = "api_football" | "football_data";
export type QuotaPurpose = "schedule" | "retry" | "manual";
export type QuotaPhase = "catalog" | "fixtures";

export type QuotaPlanItem = {
  leagueId: number;
  season: number;
};

export type QuotaSettlementEnvelopeShape = {
  reservationId: string;
  ownerToken: string;
  quotaDay: string;
  consumed: number;
  planDigest?: string | null;
  reportedItems?: QuotaPlanItem[] | null;
  providerRemainingAfter?: number | null;
};

export const QUOTA_SETTLEMENT_DIGEST_VERSION = "quota-settlement-v1";
export const QUOTA_PLAN_DIGEST_VERSION = "quota-plan-v1";

export function canonicalPlanItems(items: readonly QuotaPlanItem[]): string {
  return JSON.stringify(
    items.map(({ leagueId, season }) => ({ leagueId, season })),
  );
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function derivePlanDigest(
  provider: QuotaProvider,
  quotaDay: string,
  items: readonly QuotaPlanItem[],
): Promise<string> {
  return sha256Hex(
    `${QUOTA_PLAN_DIGEST_VERSION}\n${provider}\n${quotaDay}\n${canonicalPlanItems(items)}`,
  );
}

/**
 * Canonical settlement payload. Envelope order is not semantic (each envelope
 * settles independently), so the encoding sorts by reservation id and pins
 * every field the Ledger records. Plan items are reduced to the canonical
 * pair array; `undefined` and `null` share one representation.
 */
function canonicalEnvelopes(
  envelopes: readonly QuotaSettlementEnvelopeShape[],
) {
  return [...envelopes]
    .sort((left, right) =>
      left.reservationId < right.reservationId
        ? -1
        : left.reservationId > right.reservationId
          ? 1
          : 0,
    )
    .map((envelope) => ({
      reservationId: envelope.reservationId,
      ownerToken: envelope.ownerToken,
      quotaDay: envelope.quotaDay,
      consumed: envelope.consumed,
      planDigest: envelope.planDigest ?? null,
      reportedItems: envelope.reportedItems
        ? envelope.reportedItems.map(({ leagueId, season }) => ({ leagueId, season }))
        : [],
      providerRemainingAfter: envelope.providerRemainingAfter ?? null,
    }));
}

export function canonicalSettlementPayload(input: {
  runId: string;
  envelopes: readonly QuotaSettlementEnvelopeShape[];
}): string {
  return JSON.stringify({
    version: QUOTA_SETTLEMENT_DIGEST_VERSION,
    runId: input.runId,
    envelopes: canonicalEnvelopes(input.envelopes),
  });
}

export async function deriveSettlementPayloadDigest(input: {
  runId: string;
  envelopes: readonly QuotaSettlementEnvelopeShape[];
}): Promise<string> {
  return sha256Hex(canonicalSettlementPayload(input));
}

/* -------------------------------------------------------------------------- */
/* Whole-payload digest (P0, Phase 1A-6c)                                     */
/* -------------------------------------------------------------------------- */

export const INGEST_PAYLOAD_DIGEST_VERSION = "matches-sync-payload-v1";

export type IngestDigestTeam = {
  providerId: string;
  name: string;
  logoUrl?: string | null;
};

export type IngestDigestFixture = {
  provider: string;
  providerFixtureId: string;
  competitionId: string;
  kickoffAt: string;
  status: string;
  round?: string | null;
  homeTeam: IngestDigestTeam;
  awayTeam: IngestDigestTeam;
};

export type IngestDigestResult = {
  competitionId: string;
  provider: string;
  supported: boolean;
  success: boolean;
  fixtures: readonly IngestDigestFixture[];
  errorClass?: string | null;
};

export type IngestPayloadDigestInput = {
  runId?: string | null;
  startedAt: string;
  completedAt: string;
  windowFrom: string;
  windowTo: string;
  requestCounts: {
    apiFootball: number;
    footballData: number;
  };
  results: readonly IngestDigestResult[];
  quota?: readonly QuotaSettlementEnvelopeShape[] | null;
  tags?: readonly string[] | null;
};

function canonicalDigestTeam(team: IngestDigestTeam) {
  return {
    providerId: team.providerId,
    name: team.name,
    logoUrl: team.logoUrl ?? null,
  };
}

function canonicalDigestResult(result: IngestDigestResult) {
  return {
    competitionId: result.competitionId,
    provider: result.provider,
    supported: result.supported,
    success: result.success,
    errorClass: result.errorClass ?? null,
    fixtures: result.fixtures.map((fixture) => ({
      provider: fixture.provider,
      providerFixtureId: fixture.providerFixtureId,
      competitionId: fixture.competitionId,
      kickoffAt: fixture.kickoffAt,
      status: fixture.status,
      round: fixture.round ?? null,
      homeTeam: canonicalDigestTeam(fixture.homeTeam),
      awayTeam: canonicalDigestTeam(fixture.awayTeam),
    })),
  };
}

/**
 * Total order for the canonical payload. Result order is not semantic, so
 * every result is ordered by its canonical content, not only by
 * (competitionId, provider). Two inputs that differ only in result order would
 * otherwise share a digest while still producing different `error_summary`
 * truncation. Ingest applies the same ordering to both fixture writes and
 * summary/error recording.
 */
export function canonicalIngestResults<T extends IngestDigestResult>(
  results: readonly T[],
): T[] {
  const keyed = results.map((result) => ({
    result,
    key: JSON.stringify(canonicalDigestResult(result)),
  }));
  keyed.sort((left, right) => {
    if (left.result.competitionId !== right.result.competitionId) {
      return left.result.competitionId < right.result.competitionId ? -1 : 1;
    }
    if (left.result.provider !== right.result.provider) {
      return left.result.provider < right.result.provider ? -1 : 1;
    }
    if (left.key !== right.key) return left.key < right.key ? -1 : 1;
    return 0;
  });
  return keyed.map(({ result }) => result);
}

export function canonicalIngestTags(tags: readonly string[]): string[] {
  return [...tags].sort();
}

/**
 * Canonical encoding of the WHOLE Ingest payload (P0). The earlier
 * settlement digest only covered quota envelopes; two payloads could differ in
 * fixtures, timestamps, request counts or provider errors while colliding on
 * the settlement digest. Everything Ingest applies or records is pinned here:
 *
 *   * run identity and window instants/dates, request counts;
 *   * every competition result (provider, supported, success, errorClass);
 *   * every fixture including both teams, status and round;
 *   * the canonical quota envelopes and the sorted audit tags.
 *
 * Result order and tag order are not semantic (each result is applied by
 * competition id), so they are sorted for a stable canonical form. Fixtures
 * inside one result keep their order because Ingest applies them in order and
 * a reordering can change which duplicate row wins.
 */
export function canonicalIngestPayload(input: IngestPayloadDigestInput): string {
  const results = canonicalIngestResults(input.results).map(canonicalDigestResult);

  return JSON.stringify({
    version: INGEST_PAYLOAD_DIGEST_VERSION,
    runId: input.runId ?? null,
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    windowFrom: input.windowFrom,
    windowTo: input.windowTo,
    requestCounts: {
      apiFootball: input.requestCounts.apiFootball,
      footballData: input.requestCounts.footballData,
    },
    results,
    quota: input.quota ? canonicalEnvelopes(input.quota) : [],
    tags: input.tags ? canonicalIngestTags(input.tags) : [],
  });
}

export async function deriveIngestPayloadDigest(
  input: IngestPayloadDigestInput,
): Promise<string> {
  return sha256Hex(canonicalIngestPayload(input));
}

/**
 * The sidecar generates one run id per run and reuses it for claims, retries
 * and settlement. The Ledger never trusts it as a day boundary or a clock, but
 * it is the stable idempotency half of `runId + digest`.
 */
export function isQuotaRunId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,120}$/.test(value);
}

export function isQuotaOwnerToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(value);
}

export function isQuotaDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parsePlanItem(value: unknown): QuotaPlanItem | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { leagueId?: unknown; season?: unknown };
  if (
    !Number.isInteger(record.leagueId) ||
    (record.leagueId as number) <= 0 ||
    !Number.isInteger(record.season) ||
    (record.season as number) <= 0 ||
    (record.season as number) > 9999
  ) {
    return null;
  }
  return { leagueId: record.leagueId as number, season: record.season as number };
}

/**
 * Strict, shape-only parsing shared by Ingest and the claim/settlement routes.
 * The Ledger still owns the semantic checks (plan prefix, epoch, day, counters);
 * this only guarantees the envelope is the bounded primitive shape the
 * canonical digest and SQL can consume. Unknown fields are ignored, but a
 * malformed known field rejects the whole payload — never a coerced value.
 */
export function parseQuotaSettlementEnvelope(
  value: unknown,
): QuotaSettlementEnvelopeShape | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.reservationId !== "string" ||
    record.reservationId.length < 1 ||
    record.reservationId.length > 200 ||
    !isQuotaOwnerToken(record.ownerToken) ||
    !isQuotaDay(record.quotaDay) ||
    !isNonNegativeSafeInteger(record.consumed)
  ) {
    return null;
  }
  if (
    record.phase !== undefined &&
    record.phase !== "catalog" &&
    record.phase !== "fixtures"
  ) {
    return null;
  }
  if (
    record.planDigest !== undefined &&
    record.planDigest !== null &&
    (typeof record.planDigest !== "string" || record.planDigest.length > 200)
  ) {
    return null;
  }
  if (
    record.providerRemainingAfter !== undefined &&
    record.providerRemainingAfter !== null &&
    !isNonNegativeSafeInteger(record.providerRemainingAfter)
  ) {
    return null;
  }

  let reportedItems: QuotaPlanItem[] | null | undefined;
  if (record.reportedItems !== undefined && record.reportedItems !== null) {
    if (!Array.isArray(record.reportedItems) || record.reportedItems.length > 100) {
      return null;
    }
    const seen = new Set<string>();
    const items: QuotaPlanItem[] = [];
    for (const item of record.reportedItems) {
      const parsed = parsePlanItem(item);
      if (!parsed) return null;
      const key = `${parsed.leagueId}:${parsed.season}`;
      if (seen.has(key)) return null;
      seen.add(key);
      items.push(parsed);
    }
    reportedItems = items;
  }

  return {
    reservationId: record.reservationId,
    ownerToken: record.ownerToken,
    quotaDay: record.quotaDay,
    consumed: record.consumed,
    planDigest: (record.planDigest as string | null | undefined) ?? null,
    reportedItems: reportedItems ?? null,
    providerRemainingAfter:
      (record.providerRemainingAfter as number | null | undefined) ?? null,
  };
}

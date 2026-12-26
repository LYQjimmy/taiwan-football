import "server-only";

import { getD1 } from "../../db";

/**
 * Phase 1A-6b-1 — quota ledger core.
 *
 * This module is intentionally not wired into the sidecar or the ingest route
 * yet (that is 1A-6b-2). It implements the design in
 * `docs/phase0/matches-quota-governance-design.md` §6–§8 at the data layer:
 *
 *   * one `quota_ledger` row per provider and UTC day, bootstrapped by a claim;
 *   * deterministic reservation ids and request digests;
 *   * a cross-instance lease in the existing `pipeline_leases` table;
 *   * atomic claim (lease + guard + reservation + debit in one D1 batch);
 *   * exactly-once settlement with lease-epoch fencing;
 *   * monotonic observations and the conservative `external_upper` bound;
 *   * purpose counters and a `counter_mismatch` guard;
 *   * no release, no expiry sweep, no automatic refund (R-08).
 *
 * Every exported entry point accepts an explicit `database` and `now`, so the
 * tests can use an isolated SQLite database and a fake clock. Production code
 * uses the existing `getD1()` seam.
 */

import {
  canonicalIngestPayload,
  canonicalPlanItems,
  canonicalSettlementPayload,
  deriveIngestPayloadDigest,
  derivePlanDigest,
  deriveSettlementPayloadDigest,
  isQuotaOwnerToken,
  isQuotaRunId,
  sha256Hex,
} from "./quota-contract";
import type {
  QuotaPhase,
  QuotaPlanItem,
  QuotaProvider,
  QuotaPurpose,
  QuotaSettlementEnvelopeShape,
} from "./quota-contract";

export type { QuotaPhase, QuotaPlanItem, QuotaProvider, QuotaPurpose };
export {
  canonicalIngestPayload,
  canonicalPlanItems,
  canonicalSettlementPayload,
  deriveIngestPayloadDigest,
  derivePlanDigest,
  deriveSettlementPayloadDigest,
  isQuotaOwnerToken,
  isQuotaRunId,
};

export const QUOTA_LEASE_NAME = "matches-sidecar-sync";
export const DEFAULT_LEASE_TTL_MS = 20 * 60 * 1_000;

export type QuotaEnforcement = "daily" | "rate_only";
export type QuotaObservationSource = "status" | "header" | "config";

export type QuotaErrorCode =
  | "quota_denied"
  | "quota_unknown"
  | "quota_store_unavailable"
  | "quota_rate_limited"
  | "quota_provider_exhausted"
  | "quota_day_boundary"
  | "quota_counter_mismatch"
  | "limit_reduced"
  | "cap_exceeded"
  | "cap_invalid"
  | "sync_in_progress"
  | "lease_lost"
  | "lease_expired"
  | "subrequest_budget_exhausted"
  | "catalog_unavailable"
  | "catalog_incomplete"
  | "no_required_seasons"
  | "plan_mismatch"
  | "consumed_mismatch"
  | "day_mismatch"
  | "observation_invalid"
  | "phase_mismatch"
  | "quota_required"
  | "run_conflict"
  | "reservation_conflict"
  | "reservation_closed"
  | "reservation_not_found"
  | "mode_not_implemented"
  | "quota_not_applicable"
  | "quota_policy_invalid";

const STATUS_BY_CODE: Record<QuotaErrorCode, number> = {
  quota_denied: 200,
  quota_unknown: 200,
  quota_store_unavailable: 500,
  quota_rate_limited: 429,
  quota_provider_exhausted: 200,
  quota_day_boundary: 200,
  quota_counter_mismatch: 200,
  limit_reduced: 200,
  cap_exceeded: 200,
  cap_invalid: 400,
  sync_in_progress: 409,
  lease_lost: 409,
  lease_expired: 409,
  subrequest_budget_exhausted: 200,
  catalog_unavailable: 200,
  catalog_incomplete: 200,
  no_required_seasons: 200,
  plan_mismatch: 409,
  consumed_mismatch: 409,
  day_mismatch: 409,
  observation_invalid: 409,
  phase_mismatch: 409,
  quota_required: 400,
  run_conflict: 409,
  reservation_conflict: 409,
  reservation_closed: 409,
  reservation_not_found: 404,
  mode_not_implemented: 400,
  quota_not_applicable: 400,
  quota_policy_invalid: 400,
};

export class QuotaInputError extends Error {
  readonly code: QuotaErrorCode;

  constructor(code: QuotaErrorCode, message: string) {
    super(message);
    this.name = "QuotaInputError";
    this.code = code;
  }
}

export class QuotaStoreError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "QuotaStoreError";
    if (options && "cause" in options) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return isNonNegativeSafeInteger(value) && value > 0;
}

function toInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function requireNonNegativeInteger(value: unknown, field: string): number {
  const parsed = toInteger(value);
  if (parsed === null || parsed < 0) {
    throw new QuotaInputError("quota_policy_invalid", `${field} must be a non-negative integer`);
  }
  return parsed;
}

function assertQuotaDay(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new QuotaInputError("quota_policy_invalid", "quotaDay must be YYYY-MM-DD (UTC)");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new QuotaInputError("quota_policy_invalid", "quotaDay is not a valid UTC date");
  }
  return value;
}

function assertInstant(value: string, field: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new QuotaInputError(
      "quota_policy_invalid",
      `${field} must be a canonical UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)`,
    );
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new QuotaInputError("quota_policy_invalid", `${field} is not a valid UTC instant`);
  }
  return value;
}

function addMilliseconds(instant: string, milliseconds: number): string {
  return new Date(Date.parse(instant) + milliseconds).toISOString();
}

function endOfQuotaDay(quotaDay: string): string {
  return `${quotaDay}T23:59:59.999Z`;
}

/**
 * An observation belongs to the UTC day in which it was taken. Attributing a
 * newer sample to another day would let a wrong-day counter re-open capacity.
 */
function assertObservationDay(
  observation: QuotaObservation,
  quotaDay: string,
): void {
  if (observation.observedAt.slice(0, 10) !== quotaDay) {
    throw new QuotaInputError(
      "day_mismatch",
      "observation.observedAt is not on the observation quota day",
    );
  }
}

function isAssertionFailure(error: unknown): boolean {
  const cause =
    error instanceof QuotaStoreError
      ? (error as Error & { cause?: unknown }).cause
      : error;
  const message = cause instanceof Error ? cause.message : String(cause ?? "");
  return /quota_ledger_assertions/.test(message);
}

function affectedRows(result: D1Result<Record<string, unknown>> | undefined): number | null {
  const changes = result?.meta?.changes;
  return typeof changes === "number" ? changes : null;
}

function resultRows<T>(result: D1Result<Record<string, unknown>> | undefined): T[] {
  return (result?.results ?? []) as unknown as T[];
}

async function resolveDatabase(database: D1Database | undefined): Promise<D1Database> {
  if (database) return database;
  try {
    return await getD1();
  } catch (error) {
    throw new QuotaStoreError("quota database binding is unavailable", { cause: error });
  }
}

async function runBatch(
  database: D1Database,
  statements: D1PreparedStatement[],
): Promise<D1Result<Record<string, unknown>>[]> {
  try {
    return await database.batch<Record<string, unknown>>(statements);
  } catch (error) {
    throw new QuotaStoreError("quota batch failed", { cause: error });
  }
}

/* -------------------------------------------------------------------------- */
/* Policy                                                                     */
/* -------------------------------------------------------------------------- */

export type QuotaCaps = {
  schedule: number;
  retry: number;
  manual: number;
};

export type QuotaPolicy = {
  provider: QuotaProvider;
  enforcement: QuotaEnforcement;
  limitTotal: number | null;
  caps: QuotaCaps;
  safetyBuffer: number;
  leaseTtlMs: number;
};

export type QuotaPolicyInput = {
  provider: QuotaProvider;
  enforcement?: QuotaEnforcement;
  limitTotal?: number | null;
  caps?: Partial<QuotaCaps>;
  fractions?: Partial<QuotaCaps>;
  safetyBuffer?: number;
  leaseTtlMs?: number;
};

/**
 * Resolve and validate an explicit policy. There is deliberately no default
 * 60/20/10/10 split: the worked example in the design is a test value, not a
 * product constant. A caller that cannot name its caps fails closed.
 */
export function resolveQuotaPolicy(input: QuotaPolicyInput): QuotaPolicy {
  if (input.provider !== "api_football" && input.provider !== "football_data") {
    throw new QuotaInputError("quota_policy_invalid", "unknown provider");
  }

  const enforcement = input.enforcement ??
    (input.provider === "api_football" ? "daily" : "rate_only");

  if (input.provider === "api_football" && enforcement !== "daily") {
    throw new QuotaInputError(
      "quota_policy_invalid",
      "api_football must use daily enforcement",
    );
  }
  if (input.provider === "football_data" && enforcement !== "rate_only") {
    throw new QuotaInputError(
      "quota_policy_invalid",
      "football_data must use rate_only enforcement",
    );
  }

  const leaseTtlMs = input.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  if (
    !isPositiveSafeInteger(leaseTtlMs) ||
    leaseTtlMs > DEFAULT_LEASE_TTL_MS
  ) {
    throw new QuotaInputError(
      "quota_policy_invalid",
      `leaseTtlMs must be an integer between 1 and ${DEFAULT_LEASE_TTL_MS}`,
    );
  }

  if (input.provider === "football_data") {
    if (input.limitTotal !== undefined && input.limitTotal !== null) {
      throw new QuotaInputError(
        "quota_policy_invalid",
        "football_data has no daily limit in this design",
      );
    }
    return {
      provider: "football_data",
      enforcement: "rate_only",
      limitTotal: null,
      caps: { schedule: 0, retry: 0, manual: 0 },
      safetyBuffer: 0,
      leaseTtlMs,
    };
  }

  const limitTotal = input.limitTotal ?? null;
  if (limitTotal !== null && !isPositiveSafeInteger(limitTotal)) {
    throw new QuotaInputError(
      "quota_policy_invalid",
      "limitTotal must be null or a positive integer",
    );
  }

  let caps: QuotaCaps;
  if (input.fractions) {
    if (limitTotal === null) {
      throw new QuotaInputError(
        "cap_invalid",
        "fractional caps require a known limitTotal",
      );
    }
    const { schedule = 0, retry = 0, manual = 0 } = input.fractions;
    for (const [name, fraction] of [
      ["schedule", schedule],
      ["retry", retry],
      ["manual", manual],
    ] as const) {
      if (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0) {
        throw new QuotaInputError("cap_invalid", `${name} fraction must be >= 0`);
      }
    }
    if (schedule + retry + manual > 1) {
      throw new QuotaInputError("cap_invalid", "cap fractions may not exceed 1");
    }
    caps = {
      schedule: Math.ceil(schedule * limitTotal),
      retry: Math.ceil(retry * limitTotal),
      manual: Math.ceil(manual * limitTotal),
    };
  } else {
    if (!input.caps) {
      throw new QuotaInputError(
        "cap_invalid",
        "explicit caps are required (there is no built-in policy)",
      );
    }
    if (
      input.caps.schedule === undefined ||
      input.caps.retry === undefined ||
      input.caps.manual === undefined
    ) {
      throw new QuotaInputError("cap_invalid", "all three caps are required");
    }
    caps = {
      schedule: requireNonNegativeInteger(input.caps.schedule, "caps.schedule"),
      retry: requireNonNegativeInteger(input.caps.retry, "caps.retry"),
      manual: requireNonNegativeInteger(input.caps.manual, "caps.manual"),
    };
  }

  let safetyBuffer: number;
  if (input.safetyBuffer !== undefined) {
    safetyBuffer = requireNonNegativeInteger(input.safetyBuffer, "safetyBuffer");
  } else if (input.fractions && limitTotal !== null) {
    safetyBuffer = Math.max(
      0,
      limitTotal - caps.schedule - caps.retry - caps.manual,
    );
  } else {
    safetyBuffer = 0;
  }

  if (
    limitTotal !== null &&
    caps.schedule + caps.retry + caps.manual + safetyBuffer > limitTotal
  ) {
    throw new QuotaInputError(
      "cap_invalid",
      "caps plus safetyBuffer exceed limitTotal",
    );
  }

  return {
    provider: "api_football",
    enforcement: "daily",
    limitTotal,
    caps,
    safetyBuffer,
    leaseTtlMs,
  };
}

/* -------------------------------------------------------------------------- */
/* Observations                                                               */
/* -------------------------------------------------------------------------- */

export type QuotaObservation = {
  used: number;
  limit: number | null;
  observedAt: string;
  source: QuotaObservationSource;
};

/**
 * `/status`: `requests.current` is the number of requests already used and
 * `requests.limit_day` is the allocation. Remaining is `limit_day - current`;
 * it is never computed as "used".
 */
export function observationFromStatus(
  status: unknown,
  observedAt: string,
): QuotaObservation {
  assertInstant(observedAt, "observedAt");
  const requests = (status as { requests?: Record<string, unknown> } | null)?.requests;
  const used = toInteger(requests?.current);
  const limit = toInteger(requests?.limit_day);
  if (used === null || used < 0) {
    throw new QuotaInputError("quota_unknown", "requests.current is missing or unparsable");
  }
  if (limit === null || limit <= 0) {
    throw new QuotaInputError("quota_unknown", "requests.limit_day is missing or unparsable");
  }
  if (used > limit) {
    // `current` above `limit_day` cannot be a real daily counter. Rejecting it
    // is safer than storing a negative remaining or re-opening capacity.
    throw new QuotaInputError(
      "observation_invalid",
      "requests.current exceeds requests.limit_day",
    );
  }
  return { used, limit, observedAt, source: "status" };
}

/**
 * Daily headers expose REMAINING, not used. Converting here is the only place
 * the subtraction is allowed, so a stale caller cannot confuse the two.
 */
export function observationFromDailyHeaders(
  headers: Headers | Record<string, string | null | undefined>,
  observedAt: string,
): QuotaObservation | null {
  assertInstant(observedAt, "observedAt");
  const read = (name: string) => {
    if (headers instanceof Headers) return headers.get(name);
    const entry = Object.entries(headers).find(
      ([key]) => key.toLowerCase() === name.toLowerCase(),
    );
    return entry?.[1] ?? null;
  };
  const remaining = toInteger(read("x-ratelimit-requests-remaining"));
  const limit = toInteger(read("x-ratelimit-requests-limit"));
  if (
    remaining === null ||
    limit === null ||
    limit <= 0 ||
    remaining < 0 ||
    remaining > limit
  ) {
    // `remaining > limit` is internally contradictory (it implies negative
    // usage). Treat the header as unusable instead of clamping it to zero.
    return null;
  }
  return {
    used: limit - remaining,
    limit,
    observedAt,
    source: "header",
  };
}

export function normalizeObservation(input: QuotaObservation): QuotaObservation {
  if (!isNonNegativeSafeInteger(input.used)) {
    throw new QuotaInputError("quota_unknown", "observation.used must be a non-negative integer");
  }
  if (input.limit !== null && !isPositiveSafeInteger(input.limit)) {
    throw new QuotaInputError("quota_unknown", "observation.limit must be null or positive");
  }
  if (input.limit !== null && input.used > input.limit) {
    throw new QuotaInputError(
      "observation_invalid",
      "observation.used must not exceed observation.limit",
    );
  }
  if (
    input.source !== "status" &&
    input.source !== "header" &&
    input.source !== "config"
  ) {
    throw new QuotaInputError("quota_unknown", "unknown observation source");
  }
  assertInstant(input.observedAt, "observation.observedAt");
  return {
    used: input.used,
    limit: input.limit,
    observedAt: input.observedAt,
    source: input.source,
  };
}

/* -------------------------------------------------------------------------- */
/* Plan and id derivation                                                     */
/* -------------------------------------------------------------------------- */

function planItemFromUnknown(value: unknown): QuotaPlanItem {
  if (!value || typeof value !== "object") {
    throw new QuotaInputError("plan_mismatch", "plan item must be an object");
  }
  const leagueId = toInteger((value as { leagueId?: unknown }).leagueId);
  const season = toInteger((value as { season?: unknown }).season);
  if (leagueId === null || leagueId <= 0) {
    throw new QuotaInputError("plan_mismatch", "plan item leagueId must be positive");
  }
  if (season === null || season <= 0 || season > 9999) {
    throw new QuotaInputError("plan_mismatch", "plan item season must be a valid year");
  }
  return { leagueId, season };
}

export function normalizePlanItems(items: unknown): QuotaPlanItem[] {
  if (!Array.isArray(items) || items.length === 0) {
    throw new QuotaInputError("plan_mismatch", "the required plan must not be empty");
  }
  const seen = new Set<string>();
  return items.map((item) => {
    const parsed = planItemFromUnknown(item);
    const key = `${parsed.leagueId}:${parsed.season}`;
    if (seen.has(key)) {
      throw new QuotaInputError("plan_mismatch", "plan contains a duplicate league/season");
    }
    seen.add(key);
    return parsed;
  });
}

export function normalizeReportedPlanItems(items: unknown): QuotaPlanItem[] {
  if (items === undefined || items === null) return [];
  if (!Array.isArray(items)) {
    throw new QuotaInputError("plan_mismatch", "reported items must be an array");
  }
  const seen = new Set<string>();
  return items.map((item) => {
    const parsed = planItemFromUnknown(item);
    const key = `${parsed.leagueId}:${parsed.season}`;
    if (seen.has(key)) {
      throw new QuotaInputError("plan_mismatch", "reported items contain a duplicate");
    }
    seen.add(key);
    return parsed;
  });
}

export async function deriveReservationId(input: {
  ownerToken: string;
  purpose: QuotaPurpose;
  provider: QuotaProvider;
  quotaDay: string;
  phase: QuotaPhase;
}): Promise<string> {
  return `qr_${await sha256Hex(
    [
      "quota-reservation-v1",
      input.ownerToken,
      input.purpose,
      input.provider,
      input.quotaDay,
      input.phase,
    ].join("\n"),
  )}`;
}

export async function deriveRequestDigest(input: {
  provider: QuotaProvider;
  purpose: QuotaPurpose;
  phase: QuotaPhase;
  ownerToken: string;
  quotaDay: string;
  requested: number;
  planDigest: string | null;
  planItems: string | null;
}): Promise<string> {
  return sha256Hex(
    [
      "quota-request-v1",
      input.provider,
      input.purpose,
      input.phase,
      input.ownerToken,
      input.quotaDay,
      String(input.requested),
      input.planDigest ?? "",
      input.planItems ?? "",
    ].join("\n"),
  );
}

/* -------------------------------------------------------------------------- */
/* Row types and views                                                        */
/* -------------------------------------------------------------------------- */

export type QuotaLedgerRow = {
  provider: string;
  quota_day: string;
  enforcement: string;
  limit_total: number | null;
  used: number;
  reserved: number;
  external_upper: number;
  unused_returned: number;
  used_schedule: number;
  used_retry: number;
  used_manual: number;
  reserved_schedule: number;
  reserved_retry: number;
  reserved_manual: number;
  provider_used: number | null;
  provider_limit_seen: number | null;
  observed_at: string | null;
  observation_source: string | null;
  overcommitted: number;
  counter_mismatch: number;
  updated_at: string;
};

export type QuotaLedgerView = {
  provider: QuotaProvider;
  quotaDay: string;
  enforcement: QuotaEnforcement;
  limitTotal: number | null;
  used: number;
  reserved: number;
  externalUpper: number;
  unusedReturned: number;
  purposeUsed: { schedule: number; retry: number; manual: number };
  purposeReserved: { schedule: number; retry: number; manual: number };
  providerUsed: number | null;
  providerLimitSeen: number | null;
  providerRemaining: number | null;
  observedAt: string | null;
  observationSource: string | null;
  overcommitted: boolean;
  counterMismatch: boolean;
  safetyBuffer: number;
  availableLedger: number | null;
  availableProvider: number | null;
  available: number | null;
};

export function toQuotaLedgerView(
  row: QuotaLedgerRow,
  safetyBuffer = 0,
): QuotaLedgerView {
  const availableLedger = row.limit_total === null
    ? null
    : row.limit_total - row.used - row.reserved - row.external_upper - safetyBuffer;
  const providerRemaining =
    row.provider_limit_seen !== null && row.provider_used !== null
      ? row.provider_limit_seen - row.provider_used
      : null;
  const availableProvider = providerRemaining === null
    ? null
    : providerRemaining - safetyBuffer;
  const available = availableLedger === null
    ? availableProvider
    : availableProvider === null
      ? availableLedger
      : Math.min(availableLedger, availableProvider);

  return {
    provider: row.provider as QuotaProvider,
    quotaDay: row.quota_day,
    enforcement: row.enforcement as QuotaEnforcement,
    limitTotal: row.limit_total,
    used: row.used,
    reserved: row.reserved,
    externalUpper: row.external_upper,
    unusedReturned: row.unused_returned,
    purposeUsed: {
      schedule: row.used_schedule,
      retry: row.used_retry,
      manual: row.used_manual,
    },
    purposeReserved: {
      schedule: row.reserved_schedule,
      retry: row.reserved_retry,
      manual: row.reserved_manual,
    },
    providerUsed: row.provider_used,
    providerLimitSeen: row.provider_limit_seen,
    providerRemaining,
    observedAt: row.observed_at,
    observationSource: row.observation_source,
    overcommitted: row.overcommitted === 1,
    counterMismatch: row.counter_mismatch === 1,
    safetyBuffer,
    availableLedger,
    availableProvider,
    available,
  };
}

type QuotaReservationRow = {
  reservation_id: string;
  provider: string;
  quota_day: string;
  purpose: QuotaPurpose;
  phase: QuotaPhase;
  owner_token: string;
  lease_epoch: string;
  requested: number;
  request_digest: string;
  plan_digest: string | null;
  plan_items: string | null;
  settlement_digest: string | null;
  consumed: number | null;
  provider_remaining_after: number | null;
  state: "reserved" | "settled";
  debited: number;
  ledger_applied_at: string | null;
  run_id: string | null;
  created_at: string;
  expires_at: string;
  settled_at: string | null;
};

type LeaseRow = {
  owner_token: string;
  acquired_at: string;
  expires_at: string;
};

/* -------------------------------------------------------------------------- */
/* Observation recording                                                      */
/* -------------------------------------------------------------------------- */

export type QuotaObservationInput = {
  provider: QuotaProvider;
  quotaDay: string;
  observation: QuotaObservation;
  policy: QuotaPolicy;
  database?: D1Database;
  now?: string;
};

export type QuotaObservationResult = {
  applied: boolean;
  ledger: QuotaLedgerView | null;
};

function observationLedgerInsertStatement(
  database: D1Database,
  provider: QuotaProvider,
  quotaDay: string,
  enforcement: QuotaEnforcement,
  limitTotal: number | null,
  source: string,
): D1PreparedStatement {
  return database.prepare(`
    INSERT INTO quota_ledger (
      provider, quota_day, enforcement, limit_total, observation_source
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(provider, quota_day) DO NOTHING
  `).bind(provider, quotaDay, enforcement, limitTotal ?? null, source);
}

function observationUpdateStatement(
  database: D1Database,
  provider: QuotaProvider,
  quotaDay: string,
  observation: QuotaObservation | null,
  now: string,
): D1PreparedStatement {
  return database.prepare(`
    UPDATE quota_ledger
    SET provider_used = ?,
        provider_limit_seen = COALESCE(?, provider_limit_seen),
        limit_total = CASE
          WHEN ? IS NOT NULL AND enforcement = 'daily' THEN ?
          ELSE limit_total
        END,
        observed_at = ?,
        observation_source = ?,
        external_upper = MAX(0, ? - used),
        overcommitted = CASE
          WHEN enforcement = 'daily'
           AND COALESCE(?, limit_total) IS NOT NULL
           AND used + reserved + MAX(0, ? - used) > COALESCE(?, limit_total)
          THEN 1 ELSE 0 END,
        updated_at = ?
    WHERE provider = ? AND quota_day = ?
      AND ? = 1
      AND (observed_at IS NULL OR ? > observed_at)
      -- A newer sample may not report fewer provider requests than an older
      -- sample on the same UTC day. That is an unexplained regression, not a
      -- rollover, and it must not re-open capacity.
      AND (provider_used IS NULL OR ? >= provider_used)
  `).bind(
    observation?.used ?? null,
    observation?.limit ?? null,
    observation?.limit ?? null,
    observation?.limit ?? null,
    observation?.observedAt ?? null,
    observation?.source ?? null,
    observation?.used ?? null,
    observation?.limit ?? null,
    observation?.used ?? null,
    observation?.limit ?? null,
    now,
    provider,
    quotaDay,
    observation ? 1 : 0,
    observation?.observedAt ?? null,
    observation?.used ?? null,
  );
}

/**
 * A same-day counter regression is rejected as an error, not silently treated
 * as stale. The assertion insert only matches when the sample is newer than
 * the stored observation yet lower than the stored provider count, which makes
 * the CHECK fail and rolls the whole batch back.
 */
function observationAssertionStatement(
  database: D1Database,
  provider: QuotaProvider,
  quotaDay: string,
  observation: QuotaObservation | null,
): D1PreparedStatement {
  return database.prepare(`
    INSERT INTO quota_ledger_assertions (id)
    SELECT 1 FROM quota_ledger
    WHERE provider = ? AND quota_day = ?
      AND ? = 1
      AND provider_used IS NOT NULL
      AND ? < provider_used
      AND ? > COALESCE(observed_at, '')
  `).bind(
    provider,
    quotaDay,
    observation ? 1 : 0,
    observation?.used ?? null,
    observation?.observedAt ?? null,
  );
}

function counterSelfCheckStatement(
  database: D1Database,
  provider: QuotaProvider,
  quotaDay: string,
): D1PreparedStatement {
  return database.prepare(`
    UPDATE quota_ledger
    SET counter_mismatch = CASE
      WHEN used_schedule + used_retry + used_manual <> used
        OR reserved_schedule + reserved_retry + reserved_manual <> reserved
      THEN 1 ELSE counter_mismatch END
    WHERE provider = ? AND quota_day = ?
  `).bind(provider, quotaDay);
}

async function selectLedger(
  database: D1Database,
  provider: QuotaProvider,
  quotaDay: string,
): Promise<QuotaLedgerRow | null> {
  try {
    return await database
      .prepare("SELECT * FROM quota_ledger WHERE provider = ? AND quota_day = ?")
      .bind(provider, quotaDay)
      .first<QuotaLedgerRow>();
  } catch (error) {
    throw new QuotaStoreError("quota ledger read failed", { cause: error });
  }
}

export async function readQuotaLedger(input: {
  provider: QuotaProvider;
  quotaDay: string;
  safetyBuffer?: number;
  database?: D1Database;
}): Promise<QuotaLedgerView | null> {
  assertQuotaDay(input.quotaDay);
  const database = await resolveDatabase(input.database);
  const row = await selectLedger(database, input.provider, input.quotaDay);
  return row ? toQuotaLedgerView(row, input.safetyBuffer ?? 0) : null;
}

/**
 * Apply an observation on its own. Claims use the same statements internally;
 * this entry point exists for reconciliation and for the Q-24..Q-33 checks.
 * A stale observation is discarded in full (`applied: false`).
 */
export async function recordQuotaObservation(
  input: QuotaObservationInput,
): Promise<QuotaObservationResult> {
  const provider = input.provider;
  const quotaDay = assertQuotaDay(input.quotaDay);
  const observation = normalizeObservation(input.observation);
  const now = assertInstant(input.now ?? new Date().toISOString(), "now");
  if (input.policy.provider !== provider) {
    throw new QuotaInputError("quota_policy_invalid", "policy provider does not match");
  }
  if (provider === "api_football" && input.policy.enforcement !== "daily") {
    throw new QuotaInputError("quota_policy_invalid", "api_football policy must be daily");
  }
  if (provider === "football_data" && input.policy.enforcement !== "rate_only") {
    throw new QuotaInputError("quota_policy_invalid", "football_data policy must be rate_only");
  }

  assertObservationDay(observation, quotaDay);

  const database = await resolveDatabase(input.database);
  const bootstrapSource = observation.limit !== null ? observation.source : "claim";
  let results: D1Result<Record<string, unknown>>[];
  try {
    results = await runBatch(database, [
      observationLedgerInsertStatement(
        database,
        provider,
        quotaDay,
        input.policy.enforcement,
        observation.limit ?? input.policy.limitTotal,
        bootstrapSource,
      ),
      observationUpdateStatement(database, provider, quotaDay, observation, now),
      observationAssertionStatement(database, provider, quotaDay, observation),
      database
        .prepare("SELECT * FROM quota_ledger WHERE provider = ? AND quota_day = ?")
        .bind(provider, quotaDay),
    ]);
  } catch (error) {
    if (isAssertionFailure(error)) {
      throw new QuotaInputError(
        "observation_invalid",
        "a newer observation reported an unexplained same-day counter regression",
      );
    }
    throw error;
  }

  const row = resultRows<QuotaLedgerRow>(results[3])[0];
  if (!row) {
    throw new QuotaStoreError("quota ledger row missing after observation");
  }
  // `applied` reflects whether the guarded UPDATE matched, not whether the
  // stored instant happens to equal the input (a stale write also does).
  const applied = affectedRows(results[1]) === 1;
  return {
    applied,
    ledger: toQuotaLedgerView(row),
  };
}

/* -------------------------------------------------------------------------- */
/* Claim                                                                      */
/* -------------------------------------------------------------------------- */

export type QuotaClaimInput = {
  provider: QuotaProvider;
  purpose: QuotaPurpose;
  phase: QuotaPhase;
  ownerToken: string;
  quotaDay: string;
  requested: number;
  policy: QuotaPolicy;
  planItems?: QuotaPlanItem[] | null;
  planDigest?: string | null;
  observation?: QuotaObservation | null;
  mode?: "A" | "B";
  reservationId?: string;
  database?: D1Database;
  now?: string;
};

export type QuotaClaimGranted = {
  granted: true;
  reservationId: string;
  ownerToken: string;
  provider: QuotaProvider;
  quotaDay: string;
  purpose: QuotaPurpose;
  phase: QuotaPhase;
  requested: number;
  leaseEpoch: string;
  leaseExpiresAt: string;
  debited: true;
  created: boolean;
  replayed: boolean;
  ledger: QuotaLedgerView;
};

export type QuotaClaimDenied = {
  granted: false;
  reason: QuotaErrorCode;
  status: number;
  reservationId?: string;
  leaseKind?: "self" | "other" | "none";
  ledger?: QuotaLedgerView;
};

export type QuotaClaimResult = QuotaClaimGranted | QuotaClaimDenied;

function denial(
  reason: QuotaErrorCode,
  extra: Partial<QuotaClaimDenied> = {},
): QuotaClaimDenied {
  return {
    granted: false,
    reason,
    status: STATUS_BY_CODE[reason],
    ...extra,
  };
}

function purposeCap(policy: QuotaPolicy, purpose: QuotaPurpose): number {
  if (purpose === "schedule") return policy.caps.schedule;
  if (purpose === "retry") return policy.caps.retry;
  return policy.caps.manual;
}

function purposeUsed(row: QuotaLedgerRow, purpose: QuotaPurpose): number {
  if (purpose === "schedule") return row.used_schedule;
  if (purpose === "retry") return row.used_retry;
  return row.used_manual;
}

function purposeReserved(row: QuotaLedgerRow, purpose: QuotaPurpose): number {
  if (purpose === "schedule") return row.reserved_schedule;
  if (purpose === "retry") return row.reserved_retry;
  return row.reserved_manual;
}

function denialReasonFromLedger(
  row: QuotaLedgerRow | null,
  input: QuotaClaimInput,
): QuotaErrorCode {
  if (!row) return "quota_store_unavailable";
  if (row.counter_mismatch === 1) return "quota_counter_mismatch";
  if (row.overcommitted === 1) return "limit_reduced";
  if (row.enforcement === "daily" && row.limit_total === null) return "quota_unknown";
  if (
    purposeUsed(row, input.purpose) +
      purposeReserved(row, input.purpose) +
      input.requested >
    purposeCap(input.policy, input.purpose)
  ) {
    return "cap_exceeded";
  }
  return "quota_denied";
}

function leaseStatement(
  database: D1Database,
  ownerToken: string,
  now: string,
  expiresAt: string,
): D1PreparedStatement {
  return database.prepare(`
    INSERT INTO pipeline_leases (lease_name, owner_token, acquired_at, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(lease_name) DO UPDATE
      SET owner_token = excluded.owner_token,
          acquired_at = CASE
            WHEN pipeline_leases.owner_token = excluded.owner_token
            THEN pipeline_leases.acquired_at
            ELSE excluded.acquired_at
          END,
          expires_at = excluded.expires_at
      WHERE (
              pipeline_leases.expires_at < ?
              AND pipeline_leases.owner_token <> excluded.owner_token
            )
         OR (
              pipeline_leases.owner_token = excluded.owner_token
              AND pipeline_leases.expires_at >= ?
            )
    RETURNING owner_token, acquired_at
  `).bind(QUOTA_LEASE_NAME, ownerToken, now, expiresAt, now, now);
}

export async function claimQuota(input: QuotaClaimInput): Promise<QuotaClaimResult> {
  try {
    return await claimQuotaInternal(input);
  } catch (error) {
    if (error instanceof QuotaInputError) {
      return denial(error.code);
    }
    if (error instanceof QuotaStoreError) {
      const cause = (error as Error & { cause?: unknown }).cause;
      const message = cause instanceof Error ? cause.message : String(cause ?? "");
      // A second envelope for the same (owner, phase) is a caller conflict, not
      // a storage failure. The unique index is the last line of defence.
      if (/UNIQUE constraint failed: quota_reservations\.owner_token/.test(message)) {
        return denial("reservation_conflict");
      }
      if (isAssertionFailure(error)) {
        return denial("observation_invalid");
      }
      return denial("quota_store_unavailable");
    }
    throw error;
  }
}

async function claimQuotaInternal(input: QuotaClaimInput): Promise<QuotaClaimResult> {
  if (input.provider !== "api_football" && input.provider !== "football_data") {
    throw new QuotaInputError("quota_policy_invalid", "unknown provider");
  }
  if (input.policy.provider !== input.provider) {
    throw new QuotaInputError("quota_policy_invalid", "policy provider does not match");
  }
  if (input.provider === "football_data") {
    // §7.5 rule 8: rate_only has no daily total to guard, so 1A-6b never
    // claims for it. Rejecting a claim is fail-closed and prevents an unused
    // reservation from being invented for an audit-only provider.
    throw new QuotaInputError(
      "quota_not_applicable",
      "football_data is rate_only and is not claimed in 1A-6b",
    );
  }
  if (input.mode === "B") {
    throw new QuotaInputError(
      "mode_not_implemented",
      "Mode B is not implemented in 1A-6b; only Mode A exists",
    );
  }
  if (input.phase !== "catalog" && input.phase !== "fixtures") {
    throw new QuotaInputError("quota_policy_invalid", "unknown phase");
  }
  if (
    input.purpose !== "schedule" &&
    input.purpose !== "retry" &&
    input.purpose !== "manual"
  ) {
    throw new QuotaInputError("quota_policy_invalid", "unknown purpose");
  }
  if (!input.ownerToken || typeof input.ownerToken !== "string" || input.ownerToken.length > 200) {
    throw new QuotaInputError("quota_policy_invalid", "ownerToken is required");
  }
  const now = assertInstant(input.now ?? new Date().toISOString(), "now");
  const quotaDay = assertQuotaDay(input.quotaDay);
  // R-01: a new reservation always belongs to the current UTC day. A run that
  // started before 00:00 UTC must not claim under the old day, and a caller
  // cannot mint reservations for a past or future day. Cross-day settlement of
  // an existing envelope stays legal (settleQuota does not apply this rule).
  if (quotaDay !== now.slice(0, 10)) {
    throw new QuotaInputError(
      "quota_day_boundary",
      "a new claim must use the current UTC quota day",
    );
  }
  if (!isPositiveSafeInteger(input.requested)) {
    throw new QuotaInputError("quota_policy_invalid", "requested must be a positive integer");
  }
  const observation = input.observation
    ? normalizeObservation(input.observation)
    : null;
  if (observation) assertObservationDay(observation, quotaDay);

  let planItems: QuotaPlanItem[] | null = null;
  let planItemsJson: string | null = null;
  let planDigest: string | null = null;

  if (input.phase === "catalog") {
    if (input.requested !== 1) {
      throw new QuotaInputError("quota_policy_invalid", "a catalog claim is exactly one unit");
    }
    if (
      (input.planItems && input.planItems.length > 0) ||
      (input.planDigest && input.planDigest.length > 0)
    ) {
      throw new QuotaInputError("plan_mismatch", "a catalog claim has no plan");
    }
  } else {
    planItems = normalizePlanItems(input.planItems);
    planItemsJson = canonicalPlanItems(planItems);
    const derived = await derivePlanDigest(input.provider, quotaDay, planItems);
    if (input.planDigest && input.planDigest !== derived) {
      throw new QuotaInputError("plan_mismatch", "planDigest does not match planItems");
    }
    planDigest = derived;
    if (input.requested !== planItems.length) {
      throw new QuotaInputError(
        "plan_mismatch",
        "Mode A requires requested === |requiredPlan|",
      );
    }
  }

  const reservationId = input.reservationId ??
    await deriveReservationId({
      ownerToken: input.ownerToken,
      purpose: input.purpose,
      provider: input.provider,
      quotaDay,
      phase: input.phase,
    });

  if (!reservationId || reservationId.length > 200) {
    throw new QuotaInputError("quota_policy_invalid", "reservationId is invalid");
  }

  const requestDigest = await deriveRequestDigest({
    provider: input.provider,
    purpose: input.purpose,
    phase: input.phase,
    ownerToken: input.ownerToken,
    quotaDay,
    requested: input.requested,
    planDigest,
    planItems: planItemsJson,
  });

  const database = await resolveDatabase(input.database);
  const expiresAt = addMilliseconds(now, input.policy.leaseTtlMs);
  const reservationExpiresAt = endOfQuotaDay(quotaDay);
  const bootstrapLimit = observation?.limit ?? input.policy.limitTotal;
  const bootstrapSource = observation
    ? observation.source
    : input.policy.limitTotal !== null
      ? "config"
      : "claim";

  const statements: D1PreparedStatement[] = [
    observationLedgerInsertStatement(
      database,
      input.provider,
      quotaDay,
      input.policy.enforcement,
      bootstrapLimit,
      bootstrapSource,
    ),
    observationUpdateStatement(
      database,
      input.provider,
      quotaDay,
      observation,
      now,
    ),
    observationAssertionStatement(database, input.provider, quotaDay, observation),
    counterSelfCheckStatement(database, input.provider, quotaDay),
    leaseStatement(database, input.ownerToken, now, expiresAt),
    database.prepare(`
      SELECT owner_token, acquired_at, expires_at
      FROM pipeline_leases
      WHERE lease_name = ?
    `).bind(QUOTA_LEASE_NAME),
    // R-02: an owner token that still holds an *open* envelope minted under a
    // lease that is no longer live lost its spending right. Count those
    // envelopes so the claim is refused even if this call took over the lease
    // again. Settled envelopes are history, not a spending right.
    database.prepare(`
      SELECT COUNT(*) AS stale
      FROM quota_reservations
      WHERE owner_token = ?
        AND state = 'reserved'
        AND lease_epoch <> (
          SELECT acquired_at FROM pipeline_leases
          WHERE lease_name = ? AND owner_token = ? AND expires_at > ?
        )
    `).bind(input.ownerToken, QUOTA_LEASE_NAME, input.ownerToken, now),
    // Do not let a stale owner keep (and block with) a lease it can never use.
    // Only an open envelope counts: a settled one no longer consumes anything.
    database.prepare(`
      DELETE FROM pipeline_leases
      WHERE lease_name = ?
        AND owner_token = ?
        AND EXISTS (
          SELECT 1 FROM quota_reservations r
          WHERE r.owner_token = ?
            AND r.state = 'reserved'
            AND r.lease_epoch <> (
              SELECT p.acquired_at FROM pipeline_leases p WHERE p.lease_name = ?
            )
        )
    `).bind(QUOTA_LEASE_NAME, input.ownerToken, input.ownerToken, QUOTA_LEASE_NAME),
    database.prepare(`
      SELECT reservation_id, lease_epoch, state, debited
      FROM quota_reservations
      WHERE owner_token = ? AND provider = ? AND quota_day = ? AND purpose = ?
        AND phase = 'catalog'
    `).bind(input.ownerToken, input.provider, quotaDay, input.purpose),
    database.prepare(`
      INSERT INTO quota_reservations (
        reservation_id, provider, quota_day, purpose, phase, owner_token,
        lease_epoch, requested, request_digest, plan_digest, plan_items,
        state, expires_at
      )
      SELECT ?, ?, ?, ?, ?, ?,
             (SELECT acquired_at FROM pipeline_leases
              WHERE lease_name = ? AND owner_token = ? AND expires_at > ?),
             ?, ?, ?, ?, 'reserved', ?
      FROM quota_ledger
      WHERE provider = ? AND quota_day = ?
        AND counter_mismatch = 0
        AND EXISTS (
          SELECT 1 FROM pipeline_leases
          WHERE lease_name = ? AND owner_token = ? AND expires_at > ?
        )
        -- A fixtures claim is the second phase of a specific run: it must
        -- pair with the live, open catalog envelope of the same owner,
        -- provider, day and purpose. A direct fixtures claim is refused.
        AND (
          ? = 'catalog'
          OR EXISTS (
            SELECT 1 FROM quota_reservations c
            WHERE c.owner_token = ?
              AND c.provider = ?
              AND c.quota_day = ?
              AND c.purpose = ?
              AND c.phase = 'catalog'
              AND c.state = 'reserved'
              AND c.debited = 1
              AND c.lease_epoch = (
                SELECT acquired_at FROM pipeline_leases
                WHERE lease_name = ? AND owner_token = ? AND expires_at > ?
              )
          )
        )
        AND (
          enforcement = 'rate_only'
          OR (
            overcommitted = 0
            AND limit_total IS NOT NULL
            AND used + reserved + external_upper + ? <= limit_total - ?
          )
        )
        AND CASE ?
          WHEN 'schedule' THEN used_schedule + reserved_schedule + ? <= ?
          WHEN 'retry' THEN used_retry + reserved_retry + ? <= ?
          ELSE used_manual + reserved_manual + ? <= ?
        END
        AND NOT EXISTS (
          SELECT 1 FROM quota_reservations WHERE reservation_id = ?
        )
    `).bind(
      reservationId,
      input.provider,
      quotaDay,
      input.purpose,
      input.phase,
      input.ownerToken,
      QUOTA_LEASE_NAME,
      input.ownerToken,
      now,
      input.requested,
      requestDigest,
      planDigest,
      planItemsJson,
      reservationExpiresAt,
      input.provider,
      quotaDay,
      QUOTA_LEASE_NAME,
      input.ownerToken,
      now,
      input.phase,
      input.ownerToken,
      input.provider,
      quotaDay,
      input.purpose,
      QUOTA_LEASE_NAME,
      input.ownerToken,
      now,
      input.requested,
      input.policy.safetyBuffer,
      input.purpose,
      input.requested,
      input.policy.caps.schedule,
      input.requested,
      input.policy.caps.retry,
      input.requested,
      input.policy.caps.manual,
      reservationId,
    ),
    database.prepare(`
      UPDATE quota_ledger
      SET reserved = reserved + ?,
          reserved_schedule = reserved_schedule +
            CASE WHEN ? = 'schedule' THEN ? ELSE 0 END,
          reserved_retry = reserved_retry +
            CASE WHEN ? = 'retry' THEN ? ELSE 0 END,
          reserved_manual = reserved_manual +
            CASE WHEN ? = 'manual' THEN ? ELSE 0 END,
          updated_at = ?
      WHERE provider = ? AND quota_day = ?
        AND EXISTS (
          SELECT 1 FROM quota_reservations
          WHERE reservation_id = ? AND state = 'reserved' AND debited = 0
            AND owner_token = ?
            AND lease_epoch = (
              SELECT acquired_at FROM pipeline_leases
              WHERE lease_name = ? AND owner_token = ? AND expires_at > ?
            )
            AND request_digest = ?
        )
    `).bind(
      input.requested,
      input.purpose,
      input.requested,
      input.purpose,
      input.requested,
      input.purpose,
      input.requested,
      now,
      input.provider,
      quotaDay,
      reservationId,
      input.ownerToken,
      QUOTA_LEASE_NAME,
      input.ownerToken,
      now,
      requestDigest,
    ),
    database.prepare(`
      UPDATE quota_reservations
      SET debited = 1
      WHERE reservation_id = ? AND debited = 0 AND state = 'reserved'
        AND owner_token = ?
        AND lease_epoch = (
          SELECT acquired_at FROM pipeline_leases
          WHERE lease_name = ? AND owner_token = ? AND expires_at > ?
        )
        AND request_digest = ?
    `).bind(
      reservationId,
      input.ownerToken,
      QUOTA_LEASE_NAME,
      input.ownerToken,
      now,
      requestDigest,
    ),
    // A refused claim that leaves no open envelope for this owner must not keep
    // the lease: otherwise an unpaired fixtures claim (R-05) or a denied
    // catalog claim blocks every other owner for the whole TTL. A denied
    // fixtures claim whose catalog envelope is still open keeps the lease
    // (R-07), because that envelope still has to be settled by this owner.
    database.prepare(`
      DELETE FROM pipeline_leases
      WHERE lease_name = ?
        AND owner_token = ?
        AND NOT EXISTS (
          SELECT 1 FROM quota_reservations
          WHERE owner_token = ? AND state = 'reserved'
        )
    `).bind(
      QUOTA_LEASE_NAME,
      input.ownerToken,
      input.ownerToken,
    ),
    database.prepare(`
      SELECT reservation_id, owner_token, lease_epoch, request_digest, state,
             requested, consumed, debited
      FROM quota_reservations WHERE reservation_id = ?
    `).bind(reservationId),
    database.prepare(
      "SELECT * FROM quota_ledger WHERE provider = ? AND quota_day = ?",
    ).bind(input.provider, quotaDay),
    database.prepare(`
      SELECT owner_token, acquired_at, expires_at
      FROM pipeline_leases
      WHERE lease_name = ? AND owner_token = ? AND expires_at > ?
    `).bind(QUOTA_LEASE_NAME, input.ownerToken, now),
  ];

  const results = await runBatch(database, statements);
  const leaseUpsert = resultRows<LeaseRow>(results[4])[0] ?? null;
  const leaseDiagnostic = resultRows<LeaseRow>(results[5])[0] ?? null;
  const staleCount = Number(
    (resultRows<{ stale: number }>(results[6])[0] ?? { stale: 0 }).stale,
  );
  const catalogPair =
    resultRows<{
      reservation_id: string;
      lease_epoch: string;
      state: string;
      debited: number;
    }>(results[8])[0] ?? null;
  const insertChanges = affectedRows(results[9]);
  const debitChanges = affectedRows(results[10]);
  const markChanges = affectedRows(results[11]);
  const reservation = resultRows<QuotaReservationRow>(results[13])[0] ?? null;
  const ledgerRow = resultRows<QuotaLedgerRow>(results[14])[0] ?? null;
  const liveLease = resultRows<LeaseRow>(results[15])[0] ?? null;
  const ledgerView = ledgerRow
    ? toQuotaLedgerView(ledgerRow, input.policy.safetyBuffer)
    : undefined;

  if (reservation) {
    if (reservation.state === "settled") {
      return denial("reservation_closed", {
        reservationId,
        ledger: ledgerView,
      });
    }
    if (
      reservation.owner_token !== input.ownerToken ||
      reservation.request_digest !== requestDigest
    ) {
      return denial("reservation_conflict", {
        reservationId,
        ledger: ledgerView,
      });
    }
    if (!liveLease || reservation.lease_epoch !== liveLease.acquired_at) {
      const leaseKind = leaseDiagnostic
        ? leaseDiagnostic.owner_token === input.ownerToken
          ? "self"
          : "other"
        : "none";
      // Q-57: an old owner retrying after takeover is `sync_in_progress`; an
      // owner whose own lease lapsed is `lease_expired`; a vanished lease is
      // also `lease_expired`. In every case the reservation keeps its epoch.
      return denial(leaseKind === "other" ? "sync_in_progress" : "lease_expired", {
        reservationId,
        leaseKind,
        ledger: ledgerView,
      });
    }
    if (reservation.debited !== 1) {
      return denial("quota_store_unavailable", {
        reservationId,
        ledger: ledgerView,
      });
    }
    if (insertChanges === 0 && debitChanges === 0 && markChanges === 0) {
      // Idempotent replay: the original grant is unchanged.
    } else if (insertChanges !== 1 || debitChanges !== 1 || markChanges !== 1) {
      // A partially applied claim is never reported as granted. The guarded
      // statements leave the units un-debited; the caller retries the same id.
      return denial("quota_store_unavailable", {
        reservationId,
        ledger: ledgerView,
      });
    }
    return {
      granted: true,
      reservationId,
      ownerToken: input.ownerToken,
      provider: input.provider,
      quotaDay,
      purpose: input.purpose,
      phase: input.phase,
      requested: reservation.requested,
      leaseEpoch: reservation.lease_epoch,
      leaseExpiresAt: liveLease.expires_at,
      debited: true,
      created: insertChanges === 1,
      replayed: insertChanges === 0,
      ledger: ledgerView ?? toQuotaLedgerView(ledgerRow as QuotaLedgerRow, input.policy.safetyBuffer),
    };
  }

  // No reservation row. Distinguish a lost spending right from a lease refusal
  // or a phase/order violation.
  if (staleCount > 0) {
    // R-02: the owner already holds an envelope minted under a lease that was
    // taken over. Taking the lease again must not restore consumption; the
    // stale envelope keeps its epoch and the lease is released above.
    return denial("lease_lost", {
      reservationId,
      leaseKind: "self",
      ledger: ledgerView,
    });
  }
  if (!leaseUpsert) {
    const leaseKind = leaseDiagnostic
      ? leaseDiagnostic.owner_token === input.ownerToken
        ? "self"
        : "other"
      : "none";
    return denial(
      leaseKind === "self" && leaseDiagnostic
        ? "lease_expired"
        : "sync_in_progress",
      { reservationId, leaseKind, ledger: ledgerView },
    );
  }
  if (input.phase === "fixtures") {
    const paired =
      catalogPair !== null &&
      liveLease !== null &&
      catalogPair.lease_epoch === liveLease.acquired_at &&
      catalogPair.state === "reserved" &&
      catalogPair.debited === 1;
    if (!paired) {
      return denial("phase_mismatch", {
        reservationId,
        leaseKind: "self",
        ledger: ledgerView,
      });
    }
  }

  return denial(denialReasonFromLedger(ledgerRow, input), {
    reservationId,
    leaseKind: "self",
    ledger: ledgerView,
  });
}

/* -------------------------------------------------------------------------- */
/* Settlement                                                                 */
/* -------------------------------------------------------------------------- */

export type QuotaSettlementEnvelope = QuotaSettlementEnvelopeShape;

export type QuotaSettlementInput = {
  runId: string;
  payloadDigest: string;
  envelopes: QuotaSettlementEnvelope[];
  database?: D1Database;
  now?: string;
};

export type QuotaSettlementResultRow = {
  reservationId: string;
  state: "settled";
  replayed: boolean;
  consumed: number;
  ledgerAppliedAt: string;
  providerRemainingAfter: number | null;
};

export type QuotaSettlementSuccess = {
  ok: true;
  results: QuotaSettlementResultRow[];
  ledgers: QuotaLedgerView[];
};

export type QuotaSettlementFailure = {
  ok: false;
  code: QuotaErrorCode;
  status: number;
  message: string;
  reservationId?: string;
};

export type QuotaSettlementResult =
  | QuotaSettlementSuccess
  | QuotaSettlementFailure;

function settlementFailure(
  code: QuotaErrorCode,
  message: string,
  reservationId?: string,
): QuotaSettlementFailure {
  return {
    ok: false,
    code,
    status: STATUS_BY_CODE[code],
    message,
    ...(reservationId ? { reservationId } : {}),
  };
}

function parseStoredPlan(row: QuotaReservationRow): QuotaPlanItem[] {
  if (!row.plan_items) {
    throw new QuotaInputError("plan_mismatch", "fixtures reservation has no stored plan");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.plan_items);
  } catch {
    throw new QuotaInputError("plan_mismatch", "stored plan is not valid JSON");
  }
  return normalizePlanItems(parsed);
}

/**
 * R-06: `payloadDigest` is supplied by the caller, so it is an idempotency key,
 * not proof that the payload is unchanged. A replay is accepted only when it
 * also reproduces the envelope that was recorded at settlement: the consumed
 * count, the plan digest, the reported items (the ordered prefix of the stored
 * plan) and, when asserted, the provider remainder. The stored row stays
 * authoritative either way; nothing is re-applied.
 */
function assertReplayMatchesReservation(
  row: QuotaReservationRow,
  envelope: QuotaSettlementEnvelope,
): void {
  if (row.consumed !== envelope.consumed) {
    throw new QuotaInputError(
      "consumed_mismatch",
      "replay consumed differs from the settled envelope",
    );
  }

  if (row.phase === "catalog") {
    if (
      (envelope.planDigest && envelope.planDigest.length > 0) ||
      (envelope.reportedItems && envelope.reportedItems.length > 0)
    ) {
      throw new QuotaInputError(
        "plan_mismatch",
        "a settled catalog envelope has no plan to replay",
      );
    }
  } else {
    if (!envelope.planDigest || envelope.planDigest !== row.plan_digest) {
      throw new QuotaInputError(
        "plan_mismatch",
        "replay planDigest does not match the settled plan",
      );
    }
    const storedPlan = parseStoredPlan(row);
    const reported = normalizeReportedPlanItems(envelope.reportedItems);
    if (reported.length !== envelope.consumed) {
      throw new QuotaInputError(
        "consumed_mismatch",
        "consumed must equal the number of reported items",
      );
    }
    if (reported.length > storedPlan.length) {
      throw new QuotaInputError(
        "plan_mismatch",
        "reported items exceed the settled plan",
      );
    }
    if (
      canonicalPlanItems(reported) !==
      canonicalPlanItems(storedPlan.slice(0, reported.length))
    ) {
      throw new QuotaInputError(
        "plan_mismatch",
        "reported items are not the ordered prefix that was settled",
      );
    }
  }

  if (
    envelope.providerRemainingAfter !== undefined &&
    envelope.providerRemainingAfter !== null &&
    envelope.providerRemainingAfter !== row.provider_remaining_after
  ) {
    throw new QuotaInputError(
      "run_conflict",
      "replay providerRemainingAfter differs from the settled envelope",
    );
  }
}

function validateSettlementEnvelope(
  row: QuotaReservationRow,
  envelope: QuotaSettlementEnvelope,
  input: QuotaSettlementInput,
  liveEpoch: string,
): { replayed: boolean } {
  if (row.owner_token !== envelope.ownerToken) {
    throw new QuotaInputError("lease_lost", "owner token does not match the reservation");
  }
  if (row.lease_epoch !== liveEpoch) {
    throw new QuotaInputError("lease_lost", "the reservation lease epoch is no longer live");
  }
  if (row.quota_day !== envelope.quotaDay) {
    throw new QuotaInputError("day_mismatch", "payload day does not match the reservation day");
  }
  if (!isNonNegativeSafeInteger(envelope.consumed)) {
    throw new QuotaInputError("consumed_mismatch", "consumed must be a non-negative integer");
  }
  if (envelope.consumed > row.requested) {
    throw new QuotaInputError("consumed_mismatch", "consumed exceeds requested");
  }
  if (
    envelope.providerRemainingAfter !== undefined &&
    envelope.providerRemainingAfter !== null &&
    !isNonNegativeSafeInteger(envelope.providerRemainingAfter)
  ) {
    throw new QuotaInputError(
      "consumed_mismatch",
      "providerRemainingAfter must be a non-negative integer or null",
    );
  }

  if (row.state === "settled") {
    // G-02: the idempotency key is runId + payload digest. A replay must match
    // both; neither a new run reusing another run's reservation (same digest,
    // different runId) nor a changed payload under the same run is accepted.
    if (row.settlement_digest === input.payloadDigest && row.run_id === input.runId) {
      if (!row.ledger_applied_at) {
        throw new QuotaInputError(
          "quota_store_unavailable",
          "settled row has no ledger application",
        );
      }
      // R-06: matching the caller's digest is not enough; see the helper.
      assertReplayMatchesReservation(row, envelope);
      return { replayed: true };
    }
    if (row.run_id === input.runId || row.settlement_digest === input.payloadDigest) {
      throw new QuotaInputError(
        "run_conflict",
        "runId and payload digest do not both match the settled envelope",
      );
    }
    throw new QuotaInputError("reservation_closed", "the reservation is already settled");
  }

  if (row.state !== "reserved") {
    throw new QuotaInputError("reservation_closed", "unknown reservation state");
  }
  if (row.debited !== 1) {
    throw new QuotaInputError(
      "quota_store_unavailable",
      "the reservation was never debited",
    );
  }

  if (row.phase === "catalog") {
    if (
      (envelope.planDigest && envelope.planDigest.length > 0) ||
      (envelope.reportedItems && envelope.reportedItems.length > 0)
    ) {
      throw new QuotaInputError("plan_mismatch", "a catalog envelope has no plan");
    }
    if (envelope.consumed > 1) {
      throw new QuotaInputError("consumed_mismatch", "a catalog envelope consumes at most one");
    }
    return { replayed: false };
  }

  const storedPlan = parseStoredPlan(row);
  if (!envelope.planDigest || envelope.planDigest !== row.plan_digest) {
    throw new QuotaInputError("plan_mismatch", "planDigest does not match the stored plan");
  }
  const reported = normalizeReportedPlanItems(envelope.reportedItems);
  if (reported.length !== envelope.consumed) {
    throw new QuotaInputError(
      "consumed_mismatch",
      "consumed must equal the number of reported items",
    );
  }
  if (reported.length > storedPlan.length) {
    throw new QuotaInputError("plan_mismatch", "reported items exceed the stored plan");
  }
  const expectedPrefix = storedPlan.slice(0, reported.length);
  if (canonicalPlanItems(reported) !== canonicalPlanItems(expectedPrefix)) {
    throw new QuotaInputError(
      "plan_mismatch",
      "reported items are not an ordered prefix of the stored plan",
    );
  }
  return { replayed: false };
}

// Compare canonical UTC millisecond instants at SQL execution time. Never
// move backwards relative to the trusted preflight clock.
const settlementTimeSql = "max(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

/**
 * The settlement batch is one transaction: an assertion failure rolls back
 * every transition. Re-read the pre-state to return a precise refusal reason.
 * If the re-read itself fails, the answer stays a fail-closed 500.
 */
async function diagnoseSettlementFailure(
  database: D1Database,
  input: QuotaSettlementInput,
  now: string,
  owner: string,
): Promise<QuotaSettlementFailure> {
  try {
    const lease = await database.prepare(`
      SELECT owner_token, acquired_at, expires_at
      FROM pipeline_leases
      WHERE lease_name = ? AND owner_token = ? AND expires_at > ${settlementTimeSql}
    `).bind(QUOTA_LEASE_NAME, owner, now).first<LeaseRow>();
    if (!lease) {
      return settlementFailure(
        "lease_lost",
        "the settlement batch was refused: the lease is no longer live",
      );
    }

    const placeholders = input.envelopes.map(() => "?").join(", ");
    const rows = (await database.prepare(`
      SELECT reservation_id, owner_token, lease_epoch, quota_day, state,
             consumed, ledger_applied_at, settlement_digest, run_id
      FROM quota_reservations
      WHERE reservation_id IN (${placeholders})
    `).bind(...input.envelopes.map((envelope) => envelope.reservationId))
      .all<QuotaReservationRow>()).results ?? [];
    const byId = new Map(rows.map((row) => [row.reservation_id, row]));

    // Ownership, epoch and day come first for the whole set: a set refused
    // because one envelope lost its live epoch must answer `lease_lost`, not a
    // storage failure for another envelope's unapplied transition.
    for (const envelope of input.envelopes) {
      const row = byId.get(envelope.reservationId);
      if (!row) {
        return settlementFailure(
          "reservation_not_found",
          "the reservation disappeared during settlement",
          envelope.reservationId,
        );
      }
      if (row.owner_token !== owner || row.lease_epoch !== lease.acquired_at) {
        return settlementFailure(
          "lease_lost",
          "the reservation lease epoch is no longer live",
          envelope.reservationId,
        );
      }
      if (row.quota_day !== envelope.quotaDay) {
        return settlementFailure(
          "day_mismatch",
          "payload day does not match the reservation day",
          envelope.reservationId,
        );
      }
    }

    for (const envelope of input.envelopes) {
      const row = byId.get(envelope.reservationId) as QuotaReservationRow;
      if (row.state !== "settled") continue;
      if (
        row.run_id === input.runId &&
        row.settlement_digest === input.payloadDigest &&
        row.consumed === envelope.consumed
      ) {
        continue;
      }
      if (
        row.run_id === input.runId ||
        row.settlement_digest === input.payloadDigest
      ) {
        return settlementFailure(
          "run_conflict",
          "runId and payload digest do not both match the settled envelope",
          envelope.reservationId,
        );
      }
      return settlementFailure(
        "reservation_closed",
        "the reservation was settled by another run",
        envelope.reservationId,
      );
    }

    // Every row matched its lease and is still open, so the guarded transition
    // was refused for a non-lease reason (for example the missing ledger row
    // that G-01 injects). That is a storage/invariant failure, not a loss.
    return settlementFailure(
      "quota_store_unavailable",
      "the guarded settlement transition did not apply",
      input.envelopes[0]?.reservationId,
    );
  } catch {
    return settlementFailure(
      "quota_store_unavailable",
      "the settlement batch failed and its state could not be re-read",
    );
  }
}

export type QuotaSettlementBatchPlan = {
  database: D1Database;
  statements: D1PreparedStatement[];
  /**
   * True when every envelope was already settled with this `runId`, digest and
   * live epoch, and reproduced the recorded envelope (R-06). Ingest uses it to
   * skip rewriting fixtures and the run row on a whole-payload replay; the
   * ledger itself still returns the original success.
   */
  replayed: boolean;
  interpret(results: D1Result<Record<string, unknown>>[]): QuotaSettlementResult;
  diagnose(): Promise<QuotaSettlementFailure>;
};

export type QuotaSettlementPreparation =
  | { ok: true; plan: QuotaSettlementBatchPlan }
  | QuotaSettlementFailure;

/**
 * Prepare — but do not execute — a settlement batch. This is the seam G-07
 * needs: Ingest appends these statements to the *same* `db.batch()` that writes
 * the run row and `competition_sync_state`, so a partial or raced settlement
 * rolls all three back together. `settleQuota` is the standalone wrapper for
 * callers that do not need to join another transaction.
 */
export type QuotaPayloadReplayState = "replay" | "conflict" | "none";

type RunDigestRow = {
  run_id: string;
  payload_digest: string | null;
};

/**
 * P0 lost-response / conflict detection for a governed Ingest payload.
 *
 * `payloadDigest` is the whole-payload digest Ingest derived itself from the
 * canonical payload and stored on `fixture_sync_runs.payload_digest`. The run
 * row is written in the same final batch as the fixtures' guarded tail and the
 * settlements, so its presence proves the first ingest committed.
 *
 * A run row whose `payload_digest` is NULL is a historical row (predating the
 * digest column). It is never a legal replay and is never backfilled by a new
 * request: reusing its runId is a conflict. A matching whole-payload digest is
 * still not enough for governed quota runs: every envelope must also be
 * settled against this run and reproduce the recorded settlement exactly.
 *
 * `envelopes` may be empty for the football-data-only path, which spends no
 * governed API-Football unit (design §7.5 rule 8 / §11.1).
 */
export async function inspectIngestRunReplay(input: {
  runId: string;
  payloadDigest: string;
  envelopes?: QuotaSettlementEnvelope[];
  database?: D1Database;
}): Promise<QuotaPayloadReplayState> {
  if (!input.runId || !input.payloadDigest) return "none";
  const database = await resolveDatabase(input.database);
  const run = await database
    .prepare("SELECT run_id, payload_digest FROM fixture_sync_runs WHERE run_id = ?")
    .bind(input.runId)
    .first<RunDigestRow>();
  if (!run) return "none";
  if (run.payload_digest === null || run.payload_digest !== input.payloadDigest) {
    return "conflict";
  }

  const envelopes = input.envelopes ?? [];
  if (envelopes.length === 0) return "replay";
  if (envelopes.some((envelope) => !envelope.reservationId)) return "conflict";

  // The reservation rows store the settlement digest, which is the digest of
  // the canonical envelope set for this run — distinct from the whole-payload
  // digest on the run row. Derive it here instead of trusting a caller value.
  let expectedSettlementDigest: string;
  try {
    expectedSettlementDigest = await deriveSettlementPayloadDigest({
      runId: input.runId,
      envelopes,
    });
  } catch {
    return "conflict";
  }

  const placeholders = envelopes.map(() => "?").join(", ");
  const rows = (await database.prepare(`
    SELECT reservation_id, provider, quota_day, purpose, phase, owner_token,
           lease_epoch, requested, request_digest, plan_digest, plan_items,
           settlement_digest, consumed, provider_remaining_after, state,
           debited, ledger_applied_at, run_id, created_at, expires_at, settled_at
    FROM quota_reservations
    WHERE reservation_id IN (${placeholders})
  `).bind(...envelopes.map((envelope) => envelope.reservationId))
    .all<QuotaReservationRow>()).results ?? [];
  const byId = new Map(rows.map((row) => [row.reservation_id, row]));

  for (const envelope of envelopes) {
    const row = byId.get(envelope.reservationId);
    if (
      !row ||
      row.state !== "settled" ||
      !row.ledger_applied_at ||
      row.run_id !== input.runId ||
      row.settlement_digest !== expectedSettlementDigest ||
      row.owner_token !== envelope.ownerToken ||
      row.quota_day !== envelope.quotaDay
    ) {
      return "conflict";
    }
    try {
      assertReplayMatchesReservation(row, envelope);
    } catch {
      return "conflict";
    }
  }
  return "replay";
}

/**
 * G-02 lost-response detection, one level above the Ledger. Kept as the
 * quota-specific entry point: it requires the recorded envelope set, then
 * delegates to the whole-payload check.
 */
export async function inspectQuotaPayloadReplay(input: {
  runId: string;
  payloadDigest: string;
  envelopes: QuotaSettlementEnvelope[];
  database?: D1Database;
}): Promise<QuotaPayloadReplayState> {
  if (
    !input.runId ||
    !input.payloadDigest ||
    !Array.isArray(input.envelopes) ||
    input.envelopes.length === 0
  ) {
    return "none";
  }
  return inspectIngestRunReplay(input);
}

export async function prepareQuotaSettlement(
  input: QuotaSettlementInput,
): Promise<QuotaSettlementPreparation> {
  try {
    return await buildQuotaSettlementPlan(input);
  } catch (error) {
    if (error instanceof QuotaInputError) {
      return settlementFailure(error.code, error.message);
    }
    if (error instanceof QuotaStoreError) {
      return settlementFailure("quota_store_unavailable", error.message);
    }
    throw error;
  }
}

async function buildQuotaSettlementPlan(
  input: QuotaSettlementInput,
): Promise<QuotaSettlementPreparation> {
  if (!input.runId || typeof input.runId !== "string") {
    throw new QuotaInputError("quota_policy_invalid", "runId is required");
  }
  if (!input.payloadDigest || typeof input.payloadDigest !== "string") {
    throw new QuotaInputError("quota_policy_invalid", "payloadDigest is required");
  }
  if (!Array.isArray(input.envelopes) || input.envelopes.length === 0) {
    throw new QuotaInputError("quota_policy_invalid", "at least one envelope is required");
  }
  const now = assertInstant(input.now ?? new Date().toISOString(), "now");
  const owner = input.envelopes[0].ownerToken;
  if (!owner) {
    throw new QuotaInputError("quota_policy_invalid", "ownerToken is required");
  }
  const ids = new Set<string>();
  for (const envelope of input.envelopes) {
    if (!envelope.reservationId) {
      throw new QuotaInputError("quota_policy_invalid", "reservationId is required");
    }
    if (ids.has(envelope.reservationId)) {
      throw new QuotaInputError("quota_policy_invalid", "duplicate reservationId in one settlement");
    }
    ids.add(envelope.reservationId);
    if (envelope.ownerToken !== owner) {
      throw new QuotaInputError(
        "reservation_conflict",
        "all envelopes in one settlement must share the owner token",
      );
    }
    assertQuotaDay(envelope.quotaDay);
  }

  const database = await resolveDatabase(input.database);
  let liveLease: LeaseRow | null;
  try {
    liveLease = await database.prepare(`
      SELECT owner_token, acquired_at, expires_at
      FROM pipeline_leases
      WHERE lease_name = ? AND owner_token = ? AND expires_at > ?
    `).bind(QUOTA_LEASE_NAME, owner, now).first<LeaseRow>();
  } catch (error) {
    throw new QuotaStoreError("quota lease read failed", { cause: error });
  }
  if (!liveLease) {
    return settlementFailure(
      "lease_lost",
      "the owner does not hold a live lease at settlement time",
    );
  }

  const placeholders = input.envelopes.map(() => "?").join(", ");
  let rows: QuotaReservationRow[];
  try {
    rows = (await database.prepare(`
      SELECT reservation_id, provider, quota_day, purpose, phase, owner_token,
             lease_epoch, requested, request_digest, plan_digest, plan_items,
             settlement_digest, consumed, provider_remaining_after, state,
             debited, ledger_applied_at, run_id, created_at, expires_at, settled_at
      FROM quota_reservations
      WHERE reservation_id IN (${placeholders})
    `).bind(...input.envelopes.map((envelope) => envelope.reservationId))
      .all<QuotaReservationRow>()).results ?? [];
  } catch (error) {
    throw new QuotaStoreError("quota reservation read failed", { cause: error });
  }

  const byId = new Map(rows.map((row) => [row.reservation_id, row]));
  const replayedById = new Map<string, boolean>();
  for (const envelope of input.envelopes) {
    const row = byId.get(envelope.reservationId);
    if (!row) {
      return settlementFailure(
        "reservation_not_found",
        "reservation does not exist",
        envelope.reservationId,
      );
    }
    try {
      const { replayed } = validateSettlementEnvelope(
        row,
        envelope,
        input,
        liveLease.acquired_at,
      );
      replayedById.set(envelope.reservationId, replayed);
    } catch (error) {
      if (error instanceof QuotaInputError) {
        return settlementFailure(
          error.code,
          error.message,
          envelope.reservationId,
        );
      }
      throw error;
    }
  }

  const statements: D1PreparedStatement[] = [];
  const transitionIndex = new Map<string, number>();
  for (const envelope of input.envelopes) {
    if (replayedById.get(envelope.reservationId)) continue;
    transitionIndex.set(envelope.reservationId, statements.length);
    statements.push(database.prepare(`
      UPDATE quota_reservations
      SET state = 'settled',
          consumed = ?,
          settled_at = ${settlementTimeSql},
          provider_remaining_after = ?,
          run_id = ?,
          settlement_digest = ?
      WHERE reservation_id = ?
        AND state = 'reserved'
        AND debited = 1
        AND owner_token = ?
        AND quota_day = ?
        AND lease_epoch = (
          SELECT acquired_at FROM pipeline_leases
          WHERE lease_name = ? AND owner_token = ? AND expires_at > ${settlementTimeSql}
        )
    `).bind(
      envelope.consumed,
      now,
      envelope.providerRemainingAfter ?? null,
      input.runId,
      input.payloadDigest,
      envelope.reservationId,
      owner,
      envelope.quotaDay,
      QUOTA_LEASE_NAME,
      owner,
      now,
    ));
  }

  // In-transaction assertion: the complete envelope set must end settled with
  // this runId, this digest and the live epoch. A zero-row guarded UPDATE is
  // not a rollback (G-01), so this statement turns any partial or raced set
  // into a CHECK failure that aborts and rolls back the whole batch. Replays
  // are included, because a replay after a takeover must not be reported as
  // success either.
  const expectedRows = input.envelopes
    .map(() => "SELECT ? AS reservation_id, ? AS quota_day, ? AS consumed")
    .join(" UNION ALL ");
  statements.push(database.prepare(`
    INSERT INTO quota_ledger_assertions (id)
    SELECT 1
    WHERE EXISTS (
      SELECT 1 FROM (${expectedRows}) AS expected
      WHERE NOT EXISTS (
        SELECT 1 FROM quota_reservations r
        WHERE r.reservation_id = expected.reservation_id
          AND r.owner_token = ?
          AND r.quota_day = expected.quota_day
          AND r.consumed = expected.consumed
          AND r.state = 'settled'
          AND r.ledger_applied_at IS NOT NULL
          AND r.settlement_digest = ?
          AND r.run_id = ?
          AND r.lease_epoch = (
            SELECT acquired_at FROM pipeline_leases
            WHERE lease_name = ? AND owner_token = ?
              AND acquired_at = ? AND expires_at = ?
              AND expires_at > ${settlementTimeSql}
          )
      )
    )
  `).bind(
    ...input.envelopes.flatMap((envelope) => [
      envelope.reservationId,
      envelope.quotaDay,
      envelope.consumed,
    ]),
    owner,
    input.payloadDigest,
    input.runId,
    QUOTA_LEASE_NAME,
    owner,
    liveLease.acquired_at,
    liveLease.expires_at,
    now,
  ));

  // Re-read every row inside the same batch. The settlement trigger has
  // already applied the ledger and written `ledger_applied_at` for each new
  // transition, so a zero-row transition cannot masquerade as success.
  const finalSelectIndex = statements.length;
  statements.push(database.prepare(`
    SELECT reservation_id, owner_token, lease_epoch, quota_day, state,
           consumed, ledger_applied_at, settlement_digest, provider, purpose,
           requested, provider_remaining_after
    FROM quota_reservations
    WHERE reservation_id IN (${placeholders})
  `).bind(...input.envelopes.map((envelope) => envelope.reservationId)));

  const ledgerPairs = [...new Map(
    input.envelopes.map((envelope) => {
      const row = byId.get(envelope.reservationId);
      return [
        `${row?.provider ?? ""}:${row?.quota_day ?? envelope.quotaDay}`,
        { provider: row?.provider ?? "api_football", quotaDay: row?.quota_day ?? envelope.quotaDay },
      ] as const;
    }),
  ).values()];
  const ledgerSelectIndex = statements.length;
  if (ledgerPairs.length > 0) {
    const ledgerWhere = ledgerPairs
      .map(() => "(provider = ? AND quota_day = ?)")
      .join(" OR ");
    statements.push(database.prepare(
      `SELECT * FROM quota_ledger WHERE ${ledgerWhere}`,
    ).bind(...ledgerPairs.flatMap((pair) => [pair.provider, pair.quotaDay])));
  }

  // Release only when no open envelope of this owner remains. A settlement
  // that leaves the other envelope open keeps the lease for it.
  statements.push(database.prepare(`
    DELETE FROM pipeline_leases
    WHERE lease_name = ?
      AND owner_token = ?
      AND NOT EXISTS (
        SELECT 1 FROM quota_reservations
        WHERE owner_token = ? AND state = 'reserved'
      )
  `).bind(QUOTA_LEASE_NAME, owner, owner));

  // Last statement, even after a provisional lease release. The assertion
  // above pinned the exact epoch and deadline in this same transaction.
  // A late tail rolls back the release, settlements and run metadata together.
  statements.push(database.prepare(`
    INSERT INTO quota_ledger_assertions (id)
    SELECT 1 WHERE COALESCE(? > ${settlementTimeSql}, 0) = 0
  `).bind(liveLease.expires_at, now));

  function interpret(results: D1Result<Record<string, unknown>>[]): QuotaSettlementResult {
    for (const [reservationId, index] of transitionIndex) {
      const changes = affectedRows(results[index]);
      if (changes !== 1) {
        const finalRow = resultRows<QuotaReservationRow>(results[finalSelectIndex])
          .find((row) => row.reservation_id === reservationId);
        if (
          finalRow?.state === "settled" &&
          finalRow.ledger_applied_at &&
          finalRow.settlement_digest === input.payloadDigest
        ) {
          replayedById.set(reservationId, true);
          continue;
        }
        return settlementFailure(
          finalRow?.state === "reserved" ? "lease_lost" : "quota_store_unavailable",
          "the guarded settlement transition did not apply",
          reservationId,
        );
      }
    }

    const finalRows = resultRows<QuotaReservationRow>(results[finalSelectIndex]);
    const finalById = new Map(finalRows.map((row) => [row.reservation_id, row]));
    const output: QuotaSettlementResultRow[] = [];
    for (const envelope of input.envelopes) {
      const row = finalById.get(envelope.reservationId);
      if (
        !row ||
        row.state !== "settled" ||
        !row.ledger_applied_at ||
        row.settlement_digest !== input.payloadDigest
      ) {
        return settlementFailure(
          "quota_store_unavailable",
          "the settlement did not install a complete success state",
          envelope.reservationId,
        );
      }
      output.push({
        reservationId: envelope.reservationId,
        state: "settled",
        replayed: replayedById.get(envelope.reservationId) ?? false,
        consumed: row.consumed ?? envelope.consumed,
        ledgerAppliedAt: row.ledger_applied_at,
        providerRemainingAfter: row.provider_remaining_after,
      });
    }

    const ledgers = resultRows<QuotaLedgerRow>(results[ledgerSelectIndex])
      .map((row) => toQuotaLedgerView(row));

    return { ok: true, results: output, ledgers };
  }

  return {
    ok: true,
    plan: {
      database,
      statements,
      replayed: input.envelopes.every((envelope) =>
        replayedById.get(envelope.reservationId) === true,
      ),
      interpret,
      diagnose: () => diagnoseSettlementFailure(database, input, now, owner),
    },
  };
}

export async function settleQuota(
  input: QuotaSettlementInput,
): Promise<QuotaSettlementResult> {
  const preparation = await prepareQuotaSettlement(input);
  if (!preparation.ok) return preparation;
  const { plan } = preparation;

  let results: D1Result<Record<string, unknown>>[];
  try {
    results = await runBatch(plan.database, plan.statements);
  } catch (error) {
    if (!(error instanceof QuotaStoreError)) throw error;
    // The batch is one transaction, so a failed assertion means nothing was
    // applied. Re-read the state to answer with the precise refusal reason
    // instead of a generic 500; a partial commit is impossible.
    return await plan.diagnose();
  }

  return plan.interpret(results);
}

/* -------------------------------------------------------------------------- */
/* Small policy/plan preflight helper                                         */
/* -------------------------------------------------------------------------- */

/**
 * The preflight required by §10: caps plus buffer must fit the observed limit.
 * Kept as a separate predicate so a caller can fail closed before any claim,
 * without relying on the claim SQL to discover a policy error.
 */
export function quotaPolicyFitsLimit(policy: QuotaPolicy): boolean {
  if (policy.enforcement === "rate_only") return true;
  if (policy.limitTotal === null) return false;
  return (
    policy.caps.schedule +
      policy.caps.retry +
      policy.caps.manual +
      policy.safetyBuffer <=
    policy.limitTotal
  );
}

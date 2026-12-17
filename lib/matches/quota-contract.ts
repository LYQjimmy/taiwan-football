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
export function canonicalSettlementPayload(input: {
  runId: string;
  envelopes: readonly QuotaSettlementEnvelopeShape[];
}): string {
  const envelopes = [...input.envelopes]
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

  return JSON.stringify({
    version: QUOTA_SETTLEMENT_DIGEST_VERSION,
    runId: input.runId,
    envelopes,
  });
}

export async function deriveSettlementPayloadDigest(input: {
  runId: string;
  envelopes: readonly QuotaSettlementEnvelopeShape[];
}): Promise<string> {
  return sha256Hex(canonicalSettlementPayload(input));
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

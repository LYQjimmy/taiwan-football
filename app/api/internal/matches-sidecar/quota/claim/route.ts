import { isAuthorizedMatchSidecar } from "../../../../../../lib/matches/auth.server";
import { liveMatchesNowIso } from "../../../../../../lib/matches/clock.server";
import {
  QuotaInputError,
  claimQuota,
  resolveQuotaPolicy,
} from "../../../../../../lib/matches/quota.server";
import {
  isQuotaDay,
  isQuotaOwnerToken,
} from "../../../../../../lib/matches/quota-contract";
import { resolveQuotaGovernanceSettings } from "../../../../../../lib/matches/quota-config";
import { quotaRuntimeEnv } from "../../../../../../lib/matches/quota-env.server";
import type {
  QuotaObservation,
  QuotaObservationSource,
  QuotaPhase,
  QuotaPlanItem,
  QuotaPurpose,
} from "../../../../../../lib/matches/quota.server";

const noStoreHeaders = { "cache-control": "no-store" };
const MAX_CLAIM_BODY_BYTES = 32_000;
const PURPOSES: readonly QuotaPurpose[] = ["schedule", "retry", "manual"];
const PHASES: readonly QuotaPhase[] = ["catalog", "fixtures"];
const OBSERVATION_SOURCES: readonly QuotaObservationSource[] = [
  "status",
  "header",
  "config",
];

function invalid(error: string, status = 400) {
  return Response.json({ error }, { status, headers: noStoreHeaders });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseObservation(value: unknown): QuotaObservation | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return undefined;
  if (
    !Number.isSafeInteger(value.used) ||
    (value.used as number) < 0 ||
    !(value.limit === null || (Number.isSafeInteger(value.limit) && (value.limit as number) > 0)) ||
    typeof value.observedAt !== "string" ||
    !OBSERVATION_SOURCES.includes(value.source as QuotaObservationSource)
  ) {
    return undefined;
  }
  return {
    used: value.used as number,
    limit: value.limit as number | null,
    observedAt: value.observedAt,
    source: value.source as QuotaObservationSource,
  };
}

export async function POST(request: Request) {
  if (!(await isAuthorizedMatchSidecar(request, "api-football"))) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: noStoreHeaders });
  }
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_CLAIM_BODY_BYTES) {
    return invalid("payload_too_large", 413);
  }

  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_CLAIM_BODY_BYTES) {
      return invalid("payload_too_large", 413);
    }
    body = JSON.parse(text);
  } catch {
    return invalid("invalid_claim");
  }
  if (!isRecord(body)) return invalid("invalid_claim");

  // Mode A only: the provider is fixed and the sidecar cannot ask the claim
  // route to represent another account or a different policy.
  if (body.provider !== "api_football") {
    return invalid(
      body.provider === "football_data" ? "quota_not_applicable" : "invalid_claim",
    );
  }
  if (body.mode !== undefined && body.mode !== "A") {
    return invalid("mode_not_implemented");
  }
  if (!PURPOSES.includes(body.purpose as QuotaPurpose)) {
    return invalid("invalid_claim");
  }
  if (!PHASES.includes(body.phase as QuotaPhase)) {
    return invalid("invalid_claim");
  }
  if (!isQuotaOwnerToken(body.ownerToken)) {
    return invalid("invalid_claim");
  }
  if (!isQuotaDay(body.quotaDay)) {
    return invalid("invalid_claim");
  }
  if (!Number.isSafeInteger(body.requested) || (body.requested as number) <= 0) {
    return invalid("invalid_claim");
  }
  if (
    body.reservationId !== undefined &&
    (typeof body.reservationId !== "string" ||
      body.reservationId.length < 1 ||
      body.reservationId.length > 200)
  ) {
    return invalid("invalid_claim");
  }
  if (
    body.planItems !== undefined &&
    !Array.isArray(body.planItems)
  ) {
    return invalid("invalid_claim");
  }
  if (
    body.planDigest !== undefined &&
    body.planDigest !== null &&
    typeof body.planDigest !== "string"
  ) {
    return invalid("invalid_claim");
  }
  const observation = parseObservation(body.observation);
  if (observation === undefined) return invalid("invalid_claim");

  const settings = resolveQuotaGovernanceSettings(await quotaRuntimeEnv());
  if (!settings.enabled) {
    // Governance is a deployment decision, not a payload field. A claim while
    // it is disabled is refused rather than silently creating a ledger row.
    return invalid("quota_policy_invalid");
  }
  if (settings.error || !settings.caps) {
    return invalid(settings.error ?? "cap_invalid");
  }

  let policy;
  try {
    policy = resolveQuotaPolicy({
      provider: "api_football",
      caps: settings.caps,
      safetyBuffer: settings.safetyBuffer,
      limitTotal: settings.limitTotal,
    });
  } catch (error) {
    if (error instanceof QuotaInputError) return invalid(error.code);
    throw error;
  }

  try {
    const result = await claimQuota({
      provider: "api_football",
      purpose: body.purpose as QuotaPurpose,
      phase: body.phase as QuotaPhase,
      ownerToken: body.ownerToken,
      quotaDay: body.quotaDay,
      requested: body.requested as number,
      policy,
      planItems: body.planItems as QuotaPlanItem[] | undefined,
      planDigest: body.planDigest as string | null | undefined,
      observation,
      mode: "A",
      reservationId: body.reservationId as string | undefined,
      // G-06: the live clock is read here, at the operation. The caller's
      // `quotaDay` is only a request; claimQuota compares it to this instant.
      now: liveMatchesNowIso(),
    });

    if (!result.granted) {
      return Response.json(
        {
          granted: false,
          reason: result.reason,
          ...(result.reservationId ? { reservationId: result.reservationId } : {}),
          ...(result.leaseKind ? { leaseKind: result.leaseKind } : {}),
        },
        { status: result.status, headers: noStoreHeaders },
      );
    }

    return Response.json(
      {
        granted: true,
        reservationId: result.reservationId,
        ownerToken: result.ownerToken,
        provider: result.provider,
        quotaDay: result.quotaDay,
        purpose: result.purpose,
        phase: result.phase,
        requested: result.requested,
        leaseEpoch: result.leaseEpoch,
        leaseExpiresAt: result.leaseExpiresAt,
        created: result.created,
        replayed: result.replayed,
      },
      { status: 200, headers: noStoreHeaders },
    );
  } catch (error) {
    if (error instanceof QuotaInputError) {
      return Response.json(
        { granted: false, reason: error.code },
        { status: 400, headers: noStoreHeaders },
      );
    }
    return invalid("quota_store_unavailable", 500);
  }
}

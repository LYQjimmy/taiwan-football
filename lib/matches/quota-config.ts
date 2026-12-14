/**
 * Phase 1A-6b-2 — deployment configuration for quota governance.
 *
 * Governance is **off by default**. This keeps the existing ingest contract,
 * the 0000–0005 baseline and every current behaviour suite unchanged until an
 * operator explicitly enables it. When enabled, the caps are explicit: there is
 * no built-in 60/20/10/10 policy, because that worked example is a test value,
 * not a product decision. A missing or contradictory configuration fails closed
 * (`cap_invalid` / `quota_policy_invalid`) before any provider request.
 *
 * This module is pure so the Sites Worker, Ingest and the matches sidecar bundle
 * can share exactly one parser. It deliberately does not import `server-only`,
 * D1 or `quota.server.ts`.
 */

export const QUOTA_GOVERNANCE_ENV = "MATCHES_QUOTA_GOVERNANCE";
export const QUOTA_CAP_SCHEDULE_ENV = "MATCHES_QUOTA_CAP_SCHEDULE";
export const QUOTA_CAP_RETRY_ENV = "MATCHES_QUOTA_CAP_RETRY";
export const QUOTA_CAP_MANUAL_ENV = "MATCHES_QUOTA_CAP_MANUAL";
export const QUOTA_SAFETY_BUFFER_ENV = "MATCHES_QUOTA_SAFETY_BUFFER";
export const QUOTA_LIMIT_ENV = "MATCHES_QUOTA_LIMIT";

export type QuotaGovernanceEnv = Record<string, string | undefined>;

export type QuotaGovernanceSettings = {
  enabled: boolean;
  caps: { schedule: number; retry: number; manual: number } | null;
  safetyBuffer: number;
  limitTotal: number | null;
  /** Set only when governance is enabled and the configuration is unusable. */
  error: "cap_invalid" | "quota_policy_invalid" | null;
};

const DISABLED: QuotaGovernanceSettings = {
  enabled: false,
  caps: null,
  safetyBuffer: 0,
  limitTotal: null,
  error: null,
};

function readInteger(
  env: QuotaGovernanceEnv,
  name: string,
): { value: number } | { error: true } | null {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return { error: true };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) return { error: true };
  return { value };
}

export function resolveQuotaGovernanceSettings(
  env: QuotaGovernanceEnv,
): QuotaGovernanceSettings {
  const flag = env[QUOTA_GOVERNANCE_ENV]?.trim().toLowerCase();
  if (flag !== "enabled") return DISABLED;

  const schedule = readInteger(env, QUOTA_CAP_SCHEDULE_ENV);
  const retry = readInteger(env, QUOTA_CAP_RETRY_ENV);
  const manual = readInteger(env, QUOTA_CAP_MANUAL_ENV);
  const buffer = readInteger(env, QUOTA_SAFETY_BUFFER_ENV);
  const limit = readInteger(env, QUOTA_LIMIT_ENV);

  if (
    !schedule ||
    "error" in schedule ||
    !retry ||
    "error" in retry ||
    !manual ||
    "error" in manual ||
    (buffer !== null && "error" in buffer) ||
    (limit !== null && "error" in limit)
  ) {
    return { ...DISABLED, enabled: true, error: "cap_invalid" };
  }

  const limitTotal = limit === null ? null : limit.value;
  if (limitTotal !== null && limitTotal <= 0) {
    return { ...DISABLED, enabled: true, error: "quota_policy_invalid" };
  }

  const caps = {
    schedule: schedule.value,
    retry: retry.value,
    manual: manual.value,
  };
  const safetyBuffer = buffer === null ? 0 : buffer.value;

  if (
    limitTotal !== null &&
    caps.schedule + caps.retry + caps.manual + safetyBuffer > limitTotal
  ) {
    return { ...DISABLED, enabled: true, error: "cap_invalid" };
  }

  return {
    enabled: true,
    caps,
    safetyBuffer,
    limitTotal,
    error: null,
  };
}

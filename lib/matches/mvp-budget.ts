import { resolveQuotaGovernanceSettings } from "./quota-config";

export type BudgetEnv = {
  MVP_FREE_PLAN?: string;
  MVP_FREE_DAILY_REQUESTS?: string;
  MVP_INTERVAL_HOURS?: string;
  MATCHES_QUOTA_GOVERNANCE?: string;
  MATCHES_QUOTA_LIMIT?: string;
  MATCHES_QUOTA_CAP_SCHEDULE?: string;
  MATCHES_QUOTA_CAP_RETRY?: string;
  MATCHES_QUOTA_CAP_MANUAL?: string;
  MATCHES_QUOTA_SAFETY_BUFFER?: string;
};

// Ceiling, never a default or proof of entitlement. Recheck the direct Free
// contract before raising it: https://www.api-football.com/pricing
const DIRECT_FREE_CEILING = 100;

// Both sides must opt into the existing D1 claim/settlement protocol.
// Only a provider plan with a non-billable hard stop qualifies.
export function withinBudget(env: BudgetEnv, scheduledTime?: number) {
  const verified = env.MVP_FREE_DAILY_REQUESTS ?? "";
  const hours = env.MVP_INTERVAL_HOURS ?? "";
  if (env.MVP_FREE_PLAN !== "hard-stop" || !/^[1-9]\d*$/.test(verified) ||
      !Number.isSafeInteger(Number(verified)) || Number(verified) > DIRECT_FREE_CEILING ||
      !/^(6|12|24)$/.test(hours)) return false;
  const policy = resolveQuotaGovernanceSettings(env);
  if (!policy.enabled || policy.error || !policy.caps || !policy.limitTotal ||
      policy.limitTotal > Number(verified) || policy.safetyBuffer < 1 ||
      policy.caps.schedule < 1 || policy.caps.retry || policy.caps.manual) return false;
  if (scheduledTime === undefined) return true;
  const time = new Date(scheduledTime);
  return time.getUTCMinutes() === 17 && time.getUTCHours() % Number(hours) === 0;
}

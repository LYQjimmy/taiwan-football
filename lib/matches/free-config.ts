import { COMPETITIONS, getApiFootballFixtureLeagueIds } from "./catalog";
import { withinBudget, type BudgetEnv } from "./mvp-budget";
import { resolveQuotaGovernanceSettings } from "./quota-config";
import { matchGrant, type MatchRelease } from "../mvp-release";

export type DirectFreeMatchEnv = BudgetEnv &
  MatchRelease & {
    API_FOOTBALL_KEY?: string;
    API_FOOTBALL_HOST?: string;
    FOOTBALL_DATA_KEY?: string;
    RAPIDAPI_KEY?: string;
    X_RAPIDAPI_KEY?: string;
    MATCHES_SIDECAR_TOKEN?: string;
    SITES_INTERNAL_BASE_URL?: string;
  };

export type ConfigCheckItem = {
  id: string;
  ok: boolean;
  detail: string;
};

export type DirectFreeMatchConfigReport = {
  ready: boolean;
  checks: ConfigCheckItem[];
  lowFrequencyPlan: {
    providerLeagueCount: number;
    singleSeasonRequestsPerRun: number;
    doubleSeasonRequestsPerRun: number;
    intervalHours: number | null;
    runsPerDay: number | null;
    projectedSingleSeasonDaily: number | null;
    projectedDoubleSeasonDaily: number | null;
    scheduleCap: number | null;
    doubleSeasonFitsScheduleCap: boolean;
    recommendedIntervalHours: 12 | 24;
  };
};

const DIRECT_API_HOST = "v3.football.api-sports.io";

function validHttpsOrigin(raw: string | undefined): boolean {
  if (!raw || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

/**
 * Pure, zero-secret diagnostic validator for the official direct API-Football
 * Free account wiring (AG-03.1 & AG-03.7). Never echoes any key or token value.
 */
export function validateDirectFreeMatchConfig(
  env: DirectFreeMatchEnv,
  nowMs: number = Date.now(),
): DirectFreeMatchConfigReport {
  const providerLeagueCount = COMPETITIONS.reduce(
    (sum, competition) => sum + getApiFootballFixtureLeagueIds(competition).length,
    0,
  );
  // 1 /leagues catalog check + 1 /fixtures per league ID (x2 when seasons overlap)
  const singleSeasonRequestsPerRun = 1 + providerLeagueCount;
  const doubleSeasonRequestsPerRun = 1 + providerLeagueCount * 2;

  const policy = resolveQuotaGovernanceSettings(env);
  const rawHost = env.API_FOOTBALL_HOST?.trim().toLowerCase() ?? "";
  const noRapidApi =
    !env.RAPIDAPI_KEY?.trim() &&
    !env.X_RAPIDAPI_KEY?.trim() &&
    !rawHost.includes("rapidapi") &&
    (rawHost === "" || rawHost === DIRECT_API_HOST);
  const noUnapprovedSecondary = !env.FOOTBALL_DATA_KEY?.trim();
  const grantOk = matchGrant(env, nowMs, "api-football");
  const budgetOk = withinBudget(env);
  const hasApiKey = Boolean(env.API_FOOTBALL_KEY?.trim());
  const hasSidecarToken = Boolean(
    env.MATCHES_SIDECAR_TOKEN && env.MATCHES_SIDECAR_TOKEN.trim().length >= 24,
  );
  const httpsBaseUrl = validHttpsOrigin(env.SITES_INTERNAL_BASE_URL);

  const parsedInterval = /^(6|12|24)$/.test(env.MVP_INTERVAL_HOURS ?? "")
    ? Number(env.MVP_INTERVAL_HOURS)
    : null;
  const runsPerDay = parsedInterval ? Math.floor(24 / parsedInterval) : null;
  const projectedSingleSeasonDaily = runsPerDay
    ? singleSeasonRequestsPerRun * runsPerDay
    : null;
  const projectedDoubleSeasonDaily = runsPerDay
    ? doubleSeasonRequestsPerRun * runsPerDay
    : null;
  const scheduleCap = policy.caps?.schedule ?? null;
  const doubleSeasonFitsScheduleCap =
    scheduleCap !== null &&
    projectedDoubleSeasonDaily !== null &&
    projectedDoubleSeasonDaily <= scheduleCap;
  const recommendedIntervalHours: 12 | 24 =
    scheduleCap !== null && doubleSeasonRequestsPerRun * 2 <= scheduleCap
      ? 12
      : 24;

  const checks: ConfigCheckItem[] = [
    {
      id: "direct_provider_only",
      ok: noRapidApi,
      detail: noRapidApi
        ? `僅直連官方 ${DIRECT_API_HOST}，未設定 RapidAPI`
        : "偵測到 RapidAPI 設定或非官方主機，必須停用並改用官方直申端點",
    },
    {
      id: "secondary_provider_disabled",
      ok: noUnapprovedSecondary,
      detail: noUnapprovedSecondary
        ? "未核准備援供應商（football-data.org）維持停用"
        : "偵測到未核准的 FOOTBALL_DATA_KEY，須移除以遵守單一來源核准",
    },
    {
      id: "release_grant_valid",
      ok: grantOk,
      detail: grantOk
        ? "MVP_STAGE=production、MVP_MATCHES_SYNC=api-football 與有效期限均符合"
        : "比賽同步授權未啟用、格式不符或已過期",
    },
    {
      id: "free_budget_and_quota_policy",
      ok: budgetOk,
      detail: budgetOk
        ? `每日硬停上限 ${env.MVP_FREE_DAILY_REQUESTS}，帳本上限 ${policy.limitTotal}（排程 ${policy.caps?.schedule}、安全緩衝 ${policy.safetyBuffer}，retry/manual=0）`
        : `免費額度或治理參數不合規${policy.error ? `（${policy.error}）` : ""}`,
    },
    {
      id: "credentials_present",
      ok: hasApiKey && hasSidecarToken,
      detail:
        hasApiKey && hasSidecarToken
          ? "API_FOOTBALL_KEY 與 MATCHES_SIDECAR_TOKEN 已配置（值已遮蔽）"
          : "缺少 API_FOOTBALL_KEY 或長度不足的 MATCHES_SIDECAR_TOKEN",
    },
    {
      id: "internal_ingest_https",
      ok: httpsBaseUrl,
      detail: httpsBaseUrl
        ? "SITES_INTERNAL_BASE_URL 為無內嵌憑證的 HTTPS 端點"
        : "SITES_INTERNAL_BASE_URL 缺失、非 HTTPS 或包含非法憑證片段",
    },
  ];

  return {
    ready: checks.every((item) => item.ok),
    checks,
    lowFrequencyPlan: {
      providerLeagueCount,
      singleSeasonRequestsPerRun,
      doubleSeasonRequestsPerRun,
      intervalHours: parsedInterval,
      runsPerDay,
      projectedSingleSeasonDaily,
      projectedDoubleSeasonDaily,
      scheduleCap,
      doubleSeasonFitsScheduleCap,
      recommendedIntervalHours,
    },
  };
}

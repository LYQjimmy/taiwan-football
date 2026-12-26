/**
 * Pure, zero-secret configuration validator for the 433-only news + Gemini
 * Free pipeline (AG-04.1 & AG-04.7). Mirrors `lib/news/schedule.server.ts`
 * invariants without ever echoing tokens or API keys.
 */

export type News433ConfigEnv = {
  MVP_STAGE?: string;
  REL_NEWS_SYNC?: string;
  REL_NEWS_UNTIL?: string;
  REL_NEWS_TOKEN?: string;
  REL_NEWS_GRANT?: string;
  REL_META_PERMISSION?: string;
  META_PAGE_ACCESS_TOKEN?: string;
  META_IG_BUSINESS_ACCOUNT_ID?: string;
  META_GRAPH_API_VERSION?: string;
  GEMINI_API_KEY?: string;
  REL_GEMINI_FREE?: string;
  REL_GEMINI_DAY_LIMIT?: string;
  REL_GEMINI_RPM?: string;
};

export type NewsConfigCheck = {
  id: string;
  ok: boolean;
  detail: string;
};

export type News433ConfigReport = {
  ready: boolean;
  checks: NewsConfigCheck[];
  quotaPolicy: {
    dayLimit: number | null;
    rpmLimit: number | null;
    maxDayCeiling: 96;
    maxRpmCeiling: 6;
    timezone: "America/Los_Angeles";
    estimatedCallsPerPost: 4;
  };
};

const TOKEN_RE = /^[a-zA-Z0-9_-]{32,128}$/;

function parseBoundedInt(value: string | undefined, max: number): number | null {
  if (!value || !/^[1-9]\d?$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= max ? n : null;
}

export function validateNews433Config(
  env: News433ConfigEnv,
  nowMs: number = Date.now(),
): News433ConfigReport {
  const expiry = Date.parse(env.REL_NEWS_UNTIL ?? "");
  const expiryOk =
    Number.isFinite(expiry) &&
    expiry > nowMs &&
    new Date(expiry).toISOString() === env.REL_NEWS_UNTIL;
  const source433Only =
    env.MVP_STAGE === "production" && env.REL_NEWS_SYNC === "433";
  const tokensOk =
    TOKEN_RE.test(env.REL_NEWS_TOKEN ?? "") &&
    TOKEN_RE.test(env.REL_NEWS_GRANT ?? "") &&
    env.REL_NEWS_TOKEN !== env.REL_NEWS_GRANT;
  const metaOk =
    env.REL_META_PERMISSION === "business-discovery-433" &&
    Boolean(env.META_PAGE_ACCESS_TOKEN?.trim()) &&
    /^\d+$/.test(env.META_IG_BUSINESS_ACCOUNT_ID ?? "") &&
    /^v\d+\.\d+$/.test(env.META_GRAPH_API_VERSION ?? "");
  const dayLimit = parseBoundedInt(env.REL_GEMINI_DAY_LIMIT, 96);
  const rpmLimit = parseBoundedInt(env.REL_GEMINI_RPM, 6);
  const geminiOk =
    Boolean(env.GEMINI_API_KEY?.trim()) &&
    env.REL_GEMINI_FREE === "confirmed" &&
    dayLimit !== null &&
    rpmLimit !== null;

  const checks: NewsConfigCheck[] = [
    {
      id: "single_source_433_only",
      ok: source433Only,
      detail: source433Only
        ? "已鎖定 MVP_STAGE=production 且僅允許 433 單來源（禁止 Fabrizio Romano）"
        : "MVP_STAGE 非 production 或 REL_NEWS_SYNC 非 433（未授權來源一律拒絕）",
    },
    {
      id: "release_window_valid",
      ok: expiryOk,
      detail: expiryOk
        ? "REL_NEWS_UNTIL 為未來有效 UTC 毫秒 ISO 時限"
        : "REL_NEWS_UNTIL 缺失、格式錯誤或已過期",
    },
    {
      id: "distinct_private_tokens",
      ok: tokensOk,
      detail: tokensOk
        ? "REL_NEWS_TOKEN 與 REL_NEWS_GRANT 長度合規且彼此分離（值已遮蔽）"
        : "REL_NEWS_TOKEN／REL_NEWS_GRANT 缺失、長度不符或兩者重複",
    },
    {
      id: "meta_433_permission_and_binding",
      ok: metaOk,
      detail: metaOk
        ? "REL_META_PERMISSION=business-discovery-433 與 Meta Graph 設定格式正確"
        : "Meta 433 權限聲明、Token、帳戶 ID 或 Graph 版本格式不完整",
    },
    {
      id: "gemini_free_quota_caps",
      ok: geminiOk,
      detail: geminiOk
        ? `Gemini Free 已確認（日上限 ${dayLimit}/96、RPM ${rpmLimit}/6，太平洋時間換日）`
        : "Gemini API Key、免費方案確認或日上限（1-96）／RPM（1-6）不合規",
    },
  ];

  return {
    ready: checks.every((item) => item.ok),
    checks,
    quotaPolicy: {
      dayLimit,
      rpmLimit,
      maxDayCeiling: 96,
      maxRpmCeiling: 6,
      timezone: "America/Los_Angeles",
      estimatedCallsPerPost: 4,
    },
  };
}

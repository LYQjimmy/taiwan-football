import { formatTaipeiKickoff } from "./normalize";

export type BroadcastVerificationLevel =
  | "primary_rights"
  | "unverified"
  | "announcement_pending";

export type TaiwanBroadcastRule = {
  competitionSlug: string;
  season: string;
  rightsHolderZh: string;
  coverageScopeZh: string;
  platformsZh: readonly string[];
  shortLabelZh: string;
  disclaimerZh: string;
  verifiedLevel: BroadcastVerificationLevel;
  sourceUrl: string | null;
  verifiedAt: string | null;
};

export type BroadcastOverrideEntry = {
  platformsZh: readonly string[];
  shortLabelZh: string;
  disclaimerZh?: string;
  season?: string;
  rightsHolderZh?: string;
  coverageScopeZh?: string;
  sourceUrl?: string | null;
  verifiedAt?: string | null;
};

export type BroadcastOverrideTable = {
  byFixtureId?: Record<string, BroadcastOverrideEntry>;
  byCompetitionSlug?: Record<string, BroadcastOverrideEntry>;
};

export type ResolvedTaiwanBroadcast = {
  season: string;
  rightsHolderZh: string;
  coverageScopeZh: string;
  platformsZh: readonly string[];
  shortLabelZh: string;
  fullLabelZh: string;
  disclaimerZh: string;
  verifiedLevel: BroadcastVerificationLevel;
  sourceUrl: string | null;
  verifiedAt: string | null;
  isOverride: boolean;
};

export type TaipeiViewingSlot = {
  kind: "prime" | "late_night" | "overnight" | "daytime";
  labelZh: string;
  hintZh: string;
};

const ELTA_ANNOUNCEMENT_SOURCE =
  "https://eltaott.tv/customer/announcement_content/51";
const DAZN_TW_NEWS_SOURCE = "https://www.dazn.com/zh-TW/news";
const VERIFIED_SEASON_26_27 = "2026/27";
const VERIFIED_DATE = "2026-12-31";
const DEFAULT_DISCLAIMER = "實際轉播場次與頻道以各合法平台官方節目表為準";

/**
 * Zero-API-cost deterministic Taiwan legal broadcast rules by competition
 * verified for the 2026/27 season. International tournaments that are not
 * verified per-season are explicitly marked `announcement_pending` (`sourceUrl: null`).
 */
export const LEAGUE_BROADCAST_RULES: Record<string, TaiwanBroadcastRule> = {
  "premier-league": {
    competitionSlug: "premier-league",
    season: VERIFIED_SEASON_26_27,
    rightsHolderZh: "愛爾達電視（ELTA）",
    coverageScopeZh: "全季 380 場（Hami Video 無授權播出）",
    platformsZh: ["愛爾達體育台（ELTA.tv）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh:
      "Hami Video 無授權播出英超；實際轉播頻道與時段以愛爾達／MOD 官方節目表為準",
    verifiedLevel: "primary_rights",
    sourceUrl: ELTA_ANNOUNCEMENT_SOURCE,
    verifiedAt: VERIFIED_DATE,
  },
  laliga: {
    competitionSlug: "laliga",
    season: VERIFIED_SEASON_26_27,
    rightsHolderZh: "DAZN Taiwan（全台獨家）",
    coverageScopeZh: "全季 38 輪 380 場",
    platformsZh: ["DAZN Taiwan"],
    shortLabelZh: "DAZN 獨家",
    disclaimerZh:
      "2026/27 賽季西甲由 DAZN Taiwan 全台獨家播映；實際場次排播以 DAZN 官方節目表為準",
    verifiedLevel: "primary_rights",
    sourceUrl: DAZN_TW_NEWS_SOURCE,
    verifiedAt: VERIFIED_DATE,
  },
  bundesliga: {
    competitionSlug: "bundesliga",
    season: VERIFIED_SEASON_26_27,
    rightsHolderZh: "愛爾達電視（ELTA）",
    coverageScopeZh: "每輪精選場次（Hami Video 同步精選場次）",
    platformsZh: [
      "愛爾達體育台（ELTA.tv）",
      "中華電信 MOD",
      "Hami Video（精選場次）",
    ],
    shortLabelZh: "愛爾達 / MOD / Hami",
    disclaimerZh:
      "Hami Video 僅提供精選場次；實際轉播場次以愛爾達／MOD 官方節目表為準",
    verifiedLevel: "primary_rights",
    sourceUrl: ELTA_ANNOUNCEMENT_SOURCE,
    verifiedAt: VERIFIED_DATE,
  },
  "serie-a": {
    competitionSlug: "serie-a",
    season: VERIFIED_SEASON_26_27,
    rightsHolderZh: "愛爾達電視（ELTA）",
    coverageScopeZh: "每輪精選場次（Hami Video 同步精選場次）",
    platformsZh: [
      "愛爾達體育台（ELTA.tv）",
      "中華電信 MOD",
      "Hami Video（精選場次）",
    ],
    shortLabelZh: "愛爾達 / MOD / Hami",
    disclaimerZh:
      "Hami Video 僅提供精選場次；實際轉播場次以愛爾達／MOD 官方節目表為準",
    verifiedLevel: "primary_rights",
    sourceUrl: ELTA_ANNOUNCEMENT_SOURCE,
    verifiedAt: VERIFIED_DATE,
  },
  "ligue-1": {
    competitionSlug: "ligue-1",
    season: VERIFIED_SEASON_26_27,
    rightsHolderZh: "愛爾達電視（ELTA）",
    coverageScopeZh: "每輪精選場次（Hami Video 同步精選場次）",
    platformsZh: [
      "愛爾達體育台（ELTA.tv）",
      "中華電信 MOD",
      "Hami Video（精選場次）",
    ],
    shortLabelZh: "愛爾達 / MOD / Hami",
    disclaimerZh:
      "Hami Video 僅提供精選場次；實際轉播場次以愛爾達／MOD 官方節目表為準",
    verifiedLevel: "primary_rights",
    sourceUrl: ELTA_ANNOUNCEMENT_SOURCE,
    verifiedAt: VERIFIED_DATE,
  },
  "champions-league": {
    competitionSlug: "champions-league",
    season: VERIFIED_SEASON_26_27,
    rightsHolderZh: "愛爾達電視（ELTA）",
    coverageScopeZh: "聯賽階段至決賽轉播（Hami Video 無授權播出）",
    platformsZh: ["愛爾達體育台（ELTA.tv）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh:
      "Hami Video 無授權播出歐冠；實際轉播場次以愛爾達／MOD 官方節目表為準",
    verifiedLevel: "primary_rights",
    sourceUrl: ELTA_ANNOUNCEMENT_SOURCE,
    verifiedAt: VERIFIED_DATE,
  },
  "europa-league": {
    competitionSlug: "europa-league",
    season: VERIFIED_SEASON_26_27,
    rightsHolderZh: "愛爾達電視（ELTA）",
    coverageScopeZh: "各輪精選場次（Hami Video 同步精選場次）",
    platformsZh: [
      "愛爾達體育台（ELTA.tv）",
      "中華電信 MOD",
      "Hami Video（精選場次）",
    ],
    shortLabelZh: "愛爾達 / MOD / Hami",
    disclaimerZh:
      "Hami Video 僅提供精選場次；實際轉播場次以愛爾達／MOD 官方節目表為準",
    verifiedLevel: "primary_rights",
    sourceUrl: ELTA_ANNOUNCEMENT_SOURCE,
    verifiedAt: VERIFIED_DATE,
  },
  "conference-league": {
    competitionSlug: "conference-league",
    season: VERIFIED_SEASON_26_27,
    rightsHolderZh: "愛爾達電視（ELTA）",
    coverageScopeZh: "各輪精選場次（Hami Video 同步精選場次）",
    platformsZh: [
      "愛爾達體育台（ELTA.tv）",
      "中華電信 MOD",
      "Hami Video（精選場次）",
    ],
    shortLabelZh: "愛爾達 / MOD / Hami",
    disclaimerZh:
      "Hami Video 僅提供精選場次；實際轉播場次以愛爾達／MOD 官方節目表為準",
    verifiedLevel: "primary_rights",
    sourceUrl: ELTA_ANNOUNCEMENT_SOURCE,
    verifiedAt: VERIFIED_DATE,
  },
  "nations-league": {
    competitionSlug: "nations-league",
    season: VERIFIED_SEASON_26_27,
    rightsHolderZh: "愛爾達電視（ELTA）",
    coverageScopeZh: "精選場次（實際場次依官方賽前節目表為準）",
    platformsZh: [
      "愛爾達體育台（ELTA.tv）",
      "中華電信 MOD",
      "Hami Video（精選場次）",
    ],
    shortLabelZh: "愛爾達 / MOD / Hami",
    disclaimerZh: "實際轉播場次與串流安排依官方賽前節目表為準",
    verifiedLevel: "primary_rights",
    sourceUrl: ELTA_ANNOUNCEMENT_SOURCE,
    verifiedAt: VERIFIED_DATE,
  },
  euro: {
    competitionSlug: "euro",
    season: "依當屆公告",
    rightsHolderZh: "待當屆台灣官方轉播公告",
    coverageScopeZh: "依當屆台灣官方轉播公告為準",
    platformsZh: ["依當屆台灣官方轉播公告為準"],
    shortLabelZh: "依當屆官方公告",
    disclaimerZh: "國際盃賽未逐季預先鎖定授權，請依當屆台灣官方轉播公告為準",
    verifiedLevel: "announcement_pending",
    sourceUrl: null,
    verifiedAt: null,
  },
  "copa-america": {
    competitionSlug: "copa-america",
    season: "依當屆公告",
    rightsHolderZh: "待當屆台灣官方轉播公告",
    coverageScopeZh: "依當屆台灣官方轉播公告為準",
    platformsZh: ["依當屆台灣官方轉播公告為準"],
    shortLabelZh: "依當屆官方公告",
    disclaimerZh: "國際盃賽未逐季預先鎖定授權，請依當屆台灣官方轉播公告為準",
    verifiedLevel: "announcement_pending",
    sourceUrl: null,
    verifiedAt: null,
  },
  "asian-cup": {
    competitionSlug: "asian-cup",
    season: "依當屆公告",
    rightsHolderZh: "待當屆台灣官方轉播公告",
    coverageScopeZh: "依當屆台灣官方轉播公告為準",
    platformsZh: ["依當屆台灣官方轉播公告為準"],
    shortLabelZh: "依當屆官方公告",
    disclaimerZh: "國際盃賽未逐季預先鎖定授權，請依當屆台灣官方轉播公告為準",
    verifiedLevel: "announcement_pending",
    sourceUrl: null,
    verifiedAt: null,
  },
  "world-cup-qualifiers": {
    competitionSlug: "world-cup-qualifiers",
    season: "依當屆公告",
    rightsHolderZh: "待當屆台灣官方轉播公告",
    coverageScopeZh: "依當屆台灣官方轉播公告為準",
    platformsZh: ["依當屆台灣官方轉播公告為準"],
    shortLabelZh: "依當屆官方公告",
    disclaimerZh: "各洲資格賽未逐季預先鎖定授權，請依當屆台灣官方轉播公告為準",
    verifiedLevel: "announcement_pending",
    sourceUrl: null,
    verifiedAt: null,
  },
};

const FALLBACK_BROADCAST: TaiwanBroadcastRule = {
  competitionSlug: "default",
  season: "依當屆公告",
  rightsHolderZh: "尚未驗證",
  coverageScopeZh: "依當屆台灣官方轉播公告為準",
  platformsZh: ["依當屆台灣官方轉播公告為準"],
  shortLabelZh: "依官方公告",
  disclaimerZh: DEFAULT_DISCLAIMER,
  verifiedLevel: "unverified",
  sourceUrl: null,
  verifiedAt: null,
};

function sanitizeOverrideEntry(raw: unknown): BroadcastOverrideEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const shortLabelZh =
    typeof obj.shortLabelZh === "string" ? obj.shortLabelZh.trim().slice(0, 48) : "";
  const platformsZh = Array.isArray(obj.platformsZh)
    ? obj.platformsZh
        .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        .map((p) => p.trim().slice(0, 64))
        .slice(0, 4)
    : [];
  if (!shortLabelZh || platformsZh.length === 0) return null;
  const disclaimerZh =
    typeof obj.disclaimerZh === "string" && obj.disclaimerZh.trim()
      ? obj.disclaimerZh.trim().slice(0, 120)
      : undefined;
  const season =
    typeof obj.season === "string" && obj.season.trim()
      ? obj.season.trim().slice(0, 24)
      : undefined;
  const rightsHolderZh =
    typeof obj.rightsHolderZh === "string" && obj.rightsHolderZh.trim()
      ? obj.rightsHolderZh.trim().slice(0, 64)
      : undefined;
  const coverageScopeZh =
    typeof obj.coverageScopeZh === "string" && obj.coverageScopeZh.trim()
      ? obj.coverageScopeZh.trim().slice(0, 80)
      : undefined;
  const sourceUrl =
    typeof obj.sourceUrl === "string" && obj.sourceUrl.startsWith("https://")
      ? obj.sourceUrl.trim().slice(0, 256)
      : undefined;
  const verifiedAt =
    typeof obj.verifiedAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(obj.verifiedAt.trim())
      ? obj.verifiedAt.trim()
      : undefined;
  return {
    platformsZh,
    shortLabelZh,
    disclaimerZh,
    season,
    rightsHolderZh,
    coverageScopeZh,
    sourceUrl,
    verifiedAt,
  };
}

/**
 * Safely parses an optional JSON override string (e.g. from environment config)
 * failing closed to an empty table on invalid input.
 */
export function parseBroadcastOverridesJson(
  raw: string | undefined | null,
): BroadcastOverrideTable {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const byFixtureId: Record<string, BroadcastOverrideEntry> = {};
    const byCompetitionSlug: Record<string, BroadcastOverrideEntry> = {};

    if (record.byFixtureId && typeof record.byFixtureId === "object") {
      for (const [k, v] of Object.entries(record.byFixtureId as Record<string, unknown>)) {
        const clean = sanitizeOverrideEntry(v);
        if (clean && k.trim()) byFixtureId[k.trim()] = clean;
      }
    }
    if (record.byCompetitionSlug && typeof record.byCompetitionSlug === "object") {
      for (const [k, v] of Object.entries(
        record.byCompetitionSlug as Record<string, unknown>,
      )) {
        const clean = sanitizeOverrideEntry(v);
        if (clean && k.trim()) byCompetitionSlug[k.trim()] = clean;
      }
    }
    return { byFixtureId, byCompetitionSlug };
  } catch {
    return {};
  }
}

/**
 * Resolves Taiwan legal broadcast display metadata for a competition or fixture.
 * Priority: fixtureId override -> competitionSlug override -> built-in league rules.
 */
export function resolveTaiwanBroadcast(
  input: { competitionSlug: string; fixtureId?: string },
  overrides?: BroadcastOverrideTable,
): ResolvedTaiwanBroadcast {
  const baseRule = LEAGUE_BROADCAST_RULES[input.competitionSlug] ?? FALLBACK_BROADCAST;

  const fixtureOverride =
    input.fixtureId && overrides?.byFixtureId?.[input.fixtureId]
      ? overrides.byFixtureId[input.fixtureId]
      : null;
  if (fixtureOverride) {
    return {
      season: fixtureOverride.season ?? baseRule.season,
      rightsHolderZh: fixtureOverride.rightsHolderZh ?? baseRule.rightsHolderZh,
      coverageScopeZh: fixtureOverride.coverageScopeZh ?? baseRule.coverageScopeZh,
      platformsZh: fixtureOverride.platformsZh,
      shortLabelZh: fixtureOverride.shortLabelZh,
      fullLabelZh: fixtureOverride.platformsZh.join("、"),
      disclaimerZh: fixtureOverride.disclaimerZh ?? DEFAULT_DISCLAIMER,
      verifiedLevel: baseRule.verifiedLevel,
      sourceUrl:
        fixtureOverride.sourceUrl !== undefined
          ? fixtureOverride.sourceUrl
          : baseRule.sourceUrl,
      verifiedAt:
        fixtureOverride.verifiedAt !== undefined
          ? fixtureOverride.verifiedAt
          : baseRule.verifiedAt,
      isOverride: true,
    };
  }

  const compOverride = overrides?.byCompetitionSlug?.[input.competitionSlug] ?? null;
  if (compOverride) {
    return {
      season: compOverride.season ?? baseRule.season,
      rightsHolderZh: compOverride.rightsHolderZh ?? baseRule.rightsHolderZh,
      coverageScopeZh: compOverride.coverageScopeZh ?? baseRule.coverageScopeZh,
      platformsZh: compOverride.platformsZh,
      shortLabelZh: compOverride.shortLabelZh,
      fullLabelZh: compOverride.platformsZh.join("、"),
      disclaimerZh: compOverride.disclaimerZh ?? DEFAULT_DISCLAIMER,
      verifiedLevel: baseRule.verifiedLevel,
      sourceUrl:
        compOverride.sourceUrl !== undefined ? compOverride.sourceUrl : baseRule.sourceUrl,
      verifiedAt:
        compOverride.verifiedAt !== undefined ? compOverride.verifiedAt : baseRule.verifiedAt,
      isOverride: true,
    };
  }

  return {
    season: baseRule.season,
    rightsHolderZh: baseRule.rightsHolderZh,
    coverageScopeZh: baseRule.coverageScopeZh,
    platformsZh: baseRule.platformsZh,
    shortLabelZh: baseRule.shortLabelZh,
    fullLabelZh: baseRule.platformsZh.join("、"),
    disclaimerZh: baseRule.disclaimerZh,
    verifiedLevel: baseRule.verifiedLevel,
    sourceUrl: baseRule.sourceUrl,
    verifiedAt: baseRule.verifiedAt,
    isOverride: false,
  };
}

/**
 * Classifies a match kickoff into a Taiwan viewing-time friendliness badge
 * strictly from UTC -> Asia/Taipei wall-clock hour (zero external calls).
 */
export function classifyTaipeiViewingSlot(kickoffAt: string): TaipeiViewingSlot {
  const date = new Date(kickoffAt);
  if (Number.isNaN(date.getTime())) {
    return {
      kind: "daytime",
      labelZh: "開賽待定",
      hintZh: "以主辦單位公告時間為準",
    };
  }
  const taipei = new Date(date.getTime() + 8 * 60 * 60 * 1_000);
  const hour = taipei.getUTCHours();

  if (hour >= 18 && hour <= 22) {
    return {
      kind: "prime",
      labelZh: "黃金時段",
      hintZh: "台灣晚間開踢，不需熬夜即可收看",
    };
  }
  if (hour === 23 || hour === 0) {
    return {
      kind: "late_night",
      labelZh: "深夜場",
      hintZh: "跨夜開球，建議預留隔日作息",
    };
  }
  if (hour >= 1 && hour <= 5) {
    return {
      kind: "overnight",
      labelZh: "凌晨熬夜場",
      hintZh: "歐洲晚場對應台灣凌晨，可先匯出 .ics 設鬧鐘",
    };
  }
  const kickoff = formatTaipeiKickoff(kickoffAt);
  return {
    kind: "daytime",
    labelZh: "日間場",
    hintZh: `台灣時間 ${kickoff.time} 開踢`,
  };
}

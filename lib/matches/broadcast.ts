import { formatTaipeiKickoff } from "./normalize";

export type TaiwanBroadcastRule = {
  competitionSlug: string;
  platformsZh: readonly string[];
  shortLabelZh: string;
  disclaimerZh: string;
  verifiedLevel: "primary_rights" | "seasonal_rights" | "event_based";
};

export type BroadcastOverrideEntry = {
  platformsZh: readonly string[];
  shortLabelZh: string;
  disclaimerZh?: string;
};

export type BroadcastOverrideTable = {
  byFixtureId?: Record<string, BroadcastOverrideEntry>;
  byCompetitionSlug?: Record<string, BroadcastOverrideEntry>;
};

export type ResolvedTaiwanBroadcast = {
  platformsZh: readonly string[];
  shortLabelZh: string;
  fullLabelZh: string;
  disclaimerZh: string;
  isOverride: boolean;
};

export type TaipeiViewingSlot = {
  kind: "prime" | "late_night" | "overnight" | "daytime";
  labelZh: string;
  hintZh: string;
};

const DEFAULT_DISCLAIMER = "實際轉播場次與頻道以各合法平台節目表為準";

/**
 * Zero-API-cost deterministic Taiwan legal broadcast reference rules by competition.
 * Can be overridden per competition or per fixture via BroadcastOverrideTable
 * without consuming any upstream football API quota.
 */
export const LEAGUE_BROADCAST_RULES: Record<string, TaiwanBroadcastRule> = {
  "premier-league": {
    competitionSlug: "premier-league",
    platformsZh: ["愛爾達體育台（ELTA TV）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "primary_rights",
  },
  laliga: {
    competitionSlug: "laliga",
    platformsZh: ["DAZN Taiwan", "愛爾達體育台（依賽季授權）"],
    shortLabelZh: "DAZN / 愛爾達",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "seasonal_rights",
  },
  bundesliga: {
    competitionSlug: "bundesliga",
    platformsZh: ["愛爾達體育台（ELTA TV）", "DAZN Taiwan（依賽季授權）"],
    shortLabelZh: "愛爾達 / DAZN",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "seasonal_rights",
  },
  "serie-a": {
    competitionSlug: "serie-a",
    platformsZh: ["愛爾達體育台（ELTA TV）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "seasonal_rights",
  },
  "ligue-1": {
    competitionSlug: "ligue-1",
    platformsZh: ["台灣合法授權平台（視賽季公告）"],
    shortLabelZh: "依賽季授權公告",
    disclaimerZh: "法甲台灣轉播權依賽季變動，請查詢愛爾達或 DAZN 官方節目表",
    verifiedLevel: "seasonal_rights",
  },
  "champions-league": {
    competitionSlug: "champions-league",
    platformsZh: ["愛爾達體育台（ELTA TV）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "primary_rights",
  },
  "europa-league": {
    competitionSlug: "europa-league",
    platformsZh: ["愛爾達體育台（ELTA TV）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "primary_rights",
  },
  "conference-league": {
    competitionSlug: "conference-league",
    platformsZh: ["愛爾達體育台（ELTA TV）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "primary_rights",
  },
  "nations-league": {
    competitionSlug: "nations-league",
    platformsZh: ["愛爾達體育台（ELTA TV）", "UEFA.tv（部分場次）"],
    shortLabelZh: "愛爾達 / UEFA.tv",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "event_based",
  },
  euro: {
    competitionSlug: "euro",
    platformsZh: ["愛爾達體育台（ELTA TV）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "event_based",
  },
  "copa-america": {
    competitionSlug: "copa-america",
    platformsZh: ["愛爾達體育台（ELTA TV）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "event_based",
  },
  "asian-cup": {
    competitionSlug: "asian-cup",
    platformsZh: ["愛爾達體育台（ELTA TV）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh: DEFAULT_DISCLAIMER,
    verifiedLevel: "event_based",
  },
  "world-cup-qualifiers": {
    competitionSlug: "world-cup-qualifiers",
    platformsZh: ["愛爾達體育台（ELTA TV）", "中華電信 MOD / 授權平台"],
    shortLabelZh: "愛爾達 / 授權平台",
    disclaimerZh: "各洲資格賽轉播權依賽區與賽事期間公告為準",
    verifiedLevel: "event_based",
  },
};

const FALLBACK_BROADCAST: TaiwanBroadcastRule = {
  competitionSlug: "default",
  platformsZh: ["台灣合法授權轉播平台"],
  shortLabelZh: "依官方節目表",
  disclaimerZh: DEFAULT_DISCLAIMER,
  verifiedLevel: "event_based",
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
  return { platformsZh, shortLabelZh, disclaimerZh };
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
  const fixtureOverride =
    input.fixtureId && overrides?.byFixtureId?.[input.fixtureId]
      ? overrides.byFixtureId[input.fixtureId]
      : null;
  if (fixtureOverride) {
    return {
      platformsZh: fixtureOverride.platformsZh,
      shortLabelZh: fixtureOverride.shortLabelZh,
      fullLabelZh: fixtureOverride.platformsZh.join("、"),
      disclaimerZh: fixtureOverride.disclaimerZh ?? DEFAULT_DISCLAIMER,
      isOverride: true,
    };
  }

  const compOverride = overrides?.byCompetitionSlug?.[input.competitionSlug] ?? null;
  if (compOverride) {
    return {
      platformsZh: compOverride.platformsZh,
      shortLabelZh: compOverride.shortLabelZh,
      fullLabelZh: compOverride.platformsZh.join("、"),
      disclaimerZh: compOverride.disclaimerZh ?? DEFAULT_DISCLAIMER,
      isOverride: true,
    };
  }

  const rule = LEAGUE_BROADCAST_RULES[input.competitionSlug] ?? FALLBACK_BROADCAST;
  return {
    platformsZh: rule.platformsZh,
    shortLabelZh: rule.shortLabelZh,
    fullLabelZh: rule.platformsZh.join("、"),
    disclaimerZh: rule.disclaimerZh,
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

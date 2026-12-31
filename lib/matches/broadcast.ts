import { formatTaipeiKickoff } from "./normalize";

export type BroadcastVerificationLevel =
  | "primary_rights"
  | "unverified_override"
  | "unverified"
  | "announcement_pending"
  | "temporarily_unavailable";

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
  /** True when D1 broadcast_overrides failed with a non-missing-table read error (P1-02). */
  unavailable?: boolean;
};

const RESERVED_PROTOTYPE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "tostring",
  "valueof",
  "hasownproperty",
]);

export function isReservedPrototypeKey(key: unknown): boolean {
  if (typeof key !== "string") return true;
  const trimmed = key.trim();
  if (!trimmed) return true;
  return (
    RESERVED_PROTOTYPE_KEYS.has(trimmed) ||
    RESERVED_PROTOTYPE_KEYS.has(trimmed.toLowerCase())
  );
}

export function createNullProtoRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/**
 * Converts a null-prototype `BroadcastOverrideTable` into a React 19 RSC
 * Flight-serializable plain-object copy while strictly stripping any reserved
 * prototype keys. Callers on the server->client boundary pass this to Client
 * Components; `resolveTaiwanBroadcast` still checks `isReservedPrototypeKey`
 * and `Object.hasOwn` on every lookup.
 */
export function toSerializableBroadcastOverrides(
  overrides: BroadcastOverrideTable | undefined,
): BroadcastOverrideTable | undefined {
  if (!overrides) return undefined;
  const byFixtureId: Record<string, BroadcastOverrideEntry> = {};
  if (overrides.byFixtureId) {
    for (const [k, v] of Object.entries(overrides.byFixtureId)) {
      if (!isReservedPrototypeKey(k)) {
        byFixtureId[k] = v;
      }
    }
  }
  const byCompetitionSlug: Record<string, BroadcastOverrideEntry> = {};
  if (overrides.byCompetitionSlug) {
    for (const [k, v] of Object.entries(overrides.byCompetitionSlug)) {
      if (!isReservedPrototypeKey(k)) {
        byCompetitionSlug[k] = v;
      }
    }
  }
  return {
    byFixtureId,
    byCompetitionSlug,
    ...(overrides.unavailable === true ? { unavailable: true } : {}),
  };
}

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
const DAZN_TW_NEWS_SOURCE =
  "https://www.dazn.com/zh-TW/news/%E8%B6%B3%E7%90%83/%E4%B8%96%E7%95%8C%E7%9B%83%E5%86%A0%E8%BB%8D%E5%9B%9E%E5%88%B0%E5%86%A0%E8%BB%8D%E7%9A%84%E7%94%A2%E5%9C%B0-2026-27%E8%A5%BF%E7%94%B2816%E9%96%8B%E8%B8%A2dazn%E5%85%A8%E5%8F%B0%E7%8D%A8%E5%AE%B6%E8%BD%89%E6%92%AD/1wmy9iafv6bnp145trx4foneuz";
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
    coverageScopeZh:
      "ELTA.tv 提供每輪精選場次，MOD 提供精選轉播，Hami Video 無授權播出",
    platformsZh: ["愛爾達體育台（ELTA.tv）", "中華電信 MOD"],
    shortLabelZh: "愛爾達 / MOD",
    disclaimerZh:
      "ELTA.tv 提供每輪精選場次，MOD 提供精選轉播，Hami Video 無授權播出；實際轉播頻道與時段以愛爾達／MOD 官方節目表為準",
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

export const TEMPORARILY_UNAVAILABLE_BROADCAST: Readonly<ResolvedTaiwanBroadcast> =
  Object.freeze({
    season: "待確認",
    rightsHolderZh: "轉播資訊暫時無法確認",
    coverageScopeZh: "台灣轉播資訊暫時無法確認，請以官方賽前節目表為準",
    platformsZh: ["台灣轉播資訊暫時無法確認，請以官方賽前節目表為準"],
    shortLabelZh: "轉播待確認",
    fullLabelZh: "台灣轉播資訊暫時無法確認，請以官方賽前節目表為準",
    disclaimerZh:
      "因轉播覆寫資料暫時無法讀取，請直接以各合法平台官方賽前節目表為準",
    verifiedLevel: "temporarily_unavailable",
    sourceUrl: null,
    verifiedAt: null,
    isOverride: false,
  });

const STRICT_HTTPS_RAW_RE = /^https:\/\/[^/?#@\\]+(?:[/?#]|$)/;

export function isValidStrictHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) {
    return false;
  }
  if (raw !== raw.trim() || /\s/.test(raw)) {
    return false;
  }
  if (!STRICT_HTTPS_RAW_RE.test(raw)) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === "https:" &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.hostname.includes(".") &&
      !parsed.hostname.startsWith(".") &&
      !parsed.hostname.endsWith(".") &&
      !parsed.hostname.includes("..")
    );
  } catch {
    return false;
  }
}

export function isValidStrictIsoDate(raw: unknown): raw is string {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return false;
  }
  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(5, 7));
  const day = Number(raw.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === raw
  );
}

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
  const sourceUrl = isValidStrictHttpsUrl(obj.sourceUrl)
    ? obj.sourceUrl
    : undefined;
  const verifiedAt = isValidStrictIsoDate(obj.verifiedAt)
    ? obj.verifiedAt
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
    const byFixtureId = createNullProtoRecord<BroadcastOverrideEntry>();
    const byCompetitionSlug = createNullProtoRecord<BroadcastOverrideEntry>();

    if (
      Object.hasOwn(record, "byFixtureId") &&
      record.byFixtureId &&
      typeof record.byFixtureId === "object" &&
      !Array.isArray(record.byFixtureId)
    ) {
      for (const [k, v] of Object.entries(record.byFixtureId as Record<string, unknown>)) {
        const key = k.trim();
        if (!key || isReservedPrototypeKey(key)) continue;
        const clean = sanitizeOverrideEntry(v);
        if (clean) byFixtureId[key] = clean;
      }
    }
    if (
      Object.hasOwn(record, "byCompetitionSlug") &&
      record.byCompetitionSlug &&
      typeof record.byCompetitionSlug === "object" &&
      !Array.isArray(record.byCompetitionSlug)
    ) {
      for (const [k, v] of Object.entries(
        record.byCompetitionSlug as Record<string, unknown>,
      )) {
        const key = k.trim();
        if (!key || isReservedPrototypeKey(key)) continue;
        const clean = sanitizeOverrideEntry(v);
        if (clean) byCompetitionSlug[key] = clean;
      }
    }
    return { byFixtureId, byCompetitionSlug };
  } catch {
    return {};
  }
}

function applyBroadcastOverride(
  override: BroadcastOverrideEntry,
  baseRule: TaiwanBroadcastRule,
): ResolvedTaiwanBroadcast {
  const hasOwnEvidence =
    isValidStrictHttpsUrl(override.sourceUrl) &&
    isValidStrictIsoDate(override.verifiedAt);
  return {
    season: override.season ?? baseRule.season,
    rightsHolderZh:
      override.rightsHolderZh ??
      (hasOwnEvidence ? baseRule.rightsHolderZh : "自訂覆寫（待查證）"),
    coverageScopeZh:
      override.coverageScopeZh ??
      (hasOwnEvidence ? baseRule.coverageScopeZh : "依覆寫公告與官方節目表為準"),
    platformsZh: override.platformsZh,
    shortLabelZh: override.shortLabelZh,
    fullLabelZh: override.platformsZh.join("、"),
    disclaimerZh: override.disclaimerZh ?? DEFAULT_DISCLAIMER,
    verifiedLevel: hasOwnEvidence ? "primary_rights" : "unverified_override",
    sourceUrl: hasOwnEvidence ? override.sourceUrl! : null,
    verifiedAt: hasOwnEvidence ? override.verifiedAt! : null,
    isOverride: true,
  };
}

/**
 * Resolves Taiwan legal broadcast display metadata for a competition or fixture.
 * Priority: fixtureId override -> competitionSlug override -> built-in league rules.
 * Custom overrides without their own `sourceUrl` + `verifiedAt` never inherit
 * `primary_rights`, `sourceUrl`, or `verifiedAt` from the base rule.
 */
export function resolveTaiwanBroadcast(
  input: { competitionSlug: string; fixtureId?: string },
  overrides?: BroadcastOverrideTable,
): ResolvedTaiwanBroadcast {
  // P1-02: Non-missing-table D1 read error degrades to temporarily_unavailable
  // instead of silently reviving potentially outdated primary_rights rules.
  if (overrides?.unavailable === true) {
    return { ...TEMPORARILY_UNAVAILABLE_BROADCAST };
  }

  const baseRule =
    !isReservedPrototypeKey(input.competitionSlug) &&
    Object.hasOwn(LEAGUE_BROADCAST_RULES, input.competitionSlug)
      ? LEAGUE_BROADCAST_RULES[input.competitionSlug]
      : FALLBACK_BROADCAST;

  const fixtureOverride =
    input.fixtureId &&
    !isReservedPrototypeKey(input.fixtureId) &&
    overrides?.byFixtureId &&
    Object.hasOwn(overrides.byFixtureId, input.fixtureId)
      ? overrides.byFixtureId[input.fixtureId]
      : null;
  if (fixtureOverride) {
    return applyBroadcastOverride(fixtureOverride, baseRule);
  }

  const compOverride =
    !isReservedPrototypeKey(input.competitionSlug) &&
    overrides?.byCompetitionSlug &&
    Object.hasOwn(overrides.byCompetitionSlug, input.competitionSlug)
      ? overrides.byCompetitionSlug[input.competitionSlug]
      : null;
  if (compOverride) {
    return applyBroadcastOverride(compOverride, baseRule);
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

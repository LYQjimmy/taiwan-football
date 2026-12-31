import type {
  AuthorizationScope,
  NewsProviderKind,
  SourceAuthorizationCheck,
  SourceRegistryEntry,
  SourceReliabilityTier,
} from "./types";

/**
 * Strictly prohibited sources. Fabrizio Romano remains permanently outside
 * authorization scope (preserving existing REL-01 & RPL-02 policy).
 */
export const PROHIBITED_SOURCE_IDS = new Set([
  "fabriziorom",
  "fabrizio_romano",
  "fabrizio-romano",
  "fabrizioromano",
]);

const PROHIBITED_TEXT_RE = /\bfabrizio\s*romano\b|\bfabriziorom\b/i;

/** PR #31-inspired strict grantRef pattern (6-80 ASCII slug chars). */
export const GRANT_REF_RE = /^[A-Za-z0-9_-]{6,80}$/;

const PUBLISHABLE_SCOPES = new Set<AuthorizationScope>([
  "summary_with_attribution",
  "full_syndication",
]);

export const PROVIDER_KIND_LABELS_ZH: Record<NewsProviderKind, string> = {
  official_website: "官方網站",
  rss: "RSS 訂閱源",
  licensed_api: "授權新聞 API",
  meta: "Meta 社群候選",
  ai_search: "AI 搜尋（候選探索層）",
};

export const RELIABILITY_TIER_LABELS_ZH: Record<SourceReliabilityTier, string> = {
  official: "官方來源",
  tier_1_media: "一線權威媒體",
  tier_2_media: "一般足球媒體",
  aggregator: "轉載／彙整帳號",
  ai_discovery: "AI 搜尋探索",
};

export const AUTHORIZATION_SCOPE_LABELS_ZH: Record<AuthorizationScope, string> = {
  none: "未授權",
  metadata_only: "僅限中繼資料／探索",
  summary_with_attribution: "授權繁中摘要並附原始出處",
  full_syndication: "授權完整轉載",
};

/**
 * Default Multi-Source News Registry.
 * ALL candidate sources default to `enabled: false` until explicitly authorized,
 * reviewed, and activated by operators.
 *
 * 433 is downgraded from permanent sole source to one candidate aggregator.
 * fabriziorom remains permanently locked as `prohibited: true`.
 */
export const DEFAULT_SOURCE_REGISTRY: readonly SourceRegistryEntry[] = [
  {
    sourceId: "club-official-sites",
    displayName: "Club Official Websites",
    displayNameZh: "職業球會官方網站",
    providerKind: "official_website",
    reliabilityTier: "official",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: [
      "arsenal.com",
      "realmadrid.com",
      "fcbarcelona.com",
      "fcbayern.com",
      "manutd.com",
      "liverpoolfc.com",
      "chelseafc.com",
      "mancity.com",
      "inter.it",
      "acmilan.com",
      "juventus.com",
      "psg.fr",
      "bvb.de",
      "atleticodemadrid.com",
      "tottenhamhotspur.com",
    ],
    isSyndicationRisk: false,
    notesZh: "球會官網官宣與新聞稿候選來源；啟用前須完成授權範圍與抓取頻率核准。",
  },
  {
    sourceId: "uefa-fifa-official",
    displayName: "UEFA / FIFA Official",
    displayNameZh: "UEFA／FIFA 官方公告",
    providerKind: "official_website",
    reliabilityTier: "official",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: ["uefa.com", "fifa.com"],
    isSyndicationRisk: false,
    notesZh: "歐洲足總與國際足總官方賽務／紀律公告候選來源（預設停用）。",
  },
  {
    sourceId: "bbc-sport-rss",
    displayName: "BBC Sport Football RSS",
    displayNameZh: "BBC Sport 足球 RSS",
    providerKind: "rss",
    reliabilityTier: "tier_1_media",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: ["bbc.com", "bbc.co.uk"],
    isSyndicationRisk: false,
    notesZh: "公開 RSS 標題／連結候選來源；未取得摘要授權前不得自動公開發布。",
  },
  {
    sourceId: "guardian-football-rss",
    displayName: "The Guardian Football RSS",
    displayNameZh: "衛報足球 RSS",
    providerKind: "rss",
    reliabilityTier: "tier_1_media",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: ["theguardian.com"],
    isSyndicationRisk: false,
    notesZh: "一線足球媒體 RSS 候選來源（支援 football/rss 與 football/transfer-window/rss，單一 source_id 不重複灌水獨立來源數）；啟用與公開摘要前須確認使用條款（預設停用）。",
  },
  {
    sourceId: "sky-sports-football",
    displayName: "Sky Sports Football",
    displayNameZh: "天空體育足球",
    providerKind: "rss",
    reliabilityTier: "tier_1_media",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: ["skysports.com"],
    isSyndicationRisk: false,
    notesZh: "英國一線足球媒體 RSS 候選來源（預設停用，須經管理員核准授權後方可啟用）。",
  },
  {
    sourceId: "espn-soccer-rss",
    displayName: "ESPN FC",
    displayNameZh: "ESPN 足球",
    providerKind: "rss",
    reliabilityTier: "tier_1_media",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: ["espn.com", "espn.co.uk"],
    isSyndicationRisk: false,
    notesZh: "國際一線足球媒體 RSS 候選來源（預設停用，須經管理員核准授權後方可啟用）。",
  },
  {
    sourceId: "cbs-sports-soccer",
    displayName: "CBS Sports Soccer",
    displayNameZh: "CBS Sports 足球",
    providerKind: "rss",
    reliabilityTier: "tier_1_media",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: ["cbssports.com"],
    isSyndicationRisk: false,
    notesZh: "歐冠與歐洲足球一線媒體 RSS 候選來源（預設停用，須經管理員核准授權後方可啟用）。",
  },
  {
    sourceId: "marca-en-football",
    displayName: "Marca English",
    displayNameZh: "馬卡報英文版",
    providerKind: "rss",
    reliabilityTier: "tier_1_media",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: ["uecdn.es", "marca.com"],
    isSyndicationRisk: false,
    notesZh: "西甲與歐洲足球媒體英文版 RSS 候選來源（預設停用，須經管理員核准授權後方可啟用）。",
  },
  {
    sourceId: "football-italia-rss",
    displayName: "Football Italia",
    displayNameZh: "義大利足球網",
    providerKind: "rss",
    reliabilityTier: "tier_2_media",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: ["football-italia.net"],
    isSyndicationRisk: true,
    notesZh: "義甲英語足球媒體 RSS 候選來源，具轉載整合風險（預設停用，須經管理員核准授權後方可啟用）。",
  },
  {
    sourceId: "licensed-wire-api",
    displayName: "Licensed Sports News API",
    displayNameZh: "授權體育新聞 API（預留）",
    providerKind: "licensed_api",
    reliabilityTier: "tier_1_media",
    authorizationScope: "none",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "disabled",
    prohibited: false,
    allowedDomains: [],
    isSyndicationRisk: false,
    notesZh: "預留給未來免費或正式授權新聞 API；目前 NT$0 上限下保持停用。",
  },
  {
    sourceId: "433",
    displayName: "433",
    displayNameZh: "433（Meta 候選來源之一）",
    providerKind: "meta",
    reliabilityTier: "aggregator",
    authorizationScope: "none",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: ["instagram.com", "www.instagram.com"],
    isSyndicationRisk: true,
    notesZh:
      "改為候選來源之一（不再是長期唯一來源）；具轉載風險，單獨出現時僅能判為「尚待證實」，且須先取得 Meta 與 433 明確授權。",
  },
  {
    sourceId: "gemini-search-grounding",
    displayName: "Gemini Google Search Grounding",
    displayNameZh: "Gemini Google Search Grounding（候選探索層）",
    providerKind: "ai_search",
    reliabilityTier: "ai_discovery",
    authorizationScope: "metadata_only",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "candidate",
    prohibited: false,
    allowedDomains: [],
    isSyndicationRisk: true,
    notesZh:
      "AI 搜尋候選介面（預設停用）。僅作原始消息探索與檢索輔助，不可作為獨立新聞來源或單獨自動發布依據；啟用前須確認費率、額度與 Google Search Grounding 條款。",
  },
  {
    sourceId: "fabriziorom",
    displayName: "Fabrizio Romano",
    displayNameZh: "Fabrizio Romano（永久禁止）",
    providerKind: "meta",
    reliabilityTier: "aggregator",
    authorizationScope: "none",
    grantRef: null,
    expiresAt: null,
    enabled: false,
    status: "prohibited",
    prohibited: true,
    allowedDomains: [],
    isSyndicationRisk: true,
    notesZh: "依既有治理政策維持永久禁止，不得納入任何擷取、搜尋引用或公開發布流程。",
  },
];

export function normalizeSourceId(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isProhibitedSource(sourceIdOrText: string): boolean {
  const normalized = normalizeSourceId(sourceIdOrText);
  if (PROHIBITED_SOURCE_IDS.has(normalized)) return true;
  return PROHIBITED_TEXT_RE.test(sourceIdOrText);
}

export function isCanonicalIsoUtc(value: string | null | undefined): boolean {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

/**
 * Fail-closed authorization check combining REL-01 & PR #31 RPL-02 protections:
 * - Prohibited sources (Romano) are always denied.
 * - Disabled, revoked, or suspended sources are denied.
 * - Partial, malformed, or expired grantRef/expiresAt fails closed with zero fallback.
 * - `ai_search` and `metadata_only` sources can NEVER auto-publish directly.
 */
export function validateSourceAuthorization(
  entry: SourceRegistryEntry | undefined | null,
  nowMs: number = Date.now(),
): SourceAuthorizationCheck {
  if (!entry) {
    return {
      allowed: false,
      canIngest: false,
      canAutoPublish: false,
      reason: "source_unknown",
    };
  }
  if (entry.prohibited || entry.status === "prohibited" || isProhibitedSource(entry.sourceId)) {
    return {
      allowed: false,
      canIngest: false,
      canAutoPublish: false,
      reason: "source_prohibited",
    };
  }
  if (entry.status === "revoked" || entry.status === "suspended") {
    return {
      allowed: false,
      canIngest: false,
      canAutoPublish: false,
      reason: "source_revoked_or_suspended",
    };
  }
  if (!entry.enabled || entry.status === "disabled" || entry.status === "candidate") {
    return {
      allowed: false,
      canIngest: false,
      canAutoPublish: false,
      reason: "source_disabled",
    };
  }
  if (entry.authorizationScope === "none") {
    return {
      allowed: false,
      canIngest: false,
      canAutoPublish: false,
      reason: "authorization_scope_none",
    };
  }
  if (!entry.grantRef || !entry.expiresAt) {
    return {
      allowed: false,
      canIngest: false,
      canAutoPublish: false,
      reason: "grant_partial_or_missing",
    };
  }
  if (!GRANT_REF_RE.test(entry.grantRef)) {
    return {
      allowed: false,
      canIngest: false,
      canAutoPublish: false,
      reason: "grant_ref_invalid",
    };
  }
  if (!isCanonicalIsoUtc(entry.expiresAt)) {
    return {
      allowed: false,
      canIngest: false,
      canAutoPublish: false,
      reason: "grant_expiry_invalid",
    };
  }
  if (Date.parse(entry.expiresAt) <= nowMs) {
    return {
      allowed: false,
      canIngest: false,
      canAutoPublish: false,
      reason: "grant_expired",
    };
  }

  const canAutoPublish =
    entry.providerKind !== "ai_search" &&
    entry.reliabilityTier !== "ai_discovery" &&
    PUBLISHABLE_SCOPES.has(entry.authorizationScope);

  return {
    allowed: true,
    canIngest: true,
    canAutoPublish,
    reason: "ok",
  };
}

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\]|::1|.*\.local$|.*\.internal$)/i;

/**
 * Verifies an original source URL:
 * - Strictly HTTPS
 * - No embedded credentials
 * - No loopback/private/IP hostnames
 * - Never matches prohibited handles/domains (e.g. instagram.com/fabriziorom)
 * - Hostname must match entry.allowedDomains (exact or safe subdomain)
 */
export function isAllowedSourceUrl(
  entry: SourceRegistryEntry | undefined | null,
  rawUrl: string,
): boolean {
  if (!entry || entry.prohibited || typeof rawUrl !== "string") return false;
  if (isProhibitedSource(rawUrl)) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || PRIVATE_HOST_RE.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return false;
  }
  if (entry.allowedDomains.length === 0) return false;
  return entry.allowedDomains.some((domain) => {
    const clean = domain.toLowerCase().replace(/^\.+/, "");
    return host === clean || host.endsWith("." + clean);
  });
}

export class NewsSourceRegistry {
  private readonly entries = new Map<string, SourceRegistryEntry>();

  constructor(initialEntries: readonly SourceRegistryEntry[] = DEFAULT_SOURCE_REGISTRY) {
    for (const entry of initialEntries) {
      this.register(entry);
    }
  }

  register(entry: SourceRegistryEntry): void {
    const id = normalizeSourceId(entry.sourceId);
    if (PROHIBITED_SOURCE_IDS.has(id)) {
      this.entries.set(id, {
        ...entry,
        sourceId: id,
        enabled: false,
        status: "prohibited",
        prohibited: true,
        authorizationScope: "none",
        grantRef: null,
        expiresAt: null,
        allowedDomains: [],
      });
      return;
    }
    this.entries.set(id, { ...entry, sourceId: id });
  }

  get(sourceId: string): SourceRegistryEntry | undefined {
    return this.entries.get(normalizeSourceId(sourceId));
  }

  listAll(): SourceRegistryEntry[] {
    return [...this.entries.values()];
  }

  listAuthorized(nowMs: number = Date.now()): SourceRegistryEntry[] {
    return this.listAll().filter(
      (entry) => validateSourceAuthorization(entry, nowMs).allowed,
    );
  }

  /**
   * Immediately revokes a source in memory (mirroring D1 grant revocation).
   * Once revoked, observations from this source immediately lose eligibility.
   */
  revoke(sourceId: string, reasonZh: string): boolean {
    const id = normalizeSourceId(sourceId);
    const existing = this.entries.get(id);
    if (!existing) return false;
    this.entries.set(id, {
      ...existing,
      enabled: false,
      status: existing.prohibited ? "prohibited" : "revoked",
      authorizationScope: "none",
      grantRef: null,
      expiresAt: null,
      notesZh: `已撤權：${reasonZh}`,
    });
    return true;
  }
}

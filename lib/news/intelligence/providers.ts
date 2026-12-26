import {
  isAllowedSourceUrl,
  isProhibitedSource,
  validateSourceAuthorization,
} from "./registry";
import type {
  NewsProviderAdapter,
  NewsProviderKind,
  ProviderActivationCheck,
  ProviderExecutionContext,
  ProviderFetchRequest,
  ProviderFetchResult,
  RawNewsObservation,
  SourceRegistryEntry,
} from "./types";

const MAX_GROUNDING_DAILY_CAP = 100;

export type GeminiSearchGroundingConfigCheck = {
  ok: boolean;
  providerId: "gemini-search-grounding";
  mode: "candidate_disabled" | "candidate_mock_only" | "ready_for_authorized_activation";
  dailyCap: number | null;
  model: string | null;
  blockers: string[];
  missingRequirements: string[];
};

/**
 * Candidate validator for Gemini Google Search Grounding.
 * Always fails closed until:
 * 1. Explicit enable flag is set (`GEMINI_SEARCH_GROUNDING_ENABLED=true`)
 * 2. Pricing, quota, and Google Search Grounding terms are explicitly confirmed
 * 3. Pinned model & bounded daily cap (<= 100/day) are configured
 * 4. Valid API key format is present (key value is never echoed)
 */
export function validateGeminiSearchGroundingConfig(
  env: Record<string, string | undefined> | undefined,
): GeminiSearchGroundingConfigCheck {
  const scoped = env ?? {};
  const blockers: string[] = [];
  const missingRequirements: string[] = [];

  if (scoped.GEMINI_SEARCH_GROUNDING_ENABLED !== "true") {
    blockers.push("GEMINI_SEARCH_GROUNDING_ENABLED 未啟用（預設停用）");
    missingRequirements.push("explicit_enable_flag");
  }
  if (scoped.GEMINI_SEARCH_PRICING_CONFIRMED !== "true") {
    blockers.push("尚未確認 Gemini Google Search Grounding 計費與免費層費率");
    missingRequirements.push("pricing_confirmation");
  }
  if (scoped.GEMINI_SEARCH_QUOTA_CONFIRMED !== "true") {
    blockers.push("尚未確認每日搜尋與 Grounding 請求配額上限");
    missingRequirements.push("quota_confirmation");
  }
  if (scoped.GEMINI_SEARCH_TERMS_CONFIRMED !== "true") {
    blockers.push("尚未確認 Google Search Grounding 顯示標註、連結與資料使用條款");
    missingRequirements.push("terms_confirmation");
  }

  const model = scoped.GEMINI_SEARCH_MODEL?.trim() || null;
  if (!model || !/^gemini-[a-z0-9.-]+$/i.test(model)) {
    blockers.push("未指定釘選的 Gemini 模型（例如 gemini-2.5-flash）");
    missingRequirements.push("pinned_model");
  }

  const rawCap = scoped.GEMINI_SEARCH_DAILY_CAP?.trim();
  const parsedCap = rawCap ? Number(rawCap) : NaN;
  const dailyCap =
    Number.isInteger(parsedCap) &&
    parsedCap >= 1 &&
    parsedCap <= MAX_GROUNDING_DAILY_CAP
      ? parsedCap
      : null;
  if (dailyCap === null) {
    blockers.push(
      `每日 Grounding 請求上限須為 1–${MAX_GROUNDING_DAILY_CAP} 之間的整數`,
    );
    missingRequirements.push("daily_cap_1_to_100");
  }

  const apiKey = scoped.GEMINI_API_KEY?.trim() ?? "";
  if (apiKey.length < 20) {
    blockers.push("缺少有效的 GEMINI_API_KEY（未於日誌中顯示）");
    missingRequirements.push("gemini_api_key");
  }

  return {
    ok: blockers.length === 0,
    providerId: "gemini-search-grounding",
    mode:
      blockers.length === 0
        ? "ready_for_authorized_activation"
        : scoped.GEMINI_SEARCH_GROUNDING_ENABLED === "true"
          ? "candidate_mock_only"
          : "candidate_disabled",
    dailyCap,
    model,
    blockers,
    missingRequirements,
  };
}

export type GroundingChunk = {
  web?: {
    uri?: string;
    title?: string;
  };
};

export type MockGeminiGroundingResponse = {
  query: string;
  observedAt: string;
  candidates: Array<{
    eventTopicKey: string;
    category: "transfer" | "personnel" | "major_news";
    headline: string;
    excerpt: string;
    citedUri: string;
    originSourceId?: string | null;
    players: string[];
    clubs: string[];
    competitions: string[];
    stage?: RawNewsObservation["claim"]["stage"];
    stance: RawNewsObservation["claim"]["stance"];
    summaryFactZh?: string;
  }>;
  groundingMetadata?: {
    webSearchQueries?: string[];
    groundingChunks?: GroundingChunk[];
  };
};

/**
 * Verifies Gemini Google Search Grounding candidates against actual groundingChunks:
 * - Any candidate citing a URL NOT present in groundingMetadata.groundingChunks is rejected (anti-fabrication!).
 * - Any candidate referencing prohibited sources (Fabrizio Romano) is rejected.
 * - Any candidate claiming `official` stage directly via AI search is downgraded to `report` so AI search
 *   can NEVER self-certify `official_confirmed`!
 */
export function verifyGroundingCandidates(
  payload: MockGeminiGroundingResponse,
  sourceEntry: SourceRegistryEntry,
): { accepted: RawNewsObservation[]; rejected: Array<{ reason: string; uri: string }> } {
  const groundedUris = new Set<string>();
  for (const chunk of payload.groundingMetadata?.groundingChunks ?? []) {
    const uri = chunk.web?.uri?.trim();
    if (uri && uri.startsWith("https://") && !isProhibitedSource(uri)) {
      groundedUris.add(uri);
    }
  }

  const accepted: RawNewsObservation[] = [];
  const rejected: Array<{ reason: string; uri: string }> = [];

  for (let i = 0; i < (payload.candidates ?? []).length; i++) {
    const item = payload.candidates[i];
    const uri = item.citedUri?.trim() ?? "";
    if (!uri || !uri.startsWith("https://")) {
      rejected.push({ reason: "non_https_or_missing_uri", uri });
      continue;
    }
    if (
      isProhibitedSource(uri) ||
      isProhibitedSource(item.headline) ||
      isProhibitedSource(item.excerpt) ||
      (item.originSourceId && isProhibitedSource(item.originSourceId))
    ) {
      rejected.push({ reason: "prohibited_source_referenced", uri });
      continue;
    }
    if (!groundedUris.has(uri)) {
      rejected.push({ reason: "fabricated_ungrounded_uri", uri });
      continue;
    }

    // AI search is discovery-only: never elevate stance to "confirm" or bypass primary verification.
    const safeStance = item.stance === "deny" ? "deny" : "report";
    const safeStage = item.stage === "official" ? "agreement" : item.stage ?? "rumour";

    accepted.push({
      observationId: `grounding:${sourceEntry.sourceId}:${i + 1}`,
      sourceId: sourceEntry.sourceId,
      providerKind: "ai_search",
      canonicalUrl: uri,
      citedPrimaryUrl: uri,
      originSourceId: item.originSourceId ?? null,
      publishedAt: payload.observedAt,
      observedAt: payload.observedAt,
      headline: item.headline,
      excerpt: item.excerpt,
      language: "zh-TW",
      category: item.category,
      eventTopicKey: item.eventTopicKey,
      players: item.players,
      clubs: item.clubs,
      competitions: item.competitions,
      grantRef: sourceEntry.grantRef,
      claim: {
        stage: safeStage,
        stance: safeStance,
        summaryFactZh: item.summaryFactZh ?? null,
      },
    });
  }

  return { accepted, rejected };
}

function stripXmlTags(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Lightweight, zero-dependency, XXE-safe RSS/Atom item parser for mock & authorized feeds.
 */
export function parseSafeRssItems(xml: string): Array<{
  title: string;
  link: string;
  pubDate: string;
  description: string;
}> {
  if (!xml || /<!ENTITY\b/i.test(xml)) {
    throw new Error("rss_xxe_rejected");
  }
  const items: Array<{
    title: string;
    link: string;
    pubDate: string;
    description: string;
  }> = [];
  const itemMatches = xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const match of itemMatches) {
    const block = match[1];
    const pick = (tag: string) => {
      const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
      return m ? stripXmlTags(m[1]) : "";
    };
    const title = pick("title");
    const link = pick("link");
    const pubDate = pick("pubDate");
    const description = pick("description");
    if (title && link) {
      items.push({ title, link, pubDate, description });
    }
  }
  return items;
}

abstract class BaseCandidateProviderAdapter implements NewsProviderAdapter {
  abstract readonly providerId: string;
  abstract readonly kind: NewsProviderKind;
  readonly defaultEnabled = false as const;

  validateActivation(
    entry: SourceRegistryEntry,
    _env?: Record<string, string | undefined>,
    nowMs: number = Date.now(),
  ): ProviderActivationCheck {
    if (entry.providerKind !== this.kind) {
      return {
        ok: false,
        reason: "provider_kind_mismatch",
        missingRequirements: [`providerKind=${this.kind}`],
      };
    }
    const auth = validateSourceAuthorization(entry, nowMs);
    if (!auth.allowed) {
      return {
        ok: false,
        reason: auth.reason,
        missingRequirements: [auth.reason],
      };
    }
    return { ok: true, reason: "ok", missingRequirements: [] };
  }

  abstract fetchCandidates(
    request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context?: ProviderExecutionContext,
  ): Promise<ProviderFetchResult>;
}

export class OfficialWebsiteProviderAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "official-website-adapter";
  readonly kind = "official_website" as const;

  async fetchCandidates(
    _request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }
    if (!Array.isArray(context.mockPayload)) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: "live_network_disabled_supply_mock_payload",
      };
    }
    const observations = (context.mockPayload as RawNewsObservation[]).filter(
      (obs) =>
        obs.sourceId === entry.sourceId &&
        isAllowedSourceUrl(entry, obs.canonicalUrl),
    );
    return {
      ok: true,
      providerId: this.providerId,
      kind: this.kind,
      observations,
      usedMock: true,
    };
  }
}

export class RssFeedProviderAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "rss-feed-adapter";
  readonly kind = "rss" as const;

  async fetchCandidates(
    request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }
    if (typeof context.mockPayload !== "string") {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: "live_network_disabled_supply_mock_rss_xml",
      };
    }
    let parsed;
    try {
      parsed = parseSafeRssItems(context.mockPayload);
    } catch (err) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: err instanceof Error ? err.message : "rss_parse_failed",
      };
    }
    const nowIso = new Date(context.nowMs ?? Date.now()).toISOString();
    const observations: RawNewsObservation[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (!isAllowedSourceUrl(entry, item.link)) continue;
      const publishedMs = Date.parse(item.pubDate);
      const publishedAt = Number.isFinite(publishedMs)
        ? new Date(publishedMs).toISOString()
        : nowIso;
      observations.push({
        observationId: `rss:${entry.sourceId}:${i + 1}`,
        sourceId: entry.sourceId,
        providerKind: "rss",
        canonicalUrl: item.link,
        publishedAt,
        observedAt: nowIso,
        headline: item.title,
        excerpt: item.description || item.title,
        language: "en",
        category: "transfer",
        eventTopicKey: request.query?.trim().toLowerCase() || `rss-topic-${i + 1}`,
        players: [],
        clubs: [],
        competitions: [],
        grantRef: entry.grantRef,
        claim: {
          stage: "rumour",
          stance: "report",
        },
      });
    }
    return {
      ok: true,
      providerId: this.providerId,
      kind: this.kind,
      observations,
      usedMock: true,
    };
  }
}

export class LicensedApiProviderAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "licensed-api-adapter";
  readonly kind = "licensed_api" as const;

  async fetchCandidates(
    _request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }
    if (!Array.isArray(context.mockPayload)) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: "live_network_disabled_supply_mock_payload",
      };
    }
    const observations = (context.mockPayload as RawNewsObservation[]).filter(
      (obs) =>
        obs.sourceId === entry.sourceId &&
        isAllowedSourceUrl(entry, obs.canonicalUrl),
    );
    return {
      ok: true,
      providerId: this.providerId,
      kind: this.kind,
      observations,
      usedMock: true,
    };
  }
}

export class MetaCandidateProviderAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "meta-candidate-adapter";
  readonly kind = "meta" as const;

  validateActivation(
    entry: SourceRegistryEntry,
    env?: Record<string, string | undefined>,
    nowMs: number = Date.now(),
  ): ProviderActivationCheck {
    if (isProhibitedSource(entry.sourceId)) {
      return {
        ok: false,
        reason: "source_prohibited",
        missingRequirements: ["prohibited_source_cannot_be_activated"],
      };
    }
    return super.validateActivation(entry, env, nowMs);
  }

  async fetchCandidates(
    _request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }
    if (!Array.isArray(context.mockPayload)) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: "live_network_disabled_supply_mock_payload",
      };
    }
    const observations = (context.mockPayload as RawNewsObservation[]).filter(
      (obs) =>
        obs.sourceId === entry.sourceId &&
        !isProhibitedSource(obs.sourceId) &&
        isAllowedSourceUrl(entry, obs.canonicalUrl),
    );
    return {
      ok: true,
      providerId: this.providerId,
      kind: this.kind,
      observations,
      usedMock: true,
    };
  }
}

export class GeminiSearchGroundingAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "gemini-search-grounding";
  readonly kind = "ai_search" as const;

  validateActivation(
    entry: SourceRegistryEntry,
    env?: Record<string, string | undefined>,
    nowMs: number = Date.now(),
  ): ProviderActivationCheck {
    const base = super.validateActivation(entry, env, nowMs);
    const configCheck = validateGeminiSearchGroundingConfig(env);
    if (!base.ok || !configCheck.ok) {
      return {
        ok: false,
        reason: !base.ok ? base.reason : "grounding_prerequisites_unconfirmed",
        missingRequirements: [
          ...base.missingRequirements,
          ...configCheck.missingRequirements,
        ],
      };
    }
    return { ok: true, reason: "ok", missingRequirements: [] };
  }

  async fetchCandidates(
    _request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }
    const payload = context.mockPayload as MockGeminiGroundingResponse | undefined;
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.candidates)) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: "live_search_disabled_supply_mock_grounding_response",
      };
    }
    const { accepted } = verifyGroundingCandidates(payload, entry);
    return {
      ok: true,
      providerId: this.providerId,
      kind: this.kind,
      observations: accepted,
      usedMock: true,
    };
  }
}

export class NewsProviderRouter {
  private readonly adapters = new Map<NewsProviderKind, NewsProviderAdapter>();

  constructor(adapters?: readonly NewsProviderAdapter[]) {
    const defaults: NewsProviderAdapter[] = [
      new OfficialWebsiteProviderAdapter(),
      new RssFeedProviderAdapter(),
      new LicensedApiProviderAdapter(),
      new MetaCandidateProviderAdapter(),
      new GeminiSearchGroundingAdapter(),
    ];
    for (const adapter of adapters ?? defaults) {
      this.adapters.set(adapter.kind, adapter);
    }
  }

  registerAdapter(adapter: NewsProviderAdapter): void {
    this.adapters.set(adapter.kind, adapter);
  }

  getAdapter(kind: NewsProviderKind): NewsProviderAdapter | undefined {
    return this.adapters.get(kind);
  }

  listKinds(): NewsProviderKind[] {
    return [...this.adapters.keys()];
  }
}

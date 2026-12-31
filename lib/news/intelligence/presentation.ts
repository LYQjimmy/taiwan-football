import { isValidStrictHttpsUrl } from "../../matches/broadcast";
import type { PublicNewsArticle, PublicNewsSource } from "../public.server";
import {
  CREDIBILITY_GRADE_LABELS_ZH,
  evaluatePublicContentQuality,
  normalizeTimelineForCategory,
  resolveTimelineStageLabelZh,
  TIMELINE_STAGE_LABELS_ZH,
} from "./engine";
import {
  DEFAULT_SOURCE_REGISTRY,
  isProhibitedSource,
  normalizeSourceId,
} from "./registry";
import type {
  AggregatedNewsEvent,
  CredibilityGrade,
  PublicContentQualityCheck,
  SourceReliabilityTier,
} from "./types";

export { evaluatePublicContentQuality };

export const NEWS_CATEGORY_LABELS_ZH: Record<
  PublicNewsArticle["category"],
  string
> = {
  transfer: "轉會動態",
  personnel: "傷病與人事",
  major_news: "足壇焦點",
};

export function getNewsCategoryLabelZh(
  category: PublicNewsArticle["category"],
): string {
  return NEWS_CATEGORY_LABELS_ZH[category] ?? "足壇焦點";
}

/**
 * Presentation-layer fail-closed anti-gibberish gate matching engine rules.
 */
export function isPublishablePublicArticleContent(
  title: string,
  summary: string,
): PublicContentQualityCheck {
  return evaluatePublicContentQuality(title, summary);
}

export function isAuthorizedPublicSourceUrl(rawUrl: string): boolean {
  if (!isValidStrictHttpsUrl(rawUrl) || isProhibitedSource(rawUrl)) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\]|::1|.*\.local$|.*\.internal$)/i.test(
        host,
      ) ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export type ConservativeCredibilityTier =
  | "official"
  | "authoritative_media"
  | "market_rumour"
  | "disputed";

export const CONSERVATIVE_TIER_LABELS_ZH: Record<ConservativeCredibilityTier, string> = {
  official: "官方確認",
  authoritative_media: "權威媒體",
  market_rumour: "市場傳聞",
  disputed: "存疑待查",
};

export function mapGradeToConservativeTier(
  grade: CredibilityGrade,
): ConservativeCredibilityTier {
  if (grade === "official_confirmed") return "official";
  if (grade === "high_credibility" || grade === "credible") {
    return "authoritative_media";
  }
  if (grade === "disputed") return "disputed";
  return "market_rumour";
}

/**
 * Filters public source links to guarantee mandatory verified HTTPS attribution,
 * authorized domain allowlist compliance, and zero prohibited-source leakage on UI surfaces.
 */
export function filterVerifiedPublicSources(
  sources: readonly PublicNewsSource[],
): PublicNewsSource[] {
  const seen = new Set<string>();
  const verified: PublicNewsSource[] = [];
  for (const src of sources) {
    if (
      !src.permalink ||
      isProhibitedSource(src.name) ||
      isProhibitedSource(src.permalink) ||
      !isAuthorizedPublicSourceUrl(src.permalink)
    ) {
      continue;
    }
    try {
      const parsed = new URL(src.permalink);
      const key = `${normalizeSourceId(src.name)}|${parsed.toString()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      verified.push(src);
    } catch {
      continue;
    }
  }
  return verified;
}

export type ArticleIntelligenceSummary = {
  grade: CredibilityGrade;
  gradeLabelZh: string;
  conservativeTier: ConservativeCredibilityTier;
  conservativeTierLabelZh: string;
  distinctSourceCount: number;
  syndicationCollapsedCount: number;
  sourceCountBadgeZh: string;
  isSingleSource: boolean;
  hasContradiction: boolean;
  hasOfficialConfirmation: boolean;
  explanationZh: string;
  cautionZh: string | null;
  timeline: Array<{
    at: string;
    labelZh: string;
    sourceName: string;
    permalink: string;
    isPrimaryOrigin?: boolean;
    contradictsEarlier?: boolean;
  }>;
};

/**
 * Converts a live D1-verified `AggregatedNewsEvent` directly into the unified
 * cross-surface presentation object so Home, News Centre, Detail, Search,
 * My Football, and Admin display identical, traceable evidence assessments.
 */
export function articleIntelligenceFromEvent(
  event: AggregatedNewsEvent,
  options?: { effectiveCategory?: PublicNewsArticle["category"] },
): ArticleIntelligenceSummary {
  const { credibility } = event;
  const effectiveCategory = options?.effectiveCategory ?? event.category;
  const normalizedTimeline = normalizeTimelineForCategory(
    event.timeline,
    effectiveCategory,
    event.originalSources,
    event.publicObservations,
  );
  const sourceCountBadgeZh =
    credibility.independentSourceCount <= 1
      ? "1 個獨立來源"
      : `${credibility.independentSourceCount} 個獨立來源`;

  const conservativeTier = mapGradeToConservativeTier(credibility.grade);
  return {
    grade: credibility.grade,
    gradeLabelZh: credibility.labelZh,
    conservativeTier,
    conservativeTierLabelZh: CONSERVATIVE_TIER_LABELS_ZH[conservativeTier],
    distinctSourceCount: credibility.independentSourceCount,
    syndicationCollapsedCount: credibility.syndicationCollapsedCount,
    sourceCountBadgeZh:
      credibility.syndicationCollapsedCount > 0
        ? `${sourceCountBadgeZh}（已歸併 ${credibility.syndicationCollapsedCount} 筆轉載）`
        : sourceCountBadgeZh,
    isSingleSource: credibility.isSingleSource,
    hasContradiction: credibility.hasContradiction,
    hasOfficialConfirmation: credibility.hasOfficialConfirmation,
    explanationZh: credibility.explanationZh,
    cautionZh: credibility.cautionZh,
    timeline: normalizedTimeline.map((step) => ({
      at: step.publishedAt,
      labelZh: step.stageLabelZh,
      sourceName: step.sourceDisplayName,
      permalink: step.url,
      isPrimaryOrigin: step.isPrimaryOrigin,
      contradictsEarlier: step.contradictsEarlier,
    })),
  };
}

const TIER_BY_SOURCE_ID = new Map<string, SourceReliabilityTier>(
  DEFAULT_SOURCE_REGISTRY.map((s) => [normalizeSourceId(s.sourceId), s.reliabilityTier]),
);

function inferSourceTier(source: PublicNewsSource): SourceReliabilityTier {
  const byId = TIER_BY_SOURCE_ID.get(normalizeSourceId(source.name));
  if (byId) return byId;
  try {
    const host = new URL(source.permalink).hostname.toLowerCase();
    for (const entry of DEFAULT_SOURCE_REGISTRY) {
      if (
        entry.allowedDomains.some(
          (d) => host === d || host.endsWith("." + d),
        )
      ) {
        return entry.reliabilityTier;
      }
    }
  } catch {
    // fall through
  }
  return "aggregator";
}

export function formatMediaDisplayName(source: PublicNewsSource): string {
  try {
    const host = new URL(source.permalink).hostname.toLowerCase();
    if (host === "theguardian.com" || host.endsWith(".theguardian.com")) {
      return "The Guardian 衛報";
    }
    if (
      host === "bbc.com" ||
      host.endsWith(".bbc.com") ||
      host === "bbc.co.uk" ||
      host.endsWith(".bbc.co.uk")
    ) {
      return "BBC Sport";
    }
    if (host === "uefa.com" || host.endsWith(".uefa.com")) {
      return "UEFA 官方";
    }
    if (host === "fifa.com" || host.endsWith(".fifa.com")) {
      return "FIFA 官方";
    }
    if (host === "skysports.com" || host.endsWith(".skysports.com")) {
      return "Sky Sports 天空體育";
    }
    if (
      host === "espn.com" ||
      host.endsWith(".espn.com") ||
      host === "espn.co.uk" ||
      host.endsWith(".espn.co.uk")
    ) {
      return "ESPN FC";
    }
    if (host === "cbssports.com" || host.endsWith(".cbssports.com")) {
      return "CBS Sports";
    }
    if (
      host === "marca.com" ||
      host.endsWith(".marca.com") ||
      host === "uecdn.es" ||
      host.endsWith(".uecdn.es")
    ) {
      return "Marca 馬卡報";
    }
    if (
      host === "football-italia.net" ||
      host.endsWith(".football-italia.net")
    ) {
      return "Football Italia";
    }
  } catch {
    // fall through
  }
  if (source.name === "433") return "433";
  return source.name
    .replace(/\s+Football\s+RSS$/i, "")
    .replace(/\s+RSS$/i, "")
    .trim();
}

export function formatCardSourceLabel(source: PublicNewsSource): string {
  return `${formatMediaDisplayName(source)} ↗`;
}

export function formatSourceLinkLabel(source: PublicNewsSource): string {
  const displayName = formatMediaDisplayName(source);
  try {
    const host = new URL(source.permalink).hostname.toLowerCase();
    if (host.includes("instagram.com")) {
      return `${displayName} 原文貼文 ↗`;
    }
    return `${displayName} 原始報導（${host.replace(/^www\./, "")}）↗`;
  } catch {
    return `${displayName} 原始來源 ↗`;
  }
}

/**
 * Pure presentation helper deriving evidence-based credibility & timeline view
 * from existing `PublicNewsArticle` DTOs without mutating `news-public-snapshot-v2`.
 *
 * Integrates PR #31's distinct-source counting & single-source disclaimer while
 * supporting official websites, Tier-1 media RSS/APIs, and candidate Meta sources.
 */
export function assessPublishedArticleIntelligence(
  article: PublicNewsArticle,
): ArticleIntelligenceSummary {
  const sources = article.sources.length > 0
    ? article.sources
    : [{ name: article.source, permalink: "", published_at: article.published_at }];

  const distinctNames = new Set(sources.map((s) => normalizeSourceId(s.name)));
  const distinctSourceCount = Math.max(1, distinctNames.size);
  const isSingleSource = distinctSourceCount <= 1;

  const tiers = new Set(sources.map(inferSourceTier));
  const outcome = article.transfer?.outcome;
  const status = outcome && outcome !== "pending" ? outcome : article.transfer?.status;

  let grade: CredibilityGrade;
  if (tiers.has("official") && (status === "official" || status === "completed")) {
    grade = "official_confirmed";
  } else if (
    distinctSourceCount >= 2 &&
    (tiers.has("official") || tiers.has("tier_1_media"))
  ) {
    grade = "high_credibility";
  } else if (tiers.has("tier_1_media") || (distinctSourceCount >= 2 && tiers.has("tier_2_media"))) {
    grade = "credible";
  } else {
    grade = "unverified";
  }

  const gradeLabelZh = CREDIBILITY_GRADE_LABELS_ZH[grade];
  const sourceCountBadgeZh = isSingleSource
    ? "單一來源"
    : `${distinctSourceCount} 個來源`;

  let explanationZh = "";
  let cautionZh: string | null = null;

  if (grade === "official_confirmed") {
    explanationZh = `經官方來源發布確認（${sourceCountBadgeZh}）。`;
  } else if (grade === "high_credibility") {
    explanationZh = `獲 ${distinctSourceCount} 個來源交叉印證且包含官方或一線媒體。`;
  } else if (grade === "credible") {
    explanationZh = `由可信媒體來源報導（${sourceCountBadgeZh}），暫無矛盾紀錄。`;
    if (isSingleSource) {
      cautionZh = "目前僅有單一來源報導，尚未經第二家獨立媒體或官方確認。";
    }
  } else {
    explanationZh = isSingleSource
      ? "目前僅來自單一非官方來源（未經第二個獨立來源交叉確認），歸類為「尚待證實」。"
      : `目前僅見 ${distinctSourceCount} 個彙整來源，尚缺乏官方或一線媒體獨立印證。`;
    cautionZh =
      "本則消息尚未獲得球會官方或獨立一線媒體確認，進度與結果仍可能變動，請勿視為最終定案。";
  }

  const timeline = [...sources]
    .sort((a, b) => a.published_at.localeCompare(b.published_at))
    .map((src) => {
      const srcTier = inferSourceTier(src);
      const labelZh =
        article.category === "transfer" && status && status in TIMELINE_STAGE_LABELS_ZH
          ? status === "official" && srcTier !== "official"
            ? "來源稱已官宣"
            : TIMELINE_STAGE_LABELS_ZH[status as keyof typeof TIMELINE_STAGE_LABELS_ZH]
          : article.category === "transfer"
            ? "轉會動態"
            : resolveTimelineStageLabelZh({
                category: article.category,
                stage: "rumour",
                stance: "report",
                reliabilityTier: srcTier,
                headline: src.headline ?? article.title,
                excerpt: article.summary,
              });
      return {
        at: src.published_at,
        labelZh,
        sourceName: src.name,
        permalink: src.permalink,
      };
    });

  const conservativeTier = mapGradeToConservativeTier(grade);
  return {
    grade,
    gradeLabelZh,
    conservativeTier,
    conservativeTierLabelZh: CONSERVATIVE_TIER_LABELS_ZH[conservativeTier],
    distinctSourceCount,
    syndicationCollapsedCount: 0,
    sourceCountBadgeZh,
    isSingleSource,
    hasContradiction: false,
    hasOfficialConfirmation: grade === "official_confirmed",
    explanationZh,
    cautionZh,
    timeline,
  };
}

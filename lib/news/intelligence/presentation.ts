import type { PublicNewsArticle, PublicNewsSource } from "../public.server";
import { CREDIBILITY_GRADE_LABELS_ZH, TIMELINE_STAGE_LABELS_ZH } from "./engine";
import { DEFAULT_SOURCE_REGISTRY, normalizeSourceId } from "./registry";
import type {
  AggregatedNewsEvent,
  CredibilityGrade,
  SourceReliabilityTier,
} from "./types";

export type ArticleIntelligenceSummary = {
  grade: CredibilityGrade;
  gradeLabelZh: string;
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
): ArticleIntelligenceSummary {
  const { credibility } = event;
  const sourceCountBadgeZh =
    credibility.independentSourceCount <= 1
      ? "1 個獨立來源"
      : `${credibility.independentSourceCount} 個獨立來源`;

  return {
    grade: credibility.grade,
    gradeLabelZh: credibility.labelZh,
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
    timeline: event.timeline.map((step) => ({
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

export function formatSourceLinkLabel(source: PublicNewsSource): string {
  try {
    const host = new URL(source.permalink).hostname.toLowerCase();
    if (host.includes("instagram.com")) {
      return `${source.name} 原文貼文 ↗`;
    }
    return `${source.name} 原始報導（${host.replace(/^www\./, "")}）↗`;
  } catch {
    return `${source.name} 原始來源 ↗`;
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

  const stageLabel =
    status && status in TIMELINE_STAGE_LABELS_ZH
      ? status === "official" && !tiers.has("official")
        ? "來源稱已官宣"
        : TIMELINE_STAGE_LABELS_ZH[status as keyof typeof TIMELINE_STAGE_LABELS_ZH]
      : article.category === "transfer"
        ? "轉會動態"
        : article.category === "personnel"
          ? "人事異動"
          : "重大新聞";

  const timeline = [...sources]
    .sort((a, b) => a.published_at.localeCompare(b.published_at))
    .map((src) => ({
      at: src.published_at,
      labelZh: stageLabel,
      sourceName: src.name,
      permalink: src.permalink,
    }));

  return {
    grade,
    gradeLabelZh,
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

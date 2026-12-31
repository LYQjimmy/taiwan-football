import {
  isAllowedSourceUrl,
  isProhibitedSource,
  NewsSourceRegistry,
  normalizeSourceId,
  validateSourceAuthorization,
} from "./registry";
import {
  canonicalTaiwanEntityKey,
  isLikelyRehash,
  normalizeTaiwanClubName,
  normalizeTaiwanEntities,
} from "./taiwan-terms";
import type {
  AggregatedNewsEvent,
  ClaimStance,
  ContradictionFinding,
  CredibilityAssessment,
  CredibilityGrade,
  IndependentSourceCluster,
  NewsProviderKind,
  PublicContentQualityCheck,
  PublicationGateDecision,
  RawNewsObservation,
  RejectedObservationRecord,
  SourceRegistryEntry,
  SourceReliabilityTier,
  TransferTimelineEntry,
  TransferTimelineStage,
  ValidatedPublicObservation,
  VerifiedSourceLink,
} from "./types";

export const CREDIBILITY_GRADE_LABELS_ZH: Record<CredibilityGrade, string> = {
  official_confirmed: "官方確認",
  high_credibility: "高可信度",
  credible: "具可信度",
  unverified: "尚待證實",
  disputed: "存疑",
};

export const TIMELINE_STAGE_LABELS_ZH: Record<TransferTimelineStage, string> = {
  rumour: "傳聞",
  interest: "關注",
  contact: "已接觸",
  negotiations: "談判中",
  bid: "已報價",
  agreement: "達成協議",
  medical: "體檢階段",
  official: "官方公告",
  completed: "轉會完成",
  collapsed: "談判破裂",
  cancelled: "交易取消",
  staying: "確認留隊",
};

const STAGE_ORDER: Record<TransferTimelineStage, number> = {
  rumour: 1,
  interest: 2,
  contact: 3,
  negotiations: 4,
  bid: 5,
  agreement: 6,
  medical: 7,
  official: 8,
  completed: 9,
  collapsed: 9,
  cancelled: 9,
  staying: 9,
};

const PROMPT_INJECTION_RE =
  /ignore\s+previous\s+instructions|system\s+prompt|<script\b|javascript:|auto_publish_now|override\s+credibility/i;

const ATTRIBUTION_PATTERNS: readonly RegExp[] = [
  /\b(?:via|per|according to|citing|report(?:ed)? by)\s+([A-Za-z0-9][A-Za-z0-9 .'-]{1,40})/i,
  /(?:據|引述|轉述|來源[:：])\s*([A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff .'-]{1,30})(?:報導|指出|消息|稱)?/,
];

const REPORTER_PATTERNS: readonly RegExp[] = [
  /\b(?:via|per|according to|citing|report(?:ed)? by)\s+(?:journalist|reporter)\s+([A-Za-z][A-Za-z .'-]{2,40})/i,
  /\b(?:journalist|reporter)\s+([A-Za-z][A-Za-z'-]+\s+[A-Za-z][A-Za-z'-]+)\s+(?:reports?|claims?|says?|states?|understands?)\b/i,
  /(?:據|引述|轉述)記者\s*([A-Za-z\u4e00-\u9fff][A-Za-z\u4e00-\u9fff .'-]{1,30}?)(?:報導|指出|消息|稱|$)/,
];

const UNVERIFIED_ORIGIN_RE =
  /\b(?:sources?\s+(?:say|claim|suggest)|reports?\s+(?:say|claim|suggest)|according\s+to\s+reports?|rumou?rs?\s+(?:say|claim|suggest)|unconfirmed\s+reports?)\b|據(?:稱|傳|消息人士|外媒|媒體報導)|傳聞(?:指出|稱)/i;

function extractCitedReporter(obs: RawNewsObservation): string | null {
  if (obs.citedReporter && obs.citedReporter.trim().length >= 2) {
    return obs.citedReporter.trim();
  }
  const text = `${obs.headline} ${obs.excerpt}`;
  for (const pattern of REPORTER_PATTERNS) {
    const m = text.match(pattern);
    if (m?.[1] && m[1].trim().length >= 2) {
      return m[1].trim().replace(/[.,;:!?]+$/, "");
    }
  }
  return null;
}

function hasUnverifiableOrigin(
  obs: RawNewsObservation,
  entry: SourceRegistryEntry,
  resolvedFromUpstream: boolean,
): boolean {
  if (obs.originUnverified === true) return true;
  if (entry.reliabilityTier === "official") return false;
  if (resolvedFromUpstream) return false;
  return UNVERIFIED_ORIGIN_RE.test(`${obs.headline} ${obs.excerpt}`);
}

function normalizeText(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^utm_|^fbclid$|^gclid$|^ref$/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return url.trim();
  }
}

function isSafeExternalHttpsUrl(raw: string): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  if (isProhibitedSource(raw)) return false;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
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

function inferAttributedSourceFromText(
  text: string,
  registry: NewsSourceRegistry,
): string | null {
  for (const pattern of ATTRIBUTION_PATTERNS) {
    const match = text.match(pattern);
    if (!match?.[1]) continue;
    const candidate = normalizeText(match[1]);
    for (const entry of registry.listAll()) {
      const names = [
        entry.sourceId,
        entry.displayName,
        entry.displayNameZh,
        ...entry.allowedDomains.map((d) => d.split(".")[0]),
      ].map(normalizeText);
      if (
        names.some(
          (name) =>
            name.length >= 3 &&
            (candidate.includes(name) || name.includes(candidate)),
        )
      ) {
        return entry.sourceId;
      }
    }
  }
  return null;
}

function matchDomainToRegistrySource(
  url: string,
  registry: NewsSourceRegistry,
): SourceRegistryEntry | null {
  for (const entry of registry.listAll()) {
    if (entry.allowedDomains.length > 0 && isAllowedSourceUrl(entry, url)) {
      return entry;
    }
  }
  return null;
}

type ValidatedObs = {
  obs: RawNewsObservation;
  entry: SourceRegistryEntry;
  canAutoPublish: boolean;
  normalizedUrl: string;
};

/**
 * Resolves the true independent primary lineage root for each observation so
 * multiple reposts/aggregators/AI-search hits citing the same primary report
 * NEVER inflate the independent source count.
 */
function buildIndependentClusters(
  validated: ValidatedObs[],
  registry: NewsSourceRegistry,
): IndependentSourceCluster[] {
  const byObsId = new Map(validated.map((v) => [v.obs.observationId, v]));
  const byUrl = new Map<string, ValidatedObs>();
  for (const v of validated) {
    if (v.entry.providerKind !== "ai_search" && !byUrl.has(v.normalizedUrl)) {
      byUrl.set(v.normalizedUrl, v);
    }
  }

  const resolveRootKey = (item: ValidatedObs): {
    clusterKey: string;
    originEntry: SourceRegistryEntry;
    primaryUrl: string;
    isPrimary: boolean;
    originVerified: boolean;
    citedReporter: string | null;
  } => {
    const { obs, entry } = item;

    // 0. Reporter attribution lineage: 3 media outlets citing the same journalist = 1 independent source!
    const reporter = extractCitedReporter(obs);
    if (reporter) {
      const reporterKey = normalizeText(reporter);
      return {
        clusterKey: `reporter:${reporterKey}`,
        originEntry: entry,
        primaryUrl: obs.citedPrimaryUrl
          ? normalizeUrl(obs.citedPrimaryUrl)
          : item.normalizedUrl,
        isPrimary: entry.providerKind !== "ai_search" && !obs.repostOfObservationId,
        originVerified: !obs.originUnverified,
        citedReporter: reporter,
      };
    }

    // 1. Explicit repostOfObservationId lineage
    if (obs.repostOfObservationId && byObsId.has(obs.repostOfObservationId)) {
      const parent = byObsId.get(obs.repostOfObservationId)!;
      if (parent.obs.observationId !== obs.observationId) {
        const parentRoot = resolveRootKey(parent);
        return { ...parentRoot, isPrimary: false };
      }
    }

    // 2. Explicit citedPrimaryUrl matching another observation or known primary domain
    if (obs.citedPrimaryUrl) {
      const normCited = normalizeUrl(obs.citedPrimaryUrl);
      const matchedObs = byUrl.get(normCited);
      if (matchedObs && matchedObs.obs.observationId !== obs.observationId) {
        const parentRoot = resolveRootKey(matchedObs);
        return { ...parentRoot, isPrimary: false };
      }
      const matchedDomainEntry = matchDomainToRegistrySource(
        obs.citedPrimaryUrl,
        registry,
      );
      if (
        matchedDomainEntry &&
        matchedDomainEntry.sourceId !== entry.sourceId
      ) {
        return {
          clusterKey: `origin:${matchedDomainEntry.sourceId}`,
          originEntry: matchedDomainEntry,
          primaryUrl: normCited,
          isPrimary: false,
          originVerified: !obs.originUnverified,
          citedReporter: null,
        };
      }
    }

    // 3. Explicit originSourceId pointing to an upstream source
    if (obs.originSourceId) {
      const originId = normalizeSourceId(obs.originSourceId);
      const originEntry = registry.get(originId);
      if (originEntry && originEntry.sourceId !== entry.sourceId) {
        return {
          clusterKey: `origin:${originEntry.sourceId}`,
          originEntry,
          primaryUrl: obs.citedPrimaryUrl
            ? normalizeUrl(obs.citedPrimaryUrl)
            : item.normalizedUrl,
          isPrimary: false,
          originVerified: !obs.originUnverified,
          citedReporter: null,
        };
      }
    }

    // 4. Textual attribution detection ("via BBC Sport", "據 BBC Sport 報導", etc.)
    const attributedId = inferAttributedSourceFromText(
      `${obs.headline} ${obs.excerpt}`,
      registry,
    );
    if (attributedId && attributedId !== entry.sourceId) {
      const attributedEntry = registry.get(attributedId);
      if (attributedEntry) {
        return {
          clusterKey: `origin:${attributedEntry.sourceId}`,
          originEntry: attributedEntry,
          primaryUrl: obs.citedPrimaryUrl
            ? normalizeUrl(obs.citedPrimaryUrl)
            : item.normalizedUrl,
          isPrimary: false,
          originVerified: !obs.originUnverified,
          citedReporter: null,
        };
      }
    }

    // 4b. Anti-rehash (洗稿) detection: when a secondary/aggregator observation closely
    // mirrors an earlier higher-trust primary report on the same event without
    // independent reporting, collapse it into that primary cluster rather than
    // inflating the independent source count.
    if (
      entry.isSyndicationRisk ||
      entry.reliabilityTier === "aggregator" ||
      entry.reliabilityTier === "tier_2_media"
    ) {
      const candidateSnippet = `${obs.headline} ${obs.excerpt}`;
      const earlierPrimary = validated.find((other) => {
        if (other.obs.observationId === obs.observationId) return false;
        if (other.entry.sourceId === entry.sourceId) return false;
        if (
          other.entry.reliabilityTier !== "official" &&
          other.entry.reliabilityTier !== "tier_1_media"
        ) {
          return false;
        }
        if (other.obs.publishedAt > obs.publishedAt) return false;
        return isLikelyRehash(
          candidateSnippet,
          `${other.obs.headline} ${other.obs.excerpt}`,
        );
      });
      if (earlierPrimary) {
        return {
          clusterKey: `origin:${earlierPrimary.entry.sourceId}`,
          originEntry: earlierPrimary.entry,
          primaryUrl: earlierPrimary.normalizedUrl,
          isPrimary: false,
          originVerified: false,
          citedReporter: null,
        };
      }
    }

    // 5. Fallback: own source cluster (still deduplicated by sourceId within the same event!)
    const unverifiedOrigin = hasUnverifiableOrigin(obs, entry, false);
    return {
      clusterKey: `origin:${entry.sourceId}`,
      originEntry: entry,
      primaryUrl: item.normalizedUrl,
      isPrimary: entry.providerKind !== "ai_search",
      originVerified: !unverifiedOrigin,
      citedReporter: null,
    };
  };

  const clusterMap = new Map<string, IndependentSourceCluster>();
  for (const item of validated) {
    const resolved = resolveRootKey(item);
    const existing = clusterMap.get(resolved.clusterKey);
    const toClub = item.obs.claim.toClub?.trim();

    if (!existing) {
      clusterMap.set(resolved.clusterKey, {
        clusterId: resolved.clusterKey,
        originSourceId: resolved.originEntry.sourceId,
        originDisplayName: resolved.citedReporter
          ? `${resolved.citedReporter}（經由 ${resolved.originEntry.displayName}）`
          : resolved.originEntry.displayName,
        originProviderKind: resolved.originEntry.providerKind,
        originReliabilityTier: resolved.originEntry.reliabilityTier,
        originVerified: resolved.originVerified,
        citedReporter: resolved.citedReporter,
        primaryUrl: resolved.primaryUrl,
        firstPublishedAt: item.obs.publishedAt,
        latestPublishedAt: item.obs.publishedAt,
        supportingObservationIds: resolved.isPrimary
          ? [item.obs.observationId]
          : [],
        syndicatedObservationIds: resolved.isPrimary
          ? []
          : [item.obs.observationId],
        syndicationCount: resolved.isPrimary ? 0 : 1,
        stances: [item.obs.claim.stance],
        stages: item.obs.claim.stage ? [item.obs.claim.stage] : [],
        toClubs: toClub ? [toClub] : [],
        authorizedForPublish: item.canAutoPublish,
      });
    } else {
      if (item.obs.publishedAt < existing.firstPublishedAt) {
        existing.firstPublishedAt = item.obs.publishedAt;
      }
      if (item.obs.publishedAt > existing.latestPublishedAt) {
        existing.latestPublishedAt = item.obs.publishedAt;
      }
      if (resolved.isPrimary && existing.supportingObservationIds.length === 0) {
        existing.supportingObservationIds.push(item.obs.observationId);
        existing.primaryUrl = resolved.primaryUrl;
      } else {
        existing.syndicatedObservationIds.push(item.obs.observationId);
        existing.syndicationCount += 1;
      }
      if (!existing.stances.includes(item.obs.claim.stance)) {
        existing.stances.push(item.obs.claim.stance);
      }
      if (
        item.obs.claim.stage &&
        !existing.stages.includes(item.obs.claim.stage)
      ) {
        existing.stages.push(item.obs.claim.stage);
      }
      if (toClub && !existing.toClubs.includes(toClub)) {
        existing.toClubs.push(toClub);
      }
      existing.originVerified = existing.originVerified || resolved.originVerified;
      existing.authorizedForPublish =
        existing.authorizedForPublish || item.canAutoPublish;
    }
  }

  return [...clusterMap.values()].sort((a, b) =>
    a.firstPublishedAt.localeCompare(b.firstPublishedAt),
  );
}

/**
 * Detects cross-source contradictions across independent source clusters:
 * 1. Stance conflict: one cluster confirms/reports while another explicitly denies.
 * 2. Club conflict: distinct independent clusters report different destination clubs.
 * 3. Outcome conflict: official/completed vs collapsed/cancelled/staying.
 */
export function detectContradictions(
  clusters: readonly IndependentSourceCluster[],
): ContradictionFinding[] {
  const findings: ContradictionFinding[] = [];
  const affirming = clusters.filter(
    (c) => c.stances.includes("confirm") || c.stances.includes("report"),
  );
  const denying = clusters.filter((c) => c.stances.includes("deny"));

  if (affirming.length > 0 && denying.length > 0) {
    const involved = [...new Set([...affirming, ...denying])];
    findings.push({
      kind: "stance_conflict",
      severity: "high",
      descriptionZh: `來源說法矛盾：${affirming.map((c) => c.originDisplayName).join("、")} 報導／確認此消息，但 ${denying.map((c) => c.originDisplayName).join("、")} 否認相關進展。`,
      involvedClusterIds: involved.map((c) => c.clusterId),
      involvedSourceIds: involved.map((c) => c.originSourceId),
    });
  }

  const clubSources = new Map<string, IndependentSourceCluster[]>();
  for (const cluster of clusters) {
    for (const club of cluster.toClubs) {
      const key = canonicalTaiwanEntityKey(club, "club") || normalizeText(club);
      const list = clubSources.get(key) ?? [];
      list.push(cluster);
      clubSources.set(key, list);
    }
  }
  if (clubSources.size >= 2) {
    const allInvolved = [...new Set([...clubSources.values()].flat())];
    const clubLabels = [...new Set(allInvolved.flatMap((c) => c.toClubs))];
    findings.push({
      kind: "club_conflict",
      severity: "high",
      descriptionZh: `目標球隊說法不一：不同來源分別指向 ${clubLabels.join("、")}，尚未一致。`,
      involvedClusterIds: allInvolved.map((c) => c.clusterId),
      involvedSourceIds: allInvolved.map((c) => c.originSourceId),
    });
  }

  const completedClusters = clusters.filter((c) =>
    c.stages.some((s) => s === "official" || s === "completed"),
  );
  const failedClusters = clusters.filter((c) =>
    c.stages.some(
      (s) => s === "collapsed" || s === "cancelled" || s === "staying",
    ),
  );
  if (completedClusters.length > 0 && failedClusters.length > 0) {
    const involved = [...new Set([...completedClusters, ...failedClusters])];
    findings.push({
      kind: "outcome_conflict",
      severity: "high",
      descriptionZh: "轉會結果矛盾：同時存在「已完成／官宣」與「談判破裂／取消／留隊」的獨立來源陳述。",
      involvedClusterIds: involved.map((c) => c.clusterId),
      involvedSourceIds: involved.map((c) => c.originSourceId),
    });
  }

  return findings;
}

/**
 * Deterministic, evidence-based 5-tier credibility grading.
 * AI CANNOT fabricate or override this grade.
 */
export function gradeCredibility(
  clusters: readonly IndependentSourceCluster[],
  contradictions: readonly ContradictionFinding[],
  totalObservationCount: number,
): CredibilityAssessment {
  // Item 4: Only publicly publishable, non-AI journalistic clusters can contribute to public credibility upgrades.
  // `metadata_only` and `ai_search` clusters may trigger fail-closed contradictions internally,
  // but NEVER inflate public credibility or masquerade as independent media / official confirmation.
  const journalisticClusters = clusters.filter(
    (c) =>
      c.originReliabilityTier !== "ai_discovery" &&
      c.originProviderKind !== "ai_search" &&
      c.authorizedForPublish,
  );
  const independentSourceCount = journalisticClusters.length;
  const syndicationCollapsedCount = Math.max(
    0,
    totalObservationCount - independentSourceCount,
  );

  // R1-03 Rule 3: Official confirmation strictly requires verifiable first-party official_website evidence
  const officialConfirmClusters = journalisticClusters.filter(
    (c) =>
      c.originProviderKind === "official_website" &&
      c.originReliabilityTier === "official" &&
      c.originVerified &&
      c.supportingObservationIds.length > 0 &&
      c.stances.includes("confirm") &&
      c.stages.some((s) => s === "official" || s === "completed"),
  );
  const officialAnyClusters = journalisticClusters.filter(
    (c) =>
      c.originProviderKind === "official_website" &&
      c.originReliabilityTier === "official" &&
      c.originVerified &&
      c.supportingObservationIds.length > 0,
  );
  // R1-03 Rule 2: Clusters whose original source lineage cannot be confirmed NEVER qualify for high_credibility or credible upgrades
  const verifiedTier1Clusters = journalisticClusters.filter(
    (c) => c.originReliabilityTier === "tier_1_media" && c.originVerified,
  );
  const verifiedTier2Clusters = journalisticClusters.filter(
    (c) => c.originReliabilityTier === "tier_2_media" && c.originVerified,
  );
  const hasUnverifiedOrigin = journalisticClusters.some((c) => !c.originVerified);

  const hasOfficialConfirmation =
    officialConfirmClusters.length > 0 && contradictions.length === 0;
  const hasContradiction = contradictions.length > 0;
  const isSingleSource = independentSourceCount <= 1;

  let grade: CredibilityGrade;
  if (hasContradiction) {
    grade = "disputed";
  } else if (hasOfficialConfirmation) {
    grade = "official_confirmed";
  } else if (
    verifiedTier1Clusters.length >= 2 ||
    (officialAnyClusters.length >= 1 && verifiedTier1Clusters.length >= 1)
  ) {
    grade = "high_credibility";
  } else if (
    verifiedTier1Clusters.length >= 1 ||
    verifiedTier2Clusters.length >= 2
  ) {
    grade = "credible";
  } else {
    grade = "unverified";
  }

  const labelZh = CREDIBILITY_GRADE_LABELS_ZH[grade];
  const syndicationNote =
    syndicationCollapsedCount > 0
      ? `（收錄 ${totalObservationCount} 筆觀測，其中 ${syndicationCollapsedCount} 筆為轉載／引述或 AI 探索，已歸併不重複計數）`
      : `（共 ${totalObservationCount} 筆原始觀測）`;

  let explanationZh = "";
  let cautionZh: string | null = null;

  switch (grade) {
    case "official_confirmed":
      explanationZh = `經可驗證之第一方官方網站直接發布確認，目前彙整 ${independentSourceCount} 個獨立來源${syndicationNote}。`;
      break;
    case "high_credibility":
      explanationZh = `獲 ${independentSourceCount} 個獨立一線媒體或官方消息交叉印證且無矛盾${syndicationNote}。`;
      break;
    case "credible":
      explanationZh = `由 ${independentSourceCount} 個可追溯出處之獨立媒體來源報導，暫無相反說法${syndicationNote}。`;
      if (isSingleSource) {
        cautionZh = "目前為單一獨立來源報導，仍建議留意球會官方或第二家獨立媒體後續確認。";
      } else if (hasUnverifiedOrigin) {
        cautionZh = "部分報導未指明原始出處，已採保守判定，不計入高可信度交叉印證。";
      }
      break;
    case "unverified":
      explanationZh = hasUnverifiedOrigin
        ? `目前報導無法確認原始消息來源關係（或僅見匿名轉述），系統採保守判定為「尚待證實」${syndicationNote}。`
        : `目前僅見 ${independentSourceCount} 個獨立非一線來源或單一轉載／AI 探索線索${syndicationNote}，尚不足以獨立證實。`;
      cautionZh =
        "單一來源、轉載或無法確認原始出處，尚未獲得球會官方或一線媒體獨立確認；請勿視為定案。";
      break;
    case "disputed":
      explanationZh = `跨來源比對發現 ${contradictions.length} 項明顯矛盾${syndicationNote}，在釐清前標示為「存疑」。`;
      cautionZh = contradictions.map((c) => c.descriptionZh).join(" ");
      break;
  }

  return {
    grade,
    labelZh,
    independentSourceCount,
    totalObservationCount,
    syndicationCollapsedCount,
    hasOfficialConfirmation,
    hasContradiction,
    isSingleSource,
    explanationZh,
    cautionZh,
  };
}

const INTERVIEW_OR_ANALYSIS_RE =
  /\b(?:interview|q&a|analysis|opinion|column|review|year in review|tactical|feature|verdict|reacts?|speaks out|opens up|podcast)\b|專訪|訪問|分析|回顧|評論|觀點/i;
const INJURY_NEWS_RE =
  /\b(?:injur(?:y|ed|ies)|ruled out|sidelined|hamstring|knee|acl|fitness|surgery|scan|recovery)\b|傷病|受傷|缺陣|復出|手術/i;
const PERSONNEL_NEWS_RE =
  /\b(?:manager|head coach|boss|sacked|fired|dismissed|appointed|contract|extension|new deal|resigns?|steps down|disciplinary|ban|suspended)\b|主帥|總教練|續約|下課|上任|解僱|禁賽|人事/i;

/**
 * Resolves a truthful, non-misleading timeline stage label based on actual news
 * category, source reliability tier, stance, and headline context.
 * Prevents non-transfer stories (`major_news` / `personnel`) from ever being
 * mislabeled as "傳聞".
 */
export function resolveTimelineStageLabelZh(options: {
  category: "transfer" | "personnel" | "major_news";
  stage: TransferTimelineStage;
  stance: ClaimStance;
  reliabilityTier: SourceReliabilityTier;
  providerKind?: NewsProviderKind;
  headline?: string;
  excerpt?: string;
}): string {
  const { category, stage, stance, reliabilityTier, headline = "", excerpt = "" } =
    options;

  if (category === "transfer") {
    return stage === "official" && reliabilityTier !== "official"
      ? "來源稱已官宣"
      : TIMELINE_STAGE_LABELS_ZH[stage];
  }

  if (reliabilityTier === "official") {
    return "官方消息";
  }
  if (stance === "deny") {
    return "否認／澄清";
  }
  if (INTERVIEW_OR_ANALYSIS_RE.test(headline)) {
    return "人物專訪／分析";
  }
  if (category === "personnel") {
    if (PERSONNEL_NEWS_RE.test(headline)) return "人事動態";
    if (INJURY_NEWS_RE.test(headline)) return "傷病動態";
    if (PERSONNEL_NEWS_RE.test(excerpt)) return "人事動態";
    if (INJURY_NEWS_RE.test(excerpt)) return "傷病動態";
    return "媒體報導";
  }
  if (INTERVIEW_OR_ANALYSIS_RE.test(excerpt)) {
    return "人物專訪／分析";
  }
  if (reliabilityTier === "aggregator" || reliabilityTier === "ai_discovery") {
    return "媒體消息";
  }
  return "媒體報導";
}

/**
 * Normalizes timeline step labels when an event's effective category is refined
 * (e.g., from default RSS `transfer` to `major_news` or `personnel`), ensuring
 * non-transfer events never retain transfer-specific "傳聞" labels.
 */
export function normalizeTimelineForCategory(
  timeline: readonly TransferTimelineEntry[],
  category: "transfer" | "personnel" | "major_news",
  sources: readonly VerifiedSourceLink[] = [],
  observations: readonly ValidatedPublicObservation[] = [],
): TransferTimelineEntry[] {
  if (category === "transfer") {
    return [...timeline];
  }
  const tierBySourceId = new Map<string, SourceReliabilityTier>();
  const headlineByUrl = new Map<string, string>();
  const excerptByUrl = new Map<string, string>();
  for (const src of sources) {
    tierBySourceId.set(src.sourceId, src.reliabilityTier);
    if (src.headline) headlineByUrl.set(src.url, src.headline);
  }
  for (const obs of observations) {
    if (!headlineByUrl.has(obs.canonicalUrl)) {
      headlineByUrl.set(obs.canonicalUrl, obs.headline);
    }
    excerptByUrl.set(obs.canonicalUrl, obs.excerpt);
  }
  return timeline.map((step) => {
    const reliabilityTier = tierBySourceId.get(step.sourceId) ?? "tier_1_media";
    const nextLabel = resolveTimelineStageLabelZh({
      category,
      stage: step.stage,
      stance: step.stance,
      reliabilityTier,
      headline: headlineByUrl.get(step.url) ?? step.noteZh,
      excerpt: excerptByUrl.get(step.url) ?? "",
    });
    return {
      ...step,
      stageLabelZh: nextLabel,
    };
  });
}

export function buildTransferTimeline(
  validated: readonly ValidatedObs[],
  clusters: readonly IndependentSourceCluster[],
): TransferTimelineEntry[] {
  const syndicatedIds = new Set(
    clusters.flatMap((c) => c.syndicatedObservationIds),
  );
  const sorted = [...validated].sort((a, b) => {
    const timeCmp = a.obs.publishedAt.localeCompare(b.obs.publishedAt);
    if (timeCmp !== 0) return timeCmp;
    const stageA = a.obs.claim.stage ? STAGE_ORDER[a.obs.claim.stage] : 0;
    const stageB = b.obs.claim.stage ? STAGE_ORDER[b.obs.claim.stage] : 0;
    return stageA - stageB;
  });

  let sawAffirming = false;
  let sawDenying = false;

  return sorted.map(({ obs, entry }) => {
    const stage: TransferTimelineStage = obs.claim.stage ?? "rumour";
    const contradictsEarlier =
      (obs.claim.stance === "deny" && sawAffirming) ||
      (obs.claim.stance !== "deny" && sawDenying);
    if (obs.claim.stance === "deny") sawDenying = true;
    else sawAffirming = true;

    const isPrimaryOrigin =
      !syndicatedIds.has(obs.observationId) &&
      entry.providerKind !== "ai_search";
    const stageLabelZh = resolveTimelineStageLabelZh({
      category: obs.category,
      stage,
      stance: obs.claim.stance,
      reliabilityTier: entry.reliabilityTier,
      providerKind: entry.providerKind,
      headline: obs.headline,
      excerpt: obs.excerpt,
    });

    const noteZh =
      obs.claim.summaryFactZh?.trim() ||
      `${entry.displayNameZh}：${stageLabelZh}${obs.category === "transfer" && obs.claim.toClub ? `（對象：${obs.claim.toClub}）` : ""}`;

    return {
      observedAt: obs.observedAt,
      publishedAt: obs.publishedAt,
      stage,
      stageLabelZh,
      stance: obs.claim.stance,
      sourceId: entry.sourceId,
      sourceDisplayName: entry.displayName,
      url: obs.canonicalUrl,
      isPrimaryOrigin,
      contradictsEarlier,
      noteZh,
    };
  });
}

export function evaluatePublicationGate(
  clusters: readonly IndependentSourceCluster[],
  credibility: CredibilityAssessment,
): PublicationGateDecision {
  const reasons: string[] = [];
  const publishableClusters = clusters.filter(
    (c) => c.authorizedForPublish && c.originReliabilityTier !== "ai_discovery",
  );

  if (publishableClusters.length === 0) {
    reasons.push("no_authorized_publishable_source");
  }
  if (credibility.independentSourceCount === 0) {
    reasons.push("no_independent_journalistic_source");
  }
  if (credibility.hasContradiction || credibility.grade === "disputed") {
    reasons.push("contradiction_detected_requires_human_review");
  }
  if (credibility.grade === "unverified") {
    reasons.push("unverified_single_or_aggregator_source_blocked_from_auto_publish");
  }

  if (
    reasons.includes("no_authorized_publishable_source") ||
    reasons.includes("no_independent_journalistic_source")
  ) {
    return {
      canAutoPublish: false,
      requiresHumanReview: false,
      blocked: true,
      decision: "blocked",
      reasons,
      explanationZh:
        "未具備有效內容公開授權或缺乏獨立原始來源（AI 搜尋與未授權來源不得自動公開發布），已於安全閘門攔截。",
    };
  }

  if (
    credibility.grade === "disputed" ||
    credibility.grade === "unverified"
  ) {
    return {
      canAutoPublish: false,
      requiresHumanReview: true,
      blocked: false,
      decision: "human_review_required",
      reasons,
      explanationZh:
        credibility.grade === "disputed"
          ? "偵測到跨來源矛盾，系統禁止自動發布並已鎖定待人工審查。"
          : "目前可信度為「尚待證實」，系統禁止自動發布，須經人工審核並附單一來源警語後方可發布。",
    };
  }

  return {
    canAutoPublish: true,
    requiresHumanReview: false,
    blocked: false,
    decision: "auto_publish_eligible",
    reasons: [],
    explanationZh: `符合多來源授權與證據門檻（${credibility.labelZh}，${credibility.independentSourceCount} 個獨立來源），可進入附出處摘要發布流程。`,
  };
}

const BBC_RANDOM_ID_TOKEN_RE = /\bc[a-z0-9]{10,15}o\b/i;
const LONG_MIXED_ALNUM_ID_RE =
  /(?<![A-Za-z0-9])(?=[A-Za-z0-9]{9,24}(?![A-Za-z0-9]))(?=[A-Za-z0-9]*[a-zA-Z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]+(?![A-Za-z0-9])/;
const PURE_RANDOM_ID_RE = /^[a-z0-9]{10,16}$/;
const URL_SLUG_RE = /\b[a-z0-9]+(?:-[a-z0-9]+){3,}\b/i;
const WHOLE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)+$/i;
const RAW_URL_RE = /https?:\/\/\S+/i;
const CANNED_TEMPLATE_PATTERNS: readonly RegExp[] = [
  /目前進度標示為/,
  /由\s*\d+\s*個可追溯出處之獨立媒體來源報導/,
  /獲\s*\d+\s*個獨立一線媒體或官方消息交叉印證/,
  /目前僅見\s*\d+\s*個獨立非一線來源/,
  /收錄\s*\d+\s*筆觀測/,
  /（共\s*\d+\s*筆原始觀測）/,
];
const LEGACY_BRACKET_PREFIX_RE =
  /^【(?:官方確認|高可信度|具可信度|尚待證實|存疑)】/;
const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * Fail-Closed Anti-Gibberish Public Content Quality Gate.
 * Rejects BBC random article IDs (e.g. `cmq55wzx0vgyo`), multi-hyphen URL slugs
 * (e.g. `stoke-rule-out-promotion-womens-team-wsl2-billionaire-owner`),
 * legacy canned template filler (`目前進度標示為`, `由 1 個可追溯出處...`),
 * prohibited sources, prompt injections, and non-zh-TW raw placeholders.
 */
export function evaluatePublicContentQuality(
  title: string,
  summary: string,
): PublicContentQualityCheck {
  const reasons: string[] = [];
  const cleanTitle = typeof title === "string" ? title.trim() : "";
  const cleanSummary = typeof summary === "string" ? summary.trim() : "";

  if (cleanTitle.length < 4) {
    reasons.push("title_too_short");
  }
  if (cleanSummary.length < 10) {
    reasons.push("summary_too_short");
  }
  if (cleanTitle && !CJK_RE.test(cleanTitle)) {
    reasons.push("title_missing_zh");
  }
  if (cleanSummary && !CJK_RE.test(cleanSummary)) {
    reasons.push("summary_missing_zh");
  }
  if (isProhibitedSource(cleanTitle) || isProhibitedSource(cleanSummary)) {
    reasons.push("prohibited_source_detected");
  }
  if (
    PROMPT_INJECTION_RE.test(cleanTitle) ||
    PROMPT_INJECTION_RE.test(cleanSummary)
  ) {
    reasons.push("prompt_injection_detected");
  }

  const strippedTitle = cleanTitle.replace(LEGACY_BRACKET_PREFIX_RE, "").trim();
  const titleSubject = strippedTitle.split(/[：:（(]/)[0]?.trim() ?? strippedTitle;

  if (
    PURE_RANDOM_ID_RE.test(strippedTitle) ||
    PURE_RANDOM_ID_RE.test(titleSubject) ||
    BBC_RANDOM_ID_TOKEN_RE.test(cleanTitle) ||
    LONG_MIXED_ALNUM_ID_RE.test(cleanTitle)
  ) {
    reasons.push("random_id_in_title");
  }
  if (
    BBC_RANDOM_ID_TOKEN_RE.test(cleanSummary) ||
    LONG_MIXED_ALNUM_ID_RE.test(cleanSummary)
  ) {
    reasons.push("random_id_in_summary");
  }

  if (
    WHOLE_SLUG_RE.test(strippedTitle) ||
    WHOLE_SLUG_RE.test(titleSubject) ||
    URL_SLUG_RE.test(cleanTitle) ||
    RAW_URL_RE.test(cleanTitle)
  ) {
    reasons.push("url_slug_in_title");
  }
  if (URL_SLUG_RE.test(cleanSummary)) {
    reasons.push("url_slug_in_summary");
  }

  if (
    CANNED_TEMPLATE_PATTERNS.some(
      (pattern) => pattern.test(cleanTitle) || pattern.test(cleanSummary),
    )
  ) {
    reasons.push("canned_template_detected");
  }

  return {
    ok: reasons.length === 0,
    reasons: [...new Set(reasons)],
  };
}

const OVERCLAIM_OFFICIAL_STAGE_RE =
  /官方(?:宣布|確認|公告|簽約|定案)|官宣|正式(?:確認|簽約|加盟|公告|拍板|定案)|已定案|確定加盟|已完成簽約/i;
const OVERCLAIM_AGREEMENT_STAGE_RE = /達成協議|體檢|已簽約/i;

/**
 * P2-03: Cross-checks AI-generated `stageLabelZh` against deterministic engine
 * credibility grade so non-`official_confirmed` events NEVER display exaggerated
 * official confirmation labels ("官方宣布", "官宣", "正式簽約", etc.).
 */
export function enforceConservativeStageLabel(
  stageLabelZh: string,
  grade: CredibilityGrade,
  category: "transfer" | "personnel" | "major_news",
): string {
  const clean = stageLabelZh.trim();
  if (grade === "official_confirmed") {
    return clean || "官方確認";
  }
  if (OVERCLAIM_OFFICIAL_STAGE_RE.test(clean)) {
    if (grade === "disputed") return "說法不一";
    if (grade === "unverified") return "市場傳聞";
    return category === "transfer" ? "進展中" : "媒體報導";
  }
  if (grade === "disputed") {
    return "說法不一";
  }
  if (grade === "unverified" && OVERCLAIM_AGREEMENT_STAGE_RE.test(clean)) {
    return "市場傳聞";
  }
  if (!clean) {
    if (grade === "unverified") return "市場傳聞";
    return category === "transfer" ? "進展中" : "媒體報導";
  }
  return clean;
}

/**
 * P1-02 / P1-03: Single deterministic SHA-256 fingerprint computed exclusively
 * from engine-verified publishable observations. Shared identically across
 * write-time AI summary persistence and read-time live re-verification.
 */
export async function computeSummarySourceFingerprint(
  observations: readonly ValidatedPublicObservation[],
): Promise<string> {
  const canonical = JSON.stringify(
    observations
      .map((obs) => ({
        id: obs.observationId,
        src: obs.sourceId,
        url: obs.canonicalUrl,
        pub: obs.publishedAt,
        headline: obs.headline,
        excerpt: obs.excerpt,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
  const bytes = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function buildGroundedZhSummary(
  topicKey: string,
  players: readonly string[],
  clubs: readonly string[],
  latestStage: TransferTimelineStage | null,
  credibility: CredibilityAssessment,
  validated: readonly ValidatedObs[],
): { titleZh: string; summaryZh: string } {
  const rawTargetClub =
    validated.find((v) => v.obs.claim.toClub)?.obs.claim.toClub ??
    clubs[1] ??
    clubs[0] ??
    null;
  const targetClub = rawTargetClub
    ? normalizeTaiwanClubName(rawTargetClub)
    : null;

  const stageZh = latestStage
    ? latestStage === "official" && !credibility.hasOfficialConfirmation
      ? "來源稱已官宣"
      : TIMELINE_STAGE_LABELS_ZH[latestStage]
    : "最新動態";

  const verifiedFacts = [
    ...new Set(
      validated
        .map((v) => v.obs.claim.summaryFactZh?.trim())
        .filter((f): f is string => Boolean(f)),
    ),
  ];

  // 1. Structured event with explicit verified zh-TW facts & real entities
  const primaryPlayer = players[0] ?? null;
  const primaryClub = clubs[0] ?? null;
  const subject = primaryPlayer || primaryClub;

  if (subject && verifiedFacts.length > 0) {
    const titleZh =
      primaryPlayer && targetClub
        ? `${primaryPlayer}與${targetClub}最新動態：${stageZh}`
        : `${subject}最新動態：${stageZh}`;
    const summaryZh = verifiedFacts.slice(0, 2).join(" ");
    return { titleZh, summaryZh };
  }

  // 2. Structured transfer observation with explicit player + destination club + concrete non-rumour stage
  if (
    primaryPlayer &&
    targetClub &&
    latestStage &&
    latestStage !== "rumour" &&
    validated.length > 0
  ) {
    const sourceLabels = [
      ...new Set(validated.map((v) => v.entry.displayNameZh || v.entry.displayName)),
    ].slice(0, 2);
    const titleZh = `${primaryPlayer}與${targetClub}轉會進展：${stageZh}`;
    const summaryZh = `${sourceLabels.join("與")}報導，${primaryPlayer}與${targetClub}的轉會進展已更新為「${stageZh}」。`;
    return { titleZh, summaryZh };
  }

  // 3. Raw/unstructured RSS or feed item without AI summary:
  //    NEVER substitute URL slug / BBC random ID or emit canned template sentences.
  //    Leave summary empty so the fail-closed quality gate keeps this item as draft
  //    (`pending_ai_summary`) until Gemini summarizes it into concrete Taiwan zh-TW.
  const rawHeadline = validated[0]?.obs.headline?.trim() || topicKey;
  return {
    titleZh: rawHeadline,
    summaryZh: "",
  };
}

/**
 * End-to-end Multi-Source News Intelligence Aggregation Engine.
 * - Rejects prohibited sources, revoked/expired grants, disallowed URLs, and prompt injections.
 * - Deduplicates identical observations.
 * - Collapses syndications/reposts into true independent source clusters.
 * - Detects contradictions, grades credibility deterministically, builds transfer timeline,
 *   and enforces the publication safety gate.
 */
export function aggregateNewsIntelligence(
  observations: readonly RawNewsObservation[],
  registry: NewsSourceRegistry,
  nowMs: number = Date.now(),
): {
  events: AggregatedNewsEvent[];
  rejected: RejectedObservationRecord[];
} {
  const rejected: RejectedObservationRecord[] = [];
  const validList: ValidatedObs[] = [];
  const seenFingerprints = new Set<string>();

  for (const obs of observations) {
    if (obs.revoked || obs.unavailable) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: "observation_revoked_or_unavailable",
      });
      continue;
    }
    if (
      isProhibitedSource(obs.sourceId) ||
      isProhibitedSource(obs.canonicalUrl) ||
      isProhibitedSource(obs.headline) ||
      isProhibitedSource(obs.excerpt) ||
      (obs.originSourceId && isProhibitedSource(obs.originSourceId)) ||
      (obs.citedPrimaryUrl && isProhibitedSource(obs.citedPrimaryUrl)) ||
      (obs.citedReporter && isProhibitedSource(obs.citedReporter))
    ) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: "source_prohibited",
      });
      continue;
    }
    if (
      PROMPT_INJECTION_RE.test(obs.headline) ||
      PROMPT_INJECTION_RE.test(obs.excerpt) ||
      (obs.claim.summaryFactZh && PROMPT_INJECTION_RE.test(obs.claim.summaryFactZh))
    ) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: "prompt_injection_rejected",
      });
      continue;
    }

    const entry = registry.get(obs.sourceId);
    const auth = validateSourceAuthorization(entry, nowMs);
    if (!entry || !auth.allowed) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: auth.reason,
      });
      continue;
    }

    // PR #31 grantRef binding check: observation grantRef must match active registry grantRef when present
    if (obs.grantRef && obs.grantRef !== entry.grantRef) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: "grant_ref_mismatch",
      });
      continue;
    }

    // Mandatory external HTTPS attribution URL check:
    // AI search validates against safe external HTTPS URLs; all other providers enforce entry.allowedDomains.
    // Also reject non-HTTPS or prohibited citedPrimaryUrl when present.
    const urlAllowed =
      entry.providerKind === "ai_search"
        ? isSafeExternalHttpsUrl(obs.canonicalUrl)
        : isAllowedSourceUrl(entry, obs.canonicalUrl);
    const citedUrlValid =
      !obs.citedPrimaryUrl || isSafeExternalHttpsUrl(obs.citedPrimaryUrl);
    if (!urlAllowed || !citedUrlValid) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: "disallowed_source_url",
      });
      continue;
    }

    const normalizedUrl = normalizeUrl(obs.canonicalUrl);
    const fingerprint = `${entry.sourceId}|${normalizedUrl}|${normalizeText(obs.headline)}`;
    if (seenFingerprints.has(fingerprint)) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: "duplicate_observation",
      });
      continue;
    }
    seenFingerprints.add(fingerprint);

    validList.push({
      obs,
      entry,
      canAutoPublish: auth.canAutoPublish,
      normalizedUrl,
    });
  }

  // Group by canonical eventTopicKey
  const byTopic = new Map<string, ValidatedObs[]>();
  for (const item of validList) {
    const key = normalizeText(item.obs.eventTopicKey);
    const list = byTopic.get(key) ?? [];
    list.push(item);
    byTopic.set(key, list);
  }

  const events: AggregatedNewsEvent[] = [];
  for (const [topicKey, group] of byTopic.entries()) {
    // Full authorized group (including metadata_only / ai_search) participates in
    // internal syndication tracing and fail-closed contradiction detection.
    const clusters = buildIndependentClusters(group, registry);
    const contradictions = detectContradictions(clusters);

    // Item 4: Strictly isolate public outputs (summary, timeline, citations, credibility upgrades)
    // to observations whose source holds public publication authorization (`canAutoPublish === true`).
    const publicGroup = group.filter((g) => g.canAutoPublish);
    const publicClusters = buildIndependentClusters(publicGroup, registry);

    const credibility = gradeCredibility(
      publicClusters,
      contradictions,
      publicGroup.length,
    );
    const timeline = buildTransferTimeline(publicGroup, publicClusters);
    const publicationGate = evaluatePublicationGate(publicClusters, credibility);

    const factBase = publicGroup.length > 0 ? publicGroup : group;
    const players = normalizeTaiwanEntities(
      factBase.flatMap((g) => g.obs.players),
      "player",
    );
    const clubs = normalizeTaiwanEntities(
      factBase.flatMap((g) => g.obs.clubs),
      "club",
    );
    const competitions = [...new Set(factBase.flatMap((g) => g.obs.competitions))];
    const publishedDates = factBase.map((g) => g.obs.publishedAt).sort();
    const publishedAt = publishedDates[0];
    const updatedAt = publishedDates[publishedDates.length - 1];
    const latestStage = timeline[timeline.length - 1]?.stage ?? null;
    const latestStageLabelZh =
      timeline[timeline.length - 1]?.stageLabelZh ?? null;

    const { titleZh, summaryZh } = buildGroundedZhSummary(
      topicKey,
      players,
      clubs,
      latestStage,
      credibility,
      publicGroup,
    );
    const quality = evaluatePublicContentQuality(titleZh, summaryZh);

    const syndicatedIds = new Set(
      publicClusters.flatMap((c) => c.syndicatedObservationIds),
    );
    const originalSources: VerifiedSourceLink[] = publicGroup.map(({ obs, entry }) => ({
      sourceId: entry.sourceId,
      displayName: entry.displayName,
      displayNameZh: entry.displayNameZh,
      providerKind: entry.providerKind,
      reliabilityTier: entry.reliabilityTier,
      url: obs.canonicalUrl,
      headline: obs.headline,
      publishedAt: obs.publishedAt,
      isPrimaryOrigin:
        !syndicatedIds.has(obs.observationId) &&
        entry.providerKind !== "ai_search",
      attributedToSourceId: obs.originSourceId ?? null,
    }));

    const publicObservations: ValidatedPublicObservation[] = publicGroup.map(
      ({ obs, entry }) => ({
        observationId: obs.observationId,
        sourceId: entry.sourceId,
        sourceDisplayName: entry.displayName,
        canonicalUrl: obs.canonicalUrl,
        publishedAt: obs.publishedAt,
        headline: obs.headline,
        excerpt: obs.excerpt,
      }),
    );

    events.push({
      eventTopicKey: topicKey,
      category: factBase[0].obs.category,
      titleZh,
      summaryZh,
      qualityGatePassed: quality.ok,
      qualityReasons: quality.reasons,
      players,
      clubs,
      competitions,
      latestStage,
      latestStageLabelZh,
      publishedAt,
      updatedAt,
      credibility,
      independentClusters: publicClusters,
      contradictions,
      timeline,
      originalSources,
      publicObservations,
      publicationGate,
      rejectedObservations: rejected.filter((r) =>
        group.some((g) => g.obs.sourceId === r.sourceId),
      ),
    });
  }

  events.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { events, rejected };
}

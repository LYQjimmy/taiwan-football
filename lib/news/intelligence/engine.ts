import {
  isAllowedSourceUrl,
  isProhibitedSource,
  NewsSourceRegistry,
  normalizeSourceId,
  validateSourceAuthorization,
} from "./registry";
import type {
  AggregatedNewsEvent,
  ContradictionFinding,
  CredibilityAssessment,
  CredibilityGrade,
  IndependentSourceCluster,
  PublicationGateDecision,
  RawNewsObservation,
  RejectedObservationRecord,
  SourceRegistryEntry,
  TransferTimelineEntry,
  TransferTimelineStage,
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
  } => {
    const { obs, entry } = item;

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
        };
      }
    }

    // 5. Fallback: own source cluster (still deduplicated by sourceId within the same event!)
    return {
      clusterKey: `origin:${entry.sourceId}`,
      originEntry: entry,
      primaryUrl: item.normalizedUrl,
      isPrimary: entry.providerKind !== "ai_search",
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
        originDisplayName: resolved.originEntry.displayName,
        originReliabilityTier: resolved.originEntry.reliabilityTier,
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
      const key = normalizeText(club);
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
  // Only non-AI-discovery clusters with real journalistic/official origin count as independent sources
  const journalisticClusters = clusters.filter(
    (c) => c.originReliabilityTier !== "ai_discovery",
  );
  const independentSourceCount = journalisticClusters.length;
  const syndicationCollapsedCount = Math.max(
    0,
    totalObservationCount - independentSourceCount,
  );

  const officialConfirmClusters = journalisticClusters.filter(
    (c) =>
      c.originReliabilityTier === "official" &&
      c.supportingObservationIds.length > 0 &&
      c.stances.includes("confirm") &&
      c.stages.some((s) => s === "official" || s === "completed"),
  );
  const officialAnyClusters = journalisticClusters.filter(
    (c) =>
      c.originReliabilityTier === "official" &&
      c.supportingObservationIds.length > 0,
  );
  const tier1Clusters = journalisticClusters.filter(
    (c) => c.originReliabilityTier === "tier_1_media",
  );
  const tier2Clusters = journalisticClusters.filter(
    (c) => c.originReliabilityTier === "tier_2_media",
  );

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
    tier1Clusters.length >= 2 ||
    (officialAnyClusters.length >= 1 && tier1Clusters.length >= 1)
  ) {
    grade = "high_credibility";
  } else if (tier1Clusters.length >= 1 || tier2Clusters.length >= 2) {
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
      explanationZh = `經官方來源直接發布確認，目前彙整 ${independentSourceCount} 個獨立來源${syndicationNote}。`;
      break;
    case "high_credibility":
      explanationZh = `獲 ${independentSourceCount} 個獨立一線媒體或官方消息交叉印證且無矛盾${syndicationNote}。`;
      break;
    case "credible":
      explanationZh = `由 ${independentSourceCount} 個獨立可信媒體來源報導，暫無相反說法${syndicationNote}。`;
      if (isSingleSource) {
        cautionZh = "目前為單一獨立來源報導，仍建議留意球會官方或第二家獨立媒體後續確認。";
      }
      break;
    case "unverified":
      explanationZh = `目前僅見 ${independentSourceCount} 個獨立非一線來源或單一轉載／AI 探索線索${syndicationNote}，尚不足以獨立證實。`;
      cautionZh =
        "單一來源或傳聞階段，尚未獲得球會官方或一線媒體獨立確認；請勿視為定案。";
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
    const stageLabelZh =
      stage === "official" && entry.reliabilityTier !== "official"
        ? "來源稱已官宣"
        : TIMELINE_STAGE_LABELS_ZH[stage];

    const noteZh =
      obs.claim.summaryFactZh?.trim() ||
      `${entry.displayNameZh}：${stageLabelZh}${obs.claim.toClub ? `（對象：${obs.claim.toClub}）` : ""}`;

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

function buildGroundedZhSummary(
  topicKey: string,
  players: readonly string[],
  clubs: readonly string[],
  latestStage: TransferTimelineStage | null,
  credibility: CredibilityAssessment,
  validated: readonly ValidatedObs[],
): { titleZh: string; summaryZh: string } {
  const subject = players[0] || clubs[0] || topicKey;
  const targetClub =
    validated.find((v) => v.obs.claim.toClub)?.obs.claim.toClub ??
    clubs[1] ??
    null;

  const stageZh = latestStage
    ? latestStage === "official" && !credibility.hasOfficialConfirmation
      ? "來源稱已官宣"
      : TIMELINE_STAGE_LABELS_ZH[latestStage]
    : "最新動態";

  const titleZh = targetClub
    ? `【${credibility.labelZh}】${subject} 轉會動態：${targetClub}（${stageZh}）`
    : `【${credibility.labelZh}】${subject}：${stageZh}`;

  const verifiedFacts = [
    ...new Set(
      validated
        .map((v) => v.obs.claim.summaryFactZh?.trim())
        .filter((f): f is string => Boolean(f)),
    ),
  ];

  const factBody =
    verifiedFacts.length > 0
      ? verifiedFacts.slice(0, 2).join(" ")
      : `${subject}${targetClub ? `與 ${targetClub}` : ""}目前進度標示為「${stageZh}」。`;

  const summaryZh = `${factBody} ${credibility.explanationZh}`;
  return { titleZh, summaryZh };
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
      (obs.citedPrimaryUrl && isProhibitedSource(obs.citedPrimaryUrl))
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

    // URL check: AI search validates against grounded HTTPS URLs; all other providers enforce entry.allowedDomains
    const urlAllowed =
      entry.providerKind === "ai_search"
        ? obs.canonicalUrl.startsWith("https://") &&
          !isProhibitedSource(obs.canonicalUrl)
        : isAllowedSourceUrl(entry, obs.canonicalUrl);
    if (!urlAllowed) {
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
    const clusters = buildIndependentClusters(group, registry);
    const contradictions = detectContradictions(clusters);
    const credibility = gradeCredibility(clusters, contradictions, group.length);
    const timeline = buildTransferTimeline(group, clusters);
    const publicationGate = evaluatePublicationGate(clusters, credibility);

    const players = [...new Set(group.flatMap((g) => g.obs.players))];
    const clubs = [...new Set(group.flatMap((g) => g.obs.clubs))];
    const competitions = [...new Set(group.flatMap((g) => g.obs.competitions))];
    const publishedDates = group.map((g) => g.obs.publishedAt).sort();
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
      group,
    );

    const syndicatedIds = new Set(
      clusters.flatMap((c) => c.syndicatedObservationIds),
    );
    const originalSources: VerifiedSourceLink[] = group.map(({ obs, entry }) => ({
      sourceId: entry.sourceId,
      displayName: entry.displayName,
      displayNameZh: entry.displayNameZh,
      providerKind: entry.providerKind,
      reliabilityTier: entry.reliabilityTier,
      url: obs.canonicalUrl,
      publishedAt: obs.publishedAt,
      isPrimaryOrigin:
        !syndicatedIds.has(obs.observationId) &&
        entry.providerKind !== "ai_search",
      attributedToSourceId: obs.originSourceId ?? null,
    }));

    events.push({
      eventTopicKey: topicKey,
      category: group[0].obs.category,
      titleZh,
      summaryZh,
      players,
      clubs,
      competitions,
      latestStage,
      latestStageLabelZh,
      publishedAt,
      updatedAt,
      credibility,
      independentClusters: clusters,
      contradictions,
      timeline,
      originalSources,
      publicationGate,
      rejectedObservations: rejected.filter((r) =>
        group.some((g) => g.obs.sourceId === r.sourceId),
      ),
    });
  }

  events.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { events, rejected };
}

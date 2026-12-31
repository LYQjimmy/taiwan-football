export type NewsProviderKind =
  | "official_website"
  | "rss"
  | "licensed_api"
  | "meta"
  | "ai_search";

export type SourceReliabilityTier =
  | "official"
  | "tier_1_media"
  | "tier_2_media"
  | "aggregator"
  | "ai_discovery";

export type AuthorizationScope =
  | "none"
  | "metadata_only"
  | "summary_with_attribution"
  | "full_syndication";

export type SourceStatus =
  | "disabled"
  | "candidate"
  | "active"
  | "suspended"
  | "revoked"
  | "prohibited";

export type CredibilityGrade =
  | "official_confirmed"
  | "high_credibility"
  | "credible"
  | "unverified"
  | "disputed";

export type TransferTimelineStage =
  | "rumour"
  | "interest"
  | "contact"
  | "negotiations"
  | "bid"
  | "agreement"
  | "medical"
  | "official"
  | "completed"
  | "collapsed"
  | "cancelled"
  | "staying";

export type ClaimStance = "confirm" | "report" | "deny";

export type SourceRegistryEntry = {
  sourceId: string;
  displayName: string;
  displayNameZh: string;
  providerKind: NewsProviderKind;
  reliabilityTier: SourceReliabilityTier;
  authorizationScope: AuthorizationScope;
  /** PR #31-style strict grant reference ([A-Za-z0-9_-]{6,80}) required for active ingestion/publishing. */
  grantRef: string | null;
  /** Canonical UTC ISO-8601 timestamp with milliseconds (fail-closed if malformed or expired). */
  expiresAt: string | null;
  /** All new providers default to false until explicitly approved by operators. */
  enabled: boolean;
  status: SourceStatus;
  /** Hard blocklist flag (e.g. fabriziorom remains strictly prohibited). */
  prohibited: boolean;
  /** Allowed HTTPS hostnames for verified original source links. */
  allowedDomains: readonly string[];
  /** True for aggregators or AI search layers that commonly syndicate/repost upstream reports. */
  isSyndicationRisk: boolean;
  notesZh: string;
};

export type SourceAuthorizationCheck = {
  allowed: boolean;
  canIngest: boolean;
  canAutoPublish: boolean;
  reason:
    | "ok"
    | "source_unknown"
    | "source_prohibited"
    | "source_disabled"
    | "source_revoked_or_suspended"
    | "authorization_scope_none"
    | "grant_partial_or_missing"
    | "grant_ref_invalid"
    | "grant_expiry_invalid"
    | "grant_expired";
};

export type RawNewsClaim = {
  fromClub?: string | null;
  toClub?: string | null;
  stage?: TransferTimelineStage | null;
  stance: ClaimStance;
  feeText?: string | null;
  summaryFactZh?: string | null;
};

export type RawNewsObservation = {
  observationId: string;
  sourceId: string;
  providerKind: NewsProviderKind;
  canonicalUrl: string;
  publishedAt: string;
  observedAt: string;
  headline: string;
  excerpt: string;
  language: "zh-TW" | "en" | "other";
  category: "transfer" | "personnel" | "major_news";
  eventTopicKey: string;
  players: readonly string[];
  clubs: readonly string[];
  competitions: readonly string[];
  /** Explicit upstream provenance fields to prevent miscounting reposts as independent sources. */
  originSourceId?: string | null;
  citedPrimaryUrl?: string | null;
  /** Named primary reporter/journalist cited across outlets (e.g. 3 outlets citing the same reporter = 1 independent source). */
  citedReporter?: string | null;
  repostOfObservationId?: string | null;
  /** True when the observation lacks verifiable primary origin lineage; triggers conservative credibility grading. */
  originUnverified?: boolean;
  grantRef?: string | null;
  revoked?: boolean;
  unavailable?: boolean;
  claim: RawNewsClaim;
};

export type ProviderFetchRequest = {
  sourceId: string;
  query?: string;
  /** Allowlisted HTTPS RSS/Atom feed URL for `rss` or `official_website` providers. */
  feedUrl?: string;
  /** Allowlisted HTTPS article page URLs for first-party `official_website` ingestion. */
  pageUrls?: readonly string[];
  /** Optional explicit topic key binding for targeted search or club announcement checks. */
  eventTopicKey?: string;
  category?: "transfer" | "personnel" | "major_news";
  players?: readonly string[];
  clubs?: readonly string[];
  competitions?: readonly string[];
  sinceIso?: string;
  limit?: number;
};

export type ProviderActivationCheck = {
  ok: boolean;
  reason: string;
  missingRequirements: string[];
};

export type ProviderFetchResult =
  | {
      ok: true;
      providerId: string;
      kind: NewsProviderKind;
      observations: RawNewsObservation[];
      usedMock: boolean;
      httpStatus?: number;
    }
  | {
      ok: false;
      providerId: string;
      kind: NewsProviderKind;
      error: string;
      httpStatus?: number;
      shouldPauseGemini?: boolean;
      missingRequirements?: string[];
    };

export type ProviderExecutionContext = {
  nowMs?: number;
  env?: Record<string, string | undefined>;
  /**
   * Test-only offline fixture payload; strictly disabled (`allowMockPayload: false`)
   * in production Worker and scheduled execution paths.
   */
  mockPayload?: unknown;
  allowMockPayload?: boolean;
  /** HTTP client (defaults to global fetch in production; intercepted by Miniflare outboundService or mock fetchFn in tests). */
  fetchFn?: typeof fetch;
  timeoutMs?: number;
};

export interface NewsProviderAdapter {
  readonly providerId: string;
  readonly kind: NewsProviderKind;
  readonly defaultEnabled: false;
  validateActivation(
    entry: SourceRegistryEntry,
    env?: Record<string, string | undefined>,
    nowMs?: number,
  ): ProviderActivationCheck;
  fetchCandidates(
    request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context?: ProviderExecutionContext,
  ): Promise<ProviderFetchResult>;
}

export type VerifiedSourceLink = {
  sourceId: string;
  displayName: string;
  displayNameZh: string;
  providerKind: NewsProviderKind;
  reliabilityTier: SourceReliabilityTier;
  url: string;
  headline?: string;
  publishedAt: string;
  isPrimaryOrigin: boolean;
  attributedToSourceId: string | null;
};

export type AiNewsSummary = {
  titleZh: string;
  summaryZh: string;
  bulletPointsZh: string[];
  bodyParagraphsZh?: string[];
  bodyZh: string;
  category: "transfer" | "personnel" | "major_news";
  stageLabelZh: string;
  involvedClubsZh: string[];
  involvedPlayersZh: string[];
  sourceFingerprint: string;
  model: string;
  generatedAt: string;
};

export type ValidatedPublicObservation = {
  observationId: string;
  sourceId: string;
  sourceDisplayName: string;
  canonicalUrl: string;
  publishedAt: string;
  headline: string;
  excerpt: string;
};

export type PublicContentQualityCheck = {
  ok: boolean;
  reasons: string[];
};

export type IndependentSourceCluster = {
  clusterId: string;
  originSourceId: string;
  originDisplayName: string;
  originProviderKind: NewsProviderKind;
  originReliabilityTier: SourceReliabilityTier;
  /** False when original provenance cannot be confirmed (forces conservative credibility grading). */
  originVerified: boolean;
  /** Normalized reporter attribution when multiple outlets cite the same journalist. */
  citedReporter: string | null;
  primaryUrl: string;
  firstPublishedAt: string;
  latestPublishedAt: string;
  supportingObservationIds: string[];
  syndicatedObservationIds: string[];
  syndicationCount: number;
  stances: ClaimStance[];
  stages: TransferTimelineStage[];
  toClubs: string[];
  authorizedForPublish: boolean;
};

export type ContradictionFinding = {
  kind: "stance_conflict" | "club_conflict" | "outcome_conflict";
  severity: "high" | "medium";
  descriptionZh: string;
  involvedClusterIds: string[];
  involvedSourceIds: string[];
};

export type TransferTimelineEntry = {
  observedAt: string;
  publishedAt: string;
  stage: TransferTimelineStage;
  stageLabelZh: string;
  stance: ClaimStance;
  sourceId: string;
  sourceDisplayName: string;
  url: string;
  isPrimaryOrigin: boolean;
  contradictsEarlier: boolean;
  noteZh: string;
};

export type CredibilityAssessment = {
  grade: CredibilityGrade;
  labelZh: string;
  independentSourceCount: number;
  totalObservationCount: number;
  syndicationCollapsedCount: number;
  hasOfficialConfirmation: boolean;
  hasContradiction: boolean;
  isSingleSource: boolean;
  explanationZh: string;
  cautionZh: string | null;
};

export type PublicationGateDecision = {
  canAutoPublish: boolean;
  requiresHumanReview: boolean;
  blocked: boolean;
  decision: "auto_publish_eligible" | "human_review_required" | "blocked";
  reasons: string[];
  explanationZh: string;
};

export type RejectedObservationRecord = {
  observationId: string;
  sourceId: string;
  reason: string;
};

export type AggregatedNewsEvent = {
  eventTopicKey: string;
  category: "transfer" | "personnel" | "major_news";
  titleZh: string;
  summaryZh: string;
  bulletPointsZh?: string[];
  bodyParagraphsZh?: string[];
  bodyZh?: string | null;
  stageLabelZh?: string | null;
  aiSummarized?: boolean;
  qualityGatePassed?: boolean;
  qualityReasons?: string[];
  players: string[];
  clubs: string[];
  competitions: string[];
  latestStage: TransferTimelineStage | null;
  latestStageLabelZh: string | null;
  publishedAt: string;
  updatedAt: string;
  credibility: CredibilityAssessment;
  independentClusters: IndependentSourceCluster[];
  contradictions: ContradictionFinding[];
  timeline: TransferTimelineEntry[];
  originalSources: VerifiedSourceLink[];
  /** Engine-verified publishable observations (single source of truth for AI input & sourceFingerprint). */
  publicObservations: ValidatedPublicObservation[];
  publicationGate: PublicationGateDecision;
  rejectedObservations: RejectedObservationRecord[];
};

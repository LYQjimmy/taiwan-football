export const NEWS_PIPELINE_VERSION = "news-v1.5";
export const NEWS_PROMPT_VERSION = "news-understanding-v1";
export const NEWS_SCHEMA_VERSION = "news-understanding-v1";
export const ARTICLE_PROMPT_VERSION = "news-article-evidence-v2";

export type NewsDecision = "keep" | "reject" | "needs_review";
export type NewsCategory = "transfer" | "personnel" | "major_news";
export type TransferStatus =
  | "rumour"
  | "interest"
  | "contact"
  | "negotiations"
  | "bid"
  | "agreement"
  | "here_we_go"
  | "official";
export type BidStatus =
  | "none"
  | "preparing"
  | "submitted"
  | "rejected"
  | "accepted"
  | "withdrawn";
export type TransferOutcome =
  | "pending"
  | "completed"
  | "collapsed"
  | "cancelled"
  | "staying";
export type OfficialBasis =
  | "first_party_official"
  | "source_reports_official"
  | null;

export type TransferFee = {
  precision:
    | "exact"
    | "approximate"
    | "reported"
    | "package"
    | "free_transfer"
    | "loan_fee"
    | "undisclosed";
  amount: number | null;
  currency: string | null;
  base_fee: number | null;
  add_ons: number | null;
  wording: string;
} | null;

export type SourceAssertionProposal = {
  assertion_type: string;
  subject_text: string;
  predicate: string;
  object_text: string | null;
  modality: "possible" | "reported" | "expected" | "agreed" | "official";
  evidence_excerpt: string;
  confidence: number;
};

export type EventCandidateProposal = {
  category: NewsCategory;
  subcategory: string | null;
  players: string[];
  clubs: string[];
  competitions: string[];
  from_club: string | null;
  to_club: string | null;
  transfer_status: TransferStatus | null;
  bid_status: BidStatus | null;
  transfer_outcome: TransferOutcome | null;
  agreement_scope: "personal_terms" | "club_to_club" | "full_agreement" | "unknown" | null;
  official_basis: OfficialBasis;
  transfer_fee: TransferFee;
  contract_length: string | null;
  event_proposition: string;
  assertion_indexes: number[];
};

export type RawPostAnalysis = {
  decision: NewsDecision;
  reason_codes: string[];
  assertions: SourceAssertionProposal[];
  event_candidates: EventCandidateProposal[];
};

export type ArticleProposal = {
  title: string;
  summary: string;
  used_assertion_ids: string[];
};

export type RawPostAIInput = {
  source: "fabriziorom" | "433";
  source_post_timestamp: string;
  caption: string;
};

export type AssertionForArticle = {
  assertion_id: string;
  source: string;
  subject_text: string;
  predicate: string;
  object_text: string | null;
  modality: string;
  evidence_excerpt: string;
};

export type DraftEvidence = AssertionForArticle & { supported_claim: string; current_input: boolean };

export type AIUsage = { inputTokens: number | null; outputTokens: number | null };

export interface AIProvider {
  readonly provider: string;
  readonly model: string;
  analyzeRawPost(input: RawPostAIInput, beforeSend: () => Promise<void>): Promise<{ value: RawPostAnalysis; usage: AIUsage }>;
  writeArticle(input: {
    event: EventCandidateProposal;
    assertions: DraftEvidence[];
  }, beforeSend: () => Promise<void>): Promise<{ value: ArticleProposal; usage: AIUsage }>;
}

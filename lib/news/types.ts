import type { NewsEnum } from "./vocabulary";

// Processing identity stays stable. Prompt/schema labels apply to newly claimed work only.
export const NEWS_PIPELINE_VERSION = "news-v1.5";
export const NEWS_PROMPT_VERSION = "news-understanding-v3";
export const NEWS_SCHEMA_VERSION = "news-understanding-v3";
export const ARTICLE_PROMPT_VERSION = "news-article-evidence-v3";

export type NewsDecision = NewsEnum<"decision">;
export type NewsCategory = NewsEnum<"category">;
export type TransferStatus = NewsEnum<"transfer_status">;
export type BidStatus = NewsEnum<"bid_status">;
export type TransferOutcome = NewsEnum<"transfer_outcome">;
export type OfficialBasis = NewsEnum<"official_basis"> | null;

export type TransferFee = {
  precision: NewsEnum<"precision">;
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
  modality: NewsEnum<"modality">;
  evidence_excerpt: string;
  confidence: number;
};

export type EventCandidateProposal = {
  category: NewsCategory;
  subcategory: null;
  players: string[];
  clubs: string[];
  competitions: string[];
  from_club: string | null;
  to_club: string | null;
  transfer_status: TransferStatus | null;
  bid_status: BidStatus | null;
  transfer_outcome: TransferOutcome | null;
  agreement_scope: NewsEnum<"agreement_scope"> | null;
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

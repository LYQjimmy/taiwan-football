import type {
  ArticleProposal,
  EventCandidateProposal,
  RawPostAnalysis,
  SourceAssertionProposal,
} from "./types";

const CATEGORIES = new Set(["transfer", "personnel", "major_news"]);
const DECISIONS = new Set(["keep", "reject", "needs_review"]);
const MODALITIES = new Set(["possible", "reported", "expected", "agreed", "official"]);
const TRANSFER_STATUSES = new Set([
  "rumour", "interest", "contact", "negotiations", "bid", "agreement", "here_we_go", "official",
]);
const BID_STATUSES = new Set(["none", "preparing", "submitted", "rejected", "accepted", "withdrawn"]);
const OUTCOMES = new Set(["pending", "completed", "collapsed", "cancelled", "staying"]);
const OFFICIAL_BASES = new Set(["first_party_official", "source_reports_official"]);
const AGREEMENT_SCOPES = new Set(["personal_terms", "club_to_club", "full_agreement", "unknown"]);
const FEE_PRECISIONS = new Set([
  "exact", "approximate", "reported", "package", "free_transfer", "loan_fee", "undisclosed",
]);

export class NewsTypeError extends Error {
  constructor() { super("schema_invalid"); }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new NewsTypeError();
  return value as Record<string, unknown>;
}

function string(value: unknown, max = 2_000): string {
  if (typeof value !== "string") throw new NewsTypeError();
  if (!value.trim() || value.length > max) throw new Error("schema_invalid");
  return value.trim();
}

function nullableString(value: unknown, max = 300): string | null {
  return value === null ? null : string(value, max);
}

function stringArray(value: unknown, maxItems = 20): string[] {
  if (!Array.isArray(value)) throw new NewsTypeError();
  if (value.length > maxItems) throw new Error("schema_invalid");
  return value.map((item) => string(item, 200));
}

function enumValue<T extends string>(value: unknown, allowed: Set<string>): T {
  if (typeof value !== "string") throw new NewsTypeError();
  if (!allowed.has(value)) throw new Error("schema_invalid");
  return value as T;
}

function nullableEnum<T extends string>(value: unknown, allowed: Set<string>): T | null {
  return value === null ? null : enumValue<T>(value, allowed);
}

function assertion(value: unknown, emptyObjectMeansNull: boolean): SourceAssertionProposal {
  const row = object(value);
  const confidence = row.confidence;
  if (typeof confidence !== "number") throw new NewsTypeError();
  if (confidence < 0 || confidence > 1) throw new Error("schema_invalid");
  return {
    assertion_type: string(row.assertion_type, 100),
    subject_text: string(row.subject_text, 200),
    predicate: string(row.predicate, 100),
    object_text: emptyObjectMeansNull && row.object_text === "" ? null : nullableString(row.object_text, 300),
    modality: enumValue(row.modality, MODALITIES),
    evidence_excerpt: string(row.evidence_excerpt, 500),
    confidence,
  };
}

function eventCandidate(value: unknown): EventCandidateProposal {
  const row = object(value);
  const assertionIndexes = row.assertion_indexes;
  if (!Array.isArray(assertionIndexes) || assertionIndexes.some(item => typeof item !== "number")) throw new NewsTypeError();
  if (new Set(assertionIndexes).size !== assertionIndexes.length || assertionIndexes.some((item) => !Number.isInteger(item) || Number(item) < 0)) {
    throw new Error("schema_invalid");
  }
  let transferFee: EventCandidateProposal["transfer_fee"] = null;
  if (row.transfer_fee !== null) {
    const fee = object(row.transfer_fee);
    for (const key of ["amount", "base_fee", "add_ons"] as const) {
      if (fee[key] !== null && typeof fee[key] !== "number") throw new NewsTypeError();
      if (fee[key] !== null && Number(fee[key]) < 0) throw new Error("schema_invalid");
    }
    transferFee = {
      precision: enumValue(fee.precision, FEE_PRECISIONS),
      amount: fee.amount as number | null,
      currency: nullableString(fee.currency, 12),
      base_fee: fee.base_fee as number | null,
      add_ons: fee.add_ons as number | null,
      wording: string(fee.wording, 200),
    };
  }
  return {
    category: enumValue(row.category, CATEGORIES),
    subcategory: nullableString(row.subcategory, 100),
    players: stringArray(row.players),
    clubs: stringArray(row.clubs),
    competitions: stringArray(row.competitions),
    from_club: nullableString(row.from_club),
    to_club: nullableString(row.to_club),
    transfer_status: nullableEnum(row.transfer_status, TRANSFER_STATUSES),
    bid_status: nullableEnum(row.bid_status, BID_STATUSES),
    transfer_outcome: nullableEnum(row.transfer_outcome, OUTCOMES),
    agreement_scope: nullableEnum(row.agreement_scope, AGREEMENT_SCOPES),
    official_basis: nullableEnum(row.official_basis, OFFICIAL_BASES),
    transfer_fee: transferFee,
    contract_length: nullableString(row.contract_length, 100),
    event_proposition: string(row.event_proposition, 500),
    assertion_indexes: assertionIndexes.map(Number),
  };
}

export function parseDecision(row: Record<string, unknown>): Pick<RawPostAnalysis, "decision" | "reason_codes"> {
  return {
    decision: enumValue(row.decision, DECISIONS),
    reason_codes: stringArray(row.reason_codes, 20),
  };
}

export function parseAssertions(value: unknown, format: "internal" | "gemini" = "internal"): SourceAssertionProposal[] {
  if (!Array.isArray(value)) throw new NewsTypeError();
  if (value.length > 30) throw new Error("schema_invalid");
  return value.map(item => assertion(item, format === "gemini"));
}

export function parseRawPostAnalysis(value: unknown): RawPostAnalysis {
  const row = object(value);
  if (!Array.isArray(row.event_candidates)) throw new NewsTypeError();
  if (row.event_candidates.length > 8) throw new Error("schema_invalid");
  const result: RawPostAnalysis = {
    ...parseDecision(row),
    assertions: parseAssertions(row.assertions),
    event_candidates: row.event_candidates.map(eventCandidate),
  };
  if (result.event_candidates.some((event) => event.assertion_indexes.some((index) => index >= result.assertions.length))) {
    throw new Error("schema_invalid");
  }
  return result;
}

export function parseArticleProposal(value: unknown): ArticleProposal {
  const row = object(value);
  if (Object.keys(row).some(k => !["title", "summary", "used_assertion_ids"].includes(k))) throw new Error("schema_invalid");
  const ids = stringArray(row.used_assertion_ids, 30);
  if (!ids.length || new Set(ids).size !== ids.length || ids.some((id, i) => id !== (row.used_assertion_ids as string[])[i])) throw new Error("schema_invalid");
  return {
    title: string(row.title, 120),
    summary: string(row.summary, 600),
    used_assertion_ids: ids,
  };
}

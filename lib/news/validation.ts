import type {
  ArticleProposal, EventCandidateProposal, RawPostAnalysis, SourceAssertionProposal, TransferFee,
} from "./types";
import { NEWS_ENUMS as values } from "./vocabulary";

// A field is supplied by the parser, never taken from an untrusted property name.
export type NewsField = "ok" | keyof RawPostAnalysis | keyof SourceAssertionProposal
  | keyof EventCandidateProposal | keyof ArticleProposal | `transfer_fee.${keyof NonNullable<TransferFee>}`;

export class NewsFieldError extends Error {
  constructor(readonly field?: NewsField) { super("schema_invalid"); }
}
export class NewsTypeError extends NewsFieldError {}

function object(value: unknown, field?: NewsField): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new NewsTypeError(field);
  return value as Record<string, unknown>;
}

function string(value: unknown, field: NewsField, max: number): string {
  if (typeof value !== "string") throw new NewsTypeError(field);
  if (!value.trim() || value.length > max) throw new NewsFieldError(field);
  return value.trim();
}

function nullableString(value: unknown, field: NewsField, max = 300): string | null {
  return value === null ? null : string(value, field, max);
}

function stringArray(value: unknown, field: NewsField, maxItems = 20): string[] {
  if (!Array.isArray(value)) throw new NewsTypeError(field);
  if (value.length > maxItems) throw new NewsFieldError(field);
  return value.map(item => string(item, field, 200));
}

function enumValue<T extends string>(value: unknown, field: NewsField, allowed: readonly T[]): T {
  if (typeof value !== "string") throw new NewsTypeError(field);
  const match = allowed.find(item => item === value);
  if (match === undefined) throw new NewsFieldError(field);
  return match;
}

function nullableEnum<T extends string>(value: unknown, field: NewsField, allowed: readonly T[]): T | null {
  return value === null ? null : enumValue(value, field, allowed);
}

function assertion(value: unknown, gemini: boolean): SourceAssertionProposal {
  const row = object(value, "assertions");
  const confidence = row.confidence;
  if (typeof confidence !== "number") throw new NewsTypeError("confidence");
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new NewsFieldError("confidence");
  if (gemini && typeof row.object_text !== "string") throw new NewsTypeError("object_text");
  return {
    assertion_type: string(row.assertion_type, "assertion_type", 100),
    subject_text: string(row.subject_text, "subject_text", 200),
    // Old stored assertions can use legacy labels. New model output must match exactly.
    predicate: gemini ? enumValue(row.predicate, "predicate", values.predicate) : string(row.predicate, "predicate", 100),
    object_text: gemini && row.object_text === "" ? null : nullableString(row.object_text, "object_text"),
    modality: enumValue(row.modality, "modality", values.modality),
    evidence_excerpt: string(row.evidence_excerpt, "evidence_excerpt", 500),
    confidence,
  };
}

function feeNumber(value: unknown, field: NewsField): number | null {
  if (value === null) return null;
  if (typeof value !== "number") throw new NewsTypeError(field);
  if (!Number.isFinite(value) || value < 0) throw new NewsFieldError(field);
  return value;
}

function transferFee(value: unknown): TransferFee {
  if (value === null) return null;
  const fee = object(value, "transfer_fee");
  return {
    precision: enumValue(fee.precision, "transfer_fee.precision", values.precision),
    amount: feeNumber(fee.amount, "transfer_fee.amount"),
    currency: nullableString(fee.currency, "transfer_fee.currency", 12),
    base_fee: feeNumber(fee.base_fee, "transfer_fee.base_fee"),
    add_ons: feeNumber(fee.add_ons, "transfer_fee.add_ons"),
    wording: string(fee.wording, "transfer_fee.wording", 200),
  };
}

function eventCandidate(value: unknown): EventCandidateProposal {
  const row = object(value, "event_candidates");
  // Reserved in V1. Reject the entire proposal, including at Sidecar ingest.
  if (row.subcategory !== null) {
    if (typeof row.subcategory !== "string") throw new NewsTypeError("subcategory");
    throw new NewsFieldError("subcategory");
  }
  const indexes = row.assertion_indexes;
  if (!Array.isArray(indexes) || indexes.some(item => typeof item !== "number")) throw new NewsTypeError("assertion_indexes");
  if (new Set(indexes).size !== indexes.length || indexes.some(index => !Number.isInteger(index) || index < 0)) {
    throw new NewsFieldError("assertion_indexes");
  }
  return {
    category: enumValue(row.category, "category", values.category),
    subcategory: row.subcategory,
    players: stringArray(row.players, "players"),
    clubs: stringArray(row.clubs, "clubs"),
    competitions: stringArray(row.competitions, "competitions"),
    from_club: nullableString(row.from_club, "from_club"),
    to_club: nullableString(row.to_club, "to_club"),
    transfer_status: nullableEnum(row.transfer_status, "transfer_status", values.transfer_status),
    bid_status: nullableEnum(row.bid_status, "bid_status", values.bid_status),
    transfer_outcome: nullableEnum(row.transfer_outcome, "transfer_outcome", values.transfer_outcome),
    agreement_scope: nullableEnum(row.agreement_scope, "agreement_scope", values.agreement_scope),
    official_basis: nullableEnum(row.official_basis, "official_basis", values.official_basis),
    transfer_fee: transferFee(row.transfer_fee),
    contract_length: nullableString(row.contract_length, "contract_length", 100),
    event_proposition: string(row.event_proposition, "event_proposition", 500),
    assertion_indexes: indexes.slice(),
  };
}

export function parseDecision(row: Record<string, unknown>): Pick<RawPostAnalysis, "decision" | "reason_codes"> {
  return {
    decision: enumValue(row.decision, "decision", values.decision),
    reason_codes: stringArray(row.reason_codes, "reason_codes"),
  };
}

export function parseAssertions(value: unknown, format: "internal" | "gemini" = "internal"): SourceAssertionProposal[] {
  if (!Array.isArray(value)) throw new NewsTypeError("assertions");
  if (value.length > 30) throw new NewsFieldError("assertions");
  return value.map(item => assertion(item, format === "gemini"));
}

export function parseRawPostAnalysis(value: unknown): RawPostAnalysis {
  const row = object(value);
  if (!Array.isArray(row.event_candidates)) throw new NewsTypeError("event_candidates");
  if (row.event_candidates.length > 8) throw new NewsFieldError("event_candidates");
  const result: RawPostAnalysis = {
    ...parseDecision(row),
    assertions: parseAssertions(row.assertions),
    event_candidates: row.event_candidates.map(eventCandidate),
  };
  if (result.event_candidates.some(event => event.assertion_indexes.some(index => index >= result.assertions.length))) {
    throw new NewsFieldError("assertion_indexes");
  }
  return result;
}

export function parseArticleProposal(value: unknown): ArticleProposal {
  const row = object(value);
  if (Object.keys(row).some(k => !["title", "summary", "used_assertion_ids"].includes(k))) throw new NewsFieldError();
  const ids = stringArray(row.used_assertion_ids, "used_assertion_ids", 30);
  if (!ids.length || new Set(ids).size !== ids.length || ids.some((id, i) => id !== (row.used_assertion_ids as string[])[i])) {
    throw new NewsFieldError("used_assertion_ids");
  }
  return {
    title: string(row.title, "title", 120),
    summary: string(row.summary, "summary", 600),
    used_assertion_ids: ids,
  };
}

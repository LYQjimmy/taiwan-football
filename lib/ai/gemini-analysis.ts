import type { RawPostAIInput, RawPostAnalysis } from "../news/types";
import { NewsTypeError, parseDecision, parseAssertions, parseRawPostAnalysis, type NewsField } from "../news/validation";
import {
  GeminiOutputError,
  GEMINI_ANALYSIS_SCHEMA, GEMINI_ANALYSIS_SYSTEM,
  GEMINI_ASSERTIONS_SCHEMA, GEMINI_ASSERTIONS_SYSTEM,
  GEMINI_EVENTS_SCHEMA, GEMINI_EVENTS_SYSTEM,
} from "./gemini-contract";

type Generate = <T>(
  stage: "analysis" | "assertions" | "events",
  system: string, input: unknown, schema: unknown, parse: (value: unknown) => T,
) => Promise<T>;

function stageObject(value: unknown, schema: { properties: object }, field?: NewsField) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new NewsTypeError(field);
  if (Object.keys(value).some(key => !Object.hasOwn(schema.properties, key))) {
    throw new GeminiOutputError("business_rule", field);
  }
  return value as Record<string, unknown>;
}

// This is only an admission check for review. A quote does not verify an amount,
// currency, split or precision. The publication rules still hold every fee.
function checkFeeEvidence(analysis: RawPostAnalysis) {
  for (const event of analysis.event_candidates) {
    const fee = event.transfer_fee;
    if (fee === null) continue;
    const cited = event.assertion_indexes.some(index =>
      analysis.assertions[index].evidence_excerpt.includes(fee.wording));
    if (event.category !== "transfer" || !cited) {
      throw new GeminiOutputError("evidence_mismatch", "transfer_fee.wording");
    }
  }
}

// A decision is not a complete analysis. Only terminal decisions can skip extraction.
export async function analyzeGeminiPost(input: RawPostAIInput, generate: Generate): Promise<RawPostAnalysis> {
  const decision = await generate("analysis", GEMINI_ANALYSIS_SYSTEM, input, GEMINI_ANALYSIS_SCHEMA,
    value => parseDecision(stageObject(value, GEMINI_ANALYSIS_SCHEMA)));
  if (decision.decision !== "keep") return { ...decision, assertions: [], event_candidates: [] };

  const assertions = await generate("assertions", GEMINI_ASSERTIONS_SYSTEM, input, GEMINI_ASSERTIONS_SCHEMA, value => {
    const row = stageObject(value, GEMINI_ASSERTIONS_SCHEMA);
    const parsed = parseAssertions(row.assertions, "gemini");
    const items = GEMINI_ASSERTIONS_SCHEMA.properties.assertions.items;
    for (const [index, a] of parsed.entries()) {
      stageObject((row.assertions as unknown[])[index], items, "assertions");
      if (!input.caption.includes(a.evidence_excerpt)) throw new GeminiOutputError("evidence_mismatch", "evidence_excerpt");
      if (!a.evidence_excerpt.includes(a.subject_text)) throw new GeminiOutputError("evidence_mismatch", "subject_text");
      if (a.object_text && !a.evidence_excerpt.includes(a.object_text)) throw new GeminiOutputError("evidence_mismatch", "object_text");
    }
    return parsed;
  });
  if (!assertions.length) return { ...decision, assertions, event_candidates: [] };

  // Preserve assertion indexes without forwarding model-authored predicates.
  const quotes = assertions.map(({ evidence_excerpt, subject_text, object_text, modality }) =>
    ({ evidence_excerpt, subject_text, object_text, modality }));
  return generate("events", GEMINI_EVENTS_SYSTEM, { input, assertions: quotes }, GEMINI_EVENTS_SCHEMA, value => {
    const { event_candidates } = stageObject(value, GEMINI_EVENTS_SCHEMA);
    const parsed = parseRawPostAnalysis({ ...decision, assertions, event_candidates });
    const items = GEMINI_EVENTS_SCHEMA.properties.event_candidates.items;
    for (const candidate of event_candidates as unknown[]) {
      const row = stageObject(candidate, items, "event_candidates");
      if (row.transfer_fee !== null) stageObject(row.transfer_fee, items.properties.transfer_fee, "transfer_fee");
    }
    checkFeeEvidence(parsed);
    return parsed;
  });
}

import type { RawPostAIInput, RawPostAnalysis } from "../news/types";
import { NewsTypeError, parseDecision, parseAssertions, parseRawPostAnalysis } from "../news/validation";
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

function stageObject(value: unknown, schema: { properties: object }) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new NewsTypeError();
  if (Object.keys(value).some(key => !Object.hasOwn(schema.properties, key))) throw new GeminiOutputError("business_rule");
  return value as Record<string, unknown>;
}

// A decision is not a complete analysis. Only terminal decisions can skip extraction.
export async function analyzeGeminiPost(input: RawPostAIInput, generate: Generate): Promise<RawPostAnalysis> {
  const decision = await generate("analysis", GEMINI_ANALYSIS_SYSTEM, input, GEMINI_ANALYSIS_SCHEMA,
    value => parseDecision(stageObject(value, GEMINI_ANALYSIS_SCHEMA)));
  if (decision.decision !== "keep") return { ...decision, assertions: [], event_candidates: [] };

  const assertions = await generate("assertions", GEMINI_ASSERTIONS_SYSTEM, input, GEMINI_ASSERTIONS_SCHEMA, value => {
    const row = stageObject(value, GEMINI_ASSERTIONS_SCHEMA);
    const parsed = parseAssertions(row.assertions, "gemini");
    if (parsed.some(a => !input.caption.includes(a.evidence_excerpt) ||
        !a.evidence_excerpt.includes(a.subject_text) || (a.object_text && !a.evidence_excerpt.includes(a.object_text)))) {
      throw new GeminiOutputError("evidence_mismatch");
    }
    return parsed;
  });
  if (!assertions.length) return { ...decision, assertions, event_candidates: [] };

  // Preserve assertion indexes without forwarding model-authored predicates.
  const quotes = assertions.map(({ evidence_excerpt, subject_text, object_text, modality }) =>
    ({ evidence_excerpt, subject_text, object_text, modality }));
  return generate("events", GEMINI_EVENTS_SYSTEM, { input, assertions: quotes }, GEMINI_EVENTS_SCHEMA, value => {
    const { event_candidates } = stageObject(value, GEMINI_EVENTS_SCHEMA);
    return parseRawPostAnalysis({ ...decision, assertions, event_candidates });
  });
}

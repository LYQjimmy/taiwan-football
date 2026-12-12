import "server-only";

import type {
  AIProvider,
  AIUsage,
  ArticleProposal,
  RawPostAIInput,
  RawPostAnalysis,
} from "../news/types";
import { parseArticleProposal, parseRawPostAnalysis } from "../news/validation";
import {
  GEMINI_ANALYSIS_SCHEMA,
  GEMINI_ANALYSIS_SYSTEM,
  GEMINI_ARTICLE_SCHEMA,
  articleInput,
  GEMINI_ARTICLE_SYSTEM,
  GEMINI_MINIMAL_SCHEMA,
  GEMINI_MINIMAL_SYSTEM,
  GEMINI_NEWS_MODEL,
} from "./gemini-contract";
import {
  classifyGeminiHttpError,
  persistedGeminiError,
  safeGoogleCode,
  safeGoogleStatus,
  type GeminiErrorClass,
  type GeminiErrorMetadata,
} from "./gemini-error";

const GEMINI_API_ORIGIN = "https://generativelanguage.googleapis.com";
const REQUEST_TIMEOUT_MS = 20_000;
export { GEMINI_NEWS_MODEL } from "./gemini-contract";

type GeminiEnvironment = { GEMINI_API_KEY?: unknown };

export class GeminiConfigurationError extends Error {
  constructor() {
    super("Gemini runtime configuration is unavailable");
    this.name = "GeminiConfigurationError";
  }
}

export class AIProviderError extends Error {
  readonly errorClass: GeminiErrorClass;
  readonly retryable: boolean;
  readonly metadata: GeminiErrorMetadata;

  constructor(errorClass: GeminiErrorClass, retryable: boolean, metadata: Partial<GeminiErrorMetadata> = {}) {
    super(`AI provider ${errorClass}`);
    this.name = "AIProviderError";
    this.errorClass = errorClass;
    this.retryable = retryable;
    this.metadata = {
      httpStatus: metadata.httpStatus ?? null,
      googleCode: metadata.googleCode ?? null,
      googleStatus: metadata.googleStatus ?? null,
    };
  }

  persistedClass(): string {
    return persistedGeminiError(this.errorClass, this.metadata);
  }
}

async function runtimeEnvironment(): Promise<GeminiEnvironment> {
  try {
    const { env } = await import("cloudflare:workers");
    return env as GeminiEnvironment;
  } catch {
    return process.env as GeminiEnvironment;
  }
}

async function apiKey(): Promise<string> {
  const value = (await runtimeEnvironment()).GEMINI_API_KEY;
  if (typeof value !== "string" || !value.trim()) throw new GeminiConfigurationError();
  return value.trim();
}

function minimalResult(value: unknown): { ok: true } {
  if (!value || typeof value !== "object" || (value as Record<string, unknown>).ok !== true) {
    throw new Error("schema_invalid");
  }
  return { ok: true };
}

function usage(payload: Record<string, unknown>): AIUsage {
  const value = payload.usageMetadata;
  if (!value || typeof value !== "object") return { inputTokens: null, outputTokens: null };
  const row = value as Record<string, unknown>;
  return {
    inputTokens: typeof row.promptTokenCount === "number" ? row.promptTokenCount : null,
    outputTokens: typeof row.candidatesTokenCount === "number" ? row.candidatesTokenCount : null,
  };
}

function responseText(payload: Record<string, unknown>): string {
  const candidates = payload.candidates;
  if (!Array.isArray(candidates) || !candidates[0] || typeof candidates[0] !== "object") throw new AIProviderError("schema_invalid", false);
  const content = (candidates[0] as Record<string, unknown>).content;
  if (!content || typeof content !== "object") throw new AIProviderError("schema_invalid", false);
  const parts = (content as Record<string, unknown>).parts;
  if (!Array.isArray(parts)) throw new AIProviderError("schema_invalid", false);
  const text = parts.flatMap((part) => {
    if (!part || typeof part !== "object") return [];
    const value = (part as Record<string, unknown>).text;
    return typeof value === "string" ? [value] : [];
  }).join("");
  if (!text) throw new AIProviderError("schema_invalid", false);
  return text;
}

async function generate<T>(systemInstruction: string, input: unknown, schema: unknown, parse: (value: unknown) => T): Promise<{ value: T; usage: AIUsage }> {
  const key = await apiKey();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(
      `${GEMINI_API_ORIGIN}/v1beta/models/${encodeURIComponent(GEMINI_NEWS_MODEL)}:generateContent`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: JSON.stringify(input) }] }],
          generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema },
        }),
        redirect: "error",
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      let googleCode: number | null = null;
      let googleStatus: string | null = null;
      try {
        const body = await response.json() as Record<string, unknown>;
        const googleError = body.error;
        if (googleError && typeof googleError === "object") {
          googleCode = safeGoogleCode((googleError as Record<string, unknown>).code);
          googleStatus = safeGoogleStatus((googleError as Record<string, unknown>).status);
        }
      } catch {
        // Error response text is intentionally neither retained nor logged.
      }
      const classified = classifyGeminiHttpError(response.status, response.headers.get("x-ratelimit-reason"));
      if (response.status === 429) {
        throw new AIProviderError(classified.errorClass, classified.retryable, {
          httpStatus: response.status, googleCode, googleStatus,
        });
      }
      throw new AIProviderError(classified.errorClass, classified.retryable, {
        httpStatus: response.status, googleCode, googleStatus,
      });
    }
    const payload = (await response.json()) as Record<string, unknown>;
    try {
      return { value: parse(JSON.parse(responseText(payload))), usage: usage(payload) };
    } catch (error) {
      if (error instanceof AIProviderError) throw error;
      throw new AIProviderError("schema_invalid", false);
    }
  } catch (error) {
    if (error instanceof GeminiConfigurationError || error instanceof AIProviderError) throw error;
    if (controller.signal.aborted) throw new AIProviderError("timeout", true);
    throw new AIProviderError("network", true);
  } finally {
    clearTimeout(timeout);
  }
}

export async function runGeminiMinimalTest(): Promise<{ ok: true; model: string; usage: AIUsage }> {
  const result = await generate(
    GEMINI_MINIMAL_SYSTEM,
    { test: "ok" },
    GEMINI_MINIMAL_SCHEMA,
    minimalResult,
  );
  return { ok: true, model: GEMINI_NEWS_MODEL, usage: result.usage };
}

export class GeminiProvider implements AIProvider {
  readonly provider = "gemini";
  readonly model = GEMINI_NEWS_MODEL;

  analyzeRawPost(input: RawPostAIInput): Promise<{ value: RawPostAnalysis; usage: AIUsage }> {
    return generate(GEMINI_ANALYSIS_SYSTEM, input, GEMINI_ANALYSIS_SCHEMA, parseRawPostAnalysis);
  }

  writeArticle(input: Parameters<AIProvider["writeArticle"]>[0]): Promise<{ value: ArticleProposal; usage: AIUsage }> {
    return generate(GEMINI_ARTICLE_SYSTEM, articleInput(input.assertions), GEMINI_ARTICLE_SCHEMA, parseArticleProposal);
  }
}

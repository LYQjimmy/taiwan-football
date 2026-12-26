import "server-only";
import { unsafeNewsData } from "../news/rules";

import type {
  AIProvider,
  AIUsage,
  ArticleProposal,
  RawPostAIInput,
  RawPostAnalysis,
} from "../news/types";
import { parseArticleProposal } from "../news/validation";
import { analyzeGeminiPost } from "./gemini-analysis";
import {
  GEMINI_ARTICLE_SCHEMA,
  articleInput,
  GeminiOutputError,
  addUsage,
  readGeminiOutput,
  minimalResult,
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
  readonly usage: AIUsage = { inputTokens: null, outputTokens: null };

  constructor(errorClass: GeminiErrorClass, retryable: boolean, metadata: Partial<GeminiErrorMetadata> = {}) {
    super(`AI provider ${errorClass}`);
    this.name = "AIProviderError";
    this.errorClass = errorClass;
    this.retryable = retryable;
    this.metadata = {
      httpStatus: metadata.httpStatus ?? null,
      googleCode: metadata.googleCode ?? null,
      googleStatus: metadata.googleStatus ?? null,
      ...(metadata.outputField ? { outputField: metadata.outputField } : {}),
      ...(metadata.outputFailure ? { outputFailure: metadata.outputFailure } : {}),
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

async function generate<T>(systemInstruction: string, input: unknown, schema: unknown, parse: (value: unknown) => T,
  beforeSend: (() => Promise<void>) | null, total: AIUsage = { inputTokens: null, outputTokens: null }): Promise<{ value: T; usage: AIUsage }> {
  if (unsafeNewsData(input)) throw new AIProviderError("schema_invalid", false);
  const key = await apiKey();
  if (beforeSend !== null) await beforeSend();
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
        // workerd supports manual on the pinned compatibility date. Reject all 3xx below.
        redirect: "manual",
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
    try {
      return await readGeminiOutput(response, parse, total);
    } catch (error) {
      if (!(error instanceof GeminiOutputError)) {
        const timeout = controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
        throw new AIProviderError(timeout ? "timeout" : "network", true, {
          httpStatus: response.status, outputFailure: "response_read",
        });
      }
      throw new AIProviderError("schema_invalid", false, { httpStatus: response.status, outputFailure: error.reason, outputField: error.field });
    }
  } catch (error) {
    if (error instanceof GeminiConfigurationError) throw error;
    const failure = error instanceof AIProviderError ? error :
      new AIProviderError(controller.signal.aborted ? "timeout" : "network", true);
    addUsage(failure.usage, total);
    throw failure;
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
    null, // Standalone configuration check, with no source or task data.
  );
  return { ok: true, model: GEMINI_NEWS_MODEL, usage: result.usage };
}

export class GeminiProvider implements AIProvider {
  constructor(private readonly budget?: {
    reserve: () => Promise<void>;
    stop: (error: AIProviderError) => Promise<void>;
  }) {}

  private async dispatch<T>(beforeSend: () => Promise<void>, send: (check: () => Promise<void>) => Promise<T>) {
    const budget = this.budget;
    if (!budget) return send(beforeSend);
    return send(async () => {
      await budget.reserve();
      await beforeSend(); // Keep task and grant validation immediately before fetch.
    }).catch(async error => {
      if (error instanceof AIProviderError && [401,403,429].includes(error.metadata.httpStatus ?? 0))
        await budget.stop(error);
      throw error;
    });
  }

  readonly provider = "gemini";
  readonly model = GEMINI_NEWS_MODEL;

  async analyzeRawPost(input: RawPostAIInput, beforeSend: () => Promise<void>): Promise<{ value: RawPostAnalysis; usage: AIUsage }> {
    const usage: AIUsage = { inputTokens: null, outputTokens: null };
    const value = await analyzeGeminiPost(input, async (_stage, system, data, schema, parse) => {
      const result = await this.dispatch(beforeSend, check => generate(system, data, schema, parse, check, usage));
      return result.value;
    });
    return { value, usage };
  }

  writeArticle(input: Parameters<AIProvider["writeArticle"]>[0], beforeSend: () => Promise<void>): Promise<{ value: ArticleProposal; usage: AIUsage }> {
    return this.dispatch(beforeSend, check => generate(GEMINI_ARTICLE_SYSTEM, articleInput(input.assertions), GEMINI_ARTICLE_SCHEMA, parseArticleProposal, check));
  }
}

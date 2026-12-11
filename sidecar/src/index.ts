import {
  GEMINI_ANALYSIS_SCHEMA,
  GEMINI_ANALYSIS_SYSTEM,
  GEMINI_ASSERTIONS_SCHEMA,
  GEMINI_ASSERTIONS_SYSTEM,
  GEMINI_ARTICLE_SCHEMA,
  GEMINI_ARTICLE_SYSTEM,
  GEMINI_EVENTS_SCHEMA,
  GEMINI_EVENTS_SYSTEM,
  GEMINI_MINIMAL_SCHEMA,
  GEMINI_MINIMAL_SYSTEM,
  GEMINI_NEWS_MODEL,
} from "../../lib/ai/gemini-contract";
import { classifyGeminiHttpError, safeGoogleCode, safeGoogleStatus, type GeminiErrorClass } from "../../lib/ai/gemini-error";
import { enforceAnalysisInvariants } from "../../lib/news/rules";
import type { AIUsage, AssertionForArticle, RawPostAnalysis, RawPostAIInput } from "../../lib/news/types";
import { parseArticleProposal, parseRawPostAnalysis } from "../../lib/news/validation";

const META_ORIGIN = "https://graph.facebook.com";
const GEMINI_ORIGIN = "https://generativelanguage.googleapis.com";
const SOURCES = ["fabriziorom", "433"] as const;
const META_TIMEOUT_MS = 8_000;
const GEMINI_TIMEOUT_MS = 20_000;
const SITES_TIMEOUT_MS = 45_000;

type Source = (typeof SOURCES)[number];
type Env = {
  SITES_INTERNAL_BASE_URL: string;
  META_PAGE_ACCESS_TOKEN: string;
  META_IG_BUSINESS_ACCOUNT_ID: string;
  META_GRAPH_VERSION: string;
  GEMINI_API_KEY: string;
  NEWS_SIDECAR_TOKEN: string;
};
type SafeError = {
  error_class: GeminiErrorClass;
  retryable: boolean;
  http_status: number | null;
  google_code: number | null;
  google_status: string | null;
};
type SourceState = {
  source: Source;
  watermark_post_id: string | null;
  watermark_published_at: string | null;
  next_cursor: string | null;
  possible_gap: boolean;
};
type StateResponse = {
  status: "ok";
  lease_token: string;
  sources: SourceState[];
  ai_probe_required: boolean;
};
type InstagramPost = { id: string; caption: string | null; media_type: string; permalink: string; timestamp: string };
type MetaPage = { posts: InstagramPost[]; nextCursor: string | null };
type PreparedTask = { run_id: string; revision_id: string; source: Source; source_post_timestamp: string; caption: string };
type ScheduledController = { scheduledTime?: number; cron?: string };
type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };
type CycleSourceStatus = {
  source: Source;
  success: boolean;
  error_class: string | null;
  http_status: number | null;
  provider_code: number | null;
};
type CycleProcessingStatus = {
  status: "completed" | "retryable" | "needs_review";
  stage: "probe" | "analysis" | "assertions" | "events" | "article" | null;
  error_class: GeminiErrorClass | null;
  retryable: boolean;
  http_status: number | null;
  google_code: number | null;
  google_status: string | null;
};
type CycleResult = {
  busy: boolean;
  observed: number;
  tasks: number;
  succeeded: number;
  sources: CycleSourceStatus[];
  ai_probe: CycleProcessingStatus | null;
  processing: CycleProcessingStatus[];
};
class UpstreamFailure extends Error {
  constructor(readonly safe: SafeError) { super(safe.error_class); }
}
class RequestTimeout extends Error {}

function safeCycleError(error: unknown): { error_class: string; retryable: boolean; http_status: number | null } {
  if (error instanceof UpstreamFailure) {
    return { error_class: error.safe.error_class, retryable: error.safe.retryable, http_status: error.safe.http_status };
  }
  const message = error instanceof Error ? error.message : "unknown";
  const httpMatch = /^(sites_(?:state|prepare|results))_http_(\d{3})$/.exec(message);
  if (httpMatch) {
    const status = Number(httpMatch[2]);
    return { error_class: httpMatch[1], retryable: status === 429 || status >= 500, http_status: status };
  }
  const allowed = new Set([
    "configuration_sites_url", "configuration_sidecar_token", "configuration_meta_version",
    "configuration_meta_account", "configuration_meta_token", "configuration_gemini_key",
    "sites_network", "sites_schema", "sites_state_schema", "sites_prepare_schema",
  ]);
  return { error_class: allowed.has(message) ? message : "unknown", retryable: message === "sites_network", http_status: null };
}

function required(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`configuration_${name}`);
  return value.trim();
}

function baseUrl(env: Env): URL {
  const url = new URL(required(env.SITES_INTERNAL_BASE_URL, "sites_url"));
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !url.hostname.endsWith(".chatgpt.site")) throw new Error("configuration_sites_url");
  url.pathname = "/";
  return url;
}

function graphVersion(env: Env): string {
  const value = required(env.META_GRAPH_VERSION, "meta_version");
  const normalized = value.startsWith("v") ? value : `v${value}`;
  if (!/^v\d+\.\d+$/.test(normalized)) throw new Error("configuration_meta_version");
  return normalized;
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit, timeoutMs: number, fetcher: typeof fetch): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetcher(input, { ...init, signal: controller.signal }); }
  catch (error) { if (controller.signal.aborted) throw new RequestTimeout(); throw error; }
  finally { clearTimeout(timeout); }
}

async function sitesJson(path: string, env: Env, fetcher: typeof fetch, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
  let response: Response;
  try {
    response = await fetchWithTimeout(new URL(path, baseUrl(env)), {
      ...init,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${required(env.NEWS_SIDECAR_TOKEN, "sidecar_token")}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      redirect: "manual",
    }, SITES_TIMEOUT_MS, fetcher);
  } catch {
    throw new Error("sites_network");
  }
  if (response.status >= 300 && response.status < 400) return { status: response.status, body: null };
  let body: unknown = null;
  try { body = await response.json(); } catch { throw new Error("sites_schema"); }
  return { status: response.status, body };
}

async function metaError(response: Response): Promise<SafeError> {
  let providerCode: number | null = null;
  try {
    const payload = await response.json() as Record<string, unknown>;
    const error = payload.error;
    if (error && typeof error === "object") providerCode = safeGoogleCode((error as Record<string, unknown>).code);
  } catch { /* Meta error body text is deliberately discarded. */ }
  return {
    error_class: response.status >= 500 ? "upstream_5xx" : "http_error",
    retryable: response.status === 429 || response.status >= 500,
    http_status: response.status,
    google_code: providerCode,
    google_status: null,
  };
}

function parseMetaPage(payload: unknown): MetaPage {
  const discovery = payload && typeof payload === "object" ? (payload as Record<string, unknown>).business_discovery : null;
  const media = discovery && typeof discovery === "object" ? (discovery as Record<string, unknown>).media : null;
  const data = media && typeof media === "object" ? (media as Record<string, unknown>).data : null;
  if (!Array.isArray(data)) throw new UpstreamFailure({ error_class: "schema_invalid", retryable: true, http_status: null, google_code: null, google_status: null });
  const posts = data.flatMap((item): InstagramPost[] => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.media_type !== "string" || typeof row.permalink !== "string" || typeof row.timestamp !== "string" || Number.isNaN(Date.parse(row.timestamp))) return [];
    try {
      const url = new URL(row.permalink);
      if (url.protocol !== "https:" || !(url.hostname === "instagram.com" || url.hostname.endsWith(".instagram.com"))) return [];
    } catch { return []; }
    return [{ id: row.id, caption: typeof row.caption === "string" ? row.caption : null, media_type: row.media_type, permalink: row.permalink, timestamp: new Date(row.timestamp).toISOString() }];
  });
  const paging = media && typeof media === "object" ? (media as Record<string, unknown>).paging : null;
  const cursors = paging && typeof paging === "object" ? (paging as Record<string, unknown>).cursors : null;
  const after = cursors && typeof cursors === "object" ? (cursors as Record<string, unknown>).after : null;
  return { posts, nextCursor: typeof after === "string" && after ? after : null };
}

async function metaPage(source: Source, after: string | null, env: Env, fetcher: typeof fetch): Promise<MetaPage> {
  const cursor = after && /^[A-Za-z0-9_-]{1,2000}$/.test(after) ? after : null;
  if (after && !cursor) throw new UpstreamFailure({ error_class: "schema_invalid", retryable: false, http_status: null, google_code: null, google_status: null });
  const fields = `business_discovery.username(${source}){media.limit(12)${cursor ? `.after(${cursor})` : ""}{id,caption,media_type,permalink,timestamp}}`;
  const url = new URL(`/${graphVersion(env)}/${required(env.META_IG_BUSINESS_ACCOUNT_ID, "meta_account")}`, META_ORIGIN);
  url.searchParams.set("fields", fields);
  let response: Response;
  try {
    response = await fetchWithTimeout(url, { method: "GET", headers: { accept: "application/json", authorization: `Bearer ${required(env.META_PAGE_ACCESS_TOKEN, "meta_token")}` }, redirect: "manual" }, META_TIMEOUT_MS, fetcher);
  } catch (error) {
    throw new UpstreamFailure({ error_class: error instanceof RequestTimeout ? "timeout" : "network", retryable: true, http_status: null, google_code: null, google_status: null });
  }
  if (!response.ok) throw new UpstreamFailure(await metaError(response));
  try { return parseMetaPage(await response.json()); }
  catch (error) { if (error instanceof UpstreamFailure) throw error; throw new UpstreamFailure({ error_class: "schema_invalid", retryable: true, http_status: response.status, google_code: null, google_status: null }); }
}

function metaClass(error: unknown): string {
  if (!(error instanceof UpstreamFailure)) return "meta_network";
  if (error.safe.error_class === "network") return "meta_network";
  if (error.safe.error_class === "timeout") return "meta_timeout";
  if (error.safe.error_class === "schema_invalid") return "meta_schema";
  return (error.safe.http_status ?? 0) >= 500 ? "meta_http_5xx" : "meta_http_4xx";
}

async function fetchSource(state: SourceState, env: Env, fetcher: typeof fetch) {
  let head: MetaPage;
  try { head = await metaPage(state.source, null, env, fetcher); }
  catch (error) {
    const safe = error instanceof UpstreamFailure ? error.safe : null;
    return { source: state.source, success: false, posts: [], next_cursor: null, possible_gap: true, error_class: metaClass(error), http_status: safe?.http_status ?? null, provider_code: safe?.google_code ?? null };
  }
  const posts = [...head.posts];
  const watermarkFound = Boolean(state.watermark_post_id && posts.some((post) => post.id === state.watermark_post_id));
  const continuation = state.possible_gap && state.next_cursor
    ? state.next_cursor
    : state.watermark_post_id && !watermarkFound
      ? head.nextCursor
      : !state.watermark_post_id
        ? head.nextCursor
        : null;
  if (continuation) {
    try {
      const page = await metaPage(state.source, continuation, env, fetcher);
      const seen = new Set(posts.map((post) => post.id));
      posts.push(...page.posts.filter((post) => !seen.has(post.id)));
      return { source: state.source, success: true, posts, next_cursor: page.nextCursor, possible_gap: Boolean(page.nextCursor), error_class: null, http_status: null, provider_code: null };
    } catch (error) {
      const safe = error instanceof UpstreamFailure ? error.safe : null;
      return { source: state.source, success: false, posts, next_cursor: null, possible_gap: true, error_class: metaClass(error), http_status: safe?.http_status ?? null, provider_code: safe?.google_code ?? null };
    }
  }
  return { source: state.source, success: true, posts, next_cursor: null, possible_gap: false, error_class: null, http_status: null, provider_code: null };
}

function responseText(payload: Record<string, unknown>): string {
  const candidates = payload.candidates;
  if (!Array.isArray(candidates) || !candidates[0] || typeof candidates[0] !== "object") throw new UpstreamFailure({ error_class: "schema_invalid", retryable: false, http_status: null, google_code: null, google_status: null });
  const content = (candidates[0] as Record<string, unknown>).content;
  const parts = content && typeof content === "object" ? (content as Record<string, unknown>).parts : null;
  if (!Array.isArray(parts)) throw new UpstreamFailure({ error_class: "schema_invalid", retryable: false, http_status: null, google_code: null, google_status: null });
  const text = parts.flatMap((part) => part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string" ? [(part as Record<string, unknown>).text as string] : []).join("");
  if (!text) throw new UpstreamFailure({ error_class: "schema_invalid", retryable: false, http_status: null, google_code: null, google_status: null });
  return text;
}

function geminiUsage(payload: Record<string, unknown>): AIUsage {
  const metadata = payload.usageMetadata;
  const row = metadata && typeof metadata === "object" ? metadata as Record<string, unknown> : {};
  return { inputTokens: typeof row.promptTokenCount === "number" ? row.promptTokenCount : null, outputTokens: typeof row.candidatesTokenCount === "number" ? row.candidatesTokenCount : null };
}

async function gemini<T>(systemInstruction: string, input: unknown, schema: unknown, parse: (value: unknown) => T, env: Env, fetcher: typeof fetch): Promise<{ value: T; usage: AIUsage }> {
  let response: Response;
  try {
    response = await fetchWithTimeout(`${GEMINI_ORIGIN}/v1beta/models/${encodeURIComponent(GEMINI_NEWS_MODEL)}:generateContent`, {
      method: "POST", redirect: "manual",
      headers: { "content-type": "application/json", "x-goog-api-key": required(env.GEMINI_API_KEY, "gemini_key") },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: "user", parts: [{ text: JSON.stringify(input) }] }],
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema },
      }),
    }, GEMINI_TIMEOUT_MS, fetcher);
  } catch (error) {
    throw new UpstreamFailure({ error_class: error instanceof RequestTimeout ? "timeout" : "network", retryable: true, http_status: null, google_code: null, google_status: null });
  }
  if (!response.ok) {
    let googleCode: number | null = null;
    let googleStatus: string | null = null;
    try {
      const payload = await response.json() as Record<string, unknown>;
      const error = payload.error;
      if (error && typeof error === "object") {
        googleCode = safeGoogleCode((error as Record<string, unknown>).code);
        googleStatus = safeGoogleStatus((error as Record<string, unknown>).status);
      }
    } catch { /* Error body text is deliberately discarded. */ }
    const classified = classifyGeminiHttpError(response.status, response.headers.get("x-ratelimit-reason"));
    throw new UpstreamFailure({ error_class: classified.errorClass, retryable: classified.retryable, http_status: response.status, google_code: googleCode, google_status: googleStatus });
  }
  try {
    const payload = await response.json() as Record<string, unknown>;
    return { value: parse(JSON.parse(responseText(payload))), usage: geminiUsage(payload) };
  } catch (error) {
    if (error instanceof UpstreamFailure) throw error;
    throw new UpstreamFailure({ error_class: "schema_invalid", retryable: false, http_status: response.status, google_code: null, google_status: null });
  }
}

function minimal(value: unknown): { ok: true } {
  if (!value || typeof value !== "object" || (value as Record<string, unknown>).ok !== true) throw new Error("schema_invalid");
  return { ok: true };
}

async function processTask(task: PreparedTask, env: Env, fetcher: typeof fetch) {
  let verifiedAnalysis: RawPostAnalysis | null = null;
  let stage: Exclude<CycleProcessingStatus["stage"], "probe" | null> = "analysis";
  try {
    const input: RawPostAIInput = { source: task.source, source_post_timestamp: task.source_post_timestamp, caption: task.caption };
    const analyzed = await gemini(GEMINI_ANALYSIS_SYSTEM, input, GEMINI_ANALYSIS_SCHEMA, (value) => {
      if (!value || typeof value !== "object") throw new Error("schema_invalid");
      return parseRawPostAnalysis({ ...(value as Record<string, unknown>), assertions: [], event_candidates: [] });
    }, env, fetcher);
    let combined = analyzed.value;
    if (combined.decision === "keep") {
      stage = "assertions";
      const assertions = await gemini(GEMINI_ASSERTIONS_SYSTEM, input, GEMINI_ASSERTIONS_SCHEMA, (value) => {
        if (!value || typeof value !== "object") throw new Error("schema_invalid");
        const row = value as Record<string, unknown>;
        const normalized = Array.isArray(row.assertions) ? row.assertions.map((item) => {
          if (!item || typeof item !== "object") return item;
          const assertion = item as Record<string, unknown>;
          return { ...assertion, object_text: assertion.object_text === "" ? null : assertion.object_text };
        }) : row.assertions;
        return parseRawPostAnalysis({ decision: "keep", reason_codes: [], assertions: normalized, event_candidates: [] }).assertions;
      }, env, fetcher);
      combined = { ...combined, assertions: assertions.value };
    }
    if (combined.decision === "keep" && combined.assertions.length > 0) {
      stage = "events";
      const events = await gemini(GEMINI_EVENTS_SYSTEM, { input, assertions: combined.assertions }, GEMINI_EVENTS_SCHEMA, (value) => {
        if (!value || typeof value !== "object") throw new Error("schema_invalid");
        return parseRawPostAnalysis({ decision: "keep", reason_codes: [], assertions: combined.assertions, ...(value as Record<string, unknown>) }).event_candidates;
      }, env, fetcher);
      combined = { ...combined, event_candidates: events.value };
    }
    const enforced = enforceAnalysisInvariants(input, combined);
    verifiedAnalysis = enforced;
    const articles = [];
    if (enforced.decision === "keep" && enforced.assertions.length > 0) {
      for (let eventIndex = 0; eventIndex < enforced.event_candidates.length; eventIndex += 1) {
        stage = "article";
        const assertions: AssertionForArticle[] = enforced.assertions.map((assertion, index) => ({
          assertion_id: `assertion_${index}`, source: task.source, subject_text: assertion.subject_text,
          predicate: assertion.predicate, object_text: assertion.object_text, modality: assertion.modality,
          evidence_excerpt: assertion.evidence_excerpt,
        }));
        const article = await gemini(GEMINI_ARTICLE_SYSTEM, { event: enforced.event_candidates[eventIndex], assertions }, GEMINI_ARTICLE_SCHEMA, parseArticleProposal, env, fetcher);
        const indexes = article.value.used_assertion_ids.map((id) => /^assertion_(\d+)$/.exec(id)).map((match) => match ? Number(match[1]) : -1);
        if (!indexes.length || indexes.some((index) => index < 0 || index >= assertions.length)) throw new UpstreamFailure({ error_class: "schema_invalid", retryable: false, http_status: null, google_code: null, google_status: null });
        articles.push({ event_index: eventIndex, title: article.value.title, summary: article.value.summary, used_assertion_indexes: indexes, usage: article.usage });
      }
    }
    return { run_id: task.run_id, revision_id: task.revision_id, analysis: enforced, articles, usage: analyzed.usage, error: null, diagnostic_stage: null };
  } catch (error) {
    const safe = error instanceof UpstreamFailure ? error.safe : { error_class: "schema_invalid" as const, retryable: false, http_status: null, google_code: null, google_status: null };
    return { run_id: task.run_id, revision_id: task.revision_id, analysis: verifiedAnalysis, articles: [], usage: { inputTokens: null, outputTokens: null }, error: safe, diagnostic_stage: stage };
  }
}

function processingStatus(error: SafeError | null, stage: CycleProcessingStatus["stage"]): CycleProcessingStatus {
  return error
    ? {
        status: error.retryable ? "retryable" : "needs_review",
        stage,
        error_class: error.error_class,
        retryable: error.retryable,
        http_status: error.http_status,
        google_code: error.google_code,
        google_status: error.google_status,
      }
    : {
        status: "completed",
        stage: null,
        error_class: null,
        retryable: false,
        http_status: null,
        google_code: null,
        google_status: null,
      };
}

export async function runScheduledCycle(env: Env, fetcher: typeof fetch = fetch): Promise<CycleResult> {
  const stateResponse = await sitesJson("/api/internal/news-sidecar/state", env, fetcher, { method: "GET" });
  if (stateResponse.status === 409) return { busy: true, observed: 0, tasks: 0, succeeded: 0, sources: [], ai_probe: null, processing: [] };
  if (stateResponse.status !== 200) throw new Error(`sites_state_http_${stateResponse.status}`);
  const state = stateResponse.body as StateResponse;
  if (!state || state.status !== "ok" || typeof state.lease_token !== "string" || !Array.isArray(state.sources) || state.sources.length !== 2) throw new Error("sites_state_schema");
  const sourceResults = [];
  for (const source of SOURCES) {
    const sourceState = state.sources.find((item) => item.source === source);
    if (!sourceState) throw new Error("sites_state_schema");
    sourceResults.push(await fetchSource(sourceState, env, fetcher));
  }
  const preparedResponse = await sitesJson("/api/internal/news-sidecar/ingest", env, fetcher, {
    method: "POST", body: JSON.stringify({
      action: "prepare",
      lease_token: state.lease_token,
      sources: sourceResults.map(({ source, success, posts, next_cursor, possible_gap, error_class }) => ({ source, success, posts, next_cursor, possible_gap, error_class })),
    }),
  });
  if (preparedResponse.status !== 200) throw new Error(`sites_prepare_http_${preparedResponse.status}`);
  const prepared = (preparedResponse.body as { result?: { tasks?: PreparedTask[]; observed_posts?: number } }).result;
  if (!prepared || !Array.isArray(prepared.tasks) || prepared.tasks.length > 1) throw new Error("sites_prepare_schema");
  let probe: { ok: boolean; error: SafeError | null } | null = null;
  if (state.ai_probe_required) {
    try {
      await gemini(GEMINI_MINIMAL_SYSTEM, { test: "ok" }, GEMINI_MINIMAL_SCHEMA, minimal, env, fetcher);
      probe = { ok: true, error: null };
    } catch (error) {
      probe = { ok: false, error: error instanceof UpstreamFailure ? error.safe : { error_class: "schema_invalid", retryable: false, http_status: null, google_code: null, google_status: null } };
    }
  }
  const results = [];
  for (const task of prepared.tasks) {
    if (probe && !probe.ok) results.push({ run_id: task.run_id, revision_id: task.revision_id, analysis: null, articles: [], usage: { inputTokens: null, outputTokens: null }, error: probe.error, diagnostic_stage: "probe" as const });
    else results.push(await processTask(task, env, fetcher));
  }
  const finished = await sitesJson("/api/internal/news-sidecar/ingest", env, fetcher, {
    method: "POST", body: JSON.stringify({
      action: "results",
      lease_token: state.lease_token,
      ai_probe: probe,
      results: results.map(({ diagnostic_stage: _diagnosticStage, ...result }) => result),
    }),
  });
  if (finished.status !== 200) throw new Error(`sites_results_http_${finished.status}`);
  const summary = (finished.body as { result?: { succeeded?: number } }).result;
  return {
    busy: false,
    observed: Number(prepared.observed_posts ?? 0),
    tasks: prepared.tasks.length,
    succeeded: Number(summary?.succeeded ?? 0),
    sources: sourceResults.map((source) => ({ source: source.source, success: source.success, error_class: source.error_class, http_status: source.http_status, provider_code: source.provider_code })),
    ai_probe: probe ? processingStatus(probe.error, probe.ok ? null : "probe") : null,
    processing: results.map((result) => processingStatus(result.error, result.diagnostic_stage)),
  };
}

const worker = {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduledCycle(env).then((result) => {
      console.log(JSON.stringify({ event: "news_sidecar_cycle", model: GEMINI_NEWS_MODEL, ...result }));
    }).catch((error) => {
      console.log(JSON.stringify({ event: "news_sidecar_cycle", status: "failed", failure: safeCycleError(error) }));
    }));
  },
};

export default worker;

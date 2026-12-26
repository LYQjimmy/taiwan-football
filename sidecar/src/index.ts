import { analyzeGeminiPost } from "../../lib/ai/gemini-analysis";
import {
  GEMINI_ARTICLE_SCHEMA,
  articleInput,
  GeminiOutputError,
  addUsage,
  readGeminiOutput,
  minimalResult,
  type OutputFailure,
  GEMINI_ARTICLE_SYSTEM,
  GEMINI_MINIMAL_SCHEMA,
  GEMINI_MINIMAL_SYSTEM,
  GEMINI_NEWS_MODEL,
} from "../../lib/ai/gemini-contract";
import { classifyGeminiHttpError, safeGoogleCode, safeGoogleStatus, type GeminiErrorClass } from "../../lib/ai/gemini-error";
import { conflictingRevisionBid, PublicationHold, supportedClaim } from "../../lib/news/article-evidence";
import { buildEventKey, enforceAnalysisInvariants, publicClub, unsafeNewsData } from "../../lib/news/rules";
import type { AIUsage, DraftEvidence, RawPostAnalysis, RawPostAIInput } from "../../lib/news/types";
import { parseArticleProposal, type NewsField } from "../../lib/news/validation";
import {
  NEWS_DUAL_PROTOCOL,
  NEWS_GRANT_REF_HEADER,
  NEWS_GRANT_UNTIL_HEADER,
  NEWS_PROTOCOL_HEADER,
  NEWS_SINGLE_SOURCE_PROTOCOL,
  singleSourcePolicy,
  type NewsProtocol,
  type SingleSourcePolicy,
} from "../../lib/news/single-source";

const META_ORIGIN = "https://graph.facebook.com";
const GEMINI_ORIGIN = "https://generativelanguage.googleapis.com";
const SOURCES = ["fabriziorom", "433"] as const;
const SOURCE_ORDER: Record<NewsProtocol, readonly Source[]> = {
  [NEWS_DUAL_PROTOCOL]: SOURCES,
  [NEWS_SINGLE_SOURCE_PROTOCOL]: ["433"],
};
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
  NEWS_SINGLE_SOURCE_MODE?: string;
  NEWS_SINGLE_SOURCE_GRANT_REF?: string;
  NEWS_SINGLE_SOURCE_GRANT_UNTIL?: string;
};
type CyclePolicy = { protocol: NewsProtocol; policy?: SingleSourcePolicy };
type SafeError = {
  error_class: GeminiErrorClass;
  retryable: boolean;
  http_status: number | null;
  google_code: number | null;
  google_status: string | null;
};
type SourceState = {
  fetch_id: string;
  source: Source;
  watermark_post_id: string | null;
  watermark_published_at: string | null;
  next_cursor: string | null;
  possible_gap: boolean;
};
type StateResponse = {
  protocol: number;
  status: "ok";
  lease_token: string;
  sources: SourceState[];
  ai_probe_required: boolean;
};
type InstagramPost = { id: string; caption: string | null; media_type: string; permalink: string; timestamp: string };
type MetaPage = { posts: InstagramPost[]; nextCursor: string | null };
type PreparedTask = { observation_id: string; observation_seq: number; content_hash: string; run_id: string; generation: string; revision_id: string; source: Source; source_post_timestamp: string; caption: string };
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
  output_failure?: OutputFailure | PublicationHold["reason"];
  output_field?: NewsField;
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
  constructor(readonly safe: SafeError, readonly output?: GeminiOutputError) { super(safe.error_class); }
}
class RequestTimeout extends Error {}

function safeCycleError(error: unknown): { error_class: string; retryable: boolean; http_status: number | null } {
  if (error instanceof DispatchDenied) return error.safe;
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
    "configuration_single_source",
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

function cyclePolicy(env: Env): CyclePolicy {
  const resolved = singleSourcePolicy(env);
  if (resolved.status === "invalid") throw new Error("configuration_single_source");
  if (resolved.status === "active") {
    return { protocol: NEWS_SINGLE_SOURCE_PROTOCOL, policy: resolved.policy };
  }
  return { protocol: NEWS_DUAL_PROTOCOL };
}

function sitesOptions(env: Env, init: RequestInit, cycle: CyclePolicy): RequestInit {
  const headers: Record<string, string> = {
    [NEWS_PROTOCOL_HEADER]: String(cycle.protocol),
    accept: "application/json",
    authorization: `Bearer ${required(env.NEWS_SIDECAR_TOKEN, "sidecar_token")}`,
  };
  if (cycle.policy) {
    headers[NEWS_GRANT_REF_HEADER] = cycle.policy.grantRef;
    headers[NEWS_GRANT_UNTIL_HEADER] = cycle.policy.grantUntil;
  }
  if (init.body) headers["content-type"] = "application/json";
  return { ...init, headers, redirect: "manual" };
}

async function sitesJson(path: string, env: Env, fetcher: typeof fetch, init: RequestInit, cycle: CyclePolicy): Promise<{ status: number; body: unknown }> {
  let response: Response;
  try {
    response = await fetchWithTimeout(new URL(path, baseUrl(env)), sitesOptions(env, init, cycle), SITES_TIMEOUT_MS, fetcher);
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
  if (posts.length!==data.length || data.some(row=>row.caption!=null && typeof row.caption!=="string") ||
      (after!=null && (typeof after!=="string" || !/^[A-Za-z0-9_-]{1,2000}$/.test(after))) ||
      (paging && typeof paging==="object" && "next" in paging && paging.next && !after))
    throw new UpstreamFailure({ error_class:"schema_invalid",retryable:true,http_status:null,google_code:null,google_status:null });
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

type AuthorizationFailure = {
  error_class: "sites_authorization_denied" | "sites_authorization_http" |
    "sites_authorization_invalid" | "sites_authorization_network";
  http_status: number | null;
  retryable: boolean;
};

class DispatchDenied extends Error {
  constructor(readonly safe: AuthorizationFailure) { super("sites_authorization_failed"); }
}

// Never retry this dispatch. A transient failure only permits a later cycle
// to obtain fresh authorization. Never retain response data or exception text.
async function authorize(env: Env, fetcher: typeof fetch, lease: string, stage: string, scope: object, cycle: CyclePolicy) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SITES_TIMEOUT_MS);
  let status: number | null = null;
  try {
    const response = await fetcher(new URL("/api/internal/news-sidecar/ingest", baseUrl(env)), sitesOptions(env, {
      method: "POST", signal: controller.signal,
      body: JSON.stringify({ protocol: cycle.protocol, action: "authorize", lease_token: lease, stage, ...scope }),
    }, cycle));
    status = response.status;
    if (status !== 200) {
      throw new DispatchDenied({
        error_class: [401, 403, 409].includes(status) ? "sites_authorization_denied" : "sites_authorization_http",
        http_status: status, retryable: status === 408 || status === 429 || status >= 500,
      });
    }
    const body = await response.json() as { status?: unknown; result?: { authorized?: unknown } } | null;
    if (controller.signal.aborted) throw new RequestTimeout();
    if (body?.status !== "ok" || typeof body.result?.authorized !== "boolean" ||
        Object.keys(body).length !== 2 || Object.keys(body.result).length !== 1) {
      throw new DispatchDenied({ error_class: "sites_authorization_invalid", http_status: status, retryable: false });
    }
    if (!body.result.authorized) {
      throw new DispatchDenied({ error_class: "sites_authorization_denied", http_status: status, retryable: false });
    }
  } catch (error) {
    if (error instanceof DispatchDenied) throw error;
    const invalid = !controller.signal.aborted && status === 200 && error instanceof SyntaxError;
    throw new DispatchDenied({
      error_class: invalid ? "sites_authorization_invalid" : "sites_authorization_network",
      http_status: status, retryable: !invalid,
    });
  } finally {
    clearTimeout(timer);
  }
}

function taskIdentity(task: PreparedTask) {
  const { run_id, generation, revision_id, observation_id, observation_seq, content_hash } = task;
  return { run_id, generation, revision_id, observation_id, observation_seq, content_hash };
}

async function fetchSource(state: SourceState, env: Env, fetcher: typeof fetch, lease: string, cycle: CyclePolicy) {
  const pages = [];
  let cursor = state.next_cursor;
  let safe: { http_status:number|null; google_code:number|null } | null = null;
  const visited = new Set<string>();
  for (let i=0; i<2; i++) {
    await authorize(env,fetcher,lease,"meta",{source:state.source,fetch_id:state.fetch_id},cycle);
    try {
      if (cursor) visited.add(cursor);
      const page = await metaPage(state.source,cursor,env,fetcher);
      if (page.nextCursor && visited.has(page.nextCursor)) throw new Error("meta_schema");
      pages.push({cursor,next:page.nextCursor,end:!page.nextCursor,error:null,posts:page.posts});
      cursor=page.nextCursor;
      if (!cursor) break;
    } catch (error) {
      safe=error instanceof UpstreamFailure ? error.safe : null;
      pages.push({cursor,next:null,end:false,error:metaClass(error),posts:[]});
      cursor=null;
      break;
    }
  }
  const newest=pages.flatMap(p=>p.posts).sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp))[0];
  const error_class=pages.at(-1)!.error;
  return {source:state.source,fetch_id:state.fetch_id,success:!error_class,pages,watermark_post_id:newest?.id ?? null,
    next_cursor:cursor,possible_gap:Boolean(cursor || error_class),error_class,
    http_status:safe?.http_status ?? null,provider_code:safe?.google_code ?? null};
}

async function gemini<T>(systemInstruction: string, input: unknown, schema: unknown, parse: (value: unknown) => T, env: Env, fetcher: typeof fetch, total?: AIUsage): Promise<{ value: T; usage: AIUsage }> {
  if (unsafeNewsData(input)) throw new Error("schema_invalid");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetcher(`${GEMINI_ORIGIN}/v1beta/models/${encodeURIComponent(GEMINI_NEWS_MODEL)}:generateContent`, {
        method: "POST", redirect: "manual",
        headers: { "content-type": "application/json", "x-goog-api-key": required(env.GEMINI_API_KEY, "gemini_key") },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: JSON.stringify(input) }] }],
          generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema },
        }),
        signal: controller.signal,
      });
    } catch (error) {
      throw new UpstreamFailure({ error_class: controller.signal.aborted ? "timeout" : "network", retryable: true, http_status: null, google_code: null, google_status: null });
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
      return await readGeminiOutput(response, parse, total);
    } catch (error) {
      const invalid = error instanceof GeminiOutputError;
      const timeout = controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
      throw new UpstreamFailure({ error_class: invalid ? "schema_invalid" : timeout ? "timeout" : "network", retryable: !invalid,
        http_status: response.status, google_code: null, google_status: null },
        invalid ? error : new GeminiOutputError("response_read"));
    }
  } finally {
    clearTimeout(timer);
  }
}

async function processTask(task: PreparedTask, leaseToken: string, env: Env, fetcher: typeof fetch, cycle: CyclePolicy) {
  const analysisUsage: AIUsage = { inputTokens: null, outputTokens: null };
  const writerUsage: AIUsage = { inputTokens: null, outputTokens: null };
  let verifiedAnalysis: RawPostAnalysis | null = null;
  let stage: Exclude<CycleProcessingStatus["stage"], "probe" | null> = "analysis";
  try {
    const input: RawPostAIInput = { source: task.source, source_post_timestamp: task.source_post_timestamp, caption: task.caption };
    const taskRef = taskIdentity(task);
    const combined = await analyzeGeminiPost(input, async (step, system, data, schema, parse) => {
      stage = step;
      await authorize(env, fetcher, leaseToken, step, taskRef, cycle);
      const result = await gemini(system, data, schema, parse, env, fetcher, analysisUsage);
      return result.value;
    });
    const enforced = enforceAnalysisInvariants(input, combined);
    verifiedAnalysis = enforced;
    const articles = [];
    if (enforced.decision === "keep" && enforced.assertions.length > 0) {
      stage = "article";
      const bidHold = conflictingRevisionBid(enforced, input.caption);
      if (bidHold) throw new PublicationHold(bidHold);
      const snapshot = await sitesJson("/api/internal/news-sidecar/ingest", env, fetcher, {
        method: "POST", body: JSON.stringify({
          protocol: cycle.protocol, action: "evidence", lease_token: leaseToken, observation_id: task.observation_id, observation_seq: task.observation_seq, content_hash: task.content_hash, run_id: task.run_id, generation: task.generation, revision_id: task.revision_id, analysis: enforced
        })
      }, cycle);
      const drafts = (snapshot.body as { result?: { event_key: string; assertions: DraftEvidence[] }[] })?.result;
      if (snapshot.status !== 200 || !Array.isArray(drafts)) throw new Error("invalid_evidence");
      // An evidence response is still data. Re-render locally before sending
      // any text to the writer. Sites remains authoritative for IDs and U.
      const events = new Map(enforced.event_candidates.map(event => [buildEventKey(event, input.source_post_timestamp), event]));
      const seen = new Set<string>();
      for (const draft of drafts) {
        const event = events.get(draft.event_key);
        if (!event || seen.has(draft.event_key)) throw new GeminiOutputError("evidence_mismatch", "event_candidates");
        if (!Array.isArray(draft.assertions) || unsafeNewsData(draft)) throw new GeminiOutputError("evidence_mismatch", "assertions");
        if (!draft.assertions.length) throw new PublicationHold(event);
        seen.add(draft.event_key);
        const identity = { ...event, to_club: publicClub(event) };
        const allowed = new Set(event.assertion_indexes.flatMap(index => {
          const claim = supportedClaim(identity, enforced.assertions[index], input.caption);
          return claim ? [claim.text] : [];
        }));
        if (draft.assertions.some(a => !allowed.has(a.supported_claim) ||
            typeof a.assertion_id !== "string" || !/^[a-z0-9_-]{1,200}$/iu.test(a.assertion_id) ||
            (a.source !== undefined && !SOURCE_ORDER[cycle.protocol].includes(a.source as Source)) ||
            (a.current_input !== undefined && typeof a.current_input !== "boolean"))) throw new GeminiOutputError("evidence_mismatch", "assertions");
        await authorize(env,fetcher,leaseToken,"article",{
          ...taskRef,event_key:draft.event_key,assertion_ids:draft.assertions.map(a=>a.assertion_id),
        },cycle);
        const article = await gemini(GEMINI_ARTICLE_SYSTEM, articleInput(draft.assertions), GEMINI_ARTICLE_SCHEMA, (value) => {
          const proposal = parseArticleProposal(value);
          const byId = new Map(draft.assertions.map(a => [a.assertion_id, a.supported_claim]));
          const claims = [...new Set(proposal.used_assertion_ids.map(id => byId.get(id)))];
          if (byId.size !== draft.assertions.length || claims.includes(undefined))
            throw new GeminiOutputError("evidence_mismatch", "used_assertion_ids");
          if (!claims.includes(proposal.title)) throw new GeminiOutputError("evidence_mismatch", "title");
          if (claims.join("") !== proposal.summary) throw new GeminiOutputError("evidence_mismatch", "summary");
          return proposal;
        }, env, fetcher, writerUsage);
        articles.push({ event_key: draft.event_key, ...article.value, usage: article.usage });
      }
    }
    return { ...taskRef, analysis: enforced, articles, usage: analysisUsage, error: null, diagnostic_stage: null, output: undefined };
  } catch (error) {
    if (error instanceof DispatchDenied) throw error;
    // Failed tasks return no drafts. Fold any reported writer usage in exactly once.
    addUsage(analysisUsage, writerUsage);
    const safe = error instanceof UpstreamFailure ? error.safe : { error_class: "schema_invalid" as const, retryable: false, http_status: null, google_code: null, google_status: null };
    return { ...taskIdentity(task), analysis: verifiedAnalysis, articles: [], usage: analysisUsage, error: safe, diagnostic_stage: stage,
      output: error instanceof UpstreamFailure ? error.output :
        error instanceof GeminiOutputError || error instanceof PublicationHold ? error : undefined };
  }
}

function processingStatus(error: SafeError | null, stage: CycleProcessingStatus["stage"], output?: GeminiOutputError | PublicationHold): CycleProcessingStatus {
  return error
    ? {
        status: error.retryable ? "retryable" : "needs_review",
        stage,
        ...(output ? { output_failure: output.reason } : {}),
        ...(output?.field ? { output_field: output.field } : {}),
        error_class: output instanceof PublicationHold ? null : error.error_class,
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
  const cycle = cyclePolicy(env);
  const expectedSources = SOURCE_ORDER[cycle.protocol];
  const stateResponse = await sitesJson("/api/internal/news-sidecar/state", env, fetcher, { method: "GET" }, cycle);
  if (stateResponse.status === 409) return { busy: true, observed: 0, tasks: 0, succeeded: 0, sources: [], ai_probe: null, processing: [] };
  if (stateResponse.status !== 200) throw new Error(`sites_state_http_${stateResponse.status}`);
  const state = stateResponse.body as StateResponse;
  if (!state || state.protocol !== cycle.protocol || state.status !== "ok" || typeof state.lease_token !== "string" ||
      !Array.isArray(state.sources) || state.sources.length !== expectedSources.length) throw new Error("sites_state_schema");
  if (expectedSources.some(source=>!state.sources.find(item=>item.source===source)?.fetch_id))
    throw new Error("sites_state_schema");
  const sourceResults = [];
  for (const source of expectedSources) {
    const sourceState = state.sources.find((item) => item.source === source);
    if (!sourceState?.fetch_id) throw new Error("sites_state_schema");
    sourceResults.push(await fetchSource(sourceState, env, fetcher, state.lease_token, cycle));
  }
  const preparedResponse = await sitesJson("/api/internal/news-sidecar/ingest", env, fetcher, {
    method: "POST", body: JSON.stringify({
      protocol: cycle.protocol, action: "prepare",
      lease_token: state.lease_token,
      sources: sourceResults.map(({ http_status, provider_code, ...segment }) => segment),
    }),
  }, cycle);
  if (preparedResponse.status !== 200) throw new Error(`sites_prepare_http_${preparedResponse.status}`);
  const prepared = (preparedResponse.body as { result?: { tasks?: PreparedTask[]; observed_posts?: number } }).result;
  if (!prepared || !Array.isArray(prepared.tasks) || prepared.tasks.length > 1 ||
      prepared.tasks.some(task => !task.observation_id || !Number.isSafeInteger(task.observation_seq) || !task.content_hash ||
        typeof task.generation !== "string" || !task.generation || task.generation.length > 100 ||
        !expectedSources.includes(task.source)))
    throw new Error("sites_prepare_schema");
  // Diagnostics belong to the local cycle only. Keep the strict ingest payload unchanged.
  let probeFailure: GeminiOutputError | undefined;
  let probe: { ok: boolean; error: SafeError | null } | null = null;
  if (state.ai_probe_required && prepared.tasks.length) {
    await authorize(env,fetcher,state.lease_token,"probe",taskIdentity(prepared.tasks[0]),cycle);
    try {
      await gemini(GEMINI_MINIMAL_SYSTEM, { test: "ok" }, GEMINI_MINIMAL_SCHEMA, minimalResult, env, fetcher);
      probe = { ok: true, error: null };
    } catch (error) {
      if (error instanceof UpstreamFailure) probeFailure = error.output;
      probe = { ok: false, error: error instanceof UpstreamFailure ? error.safe : { error_class: "schema_invalid", retryable: false, http_status: null, google_code: null, google_status: null } };
    }
  }
  const results = [];
  for (const task of prepared.tasks) {
    if (probe && !probe.ok) results.push({ ...taskIdentity(task), analysis: null, articles: [], usage: { inputTokens: null, outputTokens: null }, error: probe.error, diagnostic_stage: "probe" as const, output: probeFailure });
    else results.push(await processTask(task, state.lease_token, env, fetcher, cycle));
  }
  const finished = await sitesJson("/api/internal/news-sidecar/ingest", env, fetcher, {
    method: "POST", body: JSON.stringify({
      protocol: cycle.protocol, action: "results",
      lease_token: state.lease_token,
      ai_probe: probe,
      results: results.map(({ run_id, generation, revision_id, observation_id, observation_seq, content_hash, analysis, articles, usage, error }) =>
        ({ run_id, generation, revision_id, observation_id, observation_seq, content_hash, analysis, articles, usage, error })),
    }),
  }, cycle);
  if (finished.status !== 200) throw new Error(`sites_results_http_${finished.status}`);
  const summary = (finished.body as { result?: { succeeded?: number } }).result;
  return {
    busy: false,
    observed: Number(prepared.observed_posts ?? 0),
    tasks: prepared.tasks.length,
    succeeded: Number(summary?.succeeded ?? 0),
    sources: sourceResults.map((source) => ({ source: source.source, success: source.success, error_class: source.error_class, http_status: source.http_status, provider_code: source.provider_code })),
    ai_probe: probe ? processingStatus(probe.error, probe.ok ? null : "probe", probeFailure) : null,
    processing: results.map((result) => processingStatus(result.error, result.diagnostic_stage, result.output)),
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

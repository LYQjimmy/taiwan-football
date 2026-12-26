import "server-only";
import { liveExpiry, modelInput } from "./observation-sql";

import { commit, leaseGuard, liveTask, type Lease } from "./write-fence.server";
import { getD1 } from "../../db";
import { GEMINI_NEWS_MODEL } from "../ai/gemini-contract";
import { AIProviderError } from "../ai/gemini.server";
import type { GeminiErrorClass } from "../ai/gemini-error";
import type { PublicInstagramPost } from "../meta-instagram.server";
import { buildEventKey, enforceAnalysisInvariants, unsafeAnalysis, unsafeNewsData } from "./rules";
import { authorizePage, beginFetch, acceptFetch, releaseFetch, type Segment } from "./fetch.server";
import {
  authorizeModel,
  sidecarDraftEvidence,
  markRun,
  prepareSidecarTasks,
  processRevision,
  type PendingRevision,
  type ProcessingSummary,
} from "./pipeline.server";
import type { AIProvider, AIUsage, ArticleProposal, AssertionForArticle, EventCandidateProposal, RawPostAIInput, RawPostAnalysis } from "./types";
import { NEWS_PIPELINE_VERSION } from "./types";
import { parseArticleProposal, parseRawPostAnalysis } from "./validation";
import {
  NEWS_DUAL_PROTOCOL,
  NEWS_SINGLE_SOURCE_PROTOCOL,
  protocolForRequest,
  singleSourcePolicy,
  sourcesForProtocol,
  type NewsProtocol,
  type NewsSource,
  type SingleSourceEnv,
  type SingleSourcePolicy,
} from "./single-source";

const LEASE_NAME = "news-sidecar-sync-v1";
const LEASE_SECONDS = 270;
const MAX_BODY_BYTES = 256 * 1024;
const SOURCES = new Set(["fabriziorom", "433"]);
const GEMINI_ERROR_CLASSES = new Set<GeminiErrorClass>([
  "request_invalid", "authentication", "permission", "model_not_found", "rate_limit", "quota_exhausted",
  "timeout", "network", "upstream_5xx", "http_error", "schema_invalid",
]);

type RuntimeEnvironment = SingleSourceEnv & { NEWS_SIDECAR_TOKEN?: unknown };
export type SidecarProtocolConfig =
  | { protocol: typeof NEWS_DUAL_PROTOCOL }
  | { protocol: typeof NEWS_SINGLE_SOURCE_PROTOCOL; policy: SingleSourcePolicy };
type SafeError = {
  error_class: GeminiErrorClass;
  retryable: boolean;
  http_status: number | null;
  google_code: number | null;
  google_status: string | null;
};
type PreparedArticle = ArticleProposal & { event_key: string; usage: AIUsage };

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("schema_invalid");
  return value as Record<string, unknown>;
}

function exactKeys(row: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(row).some((key) => !allowed.includes(key))) throw new Error("schema_invalid");
}

function requiredString(value: unknown, max = 500): string {
  if (typeof value !== "string" || !value || value.length > max) throw new Error("schema_invalid");
  return value;
}

function nullableString(value: unknown, max = 500): string | null {
  return value === null ? null : requiredString(value, max);
}

function timestamp(value: unknown): string {
  const text = requiredString(value, 40);
  if (Number.isNaN(Date.parse(text))) throw new Error("schema_invalid");
  return new Date(text).toISOString();
}

function nonNegativeInteger(value: unknown): number | null {
  return value === null ? null : Number.isInteger(value) && Number(value) >= 0 ? Number(value) : (() => { throw new Error("schema_invalid"); })();
}

function usage(value: unknown): AIUsage {
  const row = object(value);
  exactKeys(row, ["inputTokens", "outputTokens"]);
  return { inputTokens: nonNegativeInteger(row.inputTokens), outputTokens: nonNegativeInteger(row.outputTokens) };
}

function safeError(value: unknown): SafeError {
  const row = object(value);
  exactKeys(row, ["error_class", "retryable", "http_status", "google_code", "google_status"]);
  if (!GEMINI_ERROR_CLASSES.has(row.error_class as GeminiErrorClass) || typeof row.retryable !== "boolean") throw new Error("schema_invalid");
  const httpStatus = row.http_status === null ? null : nonNegativeInteger(row.http_status);
  const googleCode = row.google_code === null ? null : nonNegativeInteger(row.google_code);
  const googleStatus = row.google_status === null ? null : requiredString(row.google_status, 64);
  if (googleStatus && !/^[A-Z][A-Z0-9_]{1,63}$/.test(googleStatus)) throw new Error("schema_invalid");
  return { error_class: row.error_class as GeminiErrorClass, retryable: row.retryable, http_status: httpStatus, google_code: googleCode, google_status: googleStatus };
}

// Scan the entire payload before the parser projects it onto known keys.
function sidecarAnalysis(value: unknown) {
  return unsafeNewsData(value) ? unsafeAnalysis() : parseRawPostAnalysis(value);
}

function preparedArticle(value: unknown): PreparedArticle {
  const row = object(value);
  exactKeys(row, ["event_key", "title", "summary", "used_assertion_ids", "usage"]);
  const { title, summary, used_assertion_ids } = row;
  return { ...parseArticleProposal({ title, summary, used_assertion_ids }), event_key: requiredString(row.event_key, 2000), usage: usage(row.usage) };
}

async function runtimeEnvironment(): Promise<RuntimeEnvironment> {
  try {
    await import("cloudflare:workers");
    // Do not accept a legacy two-source cycle in a deployed Worker,
    // even if an old internal secret is still provisioned.
    return {};
  } catch {
    return process.env as RuntimeEnvironment;
  }
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

export async function equalToken(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let mismatch = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) mismatch |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return mismatch === 0;
}

export async function authorizeSidecar(request: Request): Promise<401 | 403 | null> {
  const configured = (await runtimeEnvironment()).NEWS_SIDECAR_TOKEN;
  const header = request.headers.get("authorization");
  if (typeof configured !== "string" || configured.length < 32 || !header?.startsWith("Bearer ")) return 401;
  return await equalToken(header.slice(7), configured) ? null : 403;
}

export async function authorizeSidecarProtocol(request: Request) {
  return protocolForRequest(request.headers, await runtimeEnvironment());
}

async function currentProtocolConfig(): Promise<SidecarProtocolConfig> {
  const resolved = singleSourcePolicy(await runtimeEnvironment());
  if (resolved.status === "invalid") throw new Error("single_source_policy_invalid");
  if (resolved.status === "active") {
    return { protocol: NEWS_SINGLE_SOURCE_PROTOCOL, policy: resolved.policy };
  }
  return { protocol: NEWS_DUAL_PROTOCOL };
}

function requireProtocol(value: unknown, config: SidecarProtocolConfig): void {
  if (value !== config.protocol) throw new Error("schema_invalid");
}

function allowedSources(config: SidecarProtocolConfig): readonly NewsSource[] {
  return sourcesForProtocol(config.protocol);
}

export async function readSidecarJson(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/.test(contentType)) throw new Error("content_type_invalid");
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) throw new Error("payload_too_large");
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) throw new Error("payload_too_large");
  try { return JSON.parse(text); } catch { throw new Error("json_invalid"); }
}

function changed(result: D1Result): boolean {
  return result.success && Number(result.meta?.changes ?? 0) > 0;
}

export async function acquireSidecarState(database?: D1Database, config?: SidecarProtocolConfig) {
  database ??= await getD1();
  const selected = config ?? await currentProtocolConfig();
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + LEASE_SECONDS * 1_000).toISOString();
  const leaseToken = crypto.randomUUID();
  const acquired = await database.prepare(`INSERT INTO pipeline_leases (lease_name, owner_token, expires_at, acquired_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(lease_name) DO UPDATE SET owner_token = excluded.owner_token,
    expires_at = excluded.expires_at, acquired_at = excluded.acquired_at WHERE NOT ${liveExpiry("pipeline_leases")}`).bind(
    LEASE_NAME, leaseToken, expiresAt, now,
  ).run();
  if (!changed(acquired)) return null;
  let sources;
  try {
    sources = await beginFetch(database,{name:LEASE_NAME,owner:leaseToken},2,selected.protocol);
  } catch {
    await database.prepare("DELETE FROM pipeline_leases WHERE lease_name=? AND owner_token=?").bind(LEASE_NAME,leaseToken).run();
    return null;
  }
  const probe = await database.prepare("SELECT last_success_at FROM pipeline_health WHERE pipeline_name = 'gemini-sidecar-probe'")
    .first<{ last_success_at: string | null }>();
  return {
    lease_token: leaseToken,
    lease_expires_at: expiresAt,
    protocol: selected.protocol, sources,
    ai_probe_required: !probe?.last_success_at,
    limits: { max_pages_per_source: 2, max_ai_tasks: 1 },
  };
}

async function validLease(database: D1Database, token: string): Promise<boolean> {
  const row = await database.prepare(`SELECT owner_token FROM pipeline_leases WHERE lease_name = ? AND ${liveExpiry()}`)
    .bind(LEASE_NAME).first<{ owner_token: string }>();
  return Boolean(row && await equalToken(row.owner_token, token));
}

function post(value: unknown, source: "fabriziorom" | "433"): PublicInstagramPost {
  const row = object(value);
  exactKeys(row, ["id", "caption", "media_type", "permalink", "timestamp"]);
  const permalink = requiredString(row.permalink, 500);
  const url = new URL(permalink);
  if (url.protocol !== "https:" || !(url.hostname === "instagram.com" || url.hostname.endsWith(".instagram.com"))) throw new Error("schema_invalid");
  return { source, id: requiredString(row.id, 200), caption: nullableString(row.caption, 20_000), media_type: requiredString(row.media_type, 40), permalink, timestamp: timestamp(row.timestamp) };
}

function segment(value: unknown, protocol: NewsProtocol): Segment {
  const row=object(value);
  exactKeys(row,["source","fetch_id","success","pages","next_cursor","possible_gap","error_class","watermark_post_id"]);
  const source=row.source as Segment["source"];
  if (!SOURCES.has(source) || !sourcesForProtocol(protocol).includes(source) ||
      !Array.isArray(row.pages) || typeof row.success!=="boolean" ||
      typeof row.possible_gap!=="boolean") throw new Error("schema_invalid");
  const pages=row.pages.map(item=>{
    const p=object(item);
    exactKeys(p,["cursor","next","end","error","posts"]);
    const error=nullableString(p.error,64);
    if (error && !/^meta_(network|timeout|http_4xx|http_5xx|schema)$/.test(error)) throw new Error("schema_invalid");
    if (!Array.isArray(p.posts) || p.posts.length>24 || typeof p.end!=="boolean") throw new Error("schema_invalid");
    return {cursor:nullableString(p.cursor,2000),next:nullableString(p.next,2000),end:p.end,error,
      posts:p.posts.map(x=>post(x,source))};
  });
  return {source,pages,fetch_id:requiredString(row.fetch_id),success:row.success,error_class:nullableString(row.error_class),
    next_cursor:nullableString(row.next_cursor,2000),possible_gap:row.possible_gap,watermark_post_id:nullableString(row.watermark_post_id,200)};
}

export async function prepareSidecarCycle(value: unknown, database?: D1Database) {
  database ??= await getD1();
  const config = await currentProtocolConfig();
  const row = object(value);
  requireProtocol(row.protocol, config);
  exactKeys(row, ["protocol", "action", "lease_token", "sources"]);
  const expected = allowedSources(config);
  if (row.action !== "prepare" || !Array.isArray(row.sources) || row.sources.length !== expected.length) throw new Error("schema_invalid");
  const leaseToken = requiredString(row.lease_token, 100);
  if (!await validLease(database, leaseToken)) throw new Error("lease_invalid");
  const unique = new Set(row.sources.map((item) => object(item).source));
  if (unique.size !== expected.length || expected.some((source) => !unique.has(source))) throw new Error("schema_invalid");
  const lease = { name: LEASE_NAME, owner: leaseToken };
  const observed = await acceptFetch(database,lease,row.sources.map((item) => segment(item, config.protocol)),config.protocol);
  const prepared = await prepareSidecarTasks({ database, lease, provider: { provider: "gemini", model: GEMINI_NEWS_MODEL }, limit: 1, protocol: config.protocol });
  return {
    observed_posts: observed,
    deterministic_rejections: prepared.rejected,
    tasks: prepared.tasks.map((task) => ({
      observation_id: task.observation_id, observation_seq: task.observation_seq, content_hash: task.content_hash,
      run_id: task.run_id, generation: task.generation, revision_id: task.revision_id, source: task.source,
      source_post_timestamp: task.source_published_at, caption: task.caption_raw ?? "",
    })),
  };
}

class PrecomputedProvider implements AIProvider {
  readonly provider = "gemini";
  readonly model = GEMINI_NEWS_MODEL;
  constructor(private readonly analysis: RawPostAnalysis, private readonly analysisUsage: AIUsage, private readonly articles: Map<string, PreparedArticle>, private readonly publishedAt: string, private readonly writerError?: AIProviderError) { }
  async analyzeRawPost(): Promise<{ value: RawPostAnalysis; usage: AIUsage }> { return { value: this.analysis, usage: this.analysisUsage }; }
  async writeArticle(input: { event: EventCandidateProposal; assertions: AssertionForArticle[] }): Promise<{ value: ArticleProposal; usage: AIUsage }> {
    if (this.writerError) throw this.writerError;
    const article = this.articles.get(buildEventKey(input.event, this.publishedAt));
    if (!article) throw new AIProviderError("schema_invalid", false);
    return { value: article, usage: article.usage };
  }
}

function probeWrite(database: D1Database, value: unknown) {
  if (value === null) return;
  const row = object(value);
  exactKeys(row, ["ok", "error"]);
  if (typeof row.ok !== "boolean") throw new Error("schema_invalid");
  const now = new Date().toISOString();
  const error = row.ok ? null : safeError(row.error);
  return database.prepare(`INSERT INTO pipeline_health (
    pipeline_name, last_attempt_at, last_success_at, last_error_class, consecutive_failures, updated_at
  ) VALUES ('gemini-sidecar-probe', ?, ?, ?, ?, ?)
  ON CONFLICT(pipeline_name) DO UPDATE SET last_attempt_at = excluded.last_attempt_at,
    last_success_at = CASE WHEN excluded.last_error_class IS NULL THEN excluded.last_success_at ELSE pipeline_health.last_success_at END,
    last_error_class = excluded.last_error_class,
    consecutive_failures = CASE WHEN excluded.last_error_class IS NULL THEN 0 ELSE pipeline_health.consecutive_failures + 1 END,
    updated_at = excluded.updated_at`).bind(now, row.ok ? now : null, error?.error_class ?? null, row.ok ? 0 : 1, now);
}

async function processingTask(database: D1Database, result: Record<string, unknown>, owner: string, protocol: NewsProtocol) {
  const runId = requiredString(result.run_id, 100);
  const revisionId = requiredString(result.revision_id, 200);
  const generation = requiredString(result.generation, 100);
  const pending = await database.prepare(`SELECT p.raw_post_id, r.revision_id, r.content_hash, p.source,
    o.observation_id, o.seq observation_seq, g.owner_token grant_id,
    r.caption_raw, r.source_published_at, pr.retry_count FROM processing_runs pr
    JOIN raw_posts p ON p.raw_post_id=pr.raw_post_id AND p.current_revision_id=pr.revision_id
    ${modelInput}
    JOIN pipeline_leases task ON task.lease_name='news-task:'||pr.run_id
    WHERE pr.run_id=? AND pr.revision_id=? AND pr.pipeline_version=? AND pr.status='processing'
    AND pr.input_content_hash=r.content_hash AND ${liveTask}
    AND json_extract(task.owner_token,'$.route')=? AND json_extract(task.owner_token,'$.owner')=?
    AND json_extract(task.owner_token,'$.generation')=?
    AND pr.input_observation_id=o.observation_id AND o.observation_id=? AND o.seq=? AND r.content_hash=?
    AND json_extract(task.owner_token,'$.grant')=g.owner_token`).bind(
    runId, revisionId, NEWS_PIPELINE_VERSION, LEASE_NAME, owner, generation, requiredString(result.observation_id),
    nonNegativeInteger(result.observation_seq),requiredString(result.content_hash),
  ).first<PendingRevision & { retry_count: number }>();
  if (!pending) throw new Error("run_not_claimed");
  if (protocol === NEWS_SINGLE_SOURCE_PROTOCOL && pending.source !== "433") throw new Error("run_not_claimed");
  return { pending, claim: { runId, retryCount: pending.retry_count, generation, lease: { name: LEASE_NAME, owner } } };
}

// An authenticated, point-in-time preflight. Return only the decision.
// The Worker must never reuse a response for another dispatch.
export async function authorizeDispatch(value: unknown, database: D1Database) {
  const config = await currentProtocolConfig();
  const row = object(value);
  requireProtocol(row.protocol, config);
  if (row.action !== "authorize") throw new Error("schema_invalid");
  const owner = requiredString(row.lease_token,100);
  const base = ["protocol","action","lease_token","stage"];
  if (row.stage === "meta") {
    exactKeys(row,[...base,"source","fetch_id"]);
    const source = requiredString(row.source);
    if (!SOURCES.has(source)) throw new Error("schema_invalid");
    if (!allowedSources(config).includes(source as NewsSource)) throw new Error("lease_invalid");
    await authorizePage(database,{name:LEASE_NAME,owner},source,requiredString(row.fetch_id,100),config.protocol);
  } else {
    const stage = requiredString(row.stage);
    if (!["probe","analysis","assertions","events","article"].includes(stage)) throw new Error("schema_invalid");
    exactKeys(row,[...base,"run_id","generation","revision_id","observation_id","observation_seq","content_hash",
      ...(stage === "article" ? ["event_key","assertion_ids"] : [])]);
    const {pending,claim} = await processingTask(database,row,owner,config.protocol);
    if (stage === "article") {
      if (!Array.isArray(row.assertion_ids)) throw new Error("schema_invalid");
      await authorizeModel(database,pending,claim,{
        eventKey:requiredString(row.event_key,2000), ids:row.assertion_ids.map(id=>requiredString(id,200)),
      });
    } else {
      await authorizeModel(database,pending,claim);
    }
  }
  return { authorized: true };
}

export async function prepareArticleEvidence(value: unknown, database: D1Database) {
  const config = await currentProtocolConfig();
  const row = object(value);
  requireProtocol(row.protocol, config);
  exactKeys(row, ["protocol", "action", "lease_token", "run_id", "generation", "revision_id", "observation_id", "observation_seq", "content_hash", "analysis"]);
  const owner = requiredString(row.lease_token, 100);
  if (!await validLease(database, owner)) throw new Error("lease_invalid");
  const { pending, claim } = await processingTask(database, row, owner, config.protocol);
  const analysis = enforceAnalysisInvariants({ source: pending.source, source_post_timestamp: pending.source_published_at, caption: pending.caption_raw ?? "" }, sidecarAnalysis(row.analysis));
  return sidecarDraftEvidence(database, pending, analysis, claim);
}

export async function finishSidecarCycle(value: unknown, database?: D1Database) {
  const config = await currentProtocolConfig();
  database ??= await getD1();
  const row = object(value);
  requireProtocol(row.protocol, config);
  exactKeys(row, ["protocol", "action", "lease_token", "ai_probe", "results"]);
  if (row.action !== "results" || !Array.isArray(row.results) || row.results.length > 1) throw new Error("schema_invalid");
  const leaseToken = requiredString(row.lease_token, 100);
  if (!await validLease(database, leaseToken)) throw new Error("lease_invalid");
  const probe = probeWrite(database, row.ai_probe);
  const summary: ProcessingSummary = { attempted: 0, succeeded: 0, retryable: 0, needsReview: 0, rejected: 0 };
  for (const item of row.results) {
    const result = object(item);
    exactKeys(result, ["run_id", "generation", "revision_id", "observation_id", "observation_seq", "content_hash", "analysis", "articles", "usage", "error"]);
    const { pending, claim } = await processingTask(database, result, leaseToken, config.protocol);
    if (result.error !== null) {
      const error = safeError(result.error);
      const providerError = new AIProviderError(error.error_class, error.retryable, { httpStatus: error.http_status, googleCode: error.google_code, googleStatus: error.google_status });
      // The worker can finish its analysis before drafting fails. Revalidate
      // that evidence through the same staging path as the Sites provider.
      if (result.analysis != null) {
        const analysis = sidecarAnalysis(result.analysis);
        if (!Array.isArray(result.articles) || result.articles.length !== 0) throw new Error("schema_invalid");
        const provider = new PrecomputedProvider(analysis, usage(result.usage), new Map(), pending.source_published_at, providerError);
        await processRevision(database, pending, provider, summary, claim);
        continue;
      }
      await markRun(database, pending, claim, error.retryable ? "retryable" : "needs_review", {
        ...usage(result.usage), errorClass: providerError.persistedClass(), retryCount: error.retryable ? pending.retry_count + 1 : pending.retry_count,
      });
      if (error.retryable) summary.retryable += 1; else summary.needsReview += 1;
      continue;
    }
    if (!Array.isArray(result.articles)) throw new Error("schema_invalid");
    const analysis = sidecarAnalysis(result.analysis);
    const input: RawPostAIInput = { source: pending.source, source_post_timestamp: pending.source_published_at, caption: pending.caption_raw ?? "" };
    const enforced = enforceAnalysisInvariants(input, analysis);
    let provider: PrecomputedProvider;
    try {
      const articles = result.articles.map(preparedArticle);
      const keys = new Set(enforced.event_candidates.map(e => buildEventKey(e, pending.source_published_at)));
      const byKey = new Map(articles.map(a => [a.event_key, a]));
      if (byKey.size !== articles.length || articles.some(a => !keys.has(a.event_key))) throw new Error("schema_invalid");
      provider = new PrecomputedProvider(enforced, usage(result.usage), byKey, pending.source_published_at);
    } catch {
      // An invalid draft still carries valid analysis. Stage it and retain the
      // R-06 hold before recording the review outcome.
      provider = new PrecomputedProvider(enforced, usage(result.usage), new Map(), pending.source_published_at,
        new AIProviderError("schema_invalid", false));
    }
    await processRevision(database, pending, provider, summary, claim);
  }
  const now = new Date().toISOString();
  await commit(database, [leaseGuard(database, { name: LEASE_NAME, owner: leaseToken }),
    ...(probe ? [probe] : []),
    database.prepare(`INSERT INTO pipeline_health (
    pipeline_name, last_attempt_at, last_success_at, last_error_class, consecutive_failures,
    retryable_failures, needs_review_count, updated_at
  ) VALUES ('news-v1', ?, ?, NULL, 0, ?, ?, ?)
  ON CONFLICT(pipeline_name) DO UPDATE SET last_attempt_at = excluded.last_attempt_at,
    last_success_at = excluded.last_success_at, last_error_class = NULL, consecutive_failures = 0,
    retryable_failures = excluded.retryable_failures, needs_review_count = excluded.needs_review_count,
    updated_at = excluded.updated_at`).bind(now, now, summary.retryable, summary.needsReview, now),
    leaseGuard(database, { name: LEASE_NAME, owner: leaseToken }),
    releaseFetch(database,{ name: LEASE_NAME, owner: leaseToken }, config.protocol),
    database.prepare("DELETE FROM pipeline_leases WHERE lease_name = ? AND owner_token = ?").bind(LEASE_NAME, leaseToken),
  ]);
  return summary;
}

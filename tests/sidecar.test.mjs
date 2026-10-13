import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const productionUrl = "https://football-competition-guide-tw.jimmy484002.chatgpt.site";
const token = "local-test-capability-token-with-sufficient-entropy";
const workerUrl = new URL("../dist/server/index.js", import.meta.url);
workerUrl.searchParams.set("sidecar-test", `${process.pid}-${Date.now()}`);
process.env.NODE_ENV = "test";
process.env.NEWS_SIDECAR_TOKEN = token;
const { default: worker } = await import(workerUrl.href);

async function migrations() {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  for (const name of ["0000_lush_power_pack.sql", "0001_news_system_v1.sql"]) {
    database.exec((await readFile(path.join(root, "drizzle", name), "utf8")).replaceAll("--> statement-breakpoint", ""));
  }
  return database;
}

function d1(database) {
  return {
    prepare(query) {
      return { query, values: [], bind(...values) { this.values = values; return this; },
        async first(column) { const row = database.prepare(this.query).get(...this.values) ?? null; return column && row ? row[column] ?? null : row; },
        async all() { return { success: true, results: database.prepare(this.query).all(...this.values) }; },
        async run() { const result = database.prepare(this.query).run(...this.values); return { success: true, results: [], meta: { changes: Number(result.changes) } }; },
        async raw() { return database.prepare(this.query).all(...this.values).map(Object.values); },
      };
    },
    async batch(statements) {
      database.exec("BEGIN");
      try {
        const results = statements.map((statement) => { const result = database.prepare(statement.query).run(...statement.values); return { success: true, results: [], meta: { changes: Number(result.changes) } }; });
        database.exec("COMMIT"); return results;
      } catch (error) { database.exec("ROLLBACK"); throw error; }
    },
  };
}

async function call(database, pathname, { method = "GET", auth = token, body } = {}) {
  const binding = d1(database);
  globalThis.__SITES_D1_TEST_DATABASE__ = binding;
  try {
    return await worker.fetch(new Request(`${productionUrl}${pathname}`, {
      method,
      headers: { accept: "application/json", ...(auth === null ? {} : { authorization: `Bearer ${auth}` }), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) }, DB: binding, NEWS_SIDECAR_TOKEN: token }, { waitUntil() {}, passThroughOnException() {} });
  } finally { delete globalThis.__SITES_D1_TEST_DATABASE__; }
}

test("sidecar endpoints require the bearer secret and a single active lease", async () => {
  const database = await migrations();
  assert.equal((await call(database, "/api/internal/news-sidecar/state", { auth: null })).status, 401);
  assert.equal((await call(database, "/api/internal/news-sidecar/state", { auth: "wrong" })).status, 403);
  const first = await call(database, "/api/internal/news-sidecar/state");
  assert.equal(first.status, 200);
  const text = await first.text();
  assert.doesNotMatch(text, new RegExp(token));
  assert.equal((await call(database, "/api/internal/news-sidecar/state")).status, 409);
  database.close();
});

test("sidecar ingestion preserves a good cursor and completes the existing news pipeline", async () => {
  const database = await migrations();
  database.prepare("INSERT INTO source_health (source,next_cursor,possible_gap) VALUES ('433','good_cursor',1)").run();
  const stateResponse = await call(database, "/api/internal/news-sidecar/state");
  const state = await stateResponse.json();
  const post = {
    id: "post_sidecar_1", caption: "Player A could join Club B. Talks are ongoing.", media_type: "IMAGE",
    permalink: "https://www.instagram.com/p/post_sidecar_1/", timestamp: "2026-08-09T13:00:00.000Z",
  };
  const preparedResponse = await call(database, "/api/internal/news-sidecar/ingest", { method: "POST", body: {
    action: "prepare", lease_token: state.lease_token, sources: [
      { source: "433", success: false, posts: [], next_cursor: null, possible_gap: true, error_class: "meta_network" },
      { source: "fabriziorom", success: true, posts: [post], next_cursor: null, possible_gap: false, error_class: null },
    ],
  } });
  assert.equal(preparedResponse.status, 200);
  const prepared = await preparedResponse.json();
  assert.equal(prepared.result.tasks.length, 1);
  assert.equal(database.prepare("SELECT next_cursor FROM source_health WHERE source='433'").get().next_cursor, "good_cursor");
  const task = prepared.result.tasks[0];
  const analysis = {
    decision: "keep", reason_codes: ["transfer_report"],
    assertions: [{ assertion_type: "transfer", subject_text: "Player A", predicate: "could_join", object_text: "Club B", modality: "possible", evidence_excerpt: "Player A could join Club B", confidence: 0.95 }],
    event_candidates: [{ category: "transfer", subcategory: null, players: ["Player A"], clubs: ["Club B"], competitions: [], from_club: null, to_club: "Club B", transfer_status: "rumour", bid_status: "none", transfer_outcome: "pending", agreement_scope: null, official_basis: null, transfer_fee: null, contract_length: null, event_proposition: "Player A could join Club B", assertion_indexes: [0] }],
  };
  const finishedResponse = await call(database, "/api/internal/news-sidecar/ingest", { method: "POST", body: {
    action: "results", lease_token: state.lease_token, ai_probe: { ok: true, error: null }, results: [{
      run_id: task.run_id, revision_id: task.revision_id, analysis,
      articles: [{ event_index: 0, title: "Player A 可能加盟 Club B", summary: "消息指出 Player A 可能加盟 Club B，目前仍屬傳聞。", used_assertion_indexes: [0], usage: { inputTokens: 10, outputTokens: 20 } }],
      usage: { inputTokens: 30, outputTokens: 40 }, error: null,
    }],
  } });
  assert.equal(finishedResponse.status, 200);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM raw_posts").get().n, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM raw_post_revisions").get().n, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM source_assertions").get().n, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM news_events").get().n, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM news_articles WHERE article_status='published'").get().n, 1);
  assert.equal(database.prepare("SELECT status FROM processing_runs").get().status, "succeeded");
  const news = await call(database, "/api/news");
  assert.equal(news.status, 200);
  assert.equal((await news.json()).articles.length, 1);

  const nextState = await (await call(database, "/api/internal/news-sidecar/state")).json();
  const repeated = await call(database, "/api/internal/news-sidecar/ingest", { method: "POST", body: {
    action: "prepare", lease_token: nextState.lease_token, sources: [
      { source: "433", success: true, posts: [], next_cursor: "good_cursor", possible_gap: true, error_class: null },
      { source: "fabriziorom", success: true, posts: [post], next_cursor: null, possible_gap: false, error_class: null },
    ],
  } });
  assert.equal((await repeated.json()).result.tasks.length, 0);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM raw_posts").get().n, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM raw_post_revisions").get().n, 1);
  database.close();
});

test("sidecar source is Free-plan compatible, has no public fetch handler, and uses only required secret names", async () => {
  const source = await readFile(path.join(root, "sidecar", "src", "index.ts"), "utf8");
  const config = await readFile(path.join(root, "sidecar", "wrangler.jsonc"), "utf8");
  assert.match(source, /async scheduled/);
  assert.doesNotMatch(source, /async fetch\s*\(/);
  assert.match(source, /safeCycleError/);
  assert.match(source, /sites_state_http_/);
  assert.doesNotMatch(source, /console\.log\([^\n]*(caption|authorization|META_PAGE_ACCESS_TOKEN|GEMINI_API_KEY)/i);
  assert.doesNotMatch(source, /temperature\s*:|topP\s*:|topK\s*:|candidateCount\s*:|thinkingBudget\s*:|googleSearch|\btools\s*:/);
  assert.match(config, /"\*\/5 \* \* \* \*"/);
  assert.doesNotMatch(config, /"limits"\s*:|"cpu_ms"\s*:/);
  assert.match(config, /"workers_dev": false/);
  for (const name of ["META_PAGE_ACCESS_TOKEN", "META_IG_BUSINESS_ACCOUNT_ID", "META_GRAPH_VERSION", "GEMINI_API_KEY", "NEWS_SIDECAR_TOKEN"]) assert.match(config, new RegExp(`"${name}"`));
  assert.doesNotMatch(config, /EA[A-Za-z0-9]{30,}|AIza[A-Za-z0-9_-]{30,}|Bearer\s+[A-Za-z0-9._-]{20,}/);
});

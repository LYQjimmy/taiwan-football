import { importWorker } from "./import-worker.mjs";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(testDirectory, "..");
const productionUrl = "https://football-competition-guide-tw.jimmy484002.chatgpt.site";
const workerUrl = new URL("../dist/server/index.js", import.meta.url);
workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
process.env.NODE_ENV = "test";
const { default: worker } = await importWorker(workerUrl.href);

const SECRET_IDENTIFIERS = [
  "META_PAGE_ACCESS_TOKEN", "META_IG_BUSINESS_ACCOUNT_ID", "META_GRAPH_API_VERSION",
  "GEMINI_API_KEY", "NEWS_SIDECAR_TOKEN", "OPENAI_API_KEY", "CLIENT_BUNDLE_SENTINEL_6f41c2e8",
];

function stripBreakpoints(sql) {
  return sql.replaceAll("--> statement-breakpoint", "");
}

async function migratedDatabase(through = Infinity) {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  const { entries } = JSON.parse(await readFile(path.join(projectRoot, "drizzle/meta/_journal.json"), "utf8"));
  for (const { idx, tag } of entries) {
    if (idx > through) break;
    const migration = tag + ".sql";
    database.exec(stripBreakpoints(await readFile(path.join(projectRoot, "drizzle", migration), "utf8")));
  }
  return database;
}

function d1Adapter(database) {
  return {
    prepare(query) {
      return {
        query,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first(columnName) {
          const row = database.prepare(this.query).get(...this.values) ?? null;
          return columnName && row ? row[columnName] ?? null : row;
        },
        async all() {
          return { success: true, results: database.prepare(this.query).all(...this.values) };
        },
        async run() {
          const result = database.prepare(this.query).run(...this.values);
          return { success: true, results: [], meta: { changes: Number(result.changes) } };
        },
        async raw() { return database.prepare(this.query).all(...this.values).map(Object.values); },
      };
    },
    async batch(statements) {
      database.exec("BEGIN");
      try {
        const results = statements.map((statement) => {
          const result = database.prepare(statement.query).run(...statement.values);
          return { success: true, results: [], meta: { changes: Number(result.changes) } };
        });
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

async function fetchWithD1(pathname, database) {
  globalThis.__SITES_D1_TEST_DATABASE__ = d1Adapter(database);
  try {
    return await worker.fetch(
      new Request(`${productionUrl}${pathname}`, { headers: { accept: "application/json,text/html" } }),
      { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) }, DB: globalThis.__SITES_D1_TEST_DATABASE__ },
      { waitUntil() {}, passThroughOnException() {} },
    );
  } finally {
    delete globalThis.__SITES_D1_TEST_DATABASE__;
  }
}

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(fullPath) : [fullPath];
  }))).flat();
}

test("additive migrations create the V1 audit and publication model", async () => {
  const database = await migratedDatabase();
  const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
  for (const table of [
    "raw_posts", "raw_post_revisions", "processing_runs", "source_assertions", "assertion_status_history",
    "news_events", "event_sources", "event_merge_history", "news_articles", "article_revisions",
    "article_evidence", "source_health", "pipeline_health", "pipeline_leases",
  ]) assert.ok(tables.includes(table), table);
  const columns = database.prepare("PRAGMA table_info(raw_posts)").all().map((row) => row.name);
  assert.ok(columns.includes("content_hash"));
  assert.ok(columns.includes("current_revision_id"));
  assert.ok(columns.includes("unavailable_at"));
  database.close();
});

test("raw posts and revisions enforce idempotency in D1-compatible SQLite", async () => {
  const database = await migratedDatabase();
  database.prepare(`INSERT INTO raw_posts (
    raw_post_id, source, source_post_id, caption_raw, media_type, source_permalink,
    source_published_at, first_seen_at, last_seen_at, processed, created_at, content_hash, current_revision_id
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`).run(
    "raw_stable", "fabriziorom", "post_1", "original caption", "IMAGE", "https://www.instagram.com/p/post_1/",
    "2026-08-09T01:00:00.000Z", "2026-08-09T02:00:00.000Z", "2026-08-09T02:00:00.000Z",
    "2026-08-09T02:00:00.000Z", "hash_1", "rev_1",
  );
  database.prepare(`INSERT INTO raw_post_revisions (
    revision_id, raw_post_id, revision_number, content_hash, caption_raw, media_type,
    source_permalink, source_published_at, observed_at
  ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)`).run(
    "rev_1", "raw_stable", "hash_1", "original caption", "IMAGE", "https://www.instagram.com/p/post_1/",
    "2026-08-09T01:00:00.000Z", "2026-08-09T02:00:00.000Z",
  );
  assert.throws(() => database.prepare("INSERT INTO raw_posts (raw_post_id, source, source_post_id, caption_raw, media_type, source_permalink, source_published_at, first_seen_at, last_seen_at) VALUES ('raw_2','fabriziorom','post_1',NULL,'IMAGE','https://www.instagram.com/p/x/','2026-08-09T01:00:00Z','x','x')").run(), /UNIQUE/);
  assert.throws(() => database.prepare("INSERT INTO raw_post_revisions (revision_id, raw_post_id, revision_number, content_hash, media_type, source_permalink, source_published_at, observed_at) VALUES ('rev_2','raw_stable',2,'hash_1','IMAGE','https://www.instagram.com/p/x/','2026-08-09T01:00:00Z','x')").run(), /UNIQUE/);
  const row = { ...database.prepare("SELECT raw_post_id, caption_raw, first_seen_at, processed FROM raw_posts").get() };
  assert.deepEqual(row, { raw_post_id: "raw_stable", caption_raw: "original caption", first_seen_at: "2026-08-09T02:00:00.000Z", processed: 0 });
  database.close();
});

test("public Instagram endpoint is health-only and never calls Meta", async () => {
  const database = await migratedDatabase();
  database.prepare(`INSERT INTO source_health (source, last_success_at, consecutive_failures, possible_gap)
    VALUES ('fabriziorom','2026-08-09T03:00:00.000Z',0,0),('433','2026-08-09T03:00:00.000Z',1,1)`).run();
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => { upstreamCalls += 1; throw new Error("must not call upstream"); };
  try {
    const response = await fetchWithD1("/api/instagram", database);
    const body = await response.text();
    const payload = JSON.parse(body);
    assert.equal(response.status, 200);
    assert.equal(payload.role, "internal-source-health");
    assert.deepEqual(payload.sources.map(row => row.source), ["433"]);
    assert.equal(upstreamCalls, 0);
    assert.doesNotMatch(body, /caption|permalink|token|account|authorization/i);
  } finally {
    globalThis.fetch = originalFetch;
    database.close();
  }
});

test("public news DTO includes only published article fields", async () => {
  const database = await migratedDatabase(3);
  database.prepare("INSERT INTO raw_posts (raw_post_id,source,source_post_id,caption_raw,media_type,source_permalink,source_published_at,first_seen_at,last_seen_at,processed,content_hash,current_revision_id) VALUES ('raw1','fabriziorom','p1','SECRET RAW CAPTION','IMAGE','https://www.instagram.com/p/p1/','2026-08-09T01:00:00Z','x','x',1,'h1','rev1')").run();
  database.prepare("INSERT INTO raw_post_revisions (revision_id,raw_post_id,revision_number,content_hash,caption_raw,media_type,source_permalink,source_published_at,observed_at) VALUES ('rev1','raw1',1,'h1','SECRET RAW CAPTION','IMAGE','https://www.instagram.com/p/p1/','2026-08-09T01:00:00Z','x')").run();
  database.prepare("INSERT INTO source_assertions (assertion_id,raw_post_id,revision_id,source,assertion_type,subject_text,predicate,object_text,modality,evidence_excerpt,confidence) VALUES ('assert1','raw1','rev1','fabriziorom','transfer','Player A','negotiates','Club B','reported','Player A negotiates with Club B',1)").run();
  database.prepare("INSERT INTO news_events (event_id,category,event_state,transfer_status,transfer_outcome,primary_source,person_text,to_club_text,transfer_window,event_proposition,event_key,first_source_published_at,last_source_published_at,review_state) VALUES ('event1','transfer','developing','negotiations','pending','fabriziorom','Player A','Club B','2026-summer','Player A negotiates with Club B','key','2026-08-09T01:00:00Z','2026-08-09T01:00:00Z','auto_approved')").run();
  database.prepare("INSERT INTO event_sources (event_id,raw_post_id,assertion_id,source_role,merge_confidence) VALUES ('event1','raw1','assert1','primary',1)").run();
  database.prepare("INSERT INTO news_articles (article_id,event_id,current_revision_number,article_status,published_at) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','event1',1,'published','2026-08-09T03:00:00Z')").run();
  database.prepare("INSERT INTO article_revisions (article_revision_id,article_id,revision_number,title,summary,article_status,used_assertion_ids_json,provider,model,prompt_version,schema_version,generated_at,published_at) VALUES ('ar1','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',1,'Player A 與 Club B 正在談判。','Player A 與 Club B 正在談判。','published','[\"assert1\"]','gemini','gemini-3.5-flash-lite','v1','v1','2026-08-09T03:00:00Z','2026-08-09T03:00:00Z')").run();
  database.prepare("UPDATE raw_post_revisions SET caption_raw='SECRET RAW CAPTION. Player A negotiates with Club B.'").run();
  database.prepare("INSERT INTO article_evidence VALUES ('ar1','assert1',?)").run(JSON.stringify({ field: "summary", text: "Player A 與 Club B 正在談判。" }));
  const before = database.prepare("SELECT * FROM article_revisions").get();
  assert.equal("public_snapshot_json" in before, false);
  database.exec(await readFile(path.join(projectRoot, "drizzle/0004_news_public_snapshot.sql"), "utf8"));
  const after = database.prepare("SELECT * FROM article_revisions").get();
  assert.deepEqual({ ...after }, { ...before, public_snapshot_json: null });
  for (const {tag} of JSON.parse(await readFile(path.join(projectRoot,"drizzle/meta/_journal.json"),"utf8")).entries.slice(5))
    database.exec(await readFile(path.join(projectRoot,"drizzle",tag+".sql"),"utf8"));
  assert.deepEqual((await (await fetchWithD1("/api/news", database)).json()).articles,[]);
  database.exec(`INSERT INTO raw_post_observations VALUES ('obs','raw1','rev1',1,'op','content','now');
    UPDATE raw_posts SET current_observation_id='obs';
    UPDATE source_assertions SET observation_id='obs';
    INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES ('news-grant:fabriziorom','mock','now','2099-01-01T00:00:00.000Z'), ('news-observation:obs','mock','now','2099-01-01T00:00:00.000Z')`);
  const response = await fetchWithD1("/api/news", database);
  const body = await response.text();
  const payload = JSON.parse(body);
  assert.equal(response.status, 200);
  assert.equal(payload.articles.length, 1);
  assert.deepEqual(Object.keys(payload.articles[0]).sort(), ["category","clubs","competitions","id","players","published_at","source","sources","subcategory","summary","title","transfer","updated_at"]);
  assert.doesNotMatch(body, /SECRET RAW CAPTION|assert1|prompt|confidence|processing|content_hash/i);
  database.close();
});

test("Secrets and provider logic stay out of client assets, HTML and examples", async () => {
  const envExample = await readFile(path.join(projectRoot, ".env.example"), "utf8");
  const clientFiles = await listFiles(path.join(projectRoot, "dist", "client"));
  for (const identifier of SECRET_IDENTIFIERS) assert.doesNotMatch(envExample, new RegExp(identifier, "i"));
  for (const file of clientFiles) {
    const text = (await readFile(file)).toString("utf8");
    for (const identifier of SECRET_IDENTIFIERS) assert.doesNotMatch(text, new RegExp(identifier, "i"), file);
    assert.doesNotMatch(text, /graph\.facebook\.com|generativelanguage\.googleapis\.com|business_discovery|x-goog-api-key/i, file);
  }
  const serverFiles = ["lib/meta-instagram.server.ts", "lib/ai/gemini.server.ts", "lib/raw-posts.server.ts", "lib/news/sidecar.server.ts"];
  for (const file of serverFiles) {
    const text = await readFile(path.join(projectRoot, file), "utf8");
    assert.match(text, /^import "server-only";/);
    assert.doesNotMatch(text, /console\.(?:log|info|warn|error|debug)/);
  }
});

test("0004 adds only nullable snapshot text on a fresh database and follows 0003 in Drizzle", async t => {
  const db = await migratedDatabase(4);
  t.after(() => db.close());
  const column = db.prepare("PRAGMA table_info(article_revisions)").all().find(c => c.name === "public_snapshot_json");
  assert.equal(column.type.toUpperCase(), "TEXT");
  assert.equal(column.notnull, 0);
  assert.equal(column.dflt_value, null);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  const meta = async name => JSON.parse(await readFile(path.join(projectRoot, "drizzle/meta", name + ".json"), "utf8"));
  const previous = await meta("0003_snapshot"), next = await meta("0004_snapshot");
  assert.equal((await meta("_journal")).entries[4].tag, "0004_news_public_snapshot");
  assert.equal(next.prevId, previous.id);
  const columns = next.tables.article_revisions.columns;
  assert.equal(columns.public_snapshot_json.notNull, false);
  assert.equal(columns.public_snapshot_json.type, "text");
  delete columns.public_snapshot_json;
  assert.deepEqual(next.tables, previous.tables);
});

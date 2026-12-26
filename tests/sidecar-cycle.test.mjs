import assert from "node:assert/strict";
import test from "node:test";

const compiled = new URL("../sidecar/.wrangler/sidecar-compiled/index.js", import.meta.url);
compiled.searchParams.set("test", `${process.pid}-${Date.now()}`);
const { default: worker, runScheduledCycle } = await import(compiled.href);

function geminiResponse(value) {
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 5 } });
}

for (const writerFailure of [false, "upstream", "evidence"]) test("scheduled sidecar sends verified analysis, writerFailure=" + writerFailure, async () => {
  const calls = [];
  let finalPayload = null;
  const analysis = {
    decision: "keep", reason_codes: ["transfer_report"],
    assertions: [{ assertion_type: "transfer", subject_text: "Player A", predicate: "could_join", object_text: "Club B", modality: "possible", evidence_excerpt: "Player A could join Club B", confidence: 0.9 }],
    event_candidates: [{ category: "transfer", subcategory: null, players: ["Player A"], clubs: ["Club B"], competitions: [], from_club: null, to_club: "Club B", transfer_status: "rumour", bid_status: "none", transfer_outcome: "pending", agreement_scope: null, official_basis: null, transfer_fee: null, contract_length: null, event_proposition: "Player A could join Club B", assertion_indexes: [0] }],
  };
  const fetcher = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input.toString());
    calls.push({ host: url.hostname, path: url.pathname, fields: url.searchParams.get("fields"), method: init.method ?? "GET", authorization: new Headers(init.headers).has("authorization") });
    if (url.hostname === "example.com") return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/state")) return Response.json({ status: "ok", protocol: 2, lease_token: "lease-1", ai_probe_required: true, sources: [
      { source: "433", fetch_id:"fetch-433", watermark_post_id: null, watermark_published_at: null, next_cursor: null, possible_gap: false },
      { source: "fabriziorom", fetch_id:"fetch-fabriziorom", watermark_post_id: null, watermark_published_at: null, next_cursor: "cursor_ABC-123", possible_gap: true },
    ] });
    if (url.hostname === "graph.facebook.com") return Response.json({ business_discovery: { media: { data: [], paging: { cursors: {} } } } });
    if (url.hostname === "generativelanguage.googleapis.com" && url.pathname === "/") return new Response(null, { status: 404 });
    if (url.pathname.endsWith("/ingest")) {
      const body = JSON.parse(init.body);
      if (body.action === "authorize") {
        assert.ok(!body.caption && !body.analysis && !body.assertions);
        calls.at(-1).preflight=body.stage;
        return Response.json({status:"ok",result:{authorized:true}});
      }
      if (body.action === "prepare") return Response.json({ status: "ok", result: { observed_posts: 0, tasks: [{ run_id: "run-1", generation: "generation-1", observation_id:"obs1",observation_seq:1,content_hash:"hash", revision_id: "rev-1", source: "fabriziorom", source_post_timestamp: "2026-08-09T13:00:00.000Z", caption: "Player A could join Club B" }] } });
      if (body.action === "evidence") assert.equal(body.generation, "generation-1");
      if (body.action === "evidence") return Response.json({ result: [{ event_key: "transfer|player a||club b||2026-summer", assertions: [{ assertion_id: "stable-fixture-id", supported_claim: "Player A 可能加盟 Club B。" }] }] });
      assert.equal(body.results[0].generation, "generation-1");
      finalPayload = body;
      return Response.json({ status: "ok", result: { succeeded: 1 } });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      const body = JSON.parse(init.body);
      const system = body.systemInstruction.parts[0].text;
      if (system.includes("requested structured object")) return geminiResponse({ ok: true });
      if (system.includes("source-assertion extraction engine")) return geminiResponse({ assertions: analysis.assertions });
      if (system.includes("event proposal engine")) return geminiResponse({ event_candidates: analysis.event_candidates });
      if (system.includes("extraction engine")) return geminiResponse({ decision: analysis.decision, reason_codes: analysis.reason_codes });
      assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), {assertions:[{assertion_id:"stable-fixture-id",supported_claim:"Player A 可能加盟 Club B。"}]});
      if (writerFailure === "evidence") return geminiResponse({ title: "unverified", summary: "unverified", used_assertion_ids: ["stable-fixture-id"] });
      if (writerFailure === "upstream") return Response.json({ error: { code: 503, status: "UNAVAILABLE" } }, { status: 503 });
      return geminiResponse({ title: "Player A 可能加盟 Club B。", summary: "Player A 可能加盟 Club B。", used_assertion_ids: ["stable-fixture-id"] });
    }
    throw new Error("unexpected fetch");
  };
  const result = await runScheduledCycle({
    SITES_INTERNAL_BASE_URL: "https://football-competition-guide-tw.jimmy484002.chatgpt.site",
    META_PAGE_ACCESS_TOKEN: "local-meta-token", META_IG_BUSINESS_ACCOUNT_ID: "1234567890", META_GRAPH_VERSION: "v23.0",
    GEMINI_API_KEY: "local-gemini-key", NEWS_SIDECAR_TOKEN: "local-sidecar-token",
  }, fetcher);
  if (writerFailure) {
    const billed = writerFailure === "upstream" ? 3 : 4;
    assert.deepEqual(finalPayload.results[0].usage, { inputTokens: billed * 4, outputTokens: billed * 5 });
    assert.equal(result.processing[0].stage, "article");
    assert.equal(finalPayload.results[0].error.retryable, writerFailure === "upstream");
    assert.equal(result.processing[0].http_status, writerFailure === "upstream" ? 503 : 200);
    assert.equal(result.processing[0].output_failure, writerFailure === "upstream" ? undefined : "evidence_mismatch");
    assert.deepEqual(finalPayload.results[0].analysis.event_candidates, analysis.event_candidates);
    assert.deepEqual(finalPayload.results[0].articles, []);
    return;
  }
  assert.deepEqual(result, {
    busy: false, observed: 0, tasks: 1, succeeded: 1,
    sources: [
      { source: "fabriziorom", success: true, error_class: null, http_status: null, provider_code: null },
      { source: "433", success: true, error_class: null, http_status: null, provider_code: null },
    ],
    ai_probe: { status: "completed", stage: null, error_class: null, retryable: false, http_status: null, google_code: null, google_status: null },
    processing: [{ status: "completed", stage: null, error_class: null, retryable: false, http_status: null, google_code: null, google_status: null }],
  });
  const metaCalls = calls.filter((call) => call.host === "graph.facebook.com");
  assert.equal(metaCalls.length, 2);
  assert.match(metaCalls[0].fields, /media\.limit\(12\)\.after\(cursor_ABC-123\)/);
  assert.doesNotMatch(metaCalls[0].fields, /["']/);
  assert.equal(calls.filter((call) => call.host === "generativelanguage.googleapis.com").length, 5);
  assert.equal(calls.filter((call) => call.host.endsWith(".chatgpt.site") && !call.preflight).length, 4);
  assert.deepEqual(calls.flatMap(call=>call.preflight?[call.preflight]:[]),
    ["meta","meta","probe","analysis","assertions","events","article"]);
  assert.ok(calls.filter((call) => call.host.endsWith(".chatgpt.site")).every((call) => call.authorization));
  assert.equal(finalPayload.action, "results");
  assert.equal(finalPayload.ai_probe.ok, true);
  assert.equal(finalPayload.results[0].analysis.decision, "keep");
  assert.deepEqual(finalPayload.results[0].articles[0].used_assertion_ids, ["stable-fixture-id"]);
});

test("Meta 4xx never retries with a query credential", async () => {
  const calls = [];
  const fetcher = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input.toString());
    calls.push({ host: url.hostname, authorization: new Headers(init.headers).has("authorization"), queryAuth: url.searchParams.has("access_token") });
    if (url.hostname === "example.com") return new Response(null, { status: 204 });
    if (url.hostname === "generativelanguage.googleapis.com" && url.pathname === "/") return new Response(null, { status: 404 });
    if (url.hostname === "graph.facebook.com" && url.pathname === "/") return new Response(null, { status: 400 });
    if (url.pathname.endsWith("/state")) return Response.json({ status: "ok", protocol: 2, lease_token: "lease-2", ai_probe_required: false, sources: [
      { source: "433", fetch_id:"fetch-433", watermark_post_id: null, watermark_published_at: null, next_cursor: null, possible_gap: false },
      { source: "fabriziorom", fetch_id:"fetch-fabriziorom", watermark_post_id: null, watermark_published_at: null, next_cursor: null, possible_gap: false },
    ] });
    if (url.hostname === "graph.facebook.com") return Response.json({ error: { code: 100 } }, { status: 400 });
    if (url.pathname.endsWith("/ingest")) {
      const body = JSON.parse(init.body);
      if (body.action === "authorize") {
        assert.ok(!body.caption && !body.analysis && !body.assertions);
        calls.at(-1).preflight=body.stage;
        return Response.json({status:"ok",result:{authorized:true}});
      }
      if (body.action === "prepare") return Response.json({ status: "ok", result: { observed_posts: 0, tasks: [] } });
      return Response.json({ status: "ok", result: { succeeded: 0 } });
    }
    throw new Error("unexpected fetch");
  };
  const result = await runScheduledCycle({
    SITES_INTERNAL_BASE_URL: "https://football-competition-guide-tw.jimmy484002.chatgpt.site",
    META_PAGE_ACCESS_TOKEN: "local-meta-token", META_IG_BUSINESS_ACCOUNT_ID: "1234567890", META_GRAPH_VERSION: "v23.0",
    GEMINI_API_KEY: "local-gemini-key", NEWS_SIDECAR_TOKEN: "local-sidecar-token",
  }, fetcher);
  assert.equal(result.sources.every((source) => !source.success), true);
  const metaApiCalls = calls.filter((call) => call.host === "graph.facebook.com");
  assert.deepEqual(metaApiCalls.map((call) => [call.authorization, call.queryAuth]), [
    [true, false], [true, false],
  ]);
});

for (const [name, reply, error_class, http_status, retryable] of [
  ["lease conflict", () => Response.json({ error: "private-canary" }, { status: 409 }), "sites_authorization_denied", 409, false],
  ["unavailable", () => new Response("private-canary", { status: 503 }), "sites_authorization_http", 503, true],
  ["rate limit", () => new Response(null, { status: 429 }), "sites_authorization_http", 429, true],
  ["network", () => { throw new TypeError("private-canary"); }, "sites_authorization_network", null, true],
  ["broken body", () => new Response(new ReadableStream({ start(c) { c.error(new TypeError("private-canary")); } })), "sites_authorization_network", 200, true],
  ["invalid JSON", () => new Response("private-canary"), "sites_authorization_invalid", 200, false],
  ["invalid schema", () => Response.json({ status: "ok", result: { authorized: "true" } }), "sites_authorization_invalid", 200, false],
  ["explicit refusal", () => Response.json({ status: "ok", result: { authorized: false } }), "sites_authorization_denied", 200, false],
  ["redirect", () => new Response(null, { status: 302 }), "sites_authorization_http", 302, false],
]) test("P2-02 scheduled authorization stops and logs only safe fields on " + name, async t => {
  const calls = [], logs = [];
  t.mock.method(console, "log", value => logs.push(value));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const target = new URL(url);
    if (target.hostname === "test.chatgpt.site" && target.pathname.endsWith("/state")) {
      calls.push("state");
      return Response.json({ status: "ok", protocol: 2, lease_token: "private-canary", ai_probe_required: false,
        sources: ["433", "fabriziorom"].map(source => ({ source, fetch_id: source, next_cursor: null })) });
    }
    if (target.hostname === "test.chatgpt.site" && target.pathname.endsWith("/ingest")) {
      const { action, stage } = JSON.parse(init.body);
      calls.push(action + ":" + stage);
      return reply();
    }
    calls.push("unexpected provider dispatch");
    throw new Error("blocked");
  });
  let completion;
  await worker.scheduled({}, {
    SITES_INTERNAL_BASE_URL: "https://test.chatgpt.site", NEWS_SIDECAR_TOKEN: "private-canary",
    META_GRAPH_VERSION: "v23.0", META_PAGE_ACCESS_TOKEN: "private-canary",
    META_IG_BUSINESS_ACCOUNT_ID: "123456", GEMINI_API_KEY: "private-canary",
  }, { waitUntil(promise) { completion = promise; } });
  await completion;
  assert.deepEqual(calls, ["state", "authorize:meta"]);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /private-canary/);
  assert.deepEqual(JSON.parse(logs[0]), {
    event: "news_sidecar_cycle", status: "failed", failure: { error_class, retryable, http_status },
  });
});

// ---------------------------------------------------------------------------
// RPL-02 single-source protocol 3 scheduled sidecar checks (mocks only).
// ---------------------------------------------------------------------------
const ssCycleEnv = {
  SITES_INTERNAL_BASE_URL: "https://football-competition-guide-tw.jimmy484002.chatgpt.site",
  META_PAGE_ACCESS_TOKEN: "local-meta-token",
  META_IG_BUSINESS_ACCOUNT_ID: "1234567890",
  META_GRAPH_VERSION: "v23.0",
  GEMINI_API_KEY: "local-gemini-key",
  NEWS_SIDECAR_TOKEN: "local-sidecar-token",
  NEWS_SINGLE_SOURCE_MODE: "433",
  NEWS_SINGLE_SOURCE_GRANT_REF: "rpl02-cycle-grant-433",
  NEWS_SINGLE_SOURCE_GRANT_UNTIL: "2099-01-01T00:00:00.000Z",
};

test("RPL-02 scheduled protocol 3 fetches only 433 with grant headers and cursor pagination", async () => {
  const calls = [];
  let prepareBody = null;
  let finalPayload = null;
  const claim = "Player A \u53ef\u80fd\u52a0\u76df Club B\u3002";
  const analysis = {
    decision: "keep", reason_codes: ["transfer_report"],
    assertions: [{ assertion_type: "transfer", subject_text: "Player A", predicate: "could_join", object_text: "Club B", modality: "possible", evidence_excerpt: "Player A could join Club B", confidence: 0.9 }],
    event_candidates: [{ category: "transfer", subcategory: null, players: ["Player A"], clubs: ["Club B"], competitions: [], from_club: null, to_club: "Club B", transfer_status: "rumour", bid_status: "none", transfer_outcome: "pending", agreement_scope: null, official_basis: null, transfer_fee: null, contract_length: null, event_proposition: "Player A could join Club B", assertion_indexes: [0] }],
  };
  const post = {
    id: "ss-cycle-post", caption: "Player A could join Club B.", media_type: "IMAGE",
    permalink: "https://www.instagram.com/p/ss-cycle-post/", timestamp: "2026-08-09T13:00:00.000Z",
  };
  const fetcher = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input.toString());
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ host: url.hostname, path: url.pathname, search: url.search, method: init.method ?? "GET", headers, body,
      fields: url.searchParams.get("fields") });
    if (url.hostname === "example.com") return new Response(null, { status: 204 });
    if (url.hostname === "graph.facebook.com") {
      const fields = url.searchParams.get("fields") ?? "";
      assert.match(fields, /business_discovery\.username\(433\)/);
      assert.doesNotMatch(fields, /fabriziorom/);
      if (fields.includes(".after(cursor_SS-123)")) {
        return Response.json({ business_discovery: { media: { data: [post], paging: { cursors: { after: "cursor_SS-2" } } } } });
      }
      if (fields.includes(".after(cursor_SS-2)")) {
        return Response.json({ business_discovery: { media: { data: [], paging: { cursors: {} } } } });
      }
      throw new Error("unexpected_meta_cursor");
    }
    if (url.pathname.endsWith("/state")) {
      return Response.json({ status: "ok", protocol: 3, lease_token: "ss-lease", ai_probe_required: false, sources: [
        { source: "433", fetch_id: "fetch-433", watermark_post_id: null, watermark_published_at: null,
          next_cursor: "cursor_SS-123", possible_gap: true },
      ] });
    }
    if (url.pathname.endsWith("/ingest")) {
      assert.equal(body.protocol, 3);
      if (body.action === "authorize") {
        assert.equal(headers.get("x-news-protocol"), "3");
        if (body.stage === "meta") assert.equal(body.source, "433");
        return Response.json({ status: "ok", result: { authorized: true } });
      }
      if (body.action === "prepare") {
        prepareBody = body;
        return Response.json({ status: "ok", result: { observed_posts: 1, tasks: [
          { run_id: "run-ss", generation: "generation-ss", observation_id: "obs-ss", observation_seq: 1,
            content_hash: "hash-ss", revision_id: "rev-ss", source: "433",
            source_post_timestamp: "2026-08-09T13:00:00.000Z", caption: "Player A could join Club B." },
        ] } });
      }
      if (body.action === "evidence") {
        assert.equal(body.generation, "generation-ss");
        return Response.json({ status: "ok", result: [{ event_key: "transfer|player a||club b||2026-summer", assertions: [
          { assertion_id: "ss-assertion", supported_claim: claim, source: "433", current_input: true },
        ] }] });
      }
      if (body.action === "results") {
        finalPayload = body;
        return Response.json({ status: "ok", result: { succeeded: 1 } });
      }
      throw new Error("unexpected_ingest_action");
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      assert.equal(headers.get("x-goog-api-key"), "local-gemini-key");
      const system = body.systemInstruction.parts[0].text;
      if (system.includes("source-assertion extraction engine")) return geminiResponse({ assertions: analysis.assertions });
      if (system.includes("event proposal engine")) return geminiResponse({ event_candidates: analysis.event_candidates });
      if (system.includes("extraction engine")) return geminiResponse({ decision: analysis.decision, reason_codes: analysis.reason_codes });
      assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), { assertions: [
        { assertion_id: "ss-assertion", supported_claim: claim, source: "433", current_input: true },
      ] });
      return geminiResponse({ title: claim, summary: claim, used_assertion_ids: ["ss-assertion"] });
    }
    throw new Error("unexpected_fetch");
  };
  const result = await runScheduledCycle(ssCycleEnv, fetcher);
  assert.deepEqual(result, {
    busy: false, observed: 1, tasks: 1, succeeded: 1,
    sources: [{ source: "433", success: true, error_class: null, http_status: null, provider_code: null }],
    ai_probe: null,
    processing: [{ status: "completed", stage: null, error_class: null, retryable: false, http_status: null, google_code: null, google_status: null }],
  });
  const sitesCalls = calls.filter((call) => call.host.endsWith(".chatgpt.site"));
  assert.ok(sitesCalls.length >= 4);
  for (const call of sitesCalls) {
    assert.equal(call.headers.get("x-news-protocol"), "3");
    assert.equal(call.headers.get("x-news-grant-ref"), ssCycleEnv.NEWS_SINGLE_SOURCE_GRANT_REF);
    assert.equal(call.headers.get("x-news-grant-until"), ssCycleEnv.NEWS_SINGLE_SOURCE_GRANT_UNTIL);
    assert.equal(call.headers.get("authorization"), "Bearer local-sidecar-token");
  }
  const metaCalls = calls.filter((call) => call.host === "graph.facebook.com");
  assert.equal(metaCalls.length, 2);
  assert.match(metaCalls[0].fields, /media\.limit\(12\)\.after\(cursor_SS-123\)/);
  assert.match(metaCalls[1].fields, /media\.limit\(12\)\.after\(cursor_SS-2\)/);
  assert.equal(calls.filter((call) => call.host === "generativelanguage.googleapis.com").length, 4);
  assert.equal(calls.filter((call) => call.host.endsWith(".chatgpt.site") && call.body?.action === "authorize").length, 6);
  assert.equal(prepareBody.sources.length, 1);
  assert.equal(prepareBody.sources[0].source, "433");
  assert.equal(prepareBody.sources[0].pages.length, 2);
  assert.equal(prepareBody.sources[0].pages[0].cursor, "cursor_SS-123");
  assert.equal(prepareBody.sources[0].pages[1].cursor, "cursor_SS-2");
  assert.equal(prepareBody.sources[0].next_cursor, null);
  assert.equal(finalPayload.protocol, 3);
  assert.equal(finalPayload.results[0].run_id, "run-ss");
  assert.equal(finalPayload.results[0].generation, "generation-ss");
  assert.equal(finalPayload.results[0].articles[0].title, claim);
  assert.equal(finalPayload.results[0].articles[0].summary, claim);
  assert.ok(!JSON.stringify(calls.filter((call) => call.body?.action === "prepare")).toLowerCase().includes("fabriziorom"));
});

test("RPL-02 protocol 3 rejects mismatched state or foreign tasks before provider calls", async () => {
  const baseState = {
    status: "ok", protocol: 3, lease_token: "ss-lease", ai_probe_required: false,
    sources: [{ source: "433", fetch_id: "fetch-433", watermark_post_id: null, watermark_published_at: null, next_cursor: null, possible_gap: false }],
  };
  const badStates = [
    { ...baseState, protocol: 2 },
    { ...baseState, sources: [...baseState.sources, { ...baseState.sources[0], source: "fabriziorom", fetch_id: "fetch-fabriziorom" }] },
    { ...baseState, sources: [{ ...baseState.sources[0], source: "fabriziorom", fetch_id: "fetch-fabriziorom" }] },
    { ...baseState, sources: [{ ...baseState.sources[0], fetch_id: "" }] },
  ];
  for (const state of badStates) {
    const calls = [];
    const fetcher = async (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url ?? input.toString());
      calls.push({ host: url.hostname, path: url.pathname, headers: new Headers(init.headers) });
      if (url.pathname.endsWith("/state")) return Response.json(state);
      throw new Error("provider_call_after_invalid_state");
    };
    await assert.rejects(runScheduledCycle(ssCycleEnv, fetcher), /sites_state_schema/);
    assert.equal(calls.length, 1, JSON.stringify(state));
    assert.equal(calls[0].headers.get("x-news-protocol"), "3");
    assert.equal(calls[0].headers.get("x-news-grant-ref"), ssCycleEnv.NEWS_SINGLE_SOURCE_GRANT_REF);
    assert.equal(calls[0].headers.get("x-news-grant-until"), ssCycleEnv.NEWS_SINGLE_SOURCE_GRANT_UNTIL);
  }

  const calls = [];
  const fetcher = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input.toString());
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ host: url.hostname, path: url.pathname, body });
    if (url.pathname.endsWith("/state")) return Response.json(baseState);
    if (url.hostname === "graph.facebook.com") {
      return Response.json({ business_discovery: { media: { data: [], paging: { cursors: {} } } } });
    }
    if (url.pathname.endsWith("/ingest")) {
      if (body.action === "authorize") return Response.json({ status: "ok", result: { authorized: true } });
      if (body.action === "prepare") return Response.json({ status: "ok", result: { observed_posts: 0, tasks: [
        { run_id: "run-foreign", generation: "gen-foreign", observation_id: "obs-foreign", observation_seq: 1,
          content_hash: "hash-foreign", revision_id: "rev-foreign", source: "fabriziorom",
          source_post_timestamp: "2026-08-09T13:00:00.000Z", caption: "Player A could join Club B." },
      ] } });
    }
    throw new Error("provider_call_after_foreign_task");
  };
  await assert.rejects(runScheduledCycle(ssCycleEnv, fetcher), /sites_prepare_schema/);
  assert.equal(calls.filter((call) => call.host === "generativelanguage.googleapis.com").length, 0);
  assert.equal(calls.filter((call) => call.body?.action === "evidence" || call.body?.action === "results").length, 0);
});

test("RPL-02 invalid or partial single-source configuration closes the cycle before any fetch", async (t) => {
  const without = (key) => {
    const copy = { ...ssCycleEnv };
    delete copy[key];
    return copy;
  };
  const invalid = [
    without("NEWS_SINGLE_SOURCE_GRANT_REF"),
    without("NEWS_SINGLE_SOURCE_GRANT_UNTIL"),
    { ...ssCycleEnv, NEWS_SINGLE_SOURCE_MODE: "fabriziorom" },
    { ...ssCycleEnv, NEWS_SINGLE_SOURCE_GRANT_REF: "bad ref" },
    { ...ssCycleEnv, NEWS_SINGLE_SOURCE_GRANT_UNTIL: "2099-01-01T00:00:00Z" },
    { ...ssCycleEnv, NEWS_SINGLE_SOURCE_GRANT_UNTIL: "2020-01-01T00:00:00.000Z" },
  ];
  for (const env of invalid) {
    const calls = [];
    await assert.rejects(runScheduledCycle(env, async (input) => {
      calls.push(String(input));
      throw new Error("blocked");
    }), /configuration_single_source/);
    assert.deepEqual(calls, []);
  }
  const logs = [];
  let fetchCalls = 0;
  t.mock.method(console, "log", (value) => logs.push(value));
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalls += 1;
    throw new Error("blocked");
  });
  let completion;
  await worker.scheduled({}, without("NEWS_SINGLE_SOURCE_GRANT_REF"), { waitUntil(promise) { completion = promise; } });
  await completion;
  assert.equal(fetchCalls, 0);
  assert.deepEqual(JSON.parse(logs[0]), {
    event: "news_sidecar_cycle", status: "failed",
    failure: { error_class: "configuration_single_source", retryable: false, http_status: null },
  });
});

test("RPL-02 protocol 3 stops safely on Gemini quota exhaustion without evidence or publication", async () => {
  const calls = [];
  let finalPayload = null;
  const fetcher = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input.toString());
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ host: url.hostname, path: url.pathname, body });
    if (url.pathname.endsWith("/state")) {
      return Response.json({ status: "ok", protocol: 3, lease_token: "ss-lease-q", ai_probe_required: false, sources: [
        { source: "433", fetch_id: "fetch-433", watermark_post_id: null, watermark_published_at: null,
          next_cursor: null, possible_gap: false },
      ] });
    }
    if (url.hostname === "graph.facebook.com") {
      return Response.json({ business_discovery: { media: { data: [{
        id: "ss-quota", caption: "Player A could join Club B.", media_type: "IMAGE",
        permalink: "https://www.instagram.com/p/ss-quota/", timestamp: "2026-08-09T13:00:00.000Z",
      }], paging: { cursors: {} } } } });
    }
    if (url.pathname.endsWith("/ingest")) {
      assert.equal(body.protocol, 3);
      if (body.action === "authorize") return Response.json({ status: "ok", result: { authorized: true } });
      if (body.action === "prepare") return Response.json({ status: "ok", result: { observed_posts: 1, tasks: [
        { run_id: "run-q", generation: "gen-q", observation_id: "obs-q", observation_seq: 1,
          content_hash: "hash-q", revision_id: "rev-q", source: "433",
          source_post_timestamp: "2026-08-09T13:00:00.000Z", caption: "Player A could join Club B." },
      ] } });
      if (body.action === "evidence") throw new Error("evidence_must_not_be_called");
      if (body.action === "results") {
        finalPayload = body;
        return Response.json({ status: "ok", result: { succeeded: 0 } });
      }
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      return Response.json({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } },
        { status: 429, headers: { "x-ratelimit-reason": "quota" } });
    }
    throw new Error("unexpected_fetch");
  };
  const result = await runScheduledCycle(ssCycleEnv, fetcher);
  assert.equal(result.succeeded, 0);
  assert.equal(result.tasks, 1);
  assert.deepEqual(result.sources.map((source) => source.source), ["433"]);
  assert.deepEqual(result.processing, [{
    status: "retryable", stage: "analysis", error_class: "quota_exhausted", retryable: true,
    http_status: 429, google_code: 429, google_status: "RESOURCE_EXHAUSTED",
  }]);
  assert.equal(calls.filter((call) => call.host === "generativelanguage.googleapis.com").length, 1);
  assert.equal(calls.filter((call) => call.body?.action === "evidence").length, 0);
  assert.equal(finalPayload.protocol, 3);
  assert.equal(finalPayload.results.length, 1);
  assert.equal(finalPayload.results[0].error.error_class, "quota_exhausted");
  assert.equal(finalPayload.results[0].error.retryable, true);
  assert.deepEqual(finalPayload.results[0].articles, []);
  assert.equal(finalPayload.results[0].analysis, null);
});

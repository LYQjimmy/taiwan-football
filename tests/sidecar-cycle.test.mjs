import assert from "node:assert/strict";
import test from "node:test";

const compiled = new URL("../sidecar/.wrangler/sidecar-compiled/index.js", import.meta.url);
compiled.searchParams.set("test", `${process.pid}-${Date.now()}`);
const { runScheduledCycle } = await import(compiled.href);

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

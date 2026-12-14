import assert from "node:assert/strict";
import test from "node:test";
import { build } from "vite";
import Ajv from "ajv";
import { runScheduledCycle } from "../sidecar/.wrangler/sidecar-compiled/index.js";

// Load the actual server adapter, with no credentials or Worker environment.
const bundle = await build({
  configFile: false, logLevel: "silent",
  define: { "process.env": JSON.stringify({ GEMINI_API_KEY: "synthetic" }) },
  plugins: [{ name: "test-server-only",
    resolveId(id) { if (id === "server-only") return "\0empty"; },
    load(id) { if (id === "\0empty") return "export {}"; },
  }],
  build: { write: false, target: "es2022",
    lib: { entry: "lib/ai/gemini.server.ts", formats: ["es"] },
    rollupOptions: { external: ["cloudflare:workers"] },
  },
});
const code = bundle[0].output.find(item => item.isEntry).code;
const { GeminiProvider } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
const input = { source: "433", caption: "Player A could join Club B.", source_post_timestamp: "2026-08-09T00:00:00Z" };
const claim = { assertion_type: "transfer", subject_text: "Player A", object_text: "Club B",
  predicate: "could_join", evidence_excerpt: input.caption, modality: "possible", confidence: 0.9 };
const decision = { decision: "keep", reason_codes: ["transfer_report"] };
const event = {
  category: "transfer", subcategory: null, players: ["Player A"], clubs: ["Club B"], competitions: [],
  from_club: null, to_club: "Club B", transfer_status: "rumour", bid_status: "none", transfer_outcome: "pending",
  agreement_scope: null, official_basis: null, transfer_fee: null, contract_length: null,
  event_proposition: input.caption, assertion_indexes: [0],
};
const analysis = { ...decision, assertions: [claim], event_candidates: [event] };

const text = value => ({ text: JSON.stringify(value) });
const packet = (...parts) => ({ candidates: [{ finishReason: "STOP", content: { parts } }] });
const signed = value => packet(
  { thought: true, text: "private-thought-canary" },
  { ...text(value), thought: false, thoughtSignature: "synthetic-signature-canary" },
);
const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent";

// Validate the synthetic reply against the actual outgoing schema, including
// additionalProperties. The decision response never supplies downstream data.
function mockSite(t, responses) {
  const ajv = new Ajv();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, endpoint);
    const body = JSON.parse(init.body);
    const schema = body.generationConfig.responseJsonSchema;
    const value = responses[calls.length];
    assert.ok(ajv.validate(schema, value), ajv.errorsText());
    calls.push({ schema, input: JSON.parse(body.contents[0].parts[0].text) });
    return Response.json({ ...signed(value), usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 5 } });
  });
  return calls;
}

test("RUNTIME-04 site combines schema-valid signed replies and forwards verified quotes only", async t => {
  const provider = new GeminiProvider();
  const article = { title: "A", summary: "B", used_assertion_ids: ["id"] };
  const calls = mockSite(t, [decision, { assertions: [claim] }, { event_candidates: [event] }, article]);
  const result = await provider.analyzeRawPost(input);
  assert.deepEqual(result.value, analysis);
  assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 15 });
  assert.deepEqual((await provider.writeArticle({ assertions: [] })).value, article);
  assert.deepEqual(calls.map(c => c.schema.required), [
    ["decision", "reason_codes"], ["assertions"], ["event_candidates"], ["title", "summary", "used_assertion_ids"],
  ]);
  assert.equal(calls[0].schema.additionalProperties, false);
  assert.ok(!("maxItems" in calls[1].schema.properties.assertions));
  assert.deepEqual(calls[2].input, { input, assertions: [{
    evidence_excerpt: input.caption, subject_text: "Player A", object_text: "Club B", modality: "possible",
  }] });
  assert.doesNotMatch(JSON.stringify({ calls, result }), /canary/);
});

for (const outcome of ["reject", "needs_review"]) test("RUNTIME-04 site stops on " + outcome, async t => {
  const response = { decision: outcome, reason_codes: ["editorial"] };
  const calls = mockSite(t, [response]);
  const result = await new GeminiProvider().analyzeRawPost(input);
  assert.equal(calls.length, 1);
  assert.deepEqual(result.value, { ...response, assertions: [], event_candidates: [] });
});

test("RUNTIME-04 site stops only after receiving an actual empty assertions array", async t => {
  const calls = mockSite(t, [decision, { assertions: [] }]);
  const result = await new GeminiProvider().analyzeRawPost(input);
  assert.equal(calls.length, 2);
  assert.deepEqual(result.value, { ...decision, assertions: [], event_candidates: [] });
});

test("RUNTIME-04 site normalizes the provider's missing object marker before events", async t => {
  const calls = mockSite(t, [decision, { assertions: [{ ...claim, object_text: "" }] }, { event_candidates: [] }]);
  const { value } = await new GeminiProvider().analyzeRawPost(input);
  assert.equal(value.assertions[0].object_text, null);
  assert.equal(calls[2].input.assertions[0].object_text, null);
});

for (const [name, payload, reason, stage = "analysis"] of [
  ["empty signature", packet({ ...text(decision), thoughtSignature: "" }), "part_structure"],
  ["multiple candidates", { candidates: [{}, {}] }, "candidate_count"],
  ["empty candidates", { candidates: [] }, "candidate_count"],
  ["truncated", { candidates: [{ finishReason: "MAX_TOKENS" }] }, "finish_reason"],
  ["tool inside thought", packet({ thought: true, text: "x", functionCall: {} }, text(decision)), "part_structure"],
  ["unknown part key", packet({ ...text(decision), unexpected: true }), "part_structure"],
  ["bad signature type", packet({ ...text(decision), thoughtSignature: 42 }), "part_structure"],
  ["bad thought type", packet({ ...text(decision), thought: "false" }), "part_structure"],
  ["only thought", packet({ ...text(decision), thought: true }), "missing_answer"],
  ["invalid JSON", packet({ text: "private-canary{" }), "json_parse"],
  ["unsafe data", packet(text({ ...decision, tools: [] })), "unsafe_output"],
  ["unexpected full analysis", signed(analysis), "business_rule"],
  ["missing assertions", signed({}), "data_type", "assertions"],
  ["wrong type", signed({ assertions: [{ ...claim, confidence: "1" }] }), "data_type", "assertions"],
  ["bad confidence", signed({ assertions: [{ ...claim, confidence: 2 }] }), "business_rule", "assertions"],
  ["31 assertions", signed({ assertions: Array(31).fill(claim) }), "business_rule", "assertions"],
  ["unsupported quote", signed({ assertions: [{ ...claim, evidence_excerpt: "absent" }] }), "evidence_mismatch", "assertions"],
  ["missing events", signed({}), "data_type", "events"],
  ["bad event index", signed({ event_candidates: [{ ...event, assertion_indexes: [1] }] }), "business_rule", "events"],
]) test("runtime site rejects " + name, async t => {
  const stages = [];
  const order = ["analysis", "assertions", "events"];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const fields = JSON.parse(init.body).generationConfig.responseJsonSchema.properties;
    const current = fields.decision ? "analysis" : fields.assertions ? "assertions" : "events";
    stages.push(current);
    if (current === stage) return Response.json(payload);
    return Response.json(signed(fields.decision ? decision : { assertions: [claim] }));
  });
  await assert.rejects(new GeminiProvider().analyzeRawPost(input), error => {
    assert.deepEqual(stages, order.slice(0, order.indexOf(stage) + 1));
    assert.equal(error.errorClass, "schema_invalid");
    assert.equal(error.retryable, false);
    assert.equal(error.metadata.httpStatus, 200);
    assert.equal(error.metadata.outputFailure, reason);
    assert.equal(error.persistedClass(), "schema_invalid:http_200:" + reason);
    assert.doesNotMatch(JSON.stringify(error), /canary/);
    return true;
  });
});

// Mock transport only. The compiled Worker constructs requests and validates responses.
async function cycle(reply) {
  const env = { SITES_INTERNAL_BASE_URL: "https://test.chatgpt.site", NEWS_SIDECAR_TOKEN: "synthetic",
    META_PAGE_ACCESS_TOKEN: "synthetic", META_GRAPH_VERSION: "v23.0", META_IG_BUSINESS_ACCOUNT_ID: "123456",
    GEMINI_API_KEY: "synthetic" };
  let schema, final, events = 0;
  const sent = [];
  const result = await runScheduledCycle(env, async (url, init) => {
    const u = new URL(url);
    const body = init.body && JSON.parse(init.body);
    sent.push(body);
    if (u.hostname === "graph.facebook.com") return Response.json({ business_discovery: { media: { data: [] } } });
    if (u.hostname === "test.chatgpt.site") {
      if (!body) return Response.json({ status: "ok", lease_token: "test", ai_probe_required: false,
        sources: ["433", "fabriziorom"].map(source => ({ source, next_cursor: null })) });
      if (body.action === "prepare") return Response.json({ result: { observed_posts: 1, tasks: [
        { ...input, run_id: "run", generation: "gen", revision_id: "rev" },
      ] } });
      if (body.action === "evidence") return Response.json({ result: [] });
      final = body;
      return Response.json({ result: { succeeded: 0 } });
    }
    assert.equal(u.href, endpoint);
    const fields = body.generationConfig.responseJsonSchema.properties;
    if (fields.decision) return Response.json(signed({ decision: "keep", reason_codes: [] }));
    if (fields.assertions) {
      schema = fields.assertions;
      return reply();
    }
    events++;
    return Response.json(signed({ event_candidates: [] }));
  });
  assert.doesNotMatch(JSON.stringify({ sent, result }), /canary/);
  return { schema, final, events, status: result.processing[0] };
}

test("runtime sidecar sends unbounded assertion schema and validates 30 signed assertions", async () => {
  const { schema, final, events } = await cycle(() => Response.json(signed({ assertions: Array(30).fill(claim) })));
  assert.ok(schema && !("maxItems" in schema));
  assert.equal(schema.items.additionalProperties, false);
  assert.deepEqual(schema.items.required.toSorted(), Object.keys(claim).toSorted());
  assert.equal(events, 1);
  assert.equal(final.results[0].analysis.assertions.length, 30);
});

for (const [name, reply, reason] of [
  ["envelope", () => new Response("not-json"), "response_json"],
  ["tool", () => Response.json(packet({ ...text({ assertions: [] }), functionCall: {} })), "part_structure"],
  ["JSON", () => Response.json(packet({ text: "private-canary{" })), "json_parse"],
  ["type", () => Response.json(signed({ assertions: [{ ...claim, modality: 1 }] })), "data_type"],
  ["modality", () => Response.json(signed({ assertions: [{ ...claim, modality: "unknown" }] })), "business_rule"],
  ["31 claims", () => Response.json(signed({ assertions: Array(31).fill(claim) })), "business_rule"],
  ["excerpt", () => Response.json(signed({ assertions: [{ ...claim, evidence_excerpt: "missing" }] })), "evidence_mismatch"],
]) test("runtime sidecar rejects " + name + " before events", async () => {
  const { events, final, status } = await cycle(reply);
  assert.equal(events, 0);
  assert.equal(status.stage, "assertions");
  assert.equal(status.http_status, 200);
  assert.equal(status.output_failure, reason);
  assert.equal(status.retryable, false);
  assert.equal(final.results[0].analysis, null);
  assert.deepEqual(final.results[0].articles, []);
  assert.equal(final.results[0].error.error_class, "schema_invalid");
  assert.ok(!("output_failure" in final.results[0].error));
});

test("runtime site combines only answer text and extracts numeric usage", async t => {
  const rejected = { decision: "reject", reason_codes: ["score"] };
  const raw = JSON.stringify(rejected);
  const response = packet({ text: raw.slice(0, 8), thoughtSignature: "synthetic-canary" },
    { text: "private-canary", thought: true }, { text: raw.slice(8) });
  response.usageMetadata = { promptTokenCount: 4, candidatesTokenCount: 5 };
  t.mock.method(globalThis, "fetch", async () => Response.json(response));
  assert.deepEqual(await new GeminiProvider().analyzeRawPost(input), {
    value: { ...rejected, assertions: [], event_candidates: [] }, usage: { inputTokens: 4, outputTokens: 5 },
  });
});

test("runtime sidecar distinguishes vendor HTTP 400 from local output failures", async () => {
  const { status, events } = await cycle(() => Response.json({
    error: { code: 400, status: "INVALID_ARGUMENT", message: "private-canary" },
  }, { status: 400 }));
  assert.equal(events, 0);
  assert.equal(status.stage, "assertions");
  assert.equal(status.http_status, 400);
  assert.equal(status.google_status, "INVALID_ARGUMENT");
  assert.equal(status.error_class, "request_invalid");
  assert.equal(status.retryable, false);
  assert.ok(!("output_failure" in status));
});

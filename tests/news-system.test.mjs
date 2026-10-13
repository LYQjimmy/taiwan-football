import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function importStandalone(relativePath) {
  const source = await readFile(path.join(root, relativePath), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

const rules = await importStandalone("lib/news/rules.ts");
const validation = await importStandalone("lib/news/validation.ts");
const geminiError = await importStandalone("lib/ai/gemini-error.ts");

function input(source, caption, timestamp = "2026-08-09T01:00:00.000Z") {
  return { source, caption, source_post_timestamp: timestamp };
}

function event(overrides = {}) {
  return {
    category: "transfer", subcategory: null, players: ["Player A"], clubs: ["Club A", "Club B"], competitions: [],
    from_club: "Club A", to_club: "Club B", transfer_status: "rumour", bid_status: "none",
    transfer_outcome: "pending", agreement_scope: null, official_basis: null, transfer_fee: null,
    contract_length: null, event_proposition: "Player A could join Club B", assertion_indexes: [0], ...overrides,
  };
}

function analysis(overrides = {}) {
  return {
    decision: "keep", reason_codes: ["transfer_report"],
    assertions: [{
      assertion_type: "transfer", subject_text: "Player A", predicate: "could_join", object_text: "Club B",
      modality: "possible", evidence_excerpt: "Player A could join Club B", confidence: 0.9,
    }],
    event_candidates: [event()], ...overrides,
  };
}

test("source-specific deterministic filters preserve Romano recall and protect 433 precision", () => {
  assert.equal(rules.deterministicEligibility(input("fabriziorom", "Player A could join Club B. Talks expected next week.")).eligible, true);
  for (const caption of [
    "Happy birthday to our legend who turns 35!",
    "GIVEAWAY: win a signed shirt. Tag a friend!",
    "Club A 2-1 Club B",
    "Watch these best goals highlights!",
    "Caption this meme — wrong answers only",
  ]) assert.equal(rules.deterministicEligibility(input("433", caption)).eligible, false, caption);
  assert.equal(rules.deterministicEligibility(input("433", "Club confirms its manager has left with immediate effect.")).eligible, true);
});

test("business invariants isolate AI proposals from source facts", () => {
  const caption = "Player A could join Club B. Here we go!";
  const hereWeGo = analysis({ event_candidates: [event({ transfer_status: "here_we_go", official_basis: "first_party_official" })] });
  const enforced = rules.enforceAnalysisInvariants(input("fabriziorom", caption), hereWeGo);
  assert.equal(enforced.event_candidates[0].transfer_status, "here_we_go");
  assert.equal(enforced.event_candidates[0].official_basis, null);
  assert.notEqual(enforced.event_candidates[0].transfer_outcome, "completed");

  const invented = analysis({ event_candidates: [event({ to_club: "Invented FC", clubs: ["Club A", "Invented FC"] })] });
  assert.equal(rules.enforceAnalysisInvariants(input("fabriziorom", caption), invented).decision, "needs_review");

  const inventedFee = analysis({ event_candidates: [event({ transfer_fee: {
    precision: "exact", amount: 80, currency: "EUR", base_fee: 80, add_ons: null, wording: "€80m",
  } })] });
  assert.equal(rules.enforceAnalysisInvariants(input("fabriziorom", caption), inventedFee).decision, "needs_review");
});

test("event matching prevents destination and transfer-window collisions", () => {
  const base = event();
  assert.equal(rules.canAutoMerge(base, event(), "2026-06-01", "2026-07-01"), true);
  assert.equal(rules.canAutoMerge(base, event({ to_club: "Club C", clubs: ["Club A", "Club C"] }), "2026-06-01", "2026-07-01"), false);
  assert.equal(rules.canAutoMerge(base, event(), "2026-01-01", "2026-07-01"), false);
});

test("structured output supports multiple event candidates and rejects invalid assertion references", () => {
  const multi = analysis({ event_candidates: [event(), event({ category: "personnel", from_club: null, to_club: null, transfer_status: null, bid_status: null, transfer_outcome: null, players: ["Coach A"], clubs: ["Club A"], event_proposition: "Coach A leaves Club A" })] });
  assert.equal(validation.parseRawPostAnalysis(multi).event_candidates.length, 2);
  assert.throws(() => validation.parseRawPostAnalysis(analysis({ event_candidates: [event({ assertion_indexes: [99] })] })), /schema_invalid/);
});

test("Gemini provider is centralized, free-model pinned, structured, and quota-safe", async () => {
  const source = await readFile(path.join(root, "lib/ai/gemini.server.ts"), "utf8");
  const contract = await readFile(path.join(root, "lib/ai/gemini-contract.ts"), "utf8");
  const sidecar = await readFile(path.join(root, "sidecar/src/index.ts"), "utf8");
  const pipeline = await readFile(path.join(root, "lib/news/pipeline.server.ts"), "utf8");
  assert.match(contract, /gemini-3\.1-flash-lite/);
  assert.match(source + sidecar, /x-goog-api-key/);
  assert.match(source + sidecar, /responseMimeType:\s*"application\/json"/);
  assert.match(source + sidecar, /responseJsonSchema/);
  assert.match(source, /response\.status === 429/);
  assert.doesNotMatch(source + sidecar, /\btemperature\s*:/);
  assert.doesNotMatch(source + sidecar, /\btopP\s*:|\btopK\s*:|\bcandidateCount\s*:|\bthinkingBudget\s*:/);
  assert.doesNotMatch(source + sidecar, /role:\s*["']model["']/);
  assert.doesNotMatch(source + sidecar, /googleSearch|\btools\s*:/);
  assert.match(pipeline, /status = "retryable"|"retryable"/);
  assert.match(pipeline, /Math\.min\(6 \* 60 \* 60/);
  assert.doesNotMatch(source + pipeline, /openai|billing|paid model|credit card/i);
});

test("Gemini failures retain only safe structured diagnostics", () => {
  assert.deepEqual(geminiError.classifyGeminiHttpError(400, null), { errorClass: "request_invalid", retryable: false });
  assert.deepEqual(geminiError.classifyGeminiHttpError(403, null), { errorClass: "permission", retryable: false });
  assert.deepEqual(geminiError.classifyGeminiHttpError(404, null), { errorClass: "model_not_found", retryable: false });
  assert.deepEqual(geminiError.classifyGeminiHttpError(429, "quota"), { errorClass: "quota_exhausted", retryable: true });
  assert.deepEqual(geminiError.classifyGeminiHttpError(503, null), { errorClass: "upstream_5xx", retryable: true });
  assert.equal(geminiError.safeGoogleStatus("INVALID_ARGUMENT"), "INVALID_ARGUMENT");
  assert.equal(geminiError.safeGoogleStatus("unsafe message"), null);
  assert.equal(
    geminiError.persistedGeminiError("request_invalid", { httpStatus: 400, googleCode: 400, googleStatus: "INVALID_ARGUMENT" }),
    "request_invalid:http_400:google_400:INVALID_ARGUMENT",
  );
});

test("public requests cannot invoke Meta or Gemini processing", async () => {
  const newsRoute = await readFile(path.join(root, "app/api/news/route.ts"), "utf8");
  const instagramRoute = await readFile(path.join(root, "app/api/instagram/route.ts"), "utf8");
  for (const route of [newsRoute, instagramRoute]) {
    assert.doesNotMatch(route, /runNewsSync|processPendingNews|getPublicInstagramPosts|GeminiProvider/);
  }
  const worker = await readFile(path.join(root, "worker/index.ts"), "utf8");
  const sidecar = await readFile(path.join(root, "sidecar/src/index.ts"), "utf8");
  assert.doesNotMatch(worker, /async scheduled|runNewsSync/);
  assert.match(sidecar, /async scheduled/);
  assert.doesNotMatch(sidecar, /async fetch\s*\(/);
});

import Ajv from "ajv";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { build } from "vite";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function importStandalone(relativePath) {
  const [bundle] = await build({ configFile: false, logLevel: "silent",
    build: { write: false, target: "es2022", lib: { entry: path.join(root, relativePath), formats: ["es"] } },
  });
  const output = bundle.output.find(item => item.isEntry).code;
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

const { NEWS_ENUMS } = await importStandalone("lib/news/vocabulary.ts");
const contract = await importStandalone("lib/ai/gemini-contract.ts");
const ajv = new Ajv();
const schemas = Object.fromEntries(["MINIMAL", "ANALYSIS", "ASSERTIONS", "EVENTS", "ARTICLE"]
  .map(stage => [stage, contract["GEMINI_" + stage + "_SCHEMA"]]));
const compiled = Object.fromEntries(Object.entries(schemas).map(([k, schema]) => [k, ajv.compile(schema)]));

test("RUNTIME-03 five schemas are closed and keep complex array limits local", () => {
  function check(schema) {
    if (schema.properties) {
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(schema.required.toSorted(), Object.keys(schema.properties).toSorted());
      for (const child of Object.values(schema.properties)) check(child);
    }
    if (schema.items) check(schema.items);
    for (const key of ["uniqueItems", "minLength", "maxLength"]) assert.ok(!(key in schema));
  }
  for (const schema of Object.values(schemas)) check(schema);
  for (const items of [schemas.ASSERTIONS.properties.assertions, schemas.EVENTS.properties.event_candidates]) {
    assert.ok(!("maxItems" in items || "minItems" in items));
  }
  assert.deepEqual(contract.minimalResult({ ok: true }), { ok: true });
  assert.ok(compiled.MINIMAL({ ok: false }));
  assert.throws(() => contract.minimalResult({ ok: false }), /schema_invalid/);
  assert.throws(() => contract.minimalResult({ ok: true, extra: true }), /schema_invalid/);
  assert.throws(() => validation.parseRawPostAnalysis(analysis({event_candidates: Array(9).fill(event())})), /schema_invalid/);
  assert.throws(() => validation.parseRawPostAnalysis(analysis({assertions: Array(31).fill(analysis().assertions[0])})), /schema_invalid/);
  const article = {title: "A", summary: "A", used_assertion_ids: ["x", "x"]};
  assert.ok(compiled.ARTICLE(article));
  assert.throws(() => validation.parseArticleProposal(article), /schema_invalid/);
});

const enumCases = {
  decision: ["ANALYSIS", schemas.ANALYSIS.properties.decision],
  predicate: ["ASSERTIONS", schemas.ASSERTIONS.properties.assertions.items.properties.predicate],
  modality: ["ASSERTIONS", schemas.ASSERTIONS.properties.assertions.items.properties.modality],
};
const eventFields = schemas.EVENTS.properties.event_candidates.items.properties;
for (const key of ["category", "transfer_status", "bid_status", "transfer_outcome", "agreement_scope", "official_basis"]) {
  enumCases[key] = ["EVENTS", eventFields[key]];
}
enumCases.precision = ["EVENTS", eventFields.transfer_fee.properties.precision];
assert.deepEqual(Object.keys(NEWS_ENUMS).sort(), Object.keys(enumCases).sort());

for (const [key, [stage, schema]] of Object.entries(enumCases)) {
  test("RUNTIME-03 Ajv and parser agree on exact values and nullability for " + key, () => {
    const nullable = !["category", "decision", "modality", "predicate", "precision"].includes(key);
    const choices = NEWS_ENUMS[key];
    assert.deepEqual(nullable ? schema.anyOf[0].enum : schema.enum, choices);
    assert.equal(new Set(choices).size, choices.length);
    const check = (value, valid) => {
      const row = analysis();
      if (key === "decision") row.decision = value;
      else if (key === "modality" || key === "predicate") row.assertions[0][key] = value;
      else if (key === "precision") row.event_candidates[0].transfer_fee = {
        precision: value, amount: null, currency: null, base_fee: null, add_ons: null, wording: "fee undisclosed",
      };
      else row.event_candidates[0][key] = value;
      const wire = Object.fromEntries(schemas[stage].required.map(k => [k, row[k]]));
      assert.equal(compiled[stage](wire), valid);
      if (key === "predicate") {
        const parse = () => validation.parseAssertions(row.assertions, "gemini");
        if (valid) assert.deepEqual(parse(), row.assertions);
        else assert.throws(parse, e => e.field === "predicate");
        return;
      }
      if (valid) assert.deepEqual(validation.parseRawPostAnalysis(row), row);
      else assert.throws(() => validation.parseRawPostAnalysis(row), error =>
        error.field === (key === "precision" ? "transfer_fee.precision" : key) && error.message === "schema_invalid");
    };
    for (const choice of choices) check(choice, true);
    for (const invalid of ["bad-canary", "null", "", " " + choices[0], choices[0].toUpperCase(), 1, false]) check(invalid, false);
    check(null, nullable);
  });
}

test("RUNTIME-05 Events requires a literal null subcategory in both Schema and parser", () => {
  assert.match(contract.GEMINI_EVENTS_SYSTEM, /subcategory must always be JSON null/i);
  for (const value of [null, "rumour", "null", "", " ", false, 0, [], {}, undefined]) {
    const row = analysis();
    const item = row.event_candidates[0];
    if (value === undefined) delete item.subcategory;
    else item.subcategory = value;
    assert.equal(compiled.EVENTS({ event_candidates: [item] }), value === null);
    if (value === null) assert.deepEqual(validation.parseRawPostAnalysis(row), row);
    else assert.throws(() => validation.parseRawPostAnalysis(row), error =>
      error.field === "subcategory" && error.message === "schema_invalid");
  }
});

test("RUNTIME-05 renderer identifies the blocking field without changing the event", async () => {
  const { renderingBlocker } = await importStandalone("lib/news/article-evidence.ts");
  const clean = event({ from_club: null, clubs: ["Club B"] });
  assert.equal(renderingBlocker(clean), null);
  for (const [field, value] of Object.entries({
    transfer_fee: { precision: "undisclosed", wording: "fee undisclosed", amount: null,
      currency: null, base_fee: null, add_ons: null },
    contract_length: "two years", official_basis: "source_reports_official",
    subcategory: "legacy", from_club: "Club A", players: ["Player A", "Player B"],
    competitions: ["League A", "League B"], clubs: ["Club A", "Club B"],
  })) {
    const candidate = { ...clean, [field]: value };
    const before = structuredClone(candidate);
    assert.equal(renderingBlocker(candidate), field);
    assert.deepEqual(candidate, before);
  }
});

const { supportedClaim } = await importStandalone("lib/news/article-evidence.ts");

test("RUNTIME-07 exact quote with an invented predicate cannot pass Gemini admission", () => {
  // Synthetic counterexample only. The original provider spelling was not retained.
  const a = { ...analysis().assertions[0], predicate: "synthetic_relation" };
  const caption = "Player A could join Club B.";
  assert.equal(supportedClaim(event(), a, caption), null);
  assert.equal(compiled.ASSERTIONS({ assertions: [a] }), false);
  assert.throws(() => validation.parseAssertions([a], "gemini"), e => e.field === "predicate");
});

test("RUNTIME-07 an exact appointment quote cannot support resignation", () => {
  const caption = "Club B appointed Player A as head coach.";
  const a = { ...analysis().assertions[0], predicate: "resigned", modality: "reported", evidence_excerpt: caption };
  assert.equal(supportedClaim(event({ category: "personnel" }), a, caption), null);
});

test("RUNTIME-07 every canonical relation matches its quoted frame and respects modality", () => {
  const cases = [
    ["could_join", "Player A could join Club B.", "possible"],
    ["negotiates", "Player A negotiates with Club B."],
    ["reached_agreement", "Player A and Club B reached an agreement."],
    ["agreed_personal_terms", "Player A agreed personal terms with Club B.", "agreed"],
    ["completed_transfer", "Player A joined Club B."],
    ["collapsed", "Player A's transfer to Club B has collapsed."],
    ["here_we_go", "Player A to Club B, here we go."],
    ["preparing", "Club B is preparing a bid for Player A."],
    ["submitted", "Club B submitted a bid for Player A."],
    ["withdrawn", "Club B withdrew its bid for Player A."],
    ["accepted", "Club B's bid for Player A was accepted."],
    ["rejected", "Club B's bid for Player A was rejected."],
    ["appointed", "Club B appointed Player A as head coach.", "reported", "personnel"],
    ["resigned", "Player A resigned as manager of Club B.", "reported", "personnel"],
    ["won", "Club B won Cup A.", "reported", "major_news"],
  ];
  assert.deepEqual([...cases.map(([key]) => key), "unsupported"].sort(), NEWS_ENUMS.predicate.toSorted());
  for (const [predicate, caption, modality = "reported", category = "transfer"] of cases) {
    const identity = event({ category, ...(category === "major_news" ? { players: [], competitions: ["Cup A"] } : {}) });
    const a = { ...analysis().assertions[0], assertion_type: category, predicate, modality, evidence_excerpt: caption,
      ...(category === "major_news" ? { subject_text: "Club B", object_text: "Cup A" } : {}) };
    assert.ok(contract.GEMINI_ASSERTIONS_SYSTEM.includes(predicate + " = "), predicate);
    assert.ok(compiled.ASSERTIONS({ assertions: [a] }), predicate);
    const [parsed] = validation.parseAssertions([a], "gemini");
    assert.deepEqual(parsed, a);
    const result = supportedClaim(identity, parsed, caption);
    assert.ok(result, predicate);
    if (predicate === "could_join") {
      assert.equal(result.text, "Player A 可能加盟 Club B。");
      assert.equal(result.facts.transfer_status, "rumour");
    }
    for (const other of ["unsupported", "invented_relation", category === "transfer" ? "appointed" : "could_join"]) {
      assert.equal(supportedClaim(identity, { ...a, predicate: other }, caption), null, predicate);
    }
    assert.equal(supportedClaim(identity, { ...a, modality: "official" }, caption), null);
  }
});

test("RUNTIME-07 legacy transfer predicates remain readable without becoming model choices", () => {
  for (const [caption, labels] of [
    ["Player A could join Club B.", ["pending", "rumour", "could join"]],
    ["Player A negotiates with Club B.", ["negotiations"]],
    ["Player A and Club B reached an agreement.", ["agreed", "agreement"]],
    ["Player A agreed personal terms with Club B.", ["personal_terms"]],
    ["Player A signed for Club B.", ["joined", "signed_for", "completed"]],
    ["Club B submitted a bid for Player A.", ["bid"]],
  ]) for (const predicate of labels) {
    const a = { ...analysis().assertions[0], modality: "reported", predicate, evidence_excerpt: caption };
    assert.ok(supportedClaim(event(), a, caption), predicate);
    assert.equal(compiled.ASSERTIONS({ assertions: [a] }), false);
    assert.throws(() => validation.parseAssertions([a], "gemini"), e => e.field === "predicate");
  }
});

const singleSource = await importStandalone("lib/news/single-source.ts");

test("RPL-02 single-source policy is default-off and fails closed for partial, invalid or expired configuration", () => {
  const now = Date.UTC(2026, 7, 16);
  const valid = {
    NEWS_SINGLE_SOURCE_MODE: "433",
    NEWS_SINGLE_SOURCE_GRANT_REF: "rpl02-grant-433",
    NEWS_SINGLE_SOURCE_GRANT_UNTIL: "2026-08-17T00:00:00.000Z",
  };
  assert.deepEqual(singleSource.singleSourcePolicy({}, now), { status: "disabled" });
  assert.deepEqual(singleSource.singleSourcePolicy(undefined, now), { status: "disabled" });
  assert.deepEqual(singleSource.singleSourcePolicy(valid, now), {
    status: "active",
    policy: { mode: "433", grantRef: valid.NEWS_SINGLE_SOURCE_GRANT_REF, grantUntil: valid.NEWS_SINGLE_SOURCE_GRANT_UNTIL },
  });
  assert.deepEqual(singleSource.sourcesForProtocol(2), ["433", "fabriziorom"]);
  assert.deepEqual(singleSource.sourcesForProtocol(3), ["433"]);

  const cases = [
    [{ NEWS_SINGLE_SOURCE_MODE: "433" }, "partial_configuration"],
    [{ NEWS_SINGLE_SOURCE_GRANT_REF: "rpl02-grant-433" }, "partial_configuration"],
    [{ NEWS_SINGLE_SOURCE_MODE: "433", NEWS_SINGLE_SOURCE_GRANT_REF: "rpl02-grant-433" }, "partial_configuration"],
    [{ ...valid, NEWS_SINGLE_SOURCE_MODE: "fabriziorom" }, "mode_invalid"],
    [{ ...valid, NEWS_SINGLE_SOURCE_MODE: "" }, "mode_invalid"],
    [{ ...valid, NEWS_SINGLE_SOURCE_GRANT_REF: "short" }, "grant_ref_invalid"],
    [{ ...valid, NEWS_SINGLE_SOURCE_GRANT_REF: "bad ref with spaces" }, "grant_ref_invalid"],
    [{ ...valid, NEWS_SINGLE_SOURCE_GRANT_REF: 123456 }, "grant_ref_invalid"],
    [{ ...valid, NEWS_SINGLE_SOURCE_GRANT_UNTIL: "2026-08-17" }, "grant_until_invalid"],
    [{ ...valid, NEWS_SINGLE_SOURCE_GRANT_UNTIL: "2026-08-17T00:00:00Z" }, "grant_until_invalid"],
    [{ ...valid, NEWS_SINGLE_SOURCE_GRANT_UNTIL: "not-a-date" }, "grant_until_invalid"],
    [{ ...valid, NEWS_SINGLE_SOURCE_GRANT_UNTIL: valid.NEWS_SINGLE_SOURCE_GRANT_UNTIL }, "grant_expired"],
    [{ ...valid, NEWS_SINGLE_SOURCE_GRANT_UNTIL: "2026-08-15T23:59:59.999Z" }, "grant_expired"],
  ];
  for (const [env, reason] of cases) {
    const expired = env.NEWS_SINGLE_SOURCE_GRANT_UNTIL === valid.NEWS_SINGLE_SOURCE_GRANT_UNTIL;
    const result = singleSource.singleSourcePolicy(env, expired ? Date.parse(valid.NEWS_SINGLE_SOURCE_GRANT_UNTIL) : now);
    assert.deepEqual(result, { status: "invalid", reason }, JSON.stringify(env));
  }
  // No single-source variable at all keeps the legacy protocol. Any variable
  // that opts in must never silently fall back on invalid or expired input.
  const headers = new Headers({ "x-news-protocol": "2" });
  assert.equal(singleSource.protocolForRequest(headers, {}, now).ok, true);
  assert.equal(singleSource.protocolForRequest(headers, {}, now).protocol, 2);
});

test("RPL-02 protocol agreement gate rejects cross-protocol and mismatched grant requests", () => {
  const now = Date.UTC(2026, 7, 16);
  const policy = {
    NEWS_SINGLE_SOURCE_MODE: "433",
    NEWS_SINGLE_SOURCE_GRANT_REF: "rpl02-grant-433",
    NEWS_SINGLE_SOURCE_GRANT_UNTIL: "2026-08-17T00:00:00.000Z",
  };
  const headers = values => new Headers(values);
  const matching = { "x-news-protocol": "3", "x-news-grant-ref": policy.NEWS_SINGLE_SOURCE_GRANT_REF,
    "x-news-grant-until": policy.NEWS_SINGLE_SOURCE_GRANT_UNTIL };

  assert.deepEqual(singleSource.protocolForRequest(headers({ "x-news-protocol": "2" }), {}, now),
    { ok: true, protocol: 2 });
  for (const request of [headers({}), headers({ "x-news-protocol": "1" }), headers({ "x-news-protocol": "3" })]) {
    assert.deepEqual(singleSource.protocolForRequest(request, {}, now),
      { ok: false, status: 400, error: "protocol_required" });
  }
  assert.deepEqual(singleSource.protocolForRequest(headers({
    "x-news-protocol": "2",
    "x-news-grant-ref": matching["x-news-grant-ref"],
    "x-news-grant-until": matching["x-news-grant-until"],
  }), policy, now), { ok: false, status: 400, error: "protocol_required" });
  assert.deepEqual(singleSource.protocolForRequest(headers({ "x-news-protocol": "3" }), {}, now),
    { ok: false, status: 400, error: "protocol_required" });
  for (const request of [
    headers({ "x-news-protocol": "3" }),
    headers({ "x-news-protocol": "3", "x-news-grant-ref": "wrong-grant-ref", "x-news-grant-until": matching["x-news-grant-until"] }),
    headers({ "x-news-protocol": "3", "x-news-grant-ref": matching["x-news-grant-ref"], "x-news-grant-until": "2026-08-18T00:00:00.000Z" }),
  ]) {
    assert.deepEqual(singleSource.protocolForRequest(request, policy, now),
      { ok: false, status: 403, error: "grant_required" });
  }
  assert.deepEqual(singleSource.protocolForRequest(headers(matching), policy, now), {
    ok: true, protocol: 3,
    policy: { mode: "433", grantRef: policy.NEWS_SINGLE_SOURCE_GRANT_REF, grantUntil: policy.NEWS_SINGLE_SOURCE_GRANT_UNTIL },
  });
  const invalidEnvironments = [
    { NEWS_SINGLE_SOURCE_MODE: "433" },
    { ...policy, NEWS_SINGLE_SOURCE_GRANT_REF: "bad ref" },
    { ...policy, NEWS_SINGLE_SOURCE_GRANT_UNTIL: "2026-08-01T00:00:00.000Z" },
  ];
  for (const env of invalidEnvironments) {
    for (const request of [headers({ "x-news-protocol": "2" }), headers(matching)]) {
      assert.deepEqual(singleSource.protocolForRequest(request, env, now),
        { ok: false, status: 403, error: "single_source_policy_invalid" });
    }
  }
});

test("RPL-02 deployed Worker keeps single-source mode disabled and legacy sync fails closed", async () => {
  const sidecarServer = await readFile(path.join(root, "lib/news/sidecar.server.ts"), "utf8");
  const siteSync = await readFile(path.join(root, "lib/news/sync.server.ts"), "utf8");
  const sidecar = await readFile(path.join(root, "sidecar/src/index.ts"), "utf8");
  const config = await readFile(path.join(root, "sidecar/wrangler.jsonc"), "utf8");
  assert.match(sidecarServer, /import\("cloudflare:workers"\)[\s\S]*?return \{\};/);
  assert.match(siteSync, /singleSourcePolicy\(process\.env\)\.status !== "disabled"/);
  assert.match(siteSync, /single_source_requires_sidecar_protocol/);
  assert.match(sidecar, /configuration_single_source/);
  assert.match(sidecar, /NEWS_SINGLE_SOURCE_MODE/);
  assert.match(sidecar, /NEWS_GRANT_REF_HEADER/);
  assert.match(sidecar, /NEWS_GRANT_UNTIL_HEADER/);
  const shared = await readFile(path.join(root, "lib/news/single-source.ts"), "utf8");
  assert.match(shared, /NEWS_GRANT_REF_HEADER = "x-news-grant-ref"/);
  assert.match(shared, /NEWS_GRANT_UNTIL_HEADER = "x-news-grant-until"/);
  assert.deepEqual(JSON.parse(config).triggers.crons, []);
  assert.equal(JSON.parse(config).vars, undefined);
  assert.equal(JSON.parse(config).secrets, undefined);
});

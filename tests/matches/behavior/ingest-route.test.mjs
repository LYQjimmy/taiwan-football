import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { clearDatabase, startHarness, withDatabase } from "../support/harness.mjs";

let harness;
let previousToken;

before(async () => {
  harness = await startHarness(["ingestRoute"]);
  previousToken = process.env.MATCHES_SIDECAR_TOKEN;
  process.env.MATCHES_SIDECAR_TOKEN = "test-sidecar-token";
});

after(async () => {
  if (previousToken === undefined) delete process.env.MATCHES_SIDECAR_TOKEN;
  else process.env.MATCHES_SIDECAR_TOKEN = previousToken;
  clearDatabase();
  await harness?.close();
});

const VALID_BODY = {
  startedAt: "2026-09-01T00:00:00.000Z",
  completedAt: "2026-09-01T00:01:00.000Z",
  windowFrom: "2026-09-01",
  windowTo: "2026-10-13",
  requestCounts: { apiFootball: 1, footballData: 0 },
  results: [{
    competitionId: "cmp_laliga",
    provider: "api_football",
    supported: true,
    success: true,
    fixtures: [],
  }],
};

function post(body, headers = {}) {
  return harness.modules.ingestRoute.POST(new Request(
    "https://example.test/api/internal/matches-sidecar/ingest",
    {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
  ));
}

test("ingest rejects missing and wrong bearer tokens", async () => {
  const missing = await post(VALID_BODY);
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).error, "unauthorized");
  assert.equal(missing.headers.get("cache-control"), "no-store");

  const wrong = await post(VALID_BODY, { authorization: "Bearer wrong-token" });
  assert.equal(wrong.status, 401);
});

test("ingest rejects malformed JSON and invalid payloads with 400", async () => {
  const malformed = await post("{not-json", { authorization: "Bearer test-sidecar-token" });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, "invalid_sync_payload");

  const invalid = await post(
    { ...VALID_BODY, results: [{ competitionId: "cmp_unknown" }] },
    { authorization: "Bearer test-sidecar-token" },
  );
  assert.equal(invalid.status, 400);
});

test("ingest rejects oversized declared payloads with 413", async () => {
  const response = await post("{}", {
    authorization: "Bearer test-sidecar-token",
    "content-length": "2000001",
  });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, "payload_too_large");
});

test("authorized ingest writes the payload and returns a run summary", async () => {
  await withDatabase(async ({ sqlite }) => {
    const response = await post(VALID_BODY, {
      authorization: "Bearer test-sidecar-token",
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.status, "partial");
    assert.equal(body.fixturesReceived, 0);
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM competitions").get().count,
      13,
    );
  });
});

test("ingest fails closed with 500 when the database is unavailable", async () => {
  clearDatabase();
  const response = await post(VALID_BODY, {
    authorization: "Bearer test-sidecar-token",
  });
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "ingest_failed");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

// Defect D-01 (audit M-27): API-Football reports authorization failures as
// HTTP 200 with a non-empty `errors` object on `/leagues`. The sidecar only
// inspects HTTP status, so every competition is mislabelled as
// `provider_competition_missing` and the real cause (bad key) is hidden.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  apiFootballLeagues,
  runSidecar,
  startHarness,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["sidecar"]);
});

after(async () => {
  await harness?.close();
});

test("D-01: /leagues HTTP 200 with provider errors must report provider_auth", async () => {
  const { payload } = await runSidecar(harness, {
    now: new Date("2026-09-01T00:00:00.000Z"),
    overrides: {
      leagues: () => ({
        body: apiFootballLeagues([], { errors: { token: "Invalid API key" } }),
      }),
    },
  });

  const apiResults = payload.results.filter((result) => result.provider === "api_football");
  assert.ok(apiResults.length > 0);
  for (const result of apiResults) {
    assert.equal(result.success, false);
    assert.equal(
      result.errorClass,
      "provider_auth",
      `${result.competitionId} reported ${result.errorClass} instead of provider_auth`,
    );
  }
});

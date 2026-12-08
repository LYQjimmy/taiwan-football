// Defect D-09 (audit M-30): World Cup qualifying fans out into seven
// API-Football league requests but is counted once. One success plus six
// failures marks the whole competition as succeeded, so the run status is
// reported as "succeeded" and `competitions_failed` is 0 even though most of
// the competition is missing.
//
// Coverage note (R-03): this case covers the ingest status derivation ONLY.
// It does not exercise the sidecar -> ingest -> public API path for a
// multi-league competition, so M-30 still needs an end-to-end case in a later
// phase (see tests/matches/README.md). Until then this file must not be cited
// as proof that the end-to-end reporting is correct.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  countRows,
  normalizedFixture,
  normalizedTeam,
  startHarness,
  syncPayload,
  syncResult,
  withDatabase,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["ingest", "catalog"]);
});

after(async () => {
  await harness?.close();
});

const COMPETITIONS = [
  "cmp_premier_league",
  "cmp_laliga",
  "cmp_bundesliga",
  "cmp_serie_a",
  "cmp_ligue_1",
  "cmp_champions_league",
  "cmp_europa_league",
  "cmp_conference_league",
  "cmp_nations_league",
  "cmp_euro_championship",
  "cmp_copa_america",
  "cmp_asian_cup",
];

test("D-09: a partially failed multi-league competition must surface as partial", async () => {
  await withDatabase(async ({ sqlite }) => {
    const results = COMPETITIONS.map((competitionId) =>
      syncResult({ competitionId, provider: "api_football" }),
    );

    results.push(syncResult({
      competitionId: "cmp_world_cup_qualifiers",
      provider: "api_football",
      fixtures: [normalizedFixture({
        provider: "api_football",
        providerFixtureId: "900",
        competitionId: "cmp_world_cup_qualifiers",
        kickoffAt: "2026-09-20T12:00:00.000Z",
        round: "Qualification",
        home: normalizedTeam({ providerId: "10", name: "Japan" }),
        away: normalizedTeam({ providerId: "11", name: "Korea Republic" }),
      })],
    }));

    for (let index = 0; index < 6; index += 1) {
      results.push(syncResult({
        competitionId: "cmp_world_cup_qualifiers",
        provider: "api_football",
        success: false,
        errorClass: "provider_quota",
      }));
    }

    const summary = await harness.modules.ingest.ingestMatchSync(syncPayload({ results }));

    assert.equal(
      summary.status,
      "partial",
      "six of seven qualifying leagues failed, so the run is not fully succeeded",
    );
    assert.ok(countRows(sqlite, "fixtures") >= 1);
  });
});

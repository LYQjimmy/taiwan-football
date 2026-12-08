// Defect D-03 (audit M-22): the 36-hour window is treated as proof of identity.
// Two genuinely different matches between the same teams, less than 36 hours
// apart and in different rounds, are merged into one row, so one match
// disappears from the product and the surviving row carries both provider IDs.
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
  harness = await startHarness(["ingest"]);
});

after(async () => {
  await harness?.close();
});

const HOME = normalizedTeam({ providerId: "541", name: "Real Madrid" });
const AWAY = normalizedTeam({ providerId: "529", name: "Barcelona" });

test("D-03: distinct rounds within 36h must stay two fixtures", async () => {
  await withDatabase(async ({ sqlite }) => {
    const payload = syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [normalizedFixture({
            provider: "api_football",
            providerFixtureId: "111",
            competitionId: "cmp_laliga",
            kickoffAt: "2026-09-20T18:00:00.000Z",
            round: "Matchday 5",
            home: HOME,
            away: AWAY,
          })],
        }),
        syncResult({
          competitionId: "cmp_laliga",
          provider: "football_data",
          fixtures: [normalizedFixture({
            provider: "football_data",
            providerFixtureId: "222",
            competitionId: "cmp_laliga",
            // 30 hours later: inside the 36h window, but clearly another match.
            kickoffAt: "2026-09-22T00:00:00.000Z",
            round: "Matchday 6",
            home: HOME,
            away: AWAY,
          })],
        }),
      ],
    });

    await harness.modules.ingest.ingestMatchSync(payload);

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "matches with different rounds must never be merged by kickoff proximity alone",
    );
  });
});

// Defect D-04 (audit M-21, M-22): when a match is postponed by three days,
// the two providers report different kickoff times for the same fixture.
// Because identity is only "same teams + within 36h", the football-data copy
// becomes a second row instead of updating the existing one. The product then
// shows the same postponed match twice, with two different dates.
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

test("D-04: a cross-provider postponement must update one fixture", async () => {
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
            status: "postponed",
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
            kickoffAt: "2026-09-23T18:00:00.000Z",
            status: "postponed",
            round: "Matchday 5",
            home: HOME,
            away: AWAY,
          })],
        }),
      ],
    });

    await harness.modules.ingest.ingestMatchSync(payload);

    assert.equal(
      countRows(sqlite, "fixtures"),
      1,
      "the same postponed match must not be stored twice",
    );
    const row = sqlite.prepare("SELECT kickoff_at, status FROM fixtures").get();
    assert.equal(row.status, "postponed");
    assert.equal(
      row.kickoff_at,
      "2026-09-23T18:00:00.000Z",
      "the rescheduled kickoff must replace the stale one",
    );
  });
});

// Defect D-08 (audit M-19): the public page and API label data with the most
// recent *global* sync run. If LaLiga is three days stale but the Premier
// League synced an hour ago, the LaLiga page still claims the fresher
// timestamp, so a stalled competition looks healthy.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  normalizedFixture,
  normalizedTeam,
  startHarness,
  syncPayload,
  syncResult,
  withDatabase,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["apiRoute", "ingest"]);
});

after(async () => {
  await harness?.close();
});

function futureIso(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1_000).toISOString();
}

function fixture(competitionId, providerFixtureId, kickoffAt) {
  return normalizedFixture({
    provider: "api_football",
    providerFixtureId,
    competitionId,
    kickoffAt,
    home: normalizedTeam({ providerId: "1", name: "Home Side" }),
    away: normalizedTeam({ providerId: "2", name: "Away Side" }),
  });
}

test("D-08: last synced time must belong to the requested competition", async () => {
  await withDatabase(async () => {
    const laligaSync = "2026-09-01T00:00:00.000Z";
    const premierSync = "2026-11-30T00:00:00.000Z";

    await harness.modules.ingest.ingestMatchSync(syncPayload({
      completedAt: laligaSync,
      windowFrom: "2026-09-01",
      windowTo: "2026-10-13",
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture("cmp_laliga", "111", futureIso(10))],
        }),
      ],
    }));

    await harness.modules.ingest.ingestMatchSync(syncPayload({
      completedAt: premierSync,
      windowFrom: "2026-11-30",
      windowTo: "2027-01-11",
      results: [
        syncResult({
          competitionId: "cmp_premier_league",
          provider: "api_football",
          fixtures: [fixture("cmp_premier_league", "222", futureIso(20))],
        }),
      ],
    }));

    const response = await harness.modules.apiRoute.GET(
      new Request("https://example.test/api/matches?competition=laliga"),
    );
    const body = await response.json();

    assert.equal(
      body.last_synced_at,
      laligaSync,
      `LaLiga must report its own last sync, received ${body.last_synced_at}`,
    );
  });
});

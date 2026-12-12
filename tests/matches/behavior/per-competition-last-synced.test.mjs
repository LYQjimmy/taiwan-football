// D-08 (audit M-19): the public page and API label data with the most recent
// *global* sync run. If LaLiga is three days stale but the Premier League
// synced an hour ago, the LaLiga page still claims the fresher timestamp, so a
// stalled competition looks healthy.
//
// The public `last_synced_at` must be the moment that *this* competition last
// returned valid data. Sync attempts, partial successes, failures and other
// competitions' successes must not advance it; a full success with zero
// fixtures ("legitimate empty data") is still a success. A never-synced
// competition must report null, and replaying an older batch must not move the
// value backwards.
//
// Fixed by migration 0003 (`competition_sync_state`) and the per-competition
// write/read paths. Extended coverage lives in
// `per-competition-sync-state.test.mjs` (attempt/data/error fields, ordering,
// replay, equal timestamps, write failure) and `sync-state-page.test.mjs`.
// Because this regression mirrors the original defect, every scenario is
// evaluated here and reported through a single aggregated assertion.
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

function fixture(competitionId, providerFixtureId) {
  return normalizedFixture({
    provider: "api_football",
    providerFixtureId,
    competitionId,
    kickoffAt: futureIso(400),
    status: "scheduled",
    round: "Matchday 1",
    home: normalizedTeam({ providerId: `h${providerFixtureId}`, name: `Home ${providerFixtureId}` }),
    away: normalizedTeam({ providerId: `a${providerFixtureId}`, name: `Away ${providerFixtureId}` }),
  });
}

async function ingest(completedAt, results) {
  await harness.modules.ingest.ingestMatchSync(syncPayload({
    startedAt: completedAt,
    completedAt,
    windowFrom: "2026-08-17",
    windowTo: "2027-06-30",
    results,
  }));
}

async function lastSyncedAt(slug) {
  const response = await harness.modules.apiRoute.GET(
    new Request(`https://example.test/api/matches?competition=${slug}`),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  return body.last_synced_at ?? null;
}

const LALIGA = "cmp_laliga";
const PREMIER = "cmp_premier_league";
const QUALIFIERS = "cmp_world_cup_qualifiers";

test("D-08: last synced time must belong to the requested competition", async () => {
  const failures = [];

  function check(label, actual, expected) {
    if (actual !== expected) {
      failures.push(`${label}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
    }
  }

  // 1. Cross-competition: a newer Premier League run must not relabel LaLiga.
  await withDatabase(async () => {
    const laligaSync = "2026-09-01T00:00:00.000Z";
    const premierSync = "2026-11-30T00:00:00.000Z";
    await ingest(laligaSync, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "111")] }),
    ]);
    await ingest(premierSync, [
      syncResult({ competitionId: PREMIER, provider: "api_football", fixtures: [fixture(PREMIER, "222")] }),
    ]);
    check("LaLiga must report its own last sync", await lastSyncedAt("laliga"), laligaSync);
    check("Premier League reports its own last sync", await lastSyncedAt("premier-league"), premierSync);
  });

  // 2. Partial success must not advance the competition that partially failed.
  await withDatabase(async () => {
    const fullSync = "2026-09-01T00:00:00.000Z";
    const partialSync = "2026-11-30T00:00:00.000Z";
    await ingest(fullSync, [
      syncResult({ competitionId: QUALIFIERS, provider: "api_football", fixtures: [] }),
      syncResult({ competitionId: QUALIFIERS, provider: "api_football", fixtures: [] }),
    ]);
    await ingest(partialSync, [
      syncResult({ competitionId: QUALIFIERS, provider: "api_football", fixtures: [] }),
      syncResult({
        competitionId: QUALIFIERS,
        provider: "api_football",
        success: false,
        errorClass: "provider_quota",
      }),
      syncResult({ competitionId: PREMIER, provider: "api_football", fixtures: [] }),
    ]);
    check(
      "a partially failed competition keeps its last full success",
      await lastSyncedAt("world-cup-qualifiers"),
      fullSync,
    );
  });

  // 3. Legitimate empty data is a full success and does advance the time.
  await withDatabase(async () => {
    const emptySync = "2026-10-05T00:00:00.000Z";
    await ingest(emptySync, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);
    check("an empty but successful result advances the time", await lastSyncedAt("laliga"), emptySync);
  });

  // 4. A failed run must not advance the competition.
  await withDatabase(async () => {
    const goodSync = "2026-09-01T00:00:00.000Z";
    const failedSync = "2026-11-30T00:00:00.000Z";
    await ingest(goodSync, [
      syncResult({ competitionId: QUALIFIERS, provider: "api_football", fixtures: [] }),
    ]);
    await ingest(failedSync, [
      syncResult({
        competitionId: QUALIFIERS,
        provider: "api_football",
        success: false,
        errorClass: "provider_auth",
      }),
    ]);
    check(
      "a failed run keeps the previous success",
      await lastSyncedAt("world-cup-qualifiers"),
      goodSync,
    );
  });

  // 5. Replaying an older batch must not move the public time backwards.
  await withDatabase(async () => {
    const newerSync = "2026-11-30T00:00:00.000Z";
    const olderSync = "2026-09-01T00:00:00.000Z";
    await ingest(newerSync, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "333")] }),
    ]);
    await ingest(olderSync, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "333")] }),
    ]);
    check("an older replay cannot lower the public time", await lastSyncedAt("laliga"), newerSync);
  });

  // 6. A competition that never succeeded reports null, not the migration time.
  await withDatabase(async () => {
    check("a never-synced competition reports null", await lastSyncedAt("laliga"), null);
  });

  assert.deepEqual(
    failures,
    [],
    [
      "The public last_synced_at must be the requested competition's own full success.",
      ...failures,
    ].join("\n"),
  );
});

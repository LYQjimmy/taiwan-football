// Defect D-08 (audit M-19), timestamp half: `fixtures.last_synced_at` and
// `fixtures.updated_at` are written from the run's `completedAt`, so replaying
// an older payload after a newer run moved both timestamps backwards even
// though the fixture row was not otherwise damaged. Timestamps must be
// monotonic: a batch may only move them forward.
//
// The public per-competition `last_synced_at` cannot be fixed without a schema
// change; see docs/phase0/matches-per-competition-sync-proposal.md and the
// D-08 reproduction case.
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
  harness = await startHarness(["ingest"]);
});

after(async () => {
  await harness?.close();
});

const OLDER = "2026-09-01T00:00:00.000Z";
const NEWER = "2026-11-30T00:00:00.000Z";
const KICKOFF = "2030-06-01T18:00:00.000Z";

async function ingestAt(completedAt, { round = "Matchday 4", kickoffAt = KICKOFF } = {}) {
  await harness.modules.ingest.ingestMatchSync(syncPayload({
    startedAt: completedAt,
    completedAt,
    windowFrom: "2026-08-17",
    windowTo: "2027-01-11",
    results: [
      syncResult({
        competitionId: "cmp_laliga",
        provider: "api_football",
        fixtures: [
          normalizedFixture({
            provider: "api_football",
            providerFixtureId: "801",
            competitionId: "cmp_laliga",
            kickoffAt,
            status: "scheduled",
            round,
            home: normalizedTeam({ providerId: "541", name: "Real Madrid CF" }),
            away: normalizedTeam({ providerId: "529", name: "FC Barcelona" }),
          }),
        ],
      }),
    ],
  }));
}

function readFixture(sqlite) {
  return sqlite.prepare(
    "SELECT kickoff_at, last_synced_at, updated_at FROM fixtures WHERE api_football_fixture_id = '801'",
  ).get();
}

test("a newer run advances the fixture timestamps", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestAt(OLDER);
    assert.deepEqual(
      { last_synced_at: readFixture(sqlite).last_synced_at, updated_at: readFixture(sqlite).updated_at },
      { last_synced_at: OLDER, updated_at: OLDER },
    );

    await ingestAt(NEWER);
    const row = readFixture(sqlite);
    assert.equal(row.last_synced_at, NEWER);
    assert.equal(row.updated_at, NEWER);
  });
});

test("replaying an older batch never moves fixture timestamps backwards", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestAt(OLDER);
    await ingestAt(NEWER);

    await ingestAt(OLDER);
    const row = readFixture(sqlite);
    assert.equal(
      row.last_synced_at,
      NEWER,
      `last_synced_at must not regress, received ${row.last_synced_at}`,
    );
    assert.equal(
      row.updated_at,
      NEWER,
      `updated_at must not regress, received ${row.updated_at}`,
    );
    // The stale batch must not revert the schedule either (D-04).
    assert.equal(row.kickoff_at, KICKOFF);
  });
});

test("an older batch that is the first one still records its own time", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestAt(OLDER);
    const row = readFixture(sqlite);
    assert.equal(row.last_synced_at, OLDER);
    assert.equal(row.updated_at, OLDER);
  });
});

test("a stale batch cannot lower timestamps after a newer batch changed the round", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestAt(NEWER, { round: "Matchday 9", kickoffAt: "2030-07-01T18:00:00.000Z" });
    await ingestAt(OLDER, { round: "Matchday 4" });

    const row = readFixture(sqlite);
    assert.equal(row.last_synced_at, NEWER);
    assert.equal(row.updated_at, NEWER);
    assert.equal(row.kickoff_at, "2030-07-01T18:00:00.000Z");
  });
});

// Regression tests for D-04 (audit M-21, M-22): fixture identity and kickoff
// authority were conflated. Identity was "same teams + within 36 hours", so a
// match postponed by three days never merged and the product showed it twice.
//
// Identity now uses competition, confirmed team identities, derived season,
// compatible round, and postponement evidence. Kickoff authority stays with the
// primary provider (API-Football), and an older run cannot revert a confirmed
// reschedule.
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

function postponedFixture(provider, providerFixtureId, kickoffAt) {
  return normalizedFixture({
    provider,
    providerFixtureId,
    competitionId: "cmp_laliga",
    kickoffAt,
    status: "postponed",
    round: "Matchday 5",
    home: HOME,
    away: AWAY,
  });
}

function ingestPostponedPair({ apiKickoff, footballDataKickoff, completedAt }) {
  const results = [];
  if (apiKickoff) {
    results.push(syncResult({
      competitionId: "cmp_laliga",
      provider: "api_football",
      fixtures: [postponedFixture("api_football", "111", apiKickoff)],
    }));
  }
  if (footballDataKickoff) {
    results.push(syncResult({
      competitionId: "cmp_laliga",
      provider: "football_data",
      fixtures: [postponedFixture("football_data", "222", footballDataKickoff)],
    }));
  }
  return harness.modules.ingest.ingestMatchSync(syncPayload({
    completedAt,
    results,
  }));
}

test("a postponed match stays one fixture and follows the primary provider", async () => {
  await withDatabase(async ({ sqlite }) => {
    // Run 1: both providers report the same postponed fixture. The primary
    // provider keeps the original slot; football-data proposes a later date.
    await ingestPostponedPair({
      apiKickoff: "2026-09-20T18:00:00.000Z",
      footballDataKickoff: "2026-09-23T18:00:00.000Z",
      completedAt: "2026-09-18T00:01:00.000Z",
    });

    assert.equal(
      countRows(sqlite, "fixtures"),
      1,
      "a match postponed by three days must resolve to one fixture, not a duplicate",
    );

    const merged = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(merged.api_football_fixture_id, "111");
    assert.equal(merged.football_data_match_id, "222");
    assert.equal(merged.status, "postponed");
    assert.equal(
      merged.kickoff_at,
      "2026-09-20T18:00:00.000Z",
      "the later kickoff from the non-authoritative provider must not decide the schedule",
    );

    // Run 2: the primary provider announces the actual reschedule while
    // football-data is still stale. The new kickoff must be applied, and the
    // cross-provider link must survive the update.
    await ingestPostponedPair({
      apiKickoff: "2026-09-24T18:00:00.000Z",
      footballDataKickoff: "2026-09-23T18:00:00.000Z",
      completedAt: "2026-09-19T00:01:00.000Z",
    });

    assert.equal(countRows(sqlite, "fixtures"), 1);
    const rescheduled = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(rescheduled.status, "postponed");
    assert.equal(
      rescheduled.kickoff_at,
      "2026-09-24T18:00:00.000Z",
      "the primary provider's rescheduled kickoff must replace the stale one",
    );
    assert.equal(rescheduled.api_football_fixture_id, "111");
    assert.equal(rescheduled.football_data_match_id, "222");
  });
});

test("a postponement beyond 36h still merges when round and season match", async () => {
  await withDatabase(async ({ sqlite }) => {
    // Both providers sync together, so API-Football is present and keeps
    // kickoff authority even though football-data reports a later date.
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [postponedFixture("api_football", "311", "2026-09-20T18:00:00.000Z")],
        }),
        syncResult({
          competitionId: "cmp_laliga",
          provider: "football_data",
          fixtures: [postponedFixture("football_data", "312", "2026-09-25T18:00:00.000Z")],
        }),
      ],
    }));

    assert.equal(countRows(sqlite, "fixtures"), 1);
    const row = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(row.kickoff_at, "2026-09-20T18:00:00.000Z");
    assert.equal(row.api_football_fixture_id, "311");
    assert.equal(row.football_data_match_id, "312");
  });
});

test("provider arrival order does not change identity or authority", async () => {
  await withDatabase(async ({ sqlite }) => {
    // football-data arrives first with a later date; API-Football arrives
    // second and must both merge and take authority.
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [syncResult({
        competitionId: "cmp_laliga",
        provider: "football_data",
        fixtures: [postponedFixture("football_data", "421", "2026-09-23T18:00:00.000Z")],
      })],
    }));
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [syncResult({
        competitionId: "cmp_laliga",
        provider: "api_football",
        fixtures: [postponedFixture("api_football", "422", "2026-09-20T18:00:00.000Z")],
      })],
    }));

    assert.equal(countRows(sqlite, "fixtures"), 1);
    const row = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(row.api_football_fixture_id, "422");
    assert.equal(row.football_data_match_id, "421");
    assert.equal(row.primary_provider, "api_football");
    assert.equal(row.kickoff_at, "2026-09-20T18:00:00.000Z");
    assert.equal(row.status, "postponed");
  });
});

test("an older run cannot revert a confirmed reschedule", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestPostponedPair({
      apiKickoff: "2026-09-20T18:00:00.000Z",
      footballDataKickoff: "2026-09-23T18:00:00.000Z",
      completedAt: "2026-09-18T00:01:00.000Z",
    });
    await ingestPostponedPair({
      apiKickoff: "2026-09-24T18:00:00.000Z",
      footballDataKickoff: "2026-09-23T18:00:00.000Z",
      completedAt: "2026-09-19T00:01:00.000Z",
    });

    // Replay the old run. Its kickoff is older than the last applied update.
    await ingestPostponedPair({
      apiKickoff: "2026-09-20T18:00:00.000Z",
      footballDataKickoff: "2026-09-23T18:00:00.000Z",
      completedAt: "2026-09-18T00:01:00.000Z",
    });

    assert.equal(countRows(sqlite, "fixtures"), 1);
    const row = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(
      row.kickoff_at,
      "2026-09-24T18:00:00.000Z",
      "an older run must not overwrite the confirmed reschedule",
    );
    assert.equal(row.status, "postponed");
    assert.equal(row.api_football_fixture_id, "111");
    assert.equal(row.football_data_match_id, "222");
  });
});

test("several matching candidates are ambiguous and are not merged", async () => {
  await withDatabase(async ({ sqlite }) => {
    // Two API-Football fixtures with the same teams, round, season and status.
    // They are 26h apart, so the football-data date below is within the 36h
    // window of both: proximity alone cannot choose.
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [syncResult({
        competitionId: "cmp_laliga",
        provider: "api_football",
        fixtures: [
          postponedFixture("api_football", "511", "2026-09-20T18:00:00.000Z"),
          postponedFixture("api_football", "512", "2026-09-21T20:00:00.000Z"),
        ],
      })],
    }));
    // football-data's date is within the window of both candidates, so there
    // is no evidence to pick one. It must stay a third row.
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [syncResult({
        competitionId: "cmp_laliga",
        provider: "football_data",
        fixtures: [postponedFixture("football_data", "513", "2026-09-21T00:00:00.000Z")],
      })],
    }));

    assert.equal(
      countRows(sqlite, "fixtures"),
      3,
      "multiple candidates must not be collapsed by choosing the nearest one",
    );
    // fixture_id is generated, so compare the provider bindings by their own
    // natural order rather than by insertion order.
    const rows = sqlite
      .prepare(`
        SELECT api_football_fixture_id, football_data_match_id
        FROM fixtures
        ORDER BY COALESCE(api_football_fixture_id, football_data_match_id)
      `)
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { api_football_fixture_id: "511", football_data_match_id: null },
      { api_football_fixture_id: "512", football_data_match_id: null },
      { api_football_fixture_id: null, football_data_match_id: "513" },
    ]);

    // Replays stay idempotent.
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [syncResult({
        competitionId: "cmp_laliga",
        provider: "football_data",
        fixtures: [postponedFixture("football_data", "513", "2026-09-21T00:00:00.000Z")],
      })],
    }));
    assert.equal(countRows(sqlite, "fixtures"), 3);
  });
});

test("football-data may set the schedule when API-Football has no coverage", async () => {
  await withDatabase(async ({ sqlite }) => {
    // Existing unpaid API-Football coverage rule is preserved: when the run has
    // no successful API-Football result for the competition, football-data is
    // the only authority and may apply its kickoff.
    await ingestPostponedPair({
      apiKickoff: "2026-09-20T18:00:00.000Z",
      footballDataKickoff: "2026-09-23T18:00:00.000Z",
      completedAt: "2026-09-18T00:01:00.000Z",
    });
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      completedAt: "2026-09-19T00:01:00.000Z",
      results: [syncResult({
        competitionId: "cmp_laliga",
        provider: "football_data",
        fixtures: [postponedFixture("football_data", "222", "2026-09-26T18:00:00.000Z")],
      })],
    }));

    assert.equal(countRows(sqlite, "fixtures"), 1);
    const row = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(row.kickoff_at, "2026-09-26T18:00:00.000Z");
    assert.equal(row.api_football_fixture_id, "111");
    assert.equal(row.football_data_match_id, "222");
    // The primary provider marker is not flipped by a secondary-only run.
    assert.equal(row.primary_provider, "api_football");
  });
});

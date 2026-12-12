// D-08 (audit M-19): per-competition sync state.
//
// `competition_sync_state` records, for each competition:
//   * when it was last attempted (any supported result),
//   * when it last received valid data (a full or partial success),
//   * when it last fully succeeded (including legitimate empty data),
//   * the newest attempt result and internal error summary.
//
// Each timestamp is compared only with its own history: a newer attempt cannot
// block a later-arriving older full success, and an older/equal bucket cannot
// regress an existing field. A replay cannot move anything backwards, while an
// equal-timestamp attempt keeps the stored attempt status and error summary.
// The public `last_synced_at` is the full success time,
// `last_data_received_at` is separate, and the attempt/error fields never leave
// the API.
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

async function getApi(slug) {
  const response = await harness.modules.apiRoute.GET(
    new Request(`https://example.test/api/matches?competition=${slug}`),
  );
  assert.equal(response.status, 200);
  return response.json();
}

function readState(sqlite, competitionId) {
  const row = sqlite.prepare(
    "SELECT * FROM competition_sync_state WHERE competition_id = ?",
  ).get(competitionId);
  return row ? { ...row } : null;
}

const LALIGA = "cmp_laliga";
const PREMIER = "cmp_premier_league";
const QUALIFIERS = "cmp_world_cup_qualifiers";

test("each competition reports its own last success and last data time", async () => {
  await withDatabase(async ({ sqlite }) => {
    const laligaSync = "2026-09-01T00:00:00.000Z";
    const premierSync = "2026-11-30T00:00:00.000Z";
    await ingest(laligaSync, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "111")] }),
    ]);
    await ingest(premierSync, [
      syncResult({ competitionId: PREMIER, provider: "api_football", fixtures: [fixture(PREMIER, "222")] }),
      // A result for a competition that is not part of this sync must not
      // create any state for it.
      syncResult({ competitionId: "cmp_bundesliga", provider: "api_football", supported: false }),
    ]);

    assert.deepEqual(
      { last_synced_at: (await getApi("laliga")).last_synced_at, last_data_received_at: (await getApi("laliga")).last_data_received_at },
      { last_synced_at: laligaSync, last_data_received_at: laligaSync },
    );
    assert.deepEqual(
      { last_synced_at: (await getApi("premier-league")).last_synced_at, last_data_received_at: (await getApi("premier-league")).last_data_received_at },
      { last_synced_at: premierSync, last_data_received_at: premierSync },
    );
    const untouched = await getApi("bundesliga");
    assert.equal(untouched.last_synced_at, null);
    assert.equal(untouched.last_data_received_at, null);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM competition_sync_state").get().count, 2);
    assert.equal(readState(sqlite, "cmp_bundesliga"), null);
  });
});

test("a partial success advances data but not the full success time", async () => {
  await withDatabase(async ({ sqlite }) => {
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

    const state = readState(sqlite, QUALIFIERS);
    assert.equal(state.last_attempted_at, partialSync);
    assert.equal(state.last_succeeded_at, fullSync);
    assert.equal(state.last_data_received_at, partialSync);
    assert.equal(state.last_attempt_status, "partial");
    assert.match(state.last_error_summary, /provider_quota/);

    const body = await getApi("world-cup-qualifiers");
    assert.equal(body.last_synced_at, fullSync);
    assert.equal(body.last_data_received_at, partialSync);
    // The other competition succeeded independently in the same run.
    assert.equal((await getApi("premier-league")).last_synced_at, partialSync);
    // Internal attempt details stay private.
    const serialized = JSON.stringify(body);
    assert.doesNotMatch(serialized, /provider_quota|last_attempt_status|last_error_summary|last_attempted_at/);
  });
});

test("legitimate empty data is a full success", async () => {
  await withDatabase(async ({ sqlite }) => {
    const emptySync = "2026-10-05T00:00:00.000Z";
    await ingest(emptySync, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);

    const state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempted_at, emptySync);
    assert.equal(state.last_succeeded_at, emptySync);
    assert.equal(state.last_data_received_at, emptySync);
    assert.equal(state.last_attempt_status, "succeeded");
    assert.equal(state.last_error_summary, null);
    assert.deepEqual(
      { last_synced_at: (await getApi("laliga")).last_synced_at, last_data_received_at: (await getApi("laliga")).last_data_received_at },
      { last_synced_at: emptySync, last_data_received_at: emptySync },
    );
  });
});

test("a failed run only updates the attempt and its result", async () => {
  await withDatabase(async ({ sqlite }) => {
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

    const state = readState(sqlite, QUALIFIERS);
    assert.equal(state.last_attempted_at, failedSync);
    assert.equal(state.last_succeeded_at, goodSync);
    assert.equal(state.last_data_received_at, goodSync);
    assert.equal(state.last_attempt_status, "failed");
    assert.match(state.last_error_summary, /provider_auth/);

    const body = await getApi("world-cup-qualifiers");
    assert.equal(body.last_synced_at, goodSync);
    assert.equal(body.last_data_received_at, goodSync);
  });
});

test("older successes, partials and failures never move the state", async () => {
  await withDatabase(async ({ sqlite }) => {
    const newer = "2026-11-30T00:00:00.000Z";
    await ingest(newer, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "333")] }),
    ]);
    const before = { ...readState(sqlite, LALIGA) };

    const older = "2026-09-01T00:00:00.000Z";
    await ingest(older, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);
    await ingest("2026-10-01T00:00:00.000Z", [
      syncResult({
        competitionId: LALIGA,
        provider: "api_football",
        success: false,
        errorClass: "provider_quota",
      }),
    ]);
    await ingest("2026-10-15T00:00:00.000Z", [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
      syncResult({
        competitionId: LALIGA,
        provider: "football_data",
        success: false,
        errorClass: "timeout",
      }),
    ]);

    assert.deepEqual(readState(sqlite, LALIGA), before);
    assert.equal((await getApi("laliga")).last_synced_at, newer);
  });
});

test("replaying the same batch is idempotent", async () => {
  await withDatabase(async ({ sqlite }) => {
    const syncedAt = "2026-09-01T00:00:00.000Z";
    const results = [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "444")] }),
    ];
    await ingest(syncedAt, results);
    const before = { ...readState(sqlite, LALIGA) };

    await ingest(syncedAt, results);

    assert.deepEqual(readState(sqlite, LALIGA), before);
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM competition_sync_state").get().count,
      1,
    );
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM fixtures").get().count,
      1,
    );
  });
});

test("a newer failure does not block an older full success that arrives later", async () => {
  await withDatabase(async ({ sqlite }) => {
    const olderSuccess = "2026-09-01T00:00:00.000Z";
    const newerFailure = "2026-11-30T00:00:00.000Z";
    await ingest(newerFailure, [
      syncResult({
        competitionId: LALIGA,
        provider: "api_football",
        success: false,
        errorClass: "provider_auth",
      }),
    ]);
    // The older batch arrives late. It is a real full success, so it fills the
    // success and data times, but it must not replace the newer attempt/status.
    await ingest(olderSuccess, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);

    const state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempted_at, newerFailure);
    assert.equal(state.last_succeeded_at, olderSuccess);
    assert.equal(state.last_data_received_at, olderSuccess);
    assert.equal(state.last_attempt_status, "failed");
    assert.match(state.last_error_summary, /provider_auth/);

    const body = await getApi("laliga");
    assert.equal(body.last_synced_at, olderSuccess);
    assert.equal(body.last_data_received_at, olderSuccess);
  });
});

test("a newer partial does not block an older full success that arrives later", async () => {
  await withDatabase(async ({ sqlite }) => {
    const olderSuccess = "2026-09-01T00:00:00.000Z";
    const newerPartial = "2026-11-30T00:00:00.000Z";
    await ingest(newerPartial, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
      syncResult({
        competitionId: LALIGA,
        provider: "football_data",
        success: false,
        errorClass: "provider_quota",
      }),
    ]);
    await ingest(olderSuccess, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);

    const state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempted_at, newerPartial);
    assert.equal(state.last_succeeded_at, olderSuccess);
    // The newer partial already received valid data, so the older full success
    // cannot lower that time either.
    assert.equal(state.last_data_received_at, newerPartial);
    assert.equal(state.last_attempt_status, "partial");
    assert.match(state.last_error_summary, /provider_quota/);

    const body = await getApi("laliga");
    assert.equal(body.last_synced_at, olderSuccess);
    assert.equal(body.last_data_received_at, newerPartial);
  });
});

test("the reverse order keeps the newer attempt while each field advances independently", async () => {
  await withDatabase(async ({ sqlite }) => {
    const olderSuccess = "2026-09-01T00:00:00.000Z";
    const newerPartial = "2026-11-30T00:00:00.000Z";
    const newerFailure = "2026-12-01T00:00:00.000Z";

    await ingest(olderSuccess, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);
    await ingest(newerPartial, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
      syncResult({
        competitionId: LALIGA,
        provider: "football_data",
        success: false,
        errorClass: "provider_quota",
      }),
    ]);

    let state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempted_at, newerPartial);
    assert.equal(state.last_succeeded_at, olderSuccess);
    assert.equal(state.last_data_received_at, newerPartial);
    assert.equal(state.last_attempt_status, "partial");
    assert.match(state.last_error_summary, /provider_quota/);

    await ingest(newerFailure, [
      syncResult({
        competitionId: LALIGA,
        provider: "api_football",
        success: false,
        errorClass: "provider_auth",
      }),
    ]);

    state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempted_at, newerFailure);
    assert.equal(state.last_succeeded_at, olderSuccess);
    assert.equal(state.last_data_received_at, newerPartial);
    assert.equal(state.last_attempt_status, "failed");
    assert.match(state.last_error_summary, /provider_auth/);

    const body = await getApi("laliga");
    assert.equal(body.last_synced_at, olderSuccess);
    assert.equal(body.last_data_received_at, newerPartial);
  });
});

test("equal timestamps advance each field independently and never flip the attempt", async () => {
  const sameTime = "2026-09-01T00:00:00.000Z";

  await withDatabase(async ({ sqlite }) => {
    await ingest(sameTime, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);
    await ingest(sameTime, [
      syncResult({
        competitionId: LALIGA,
        provider: "api_football",
        success: false,
        errorClass: "provider_auth",
      }),
    ]);

    const state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempt_status, "succeeded");
    assert.equal(state.last_succeeded_at, sameTime);
    assert.equal(state.last_data_received_at, sameTime);
    assert.equal(state.last_error_summary, null);
  });

  await withDatabase(async ({ sqlite }) => {
    // The first observed batch at this instant failed, so the attempt keeps
    // that outcome. The later equal-time full success still fills the success
    // and data times because those fields have their own history.
    await ingest(sameTime, [
      syncResult({
        competitionId: LALIGA,
        provider: "api_football",
        success: false,
        errorClass: "provider_auth",
      }),
    ]);
    await ingest(sameTime, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);

    const state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempt_status, "failed");
    assert.equal(state.last_succeeded_at, sameTime);
    assert.equal(state.last_data_received_at, sameTime);
    assert.match(state.last_error_summary, /provider_auth/);
  });

  await withDatabase(async ({ sqlite }) => {
    // Equal-time partial then full success: the attempt stays partial, but the
    // full success is recorded independently.
    await ingest(sameTime, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
      syncResult({
        competitionId: LALIGA,
        provider: "football_data",
        success: false,
        errorClass: "provider_quota",
      }),
    ]);
    await ingest(sameTime, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);

    const state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempt_status, "partial");
    assert.equal(state.last_succeeded_at, sameTime);
    assert.equal(state.last_data_received_at, sameTime);
    assert.match(state.last_error_summary, /provider_quota/);
  });

  await withDatabase(async ({ sqlite }) => {
    // Full success then an equal-time partial: the successful attempt and
    // fields stay put (no regression, no error summary).
    await ingest(sameTime, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
    ]);
    await ingest(sameTime, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [] }),
      syncResult({
        competitionId: LALIGA,
        provider: "football_data",
        success: false,
        errorClass: "provider_quota",
      }),
    ]);

    const state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempt_status, "succeeded");
    assert.equal(state.last_succeeded_at, sameTime);
    assert.equal(state.last_data_received_at, sameTime);
    assert.equal(state.last_error_summary, null);
  });
});

test("a batch failure leaves the previous state and fixtures untouched, and a retry succeeds", async () => {
  await withDatabase(async ({ sqlite, d1 }) => {
    const first = "2026-09-01T00:00:00.000Z";
    const second = "2026-11-30T00:00:00.000Z";
    await ingest(first, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "555")] }),
    ]);
    const before = { ...readState(sqlite, LALIGA) };

    const originalBatch = d1.batch;
    d1.batch = async () => {
      throw new Error("simulated_batch_failure");
    };
    try {
      await assert.rejects(
        ingest(second, [
          syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "666")] }),
        ]),
        /simulated_batch_failure/,
      );
    } finally {
      d1.batch = originalBatch;
    }

    assert.deepEqual(readState(sqlite, LALIGA), before);
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM fixtures").get().count,
      1,
    );

    await ingest(second, [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "666")] }),
    ]);
    assert.equal(readState(sqlite, LALIGA).last_succeeded_at, second);
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM fixtures").get().count,
      2,
    );
  });
});

test("a failure in the second 75-statement chunk keeps the first chunk and a replay recovers", async () => {
  await withDatabase(async ({ sqlite, d1 }) => {
    const completedAt = "2026-11-30T00:00:00.000Z";
    const fixtures = Array.from({ length: 30 }, (_, index) => normalizedFixture({
      provider: "api_football",
      providerFixtureId: `bulk-${index}`,
      competitionId: LALIGA,
      kickoffAt: futureIso(400 + index),
      status: "scheduled",
      round: "Matchday 1",
      home: normalizedTeam({
        providerId: `bulk-home-${index}`,
        name: `Bulk Home ${index}`,
      }),
      away: normalizedTeam({
        providerId: `bulk-away-${index}`,
        name: `Bulk Away ${index}`,
      }),
    }));
    const results = [
      syncResult({ competitionId: LALIGA, provider: "api_football", fixtures }),
    ];

    const originalBatch = d1.batch;
    const batchSizes = [];
    let batchCalls = 0;
    d1.batch = async (list) => {
      batchCalls += 1;
      batchSizes.push(list.length);
      if (batchCalls === 2) {
        throw new Error("simulated_second_chunk_failure");
      }
      return originalBatch.call(d1, list);
    };
    try {
      await assert.rejects(
        ingest(completedAt, results),
        /simulated_second_chunk_failure/,
      );
    } finally {
      d1.batch = originalBatch;
    }

    assert.ok(
      batchSizes.reduce((total, size) => total + size, 0) > 75,
      "the payload must span more than one chunk",
    );
    assert.equal(batchSizes[0], 75);
    assert.equal(batchSizes.length, 2);

    // The first chunk committed (competitions, teams and some fixtures); the
    // second chunk rolled back. This ingest is chunked, not one global
    // transaction, so the state must not claim success for the failed run.
    const committedFixtures = sqlite.prepare(
      "SELECT COUNT(*) AS count FROM fixtures",
    ).get().count;
    assert.ok(committedFixtures > 0, "the first chunk should be committed");
    assert.ok(committedFixtures < fixtures.length, "the second chunk must roll back");
    assert.equal(readState(sqlite, LALIGA), null);

    await ingest(completedAt, results);

    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM fixtures").get().count,
      fixtures.length,
    );
    const state = readState(sqlite, LALIGA);
    assert.equal(state.last_attempted_at, completedAt);
    assert.equal(state.last_succeeded_at, completedAt);
    assert.equal(state.last_data_received_at, completedAt);
    assert.equal(state.last_attempt_status, "succeeded");
  });
});

test("the sync state statement is committed after the data statements", async () => {
  await withDatabase(async ({ d1 }) => {
    const statements = [];
    const originalPrepare = d1.prepare;
    d1.prepare = (sql) => {
      statements.push(sql);
      return originalPrepare.call(d1, sql);
    };
    try {
      await ingest("2026-09-01T00:00:00.000Z", [
        syncResult({ competitionId: LALIGA, provider: "api_football", fixtures: [fixture(LALIGA, "777")] }),
      ]);
    } finally {
      d1.prepare = originalPrepare;
    }

    const indexOf = (needle) => statements.findIndex((sql) => sql.includes(needle));
    const fixtureWrite = indexOf("INSERT INTO fixtures");
    const runWrite = indexOf("INSERT INTO fixture_sync_runs");
    const stateWrite = indexOf("INSERT INTO competition_sync_state");
    assert.ok(fixtureWrite >= 0 && runWrite >= 0 && stateWrite >= 0);
    assert.ok(stateWrite > fixtureWrite, "state must not be written before fixture data");
    assert.ok(stateWrite > runWrite, "state must not be written before the run record");
  });
});

// Phase 1A-6b-2 — acceptance evidence on a real Miniflare D1 runtime.
//
// The behaviour suite (`tests/matches/behavior/*`) runs on a `node:sqlite` D1
// shim. That proves the logic, not the engine. This suite runs the same real
// product modules (sidecar bundle, Claim route, Ingest route, Ledger, public
// read) against an actual Miniflare/workerd D1 binding, so the transaction,
// batch-atomicity, trigger and constraint semantics are the production ones.
//
// Scenarios required for this round:
//   A1  normal governed sync
//   A2  UTC day crossing
//   A3  duplicate submission (replay + conflict)
//   A4  settlement failure (expired lease inside the guarded tail)
//   A5  non-atomic fixture chunk partial write and its public presentation
//   A6  recovery after a partial write
//   A7  stale "last synced" presentation after a partial failure
//   A8  counter-example: a normal partial sync is not a partial write (DOC-01)
//   A9  parallel different payloads on one run id: conflict writes nothing
//   A10 same quota envelope with different business payload: no false replay
//   A11 historical payload_digest NULL is never a replay and is not backfilled
//   A12 a partial governed run binds the run id to its digest on real D1
//   A13 a governed football-data-only tail is atomic and retries without replay
//   A14 repeated same-digest retry failure before the first batch keeps binding
//   A15 a committed batch with a lost acknowledgement keeps binding on real D1
//
// Nothing here enables governance in production, calls a provider, or changes a
// migration. Governance is enabled only through the runtime env of the test.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";

import {
  BASELINE_LEDGER_MIGRATIONS,
  GOVERNANCE_ENV,
  LEDGER_MIGRATIONS,
  NEWS_OBSERVATION_MIGRATION,
  PAYLOAD_DIGEST_MIGRATION,
  TEST_ENV,
  apiFootballFixture,
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballSeason,
  apiFootballTeam,
  fakeClock,
  governedRouter,
  normalizedFixture,
  normalizedTeam,
  runSidecar,
  startHarness,
  withEnv,
} from "../support/harness.mjs";
import {
  INJECTED_FAILURE_SQL,
  withMiniflareDatabase,
} from "../support/miniflare-d1.mjs";

let harness;
let catalog;

before(async () => {
  harness = await startHarness([
    "sidecar",
    "normalize",
    "ingest",
    "ingestRoute",
    "claimRoute",
    "quota",
    "quotaConfig",
    "quotaContract",
    "catalog",
    "publicServer",
  ]);
  catalog = harness.modules.catalog;
});

after(async () => {
  await harness?.close();
});

const ROUTE_ENV = { MATCHES_SIDECAR_TOKEN: TEST_ENV.MATCHES_SIDECAR_TOKEN };

// G-06 compares lease deadlines against D1's clock inside the settlement
// batch. Direct-ingest scenarios inject the same instant into the D1 binding
// as they pass to the operation so lease expiry is deterministic.
async function ingestAt(database, payload, options = {}) {
  const previous = database.d1.clock;
  const now = options.now ?? (() => new Date().toISOString());
  database.d1.clock = () => new Date(now());
  try {
    return await harness.modules.ingest.ingestMatchSync(payload, options);
  } finally {
    database.d1.clock = previous;
  }
}

function leagueIds() {
  const ids = new Set();
  for (const competition of catalog.COMPETITIONS) {
    for (const id of competition.apiFootballFixtureLeagueIds ?? [competition.apiFootballId]) {
      ids.add(id);
    }
  }
  return [...ids];
}

function currentYear() {
  return new Date().getUTCFullYear();
}

function apiFootballSeasonRange(year, { current = false } = {}) {
  return apiFootballSeason({
    year,
    start: `${year}-07-01`,
    end: `${year + 1}-06-30`,
    current,
  });
}

function disjointSeason(year = currentYear()) {
  return apiFootballSeason({
    year: year - 5,
    start: `${year - 5}-07-01`,
    end: `${year - 4}-06-30`,
    current: false,
  });
}

function catalogResponse({ overlapping = [] } = {}) {
  const overlapSet = new Set(overlapping);
  return apiFootballLeagues(
    leagueIds().map((leagueId) => apiFootballLeagueEntry({
      leagueId,
      seasons: overlapSet.has(leagueId)
        ? [apiFootballSeasonRange(currentYear(), { current: true })]
        : [disjointSeason(currentYear())],
    })),
  );
}

async function runPipeline(database, options = {}) {
  const {
    governanceEnv = {},
    sidecarEnv = {},
    overrides = {},
    clock = fakeClock(new Date()),
    now,
    limit,
    requestIntervalMs,
  } = options;
  // Keep the native D1 clock for cases without an explicitly injected time.
  database.d1.clock = options.clock?.clock;
  return withEnv({ ...ROUTE_ENV, ...GOVERNANCE_ENV, ...governanceEnv }, async () => {
    const result = await runSidecar(harness, {
      env: { MATCHES_QUOTA_GOVERNANCE: "enabled", ...sidecarEnv },
      now: now ?? clock.clock(),
      handler: options.beforeIngest ? async (url, init) => {
        if (url.pathname.endsWith("/ingest")) options.beforeIngest();
        return governedRouter(harness, overrides)(url, init);
      } : governedRouter(harness, overrides),
      clock: clock.clock,
      sleep: clock.sleep,
      ...(limit === undefined ? {} : { subrequestLimit: limit }),
      ...(requestIntervalMs === undefined ? {} : { requestIntervalMs }),
    });
    return { ...result, clock };
  });
}

function claimCalls(calls) {
  return calls.filter((call) => call.pathname.endsWith("/quota/claim"));
}

function fixtureCalls(calls) {
  return calls.filter(
    (call) => call.hostname === "v3.football.api-sports.io" && call.pathname === "/fixtures",
  );
}

async function ledgerRow(database, day) {
  return database.get(
    "SELECT * FROM quota_ledger WHERE provider = 'api_football' AND quota_day = ?",
    day,
  );
}

async function competitionState(database, competitionId) {
  return database.get(
    "SELECT * FROM competition_sync_state WHERE competition_id = ?",
    competitionId,
  );
}

async function runRow(database, runId) {
  return database.get("SELECT * FROM fixture_sync_runs WHERE run_id = ?", runId);
}

/** One fixture with two brand-new teams, used by the single-fixture scenarios. */
function oneFixture({ id = 8101, leagueId = 39, date = "2027-03-01T15:00:00.000Z" } = {}) {
  return apiFootballFixture({
    id,
    leagueId,
    date,
    home: apiFootballTeam({ id: id * 10, name: `Home ${id}` }),
    away: apiFootballTeam({ id: id * 10 + 1, name: `Away ${id}` }),
  });
}

/**
 * Many fixtures in one league. With 2 new teams per fixture the head easily
 * exceeds one chunk, so the ingest must commit an earlier fixture chunk before
 * the guarded tail — the documented non-atomic window.
 */
function manyFixtures(count, { leagueId = 39, startId = 9000, day = 1 } = {}) {
  return apiFootballFixtures(
    Array.from({ length: count }, (_unused, index) => {
      const id = startId + index;
      const dayOfMonth = String(day + (index % 3)).padStart(2, "0");
      return apiFootballFixture({
        id,
        leagueId,
        date: `2027-04-${dayOfMonth}T${String(12 + (index % 10)).padStart(2, "0")}:00:00.000Z`,
        home: apiFootballTeam({ id: id * 10, name: `Home ${id}` }),
        away: apiFootballTeam({ id: id * 10 + 1, name: `Away ${id}` }),
      });
    }),
  );
}

function expiryHook(database) {
  // Fire only on the batch that carries the guarded settlement transition.
  return async (list) => {
    const isSettlementBatch = list.some((statement) =>
      /UPDATE quota_reservations\s+SET state = 'settled'/.test(statement.sql)
    );
    if (!isSettlementBatch) return false;
    await database.run(
      "UPDATE pipeline_leases SET expires_at = ? WHERE lease_name = ?",
      "2000-01-01T00:00:00.000Z",
      harness.modules.quota.QUOTA_LEASE_NAME,
    );
    return true;
  };
}

/* -------------------------------------------------------------------------- */
/* A1 — normal governed sync on real D1                                      */
/* -------------------------------------------------------------------------- */

test("A1: a normal governed sync commits fixtures, run, state and both settlements on real D1", async () => {
  await withMiniflareDatabase(async (database) => {
    // Prove the engine identity: this is workerd's D1, not the node:sqlite shim.
    const identity = await database.raw.prepare("SELECT 1 AS ok").run();
    assert.equal(identity.meta?.served_by, "miniflare.db");
    await assert.rejects(
      database.raw.prepare("SELECT * FROM table_that_does_not_exist").all(),
      /no such table/i,
    );

    const { result, payload, calls } = await runPipeline(database, {
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: apiFootballFixtures([oneFixture()]) }),
      },
    });

    assert.equal(result.ok, true, `unexpected sidecar reason: ${result.reason}`);
    assert.equal(result.status, "succeeded");
    assert.equal(claimCalls(calls).length, 2);

    assert.equal(await database.count("fixtures"), 1);
    assert.equal((await runRow(database, payload.runId)).status, "succeeded");
    assert.equal(
      (await competitionState(database, "cmp_premier_league")).last_attempt_status,
      "succeeded",
    );

    const ledger = await ledgerRow(database, result.windowFrom);
    assert.equal(ledger.used, 2);
    assert.equal(ledger.used_schedule, 2);
    assert.equal(ledger.reserved, 0);

    const reservations = await database.all(
      "SELECT state, consumed, run_id, settlement_digest, ledger_applied_at FROM quota_reservations",
    );
    assert.equal(reservations.length, 2);
    assert.ok(reservations.every((row) => row.state === "settled"));
    assert.ok(reservations.every((row) => row.run_id === payload.runId));
    assert.ok(reservations.every((row) => row.ledger_applied_at !== null));
    assert.equal(new Set(reservations.map((row) => row.settlement_digest)).size, 1);

    // Public presentation: the fixture is visible and the page can say when it
    // was last synced.
    const page = await harness.modules.publicServer.listUpcomingFixtures("premier-league");
    assert.equal(page.unavailable, false);
    assert.equal(page.fixtures.length, 1);
    assert.equal(page.fixtures[0].homeTeam.name, "Home 8101");
    assert.equal(page.lastSyncedAt, payload.completedAt);
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A2 — UTC day crossing                                                     */
/* -------------------------------------------------------------------------- */

test("A2: crossing 00:00 UTC stops before the next fixture and settles on the old day", async () => {
  await withMiniflareDatabase(async (database) => {
    const base = new Date();
    base.setUTCHours(23, 59, 50, 0);
    const clock = fakeClock(base);
    const oldDay = base.toISOString().slice(0, 10);

    let fixtures = 0;
    const { result, payload, calls } = await runPipeline(database, {
      clock,
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39, 140] }) }),
        fixtures: () => {
          fixtures += 1;
          if (fixtures === 1) clock.advance(20_000);
          return { body: apiFootballFixtures([]) };
        },
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.reason, "quota_day_boundary");
    assert.equal(fixtureCalls(calls).length, 1, "the second fixture must not be requested");
    assert.ok(result.tags.includes("quota_day_boundary"));

    const fixturesEnvelope = payload.quota.find((entry) => entry.planDigest);
    assert.equal(fixturesEnvelope.quotaDay, oldDay);
    assert.equal(fixturesEnvelope.consumed, 1);

    // The whole run settles on the day it started, never on the new day.
    const ledger = await ledgerRow(database, oldDay);
    assert.equal(ledger.used, 2);
    assert.equal(ledger.reserved, 0);

    const days = await database.all(
      "SELECT quota_day FROM quota_ledger ORDER BY quota_day",
    );
    assert.deepEqual(days.map((row) => row.quota_day), [oldDay]);

    const reservations = await database.all(
      "SELECT quota_day, state FROM quota_reservations",
    );
    assert.ok(reservations.every((row) => row.quota_day === oldDay));
    assert.ok(reservations.every((row) => row.state === "settled"));
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A3 — duplicate submission                                                 */
/* -------------------------------------------------------------------------- */

test("A3: replaying a run is idempotent and a changed payload under the same run id is a conflict", async () => {
  await withMiniflareDatabase(async (database) => {
    const { result, payload } = await runPipeline(database, {
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: apiFootballFixtures([oneFixture({ id: 8201 })]) }),
      },
    });
    assert.equal(result.ok, true);
    assert.equal(await database.count("fixtures"), 1);

    const post = (body) =>
      new Request("https://sites.test/api/internal/matches-sidecar/ingest", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TEST_ENV.MATCHES_SIDECAR_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    await withEnv({ ...ROUTE_ENV, ...GOVERNANCE_ENV }, async () => {
      // Exact replay: accepted, no rewrite.
      const replay = await harness.modules.ingestRoute.POST(post(payload));
      assert.equal(replay.status, 200);
      const replayBody = await replay.json();
      assert.equal(replayBody.replayed, true);
      assert.equal(await database.count("fixtures"), 1);
      assert.equal(await database.count("fixture_sync_runs"), 1);
      const ledger = await ledgerRow(database, result.windowFrom);
      assert.equal(ledger.used, 2, "a replay must not debit twice");
      assert.equal(ledger.reserved, 0);

      // Same run id, different payload: refused, no partial write.
      const changed = structuredClone(payload);
      const envelope = changed.quota.find((entry) => entry.planDigest);
      envelope.providerRemainingAfter = (envelope.providerRemainingAfter ?? 0) + 1;
      const conflict = await harness.modules.ingestRoute.POST(post(changed));
      assert.equal(conflict.status, 409);
      assert.equal((await conflict.json()).error, "run_conflict");
      assert.equal(await database.count("fixtures"), 1);
      assert.equal(await database.count("fixture_sync_runs"), 1);
    });
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A4 — settlement failure                                                   */
/* -------------------------------------------------------------------------- */

test("A4: an expired lease inside the guarded tail rolls back run, state and settlement on real D1", async () => {
  await withMiniflareDatabase(async (database) => {
    database.d1.beforeBatch = expiryHook(database);

    const { result, payload } = await runPipeline(database, {
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: apiFootballFixtures([oneFixture({ id: 8301 })]) }),
      },
    });

    assert.equal(result.ok, false);
    database.d1.beforeBatch = null;

    // The run summary follows the Ingest verdict: a refused settlement is a
    // failed run with the Ingest reason, never a succeeded one (D-A).
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "lease_lost");
    assert.equal(result.sitesStatus, 409);

    // The guarded tail is one real D1 batch: nothing from it committed.
    assert.equal(await database.count("fixture_sync_runs"), 0);
    assert.equal(await database.count("competition_sync_state"), 0);
    assert.equal(await database.count("fixtures"), 0);

    const reservations = await database.all(
      "SELECT state, consumed, ledger_applied_at, run_id FROM quota_reservations",
    );
    assert.equal(reservations.length, 2);
    assert.ok(reservations.every((row) => row.state === "reserved"));
    assert.ok(reservations.every((row) => row.consumed === null));
    assert.ok(reservations.every((row) => row.ledger_applied_at === null));

    const ledger = await ledgerRow(database, payload.windowFrom);
    assert.equal(ledger.used, 0);
    assert.equal(ledger.reserved, 2, "the reservations stay held, nothing was reclaimed");
    assert.equal(ledger.used_schedule, 0);

    // The expired lease row is left in place; nothing reclaims it. A retry
    // cannot settle the abandoned holds because the lease is no longer live.
    const leases = await database.all(
      "SELECT lease_name, expires_at FROM pipeline_leases WHERE lease_name = ?",
      harness.modules.quota.QUOTA_LEASE_NAME,
    );
    assert.equal(leases.length, 1);
    assert.equal(leases[0].expires_at, "2000-01-01T00:00:00.000Z");
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A5 — non-atomic fixture chunk partial write                               */
/* -------------------------------------------------------------------------- */

test("A5: a failed guarded tail leaves earlier fixture chunks committed and the public page unsynced", async () => {
  await withMiniflareDatabase(async (database) => {
    const total = 40;
    let sawFixtureOnlyChunk = false;

    database.d1.beforeBatch = async (list) => {
      const runInsert = list.find((statement) =>
        statement.sql.includes("INSERT INTO fixture_sync_runs")
      );
      if (runInsert) {
        // Real invalid SQL: D1 aborts and rolls back this batch only.
        runInsert.poisonSql = INJECTED_FAILURE_SQL;
        return true;
      }
      if (list.some((statement) => statement.sql.includes("INSERT INTO fixtures"))) {
        sawFixtureOnlyChunk = true;
      }
      return false;
    };

    const { result } = await runPipeline(database, {
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: manyFixtures(total) }),
      },
    });

    assert.equal(result.ok, false);
    database.d1.beforeBatch = null;
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "ingest_failed");
    assert.equal(result.sitesStatus, 500);

    // A fixture-only chunk committed before the guarded tail. This is the
    // documented non-atomic window, observed on the real engine.
    assert.equal(sawFixtureOnlyChunk, true, "expected an earlier fixture-only chunk");

    const fixtures = await database.count("fixtures");
    assert.ok(fixtures > 0, "the earlier fixture chunk committed");
    assert.ok(fixtures < total, `the guarded tail did not commit the rest (${fixtures}/${total})`);
    assert.equal(await database.count("fixture_sync_runs"), 0);
    assert.equal(await database.count("competition_sync_state"), 0);

    const ledger = await ledgerRow(database, new Date().toISOString().slice(0, 10));
    assert.equal(ledger.used, 0);
    assert.equal(ledger.reserved, 2);

    // Public presentation impact: fixtures are visible, but the page cannot say
    // when they were last synced because no sync state committed.
    const page = await harness.modules.publicServer.listUpcomingFixtures("premier-league");
    assert.equal(page.unavailable, false);
    assert.equal(page.fixtures.length, fixtures);
    assert.equal(page.lastSyncedAt, null);
    assert.equal(page.lastDataReceivedAt, null);

    // The runbook's partial-write identification query must find this state.
    // The discriminating column is `last_data_received_at`, not
    // `last_succeeded_at`: a normal partial sync also leaves fixtures newer
    // than the last full success (A8 is the counter-example).
    const drift = await database.all(`
      SELECT f.competition_id,
             MAX(f.last_synced_at) AS newest_fixture,
             s.last_attempt_status,
             s.last_data_received_at
      FROM fixtures f
      LEFT JOIN competition_sync_state s
             ON s.competition_id = f.competition_id
      GROUP BY f.competition_id
      HAVING newest_fixture > COALESCE(s.last_data_received_at, '')
      ORDER BY newest_fixture DESC
    `);
    assert.deepEqual(
      drift.map((row) => row.competition_id),
      ["cmp_premier_league"],
      "the documented drift query must detect the partial write",
    );
    assert.equal(drift[0].last_data_received_at, null);
    assert.equal(drift[0].last_attempt_status, null);
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A6 — recovery after a partial write                                       */
/* -------------------------------------------------------------------------- */

test("A6: a healthy rerun after a partial write heals the competition without duplicating fixtures", async () => {
  await withMiniflareDatabase(async (database) => {
    const total = 40;
    const fixturesBody = manyFixtures(total);
    const overrides = () => ({
      leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
      fixtures: () => ({ body: fixturesBody }),
    });

    // Phase 1: break the guarded tail after an earlier fixture chunk committed.
    database.d1.beforeBatch = async (list) => {
      const runInsert = list.find((statement) =>
        statement.sql.includes("INSERT INTO fixture_sync_runs")
      );
      if (!runInsert) return false;
      runInsert.poisonSql = INJECTED_FAILURE_SQL;
      return true;
    };
    // Fixed instants keep the quota day and sync window deterministic. The
    // second run is 25 minutes later, past the 20-minute lease TTL but on the
    // same UTC day, which is how the next 6-hourly cron would recover.
    const phase1 = fakeClock(new Date("2026-06-15T10:00:00.000Z"));
    const failed = await runPipeline(database, {
      clock: phase1,
      requestIntervalMs: 0,
      overrides: overrides(),
    });
    assert.equal(failed.result.ok, false);
    database.d1.beforeBatch = null;

    const partialFixtures = await database.count("fixtures");
    assert.ok(partialFixtures > 0 && partialFixtures < total);
    assert.equal(await database.count("fixture_sync_runs"), 0);

    // Phase 2: the next scheduled sync starts from a clean claim and succeeds.
    const phase2 = fakeClock(new Date("2026-06-15T10:25:00.000Z"));
    const recovered = await runPipeline(database, {
      clock: phase2,
      requestIntervalMs: 0,
      overrides: overrides(),
    });
    assert.equal(recovered.result.ok, true, `recovery failed: ${recovered.result.reason}`);
    assert.equal(recovered.result.status, "succeeded");

    assert.equal(await database.count("fixtures"), total, "no duplicate fixture rows");
    assert.equal(await database.count("fixture_sync_runs"), 1);
    const state = await competitionState(database, "cmp_premier_league");
    assert.equal(state.last_attempt_status, "succeeded");
    assert.ok(state.last_succeeded_at);

    const page = await harness.modules.publicServer.listUpcomingFixtures("premier-league");
    assert.equal(page.fixtures.length, total);
    assert.equal(page.lastSyncedAt, recovered.payload.completedAt);

    // The abandoned holds from phase 1 are still reserved: recovery settles the
    // new run but does not reclaim the failed one's reservations.
    const ledger = await ledgerRow(database, recovered.result.windowFrom);
    assert.equal(ledger.used, 2, "only the recovered run was debited");
    assert.equal(ledger.reserved, 2, "the failed run's reservations remain held");
    const reservations = await database.all(
      "SELECT state, COUNT(*) AS count FROM quota_reservations GROUP BY state ORDER BY state",
    );
    assert.deepEqual(
      reservations.map((row) => [row.state, row.count]).sort(),
      [["reserved", 2], ["settled", 2]].sort(),
    );
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A7 — stale public "last synced" after a partial failure                   */
/* -------------------------------------------------------------------------- */

test("A7: after a partial failure the page keeps the old lastSyncedAt while some fixtures are newer", async () => {
  await withMiniflareDatabase(async (database) => {
    const baseFixtures = manyFixtures(20);
    const expandedFixtures = manyFixtures(47);

    const first = fakeClock(new Date("2026-06-15T10:00:00.000Z"));
    const success = await runPipeline(database, {
      clock: first,
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: baseFixtures }),
      },
    });
    assert.equal(success.result.ok, true);
    assert.equal(await database.count("fixtures"), 20);

    const firstPage = await harness.modules.publicServer.listUpcomingFixtures("premier-league");
    assert.equal(firstPage.fixtures.length, 20);
    assert.equal(firstPage.lastSyncedAt, success.payload.completedAt);

    // A later run expands the set to 47 but fails in the guarded tail.
    database.d1.beforeBatch = async (list) => {
      const runInsert = list.find((statement) =>
        statement.sql.includes("INSERT INTO fixture_sync_runs")
      );
      if (!runInsert) return false;
      runInsert.poisonSql = INJECTED_FAILURE_SQL;
      return true;
    };
    const second = fakeClock(new Date("2026-06-15T10:25:00.000Z"));
    const failed = await runPipeline(database, {
      clock: second,
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: expandedFixtures }),
      },
    });
    assert.equal(failed.result.ok, false);
    database.d1.beforeBatch = null;

    // Some existing rows were refreshed and some new rows committed, but the
    // page still reports the older successful sync because no new sync state
    // was committed. This is the visible consequence of non-atomic chunks.
    const page = await harness.modules.publicServer.listUpcomingFixtures("premier-league");
    assert.equal(page.lastSyncedAt, firstPage.lastSyncedAt);
    assert.ok(page.fixtures.length >= 20 && page.fixtures.length < 47);
    const newest = await database.get("SELECT MAX(last_synced_at) AS value FROM fixtures");
    assert.ok(
      Date.parse(newest.value) > Date.parse(page.lastSyncedAt),
      "fixture rows are newer than the page's lastSyncedAt",
    );
    assert.equal(await database.count("fixture_sync_runs"), 1, "only the first run is recorded");
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A8 — counter-example: a normal partial sync is not a partial write        */
/* -------------------------------------------------------------------------- */

test("A8: a normal partial sync keeps fixtures and last_data_received_at in step, so the drift query stays empty", async () => {
  await withMiniflareDatabase(async (database) => {
    // World Cup qualifying fans out into seven league requests, so one success
    // plus six provider failures is a competition-level `partial`: the guarded
    // tail commits, but `last_succeeded_at` stays behind. This is exactly the
    // state the old `newest_fixture > last_succeeded_at` rule misread as a
    // partial write (DOC-01).
    const wcqLeagues = [29, 30, 31, 32, 33, 34, 37];
    const clock = fakeClock(new Date("2026-06-15T10:00:00.000Z"));
    const out = await runPipeline(database, {
      clock,
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: wcqLeagues }) }),
        fixtures: (url) => {
          const leagueId = Number(url.searchParams.get("league"));
          if (leagueId === 29) {
            return { body: manyFixtures(6, { leagueId: 29 }) };
          }
          return { status: 500, body: { error: "provider_unavailable" } };
        },
      },
    });
    const result = out.result;

    assert.equal(result.ok, true, `partial run was refused: ${result.reason}`);
    assert.equal(result.status, "partial");
    assert.equal(result.sitesStatus, 200);

    // The tail committed: run row and sync state exist.
    const recorded = await runRow(database, result.runId);
    assert.equal(recorded.status, "partial");
    const state = await competitionState(database, "cmp_world_cup_qualifiers");
    assert.equal(state.last_attempt_status, "partial");
    assert.equal(state.last_data_received_at, out.payload.completedAt);
    assert.equal(state.last_succeeded_at, null);

    const newest = await database.get(
      "SELECT MAX(last_synced_at) AS value FROM fixtures WHERE competition_id = ?",
      "cmp_world_cup_qualifiers",
    );
    assert.equal(
      newest.value,
      state.last_data_received_at,
      "a committed partial run advances fixtures and last_data_received_at together",
    );
    // `last_succeeded_at` is still null above: the run was never fully
    // successful, yet the tail committed and the data is real.

    // The old rule flags this healthy partial sync.
    const legacy = await database.all(`
      SELECT f.competition_id, MAX(f.last_synced_at) AS newest_fixture
      FROM fixtures f
      LEFT JOIN competition_sync_state s
             ON s.competition_id = f.competition_id
      GROUP BY f.competition_id
      HAVING newest_fixture > COALESCE(s.last_succeeded_at, '')
    `);
    assert.deepEqual(
      legacy.map((row) => row.competition_id),
      ["cmp_world_cup_qualifiers"],
      "last_succeeded_at alone cannot separate partial from a partial write",
    );

    // The corrected rule does not: data was received, only the tail was partial.
    const drift = await database.all(`
      SELECT f.competition_id,
             MAX(f.last_synced_at) AS newest_fixture,
             s.last_attempted_at,
             s.last_attempt_status,
             s.last_data_received_at,
             s.last_succeeded_at
      FROM fixtures f
      LEFT JOIN competition_sync_state s
             ON s.competition_id = f.competition_id
      GROUP BY f.competition_id
      HAVING newest_fixture > COALESCE(s.last_data_received_at, '')
      ORDER BY newest_fixture DESC
    `);
    assert.deepEqual(drift, [], "a normal partial sync must not look like a partial write");

    // The second runbook query classifies it as a normal partial.
    const partial = await database.all(`
      SELECT f.competition_id,
             MAX(f.last_synced_at) AS newest_fixture,
             s.last_attempt_status,
             s.last_data_received_at,
             s.last_succeeded_at
      FROM fixtures f
      JOIN competition_sync_state s
        ON s.competition_id = f.competition_id
      GROUP BY f.competition_id
      HAVING newest_fixture <= s.last_data_received_at
         AND (s.last_succeeded_at IS NULL
              OR s.last_succeeded_at < s.last_data_received_at)
    `);
    assert.deepEqual(
      partial.map((row) => [row.competition_id, row.last_attempt_status]),
      [["cmp_world_cup_qualifiers", "partial"]],
    );
    assert.equal(partial[0].newest_fixture, out.payload.completedAt);

    // Public presentation: lastSyncedAt stays behind while data is visible, and
    // that is expected for a partial run, not evidence of a lost tail.
    const page = await harness.modules.publicServer.listUpcomingFixtures("world-cup-qualifiers");
    assert.equal(page.fixtures.length, 6);
    assert.equal(page.lastSyncedAt, null);
    assert.equal(page.lastDataReceivedAt, out.payload.completedAt);
    assert.equal(await database.count("fixture_sync_runs"), 1);
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* R1 helpers — deterministic interleaving and governed direct ingest         */
/* -------------------------------------------------------------------------- */

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function withTimeout(promise, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), 5000);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function installMiniflarePause(database, { query, batch } = {}) {
  const paused = deferred();
  const release = deferred();
  let armed = true;
  async function trigger() {
    if (!armed) return;
    armed = false;
    paused.resolve();
    await release.promise;
  }
  if (query) {
    database.d1.beforeQuery = async (sql, bound) => {
      if (armed && query(sql, bound ?? [])) await trigger();
    };
  }
  if (batch) {
    database.d1.beforeBatch = async (list) => {
      if (armed && batch(list)) await trigger();
      return false;
    };
  }
  return {
    paused: withTimeout(paused.promise, "acceptance pause hook did not fire"),
    release: () => release.resolve(),
    clear: () => {
      database.d1.beforeQuery = null;
      database.d1.beforeBatch = null;
    },
  };
}

function acceptGovernance() {
  return harness.modules.quotaConfig.resolveQuotaGovernanceSettings(GOVERNANCE_ENV);
}

function acceptDigest(payload) {
  return harness.modules.quotaContract.deriveIngestPayloadDigest({
    runId: payload.runId ?? null,
    startedAt: payload.startedAt,
    completedAt: payload.completedAt,
    windowFrom: payload.windowFrom,
    windowTo: payload.windowTo,
    requestCounts: payload.requestCounts,
    results: payload.results,
    quota: payload.quota ?? null,
    tags: payload.tags ?? null,
  });
}

async function acceptClaim(database, { ownerToken, reservationId }) {
  const policy = harness.modules.quota.resolveQuotaPolicy({
    provider: "api_football",
    limitTotal: 100,
    caps: { schedule: 100, retry: 0, manual: 0 },
  });
  const result = await harness.modules.quota.claimQuota({
    provider: "api_football",
    purpose: "schedule",
    phase: "catalog",
    ownerToken,
    quotaDay: "2026-08-17",
    requested: 1,
    policy,
    now: "2026-08-17T00:00:00.000Z",
    database: database.d1,
    reservationId,
  });
  assert.equal(result.granted, true, `claim was refused: ${result.reason}`);
  return {
    reservationId: result.reservationId,
    ownerToken,
    quotaDay: "2026-08-17",
    consumed: 1,
    providerRemainingAfter: 90,
  };
}

function acceptApiFixture({ id, provider = "api_football", round = "Regular Season - 1", offset = 0 }) {
  return normalizedFixture({
    provider,
    providerFixtureId: String(id),
    competitionId: "cmp_premier_league",
    kickoffAt: new Date(Date.UTC(2026, 7, 20, 15) + offset * 3_600_000).toISOString(),
    status: "scheduled",
    round,
    home: normalizedTeam({ providerId: `h${id}`, name: `Accept Home ${id}` }),
    away: normalizedTeam({ providerId: `a${id}`, name: `Accept Away ${id}` }),
  });
}

function acceptGovernedPayload({
  runId,
  quota,
  results,
  provider = "api_football",
  tags = ["acceptance_r1"],
}) {
  return harness.modules.normalize.parseMatchSyncPayload({
    startedAt: "2026-08-17T00:00:00.000Z",
    completedAt: "2026-08-17T00:01:00.000Z",
    windowFrom: "2026-08-17",
    windowTo: "2026-09-28",
    requestCounts: provider === "api_football"
      ? { apiFootball: 1, footballData: 0 }
      : { apiFootball: 0, footballData: 1 },
    runId,
    quota,
    tags,
    results,
  });
}

function acceptResults(provider, fixtures) {
  return [{
    competitionId: "cmp_premier_league",
    provider,
    supported: true,
    success: true,
    fixtures,
  }];
}

/* -------------------------------------------------------------------------- */
/* A9 — parallel different payloads on one run id                             */
/* -------------------------------------------------------------------------- */

test("A9: a larger payload racing a smaller one on the same run id conflicts on real D1 and writes nothing", async () => {
  await withMiniflareDatabase(async (database) => {
    const governance = acceptGovernance();
    const runId = "run_accept_r1_bulk";
    const envelope = await acceptClaim(database, {
      ownerToken: "owner_accept_bulk",
      reservationId: "qr_accept_bulk",
    });
    const payloadA = acceptGovernedPayload({
      runId,
      quota: [envelope],
      results: acceptResults("api_football", [
        acceptApiFixture({ id: 8801 }),
      ]),
    });
    const payloadB = acceptGovernedPayload({
      runId,
      quota: [envelope],
      results: acceptResults(
        "api_football",
        Array.from({ length: 60 }, (_, index) =>
          acceptApiFixture({ id: 8900 + index, offset: index })
        ),
      ),
    });

    const pause = installMiniflarePause(database, {
      query: (sql, bound) =>
        sql.includes("INSERT INTO pipeline_leases") &&
        sql.includes("ON CONFLICT(lease_name)") &&
        bound[0] === `matches-ingest-run:${runId}`,
      batch: (list) =>
        list.some((item) => item.sql.includes("INSERT INTO fixtures")) &&
        !list.some((item) => item.sql.includes("INSERT INTO fixture_sync_runs")),
    });
    const bPromise = ingestAt(database, payloadB, {
      governance,
      now: () => "2026-08-17T00:01:00.000Z",
    });
    let conflictError = null;
    try {
      await pause.paused;
      const resultA = await ingestAt(database, payloadA, {
        governance,
        now: () => "2026-08-17T00:01:00.000Z",
      });
      assert.equal(resultA.replayed, undefined);
      pause.release();
      await bPromise.catch((error) => {
        conflictError = error;
      });
    } finally {
      pause.release();
      pause.clear();
    }

    assert.equal(await database.count("fixtures"), 1);
    assert.equal(
      (await database.get("SELECT api_football_fixture_id FROM fixtures")).api_football_fixture_id,
      "8801",
    );
    assert.equal(conflictError?.code, "run_conflict");
    assert.equal(conflictError?.status, 409);
    assert.equal(await database.count("fixture_sync_runs"), 1);
    assert.equal(
      (await runRow(database, runId)).payload_digest,
      await acceptDigest(payloadA),
    );
    assert.equal(
      (await competitionState(database, "cmp_premier_league")).last_attempt_status,
      "succeeded",
    );
    const reservations = await database.all(
      "SELECT state, consumed, run_id FROM quota_reservations",
    );
    assert.equal(reservations.length, 1);
    assert.equal(reservations[0].state, "settled");
    assert.equal(reservations[0].run_id, runId);
    const ledger = await ledgerRow(database, "2026-08-17");
    assert.equal(ledger.used, 1);
    assert.equal(ledger.reserved, 0);
    assert.equal(
      (await database.all(
        "SELECT lease_name FROM pipeline_leases WHERE lease_name = ?",
        `matches-ingest-run:${runId}`,
      )).length,
      0,
    );
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A10 — same envelope, different business payload                            */
/* -------------------------------------------------------------------------- */

test("A10: same quota envelope with a different business payload racing on one run id is a conflict, never a replay", async () => {
  await withMiniflareDatabase(async (database) => {
    const governance = acceptGovernance();
    const runId = "run_accept_same_envelope";
    const envelope = await acceptClaim(database, {
      ownerToken: "owner_accept_same",
      reservationId: "qr_accept_same",
    });
    const payloadA = acceptGovernedPayload({
      runId,
      quota: [envelope],
      results: acceptResults("api_football", [
        acceptApiFixture({ id: 8811, round: "Regular Season - 1" }),
      ]),
    });
    const payloadB = acceptGovernedPayload({
      runId,
      quota: [envelope],
      results: acceptResults("api_football", [
        acceptApiFixture({ id: 8811, round: "Regular Season - 2" }),
      ]),
    });
    assert.notEqual(await acceptDigest(payloadA), await acceptDigest(payloadB));

    const pause = installMiniflarePause(database, {
      query: (sql, bound) =>
        (sql.includes("INSERT INTO pipeline_leases") &&
          sql.includes("ON CONFLICT(lease_name)") &&
          bound[0] === `matches-ingest-run:${runId}`) ||
        (sql.includes("FROM quota_reservations") &&
          sql.includes("WHERE reservation_id IN")),
    });
    const bPromise = ingestAt(database, payloadB, {
      governance,
      now: () => "2026-08-17T00:01:00.000Z",
    });
    try {
      await pause.paused;
      const resultA = await ingestAt(database, payloadA, {
        governance,
        now: () => "2026-08-17T00:01:00.000Z",
      });
      assert.equal(resultA.replayed, undefined);
      pause.release();
      await assert.rejects(
        bPromise,
        (error) => error.code === "run_conflict" && error.status === 409,
      );
    } finally {
      pause.release();
      pause.clear();
    }

    assert.equal(
      (await database.get(
        "SELECT round FROM fixtures WHERE api_football_fixture_id = ?",
        "8811",
      )).round,
      "Regular Season - 1",
    );
    assert.equal(await database.count("fixture_sync_runs"), 1);
    assert.equal(
      (await runRow(database, runId)).payload_digest,
      await acceptDigest(payloadA),
    );
    const reservations = await database.all(
      "SELECT state, run_id FROM quota_reservations",
    );
    assert.equal(reservations.length, 1);
    assert.equal(reservations[0].state, "settled");
    const ledger = await ledgerRow(database, "2026-08-17");
    assert.equal(ledger.used, 1);
    assert.equal(ledger.reserved, 0);
    assert.equal(
      (await database.all(
        "SELECT lease_name FROM pipeline_leases WHERE lease_name = ?",
        `matches-ingest-run:${runId}`,
      )).length,
      0,
    );
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A11 — historical payload_digest NULL is never a replay                     */
/* -------------------------------------------------------------------------- */

test("A11: a historical payload_digest NULL row rejects the same governed run id and is never backfilled", async () => {
  await withMiniflareDatabase(async (database) => {
    const governance = acceptGovernance();
    const runId = "run_accept_hist_null";
    await database.run(
      `INSERT INTO fixture_sync_runs (
        run_id, started_at, completed_at, status, window_from, window_to,
        api_football_requests, football_data_requests, competitions_succeeded,
        competitions_failed, fixtures_received, error_summary, created_at,
        payload_digest
      ) VALUES (?, ?, ?, 'succeeded', ?, ?, 1, 0, 1, 12, 0, NULL, ?, NULL)`,
      runId,
      "2026-08-16T00:00:00.000Z",
      "2026-08-16T00:01:00.000Z",
      "2026-08-16",
      "2026-09-27",
      "2026-08-16T00:01:00.000Z",
    );
    const payload = acceptGovernedPayload({
      runId,
      quota: undefined,
      provider: "football_data",
      results: acceptResults("football_data", []),
      tags: undefined,
    });
    await assert.rejects(
      ingestAt(database, payload, {
        governance,
        now: () => "2026-08-16T00:02:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    const row = await runRow(database, runId);
    assert.equal(row.payload_digest, null);
    assert.equal(row.status, "succeeded");
    assert.equal(await database.count("fixture_sync_runs"), 1);
    assert.equal(await database.count("fixtures"), 0);
    assert.equal(
      (await database.all(
        "SELECT lease_name FROM pipeline_leases WHERE lease_name = ?",
        `matches-ingest-run:${runId}`,
      )).length,
      0,
    );
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A12 �X partial governed run retains its run-id/digest binding               */
/* -------------------------------------------------------------------------- */

test("A12: a partial governed run keeps its digest binding, rejects another payload and resumes on real D1", async () => {
  await withMiniflareDatabase(async (database) => {
    const governance = acceptGovernance();
    const runId = "run_accept_r2_binding";
    const envelope = await acceptClaim(database, {
      ownerToken: "owner_accept_r2_binding",
      reservationId: "qr_accept_r2_binding",
    });
    const payloadA = acceptGovernedPayload({
      runId,
      quota: [envelope],
      results: acceptResults(
        "api_football",
        Array.from({ length: 80 }, (_, index) =>
          acceptApiFixture({ id: 9300 + index, offset: index })
        ),
      ),
    });
    const payloadB = acceptGovernedPayload({
      runId,
      quota: [envelope],
      results: acceptResults(
        "api_football",
        Array.from({ length: 5 }, (_, index) =>
          acceptApiFixture({ id: 9500 + index, offset: index })
        ),
      ),
    });
    const digestA = await acceptDigest(payloadA);
    assert.notEqual(digestA, await acceptDigest(payloadB));

    database.d1.beforeBatch = async (list) => {
      const runInsert = list.find((statement) =>
        statement.sql.includes("INSERT INTO fixture_sync_runs")
      );
      if (!runInsert) return false;
      runInsert.poisonSql = INJECTED_FAILURE_SQL;
      return true;
    };
    try {
      await assert.rejects(
        ingestAt(database, payloadA, {
          governance,
          now: () => "2026-08-17T00:01:00.000Z",
        }),
        /__miniflare_injected_failure__|no such table/i,
      );
    } finally {
      database.d1.beforeBatch = null;
    }

    const partialFixtures = await database.count("fixtures");
    assert.ok(partialFixtures > 0 && partialFixtures < 80, "expected a partial fixture chunk");
    assert.equal(await database.count("fixture_sync_runs"), 0);
    assert.equal(await database.count("competition_sync_state"), 0);
    const binding = await database.all(
      "SELECT owner_token, expires_at FROM pipeline_leases WHERE lease_name = ?",
      `matches-ingest-run:${runId}`,
    );
    assert.equal(binding.length, 1);
    assert.equal(binding[0].owner_token, digestA);
    assert.equal(binding[0].expires_at, "1970-01-01T00:00:00.000Z");

    await assert.rejects(
      ingestAt(database, payloadB, {
        governance,
        now: () => "2026-08-17T00:05:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(await database.count("fixtures"), partialFixtures);
    assert.equal(await database.count("fixture_sync_runs"), 0);
    assert.equal(
      (await database.all(
        "SELECT fixture_id FROM fixtures WHERE api_football_fixture_id = ?",
        "9500",
      )).length,
      0,
    );

    const retry = await ingestAt(database, payloadA, {
      governance,
      now: () => "2026-08-17T00:06:00.000Z",
    });
    assert.equal(retry.replayed, undefined);
    assert.equal(await database.count("fixtures"), 80);
    assert.equal(await database.count("fixture_sync_runs"), 1);
    assert.equal((await runRow(database, runId)).payload_digest, digestA);
    assert.equal(
      (await competitionState(database, "cmp_premier_league")).last_attempt_status,
      "succeeded",
    );
    const ledger = await ledgerRow(database, "2026-08-17");
    assert.equal(ledger.used, 1);
    assert.equal(ledger.reserved, 0);
    assert.equal(
      (await database.all(
        "SELECT lease_name FROM pipeline_leases WHERE lease_name = ?",
        `matches-ingest-run:${runId}`,
      )).length,
      0,
    );
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A13 �X governed football-data-only tail atomicity                          */
/* -------------------------------------------------------------------------- */

test("A13: a governed football-data-only tail failure rolls back run and state together and retries on real D1", async () => {
  await withMiniflareDatabase(async (database) => {
    const governance = acceptGovernance();
    const runId = "run_accept_r2_fd_tail";
    // 20 fixtures put the run row at the end of the first 75-statement chunk
    // and the sync state in the next chunk before the fix.
    const payloadA = acceptGovernedPayload({
      runId,
      quota: undefined,
      provider: "football_data",
      results: acceptResults(
        "football_data",
        Array.from({ length: 20 }, (_, index) =>
          acceptApiFixture({
            id: 9700 + index,
            provider: "football_data",
            offset: index,
          })
        ),
      ),
    });
    const payloadB = acceptGovernedPayload({
      runId,
      quota: undefined,
      provider: "football_data",
      results: acceptResults(
        "football_data",
        Array.from({ length: 5 }, (_, index) =>
          acceptApiFixture({
            id: 9800 + index,
            provider: "football_data",
            offset: index,
          })
        ),
      ),
    });
    const digestA = await acceptDigest(payloadA);
    assert.notEqual(digestA, await acceptDigest(payloadB));

    database.d1.beforeBatch = async (list) => {
      const stateInsert = list.find((statement) =>
        statement.sql.includes("INSERT INTO competition_sync_state")
      );
      if (!stateInsert) return false;
      stateInsert.poisonSql = INJECTED_FAILURE_SQL;
      return true;
    };
    try {
      await assert.rejects(
        ingestAt(database, payloadA, {
          governance,
          now: () => "2026-08-17T00:01:00.000Z",
        }),
        /__miniflare_injected_failure__|no such table/i,
      );
    } finally {
      database.d1.beforeBatch = null;
    }

    const partialFixtures = await database.count("fixtures");
    assert.ok(partialFixtures > 0 && partialFixtures < 20, "expected a partial fixture chunk");
    assert.equal(
      await database.count("fixture_sync_runs"),
      0,
      "the run row must roll back with the failed sync state",
    );
    assert.equal(
      await database.count("competition_sync_state"),
      0,
      "the sync state must not commit without the run row",
    );
    const binding = await database.all(
      "SELECT owner_token FROM pipeline_leases WHERE lease_name = ?",
      `matches-ingest-run:${runId}`,
    );
    assert.equal(binding.length, 1);
    assert.equal(binding[0].owner_token, digestA);

    await assert.rejects(
      ingestAt(database, payloadB, {
        governance,
        now: () => "2026-08-17T00:02:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(await database.count("fixtures"), partialFixtures);
    assert.equal(await database.count("fixture_sync_runs"), 0);

    const retry = await ingestAt(database, payloadA, {
      governance,
      now: () => "2026-08-17T00:03:00.000Z",
    });
    assert.equal(retry.replayed, undefined);
    assert.equal(await database.count("fixtures"), 20);
    assert.equal(await database.count("fixture_sync_runs"), 1);
    assert.equal((await runRow(database, runId)).payload_digest, digestA);
    const state = await competitionState(database, "cmp_premier_league");
    assert.equal(state.last_attempt_status, "succeeded");
    assert.equal(state.last_data_received_at, "2026-08-17T00:01:00.000Z");
    assert.equal(
      (await database.all(
        "SELECT lease_name FROM pipeline_leases WHERE lease_name = ?",
        `matches-ingest-run:${runId}`,
      )).length,
      0,
    );
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* R3 helpers — partial governed runs on real D1                              */
/* -------------------------------------------------------------------------- */

async function seedAcceptPartialRun(database, {
  runId,
  ownerToken,
  reservationId,
  count = 60,
  startId = 10500,
}) {
  const governance = acceptGovernance();
  const envelope = await acceptClaim(database, { ownerToken, reservationId });
  const payloadA = acceptGovernedPayload({
    runId,
    quota: [envelope],
    results: acceptResults(
      "api_football",
      Array.from({ length: count }, (_, index) =>
        acceptApiFixture({ id: startId + index, offset: index })
      ),
    ),
  });
  database.d1.beforeBatch = async (list) => {
    const runInsert = list.find((statement) =>
      statement.sql.includes("INSERT INTO fixture_sync_runs")
    );
    if (!runInsert) return false;
    runInsert.poisonSql = INJECTED_FAILURE_SQL;
    return true;
  };
  try {
    await assert.rejects(
      ingestAt(database, payloadA, {
        governance,
        now: () => "2026-08-17T00:01:00.000Z",
      }),
      /__miniflare_injected_failure__|no such table/i,
    );
  } finally {
    database.d1.beforeBatch = null;
  }
  const partialFixtures = await database.count("fixtures");
  assert.ok(partialFixtures > 0 && partialFixtures < count, "expected a partial fixture chunk");
  assert.equal(await database.count("fixture_sync_runs"), 0);
  assert.equal(await database.count("competition_sync_state"), 0);
  const digestA = await acceptDigest(payloadA);
  const binding = await database.all(
    "SELECT owner_token, expires_at FROM pipeline_leases WHERE lease_name = ?",
    `matches-ingest-run:${runId}`,
  );
  assert.equal(binding.length, 1);
  assert.equal(binding[0].owner_token, digestA);
  assert.equal(binding[0].expires_at, "1970-01-01T00:00:00.000Z");
  return { governance, payloadA, digestA, partialFixtures };
}

async function assertAcceptComplete(database, runId, digestA, count) {
  assert.equal(await database.count("fixtures"), count);
  assert.equal(await database.count("fixture_sync_runs"), 1);
  const row = await runRow(database, runId);
  assert.equal(row.payload_digest, digestA);
  assert.equal(row.status, "partial");
  const state = await competitionState(database, "cmp_premier_league");
  assert.equal(state.last_attempt_status, "succeeded");
  assert.equal(state.last_data_received_at, "2026-08-17T00:01:00.000Z");
  const reservations = await database.all(
    "SELECT state, run_id FROM quota_reservations",
  );
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].state, "settled");
  assert.equal(reservations[0].run_id, runId);
  const ledger = await ledgerRow(database, "2026-08-17");
  assert.equal(ledger.used, 1);
  assert.equal(ledger.reserved, 0);
  assert.equal(
    (await database.all(
      "SELECT lease_name FROM pipeline_leases WHERE lease_name = ?",
      `matches-ingest-run:${runId}`,
    )).length,
    0,
  );
}

/* -------------------------------------------------------------------------- */
/* A14 — repeated same-digest retry failure on real D1                        */
/* -------------------------------------------------------------------------- */

test("A14: a same-digest retry failing before its first batch keeps the binding and the run completes on real D1", async () => {
  await withMiniflareDatabase(async (database) => {
    const runId = "run_accept_r3_retry_failure";
    const { governance, payloadA, digestA, partialFixtures } =
      await seedAcceptPartialRun(database, {
        runId,
        ownerToken: "owner_accept_r3_retry",
        reservationId: "qr_accept_r3_retry",
        count: 80,
        startId: 10500,
      });
    const payloadB = acceptGovernedPayload({
      runId,
      quota: payloadA.quota,
      results: acceptResults(
        "api_football",
        Array.from({ length: 5 }, (_, index) =>
          acceptApiFixture({ id: 10700 + index, offset: index })
        ),
      ),
    });
    assert.notEqual(digestA, await acceptDigest(payloadB));

    database.d1.beforeBatch = async () => {
      throw new Error("__injected_first_batch_failure__");
    };
    try {
      await assert.rejects(
        ingestAt(database, payloadA, {
          governance,
          now: () => "2026-08-17T00:02:00.000Z",
        }),
        /__injected_first_batch_failure__/,
      );
    } finally {
      database.d1.beforeBatch = null;
    }
    assert.equal(await database.count("fixtures"), partialFixtures);
    assert.equal(await database.count("fixture_sync_runs"), 0);
    const retained = await database.all(
      "SELECT owner_token, expires_at FROM pipeline_leases WHERE lease_name = ?",
      `matches-ingest-run:${runId}`,
    );
    assert.equal(retained.length, 1);
    assert.equal(retained[0].owner_token, digestA);
    assert.equal(retained[0].expires_at, "1970-01-01T00:00:00.000Z");

    await assert.rejects(
      ingestAt(database, payloadB, {
        governance,
        now: () => "2026-08-17T00:03:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(await database.count("fixtures"), partialFixtures);
    assert.equal(await database.count("fixture_sync_runs"), 0);
    assert.equal(
      (await database.get(
        "SELECT COUNT(*) AS count FROM fixtures WHERE api_football_fixture_id = ?",
        "10700",
      )).count,
      0,
    );

    const completed = await ingestAt(database, payloadA, {
      governance,
      now: () => "2026-08-17T00:04:00.000Z",
    });
    assert.equal(completed.replayed, undefined);
    await assertAcceptComplete(database, runId, digestA, 80);
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* A15 — committed batch with a lost acknowledgement on real D1               */
/* -------------------------------------------------------------------------- */

test("A15: a committed first batch whose acknowledgement is lost keeps the binding on real D1", async () => {
  await withMiniflareDatabase(async (database) => {
    const runId = "run_accept_r3_lost_ack";
    const { governance, payloadA, digestA, partialFixtures } =
      await seedAcceptPartialRun(database, {
        runId,
        ownerToken: "owner_accept_r3_lost_ack",
        reservationId: "qr_accept_r3_lost_ack",
        count: 80,
        startId: 10800,
      });
    const payloadB = acceptGovernedPayload({
      runId,
      quota: payloadA.quota,
      results: acceptResults(
        "api_football",
        Array.from({ length: 5 }, (_, index) =>
          acceptApiFixture({ id: 11000 + index, offset: index })
        ),
      ),
    });
    assert.notEqual(digestA, await acceptDigest(payloadB));

    const originalBatch = database.d1.batch.bind(database.d1);
    let lostAck = false;
    database.d1.batch = async (list) => {
      const result = await originalBatch(list);
      if (
        !lostAck &&
        list.some((item) => item.sql.includes("INSERT INTO fixtures")) &&
        !list.some((item) => item.sql.includes("INSERT INTO fixture_sync_runs"))
      ) {
        lostAck = true;
        throw new Error("__injected_lost_batch_ack__");
      }
      return result;
    };
    try {
      await assert.rejects(
        ingestAt(database, payloadA, {
          governance,
          now: () => "2026-08-17T00:02:00.000Z",
        }),
        /__injected_lost_batch_ack__/,
      );
    } finally {
      database.d1.batch = originalBatch;
    }
    assert.equal(lostAck, true, "the batch committed before the acknowledgement was lost");
    assert.equal(await database.count("fixture_sync_runs"), 0);
    assert.ok((await database.count("fixtures")) >= partialFixtures);
    const retained = await database.all(
      "SELECT owner_token, expires_at FROM pipeline_leases WHERE lease_name = ?",
      `matches-ingest-run:${runId}`,
    );
    assert.equal(retained.length, 1);
    assert.equal(retained[0].owner_token, digestA);
    assert.equal(retained[0].expires_at, "1970-01-01T00:00:00.000Z");

    await assert.rejects(
      ingestAt(database, payloadB, {
        governance,
        now: () => "2026-08-17T00:03:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(await database.count("fixture_sync_runs"), 0);

    const completed = await ingestAt(database, payloadA, {
      governance,
      now: () => "2026-08-17T00:04:00.000Z",
    });
    assert.equal(completed.replayed, undefined);
    await assertAcceptComplete(database, runId, digestA, 80);
  }, LEDGER_MIGRATIONS);
});

test("A9: upgrading a populated 0005 D1 to 0006 preserves the ledger and its settlement trigger", async () => {
  // Keep the historical upgrade baseline: governed ingest needs payload_digest
  // to populate the pre-0006 ledger, then 0006 is applied to that data.
  await withMiniflareDatabase(async (database) => {
    const sync = (time) => runPipeline(database, {
      clock: fakeClock(new Date(time)),
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: apiFootballFixtures([oneFixture()]) }),
      },
    });
    const before = await sync("2026-06-15T10:00:00.000Z");
    assert.equal(before.result.status, "succeeded");
    const day = before.result.windowFrom;
    const ledger = await ledgerRow(database, day);
    assert.equal(ledger.used, 2);
    const reservations = () => database.all("SELECT * FROM quota_reservations ORDER BY reservation_id");
    const settled = await reservations();
    assert.equal(settled.length, 2);
    const trigger = () => database.get(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='quota_reservations_apply_settlement'",
    );
    const original = await trigger();
    assert.ok(original?.sql);
    const migration = await readFile(new URL("../../../drizzle/0006_news_observations.sql", import.meta.url), "utf8");
    const statements = migration.split("--> statement-breakpoint").map(sql => sql.trim()).filter(Boolean);
    await database.raw.batch(statements.map(sql => database.raw.prepare(sql)));

    assert.equal(await database.count("raw_post_observations"), 0);
    assert.deepEqual(await ledgerRow(database, day), ledger);
    assert.deepEqual(await reservations(), settled);
    assert.deepEqual(await trigger(), original);
    assert.equal((await runRow(database, before.payload.runId)).status, "succeeded");

    const afterUpgrade = await sync("2026-06-15T10:25:00.000Z");
    assert.equal(afterUpgrade.result.status, "succeeded");
    assert.notEqual(afterUpgrade.payload.runId, before.payload.runId);
    const updated = await ledgerRow(database, day);
    assert.equal(updated.used, 4);
    assert.equal(updated.used_schedule, 4);
    assert.equal(updated.reserved, 0);
    assert.equal(updated.counter_mismatch, 0);
    const rows = await reservations();
    assert.equal(rows.length, 4);
    assert.ok(rows.every(row => row.state === "settled" && row.ledger_applied_at !== null));
    assert.equal(await database.count("fixtures"), 1);
    assert.deepEqual(await database.all("PRAGMA foreign_key_check"), []);
  }, [...BASELINE_LEDGER_MIGRATIONS, PAYLOAD_DIGEST_MIGRATION]);
});

test("A16: upgrading a populated 0006 D1 to 0007 preserves news, matches, ledger, trigger and historical NULL payload_digest", async () => {
  await withMiniflareDatabase(async (database) => {
    const sync = (time) => runPipeline(database, {
      clock: fakeClock(new Date(time)),
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: apiFootballFixtures([oneFixture()]) }),
      },
    });
    const day = "2026-06-15";
    const historicalRunId = "run_upgrade_06";
    // Seed a populated 0006 database directly. Governed product code that
    // writes payload_digest is deployed only after 0007 exists, so this test
    // proves the schema upgrade itself without applying 0007 early.
    await database.run(`
      INSERT INTO teams (team_id, canonical_key, name) VALUES (?, ?, ?)
    `, "team_upgrade_home", "upgrade home", "Upgrade Home");
    await database.run(`
      INSERT INTO teams (team_id, canonical_key, name) VALUES (?, ?, ?)
    `, "team_upgrade_away", "upgrade away", "Upgrade Away");
    await database.run(`
      INSERT INTO fixtures (
        fixture_id, api_football_fixture_id, competition_id, home_team_id,
        away_team_id, kickoff_at, status, round, primary_provider, last_synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      "fixture_upgrade_06",
      "legacy_fixture_06",
      "cmp_premier_league",
      "team_upgrade_home",
      "team_upgrade_away",
      "2026-09-10T18:00:00.000Z",
      "scheduled",
      "Regular Season - 1",
      "api_football",
      "2026-08-01T00:01:00.000Z",
    );
    await database.run(`
      INSERT INTO competition_sync_state (
        competition_id, last_attempted_at, last_succeeded_at,
        last_data_received_at, last_attempt_status, last_error_summary, updated_at
      ) VALUES (?, ?, ?, ?, 'succeeded', NULL, ?)
    `,
      "cmp_premier_league",
      "2026-08-01T00:01:00.000Z",
      "2026-08-01T00:01:00.000Z",
      "2026-08-01T00:01:00.000Z",
      "2026-08-01T00:01:00.000Z",
    );
    await database.run(`
      INSERT INTO fixture_sync_runs (
        run_id, started_at, completed_at, status, window_from, window_to,
        api_football_requests, football_data_requests, competitions_succeeded,
        competitions_failed, fixtures_received, error_summary, created_at
      ) VALUES (?, ?, ?, 'succeeded', ?, ?, 1, 0, 1, 0, 1, NULL, ?)
    `,
      historicalRunId,
      "2026-08-01T00:00:00.000Z",
      "2026-08-01T00:01:00.000Z",
      "2026-08-01",
      "2026-09-12",
      "2026-08-01T00:01:00.000Z",
    );
    await database.run(`
      INSERT INTO quota_ledger (
        provider, quota_day, enforcement, limit_total, used, reserved,
        used_schedule, updated_at
      ) VALUES ('api_football', ?, 'daily', 100, 1, 0, 1, ?)
    `, day, "2026-08-01T00:01:00.000Z");
    await database.run(`
      INSERT INTO quota_reservations (
        reservation_id, provider, quota_day, purpose, phase, owner_token,
        lease_epoch, requested, request_digest, settlement_digest, consumed,
        provider_remaining_after, state, debited, ledger_applied_at, run_id,
        created_at, expires_at, settled_at
      ) VALUES (?, 'api_football', ?, 'schedule', 'catalog', ?, ?, 1, ?, ?, 1, 99,
        'settled', 1, ?, ?, ?, ?, ?)
    `,
      "qr_upgrade_06",
      day,
      "upgrade_owner",
      "upgrade_epoch",
      "upgrade_request",
      "upgrade_settlement",
      "2026-08-01T00:01:00.000Z",
      historicalRunId,
      "2026-08-01T00:00:00.000Z",
      "2026-08-01T00:01:00.000Z",
      "2026-08-01T00:01:00.000Z",
    );

    const ledger = await ledgerRow(database, day);
    assert.equal(ledger.used, 1);
    const reservations = () => database.all("SELECT * FROM quota_reservations ORDER BY reservation_id");
    const settled = await reservations();
    assert.equal(settled.length, 1);
    const trigger = () => database.get(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='quota_reservations_apply_settlement'",
    );
    const originalTrigger = await trigger();
    assert.ok(originalTrigger?.sql);
    const historicalRun = await runRow(database, historicalRunId);
    assert.equal(historicalRun.status, "succeeded");
    assert.equal("payload_digest" in historicalRun, false, "0006 has no payload_digest column yet");

    // Populate the news schema created by 0006 so the upgrade has data in
    // every affected area, not just matches and quota ledger rows.
    await database.run(`
      INSERT INTO raw_posts (
        raw_post_id, source, source_post_id, caption_raw, media_type,
        source_permalink, source_published_at, first_seen_at, last_seen_at,
        processed, content_hash, current_revision_id, created_at
      ) VALUES (?, '433', ?, ?, 'IMAGE', ?, ?, ?, ?, 1, ?, ?, ?)
    `,
      "post_upgrade_06",
      "upgrade-post-06",
      "Player A could join Club B.",
      "https://www.instagram.com/p/upgrade-post-06/",
      "2026-08-01T00:00:00.000Z",
      "2026-08-01T00:01:00.000Z",
      "2026-08-01T00:01:00.000Z",
      "hash_upgrade_06",
      "rev_upgrade_06",
      "2026-08-01T00:01:00.000Z",
    );
    await database.run(`
      INSERT INTO raw_post_revisions (
        revision_id, raw_post_id, revision_number, content_hash, caption_raw,
        media_type, source_permalink, source_published_at, observed_at
      ) VALUES (?, ?, 1, ?, ?, 'IMAGE', ?, ?, ?)
    `,
      "rev_upgrade_06",
      "post_upgrade_06",
      "hash_upgrade_06",
      "Player A could join Club B.",
      "https://www.instagram.com/p/upgrade-post-06/",
      "2026-08-01T00:00:00.000Z",
      "2026-08-01T00:01:00.000Z",
    );
    await database.run(`
      INSERT INTO raw_post_observations (
        observation_id, raw_post_id, revision_id, seq, operation_id, kind, observed_at
      ) VALUES (?, ?, ?, 1, ?, 'baseline', ?)
    `,
      "obs_upgrade_06",
      "post_upgrade_06",
      "rev_upgrade_06",
      "op_upgrade_06",
      "2026-08-01T00:01:00.000Z",
    );
    await database.run(
      "UPDATE raw_posts SET current_observation_id = ? WHERE raw_post_id = ?",
      "obs_upgrade_06",
      "post_upgrade_06",
    );
    await database.run(`
      INSERT INTO processing_runs (
        run_id, raw_post_id, revision_id, input_content_hash, pipeline_version,
        provider, model, prompt_version, schema_version, status, retry_count,
        input_observation_id
      ) VALUES (?, ?, ?, ?, 'news-v1.5', 'mock', 'model', 'p', 's', 'succeeded', 0, ?)
    `,
      "run_upgrade_processing_06",
      "post_upgrade_06",
      "rev_upgrade_06",
      "hash_upgrade_06",
      "obs_upgrade_06",
    );
    await database.run(`
      INSERT INTO source_assertions (
        assertion_id, raw_post_id, revision_id, source, assertion_type,
        subject_text, predicate, object_text, modality, evidence_excerpt,
        confidence, observation_id
      ) VALUES (?, ?, ?, '433', 'transfer', 'Player A', 'could_join', 'Club B',
        'possible', ?, 0.9, ?)
    `,
      "assert_upgrade_06",
      "post_upgrade_06",
      "rev_upgrade_06",
      "Player A could join Club B.",
      "obs_upgrade_06",
    );
    await database.run(`
      INSERT INTO assertion_status_history (
        history_id, assertion_id, previous_status, next_status, reason,
        processing_run_id, cause_observation_id
      ) VALUES (?, ?, NULL, 'active', 'seed', ?, ?)
    `,
      "hist_upgrade_06",
      "assert_upgrade_06",
      "run_upgrade_processing_06",
      "obs_upgrade_06",
    );
    await database.run(`
      INSERT INTO news_events (
        event_id, category, event_state, primary_source, event_proposition,
        event_key, first_source_published_at, last_source_published_at, review_state
      ) VALUES (?, 'transfer', 'developing', '433', ?, ?, ?, ?, 'auto_approved')
    `,
      "event_upgrade_06",
      "Player A could join Club B.",
      "event_key_upgrade_06",
      "2026-08-01T00:00:00.000Z",
      "2026-08-01T00:00:00.000Z",
    );
    await database.run(`
      INSERT INTO news_articles (
        article_id, event_id, current_revision_number, article_status, published_at
      ) VALUES (?, ?, 1, 'published', ?)
    `,
      "article_upgrade_06",
      "event_upgrade_06",
      "2026-08-01T02:00:00.000Z",
    );
    await database.run(`
      INSERT INTO article_revisions (
        article_revision_id, article_id, revision_number, title, summary, body,
        article_status, used_assertion_ids_json, provider, model, prompt_version,
        schema_version, generated_at, published_at, public_snapshot_json
      ) VALUES (?, ?, 1, ?, ?, NULL, 'published', ?, 'mock', 'model', 'p', 's',
        ?, ?, ?)
    `,
      "artrev_upgrade_06",
      "article_upgrade_06",
      "Player A could join Club B.",
      "Player A could join Club B.",
      "[\"assert_upgrade_06\"]",
      "2026-08-01T02:00:00.000Z",
      "2026-08-01T02:00:00.000Z",
      "{\"summary\":\"Player A could join Club B.\"}",
    );
    await database.run(`
      INSERT INTO article_evidence (article_revision_id, assertion_id, supported_claim)
      VALUES (?, ?, ?)
    `,
      "artrev_upgrade_06",
      "assert_upgrade_06",
      "Player A could join Club B.",
    );

    const preservedTables = [
      "raw_posts",
      "raw_post_revisions",
      "raw_post_observations",
      "processing_runs",
      "source_assertions",
      "assertion_status_history",
      "news_events",
      "news_articles",
      "article_revisions",
      "article_evidence",
      "fixtures",
      "teams",
      "competition_sync_state",
    ];
    const snapshot = async () => Object.fromEntries(
      await Promise.all(preservedTables.map(async (table) => [
        table,
        await database.all(`SELECT * FROM ${table} ORDER BY rowid`),
      ])),
    );
    const beforeUpgrade = await snapshot();

    const migration = await readFile(
      new URL(`../../../${PAYLOAD_DIGEST_MIGRATION}`, import.meta.url),
      "utf8",
    );
    const statements = migration
      .split("--> statement-breakpoint")
      .map((sql) => sql.trim())
      .filter(Boolean);
    assert.equal(statements.length, 1);
    await database.raw.prepare(statements[0]).run();

    assert.deepEqual(await snapshot(), beforeUpgrade, "0007 must not rewrite existing data");
    assert.deepEqual(await ledgerRow(database, day), ledger);
    assert.deepEqual(await reservations(), settled);
    assert.deepEqual(await trigger(), originalTrigger);
    const migratedRun = await runRow(database, historicalRunId);
    assert.equal(migratedRun.payload_digest, null, "historical payload_digest stays NULL");
    const { payload_digest: _digest, ...preservedRun } = migratedRun;
    assert.deepEqual(preservedRun, historicalRun);

    const afterUpgrade = await sync("2026-06-15T10:25:00.000Z");
    assert.equal(afterUpgrade.result.status, "succeeded");
    assert.notEqual(afterUpgrade.payload.runId, historicalRunId);
    const updated = await ledgerRow(database, day);
    assert.equal(updated.used, 3);
    assert.equal(updated.used_schedule, 3);
    assert.equal(updated.reserved, 0);
    assert.equal(updated.counter_mismatch, 0);
    const rows = await reservations();
    assert.equal(rows.length, 3);
    assert.ok(rows.every(row => row.state === "settled" && row.ledger_applied_at !== null));
    const newRun = await runRow(database, afterUpgrade.payload.runId);
    assert.equal(newRun.status, "succeeded");
    assert.equal(typeof newRun.payload_digest, "string");
    assert.ok(newRun.payload_digest.length > 0);
    assert.equal((await runRow(database, historicalRunId)).payload_digest, null);
    assert.deepEqual(await database.all("PRAGMA foreign_key_check"), []);
  }, [...BASELINE_LEDGER_MIGRATIONS, NEWS_OBSERVATION_MIGRATION]);
});

for (const [scenario, elapsed, success] of [
  ["before expiry", 9, true], ["exact expiry", 10, false], ["after expiry", 11, false],
  ["waiting for tail", 11, false], ["during tail", 11, false],
  ["last statement", 11, false], ["new owner", 9, false], ["new epoch", 9, false],
  ["cross UTC day", 9, true], ["expired across UTC day", 11, false],
]) test("P1-02: 35 fixtures, " + scenario, async () => {
  await withMiniflareDatabase(async database => {
    const crossDay = scenario.includes("UTC day");
    const start = crossDay ? "2026-06-15T23:50:00.000Z" : "2026-06-15T10:00:00.000Z";
    const clock = fakeClock(new Date(start));
    const leaseName = harness.modules.quota.QUOTA_LEASE_NAME;
    const lease = () => database.get("SELECT * FROM pipeline_leases WHERE lease_name=?", leaseName);
    let headSeen = false, tailSeen = false, advanced = false;
    const tick = () => {
      assert.equal(advanced, false);
      clock.advance(elapsed);
      advanced = true;
    };
    database.d1.beforeBatch = async list => {
      const tail = list.some(s => /UPDATE quota_reservations\s+SET state = 'settled'/.test(s.sql));
      if (!tail) {
        if (!headSeen && list.some(s => s.sql.includes("INSERT INTO fixtures"))) {
          headSeen = true;
          assert.equal(Date.parse((await lease()).expires_at) - clock.clock().getTime(), 10);
          if (!["waiting for tail", "during tail", "last statement"].includes(scenario)) tick();
        }
        return false;
      }
      tailSeen = true;
      if (scenario === "waiting for tail") tick();
      if (scenario === "new owner") await database.run(
        "UPDATE pipeline_leases SET owner_token='replacement' WHERE lease_name=?", leaseName);
      if (scenario === "new epoch") await database.run(
        "UPDATE pipeline_leases SET acquired_at=? WHERE lease_name=?", clock.clock().toISOString(), leaseName);
      return true;
    };
    if (scenario === "during tail" || scenario === "last statement") {
      let releaseSeen = false;
      database.d1.beforeStatement = async (_, item) => {
        if (!tailSeen) return false;
        if (item.sql.includes("DELETE FROM pipeline_leases")) releaseSeen = true;
        if (!item.sql.includes("INSERT INTO quota_ledger_assertions")) return false;
        if (scenario === "last statement" && !releaseSeen) return false;
        tick();
        return true;
      };
    }
    const { result } = await runPipeline(database, {
      clock, requestIntervalMs: 0,
      beforeIngest: () => clock.advance(20 * 60_000 - 10),
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: manyFixtures(35) }),
      },
    });
    assert.ok(headSeen && tailSeen && advanced);
    assert.equal(result.ok, success);
    const ledger = await ledgerRow(database, "2026-06-15");
    assert.equal(ledger.used, success ? 2 : 0);
    assert.equal(ledger.used_schedule, ledger.used);
    assert.equal(ledger.reserved, success ? 0 : 2);
    assert.equal(ledger.counter_mismatch, 0);
    assert.equal(await database.count("quota_ledger"), 1);
    assert.equal(await database.count("fixture_sync_runs"), Number(success));
    const states = await database.count("competition_sync_state");
    const fixtures = await database.count("fixtures");
    const rows = await database.all("SELECT * FROM quota_reservations");
    assert.equal(rows.length, 2);
    if (success) {
      assert.equal(result.status, "succeeded");
      assert.equal(fixtures, 35);
      assert.ok(states > 0);
      assert.ok(rows.every(r => r.state === "settled" && r.ledger_applied_at === clock.clock().toISOString()));
    } else {
      assert.equal(result.reason, "lease_lost");
      assert.equal(result.sitesStatus, 409);
      assert.equal(states, 0);
      assert.ok(fixtures > 0 && fixtures < 35);
      assert.ok(rows.every(r => r.state === "reserved" && r.consumed === null &&
        r.ledger_applied_at === null && r.settled_at === null && r.run_id === null));
      assert.ok(await lease());
      if (scenario === "new owner") assert.equal((await lease()).owner_token, "replacement");
    }
    assert.deepEqual(await database.all("PRAGMA foreign_key_check"), []);
  }, LEDGER_MIGRATIONS);
});

test("P1-02: native D1 clock rejects a stale preflight without SQL clock substitution", async () => {
  await withMiniflareDatabase(async database => {
    // Only the application's clock lags. Use the engine's real time for the
    // entire transaction, including the lease check and failure diagnosis.
    const { utc } = await database.get("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS utc");
    const clock = fakeClock(new Date(Date.parse(utc) - 21 * 60_000));
    let guarded = false;
    database.d1.beforeBatch = async list => {
      if (!list.some(s => /UPDATE quota_reservations\s+SET state = 'settled'/.test(s.sql))) return false;
      assert.equal(database.d1.clock, undefined);
      const { expires_at } = await database.get("SELECT expires_at FROM pipeline_leases WHERE lease_name=?",
        harness.modules.quota.QUOTA_LEASE_NAME);
      assert.ok(expires_at > clock.clock().toISOString() && expires_at < utc);
      guarded = true;
      return true;
    };
    const { result } = await runPipeline(database, {
      clock, requestIntervalMs: 0,
      beforeIngest: () => { database.d1.clock = undefined; },
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({ body: manyFixtures(35) }),
      },
    });
    assert.ok(guarded);
    assert.equal(result.reason, "lease_lost");
    assert.equal(result.sitesStatus, 409);
    assert.equal(await database.count("fixture_sync_runs"), 0);
    assert.equal(await database.count("competition_sync_state"), 0);
    const ledger = await ledgerRow(database, clock.today());
    assert.deepEqual([ledger.used, ledger.reserved, ledger.counter_mismatch], [0, 2, 0]);
    assert.equal(await database.count("quota_reservations WHERE state='reserved' AND ledger_applied_at IS NULL"), 2);
    assert.deepEqual(await database.all("PRAGMA foreign_key_check"), []);
  }, LEDGER_MIGRATIONS);
});

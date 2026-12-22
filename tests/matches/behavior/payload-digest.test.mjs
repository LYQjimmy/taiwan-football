// Phase 1A-6c P0 — whole-payload digest and governed Ingest replay.
//
// The earlier settlement digest only covered quota envelopes. These checks
// pin the whole business payload (times, window, request counts, results,
// fixtures, teams, status, round, errorClass, quota, tags) and exercise both
// governed provider paths: API-Football + quota, and football-data-only.
//
// Also covered: lost-response replay, changed business field conflict,
// concurrent submission, historical `payload_digest IS NULL` (never a replay,
// never backfilled), and the ungoverned legacy path staying NULL.
//
// R1 (independent review): parallel conflicting payloads fence before any
// chunk writes on both the governed and football-data-only paths; the same
// quota envelope with a different business payload is never a replay; and
// canonical result/tag ordering drives the digest, actual writes and
// `error_summary` truncation identically.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  GOVERNANCE_ENV,
  LEDGER_MIGRATIONS,
  countRows,
  startHarness,
  withDatabase,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness([
    "ingest",
    "ingestRoute",
    "normalize",
    "quota",
    "quotaConfig",
    "quotaContract",
  ]);
});

after(async () => {
  await harness?.close();
});

const governance = () =>
  harness.modules.quotaConfig.resolveQuotaGovernanceSettings(GOVERNANCE_ENV);

// G-06 compares lease deadlines against D1's clock inside the settlement
// batch. Time-traveling tests inject the same instant into the D1 shim as they
// pass to the operation so lease expiry is deterministic.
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

function basePayload(overrides = {}) {
  return {
    startedAt: "2026-08-17T00:00:00.000Z",
    completedAt: "2026-08-17T00:01:00.000Z",
    windowFrom: "2026-08-17",
    windowTo: "2026-09-28",
    requestCounts: { apiFootball: 1, footballData: 0 },
    results: [
      {
        competitionId: "cmp_premier_league",
        provider: "api_football",
        supported: true,
        success: true,
        fixtures: [
          {
            provider: "api_football",
            providerFixtureId: "9901",
            competitionId: "cmp_premier_league",
            kickoffAt: "2026-08-20T15:00:00.000Z",
            status: "scheduled",
            round: "Regular Season - 1",
            homeTeam: { providerId: "10", name: "Arsenal", logoUrl: null },
            awayTeam: { providerId: "11", name: "Chelsea", logoUrl: null },
          },
        ],
      },
    ],
    ...overrides,
  };
}

function digestOf(payload) {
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

function normalized(value) {
  return harness.modules.normalize.parseMatchSyncPayload(value);
}

function runRow(database, runId) {
  return database.sqlite
    .prepare("SELECT run_id, status, payload_digest FROM fixture_sync_runs WHERE run_id = ?")
    .get(runId);
}

function reservationRows(database) {
  return database.sqlite
    .prepare("SELECT reservation_id, state FROM quota_reservations ORDER BY reservation_id")
    .all();
}

async function claim(harnessModules, database, day, ownerToken, phase, extra = {}) {
  const policy = harnessModules.quota.resolveQuotaPolicy({
    provider: "api_football",
    limitTotal: 100,
    caps: { schedule: 100, retry: 0, manual: 0 },
  });
  const result = await harnessModules.quota.claimQuota({
    provider: "api_football",
    purpose: "schedule",
    phase,
    ownerToken,
    quotaDay: day,
    requested: 1,
    policy,
    now: "2026-08-17T00:00:00.000Z",
    database: database.d1,
    ...extra,
  });
  assert.equal(result.granted, true);
  return result;
}

async function governedQuotaFixture(database, { runId, ownerToken, reservationId }) {
  const result = await claim(
    harness.modules,
    database,
    "2026-08-17",
    ownerToken,
    "catalog",
    { reservationId },
  );
  const envelope = {
    reservationId: result.reservationId,
    ownerToken,
    quotaDay: "2026-08-17",
    consumed: 1,
    providerRemainingAfter: 90,
  };
  return normalized(
    basePayload({
      runId: runId ?? "run_payload_digest_01",
      quota: [envelope],
      tags: ["quota_observation_degraded"],
    }),
  );
}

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

/**
 * Deterministic interleaving seam. The first statement that matches the query
 * predicate (or the first batch that matches the batch predicate) pauses one
 * submission, so the test can commit the racing submission in a chosen order.
 * Returning `false` from `beforeBatch` keeps the hook installed.
 */
function installPause(database, { query, batch } = {}) {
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
    paused: withTimeout(paused.promise, "pause hook did not fire"),
    release: () => release.resolve(),
    clear: () => {
      database.d1.beforeQuery = null;
      database.d1.beforeBatch = null;
    },
  };
}

function manyApiFixturesPayload({ runId, quota, count, startId = 7000 }) {
  return normalized({
    startedAt: "2026-08-17T00:00:00.000Z",
    completedAt: "2026-08-17T00:01:00.000Z",
    windowFrom: "2026-08-17",
    windowTo: "2026-09-28",
    requestCounts: { apiFootball: 1, footballData: 0 },
    runId,
    quota,
    tags: ["bulk_fixtures"],
    results: [
      {
        competitionId: "cmp_premier_league",
        provider: "api_football",
        supported: true,
        success: true,
        fixtures: Array.from({ length: count }, (_, index) => {
          const id = startId + index;
          return {
            provider: "api_football",
            providerFixtureId: String(id),
            competitionId: "cmp_premier_league",
            kickoffAt: new Date(Date.UTC(2026, 7, 20, 15) + index * 3_600_000).toISOString(),
            status: "scheduled",
            round: "Regular Season - 1",
            homeTeam: { providerId: `h${id}`, name: `Bulk Home ${id}`, logoUrl: null },
            awayTeam: { providerId: `a${id}`, name: `Bulk Away ${id}`, logoUrl: null },
          };
        }),
      },
    ],
  });
}

function manyFootballDataFixturesPayload(runId, count, startId = 7500) {
  return normalized({
    startedAt: "2026-08-17T00:00:00.000Z",
    completedAt: "2026-08-17T00:01:00.000Z",
    windowFrom: "2026-08-17",
    windowTo: "2026-09-28",
    requestCounts: { apiFootball: 0, footballData: 1 },
    runId,
    tags: ["fd_bulk_fixtures"],
    results: [
      {
        competitionId: "cmp_premier_league",
        provider: "football_data",
        supported: true,
        success: true,
        fixtures: Array.from({ length: count }, (_, index) => {
          const id = startId + index;
          return {
            provider: "football_data",
            providerFixtureId: String(id),
            competitionId: "cmp_premier_league",
            kickoffAt: new Date(Date.UTC(2026, 7, 20, 15) + index * 3_600_000).toISOString(),
            status: "scheduled",
            round: "Matchday 1",
            homeTeam: { providerId: `h${id}`, name: `FD Home ${id}`, logoUrl: null },
            awayTeam: { providerId: `a${id}`, name: `FD Away ${id}`, logoUrl: null },
          };
        }),
      },
    ],
  });
}

function runLeaseRows(database, runId) {
  return database.sqlite
    .prepare("SELECT * FROM pipeline_leases WHERE lease_name = ?")
    .all(`matches-ingest-run:${runId}`);
}

/* -------------------------------------------------------------------------- */
/* Canonical digest coverage                                                  */
/* -------------------------------------------------------------------------- */

test("P0-01: canonical digest is deterministic, order-insensitive and covers the whole payload", async () => {
  const base = basePayload({
    runId: "run_digest_01",
    tags: ["b_tag", "a_tag"],
    quota: [
      {
        reservationId: "qr_b",
        ownerToken: "owner_12345678",
        quotaDay: "2026-08-17",
        consumed: 0,
      },
      {
        reservationId: "qr_a",
        ownerToken: "owner_12345678",
        quotaDay: "2026-08-17",
        consumed: 1,
        providerRemainingAfter: 88,
      },
    ],
  });
  const baseline = await digestOf(base);

  // Result order, tag order and envelope order are not semantic.
  const reordered = structuredClone(base);
  reordered.results.push({
    competitionId: "cmp_laliga",
    provider: "api_football",
    supported: true,
    success: false,
    errorClass: "quota_denied",
    fixtures: [],
  });
  reordered.tags = ["a_tag", "b_tag"];
  reordered.quota = [...reordered.quota].reverse();
  const reorderedBaseline = await digestOf(reordered);
  const shuffledA = structuredClone(reordered);
  shuffledA.results.reverse();
  shuffledA.tags.reverse();
  shuffledA.quota.reverse();
  assert.equal(await digestOf(shuffledA), reorderedBaseline);

  // Every business field changes the digest.
  const mutations = {
    startedAt: (p) => { p.startedAt = "2026-08-17T00:00:01.000Z"; },
    completedAt: (p) => { p.completedAt = "2026-08-17T00:02:00.000Z"; },
    windowFrom: (p) => { p.windowFrom = "2026-08-18"; },
    windowTo: (p) => { p.windowTo = "2026-09-29"; },
    apiRequestCount: (p) => { p.requestCounts.apiFootball = 2; },
    footballDataRequestCount: (p) => { p.requestCounts.footballData = 1; },
    runId: (p) => { p.runId = "run_digest_02"; },
    supported: (p) => { p.results[0].supported = false; },
    success: (p) => { p.results[0].success = false; },
    errorClass: (p) => { p.results[0].errorClass = "provider_timeout"; },
    competitionId: (p) => {
      p.results[0].competitionId = "cmp_laliga";
      p.results[0].fixtures[0].competitionId = "cmp_laliga";
    },
    provider: (p) => { p.results[0].provider = "football_data"; },
    providerFixtureId: (p) => { p.results[0].fixtures[0].providerFixtureId = "9902"; },
    kickoffAt: (p) => { p.results[0].fixtures[0].kickoffAt = "2026-08-21T15:00:00.000Z"; },
    status: (p) => { p.results[0].fixtures[0].status = "postponed"; },
    round: (p) => { p.results[0].fixtures[0].round = "Regular Season - 2"; },
    roundNull: (p) => { p.results[0].fixtures[0].round = null; },
    homeTeamId: (p) => { p.results[0].fixtures[0].homeTeam.providerId = "12"; },
    homeTeamName: (p) => { p.results[0].fixtures[0].homeTeam.name = "Arsenal FC"; },
    homeTeamLogo: (p) => {
      p.results[0].fixtures[0].homeTeam.logoUrl =
        "https://media.api-sports.io/football/teams/10.png";
    },
    awayTeamId: (p) => { p.results[0].fixtures[0].awayTeam.providerId = "13"; },
    awayTeamName: (p) => { p.results[0].fixtures[0].awayTeam.name = "Chelsea FC"; },
    tag: (p) => { p.tags = ["a_tag", "b_tag", "c_tag"]; },
    quotaConsumed: (p) => { p.quota[0].consumed = 2; },
    quotaRemaining: (p) => { p.quota[1].providerRemainingAfter = 87; },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const changed = structuredClone(reordered);
    mutate(changed);
    assert.notEqual(
      await digestOf(changed),
      reorderedBaseline,
      `mutation ${name} must change the whole-payload digest`,
    );
  }
  assert.notEqual(reorderedBaseline, baseline);
});

/* -------------------------------------------------------------------------- */
/* API-Football + quota governed path                                         */
/* -------------------------------------------------------------------------- */

test("P0-02: governed ingest stores its own whole-payload digest on the run row", async () => {
  await withDatabase(async (database) => {
    const payload = await governedQuotaFixture(database, {
      runId: "run_digest_store_01",
      ownerToken: "owner_digest_store_1",
      reservationId: "qr_digest_store_1",
    });
    const result = await ingestAt(database, payload, {
      governance: governance(),
      now: () => "2026-08-17T00:01:00.000Z",
    });
    assert.equal(result.runId, "run_digest_store_01");
    const row = runRow(database, "run_digest_store_01");
    assert.equal(row.payload_digest, await digestOf(payload));
    assert.notEqual(
      row.payload_digest,
      await harness.modules.quotaContract.deriveSettlementPayloadDigest({
        runId: payload.runId,
        envelopes: payload.quota,
      }),
      "the run-row digest must be the whole-payload digest, not the envelope digest",
    );
  }, LEDGER_MIGRATIONS);
});

test("P0-03: lost-response replay returns the summary and writes nothing; a changed business field conflicts", async () => {
  await withDatabase(async (database) => {
    const payload = await governedQuotaFixture(database, {
      runId: "run_lost_response_01",
      ownerToken: "owner_lost_response_1",
      reservationId: "qr_lost_response_1",
    });
    const first = await ingestAt(database, payload, {
      governance: governance(),
      now: () => "2026-08-17T00:01:00.000Z",
    });
    assert.equal(first.replayed, undefined);
    const fixtureBefore = database.sqlite
      .prepare("SELECT fixture_id, round, status FROM fixtures WHERE api_football_fixture_id = '9901'")
      .get();
    assert.equal(fixtureBefore.round, "Regular Season - 1");
    const reservationsBefore = reservationRows(database);
    const digestBefore = runRow(database, "run_lost_response_01").payload_digest;

    // Response lost: the same request is retried.
    const replay = await ingestAt(database, payload, {
      governance: governance(),
      now: () => "2026-08-17T00:03:00.000Z",
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.runId, "run_lost_response_01");
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
    assert.equal(countRows(database.sqlite, "fixtures"), 1);
    assert.deepEqual(reservationRows(database), reservationsBefore);
    assert.equal(runRow(database, "run_lost_response_01").payload_digest, digestBefore);

    // A changed fixture business field (not part of the settlement envelope)
    // must be detected by the whole-payload digest.
    const changed = normalized(
      structuredClone({
        ...payload,
        results: payload.results.map((result) => ({
          ...result,
          fixtures: result.fixtures.map((fixture) => ({
            ...fixture,
            round: "Regular Season - 2",
          })),
        })),
      }),
    );
    await assert.rejects(
      ingestAt(database, changed, {
        governance: governance(),
        now: () => "2026-08-17T00:04:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
    assert.deepEqual(reservationRows(database), reservationsBefore);
    assert.equal(
      database.sqlite
        .prepare("SELECT round FROM fixtures WHERE api_football_fixture_id = '9901'")
        .get().round,
      "Regular Season - 1",
    );
  }, LEDGER_MIGRATIONS);
});

test("P0-04: a historical run row with payload_digest NULL is a conflict and is never backfilled", async () => {
  await withDatabase(async (database) => {
    database.sqlite.prepare(`
      INSERT INTO fixture_sync_runs (
        run_id, started_at, completed_at, status, window_from, window_to,
        api_football_requests, football_data_requests, competitions_succeeded,
        competitions_failed, fixtures_received, error_summary, created_at,
        payload_digest
      ) VALUES (?, ?, ?, 'succeeded', ?, ?, 1, 0, 1, 12, 0, NULL, ?, NULL)
    `).run(
      "run_historical_null",
      "2026-08-16T00:00:00.000Z",
      "2026-08-16T00:01:00.000Z",
      "2026-08-16",
      "2026-09-27",
      "2026-08-16T00:01:00.000Z",
    );
    // No reservation is needed: the NULL digest must be rejected before any
    // settlement lookup or write. A governed football-data-only payload keeps
    // the fixture shape minimal while still exercising the replay check.
    const payload = normalized({
      startedAt: "2026-08-16T00:00:00.000Z",
      completedAt: "2026-08-16T00:01:00.000Z",
      windowFrom: "2026-08-16",
      windowTo: "2026-09-27",
      requestCounts: { apiFootball: 0, footballData: 0 },
      results: [],
      runId: "run_historical_null",
    });
    await assert.rejects(
      ingestAt(database, payload, {
        governance: governance(),
        now: () => "2026-08-16T00:02:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    const row = database.sqlite
      .prepare("SELECT payload_digest, status FROM fixture_sync_runs WHERE run_id = ?")
      .get("run_historical_null");
    assert.equal(row.payload_digest, null, "historical NULL must not be backfilled");
    assert.equal(row.status, "succeeded", "historical row must not be rewritten");
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
  }, LEDGER_MIGRATIONS);
});

test("P0-05: concurrent submissions of the same run let one commit and the other report a replay", async () => {
  await withDatabase(async (database) => {
    const payload = await governedQuotaFixture(database, {
      runId: "run_concurrent_01",
      ownerToken: "owner_concurrent_1",
      reservationId: "qr_concurrent_1",
    });
    const outcomes = await Promise.allSettled([
      ingestAt(database, payload, {
        governance: governance(),
        now: () => "2026-08-17T00:01:00.000Z",
      }),
      ingestAt(database, payload, {
        governance: governance(),
        now: () => "2026-08-17T00:01:00.000Z",
      }),
    ]);
    const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
    assert.deepEqual(
      rejected.map((outcome) => outcome.reason?.message ?? String(outcome.reason)),
      [],
      "one submission may replay but neither may crash",
    );
    const fulfilled = outcomes.map((outcome) => outcome.value);
    assert.equal(fulfilled.filter((value) => value.replayed === true).length, 1);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
    assert.equal(countRows(database.sqlite, "fixtures"), 1);
    const row = reservationRows(database);
    assert.equal(row.length, 1);
    assert.equal(row[0].state, "settled");
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* Football-data-only governed path                                           */
/* -------------------------------------------------------------------------- */

function footballDataOnlyPayload(runId, overrides = {}) {
  return normalized({
    startedAt: "2026-08-17T00:00:00.000Z",
    completedAt: "2026-08-17T00:01:00.000Z",
    windowFrom: "2026-08-17",
    windowTo: "2026-09-28",
    requestCounts: { apiFootball: 0, footballData: 6 },
    results: [
      {
        competitionId: "cmp_premier_league",
        provider: "football_data",
        supported: true,
        success: true,
        fixtures: [
          {
            provider: "football_data",
            providerFixtureId: "5501",
            competitionId: "cmp_premier_league",
            kickoffAt: "2026-08-20T19:00:00.000Z",
            status: "scheduled",
            round: "Matchday 1",
            homeTeam: { providerId: "20", name: "Home FC", logoUrl: null },
            awayTeam: { providerId: "21", name: "Away FC", logoUrl: null },
          },
        ],
      },
    ],
    runId,
    tags: ["football_data_only"],
    ...overrides,
  });
}

test("P0-06: football-data-only stores the digest and replays / conflicts without quota envelopes", async () => {
  await withDatabase(async (database) => {
    const payload = footballDataOnlyPayload("run_fd_only_01");
    const first = await ingestAt(database, payload, {
      governance: governance(),
      now: () => "2026-08-17T00:01:00.000Z",
    });
    assert.equal(first.replayed, undefined);
    const row = runRow(database, "run_fd_only_01");
    assert.equal(row.payload_digest, await digestOf(payload));
    assert.equal(countRows(database.sqlite, "fixtures"), 1);

    const replay = await ingestAt(database, payload, {
      governance: governance(),
      now: () => "2026-08-17T00:02:00.000Z",
    });
    assert.equal(replay.replayed, true);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);

    const changed = footballDataOnlyPayload("run_fd_only_01");
    changed.results[0].fixtures[0].status = "finished";
    await assert.rejects(
      ingestAt(database, changed, {
        governance: governance(),
        now: () => "2026-08-17T00:03:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
    assert.equal(
      database.sqlite
        .prepare("SELECT status FROM fixtures WHERE football_data_match_id = '5501'")
        .get().status,
      "scheduled",
    );
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* Legacy ungoverned path stays NULL                                          */
/* -------------------------------------------------------------------------- */

test("P0-07: the ungoverned legacy path writes no digest and keeps its original rows", async () => {
  await withDatabase(async (database) => {
    const withRunId = normalized(
      basePayload({ runId: "run_legacy_no_digest", tags: undefined, quota: undefined }),
    );
    const first = await ingestAt(database, withRunId, {
      now: () => "2026-08-17T00:01:00.000Z",
    });
    const withoutRunId = normalized(
      basePayload({
        startedAt: "2026-08-17T00:02:00.000Z",
        completedAt: "2026-08-17T00:03:00.000Z",
        tags: undefined,
        quota: undefined,
        results: [],
        requestCounts: { apiFootball: 0, footballData: 0 },
      }),
    );
    const second = await ingestAt(database, withoutRunId, {
      now: () => "2026-08-17T00:03:00.000Z",
    });
    assert.equal(first.replayed, undefined);
    assert.equal(second.replayed, undefined);
    assert.notEqual(second.runId, "run_legacy_no_digest");
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 2);
    const rows = database.sqlite
      .prepare("SELECT payload_digest FROM fixture_sync_runs")
      .all();
    assert.ok(rows.every((row) => row.payload_digest === null));
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* R1 — parallel conflict fencing, replay validation and canonical writes     */
/* -------------------------------------------------------------------------- */

test("R1-01: a larger governed payload racing on one run id conflicts before writing any fixture chunk", async () => {
  await withDatabase(async (database) => {
    const runId = "run_r1_governed_bulk";
    const payloadA = await governedQuotaFixture(database, {
      runId,
      ownerToken: "owner_r1_bulk_a",
      reservationId: "qr_r1_bulk_a",
    });
    const payloadB = manyApiFixturesPayload({
      runId,
      quota: payloadA.quota,
      count: 60,
    });
    assert.notEqual(await digestOf(payloadA), await digestOf(payloadB));
    const ledgerBefore = database.sqlite
      .prepare("SELECT used, reserved FROM quota_ledger WHERE provider = 'api_football' AND quota_day = '2026-08-17'")
      .get();

    const pause = installPause(database, {
      query: (sql, bound) =>
        sql.includes("INSERT INTO pipeline_leases") &&
        sql.includes("ON CONFLICT(lease_name)") &&
        bound[0] === `matches-ingest-run:${runId}`,
      batch: (list) =>
        list.some((item) => item.sql.includes("INSERT INTO fixtures")) &&
        !list.some((item) => item.sql.includes("INSERT INTO fixture_sync_runs")),
    });
    const bPromise = ingestAt(database, payloadB, {
      governance: governance(),
      now: () => "2026-08-17T00:01:00.000Z",
    });
    let conflictError = null;
    try {
      await pause.paused;
      const resultA = await ingestAt(database, payloadA, {
        governance: governance(),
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

    // The conflicting submission wrote no fixture, run, state or ledger row.
    assert.equal(countRows(database.sqlite, "fixtures"), 1);
    assert.equal(conflictError?.code, "run_conflict");
    assert.equal(conflictError?.status, 409);
    assert.equal(
      database.sqlite
        .prepare("SELECT api_football_fixture_id FROM fixtures")
        .get().api_football_fixture_id,
      "9901",
    );
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
    assert.equal(
      runRow(database, runId).payload_digest,
      await digestOf(payloadA),
    );
    const state = database.sqlite
      .prepare("SELECT last_attempt_status FROM competition_sync_state WHERE competition_id = 'cmp_premier_league'")
      .get();
    assert.equal(state.last_attempt_status, "succeeded");

    const reservations = database.sqlite
      .prepare("SELECT reservation_id, state, consumed, run_id FROM quota_reservations ORDER BY reservation_id")
      .all();
    assert.equal(reservations.length, 1);
    assert.equal(reservations[0].reservation_id, "qr_r1_bulk_a");
    assert.equal(reservations[0].state, "settled");
    assert.equal(reservations[0].run_id, runId);

    const ledgerAfter = database.sqlite
      .prepare("SELECT used, reserved FROM quota_ledger WHERE provider = 'api_football' AND quota_day = '2026-08-17'")
      .get();
    assert.equal(ledgerAfter.used, ledgerBefore.used + 1);
    assert.equal(ledgerAfter.reserved, ledgerBefore.reserved - 1);
    assert.equal(runLeaseRows(database, runId).length, 0);
  }, LEDGER_MIGRATIONS);
});

test("R1-02: a larger football-data-only payload racing on one run id conflicts before writing any chunk", async () => {
  await withDatabase(async (database) => {
    const runId = "run_r1_fd_bulk";
    const payloadA = footballDataOnlyPayload(runId);
    const payloadB = manyFootballDataFixturesPayload(runId, 60);
    assert.notEqual(await digestOf(payloadA), await digestOf(payloadB));

    const pause = installPause(database, {
      query: (sql, bound) =>
        sql.includes("INSERT INTO pipeline_leases") &&
        sql.includes("ON CONFLICT(lease_name)") &&
        bound[0] === `matches-ingest-run:${runId}`,
      batch: (list) =>
        list.some((item) => item.sql.includes("INSERT INTO fixtures")) &&
        !list.some((item) => item.sql.includes("INSERT INTO fixture_sync_runs")),
    });
    const bPromise = ingestAt(database, payloadB, {
      governance: governance(),
      now: () => "2026-08-17T00:01:00.000Z",
    });
    let conflictError = null;
    try {
      await pause.paused;
      const resultA = await ingestAt(database, payloadA, {
        governance: governance(),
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

    assert.equal(countRows(database.sqlite, "fixtures"), 1);
    assert.equal(conflictError?.code, "run_conflict");
    assert.equal(conflictError?.status, 409);
    assert.equal(
      database.sqlite
        .prepare("SELECT football_data_match_id FROM fixtures")
        .get().football_data_match_id,
      "5501",
    );
    assert.equal(
      countRows(database.sqlite, "fixture_sync_runs"),
      1,
    );
    assert.equal(runRow(database, runId).payload_digest, await digestOf(payloadA));
    assert.equal(
      database.sqlite
        .prepare("SELECT last_attempt_status FROM competition_sync_state WHERE competition_id = 'cmp_premier_league'")
        .get().last_attempt_status,
      "succeeded",
    );
    assert.equal(runLeaseRows(database, runId).length, 0);
  }, LEDGER_MIGRATIONS);
});

test("R1-03: same quota envelope with a different business payload racing on one run id is a conflict, never a replay", async () => {
  await withDatabase(async (database) => {
    const runId = "run_r1_same_envelope";
    const payloadA = await governedQuotaFixture(database, {
      runId,
      ownerToken: "owner_r1_same_env",
      reservationId: "qr_r1_same_env",
    });
    const payloadB = normalized(
      structuredClone({
        ...payloadA,
        results: payloadA.results.map((result) => ({
          ...result,
          fixtures: result.fixtures.map((fixture) => ({
            ...fixture,
            round: "Regular Season - 2",
          })),
        })),
      }),
    );
    assert.notEqual(await digestOf(payloadA), await digestOf(payloadB));
    assert.equal(
      await harness.modules.quotaContract.deriveSettlementPayloadDigest({
        runId,
        envelopes: payloadA.quota,
      }),
      await harness.modules.quotaContract.deriveSettlementPayloadDigest({
        runId,
        envelopes: payloadB.quota,
      }),
    );

    const pause = installPause(database, {
      query: (sql, bound) =>
        (sql.includes("INSERT INTO pipeline_leases") &&
          sql.includes("ON CONFLICT(lease_name)") &&
          bound[0] === `matches-ingest-run:${runId}`) ||
        // Pre-fix fallback: pause after the live quota lease was read and
        // before the settled reservation rows are read, so the winner can
        // commit in that window.
        (sql.includes("FROM quota_reservations") &&
          sql.includes("WHERE reservation_id IN")),
    });
    const bPromise = ingestAt(database, payloadB, {
      governance: governance(),
      now: () => "2026-08-17T00:01:00.000Z",
    });
    try {
      await pause.paused;
      const resultA = await ingestAt(database, payloadA, {
        governance: governance(),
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
      database.sqlite
        .prepare("SELECT round FROM fixtures WHERE api_football_fixture_id = '9901'")
        .get().round,
      "Regular Season - 1",
    );
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
    assert.equal(runRow(database, runId).payload_digest, await digestOf(payloadA));
    const reservations = reservationRows(database);
    assert.equal(reservations.length, 1);
    assert.equal(reservations[0].reservation_id, "qr_r1_same_env");
    assert.equal(reservations[0].state, "settled");
    const ledger = database.sqlite
      .prepare("SELECT used, reserved FROM quota_ledger WHERE provider = 'api_football' AND quota_day = '2026-08-17'")
      .get();
    assert.equal(ledger.used, 1);
    assert.equal(ledger.reserved, 0);
    assert.equal(runLeaseRows(database, runId).length, 0);
  }, LEDGER_MIGRATIONS);
});

test("R1-04: a historical payload_digest IS NULL is never a replay even when its envelopes are settled", async () => {
  await withDatabase(async (database) => {
    const runId = "run_r1_hist_null_settled";
    const grant = await claim(
      harness.modules,
      database,
      "2026-08-17",
      "owner_r1_hist_null",
      "catalog",
      { reservationId: "qr_r1_hist_null" },
    );
    const envelope = {
      reservationId: grant.reservationId,
      ownerToken: "owner_r1_hist_null",
      quotaDay: "2026-08-17",
      consumed: 1,
      providerRemainingAfter: 90,
    };
    const settlementDigest = await harness.modules.quotaContract
      .deriveSettlementPayloadDigest({ runId, envelopes: [envelope] });
    const settled = await (async () => {
      const previous = database.d1.clock;
      database.d1.clock = () => new Date("2026-08-17T00:01:00.000Z");
      try {
        return await harness.modules.quota.settleQuota({
          runId,
          payloadDigest: settlementDigest,
          envelopes: [envelope],
          database: database.d1,
          now: "2026-08-17T00:01:00.000Z",
        });
      } finally {
        database.d1.clock = previous;
      }
    })();
    assert.equal(settled.ok, true);
    database.sqlite.prepare(`
      INSERT INTO fixture_sync_runs (
        run_id, started_at, completed_at, status, window_from, window_to,
        api_football_requests, football_data_requests, competitions_succeeded,
        competitions_failed, fixtures_received, error_summary, created_at,
        payload_digest
      ) VALUES (?, ?, ?, 'succeeded', ?, ?, 1, 0, 1, 12, 0, NULL, ?, NULL)
    `).run(
      runId,
      "2026-08-17T00:00:00.000Z",
      "2026-08-17T00:01:00.000Z",
      "2026-08-17",
      "2026-09-28",
      "2026-08-17T00:01:00.000Z",
    );
    const payload = normalized(
      basePayload({
        runId,
        quota: [envelope],
        tags: ["quota_observation_degraded"],
      }),
    );
    assert.equal(
      await harness.modules.quota.inspectIngestRunReplay({
        runId,
        payloadDigest: await digestOf(payload),
        envelopes: [envelope],
        database: database.d1,
      }),
      "conflict",
    );
    await assert.rejects(
      ingestAt(database, payload, {
        governance: governance(),
        now: () => "2026-08-17T00:02:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    const row = database.sqlite
      .prepare("SELECT payload_digest, status FROM fixture_sync_runs WHERE run_id = ?")
      .get(runId);
    assert.equal(row.payload_digest, null);
    assert.equal(row.status, "succeeded");
    assert.equal(countRows(database.sqlite, "fixtures"), 0);
    assert.equal(reservationRows(database)[0].state, "settled");
    assert.equal(runLeaseRows(database, runId).length, 0);
  }, LEDGER_MIGRATIONS);
});

test("R1-05: canonical result and tag ordering drives error_summary and sync-state truncation identically", async () => {
  function canonicalErrorPayload(runId, reverse) {
    const errors = Array.from({ length: 35 }, (_, index) => ({
      competitionId: "cmp_premier_league",
      provider: "football_data",
      supported: true,
      success: false,
      errorClass: `class_${String(index).padStart(2, "0")}`,
      fixtures: [],
    }));
    const tags = ["z_tag", "a_tag", "m_tag"];
    if (reverse) {
      errors.reverse();
      tags.reverse();
    }
    return normalized({
      startedAt: "2026-08-17T00:00:00.000Z",
      completedAt: "2026-08-17T00:01:00.000Z",
      windowFrom: "2026-08-17",
      windowTo: "2026-09-28",
      requestCounts: { apiFootball: 0, footballData: 1 },
      results: errors,
      tags,
      runId,
    });
  }
  const forward = canonicalErrorPayload("run_r1_canonical_forward", false);
  const reversed = canonicalErrorPayload("run_r1_canonical_reversed", true);
  assert.equal(
    await digestOf({ ...forward, runId: "run_r1_canonical_same" }),
    await digestOf({ ...reversed, runId: "run_r1_canonical_same" }),
    "reordering results within one competition/provider must not change the digest",
  );

  async function capture(payload, runId) {
    return withDatabase(async (database) => {
      const result = await ingestAt(database, payload, {
        governance: governance(),
        now: () => "2026-08-17T00:01:00.000Z",
      });
      assert.equal(result.replayed, undefined);
      return {
        run: database.sqlite
          .prepare("SELECT status, competitions_succeeded, competitions_failed, fixtures_received, error_summary FROM fixture_sync_runs WHERE run_id = ?")
          .get(runId),
        state: database.sqlite
          .prepare("SELECT competition_id, last_attempted_at, last_succeeded_at, last_data_received_at, last_attempt_status, last_error_summary, updated_at FROM competition_sync_state WHERE competition_id = 'cmp_premier_league'")
          .get(),
      };
    }, LEDGER_MIGRATIONS);
  }

  const forwardCapture = await capture(forward, "run_r1_canonical_forward");
  const reversedCapture = await capture(reversed, "run_r1_canonical_reversed");
  assert.deepEqual(forwardCapture.run, reversedCapture.run);
  assert.deepEqual(forwardCapture.state, reversedCapture.state);
  const summary = JSON.parse(forwardCapture.run.error_summary);
  assert.equal(summary.length, 30);
  assert.deepEqual(summary.slice(0, 3), ["a_tag", "m_tag", "z_tag"]);
  assert.equal(summary[3], "cmp_premier_league:football_data:class_00");
  assert.equal(summary[29], "cmp_premier_league:football_data:class_26");
});

test("R1-06: canonical result order also drives written fixtures, teams and sync state identically", async () => {
  function orderedSuccessPayload(runId, reverse, quota) {
    const results = [
      {
        competitionId: "cmp_laliga",
        provider: "api_football",
        supported: true,
        success: true,
        fixtures: [
          {
            provider: "api_football",
            providerFixtureId: "9942",
            competitionId: "cmp_laliga",
            kickoffAt: "2026-08-20T19:00:00.000Z",
            status: "scheduled",
            round: "La Liga Round 1",
            homeTeam: { providerId: "20", name: "Liga Home 20", logoUrl: null },
            awayTeam: { providerId: "21", name: "Liga Away 21", logoUrl: null },
          },
        ],
      },
      {
        competitionId: "cmp_premier_league",
        provider: "api_football",
        supported: true,
        success: true,
        fixtures: [
          {
            provider: "api_football",
            providerFixtureId: "9942",
            competitionId: "cmp_premier_league",
            kickoffAt: "2026-08-20T20:00:00.000Z",
            status: "scheduled",
            round: "Premier Round 2",
            homeTeam: { providerId: "20", name: "Premier Home 20", logoUrl: null },
            awayTeam: { providerId: "21", name: "Premier Away 21", logoUrl: null },
          },
        ],
      },
    ];
    if (reverse) results.reverse();
    return normalized({
      startedAt: "2026-08-17T00:00:00.000Z",
      completedAt: "2026-08-17T00:01:00.000Z",
      windowFrom: "2026-08-17",
      windowTo: "2026-09-28",
      requestCounts: { apiFootball: 2, footballData: 0 },
      quota,
      runId,
      tags: ["z_tag", "a_tag"],
      results,
    });
  }

  const sampleEnvelope = {
    reservationId: "qr_r1_write",
    ownerToken: "owner_r1_write",
    quotaDay: "2026-08-17",
    consumed: 1,
    providerRemainingAfter: 90,
  };
  const forward = orderedSuccessPayload("run_r1_write_forward", false, [sampleEnvelope]);
  const reversed = orderedSuccessPayload("run_r1_write_reversed", true, [sampleEnvelope]);
  assert.equal(
    await digestOf({ ...forward, runId: "run_r1_write_digest" }),
    await digestOf({ ...reversed, runId: "run_r1_write_digest" }),
  );

  async function capture(reverse, runId) {
    return withDatabase(async (database) => {
      const grant = await claim(
        harness.modules,
        database,
        "2026-08-17",
        "owner_r1_write",
        "catalog",
        { reservationId: "qr_r1_write" },
      );
      const payload = orderedSuccessPayload(runId, reverse, [
        {
          reservationId: grant.reservationId,
          ownerToken: "owner_r1_write",
          quotaDay: "2026-08-17",
          consumed: 1,
          providerRemainingAfter: 90,
        },
      ]);
      const result = await ingestAt(database, payload, {
        governance: governance(),
        now: () => "2026-08-17T00:01:00.000Z",
      });
      assert.equal(result.replayed, undefined);
      return {
        fixtures: database.sqlite
          .prepare(`
            SELECT f.api_football_fixture_id, f.competition_id, f.kickoff_at,
              f.status, f.round, ht.name AS home_name, at.name AS away_name
            FROM fixtures f
            JOIN teams ht ON ht.team_id = f.home_team_id
            JOIN teams at ON at.team_id = f.away_team_id
            ORDER BY f.api_football_fixture_id
          `)
          .all(),
        teams: database.sqlite
          .prepare("SELECT name, canonical_key, football_data_id FROM teams ORDER BY name")
          .all(),
        states: database.sqlite
          .prepare(`
            SELECT competition_id, last_attempted_at, last_succeeded_at,
              last_data_received_at, last_attempt_status, last_error_summary,
              updated_at
            FROM competition_sync_state
            ORDER BY competition_id
          `)
          .all(),
        run: database.sqlite
          .prepare("SELECT status, competitions_succeeded, competitions_failed, fixtures_received, error_summary FROM fixture_sync_runs WHERE run_id = ?")
          .get(runId),
      };
    }, LEDGER_MIGRATIONS);
  }

  const forwardCapture = await capture(false, "run_r1_write_forward");
  const reversedCapture = await capture(true, "run_r1_write_reversed");
  assert.equal(forwardCapture.fixtures.length, 1);
  assert.deepEqual(forwardCapture.fixtures, reversedCapture.fixtures);
  assert.deepEqual(forwardCapture.teams, reversedCapture.teams);
  assert.deepEqual(forwardCapture.states, reversedCapture.states);
  assert.deepEqual(forwardCapture.run, reversedCapture.run);
  // The canonical total order processes cmp_laliga before cmp_premier_league.
  // Both submissions create the duplicate provider id in that order and apply
  // the same last schedule update, regardless of the caller's result order.
  assert.equal(forwardCapture.fixtures[0].competition_id, "cmp_laliga");
  assert.equal(forwardCapture.fixtures[0].round, "Premier Round 2");
  assert.deepEqual(JSON.parse(forwardCapture.run.error_summary), ["a_tag", "z_tag"]);
});

/* -------------------------------------------------------------------------- */
/* R2 — durable run binding and football-data-only tail atomicity             */
/* -------------------------------------------------------------------------- */

test("R2-01 (P1-03): a governed partial commit binds the runId to its digest and rejects another payload", async () => {
  await withDatabase(async (database) => {
    const runId = "run_r2_partial_quota";
    const grant = await claim(
      harness.modules,
      database,
      "2026-08-17",
      "owner_r2_partial",
      "catalog",
      { reservationId: "qr_r2_partial" },
    );
    const envelope = {
      reservationId: grant.reservationId,
      ownerToken: "owner_r2_partial",
      quotaDay: "2026-08-17",
      consumed: 1,
      providerRemainingAfter: 90,
    };
    const payloadA = manyApiFixturesPayload({
      runId,
      quota: [envelope],
      count: 80,
      startId: 9300,
    });
    const payloadB = manyApiFixturesPayload({
      runId,
      quota: [envelope],
      count: 5,
      startId: 9500,
    });
    const digestA = await digestOf(payloadA);
    assert.notEqual(digestA, await digestOf(payloadB));

    database.d1.beforeStatement = (_index, statement) => {
      if (statement.sql.includes("INSERT INTO fixture_sync_runs")) {
        throw new Error("injected_tail_failure");
      }
      return false;
    };
    try {
      await assert.rejects(
        ingestAt(database, payloadA, {
          governance: governance(),
          now: () => "2026-08-17T00:01:00.000Z",
        }),
        /injected_tail_failure/,
      );
    } finally {
      database.d1.beforeStatement = null;
    }

    const partialFixtures = countRows(database.sqlite, "fixtures");
    assert.ok(
      partialFixtures > 0 && partialFixtures < 80,
      `expected a partial fixture chunk, got ${partialFixtures}`,
    );
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);
    assert.equal(countRows(database.sqlite, "competition_sync_state"), 0);

    // B has the same quota envelope (same settlement digest) but a different
    // business payload. The retained run binding must reject it even after
    // the original attempt failed and its lease is no longer live.
    await assert.rejects(
      ingestAt(database, payloadB, {
        governance: governance(),
        now: () => "2026-08-17T00:05:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(countRows(database.sqlite, "fixtures"), partialFixtures);
    assert.equal(
      database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM fixtures WHERE api_football_fixture_id = '9500'")
        .get().count,
      0,
    );
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);
    const binding = runLeaseRows(database, runId);
    assert.equal(binding.length, 1);
    assert.equal(binding[0].owner_token, digestA);

    // The original digest is recoverable: a retry is not a replay (no run row
    // committed yet) and safely completes the partial work.
    const retry = await ingestAt(database, payloadA, {
      governance: governance(),
      now: () => "2026-08-17T00:06:00.000Z",
    });
    assert.equal(retry.replayed, undefined);
    assert.equal(retry.runId, runId);
    assert.equal(countRows(database.sqlite, "fixtures"), 80);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
    assert.equal(runRow(database, runId).payload_digest, digestA);
    assert.equal(
      database.sqlite
        .prepare("SELECT last_attempt_status FROM competition_sync_state WHERE competition_id = 'cmp_premier_league'")
        .get().last_attempt_status,
      "succeeded",
    );
    assert.equal(reservationRows(database)[0].state, "settled");
    const ledger = database.sqlite
      .prepare("SELECT used, reserved FROM quota_ledger WHERE provider = 'api_football' AND quota_day = '2026-08-17'")
      .get();
    assert.equal(ledger.used, 1);
    assert.equal(ledger.reserved, 0);
    assert.equal(runLeaseRows(database, runId).length, 0);
  }, LEDGER_MIGRATIONS);
});

test("R2-02 (P1-03): an expired partial run lease blocks another payload and isolates the stale owner", async () => {
  await withDatabase(async (database) => {
    const runId = "run_r2_expired_binding";
    const payloadA = manyFootballDataFixturesPayload(runId, 46);
    const payloadB = manyFootballDataFixturesPayload(runId, 5, 9500);
    const digestA = await digestOf(payloadA);
    assert.notEqual(digestA, await digestOf(payloadB));

    let now = "2026-08-17T00:01:00.000Z";
    const paused = deferred();
    const release = deferred();
    let fixtureBatches = 0;
    let triggered = false;
    database.d1.beforeBatch = async (list) => {
      if (triggered) return false;
      if (!list.some((item) => item.sql.includes("INSERT INTO fixtures"))) return false;
      fixtureBatches += 1;
      if (fixtureBatches === 2) {
        triggered = true;
        paused.resolve();
        await release.promise;
        return true;
      }
      return false;
    };

    const a1Promise = ingestAt(database, payloadA, {
      governance: governance(),
      now: () => now,
    });
    try {
      await withTimeout(paused.promise, "first fixture chunk did not pause the original attempt");
      const partialFixtures = countRows(database.sqlite, "fixtures");
      assert.ok(partialFixtures > 0 && partialFixtures < 46, "expected a partial chunk");

      // Advance past the 20-minute lease TTL while A1 is suspended: this is
      // the lease-expiry / worker-interruption window.
      now = "2026-08-17T00:30:00.000Z";

      await assert.rejects(
        ingestAt(database, payloadB, {
          governance: governance(),
          now: () => now,
        }),
        (error) => error.code === "run_conflict" && error.status === 409,
      );
      assert.equal(countRows(database.sqlite, "fixtures"), partialFixtures);
      assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);
      const binding = runLeaseRows(database, runId);
      assert.equal(binding.length, 1);
      assert.equal(binding[0].owner_token, digestA);

      // The same payload can take over the expired binding and complete.
      const recovered = await ingestAt(database, payloadA, {
        governance: governance(),
        now: () => now,
      });
      assert.equal(recovered.replayed, undefined);
      assert.equal(countRows(database.sqlite, "fixtures"), 46);
      assert.equal(runRow(database, runId).payload_digest, digestA);
      const stateBeforeStale = database.sqlite
        .prepare("SELECT * FROM competition_sync_state WHERE competition_id = 'cmp_premier_league'")
        .get();

      // Resume the stale owner. Its guarded batch must fail without writing,
      // even though the same digest now has a committed run row.
      release.resolve();
      await assert.rejects(
        a1Promise,
        (error) => error.code === "lease_lost" && error.status === 409,
      );
      assert.equal(countRows(database.sqlite, "fixtures"), 46);
      assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
      assert.equal(runRow(database, runId).payload_digest, digestA);
      assert.deepEqual(
        database.sqlite
          .prepare("SELECT * FROM competition_sync_state WHERE competition_id = 'cmp_premier_league'")
          .get(),
        stateBeforeStale,
      );
      assert.equal(runLeaseRows(database, runId).length, 0);
    } finally {
      release.resolve();
      database.d1.beforeBatch = null;
      await a1Promise.catch(() => {});
    }
  }, LEDGER_MIGRATIONS);
});

test("R2-03 (P1-04): a governed football-data-only tail failure rolls back run and sync state together and retries safely", async () => {
  await withDatabase(async (database) => {
    const runId = "run_r2_fd_boundary";
    // 20 football-data fixtures place the run row at the end of the first
    // 75-statement chunk and the sync state in the next chunk. Before the fix
    // the failed state write left a committed run row behind.
    const payloadA = manyFootballDataFixturesPayload(runId, 20);
    const payloadB = manyFootballDataFixturesPayload(runId, 5, 9500);
    const digestA = await digestOf(payloadA);
    assert.notEqual(digestA, await digestOf(payloadB));

    database.d1.beforeStatement = (_index, statement) => {
      if (statement.sql.includes("INSERT INTO competition_sync_state")) {
        throw new Error("injected_sync_state_failure");
      }
      return false;
    };
    try {
      await assert.rejects(
        ingestAt(database, payloadA, {
          governance: governance(),
          now: () => "2026-08-17T00:01:00.000Z",
        }),
        /injected_sync_state_failure/,
      );
    } finally {
      database.d1.beforeStatement = null;
    }

    const partialFixtures = countRows(database.sqlite, "fixtures");
    assert.ok(partialFixtures > 0 && partialFixtures < 20, "expected a partial fixture chunk");
    assert.equal(
      countRows(database.sqlite, "fixture_sync_runs"),
      0,
      "the run row must roll back with the failed tail",
    );
    assert.equal(
      countRows(database.sqlite, "competition_sync_state"),
      0,
      "no partial sync state may commit without the run row",
    );
    const binding = runLeaseRows(database, runId);
    assert.equal(binding.length, 1);
    assert.equal(binding[0].owner_token, digestA);

    await assert.rejects(
      ingestAt(database, payloadB, {
        governance: governance(),
        now: () => "2026-08-17T00:02:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(countRows(database.sqlite, "fixtures"), partialFixtures);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);

    // The failed tail must not turn the retry into a false replay.
    const retry = await ingestAt(database, payloadA, {
      governance: governance(),
      now: () => "2026-08-17T00:03:00.000Z",
    });
    assert.equal(retry.replayed, undefined);
    assert.equal(retry.runId, runId);
    assert.equal(countRows(database.sqlite, "fixtures"), 20);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
    assert.equal(runRow(database, runId).payload_digest, digestA);
    const state = database.sqlite
      .prepare("SELECT last_attempt_status, last_data_received_at FROM competition_sync_state WHERE competition_id = 'cmp_premier_league'")
      .get();
    assert.equal(state.last_attempt_status, "succeeded");
    assert.equal(state.last_data_received_at, "2026-08-17T00:01:00.000Z");
    assert.equal(runLeaseRows(database, runId).length, 0);
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* R3 — repeated retry failures must not erase the unfinished-run binding      */
/* -------------------------------------------------------------------------- */

async function seededPartialRun(database, {
  runId,
  ownerToken,
  reservationId,
  count = 60,
  startId = 9600,
}) {
  const grant = await claim(
    harness.modules,
    database,
    "2026-08-17",
    ownerToken,
    "catalog",
    { reservationId },
  );
  const envelope = {
    reservationId: grant.reservationId,
    ownerToken,
    quotaDay: "2026-08-17",
    consumed: 1,
    providerRemainingAfter: 90,
  };
  const payloadA = manyApiFixturesPayload({
    runId,
    quota: [envelope],
    count,
    startId,
  });
  database.d1.beforeStatement = (_index, statement) => {
    if (statement.sql.includes("INSERT INTO fixture_sync_runs")) {
      throw new Error("injected_tail_failure");
    }
    return false;
  };
  try {
    await assert.rejects(
      ingestAt(database, payloadA, {
        governance: governance(),
        now: () => "2026-08-17T00:01:00.000Z",
      }),
      /injected_tail_failure/,
    );
  } finally {
    database.d1.beforeStatement = null;
  }
  const partialFixtures = countRows(database.sqlite, "fixtures");
  assert.ok(
    partialFixtures > 0 && partialFixtures < count,
    `expected a partial fixture chunk, got ${partialFixtures} of ${count}`,
  );
  assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);
  const binding = runLeaseRows(database, runId);
  assert.equal(binding.length, 1);
  assert.equal(binding[0].owner_token, await digestOf(payloadA));
  return { payloadA, partialFixtures };
}

function assertCompletedBinding(database, runId, digestA, count) {
  assert.equal(countRows(database.sqlite, "fixtures"), count);
  assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
  assert.equal(runRow(database, runId).payload_digest, digestA);
  assert.equal(runRow(database, runId).status, "partial");
  assert.equal(
    database.sqlite
      .prepare("SELECT last_attempt_status FROM competition_sync_state WHERE competition_id = 'cmp_premier_league'")
      .get().last_attempt_status,
    "succeeded",
  );
  const reservations = reservationRows(database);
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].state, "settled");
  const ledger = database.sqlite
    .prepare("SELECT used, reserved FROM quota_ledger WHERE provider = 'api_football' AND quota_day = '2026-08-17'")
    .get();
  assert.equal(ledger.used, 1);
  assert.equal(ledger.reserved, 0);
  assert.equal(runLeaseRows(database, runId).length, 0);
}

test("R3-01 (P1-03): a same-digest retry that fails before its first batch keeps the partial-run binding", async () => {
  await withDatabase(async (database) => {
    const runId = "run_r3_retry_before_first_batch";
    const { payloadA, partialFixtures } = await seededPartialRun(database, {
      runId,
      ownerToken: "owner_r3_retry",
      reservationId: "qr_r3_retry",
      count: 80,
      startId: 9600,
    });
    const digestA = await digestOf(payloadA);
    const payloadB = manyApiFixturesPayload({
      runId,
      quota: payloadA.quota,
      count: 5,
      startId: 9800,
    });
    assert.notEqual(digestA, await digestOf(payloadB));

    // A's second attempt takes over the expired binding, then fails before its
    // first batch commits. The historical binding must survive this failure.
    let blockedBatch = null;
    database.d1.beforeBatch = async (list) => {
      blockedBatch = list;
      throw new Error("injected_first_batch_failure");
    };
    try {
      await assert.rejects(
        ingestAt(database, payloadA, {
          governance: governance(),
          now: () => "2026-08-17T00:02:00.000Z",
        }),
        /injected_first_batch_failure/,
      );
    } finally {
      database.d1.beforeBatch = null;
    }
    assert.ok(blockedBatch && blockedBatch.length > 0, "the first batch was attempted");
    assert.equal(countRows(database.sqlite, "fixtures"), partialFixtures);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);
    const retained = runLeaseRows(database, runId);
    assert.equal(retained.length, 1, "the failed retry must keep the existing binding");
    assert.equal(retained[0].owner_token, digestA);
    assert.equal(retained[0].expires_at, "1970-01-01T00:00:00.000Z");

    // B, with a different digest, must still be refused.
    await assert.rejects(
      ingestAt(database, payloadB, {
        governance: governance(),
        now: () => "2026-08-17T00:03:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(countRows(database.sqlite, "fixtures"), partialFixtures);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);
    assert.equal(runLeaseRows(database, runId)[0].owner_token, digestA);

    // The same digest completes, and is not reported as a replay.
    const completed = await ingestAt(database, payloadA, {
      governance: governance(),
      now: () => "2026-08-17T00:04:00.000Z",
    });
    assert.equal(completed.replayed, undefined);
    assert.equal(completed.runId, runId);
    assertCompletedBinding(database, runId, digestA, 80);
  }, LEDGER_MIGRATIONS);
});

test("R3-02 (P1-03): a committed batch whose caller loses the acknowledgement keeps the binding", async () => {
  await withDatabase(async (database) => {
    const runId = "run_r3_lost_batch_ack";
    const { payloadA, partialFixtures } = await seededPartialRun(database, {
      runId,
      ownerToken: "owner_r3_lost_ack",
      reservationId: "qr_r3_lost_ack",
      count: 80,
      startId: 9900,
    });
    const digestA = await digestOf(payloadA);
    const payloadB = manyApiFixturesPayload({
      runId,
      quota: payloadA.quota,
      count: 5,
      startId: 10200,
    });
    assert.notEqual(digestA, await digestOf(payloadB));

    // D1 commits the first batch but the caller never receives success. The
    // attempt must conservatively retain the existing binding.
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
        throw new Error("injected_lost_batch_ack");
      }
      return result;
    };
    try {
      await assert.rejects(
        ingestAt(database, payloadA, {
          governance: governance(),
          now: () => "2026-08-17T00:02:00.000Z",
        }),
        /injected_lost_batch_ack/,
      );
    } finally {
      database.d1.batch = originalBatch;
    }
    assert.equal(lostAck, true, "the batch committed before the lost acknowledgement");
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);
    assert.ok(countRows(database.sqlite, "fixtures") >= partialFixtures);
    const retained = runLeaseRows(database, runId);
    assert.equal(retained.length, 1, "unacknowledged commit must not drop the binding");
    assert.equal(retained[0].owner_token, digestA);
    assert.equal(retained[0].expires_at, "1970-01-01T00:00:00.000Z");

    await assert.rejects(
      ingestAt(database, payloadB, {
        governance: governance(),
        now: () => "2026-08-17T00:03:00.000Z",
      }),
      (error) => error.code === "run_conflict" && error.status === 409,
    );
    assert.equal(runLeaseRows(database, runId)[0].owner_token, digestA);

    const completed = await ingestAt(database, payloadA, {
      governance: governance(),
      now: () => "2026-08-17T00:04:00.000Z",
    });
    assert.equal(completed.replayed, undefined);
    assertCompletedBinding(database, runId, digestA, 80);
  }, LEDGER_MIGRATIONS);
});

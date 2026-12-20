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
    const result = await harness.modules.ingest.ingestMatchSync(payload, {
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
    const first = await harness.modules.ingest.ingestMatchSync(payload, {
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
    const replay = await harness.modules.ingest.ingestMatchSync(payload, {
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
      harness.modules.ingest.ingestMatchSync(changed, {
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
      harness.modules.ingest.ingestMatchSync(payload, {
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
      harness.modules.ingest.ingestMatchSync(payload, {
        governance: governance(),
        now: () => "2026-08-17T00:01:00.000Z",
      }),
      harness.modules.ingest.ingestMatchSync(payload, {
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
    const first = await harness.modules.ingest.ingestMatchSync(payload, {
      governance: governance(),
      now: () => "2026-08-17T00:01:00.000Z",
    });
    assert.equal(first.replayed, undefined);
    const row = runRow(database, "run_fd_only_01");
    assert.equal(row.payload_digest, await digestOf(payload));
    assert.equal(countRows(database.sqlite, "fixtures"), 1);

    const replay = await harness.modules.ingest.ingestMatchSync(payload, {
      governance: governance(),
      now: () => "2026-08-17T00:02:00.000Z",
    });
    assert.equal(replay.replayed, true);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);

    const changed = footballDataOnlyPayload("run_fd_only_01");
    changed.results[0].fixtures[0].status = "finished";
    await assert.rejects(
      harness.modules.ingest.ingestMatchSync(changed, {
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
    const first = await harness.modules.ingest.ingestMatchSync(withRunId, {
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
    const second = await harness.modules.ingest.ingestMatchSync(withoutRunId, {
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

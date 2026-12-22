// Phase 1A-6c — read-only run diagnostics.
//
// Covers recorded run classification (succeeded / partial / failed) and the
// D-B blind spot: a guarded-tail failure leaves committed fixture chunks, no
// run row, no state and no settlement. Diagnostics must surface that as
// failedStage "guarded_tail" / transaction "partial_commit" from evidence only,
// and must never echo raw error_summary, tags, tokens or provider messages.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  LEDGER_MIGRATIONS,
  startHarness,
  withDatabase,
} from "../support/harness.mjs";

let harness;
let diagnostics;

before(async () => {
  harness = await startHarness(["diagnostics"]);
  diagnostics = harness.modules.diagnostics;
});

after(async () => {
  await harness?.close();
});

function seedCompetition(sqlite, competitionId) {
  sqlite.prepare(`
    INSERT OR IGNORE INTO competitions (
      competition_id, slug, name, name_zh, category, display_order, enabled
    ) VALUES (?, ?, ?, ?, 'domestic_league', 1, 1)
  `).run(competitionId, competitionId, competitionId, competitionId);
}

function seedFixture(sqlite, competitionId, fixtureId, lastSyncedAt) {
  seedCompetition(sqlite, competitionId);
  const home = `${competitionId}_home`;
  const away = `${competitionId}_away`;
  for (const teamId of [home, away]) {
    sqlite.prepare(`
      INSERT OR IGNORE INTO teams (team_id, canonical_key, name)
      VALUES (?, ?, ?)
    `).run(teamId, teamId, teamId);
  }
  sqlite.prepare(`
    INSERT INTO fixtures (
      fixture_id, competition_id, home_team_id, away_team_id,
      kickoff_at, status, primary_provider, last_synced_at
    ) VALUES (?, ?, ?, ?, '2026-08-20T15:00:00.000Z', 'scheduled', 'api_football', ?)
  `).run(fixtureId, competitionId, home, away, lastSyncedAt);
}

function seedState(sqlite, competitionId, { dataReceivedAt, succeededAt, status }) {
  seedCompetition(sqlite, competitionId);
  sqlite.prepare(`
    INSERT INTO competition_sync_state (
      competition_id, last_attempted_at, last_succeeded_at,
      last_data_received_at, last_attempt_status, last_error_summary
    ) VALUES (?, ?, ?, ?, ?, NULL)
  `).run(
    competitionId,
    "2026-08-17T10:05:00.000Z",
    succeededAt,
    dataReceivedAt,
    status,
  );
}

function seedRun(sqlite, {
  runId,
  completedAt,
  status,
  errorSummary,
  apiFootballRequests = 2,
  footballDataRequests = 1,
  competitionsSucceeded = 0,
  competitionsFailed = 13,
  fixturesReceived = 4,
}) {
  sqlite.prepare(`
    INSERT INTO fixture_sync_runs (
      run_id, started_at, completed_at, status, window_from, window_to,
      api_football_requests, football_data_requests, competitions_succeeded,
      competitions_failed, fixtures_received, error_summary, created_at
    ) VALUES (?, ?, ?, ?, '2026-08-17', '2026-09-28', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    runId,
    "2026-08-17T00:00:00.000Z",
    completedAt,
    status,
    apiFootballRequests,
    footballDataRequests,
    competitionsSucceeded,
    competitionsFailed,
    fixturesReceived,
    errorSummary === undefined ? null : errorSummary,
    completedAt,
  );
}

function seedOpenHold(sqlite, { quotaDay, reservationId, requested = 1 }) {
  sqlite.prepare(`
    INSERT OR IGNORE INTO quota_ledger (
      provider, quota_day, enforcement, limit_total, used, reserved,
      external_upper, unused_returned
    ) VALUES ('api_football', ?, 'daily', 100, 0, ?, 0, 0)
  `).run(quotaDay, requested);
  sqlite.prepare(`
    INSERT INTO quota_reservations (
      reservation_id, provider, quota_day, purpose, phase, owner_token,
      lease_epoch, requested, request_digest, state, debited, created_at,
      expires_at
    ) VALUES (?, 'api_football', ?, 'schedule', 'catalog', 'owner_x',
      '2026-08-17T00:00:00.000Z', ?, 'digest_x', 'reserved', 1,
      ?, '2026-08-17T00:20:00.000Z')
  `).run(
    reservationId,
    quotaDay,
    requested,
    `${quotaDay}T10:00:00.000Z`,
  );
}

test("DIAG-01: diagnostics separate provider, partial, success and the D-B guarded-tail blind spot", async () => {
  await withDatabase(async (database) => {
    const sqlite = database.sqlite;
    seedRun(sqlite, {
      runId: "run_failed_01",
      completedAt: "2026-08-17T10:10:00.000Z",
      status: "failed",
      errorSummary: JSON.stringify([
        "quota_observation_degraded",
        "catalog_unavailable",
        "cmp_premier_league:api_football:provider_5xx",
        "SECRET token=sk-live-ABC on internal host",
      ]),
      competitionsSucceeded: 0,
      competitionsFailed: 13,
      fixturesReceived: 0,
    });
    seedRun(sqlite, {
      runId: "run_partial_01",
      completedAt: "2026-08-17T10:05:00.000Z",
      status: "partial",
      errorSummary: JSON.stringify([
        "quota_observation_degraded",
        "cmp_laliga:api_football:provider_timeout",
      ]),
      competitionsSucceeded: 12,
      competitionsFailed: 1,
      fixturesReceived: 38,
    });
    seedRun(sqlite, {
      runId: "run_success_01",
      completedAt: "2026-08-17T09:00:00.000Z",
      status: "succeeded",
      errorSummary: JSON.stringify(["quota_observation_degraded"]),
      competitionsSucceeded: 13,
      competitionsFailed: 0,
      fixturesReceived: 40,
    });
    seedRun(sqlite, {
      runId: "run_weird_01",
      completedAt: "2026-08-17T08:00:00.000Z",
      status: "failed",
      errorSummary: JSON.stringify([
        "cmp_x:football_data:raw provider message sk-live-SECRET",
      ]),
      competitionsSucceeded: 0,
      competitionsFailed: 13,
      fixturesReceived: 0,
    });

    // D-B evidence: comp_drift_open has committed fixtures, no state row and
    // an open reservation on that quota day; comp_drift_closed has no hold.
    seedFixture(sqlite, "cmp_drift_open", "fx_drift_open", "2026-08-17T10:05:00.000Z");
    seedOpenHold(sqlite, {
      quotaDay: "2026-08-17",
      reservationId: "qr_dbg_open_01",
      requested: 2,
    });
    seedFixture(
      sqlite,
      "cmp_drift_closed",
      "fx_drift_closed",
      "2026-08-16T10:05:00.000Z",
    );
    // A normal partial sync is committed evidence, not drift.
    seedState(sqlite, "cmp_normal_partial", {
      dataReceivedAt: "2026-08-17T10:05:00.000Z",
      succeededAt: null,
      status: "partial",
    });
    seedFixture(
      sqlite,
      "cmp_normal_partial",
      "fx_normal_partial",
      "2026-08-17T10:05:00.000Z",
    );

    const result = await diagnostics.diagnoseSyncRuns({
      database: database.d1,
      now: new Date("2026-08-17T10:30:00.000Z"),
    });

    assert.equal(result.generatedAt, "2026-08-17T10:30:00.000Z");
    assert.equal(result.readonly, true);
    assert.deepEqual(
      result.recorded.map((run) => run.runId),
      ["run_failed_01", "run_partial_01", "run_success_01", "run_weird_01"],
    );

    const [failed, partial, success, weird] = result.recorded;
    assert.deepEqual(
      {
        failedStage: failed.failedStage,
        reason: failed.reason,
        transaction: failed.transaction,
        status: failed.status,
        recorded: failed.recorded,
      },
      {
        failedStage: "provider",
        reason: "catalog_unavailable",
        transaction: "committed",
        status: "failed",
        recorded: true,
      },
    );
    assert.deepEqual(failed.requestCounts, { apiFootball: 2, footballData: 1 });
    assert.deepEqual(failed.competitions, { succeeded: 0, failed: 13 });

    assert.deepEqual(
      {
        failedStage: partial.failedStage,
        reason: partial.reason,
        transaction: partial.transaction,
        status: partial.status,
      },
      {
        failedStage: "provider",
        reason: "provider_timeout",
        transaction: "committed",
        status: "partial",
      },
    );

    assert.deepEqual(
      {
        failedStage: success.failedStage,
        reason: success.reason,
        transaction: success.transaction,
        status: success.status,
      },
      {
        failedStage: null,
        reason: null,
        transaction: "committed",
        status: "succeeded",
      },
    );
    assert.equal(weird.reason, "provider_failed", "unknown error text falls back safely");

    assert.equal(result.evidenceOnly.length, 2);
    const open = result.evidenceOnly.find(
      (run) => run.affectedCompetitions[0] === "cmp_drift_open",
    );
    assert.deepEqual(
      {
        runId: open.runId,
        recorded: open.recorded,
        status: open.status,
        failedStage: open.failedStage,
        reason: open.reason,
        transaction: open.transaction,
        newestFixtureAt: open.newestFixtureAt,
        lastDataReceivedAt: open.lastDataReceivedAt,
        affectedCompetitions: open.affectedCompetitions,
        openReservations: open.openReservations,
      },
      {
        runId: null,
        recorded: false,
        status: "incomplete",
        failedStage: "guarded_tail",
        reason: "settlement_uncommitted",
        transaction: "partial_commit",
        newestFixtureAt: "2026-08-17T10:05:00.000Z",
        lastDataReceivedAt: null,
        affectedCompetitions: ["cmp_drift_open"],
        openReservations: [{ provider: "api_football", count: 1, requested: 2 }],
      },
    );
    const closed = result.evidenceOnly.find(
      (run) => run.affectedCompetitions[0] === "cmp_drift_closed",
    );
    assert.equal(closed.reason, "guarded_tail_rolled_back");
    assert.equal(closed.transaction, "partial_commit");
    assert.equal(closed.failedStage, "guarded_tail");
    assert.deepEqual(closed.openReservations, []);
    assert.equal(
      result.evidenceOnly.some((run) =>
        run.affectedCompetitions.includes("cmp_normal_partial"),
      ),
      false,
      "a normal partial sync is not a guarded-tail failure",
    );

    // Safety: raw error text, provider message and tokens never cross.
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("sk-live-ABC"), false);
    assert.equal(serialized.includes("sk-live-SECRET"), false);
    assert.equal(serialized.includes("internal host"), false);
    assert.equal(serialized.includes("raw provider message"), false);
    assert.equal(serialized.includes("error_summary"), false);
  }, LEDGER_MIGRATIONS);
});

test("DIAG-02: diagnostics are read-only, bound the run list and tolerate malformed summaries", async () => {
  await withDatabase(async (database) => {
    const sqlite = database.sqlite;
    seedRun(sqlite, {
      runId: "run_malformed",
      completedAt: "2026-08-17T10:10:00.000Z",
      status: "failed",
      errorSummary: "{not json",
    });
    seedRun(sqlite, {
      runId: "run_ok_a",
      completedAt: "2026-08-17T09:00:00.000Z",
      status: "succeeded",
      errorSummary: null,
    });
    seedRun(sqlite, {
      runId: "run_ok_b",
      completedAt: "2026-08-17T08:00:00.000Z",
      status: "succeeded",
      errorSummary: null,
    });

    const tables = ["fixture_sync_runs", "fixtures", "competition_sync_state", "quota_reservations", "quota_ledger"];
    const snapshot = () =>
      Object.fromEntries(
        tables.map((table) => [
          table,
          sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all(),
        ]),
      );
    const before = snapshot();

    const limited = await diagnostics.diagnoseSyncRuns({
      database: database.d1,
      limit: 2,
    });
    assert.deepEqual(
      limited.recorded.map((run) => run.runId),
      ["run_malformed", "run_ok_a"],
    );
    assert.equal(limited.recorded[0].reason, "provider_failed");
    assert.equal(limited.recorded[0].failedStage, "provider");

    // Clamped bounds are safe too.
    assert.equal(
      (await diagnostics.diagnoseSyncRuns({ database: database.d1, limit: 0 })).recorded.length,
      1,
    );
    assert.deepEqual(snapshot(), before, "diagnostics only read");
  }, LEDGER_MIGRATIONS);
});

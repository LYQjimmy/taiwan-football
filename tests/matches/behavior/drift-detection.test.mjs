// Phase 1A-6c — fixture drift detection (read-only runbook §2.2 rule).
//
// The rule is `MAX(fixtures.last_synced_at) > COALESCE(s.last_data_received_at, '')`
// (or a competition with no state row). Comparing against `last_succeeded_at`
// would misclassify a normal partial sync as a partial write, so these cases
// pin data-received semantics and the never-`last_succeeded_at` counterexample.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  LEDGER_MIGRATIONS,
  startHarness,
  withDatabase,
} from "../support/harness.mjs";

let harness;
let drift;

before(async () => {
  harness = await startHarness(["drift", "publicServer"]);
  drift = harness.modules.drift;
});

after(async () => {
  await harness?.close();
});

function seedCompetition(sqlite, { competitionId, slug = competitionId, name = competitionId }) {
  sqlite.prepare(`
    INSERT OR IGNORE INTO competitions (
      competition_id, slug, name, name_zh, category, display_order, enabled
    ) VALUES (?, ?, ?, ?, 'domestic_league', 1, 1)
  `).run(competitionId, slug, name, name);
}

function seedFixture(sqlite, {
  fixtureId,
  competitionId,
  lastSyncedAt = "2026-08-17T10:00:00.000Z",
  kickoffAt = "2026-08-20T15:00:00.000Z",
}) {
  seedCompetition(sqlite, { competitionId });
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
    ) VALUES (?, ?, ?, ?, ?, 'scheduled', 'api_football', ?)
  `).run(fixtureId, competitionId, home, away, kickoffAt, lastSyncedAt);
}

function seedState(sqlite, competitionId, {
  lastAttemptedAt = "2026-08-17T10:00:00.000Z",
  lastSucceededAt = null,
  lastDataReceivedAt = null,
  lastAttemptStatus = null,
}) {
  seedCompetition(sqlite, { competitionId });
  sqlite.prepare(`
    INSERT INTO competition_sync_state (
      competition_id, last_attempted_at, last_succeeded_at,
      last_data_received_at, last_attempt_status, last_error_summary
    ) VALUES (?, ?, ?, ?, ?, NULL)
  `).run(
    competitionId,
    lastAttemptedAt,
    lastSucceededAt,
    lastDataReceivedAt,
    lastAttemptStatus,
  );
}

test("DRIFT-01: a guarded-tail partial write is detected without any run row", async () => {
  await withDatabase(async (database) => {
    const sqlite = database.sqlite;
    // Committed fixture chunk with no state row at all: classic D-B blind spot.
    seedFixture(sqlite, {
      fixtureId: "fx_no_state",
      competitionId: "cmp_no_state",
      lastSyncedAt: "2026-08-17T10:00:00.000Z",
    });
    // State row exists from an earlier period, but its data timestamp is behind
    // the committed fixture row.
    seedState(sqlite, "cmp_old_state", {
      lastDataReceivedAt: "2026-08-17T09:00:00.000Z",
      lastSucceededAt: "2026-08-17T09:00:00.000Z",
      lastAttemptStatus: "succeeded",
    });
    seedFixture(sqlite, {
      fixtureId: "fx_old_state",
      competitionId: "cmp_old_state",
      lastSyncedAt: "2026-08-17T10:00:00.000Z",
    });

    const rows = await drift.detectFixtureDrift({ database: database.d1 });
    assert.deepEqual(
      rows.map((row) => row.competitionId),
      ["cmp_no_state", "cmp_old_state"],
      "ordered newest first, then competition id",
    );
    assert.equal(rows[0].kind, "partial_write_no_state");
    assert.equal(rows[0].newestFixtureAt, "2026-08-17T10:00:00.000Z");
    assert.equal(rows[0].lastDataReceivedAt, null);
    assert.equal(rows[1].kind, "partial_write");
    assert.equal(rows[1].newestFixtureAt, "2026-08-17T10:00:00.000Z");
    assert.equal(rows[1].lastDataReceivedAt, "2026-08-17T09:00:00.000Z");
    assert.equal(rows[1].lastAttemptStatus, "succeeded");
  }, LEDGER_MIGRATIONS);
});

test("DRIFT-02: a normal partial sync is not drift even though last_succeeded_at lags", async () => {
  await withDatabase(async (database) => {
    const sqlite = database.sqlite;
    // A8 shape: data was received today, the last *full* success is older.
    seedState(sqlite, "cmp_partial", {
      lastAttemptedAt: "2026-08-17T10:00:00.000Z",
      lastDataReceivedAt: "2026-08-17T10:00:00.000Z",
      lastSucceededAt: "2026-08-16T10:00:00.000Z",
      lastAttemptStatus: "partial",
    });
    seedFixture(sqlite, {
      fixtureId: "fx_partial",
      competitionId: "cmp_partial",
      lastSyncedAt: "2026-08-17T10:00:00.000Z",
    });
    // Never fully succeeded at all: last_succeeded_at is NULL.
    seedState(sqlite, "cmp_never_full", {
      lastDataReceivedAt: "2026-08-17T10:00:00.000Z",
      lastSucceededAt: null,
      lastAttemptStatus: "partial",
    });
    seedFixture(sqlite, {
      fixtureId: "fx_never_full",
      competitionId: "cmp_never_full",
      lastSyncedAt: "2026-08-17T10:00:00.000Z",
    });

    const rows = await drift.detectFixtureDrift({ database: database.d1 });
    assert.deepEqual(rows, [], "normal partial syncs are not partial writes");

    const normal = await drift.listNormalPartialSyncs({ database: database.d1 });
    assert.deepEqual(
      normal.map((row) => [row.competitionId, row.lastAttemptStatus, row.lastSucceededAt]),
      [
        ["cmp_never_full", "partial", null],
        ["cmp_partial", "partial", "2026-08-16T10:00:00.000Z"],
      ],
    );
    assert.equal(normal[0].newestFixtureAt, "2026-08-17T10:00:00.000Z");
    assert.equal(normal[0].lastDataReceivedAt, "2026-08-17T10:00:00.000Z");
  }, LEDGER_MIGRATIONS);
});

test("DRIFT-03: the rule uses last_data_received_at, never last_succeeded_at", async () => {
  await withDatabase(async (database) => {
    const sqlite = database.sqlite;
    // Fixture is newer than last_data_received_at, but OLDER than the stored
    // last_succeeded_at. A `> last_succeeded_at` rule would miss this; the
    // data-received rule must flag it.
    seedState(sqlite, "cmp_lag_data", {
      lastDataReceivedAt: "2026-08-17T09:00:00.000Z",
      lastSucceededAt: "2026-08-17T11:00:00.000Z",
      lastAttemptStatus: "succeeded",
    });
    seedFixture(sqlite, {
      fixtureId: "fx_lag_data",
      competitionId: "cmp_lag_data",
      lastSyncedAt: "2026-08-17T10:00:00.000Z",
    });
    // Opposite shape: fixtures are newer than last_succeeded_at but equal to
    // last_data_received_at, which is a healthy partial and must not drift.
    seedState(sqlite, "cmp_ahead_success", {
      lastDataReceivedAt: "2026-08-17T10:00:00.000Z",
      lastSucceededAt: "2026-08-17T08:00:00.000Z",
      lastAttemptStatus: "partial",
    });
    seedFixture(sqlite, {
      fixtureId: "fx_ahead_success",
      competitionId: "cmp_ahead_success",
      lastSyncedAt: "2026-08-17T10:00:00.000Z",
    });

    const rows = await drift.detectFixtureDrift({ database: database.d1 });
    assert.deepEqual(
      rows.map((row) => row.competitionId),
      ["cmp_lag_data"],
      "only the competition behind last_data_received_at drifts",
    );
    assert.equal(rows[0].lastSucceededAt, "2026-08-17T11:00:00.000Z");
  }, LEDGER_MIGRATIONS);
});

test("DRIFT-04: equal timestamps are not drift and detection mutates nothing", async () => {
  await withDatabase(async (database) => {
    const sqlite = database.sqlite;
    seedState(sqlite, "cmp_equal", {
      lastDataReceivedAt: "2026-08-17T10:00:00.000Z",
      lastSucceededAt: null,
      lastAttemptStatus: "partial",
    });
    seedFixture(sqlite, {
      fixtureId: "fx_equal",
      competitionId: "cmp_equal",
      lastSyncedAt: "2026-08-17T10:00:00.000Z",
    });
    assert.deepEqual(
      await drift.detectFixtureDrift({ database: database.d1 }),
      [],
      "a fixture exactly at last_data_received_at is not newer",
    );

    const tables = ["fixture_sync_runs", "competition_sync_state", "fixtures"];
    const before = Object.fromEntries(
      tables.map((table) => [table, sqlite.prepare(`SELECT * FROM ${table}`).all()]),
    );
    await drift.detectFixtureDrift({ database: database.d1 });
    await drift.listNormalPartialSyncs({ database: database.d1 });
    const after = Object.fromEntries(
      tables.map((table) => [table, sqlite.prepare(`SELECT * FROM ${table}`).all()]),
    );
    assert.deepEqual(after, before, "detection is read-only");
  }, LEDGER_MIGRATIONS);
});

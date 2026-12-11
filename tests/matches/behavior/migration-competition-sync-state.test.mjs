// Migration 0003 adds `competition_sync_state` without touching existing
// tables. These checks cover a brand-new database and an existing database
// upgraded from migrations 0000-0002: the new table has the expected shape and
// constraints, and existing rows survive the upgrade unchanged.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MIGRATIONS, ROOT } from "../support/harness.mjs";

const NEW_MIGRATION = "drizzle/0003_competition_sync_state.sql";

async function apply(sqlite, file) {
  const sql = await readFile(path.join(ROOT, file), "utf8");
  for (const raw of sql.split("--> statement-breakpoint")) {
    const statement = raw.trim();
    if (statement) sqlite.exec(statement);
  }
}

async function migrate(sqlite, files) {
  for (const file of files) await apply(sqlite, file);
}

function columns(sqlite) {
  return sqlite.prepare("PRAGMA table_info(competition_sync_state)").all();
}

test("a fresh database gets the additive sync-state table", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  try {
    await migrate(sqlite, MIGRATIONS);

    assert.deepEqual(
      columns(sqlite).map((column) => column.name),
      [
        "competition_id",
        "last_attempted_at",
        "last_succeeded_at",
        "last_data_received_at",
        "last_attempt_status",
        "last_error_summary",
        "updated_at",
      ],
    );
    const nullable = new Set(
      columns(sqlite)
        .filter((column) => column.notnull === 0)
        .map((column) => column.name),
    );
    assert.deepEqual(
      [...nullable],
      [
        "last_attempted_at",
        "last_succeeded_at",
        "last_data_received_at",
        "last_attempt_status",
        "last_error_summary",
      ],
    );

    const foreignKeys = sqlite.prepare(
      "PRAGMA foreign_key_list(competition_sync_state)",
    ).all();
    assert.equal(foreignKeys.length, 1);
    assert.equal(foreignKeys[0].table, "competitions");
    assert.equal(foreignKeys[0].from, "competition_id");
    assert.equal(foreignKeys[0].to, "competition_id");

    // A never-synced row keeps every observation NULL; the migration does not
    // backfill a timestamp.
    sqlite.prepare(
      "INSERT INTO competition_sync_state (competition_id) VALUES (?)",
    ).run("cmp_laliga");
    const row = sqlite.prepare(
      "SELECT * FROM competition_sync_state WHERE competition_id = ?",
    ).get("cmp_laliga");
    assert.equal(row.last_attempted_at, null);
    assert.equal(row.last_succeeded_at, null);
    assert.equal(row.last_data_received_at, null);
    assert.equal(row.last_attempt_status, null);
    assert.equal(row.last_error_summary, null);
    assert.match(row.updated_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    assert.throws(
      () => sqlite.prepare(
        "UPDATE competition_sync_state SET last_attempt_status = 'unknown' WHERE competition_id = ?",
      ).run("cmp_laliga"),
      /CHECK constraint failed: competition_sync_state_status_check/,
    );
    assert.throws(
      () => sqlite.prepare(
        "INSERT INTO competition_sync_state (competition_id) VALUES (?)",
      ).run("cmp_missing"),
      /FOREIGN KEY constraint failed/,
    );
  } finally {
    sqlite.close();
  }
});

test("an existing database upgrades without changing its data", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  try {
    const previous = MIGRATIONS.filter((file) => file !== NEW_MIGRATION);
    assert.deepEqual(previous, [
      "drizzle/0000_lush_power_pack.sql",
      "drizzle/0001_news_system_v1.sql",
      "drizzle/0002_smiling_dreaming_celestial.sql",
    ]);
    await migrate(sqlite, previous);

    sqlite.prepare(
      "INSERT INTO teams (team_id, canonical_key, name) VALUES (?, ?, ?)",
    ).run("team_home", "team home", "Home");
    sqlite.prepare(
      "INSERT INTO teams (team_id, canonical_key, name) VALUES (?, ?, ?)",
    ).run("team_away", "team away", "Away");
    sqlite.prepare(`
      INSERT INTO fixtures (
        fixture_id, competition_id, home_team_id, away_team_id, kickoff_at,
        status, primary_provider, last_synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "fixture_legacy",
      "cmp_laliga",
      "team_home",
      "team_away",
      "2026-09-10T18:00:00.000Z",
      "scheduled",
      "api_football",
      "2026-08-17T00:01:00.000Z",
    );
    const competitionBefore = sqlite.prepare(
      "SELECT updated_at FROM competitions WHERE competition_id = ?",
    ).get("cmp_laliga");

    await apply(sqlite, NEW_MIGRATION);

    assert.equal(
      sqlite.prepare(
        "SELECT COUNT(*) AS count FROM competition_sync_state",
      ).get().count,
      0,
    );
    assert.deepEqual(
      {
        ...sqlite.prepare(
          "SELECT fixture_id, kickoff_at, status FROM fixtures WHERE fixture_id = ?",
        ).get("fixture_legacy"),
      },
      {
        fixture_id: "fixture_legacy",
        kickoff_at: "2026-09-10T18:00:00.000Z",
        status: "scheduled",
      },
    );
    assert.deepEqual(
      {
        ...sqlite.prepare(
          "SELECT updated_at FROM competitions WHERE competition_id = ?",
        ).get("cmp_laliga"),
      },
      { ...competitionBefore },
    );
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM teams").get().count,
      2,
    );
  } finally {
    sqlite.close();
  }
});

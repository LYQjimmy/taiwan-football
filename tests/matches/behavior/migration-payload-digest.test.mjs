// Candidate migration 0007 adds the nullable `fixture_sync_runs.payload_digest`
// column. Migration 0006 is allocated to the news module and has not merged, so
// this file is a candidate only: it is deliberately absent from the production
// journal/snapshot and is exercised against isolated local SQLite databases.
//
// Covered here:
//   * a brand-new database through 0007 has the nullable column;
//   * an existing 0000-0005 database upgrades without changing its rows;
//   * a historical run row keeps `payload_digest = NULL` and is never backfilled;
//   * the statement is a single additive ALTER TABLE; no table is rebuilt.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  CANDIDATE_PAYLOAD_DIGEST_MIGRATION,
  MIGRATIONS,
  ROOT,
} from "../support/harness.mjs";

const BEFORE = [
  ...MIGRATIONS,
  "drizzle/0004_news_public_snapshot.sql",
  "drizzle/0005_match_quota_ledger.sql",
];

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

function runColumns(sqlite) {
  return sqlite.prepare("PRAGMA table_info(fixture_sync_runs)").all();
}

function insertHistoricalRun(sqlite, runId = "run_historical_01") {
  sqlite.prepare(`
    INSERT INTO fixture_sync_runs (
      run_id, started_at, completed_at, status, window_from, window_to,
      api_football_requests, football_data_requests, competitions_succeeded,
      competitions_failed, fixtures_received, error_summary, created_at
    ) VALUES (?, ?, ?, 'succeeded', ?, ?, 2, 0, 13, 0, 1, NULL, ?)
  `).run(
    runId,
    "2026-08-01T00:00:00.000Z",
    "2026-08-01T00:01:00.000Z",
    "2026-08-01",
    "2026-09-12",
    "2026-08-01T00:01:00.000Z",
  );
}

test("candidate 0007 is a single additive nullable column outside the production journal", async () => {
  const sql = await readFile(path.join(ROOT, CANDIDATE_PAYLOAD_DIGEST_MIGRATION), "utf8");
  const journal = JSON.parse(
    await readFile(path.join(ROOT, "drizzle/meta/_journal.json"), "utf8"),
  );
  assert.equal(journal.entries.some((entry) => entry.tag.includes("0007")), false);
  assert.match(sql, /ALTER TABLE `fixture_sync_runs` ADD `payload_digest` text;/);
  assert.equal((sql.match(/;\s*$/g) ?? []).length, 1, "one statement only");
  assert.doesNotMatch(sql, /DROP|DELETE|UPDATE|INSERT|CREATE TABLE/i);
});

test("a fresh database through candidate 0007 has a nullable payload_digest", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  try {
    await migrate(sqlite, [...BEFORE, CANDIDATE_PAYLOAD_DIGEST_MIGRATION]);
    const column = runColumns(sqlite).find((entry) => entry.name === "payload_digest");
    assert.ok(column, "payload_digest column exists");
    assert.equal(column.notnull, 0);
    assert.equal(column.dflt_value, null);
    // Historical NULL is a legal stored value: the column is optional.
    insertHistoricalRun(sqlite, "run_fresh_01");
    assert.equal(
      sqlite.prepare("SELECT payload_digest FROM fixture_sync_runs WHERE run_id = ?")
        .get("run_fresh_01").payload_digest,
      null,
    );
  } finally {
    sqlite.close();
  }
});

test("a 0000-0005 database upgrades to candidate 0007 without changing existing rows", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  try {
    await migrate(sqlite, BEFORE);
    insertHistoricalRun(sqlite);
    const before = {
      ...sqlite.prepare("SELECT * FROM fixture_sync_runs WHERE run_id = ?")
        .get("run_historical_01"),
    };
    const countBefore = sqlite.prepare("SELECT COUNT(*) AS count FROM fixture_sync_runs")
      .get().count;

    await apply(sqlite, CANDIDATE_PAYLOAD_DIGEST_MIGRATION);

    const after = {
      ...sqlite.prepare("SELECT * FROM fixture_sync_runs WHERE run_id = ?")
        .get("run_historical_01"),
    };
    assert.equal(after.payload_digest, null, "historical row is never backfilled");
    const preserved = { ...after };
    delete preserved.payload_digest;
    assert.deepEqual(preserved, before, "every historical column is unchanged");
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM fixture_sync_runs").get().count,
      countBefore,
    );
    // The CHECK constraint from 0002 survived the additive ALTER.
    assert.throws(
      () => sqlite.prepare(`
        INSERT INTO fixture_sync_runs (
          run_id, started_at, completed_at, status, window_from, window_to, created_at
        ) VALUES ('run_bad_status', 'x', 'x', 'unknown', 'x', 'x', 'x')
      `).run(),
      /CHECK constraint failed/,
    );
  } finally {
    sqlite.close();
  }
});

test("re-applying candidate 0007 is refused without changing the table", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    await migrate(sqlite, [...BEFORE, CANDIDATE_PAYLOAD_DIGEST_MIGRATION]);
    const schemaBefore = sqlite
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'fixture_sync_runs'")
      .get().sql;
    assert.throws(
      () => sqlite.exec(
        "ALTER TABLE `fixture_sync_runs` ADD `payload_digest` text;",
      ),
      /duplicate column name/,
    );
    assert.equal(
      sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'fixture_sync_runs'")
        .get().sql,
      schemaBefore,
    );
  } finally {
    sqlite.close();
  }
});

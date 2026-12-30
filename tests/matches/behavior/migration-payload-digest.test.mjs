// Migration 0007 adds the nullable `fixture_sync_runs.payload_digest`
// column in official journal order after the news migration 0006.
//
// Covered here:
//   * the Drizzle journal, 0007 SQL, schema snapshot and 0006 -> 0007 snapshot
//     chain stay in step and 0007 is a single additive ALTER TABLE;
//   * a brand-new database through official 0000-0007 has news, matches,
//     quota-ledger and nullable payload_digest schema;
//   * a populated 0006 database upgrades to 0007 without changing existing
//     news, matches, quota ledger or historical rows, and historical
//     `payload_digest` stays NULL;
//   * the historical 0000-0005 baseline still upgrades through 0006 to 0007;
//   * re-applying 0007 is refused without changing the table.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  NEWS_OBSERVATION_MIGRATION,
  PAYLOAD_DIGEST_MIGRATION,
  ROOT,
} from "../support/harness.mjs";

const JOURNAL = JSON.parse(
  await readFile(path.join(ROOT, "drizzle/meta/_journal.json"), "utf8"),
);

function officialMigrations(throughIdx = 7) {
  return JOURNAL.entries
    .filter((entry) => entry.idx <= throughIdx)
    .map((entry) => `drizzle/${entry.tag}.sql`);
}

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

function tableRows(sqlite, table) {
  return sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => ({ ...row }));
}

function insertHistoricalRun(sqlite, runId = "run_historical_01") {
  sqlite.prepare(`
    INSERT INTO fixture_sync_runs (
      run_id, started_at, completed_at, status, window_from, window_to,
      api_football_requests, football_data_requests, competitions_succeeded,
      competitions_failed, fixtures_received, error_summary, created_at
    ) VALUES (?, ?, ?, 'succeeded', ?, ?, 1, 0, 1, 0, 1, NULL, ?)
  `).run(
    runId,
    "2026-08-01T00:00:00.000Z",
    "2026-08-01T00:01:00.000Z",
    "2026-08-01",
    "2026-09-12",
    "2026-08-01T00:01:00.000Z",
  );
}

function seedPopulatedDatabase(sqlite) {
  sqlite.prepare(`
    INSERT INTO teams (team_id, canonical_key, name) VALUES (?, ?, ?)
  `).run("team_home", "team home", "Home");
  sqlite.prepare(`
    INSERT INTO teams (team_id, canonical_key, name) VALUES (?, ?, ?)
  `).run("team_away", "team away", "Away");
  sqlite.prepare(`
    INSERT INTO fixtures (
      fixture_id, api_football_fixture_id, competition_id, home_team_id,
      away_team_id, kickoff_at, status, round, primary_provider, last_synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "fixture_legacy",
    "legacy_fixture_01",
    "cmp_premier_league",
    "team_home",
    "team_away",
    "2026-09-10T18:00:00.000Z",
    "scheduled",
    "Regular Season - 1",
    "api_football",
    "2026-08-01T00:01:00.000Z",
  );
  sqlite.prepare(`
    INSERT INTO competition_sync_state (
      competition_id, last_attempted_at, last_succeeded_at,
      last_data_received_at, last_attempt_status, last_error_summary, updated_at
    ) VALUES (?, ?, ?, ?, 'succeeded', NULL, ?)
  `).run(
    "cmp_premier_league",
    "2026-08-01T00:01:00.000Z",
    "2026-08-01T00:01:00.000Z",
    "2026-08-01T00:01:00.000Z",
    "2026-08-01T00:01:00.000Z",
  );
  insertHistoricalRun(sqlite);

  sqlite.prepare(`
    INSERT INTO quota_ledger (
      provider, quota_day, enforcement, limit_total, used, reserved,
      used_schedule, updated_at
    ) VALUES ('api_football', ?, 'daily', 100, 1, 0, 1, ?)
  `).run("2026-08-01", "2026-08-01T00:01:00.000Z");
  sqlite.prepare(`
    INSERT INTO quota_reservations (
      reservation_id, provider, quota_day, purpose, phase, owner_token,
      lease_epoch, requested, request_digest, settlement_digest, consumed,
      provider_remaining_after, state, debited, ledger_applied_at, run_id,
      created_at, expires_at, settled_at
    ) VALUES (?, 'api_football', ?, 'schedule', 'catalog', ?, ?, 1, ?, ?, 1, 99,
      'settled', 1, ?, ?, ?, ?, ?)
  `).run(
    "qr_legacy_01",
    "2026-08-01",
    "seed_owner",
    "seed_epoch",
    "seed_request",
    "seed_settlement",
    "2026-08-01T00:01:00.000Z",
    "run_historical_01",
    "2026-08-01T00:00:00.000Z",
    "2026-08-01T00:01:00.000Z",
    "2026-08-01T00:01:00.000Z",
  );

  sqlite.prepare(`
    INSERT INTO raw_posts (
      raw_post_id, source, source_post_id, caption_raw, media_type,
      source_permalink, source_published_at, first_seen_at, last_seen_at,
      processed, content_hash, current_revision_id, created_at
    ) VALUES (?, '433', ?, ?, 'IMAGE', ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    "post_legacy",
    "legacy-post",
    "Player A could join Club B.",
    "https://www.instagram.com/p/legacy-post/",
    "2026-08-01T00:00:00.000Z",
    "2026-08-01T00:01:00.000Z",
    "2026-08-01T00:01:00.000Z",
    "hash_legacy",
    "rev_legacy",
    "2026-08-01T00:01:00.000Z",
  );
  sqlite.prepare(`
    INSERT INTO raw_post_revisions (
      revision_id, raw_post_id, revision_number, content_hash, caption_raw,
      media_type, source_permalink, source_published_at, observed_at
    ) VALUES (?, ?, 1, ?, ?, 'IMAGE', ?, ?, ?)
  `).run(
    "rev_legacy",
    "post_legacy",
    "hash_legacy",
    "Player A could join Club B.",
    "https://www.instagram.com/p/legacy-post/",
    "2026-08-01T00:00:00.000Z",
    "2026-08-01T00:01:00.000Z",
  );
  sqlite.prepare(`
    INSERT INTO raw_post_observations (
      observation_id, raw_post_id, revision_id, seq, operation_id, kind, observed_at
    ) VALUES (?, ?, ?, 1, ?, 'baseline', ?)
  `).run(
    "obs_legacy",
    "post_legacy",
    "rev_legacy",
    "op_legacy",
    "2026-08-01T00:01:00.000Z",
  );
  sqlite.prepare(
    "UPDATE raw_posts SET current_observation_id = ? WHERE raw_post_id = ?",
  ).run("obs_legacy", "post_legacy");
  sqlite.prepare(`
    INSERT INTO processing_runs (
      run_id, raw_post_id, revision_id, input_content_hash, pipeline_version,
      provider, model, prompt_version, schema_version, status, retry_count,
      input_observation_id
    ) VALUES (?, ?, ?, ?, 'news-v1.5', 'mock', 'model', 'p', 's', 'succeeded', 0, ?)
  `).run(
    "run_legacy_processing",
    "post_legacy",
    "rev_legacy",
    "hash_legacy",
    "obs_legacy",
  );
  sqlite.prepare(`
    INSERT INTO source_assertions (
      assertion_id, raw_post_id, revision_id, source, assertion_type,
      subject_text, predicate, object_text, modality, evidence_excerpt,
      confidence, observation_id
    ) VALUES (?, ?, ?, '433', 'transfer', 'Player A', 'could_join', 'Club B',
      'possible', ?, 0.9, ?)
  `).run(
    "assert_legacy",
    "post_legacy",
    "rev_legacy",
    "Player A could join Club B.",
    "obs_legacy",
  );
  sqlite.prepare(`
    INSERT INTO assertion_status_history (
      history_id, assertion_id, previous_status, next_status, reason,
      processing_run_id, cause_observation_id
    ) VALUES (?, ?, NULL, 'active', 'seed', ?, ?)
  `).run(
    "hist_legacy",
    "assert_legacy",
    "run_legacy_processing",
    "obs_legacy",
  );
  sqlite.prepare(`
    INSERT INTO news_events (
      event_id, category, event_state, primary_source, event_proposition,
      event_key, first_source_published_at, last_source_published_at, review_state
    ) VALUES (?, 'transfer', 'developing', '433', ?, ?, ?, ?, 'auto_approved')
  `).run(
    "event_legacy",
    "Player A could join Club B.",
    "event_key_legacy",
    "2026-08-01T00:00:00.000Z",
    "2026-08-01T00:00:00.000Z",
  );
  sqlite.prepare(`
    INSERT INTO news_articles (
      article_id, event_id, current_revision_number, article_status, published_at
    ) VALUES (?, ?, 1, 'published', ?)
  `).run(
    "article_legacy",
    "event_legacy",
    "2026-08-01T02:00:00.000Z",
  );
  sqlite.prepare(`
    INSERT INTO article_revisions (
      article_revision_id, article_id, revision_number, title, summary, body,
      article_status, used_assertion_ids_json, provider, model, prompt_version,
      schema_version, generated_at, published_at, public_snapshot_json
    ) VALUES (?, ?, 1, ?, ?, NULL, 'published', ?, 'mock', 'model', 'p', 's',
      ?, ?, ?)
  `).run(
    "artrev_legacy",
    "article_legacy",
    "Player A could join Club B.",
    "Player A could join Club B.",
    "[\"assert_legacy\"]",
    "2026-08-01T02:00:00.000Z",
    "2026-08-01T02:00:00.000Z",
    "{\"summary\":\"Player A could join Club B.\"}",
  );
  sqlite.prepare(`
    INSERT INTO article_evidence (article_revision_id, assertion_id, supported_claim)
    VALUES (?, ?, ?)
  `).run(
    "artrev_legacy",
    "assert_legacy",
    "Player A could join Club B.",
  );
}

test("official 0007 is registered in the Drizzle journal, SQL and 0007 snapshot", async () => {
  assert.deepEqual(
    JOURNAL.entries.map((entry) => entry.idx),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
  assert.deepEqual(
    JOURNAL.entries.map((entry) => entry.tag),
    [
      "0000_lush_power_pack",
      "0001_news_system_v1",
      "0002_smiling_dreaming_celestial",
      "0003_competition_sync_state",
      "0004_news_public_snapshot",
      "0005_match_quota_ledger",
      "0006_news_observations",
      "0007_fixture_sync_run_payload_digest",
      "0008_news_intelligence",
      "0009_editorial_and_broadcast_overrides",
    ],
  );
  assert.equal(JOURNAL.entries[7].version, "6");
  assert.equal(JOURNAL.entries[7].breakpoints, true);

  const sql = await readFile(path.join(ROOT, PAYLOAD_DIGEST_MIGRATION), "utf8");
  assert.match(sql, /ALTER TABLE `fixture_sync_runs` ADD `payload_digest` text;/);
  assert.equal((sql.match(/;\s*$/g) ?? []).length, 1, "one statement only");
  assert.doesNotMatch(sql, /DROP|DELETE|UPDATE|INSERT|CREATE TABLE/i);
  assert.doesNotMatch(sql, /CANDIDATE ONLY/);

  const previous = JSON.parse(
    await readFile(path.join(ROOT, "drizzle/meta/0006_snapshot.json"), "utf8"),
  );
  const next = JSON.parse(
    await readFile(path.join(ROOT, "drizzle/meta/0007_snapshot.json"), "utf8"),
  );
  assert.equal(next.prevId, previous.id);
  assert.deepEqual(next.tables.fixture_sync_runs.columns.payload_digest, {
    name: "payload_digest",
    type: "text",
    primaryKey: false,
    notNull: false,
    autoincrement: false,
  });
  assert.deepEqual(
    Object.keys(next.tables).sort(),
    Object.keys(previous.tables).sort(),
  );
  for (const table of Object.keys(previous.tables)) {
    if (table === "fixture_sync_runs") continue;
    assert.deepEqual(next.tables[table], previous.tables[table], `${table} changed in 0007 snapshot`);
  }
  const stripped = structuredClone(next.tables.fixture_sync_runs);
  delete stripped.columns.payload_digest;
  assert.deepEqual(stripped, previous.tables.fixture_sync_runs);
});

test("a fresh database through official 0000-0007 has news, matches, quota ledger and nullable payload_digest", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  try {
    await migrate(sqlite, officialMigrations(7));
    const tables = new Set(
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
        .map((row) => row.name),
    );
    for (const table of [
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
      "competitions",
      "teams",
      "fixtures",
      "fixture_sync_runs",
      "competition_sync_state",
      "quota_ledger",
      "quota_reservations",
      "quota_ledger_assertions",
    ]) {
      assert.ok(tables.has(table), `${table} is missing after 0000-0007`);
    }
    const column = runColumns(sqlite).find((entry) => entry.name === "payload_digest");
    assert.ok(column, "payload_digest column exists");
    assert.equal(column.notnull, 0);
    assert.equal(column.dflt_value, null);
    assert.equal(
      sqlite.prepare(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'trigger' AND name = ?",
      ).get("quota_reservations_apply_settlement").count,
      1,
    );

    insertHistoricalRun(sqlite, "run_fresh_official_01");
    assert.equal(
      sqlite.prepare("SELECT payload_digest FROM fixture_sync_runs WHERE run_id = ?")
        .get("run_fresh_official_01").payload_digest,
      null,
    );
    sqlite.prepare(
      "UPDATE fixture_sync_runs SET payload_digest = ? WHERE run_id = ?",
    ).run("digest_fresh_official", "run_fresh_official_01");
    assert.equal(
      sqlite.prepare("SELECT payload_digest FROM fixture_sync_runs WHERE run_id = ?")
        .get("run_fresh_official_01").payload_digest,
      "digest_fresh_official",
    );
    assert.deepEqual(sqlite.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    sqlite.close();
  }
});

test("a populated 0006 database upgrades to 0007 preserving news, matches, ledger and historical rows", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  try {
    await migrate(sqlite, officialMigrations(6));
    seedPopulatedDatabase(sqlite);

    const tables = [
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
      "competitions",
      "teams",
      "fixtures",
      "competition_sync_state",
      "fixture_sync_runs",
      "quota_ledger",
      "quota_reservations",
    ];
    const before = Object.fromEntries(
      tables.map((table) => [table, tableRows(sqlite, table)]),
    );
    const triggerBefore = sqlite.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?",
    ).get("quota_reservations_apply_settlement");

    await apply(sqlite, PAYLOAD_DIGEST_MIGRATION);

    for (const table of tables) {
      if (table === "fixture_sync_runs") continue;
      assert.deepEqual(tableRows(sqlite, table), before[table], `${table} changed during 0007`);
    }
    const runs = tableRows(sqlite, "fixture_sync_runs");
    assert.equal(runs.length, before.fixture_sync_runs.length);
    for (const [index, row] of runs.entries()) {
      assert.equal(row.payload_digest, null, "historical payload_digest is never backfilled");
      const { payload_digest: _digest, ...preserved } = row;
      assert.deepEqual(preserved, before.fixture_sync_runs[index]);
    }
    assert.deepEqual(
      sqlite.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?",
      ).get("quota_reservations_apply_settlement"),
      triggerBefore,
    );
    assert.deepEqual(sqlite.prepare("PRAGMA foreign_key_check").all(), []);
    assert.throws(
      () => sqlite.prepare(
        "UPDATE fixture_sync_runs SET status = 'unknown' WHERE run_id = ?",
      ).run("run_historical_01"),
      /CHECK constraint failed: fixture_sync_runs_status_check/,
    );
    assert.equal(
      sqlite.prepare("SELECT payload_digest FROM fixture_sync_runs WHERE run_id = ?")
        .get("run_historical_01").payload_digest,
      null,
    );
  } finally {
    sqlite.close();
  }
});

test("a 0000-0005 historical baseline upgrades through 0006 and 0007 without changing existing rows", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  try {
    await migrate(sqlite, officialMigrations(5));
    insertHistoricalRun(sqlite, "run_historical_05");
    const before = {
      ...sqlite.prepare("SELECT * FROM fixture_sync_runs WHERE run_id = ?")
        .get("run_historical_05"),
    };
    const countBefore = sqlite.prepare(
      "SELECT COUNT(*) AS count FROM fixture_sync_runs",
    ).get().count;

    await apply(sqlite, NEWS_OBSERVATION_MIGRATION);
    await apply(sqlite, PAYLOAD_DIGEST_MIGRATION);

    const after = {
      ...sqlite.prepare("SELECT * FROM fixture_sync_runs WHERE run_id = ?")
        .get("run_historical_05"),
    };
    assert.equal(after.payload_digest, null, "historical row is never backfilled");
    const preserved = { ...after };
    delete preserved.payload_digest;
    assert.deepEqual(preserved, before, "every historical column is unchanged");
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM fixture_sync_runs").get().count,
      countBefore,
    );
    assert.deepEqual(sqlite.prepare("PRAGMA foreign_key_check").all(), []);
    assert.throws(
      () => sqlite.prepare(`
        INSERT INTO fixture_sync_runs (
          run_id, started_at, completed_at, status, window_from, window_to,
          created_at
        ) VALUES ('run_bad_status', 'x', 'x', 'unknown', 'x', 'x', 'x')
      `).run(),
      /CHECK constraint failed: fixture_sync_runs_status_check/,
    );
  } finally {
    sqlite.close();
  }
});

test("re-applying official 0007 is refused without changing the table", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  try {
    await migrate(sqlite, officialMigrations(7));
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

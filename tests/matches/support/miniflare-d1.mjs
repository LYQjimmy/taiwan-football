// Real Miniflare D1 runtime for acceptance tests.
//
// The rest of the suite runs on a `node:sqlite` D1 shim. That shim is faithful
// enough for behaviour tests, but it is not the production engine: it cannot
// prove anything about workerd's D1 transaction or batch semantics. This module
// starts an actual Miniflare instance, binds a real D1 database, applies the
// real migration files, and hands the Worker-style binding to the same product
// code through `__SITES_D1_TEST_DATABASE__`.
//
// Nothing here changes product behaviour. The only additions are test-only
// instrumentation wrappers around `prepare`/`batch` so a test can deterministically
// break one statement inside a real D1 batch and observe the real rollback.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime } from "../../../scripts/mvp/miniflare.mjs";

import { LEDGER_MIGRATIONS, ROOT, withSqlClock } from "./harness.mjs";

// Miniflare/workerd shipped with this repo supports up to this date. The
// deployment config uses a newer date; the engine semantics exercised here
// (D1 prepare/batch/exec, FK enforcement, triggers) are the same.
export const MINIFLARE_COMPATIBILITY_DATE = "2026-05-22";

// A statement that is guaranteed to fail inside a batch (no such table). Using
// real invalid SQL keeps the injection faithful: D1 itself aborts and rolls the
// whole batch back, rather than the harness pretending it did.
export const INJECTED_FAILURE_SQL =
  "INSERT INTO __miniflare_injected_failure__ (id) VALUES (1)";

function toD1Value(value) {
  if (value === undefined) return null;
  if (value === true) return 1;
  if (value === false) return 0;
  return value;
}

class InstrumentedStatement {
  constructor(database, sql, params = []) {
    this.database = database;
    this.sql = sql;
    this.params = params;
    // A hook may set this to swap the statement for one that always fails.
    this.poisonSql = null;
  }

  bind(...values) {
    const next = new InstrumentedStatement(
      this.database,
      this.sql,
      values.map(toD1Value),
    );
    return next;
  }

  raw() {
    const sql = this.poisonSql ?? withSqlClock(this.sql, this.database.clock);
    const prepared = this.database.raw.prepare(sql);
    return this.params.length ? prepared.bind(...this.params) : prepared;
  }

  async beforeQuery() {
    if (typeof this.database.beforeQuery === "function") {
      await this.database.beforeQuery(this.sql, this.params);
    }
  }

  async first(column) {
    await this.beforeQuery();
    const statement = this.raw();
    return column === undefined ? statement.first() : statement.first(column);
  }

  async all() {
    await this.beforeQuery();
    return this.raw().all();
  }

  async run() {
    await this.beforeQuery();
    return this.raw().run();
  }
}

function instrument(raw) {
  const database = {
    // The underlying workerd D1 binding, for tests that need engine identity
    // or a real atomic probe.
    raw,
    // Test-only hooks. `beforeBatch` fires once, after the caller read its
    // pre-state and before the transaction opens. `beforeStatement` fires for
    // each statement inside the batch; returning `false` keeps it installed.
    beforeBatch: null,
    beforeStatement: null,
    beforeQuery: null,
    runtime: "miniflare-d1",

    prepare(sql) {
      return new InstrumentedStatement(database, sql);
    },

    async batch(list) {
      if (typeof database.beforeBatch === "function") {
        const hook = database.beforeBatch;
        const keep = await hook(list);
        if (keep !== false) database.beforeBatch = null;
      }
      const prepared = [];
      for (const [index, item] of list.entries()) {
        if (typeof database.beforeStatement === "function") {
          const hook = database.beforeStatement;
          const keep = await hook(index, item);
          if (keep !== false) database.beforeStatement = null;
        }
        prepared.push(item.raw());
      }
      // Delegate to the real D1 batch: one transaction, atomic rollback.
      return raw.batch(prepared);
    },

    async exec(sql) {
      return raw.exec(sql);
    },
  };
  return database;
}

function hasExecutableSql(chunk) {
  return chunk
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("")
    .trim().length > 0;
}

async function applyMigrations(raw, migrations) {
  for (const migration of migrations) {
    const sql = await readFile(path.join(ROOT, migration), "utf8");
    const statements = sql
      .split("--> statement-breakpoint")
      .map((chunk) => chunk.trim())
      .filter(hasExecutableSql);
    for (const statement of statements) {
      // D1 `exec()` splits on newlines, so multi-line DDL must go through
      // `prepare()`. This is also how a migration runner should apply it.
      await raw.prepare(statement).run();
    }
  }
}

/**
 * Start a Miniflare instance with one real D1 database and apply `migrations`.
 *
 * Returns async inspection helpers because the binding is asynchronous. Tests
 * that need the old synchronous `database.sqlite` handle should stay on the
 * `node:sqlite` harness; this suite deliberately uses the real binding end to
 * end.
 */
export async function createMiniflareDatabase(
  migrations = LEDGER_MIGRATIONS,
  { name = `matches-acceptance-${crypto.randomUUID()}` } = {},
) {
  const mf = localRuntime({
    name,
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } };",
    d1Databases: { DB: `${name}-db` },
    compatibilityDate: MINIFLARE_COMPATIBILITY_DATE,
    compatibilityFlags: ["nodejs_compat"],
  });

  let raw;
  try {
    raw = await mf.getD1Database("DB");
    await applyMigrations(raw, migrations);
  } catch (error) {
    await mf.dispose();
    throw error;
  }

  const d1 = instrument(raw);

  async function all(sql, ...params) {
    const statement = raw.prepare(sql);
    const bound = params.length ? statement.bind(...params.map(toD1Value)) : statement;
    const result = await bound.all();
    return result.results ?? [];
  }

  async function get(sql, ...params) {
    const rows = await all(sql, ...params);
    return rows[0] ?? undefined;
  }

  async function run(sql, ...params) {
    const statement = raw.prepare(sql);
    const bound = params.length ? statement.bind(...params.map(toD1Value)) : statement;
    return bound.run();
  }

  return {
    d1,
    raw,
    runtime: "miniflare-d1",
    async all(sql, ...params) {
      return all(sql, ...params);
    },
    async get(sql, ...params) {
      return get(sql, ...params);
    },
    async run(sql, ...params) {
      return run(sql, ...params);
    },
    async count(table) {
      const row = await get(`SELECT COUNT(*) AS count FROM ${table}`);
      return row?.count ?? 0;
    },
    async close() {
      await mf.dispose();
    },
  };
}

export async function useMiniflareDatabase(database) {
  globalThis.__SITES_D1_TEST_DATABASE__ = database.d1;
}

export function clearMiniflareDatabase() {
  delete globalThis.__SITES_D1_TEST_DATABASE__;
}

export async function withMiniflareDatabase(run, migrations = LEDGER_MIGRATIONS) {
  const database = await createMiniflareDatabase(migrations);
  useMiniflareDatabase(database);
  try {
    return await run(database);
  } finally {
    clearMiniflareDatabase();
    await database.close();
  }
}

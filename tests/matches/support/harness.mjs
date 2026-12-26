// Offline harness for the matches worker code.
//
// Everything here is local and deterministic:
//   * Vite's SSR module runner loads the real TypeScript modules (no copies).
//   * `node:sqlite` backs a minimal D1 shim exposed through the same
//     `__SITES_D1_TEST_DATABASE__` global that `db/index.ts` already supports.
//   * `fetch` is replaced with an in-process router, so no provider or Sites
//     request ever leaves the machine.
//
// The harness intentionally does not modify product behavior; it only provides
// the seams that the existing code already exposes for tests.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

export const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const SERVER_ONLY_STUB = path.join(
  ROOT,
  "tests/matches/support/server-only-stub.mjs",
);

const MODULE_IDS = {
  catalog: "/lib/matches/catalog.ts",
  normalize: "/lib/matches/normalize.ts",
  reconcile: "/lib/matches/reconcile.ts",
  ingest: "/lib/matches/ingest.server.ts",
  publicServer: "/lib/matches/public.server.ts",
  auth: "/lib/matches/auth.server.ts",
  sidecar: "/matches-sidecar/src/index.ts",
  apiRoute: "/app/api/matches/route.ts",
  ingestRoute: "/app/api/internal/matches-sidecar/ingest/route.ts",
  quota: "/lib/matches/quota.server.ts",
  quotaConfig: "/lib/matches/quota-config.ts",
  quotaContract: "/lib/matches/quota-contract.ts",
  catalogCache: "/lib/matches/catalog-cache.ts",
  drift: "/lib/matches/drift.server.ts",
  diagnostics: "/lib/matches/diagnostics.server.ts",
  quotaDashboard: "/lib/matches/quota-dashboard.server.ts",
  alertRules: "/lib/matches/alert-rules.ts",
  claimRoute: "/app/api/internal/matches-sidecar/quota/claim/route.ts",
};

// The baseline migrations every existing suite runs against. Kept as-is so the
// upgrade test can assert the exact historical set.
export const MIGRATIONS = [
  "drizzle/0000_lush_power_pack.sql",
  "drizzle/0001_news_system_v1.sql",
  "drizzle/0002_smiling_dreaming_celestial.sql",
  "drizzle/0003_competition_sync_state.sql",
];

// Historical ledger baseline through 0005. Kept as a separate constant so the
// upgrade tests can populate a pre-0006 database.
export const BASELINE_LEDGER_MIGRATIONS = [
  ...MIGRATIONS,
  "drizzle/0004_news_public_snapshot.sql",
  "drizzle/0005_match_quota_ledger.sql",
];

// Official migrations 0006 and 0007, in journal order.
export const NEWS_OBSERVATION_MIGRATION =
  "drizzle/0006_news_observations.sql";
export const PAYLOAD_DIGEST_MIGRATION =
  "drizzle/0007_fixture_sync_run_payload_digest.sql";

// Full official D1 chain through migration 0007.
export const LEDGER_MIGRATIONS = [
  ...BASELINE_LEDGER_MIGRATIONS,
  NEWS_OBSERVATION_MIGRATION,
  PAYLOAD_DIGEST_MIGRATION,
];

export async function startHarness(moduleNames = ["ingest", "publicServer"]) {
  const vite = await createServer({
    root: ROOT,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    // SSR module tests have no browser. Avoid parallel Vite clients scanning
    // the checkout and contending for the same optimizer cache and HMR port.
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null, hmr: false },
    resolve: {
      alias: [{ find: /^server-only$/, replacement: SERVER_ONLY_STUB }],
    },
  });

  const modules = {};
  try {
    for (const name of moduleNames) {
      const id = MODULE_IDS[name];
      if (!id) throw new Error(`unknown_harness_module:${name}`);
      modules[name] = await vite.ssrLoadModule(id);
    }
  } catch (error) {
    await vite.close();
    throw error;
  }

  return {
    modules,
    close: () => vite.close(),
  };
}

/* -------------------------------------------------------------------------- */
/* D1 shim over node:sqlite                                                   */
/* -------------------------------------------------------------------------- */

function toSqliteValue(value) {
  if (value === undefined) return null;
  if (value === true) return 1;
  if (value === false) return 0;
  return value;
}

function returnsRows(sql) {
  const trimmed = sql.trimStart().toUpperCase();
  return (
    trimmed.startsWith("SELECT") ||
    trimmed.startsWith("WITH") ||
    /\bRETURNING\b/.test(trimmed)
  );
}

// Supply the same synthetic UTC instant to SQLite as to the test routes.
// Only the clock source changes. The production SQL comparisons, triggers,
// constraint failures and rollback still execute on the database engine.
export function withSqlClock(sql, clock) {
  if (!clock) return sql;
  return sql.replaceAll("strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
    `strftime('%Y-%m-%dT%H:%M:%fZ', '${clock().toISOString()}')`);
}

function statement(sqlite, sql, bound, d1) {
  const prepared = sqlite.prepare(sql);
  const rowReturning = returnsRows(sql);
  async function runBeforeQuery() {
    if (typeof d1?.beforeQuery === "function") {
      await d1.beforeQuery(sql, bound);
    }
  }
  return {
    // Exposed so a test hook can target a specific statement in a batch.
    sql,
    bind(...values) {
      return statement(sqlite, sql, values.map(toSqliteValue), d1);
    },
    async all() {
      await runBeforeQuery();
      return { success: true, results: prepared.all(...bound), meta: {} };
    },
    async first(column) {
      await runBeforeQuery();
      const row = prepared.get(...bound);
      if (!row) return null;
      return column ? (row[column] ?? null) : row;
    },
    async run() {
      await runBeforeQuery();
      // D1 returns `results` for row-returning statements (SELECT and
      // INSERT/UPDATE ... RETURNING) even through `run()`. Mirror that so the
      // ledger's guarded statements are observable in battle order.
      if (rowReturning) {
        const rows = prepared.all(...bound);
        return {
          success: true,
          results: rows,
          meta: { changes: rows.length },
        };
      }
      const info = prepared.run(...bound);
      return {
        success: true,
        results: [],
        meta: { changes: info.changes, last_row_id: info.lastInsertRowid },
      };
    },
  };
}

export async function createTestDatabase(migrations = MIGRATIONS) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const migration of migrations) {
    const sql = await readFile(path.join(ROOT, migration), "utf8");
    for (const raw of sql.split("--> statement-breakpoint")) {
      const statementSql = raw.trim();
      if (statementSql) sqlite.exec(statementSql);
    }
  }

  const d1 = {
    // Test-only interleaving hooks. A caller that read its pre-state and then
    // calls `batch()` can be raced here: `beforeBatch` runs after that read and
    // before the batch opens its transaction, which is exactly the window a
    // second instance would use to take a lease over. `beforeStatement` runs
    // inside the transaction before each statement; returning `false` keeps
    // the hook installed to scan later statements, otherwise it fires once.
    beforeBatch: null,
    beforeStatement: null,
    beforeQuery: null,
    prepare(sql) {
      return statement(
        sqlite,
        withSqlClock(sql, d1.clock ?? globalThis.__SITES_MATCHES_TEST_CLOCK__),
        [],
        d1,
      );
    },
    // Real D1 batches are atomic; mirror that so partial ingest failures are
    // observable in the same way they would be in production.
    async batch(list) {
      if (typeof d1.beforeBatch === "function") {
        const hook = d1.beforeBatch;
        const keep = await hook(list);
        if (keep !== false) d1.beforeBatch = null;
      }
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const [index, item] of list.entries()) {
          if (typeof d1.beforeStatement === "function") {
            const hook = d1.beforeStatement;
            const clear = await hook(index, item);
            if (clear !== false) d1.beforeStatement = null;
          }
          results.push(await item.run());
        }
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
  };

  return {
    sqlite,
    d1,
    close() {
      sqlite.close();
    },
  };
}

export function useDatabase(d1) {
  globalThis.__SITES_D1_TEST_DATABASE__ = d1;
}

export function clearDatabase() {
  delete globalThis.__SITES_D1_TEST_DATABASE__;
}

export async function withDatabase(run, migrations = MIGRATIONS) {
  const database = await createTestDatabase(migrations);
  useDatabase(database.d1);
  try {
    return await run(database);
  } finally {
    clearDatabase();
    database.close();
  }
}

/* -------------------------------------------------------------------------- */
/* fetch mock                                                                 */
/* -------------------------------------------------------------------------- */

export function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function installFetchMock(handler) {
  const original = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (input, init = {}) => {
    const url = input instanceof URL
      ? input
      : new URL(typeof input === "string" ? input : input.url);
    const call = {
      url: url.toString(),
      hostname: url.hostname,
      pathname: url.pathname,
      searchParams: Object.fromEntries(url.searchParams),
      method: init.method ?? "GET",
      headers: init.headers ?? {},
      body: init.body ?? null,
    };
    calls.push(call);

    const result = await handler(url, init, call);
    if (result instanceof Response) return result;
    if (result && typeof result === "object" && ("status" in result || "body" in result)) {
      return jsonResponse(result.status ?? 200, "body" in result ? result.body : result);
    }
    return jsonResponse(200, result);
  };

  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Provider fixtures                                                          */
/* -------------------------------------------------------------------------- */

export function apiFootballLeagues(entries, { errors = [] } = {}) {
  return {
    get: "leagues",
    parameters: {},
    errors,
    results: entries.length,
    paging: { current: 1, total: 1 },
    response: entries,
  };
}

export function apiFootballSeason({ year, start, end, current = false }) {
  return { year, start, end, current };
}

export function apiFootballLeagueEntry({ leagueId, seasons }) {
  return {
    league: {
      id: leagueId,
      name: `League ${leagueId}`,
      type: "League",
      logo: "https://media.api-sports.io/football/leagues/39.png",
    },
    country: { name: "Test", code: "TT", flag: null },
    seasons,
  };
}

export function apiFootballTeam({ id, name, logo = null }) {
  return { id, name, logo };
}

export function apiFootballFixture({
  id,
  leagueId = 39,
  date,
  status = "NS",
  round = "Regular Season - 1",
  home,
  away,
}) {
  return {
    fixture: {
      id,
      referee: null,
      timezone: "UTC",
      date,
      timestamp: Math.floor(Date.parse(date) / 1_000),
      periods: { first: null, second: null },
      venue: { id: null, name: "Test Ground", city: "Test" },
      status: { long: status, short: status, elapsed: null },
    },
    league: {
      id: leagueId,
      name: `League ${leagueId}`,
      country: "Test",
      logo: null,
      flag: null,
      season: 2026,
      round,
      standings: true,
    },
    teams: { home, away },
    goals: { home: null, away: null },
    score: { halftime: { home: null, away: null }, fulltime: { home: null, away: null } },
  };
}

export function apiFootballFixtures(fixtures, { errors = [] } = {}) {
  return {
    get: "fixtures",
    parameters: {},
    errors,
    results: fixtures.length,
    paging: { current: 1, total: 1 },
    response: fixtures,
  };
}

export function apiFootballStatus({ used = 0, limit = 1000 } = {}) {
  return { response: { requests: { current: used, limit_day: limit } } };
}

export function footballDataTeam({ id, name, shortName = null, crest = null }) {
  return { id, name, shortName, crest };
}

export function footballDataMatch({
  id,
  utcDate,
  status = "SCHEDULED",
  stage = "REGULAR_SEASON",
  matchday = 1,
  home,
  away,
}) {
  return {
    id,
    utcDate,
    status,
    matchday,
    stage,
    group: null,
    homeTeam: home,
    awayTeam: away,
    score: { winner: null, duration: "REGULAR", fullTime: { home: null, away: null } },
    competition: { id: 2014, name: "Test Competition", code: "PL" },
  };
}

export function footballDataMatches(matches) {
  return { count: matches.length, filters: {}, competition: {}, matches };
}

export const SEASON_2026 = apiFootballSeason({
  year: 2026,
  start: "2026-08-01",
  end: "2027-05-31",
  current: true,
});

/* -------------------------------------------------------------------------- */
/* Sidecar runner                                                             */
/* -------------------------------------------------------------------------- */

export const TEST_ENV = {
  API_FOOTBALL_KEY: "test-api-football-key",
  FOOTBALL_DATA_KEY: "test-football-data-key",
  MATCHES_SIDECAR_TOKEN: "test-sidecar-token",
  SITES_INTERNAL_BASE_URL: "https://sites.test",
};

export function providerRouter(overrides = {}) {
  return (url) => {
    if (url.hostname === "v3.football.api-sports.io") {
      if (url.pathname === "/status") {
        return overrides.status
          ? overrides.status(url)
          : { body: apiFootballStatus() };
      }
      if (url.pathname === "/leagues") {
        return overrides.leagues
          ? overrides.leagues(url)
          : { body: apiFootballLeagues([]) };
      }
      if (url.pathname === "/fixtures") {
        return overrides.fixtures
          ? overrides.fixtures(url)
          : { body: apiFootballFixtures([]) };
      }
    }
    if (url.hostname === "api.football-data.org") {
      return overrides.footballData
        ? overrides.footballData(url)
        : { body: footballDataMatches([]) };
    }
    if (url.hostname === "sites.test" && url.pathname.endsWith("/quota/claim")) {
      return overrides.claim
        ? overrides.claim(url)
        : { status: 500, body: { error: "quota_store_unavailable" } };
    }
    if (url.hostname === "sites.test" && url.pathname.endsWith("/ingest")) {
      return overrides.ingest ? overrides.ingest(url) : { body: { ok: true } };
    }
    throw new Error(`unexpected_request:${url}`);
  };
}

/**
 * Wire the real claim and ingest routes into the fetch mock. Provider traffic
 * still comes from `overrides`; Sites traffic executes the actual route module
 * against the local D1 shim, so the pipeline test covers auth, policy
 * resolution, the ledger claim/settlement and the final atomic batch.
 */
export function governedRouter(harness, overrides = {}) {
  const provider = providerRouter(overrides);
  return async (url, init) => {
    if (url.hostname === "sites.test") {
      if (url.pathname.endsWith("/ingest") && overrides.ingest) {
        return overrides.ingest(url);
      }
      const request = new Request(url.toString(), {
        method: init.method ?? "GET",
        headers: init.headers,
        body: init.body ?? undefined,
      });
      if (url.pathname.endsWith("/quota/claim")) {
        return harness.modules.claimRoute.POST(request);
      }
      if (url.pathname.endsWith("/ingest")) {
        return harness.modules.ingestRoute.POST(request);
      }
    }
    return provider(url);
  };
}

export function fakeClock(start = new Date()) {
  let current = start instanceof Date ? start.getTime() : Date.parse(start);
  const sleeps = [];
  return {
    clock: () => new Date(current),
    async sleep(milliseconds) {
      sleeps.push(milliseconds);
      current += milliseconds;
    },
    advance(milliseconds) {
      current += milliseconds;
    },
    sleeps,
    today() {
      return new Date(current).toISOString().slice(0, 10);
    },
  };
}

export const GOVERNANCE_ENV = {
  MATCHES_QUOTA_GOVERNANCE: "enabled",
  MATCHES_QUOTA_CAP_SCHEDULE: "50",
  MATCHES_QUOTA_CAP_RETRY: "10",
  MATCHES_QUOTA_CAP_MANUAL: "10",
  MATCHES_QUOTA_SAFETY_BUFFER: "0",
  MATCHES_QUOTA_LIMIT: "1000",
};

/**
 * Apply deployment-like env values for one test and restore the previous ones.
 * The claim/ingest routes and the sidecar read their flags from the runtime env,
 * exactly like a real deployment.
 */
export async function withEnv(values, run) {
  const previous = new Map();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

export async function runSidecar(harness, options = {}) {
  const {
    env = {},
    now = new Date(),
    overrides = {},
    handler,
    requestIntervalMs,
    clock,
    sleep,
    purpose,
    subrequestLimit,
    catalogCache,
  } = options;
  const mock = installFetchMock(handler ?? providerRouter(overrides));
  const previousClock = globalThis.__SITES_MATCHES_TEST_CLOCK__;
  if (clock !== undefined) globalThis.__SITES_MATCHES_TEST_CLOCK__ = clock;
  try {
    const runOptions = {};
    if (requestIntervalMs !== undefined) runOptions.requestIntervalMs = requestIntervalMs;
    if (clock !== undefined) runOptions.clock = clock;
    if (sleep !== undefined) runOptions.sleep = sleep;
    if (purpose !== undefined) runOptions.purpose = purpose;
    if (subrequestLimit !== undefined) runOptions.subrequestLimit = subrequestLimit;
    if (catalogCache !== undefined) runOptions.catalogCache = catalogCache;
    const result = await harness.modules.sidecar.runScheduledMatchSync(
      { ...TEST_ENV, ...env },
      now,
      runOptions,
    );
    const ingestCall = mock.calls.find(
      (call) => call.method === "POST" && call.pathname.endsWith("/ingest"),
    );
    const payload = ingestCall?.body ? JSON.parse(ingestCall.body) : null;
    return { result, payload, calls: mock.calls };
  } finally {
    if (previousClock === undefined) delete globalThis.__SITES_MATCHES_TEST_CLOCK__;
    else globalThis.__SITES_MATCHES_TEST_CLOCK__ = previousClock;
    mock.restore();
  }
}

/* -------------------------------------------------------------------------- */
/* Ingest payload builders                                                    */
/* -------------------------------------------------------------------------- */

export function normalizedTeam({ providerId, name, logoUrl = null }) {
  return { providerId, name, logoUrl };
}

export function normalizedFixture({
  provider,
  providerFixtureId,
  competitionId,
  kickoffAt,
  status = "scheduled",
  round = null,
  home,
  away,
}) {
  return {
    provider,
    providerFixtureId,
    competitionId,
    kickoffAt,
    status,
    round,
    homeTeam: home,
    awayTeam: away,
  };
}

export function syncResult({
  competitionId,
  provider,
  fixtures = [],
  success = true,
  supported = true,
  errorClass,
}) {
  return { competitionId, provider, supported, success, fixtures, errorClass };
}

export function syncPayload({
  results,
  startedAt = "2026-08-17T00:00:00.000Z",
  completedAt = "2026-08-17T00:01:00.000Z",
  windowFrom = "2026-08-17",
  windowTo = "2026-09-28",
} = {}) {
  return {
    startedAt,
    completedAt,
    windowFrom,
    windowTo,
    requestCounts: { apiFootball: 1, footballData: 1 },
    results,
  };
}

/* -------------------------------------------------------------------------- */
/* Small DOM-free helpers                                                     */
/* -------------------------------------------------------------------------- */

export function findResult(payload, competitionId, provider) {
  return payload.results.find(
    (result) => result.competitionId === competitionId && result.provider === provider,
  );
}

export function countRows(sqlite, table) {
  return sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
}

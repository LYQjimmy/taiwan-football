// Phase 1A-6c — governed `/leagues` daily catalog cache (Cache API adapter).
//
// The cache is a best-effort daily cache: a same-day hit skips the billable
// `/leagues` request and settles the catalog claim with consumed = 0 (the
// debited unit is returned as unused_returned). It never caches a failure or
// an incomplete catalog, never serves stale/invalid data to mask a failure,
// and never bypasses the governed claim/budget/lease/day guards.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  GOVERNANCE_ENV,
  LEDGER_MIGRATIONS,
  TEST_ENV,
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballSeason,
  countRows,
  fakeClock,
  governedRouter,
  runSidecar,
  startHarness,
  withDatabase,
  withEnv,
} from "../support/harness.mjs";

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
    "catalogCache",
  ]);
  catalog = harness.modules.catalog;
});

after(async () => {
  await harness?.close();
});

function leagueIds() {
  const ids = new Set();
  for (const competition of catalog.COMPETITIONS) {
    for (const id of competition.apiFootballFixtureLeagueIds ?? [competition.apiFootballId]) {
      ids.add(id);
    }
  }
  return [...ids];
}

function seasonRange(year) {
  return apiFootballSeason({
    year,
    start: `${year}-07-01`,
    end: `${year + 1}-06-30`,
    current: true,
  });
}

function catalogBody({ overlapping = [], year, skip = [] } = {}) {
  const overlapSet = new Set(overlapping);
  const skipSet = new Set(skip);
  const entries = leagueIds()
    .filter((leagueId) => !skipSet.has(leagueId))
    .map((leagueId) => {
      if (overlapSet.has(leagueId)) {
        return apiFootballLeagueEntry({ leagueId, seasons: [seasonRange(year)] });
      }
      return apiFootballLeagueEntry({
        leagueId,
        seasons: [{
          year: year - 5,
          start: `${year - 5}-07-01`,
          end: `${year - 4}-06-30`,
          current: false,
        }],
      });
    });
  return apiFootballLeagues(entries);
}

function memoryStore() {
  const map = new Map();
  const store = {
    map,
    reads: 0,
    writes: 0,
    removes: 0,
    failRead: false,
    failWrite: false,
    async read(key) {
      store.reads += 1;
      if (store.failRead) throw new Error("cache_read_unavailable");
      return map.has(key) ? map.get(key) : null;
    },
    async write(key, value, ttlSeconds) {
      store.writes += 1;
      store.lastTtl = ttlSeconds;
      if (store.failWrite) throw new Error("cache_write_unavailable");
      map.set(key, value);
    },
    async remove(key) {
      store.removes += 1;
      map.delete(key);
    },
  };
  return store;
}

function noonOfToday() {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  return date;
}

async function runGoverned(database, {
  clock,
  store,
  overrides = {},
  sidecarEnv = {},
  limit,
} = {}) {
  const activeClock = clock ?? fakeClock(noonOfToday());
  const env = { ...TEST_ENV, MATCHES_SIDECAR_TOKEN: TEST_ENV.MATCHES_SIDECAR_TOKEN };
  return withEnv({ ...env, ...GOVERNANCE_ENV }, async () => {
    return runSidecar(harness, {
      env: { MATCHES_QUOTA_GOVERNANCE: "enabled", ...sidecarEnv },
      now: activeClock.clock(),
      handler: governedRouter(harness, overrides),
      clock: activeClock.clock,
      sleep: activeClock.sleep,
      requestIntervalMs: 0,
      ...(store === undefined ? {} : { catalogCache: store }),
      ...(limit === undefined ? {} : { subrequestLimit: limit }),
    });
  });
}

function callsTo(calls, hostname, pathname) {
  return calls.filter(
    (call) => call.hostname === hostname && call.pathname === pathname,
  );
}

function ledgerRow(database, day) {
  return database.sqlite
    .prepare("SELECT * FROM quota_ledger WHERE provider = 'api_football' AND quota_day = ?")
    .get(day);
}

/* -------------------------------------------------------------------------- */
/* Pure cache adapter checks                                                  */
/* -------------------------------------------------------------------------- */

test("CACHE-01: the pure adapter pins expiry, day and body digest", async () => {
  const mod = harness.modules.catalogCache;
  const now = new Date("2026-08-17T12:00:00.000Z");
  const body = { response: [{ league: { id: 39 } }] };
  const store = memoryStore();

  assert.equal(await mod.writeCatalogCache(store, body, now), true);
  assert.equal(store.map.size, 1);
  const raw = store.map.get(mod.CATALOG_CACHE_KEY);
  const stored = JSON.parse(raw);
  assert.equal(stored.version, "catalog-cache-v1");
  assert.equal(stored.quotaDay, "2026-08-17");
  assert.equal(stored.expiresAt, "2026-08-17T23:59:59.999Z");
  assert.equal(store.lastTtl, 43_200);

  const hit = await mod.readCatalogCache(store, now);
  assert.equal(hit.status, "hit");
  assert.deepEqual(hit.body, body);

  // End of the UTC day: expired.
  assert.equal(
    (await mod.readCatalogCache(store, new Date("2026-08-17T23:59:59.999Z"))).status,
    "invalid",
  );

  // Same clock, next UTC day: wrong day even if not past an old expiry.
  const nextDay = await mod.readCatalogCache(store, new Date("2026-08-18T00:00:00.000Z"));
  assert.equal(nextDay.status, "invalid");
  assert.equal(nextDay.reason, "wrong_day");

  // Tampered body breaks the digest.
  store.map.set(
    mod.CATALOG_CACHE_KEY,
    JSON.stringify({ ...stored, body: { ...body, response: [] } }),
  );
  const tampered = await mod.readCatalogCache(store, now);
  assert.equal(tampered.status, "invalid");
  assert.equal(tampered.reason, "digest_mismatch");

  // Malformed, wrong version and future-dated entries are all invalid.
  store.map.set(mod.CATALOG_CACHE_KEY, "{not json");
  assert.equal((await mod.readCatalogCache(store, now)).reason, "malformed_json");
  store.map.set(
    mod.CATALOG_CACHE_KEY,
    JSON.stringify({ ...stored, version: "catalog-cache-v0" }),
  );
  assert.equal((await mod.readCatalogCache(store, now)).reason, "version_mismatch");
  store.map.set(
    mod.CATALOG_CACHE_KEY,
    JSON.stringify({ ...stored, fetchedAt: "2026-08-17T12:00:01.000Z" }),
  );
  assert.equal((await mod.readCatalogCache(store, now)).reason, "future_entry");

  // Only structurally valid catalogs are written, and write failures are
  // best-effort (false, never a throw).
  const writesBefore = store.writes;
  assert.equal(await mod.writeCatalogCache(store, { response: "no" }, now), false);
  assert.equal(store.writes, writesBefore);
  store.failWrite = true;
  assert.equal(await mod.writeCatalogCache(store, body, now), false);
  store.failRead = true;
  assert.equal((await mod.readCatalogCache(store, now)).status, "miss");
});

/* -------------------------------------------------------------------------- */
/* Governed pipeline integration                                             */
/* -------------------------------------------------------------------------- */

test("CACHE-02: a same-day hit skips /leagues and returns the catalog unit as unused", async () => {
  await withDatabase(async (database) => {
    const now = noonOfToday();
    const year = now.getUTCFullYear();
    const clock = fakeClock(now);
    const store = memoryStore();
    let leaguesCalls = 0;
    const overrides = {
      leagues: () => {
        leaguesCalls += 1;
        return { body: catalogBody({ overlapping: [39], year }) };
      },
      fixtures: () => ({ body: apiFootballFixtures([]) }),
    };

    const first = await runGoverned(database, { clock, store, overrides });
    assert.equal(first.result.ok, true);
    assert.equal(first.result.status, "succeeded");
    assert.equal(first.result.catalogCache, "miss");
    assert.equal(first.result.catalogRequestsSaved, 0);
    assert.equal(first.result.apiFootballRequests, 2);
    assert.equal(leaguesCalls, 1);
    assert.equal(store.writes, 1);
    const day = now.toISOString().slice(0, 10);
    assert.equal(ledgerRow(database, day).used, 2);

    // Second run on the same UTC day: cached catalog, one fixture call only.
    clock.advance(60 * 60 * 1_000);
    const second = await runGoverned(database, { clock, store, overrides });
    assert.equal(second.result.ok, true);
    assert.equal(second.result.status, "succeeded");
    assert.equal(second.result.catalogCache, "hit");
    assert.equal(second.result.catalogRequestsSaved, 1);
    assert.equal(second.result.apiFootballRequests, 1);
    assert.equal(leaguesCalls, 1, "no second /leagues request on a cache hit");
    const catalogEnvelope = second.payload.quota.find((entry) => !entry.planDigest);
    const fixturesEnvelope = second.payload.quota.find((entry) => entry.planDigest);
    assert.equal(catalogEnvelope.consumed, 0, "cache hit consumes no catalog unit");
    assert.equal(fixturesEnvelope.consumed, 1);

    // The claim still pairs both phases and settles cleanly.
    assert.equal(
      database.sqlite.prepare("SELECT COUNT(*) AS c FROM quota_reservations WHERE state = 'settled'").get().c,
      4,
    );
    const ledger = ledgerRow(database, day);
    assert.equal(ledger.reserved, 0);
    assert.equal(ledger.used, 3, "2 from run 1 + 1 fixture from run 2");
    assert.equal(ledger.unused_returned, 1);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 2);
    const digests = database.sqlite
      .prepare("SELECT payload_digest FROM fixture_sync_runs")
      .all();
    assert.ok(digests.every((row) => typeof row.payload_digest === "string"));
  }, LEDGER_MIGRATIONS);
});

test("CACHE-03: four rounds on one day fetch the catalog once and save three requests", async () => {
  await withDatabase(async (database) => {
    const base = noonOfToday();
    const year = base.getUTCFullYear();
    const clock = fakeClock(base);
    const store = memoryStore();
    let leaguesCalls = 0;
    const overrides = {
      leagues: () => {
        leaguesCalls += 1;
        return { body: catalogBody({ overlapping: [39], year }) };
      },
      fixtures: () => ({ body: apiFootballFixtures([]) }),
    };
    const results = [];
    for (let round = 0; round < 4; round += 1) {
      if (round > 0) clock.advance(3 * 60 * 60 * 1_000);
      const outcome = await runGoverned(database, { clock, store, overrides });
      assert.equal(outcome.result.ok, true);
      results.push(outcome.result);
    }
    assert.equal(leaguesCalls, 1);
    assert.equal(
      results.filter((result) => result.catalogCache === "hit").length,
      3,
    );
    assert.equal(
      results.reduce((total, result) => total + result.catalogRequestsSaved, 0),
      3,
    );
    // Cold cost would be 4 × (1 + 1) = 8 provider calls for one league; the
    // cache makes it 1 catalog + 4 fixtures = 5 (the 77 vs 80 shape at scale).
    assert.equal(
      results.reduce((total, result) => total + result.apiFootballRequests, 0),
      5,
    );
    const day = base.toISOString().slice(0, 10);
    const ledger = ledgerRow(database, day);
    assert.equal(ledger.used, 5);
    assert.equal(ledger.unused_returned, 3);
    assert.equal(ledger.reserved, 0);
  }, LEDGER_MIGRATIONS);
});

test("CACHE-04: a cache entry expires at the UTC day boundary and is refetched, never served stale", async () => {
  await withDatabase(async (database) => {
    const base = noonOfToday();
    const year = base.getUTCFullYear();
    const clock = fakeClock(base);
    const store = memoryStore();
    let leaguesCalls = 0;
    const overrides = {
      leagues: () => {
        leaguesCalls += 1;
        return { body: catalogBody({ overlapping: [39], year }) };
      },
      fixtures: () => ({ body: apiFootballFixtures([]) }),
    };
    const first = await runGoverned(database, { clock, store, overrides });
    assert.equal(first.result.catalogCache, "miss");
    assert.equal(store.map.size, 1);

    // Cross 00:00 UTC: the previous day's entry is wrong_day.
    const next = new Date(base);
    next.setUTCDate(next.getUTCDate() + 1);
    next.setUTCHours(0, 10, 0, 0);
    clock.advance(next.getTime() - clock.clock().getTime());
    const second = await runGoverned(database, { clock, store, overrides });
    assert.equal(second.result.ok, true);
    assert.equal(second.result.catalogCache, "invalid");
    assert.equal(second.result.catalogRequestsSaved, 0);
    assert.equal(leaguesCalls, 2, "a new day refetches the catalog");
    assert.equal(store.removes, 1);
    assert.equal(store.writes, 2);
    assert.equal(
      JSON.parse(store.map.values().next().value).quotaDay,
      next.toISOString().slice(0, 10),
    );
    // The catalog was actually billable on the new day.
    const ledger = ledgerRow(database, next.toISOString().slice(0, 10));
    assert.equal(ledger.used, 2);
    assert.equal(ledger.unused_returned, 0);
  }, LEDGER_MIGRATIONS);
});

test("CACHE-05: an invalid entry is not served and a failing catalog still fails the run", async () => {
  await withDatabase(async (database) => {
    const base = noonOfToday();
    const year = base.getUTCFullYear();
    const clock = fakeClock(base);
    const store = memoryStore();
    const good = {
      leagues: () => ({ body: catalogBody({ overlapping: [39], year }) }),
      fixtures: () => ({ body: apiFootballFixtures([]) }),
    };
    const warm = await runGoverned(database, { clock, store, overrides: good });
    assert.equal(warm.result.catalogCache, "miss");

    // Tamper with the cached body: the integrity check rejects it.
    const key = harness.modules.catalogCache.CATALOG_CACHE_KEY;
    const stored = JSON.parse(store.map.get(key));
    stored.body = { response: [] };
    store.map.set(key, JSON.stringify(stored));

    let leaguesCalls = 0;
    const failing = await runGoverned(database, {
      clock,
      store,
      overrides: {
        leagues: () => {
          leaguesCalls += 1;
          return { status: 503, body: { errors: { requests: "unavailable" } } };
        },
        fixtures: () => ({ body: apiFootballFixtures([]) }),
      },
    });
    assert.equal(leaguesCalls, 1, "tampered entry is a miss, so the fetch happens");
    assert.equal(failing.result.ok, true, "the failed evidence is still recorded");
    assert.equal(failing.result.status, "failed");
    assert.equal(failing.result.reason, "catalog_unavailable");
    assert.equal(failing.result.catalogCache, "invalid");
    assert.equal(
      callsTo(failing.calls, "v3.football.api-sports.io", "/fixtures").length,
      0,
      "a failed catalog is never masked by cache data",
    );
    assert.equal(store.removes, 1);
    assert.equal(store.writes, 1, "the failed fetch is not cached");
    const result = failing.result;
    assert.ok(result.tags.includes("catalog_unavailable"));
  }, LEDGER_MIGRATIONS);
});

test("CACHE-06: cache failures are best-effort and never fail a run", async () => {
  await withDatabase(async (database) => {
    const base = noonOfToday();
    const year = base.getUTCFullYear();
    const clock = fakeClock(base);
    const store = memoryStore();
    store.failRead = true;
    store.failWrite = true;
    let leaguesCalls = 0;
    const { result } = await runGoverned(database, {
      clock,
      store,
      overrides: {
        leagues: () => {
          leaguesCalls += 1;
          return { body: catalogBody({ overlapping: [39], year }) };
        },
        fixtures: () => ({ body: apiFootballFixtures([]) }),
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, "succeeded");
    assert.equal(result.catalogCache, "miss");
    assert.equal(leaguesCalls, 1);
    assert.equal(store.map.size, 0);

    // Explicit null disables the cache entirely (no adapter use).
    const readsBefore = store.reads;
    const writesBefore = store.writes;
    const disabled = await runGoverned(database, {
      clock,
      store: null,
      overrides: {
        leagues: () => ({ body: catalogBody({ overlapping: [39], year }) }),
        fixtures: () => ({ body: apiFootballFixtures([]) }),
      },
    });
    assert.equal(disabled.result.ok, true);
    assert.equal(disabled.result.catalogCache, "disabled");
    assert.equal(disabled.result.catalogRequestsSaved, 0);
    assert.equal(store.reads, readsBefore);
    assert.equal(store.writes, writesBefore);
  }, LEDGER_MIGRATIONS);
});

test("CACHE-07: a failed or incomplete catalog is never cached", async () => {
  await withDatabase(async (database) => {
    const base = noonOfToday();
    const year = base.getUTCFullYear();
    const clock = fakeClock(base);
    const store = memoryStore();

    const failed = await runGoverned(database, {
      clock,
      store,
      overrides: {
        leagues: () => ({ status: 500, body: { errors: { server: "down" } } }),
      },
    });
    assert.equal(failed.result.reason, "catalog_unavailable");
    assert.equal(store.writes, 0);
    assert.equal(store.map.size, 0);

    // A catalog missing a required league's parsable season is incomplete.
    const incomplete = await runGoverned(database, {
      clock,
      store,
      overrides: {
        leagues: () => ({ body: catalogBody({ year, skip: [39] }) }),
      },
    });
    assert.equal(incomplete.result.reason, "catalog_incomplete");
    assert.equal(store.writes, 0);
    assert.equal(store.map.size, 0);
  }, LEDGER_MIGRATIONS);
});

test("CACHE-08: a cache hit does not bypass the governed claim, lease or budget guards", async () => {
  await withDatabase(async (database) => {
    const base = noonOfToday();
    const year = base.getUTCFullYear();
    const clock = fakeClock(base);
    const store = memoryStore();
    const overrides = {
      leagues: () => ({ body: catalogBody({ overlapping: [39, 140], year }) }),
      fixtures: () => ({ body: apiFootballFixtures([]) }),
    };
    // Warm the cache on a clean run (limit default 50): catalog + 2 fixtures.
    const warm = await runGoverned(database, { clock, store, overrides });
    assert.equal(warm.result.catalogCache, "miss");
    assert.equal(warm.result.apiFootballRequests, 3);

    // Same day, tight budget: status (1) + claim A (1) leave room for neither
    // the two required fixture seasons nor claim B. The governed guard stops
    // before claim B and the run settles the catalog unit as unused, because
    // the cache hit made no billable catalog request.
    clock.advance(60 * 60 * 1_000);
    const tight = await runGoverned(database, {
      clock,
      store,
      overrides: {
        leagues: () => {
          throw new Error("cached catalog must not be refetched");
        },
        fixtures: () => ({ body: apiFootballFixtures([]) }),
      },
      limit: 5,
    });
    assert.equal(tight.result.ok, true);
    assert.equal(tight.result.catalogCache, "hit");
    assert.equal(tight.result.reason, "subrequest_budget_exhausted");
    assert.equal(
      callsTo(tight.calls, "v3.football.api-sports.io", "/fixtures").length,
      0,
    );
    assert.equal(tight.payload.quota.length, 1, "no claim B was made");
    assert.equal(tight.payload.quota[0].consumed, 0);
    const day = base.toISOString().slice(0, 10);
    const ledger = ledgerRow(database, day);
    assert.equal(ledger.reserved, 0, "no leaked reservation on the guarded stop");
    assert.equal(ledger.used, 3, "only the warm run's catalog+2 fixtures were consumed");
    assert.equal(ledger.unused_returned, 1, "the hit's catalog unit was returned");
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 2);
  }, LEDGER_MIGRATIONS);
});

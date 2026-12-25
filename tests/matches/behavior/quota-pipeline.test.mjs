// Phase 1A-6b-2 — governed sidecar + Ingest pipeline (Mode A only).
//
// These checks run the real sidecar bundle, the real claim API and the real
// ingest route against the local D1 shim. `fetch` is a deterministic router:
// provider traffic is mocked, Sites traffic executes the route modules. The
// fake clock makes pacing/day-boundary checks observable without waiting.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  GOVERNANCE_ENV,
  LEDGER_MIGRATIONS,
  TEST_ENV,
  apiFootballFixture,
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballSeason,
  apiFootballStatus,
  apiFootballTeam,
  countRows,
  fakeClock,
  footballDataMatch,
  footballDataMatches,
  footballDataTeam,
  governedRouter,
  jsonResponse,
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
  ]);
  catalog = harness.modules.catalog;
});

after(async () => {
  await harness?.close();
});

const ROUTE_ENV = { MATCHES_SIDECAR_TOKEN: TEST_ENV.MATCHES_SIDECAR_TOKEN };

function leagueIds() {
  const ids = new Set();
  for (const competition of catalog.COMPETITIONS) {
    for (const id of competition.apiFootballFixtureLeagueIds ?? [competition.apiFootballId]) {
      ids.add(id);
    }
  }
  return [...ids];
}

function currentYear() {
  return new Date().getUTCFullYear();
}

function apiFootballSeasonRange(year, { current = false } = {}) {
  return apiFootballSeason({
    year,
    start: `${year}-07-01`,
    end: `${year + 1}-06-30`,
    current,
  });
}

function disjointSeason(year = currentYear()) {
  return apiFootballSeason({
    year: year - 5,
    start: `${year - 5}-07-01`,
    end: `${year - 4}-06-30`,
    current: false,
  });
}

/**
 * Build a whole catalog. `overlapping` selects league ids with a season that
 * intersects the run window; every other league gets a clearly disjoint one.
 * `double` supplies two consecutive seasons per league (the double-season
 * assumption), which only overlap when the run window sits across 30 June.
 */
function catalogResponse({
  overlapping = [],
  year = currentYear(),
  skip = [],
  malformed = [],
  double = false,
} = {}) {
  const overlapSet = new Set(overlapping);
  const skipSet = new Set(skip);
  const malformedSet = new Set(malformed);
  return apiFootballLeagues(
    leagueIds()
      .filter((leagueId) => !skipSet.has(leagueId))
      .map((leagueId) => {
        if (malformedSet.has(leagueId)) {
          return apiFootballLeagueEntry({
            leagueId,
            seasons: [{
              year,
              start: "not-a-date",
              end: `${year + 1}-06-30`,
              current: false,
            }],
          });
        }
        if (double) {
          return apiFootballLeagueEntry({
            leagueId,
            seasons: [apiFootballSeasonRange(year - 1), apiFootballSeasonRange(year)],
          });
        }
        return apiFootballLeagueEntry({
          leagueId,
          seasons: overlapSet.has(leagueId)
            ? [apiFootballSeasonRange(year, { current: true })]
            : [disjointSeason(year)],
        });
      }),
  );
}

/** Run one governed sidecar against the real claim/ingest routes. */
async function runPipeline(database, options = {}) {
  const {
    governanceEnv = {},
    sidecarEnv = {},
    overrides = {},
    clock = fakeClock(new Date()),
    now,
    limit,
    requestIntervalMs,
  } = options;
  return withEnv({ ...ROUTE_ENV, ...GOVERNANCE_ENV, ...governanceEnv }, async () => {
    const result = await runSidecar(harness, {
      env: { MATCHES_QUOTA_GOVERNANCE: "enabled", ...sidecarEnv },
      now: now ?? clock.clock(),
      handler: governedRouter(harness, overrides),
      clock: clock.clock,
      sleep: clock.sleep,
      ...(limit === undefined ? {} : { subrequestLimit: limit }),
      ...(requestIntervalMs === undefined ? {} : { requestIntervalMs }),
    });
    return { ...result, clock };
  });
}

function callsTo(calls, hostname, pathname) {
  return calls.filter(
    (call) => call.hostname === hostname && call.pathname === pathname,
  );
}

function claimCalls(calls) {
  return calls.filter((call) => call.pathname.endsWith("/quota/claim"));
}

function fixtureCalls(calls) {
  return callsTo(calls, "v3.football.api-sports.io", "/fixtures");
}

function footballDataCalls(calls) {
  return calls.filter((call) => call.hostname === "api.football-data.org");
}

function ledgerRow(database, day) {
  return database.sqlite
    .prepare("SELECT * FROM quota_ledger WHERE provider = 'api_football' AND quota_day = ?")
    .get(day);
}

function seedLedger(database, day, { limit = 1000, used = 0 } = {}) {
  database.sqlite
    .prepare(`
      INSERT INTO quota_ledger (
        provider, quota_day, enforcement, limit_total, used, used_schedule,
        observation_source, updated_at
      ) VALUES ('api_football', ?, 'daily', ?, ?, ?, 'config', ?)
    `)
    .run(day, limit, used, used, new Date().toISOString());
}

function competitionState(database, competitionId) {
  return database.sqlite
    .prepare("SELECT * FROM competition_sync_state WHERE competition_id = ?")
    .get(competitionId);
}

/* -------------------------------------------------------------------------- */
/* Q-36..Q-39, Q-42..Q-45, Q-47..Q-50, Q-65..Q-67                              */
/* -------------------------------------------------------------------------- */

test("Q-36: /status unreachable with no same-day row fails closed before /leagues", async () => {
  await withDatabase(async (database) => {
    const { result, calls } = await runPipeline(database, {
      governanceEnv: { MATCHES_QUOTA_LIMIT: "" },
      overrides: {
        status: () => {
          throw new Error("status_unreachable");
        },
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "quota_unknown");
    assert.equal(callsTo(calls, "v3.football.api-sports.io", "/leagues").length, 0);
    assert.equal(fixtureCalls(calls).length, 0);
    assert.equal(ledgerRow(database, result.windowFrom).limit_total, null);
  }, LEDGER_MIGRATIONS);
});

test("Q-37: /status unreachable with a same-day row proceeds and tags the run", async () => {
  await withDatabase(async (database) => {
    const clock = fakeClock(new Date());
    seedLedger(database, clock.today(), { limit: 1000 });
    const { result, payload, calls } = await runPipeline(database, {
      governanceEnv: { MATCHES_QUOTA_LIMIT: "" },
      overrides: {
        status: () => {
          throw new Error("status_unreachable");
        },
        // Keep the catalog complete so this check isolates the degraded
        // `/status` path from a genuinely incomplete catalog.
        leagues: () => ({ body: catalogResponse() }),
      },
      clock,
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, "succeeded");
    assert.ok(result.tags.includes("quota_observation_degraded"));
    assert.ok(payload.tags.includes("quota_observation_degraded"));
    assert.equal(claimCalls(calls).length, 1);
    assert.equal(ledgerRow(database, clock.today()).used, 1);
  }, LEDGER_MIGRATIONS);
});

test("Q-38/Q-48/Q-49: a denied claim B sends no fixture call and leaves the required state failed", async () => {
  await withDatabase(async (database) => {
    const { result, payload, calls } = await runPipeline(database, {
      governanceEnv: { MATCHES_QUOTA_CAP_SCHEDULE: "1" },
      overrides: { leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }) },
    });

    assert.equal(result.ok, true);
    assert.equal(result.reason, "cap_exceeded");
    assert.equal(fixtureCalls(calls).length, 0, "claim B denial must suppress every fixture call");
    assert.equal(claimCalls(calls).length, 2);

    // Catalog envelope A was settled consumed = 1; no fixtures envelope exists.
    assert.equal(payload.quota.length, 1);
    assert.equal(payload.quota[0].consumed, 1);
    const planItem = payload.results.find(
      (entry) => entry.competitionId === "cmp_premier_league" && entry.provider === "api_football",
    );
    assert.equal(planItem.success, false);
    assert.equal(planItem.errorClass, "cap_exceeded");

    const state = competitionState(database, "cmp_premier_league");
    assert.notEqual(state.status, "succeeded");
    assert.equal(state.last_succeeded_at, null);
    assert.ok(state.last_attempted_at);

    const run = database.sqlite
      .prepare("SELECT status FROM fixture_sync_runs WHERE run_id = ?")
      .get(payload.runId);
    assert.notEqual(run.status, "succeeded");

    const ledger = ledgerRow(database, result.windowFrom);
    assert.equal(ledger.used, 1);
    assert.equal(ledger.reserved, 0);
  }, LEDGER_MIGRATIONS);
});

test("Q-39: a double-season plan with only 20 units left is denied before any fixture call", async () => {
  await withDatabase(async (database) => {
    const clock = fakeClock(new Date());
    const { result, payload, calls } = await runPipeline(database, {
      now: new Date("2027-06-20T00:00:00.000Z"),
      overrides: {
        status: () => ({ body: apiFootballStatus({ used: 980, limit: 1000 }) }),
        leagues: () => ({ body: catalogResponse({ double: true, year: 2027 }) }),
      },
      clock,
    });

    assert.equal(result.ok, true);
    assert.equal(result.reason, "quota_denied");
    assert.equal(fixtureCalls(calls).length, 0);
    assert.equal(claimCalls(calls).length, 2);
    assert.equal(payload.quota.length, 1);
    assert.equal(payload.quota[0].consumed, 1);
    const plannedFailures = payload.results.filter(
      (entry) => entry.provider === "api_football" && entry.success === false,
    );
    assert.ok(plannedFailures.length >= 19);
    assert.ok(plannedFailures.every((entry) => entry.errorClass === "quota_denied"));
    assert.equal(ledgerRow(database, clock.today()).used, 1);
  }, LEDGER_MIGRATIONS);
});

test("Q-42: the subrequest guard refuses the next step instead of overflowing the cap", async () => {
  await withDatabase(async (database) => {
    const { result, calls } = await runPipeline(database, {
      limit: 5,
      overrides: { leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }) },
    });
    assert.equal(result.ok, true);
    assert.equal(result.reason, "subrequest_budget_exhausted");
    assert.equal(fixtureCalls(calls).length, 0);
    assert.ok(calls.length <= 5, `at most 5 subrequests, saw ${calls.length}`);
    assert.ok(result.tags.includes("subrequest_budget_exhausted"));
  }, LEDGER_MIGRATIONS);
});

test("Q-43: fixture calls are paced at least 7 s apart", async () => {
  await withDatabase(async (database) => {
    const clock = fakeClock(new Date());
    const { calls } = await runPipeline(database, {
      clock,
      requestIntervalMs: 7000,
      overrides: { leagues: () => ({ body: catalogResponse({ overlapping: [39, 140, 78] }) }) },
    });
    assert.equal(fixtureCalls(calls).length, 3);
    const pacing = clock.sleeps.filter((milliseconds) => milliseconds > 0);
    assert.ok(pacing.length >= 2);
    assert.ok(pacing.every((milliseconds) => milliseconds >= 7000));
  }, LEDGER_MIGRATIONS);
});

test("Q-44: a per-minute header at one remaining waits for the next window", async () => {
  await withDatabase(async (database) => {
    const clock = fakeClock(new Date());
    let fixtures = 0;
    const calledAt = [];
    const { calls } = await runPipeline(database, {
      clock,
      requestIntervalMs: 7000,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39, 140] }) }),
        fixtures: () => {
          fixtures += 1;
          calledAt.push(clock.clock().getTime());
          if (fixtures === 1) {
            clock.advance(5_000);
            return new Response(JSON.stringify(apiFootballFixtures([])), {
              status: 200,
              headers: {
                "content-type": "application/json",
                "X-RateLimit-Limit": "10",
                "X-RateLimit-Remaining": "1",
              },
            });
          }
          return { body: apiFootballFixtures([]) };
        },
      },
    });
    assert.equal(fixtureCalls(calls).length, 2);
    assert.equal(calledAt.length, 2);
    // The minute window resets on the UTC minute boundary, so the wait can be
    // anywhere from 250 ms to ~60 s depending on where the first call landed.
    assert.ok(
      Math.floor(calledAt[0] / 60_000) < Math.floor(calledAt[1] / 60_000),
      `expected the second call in a new minute window, at=${calledAt.join(",")}`,
    );
    assert.ok(calledAt[1] - calledAt[0] >= 7000);
    assert.ok(
      clock.sleeps.some((milliseconds) => milliseconds >= 250),
      `expected a cooldown wait, sleeps=${clock.sleeps.join(",")}`,
    );
  }, LEDGER_MIGRATIONS);
});

test("Q-45: the football-data-only path makes no claim and posts no quota envelope", async () => {
  await withDatabase(async (database) => {
    const { result, payload, calls } = await runPipeline(database, {
      sidecarEnv: { API_FOOTBALL_KEY: "" },
    });
    assert.equal(result.ok, true);
    // Without API-Football the run does not cover those competitions, so the
    // baseline summary is `partial`; it is not a failed run.
    assert.equal(result.status, "partial");
    assert.equal(claimCalls(calls).length, 0);
    assert.equal(callsTo(calls, "v3.football.api-sports.io", "/status").length, 0);
    assert.equal(footballDataCalls(calls).length, 6);
    assert.equal(payload.quota, undefined);
    assert.equal(payload.requestCounts.apiFootball, 0);
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);
  }, LEDGER_MIGRATIONS);
});

test("Q-47: football-data's six parallel calls are never retried into a seventh", async () => {
  await withDatabase(async (database) => {
    const { result, calls } = await runPipeline(database, {
      sidecarEnv: { API_FOOTBALL_KEY: "" },
      overrides: {
        footballData: (url) => {
          if (url.pathname.includes("/PL/")) {
            return jsonResponse(500, { message: "provider_error" });
          }
          return {
            body: footballDataMatches([
              footballDataMatch({
                id: 9100,
                utcDate: "2027-01-01T15:00:00.000Z",
                home: footballDataTeam({ id: 1, name: "Home FC" }),
                away: footballDataTeam({ id: 2, name: "Away FC" }),
              }),
            ]),
          };
        },
      },
    });
    assert.equal(result.ok, true);
    assert.equal(footballDataCalls(calls).length, 6);
    assert.equal(result.footballDataRequests, 6);
  }, LEDGER_MIGRATIONS);
});

test("Q-50: a 429 stops the run, marks the remaining items and is not retried", async () => {
  await withDatabase(async (database) => {
    const fixtures = ["39", "140", "78"];
    let index = 0;
    const { result, payload, calls } = await runPipeline(database, {
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39, 140, 78] }) }),
        fixtures: () => {
          const league = fixtures[index];
          index += 1;
          if (league === "140") return jsonResponse(429, { message: "rate limited" });
          return { body: apiFootballFixtures([]) };
        },
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.reason, "quota_rate_limited");
    assert.equal(fixtureCalls(calls).length, 2, "the third fixture and any retry must not be sent");
    assert.ok(result.tags.includes("quota_rate_limited"));

    const fixturesEnvelope = payload.quota.find((envelope) => envelope.planDigest);
    assert.equal(fixturesEnvelope.consumed, 2);
    assert.deepEqual(
      fixturesEnvelope.reportedItems.map((item) => item.leagueId),
      [39, 140],
    );
    const failed = payload.results.filter(
      (entry) => entry.provider === "api_football" && entry.competitionId === "cmp_bundesliga",
    );
    assert.ok(failed.some((entry) => entry.errorClass === "quota_rate_limited"));
  }, LEDGER_MIGRATIONS);
});

test("Q-65: a valid disjoint season is excluded and reported as no_required_seasons", async () => {
  await withDatabase(async (database) => {
    const { result, payload, calls } = await runPipeline(database, {
      overrides: { leagues: () => ({ body: catalogResponse() }) },
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, "succeeded");
    assert.equal(fixtureCalls(calls).length, 0);
    assert.equal(claimCalls(calls).length, 1, "no claim B for an empty plan");
    const apiResults = payload.results.filter((entry) => entry.provider === "api_football");
    assert.ok(apiResults.length > 0);
    assert.ok(apiResults.every((entry) => entry.success === true));
    assert.ok(apiResults.every((entry) => entry.errorClass === "no_required_seasons"));
    assert.equal(
      competitionState(database, "cmp_premier_league").last_attempt_status,
      "succeeded",
    );
  }, LEDGER_MIGRATIONS);
});

test("Q-66: a catalog without a parsable season is catalog_incomplete, never zero overlap", async () => {
  await withDatabase(async (database) => {
    const { result, payload, calls } = await runPipeline(database, {
      overrides: { leagues: () => ({ body: catalogResponse({ skip: [39] }) }) },
    });
    assert.equal(result.ok, true);
    assert.equal(result.reason, "catalog_incomplete");
    assert.equal(fixtureCalls(calls).length, 0);
    assert.equal(claimCalls(calls).length, 1);
    assert.ok(result.tags.includes("catalog_incomplete"));
    assert.equal(payload.quota.length, 1);
    assert.equal(payload.quota[0].consumed, 1);
    assert.notEqual(
      competitionState(database, "cmp_premier_league").last_attempt_status,
      "succeeded",
    );
  }, LEDGER_MIGRATIONS);
});

test("Q-67: an empty required plan is a legal success with no claim B and no fixture call", async () => {
  await withDatabase(async (database) => {
    const { result, payload, calls } = await runPipeline(database, {
      overrides: { leagues: () => ({ body: catalogResponse() }) },
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, "succeeded");
    assert.ok(result.tags.includes("no_required_seasons"));
    assert.equal(fixtureCalls(calls).length, 0);
    assert.equal(claimCalls(calls).length, 1);
    assert.equal(payload.quota.length, 1);
    const run = database.sqlite
      .prepare("SELECT status FROM fixture_sync_runs WHERE run_id = ?")
      .get(payload.runId);
    assert.equal(run.status, "succeeded");
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* G-01..G-07                                                                  */
/* -------------------------------------------------------------------------- */

test("G-01/G-07: a failure in the final batch rolls back run, state and settlement together", async () => {
  await withDatabase(async (database) => {
    const governance = harness.modules.quotaConfig.resolveQuotaGovernanceSettings(GOVERNANCE_ENV);
    const policy = harness.modules.quota.resolveQuotaPolicy({
      provider: "api_football",
      limitTotal: 100,
      caps: { schedule: 100, retry: 0, manual: 0 },
    });
    const now = new Date().toISOString();
    const day = now.slice(0, 10);
    const claim = await harness.modules.quota.claimQuota({
      provider: "api_football",
      purpose: "schedule",
      phase: "catalog",
      ownerToken: "owner_rollback_1",
      quotaDay: day,
      requested: 1,
      policy,
      now,
      database: database.d1,
    });
    assert.equal(claim.granted, true);

    const payload = harness.modules.normalize.parseMatchSyncPayload({
      startedAt: now,
      completedAt: now,
      windowFrom: day,
      windowTo: day,
      requestCounts: { apiFootball: 1, footballData: 0 },
      results: [{
        competitionId: "cmp_premier_league",
        provider: "api_football",
        supported: true,
        success: true,
        fixtures: [{
          provider: "api_football",
          providerFixtureId: "7601",
          competitionId: "cmp_premier_league",
          kickoffAt: now,
          status: "scheduled",
          round: "Regular Season - 1",
          homeTeam: { providerId: "1", name: "Home" },
          awayTeam: { providerId: "2", name: "Away" },
        }],
      }],
      runId: "run_rollback_01",
      quota: [{
        reservationId: claim.reservationId,
        ownerToken: claim.ownerToken,
        quotaDay: day,
        consumed: 1,
      }],
    });

    // Target the guarded tail deterministically: fail when the run row is
    // about to be inserted, not on an earlier fixture/competition chunk.
    database.d1.beforeStatement = (_index, statement) => {
      if (statement.sql.includes("INSERT INTO fixture_sync_runs")) {
        throw new Error("injected_final_batch_failure");
      }
      return false;
    };
    await assert.rejects(
      harness.modules.ingest.ingestMatchSync(payload, {
        governance,
        now: () => new Date().toISOString(),
      }),
      /injected_final_batch_failure/,
    );
    database.d1.beforeStatement = null;

    // Earlier fixture/competition chunks may have committed (documented
    // limitation); the guarded run, sync-state and settlement tail must not.
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);
    assert.equal(countRows(database.sqlite, "competition_sync_state"), 0);
    const reservation = database.sqlite
      .prepare("SELECT state, ledger_applied_at FROM quota_reservations WHERE reservation_id = ?")
      .get(claim.reservationId);
    assert.equal(reservation.state, "reserved");
    assert.equal(reservation.ledger_applied_at, null);
    const ledger = ledgerRow(database, day);
    assert.equal(ledger.used, 0);
    assert.equal(ledger.reserved, 1);
  }, LEDGER_MIGRATIONS);
});

test("G-02: replay is idempotent and a changed payload under the same run id is a conflict", async () => {
  await withDatabase(async (database) => {
    const { result, payload } = await runPipeline(database, {
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => ({
          body: apiFootballFixtures([
            apiFootballFixture({
              id: 7201,
              leagueId: 39,
              date: "2027-01-02T15:00:00.000Z",
              home: apiFootballTeam({ id: 10, name: "Arsenal" }),
              away: apiFootballTeam({ id: 11, name: "Chelsea" }),
            }),
          ]),
        }),
      },
    });
    assert.equal(result.ok, true);
    assert.equal(countRows(database.sqlite, "fixtures"), 1);

    const post = (body) =>
      new Request("https://sites.test/api/internal/matches-sidecar/ingest", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TEST_ENV.MATCHES_SIDECAR_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    await withEnv({ ...ROUTE_ENV, ...GOVERNANCE_ENV }, async () => {
      const replay = await harness.modules.ingestRoute.POST(post(payload));
      assert.equal(replay.status, 200);
      const replayBody = await replay.json();
      assert.equal(replayBody.replayed, true);
      assert.equal(countRows(database.sqlite, "fixtures"), 1);
      assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 1);

      const changed = structuredClone(payload);
      const envelope = changed.quota.find((entry) => entry.planDigest);
      envelope.providerRemainingAfter =
        (envelope.providerRemainingAfter ?? 0) + 1;
      const conflict = await harness.modules.ingestRoute.POST(post(changed));
      assert.equal(conflict.status, 409);
      assert.equal((await conflict.json()).error, "run_conflict");
      assert.equal(countRows(database.sqlite, "fixtures"), 1);
    });
  }, LEDGER_MIGRATIONS);
});

test("G-03: an expired lease blocks settlement and refunds nothing", async () => {
  await withDatabase(async (database) => {
    const { result, payload } = await runPipeline(database, {
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        ingest: () => ({ body: { ok: true } }),
      },
    });
    assert.equal(result.ok, true);
    assert.equal(payload.quota.length, 2);

    // Expire the owner's lease without settling: the envelope must stay
    // reserved, because no automatic reclamation exists.
    database.sqlite
      .prepare("UPDATE pipeline_leases SET expires_at = ? WHERE lease_name = ?")
      .run("2000-01-01T00:00:00.000Z", harness.modules.quota.QUOTA_LEASE_NAME);

    await withEnv({ ...ROUTE_ENV, ...GOVERNANCE_ENV }, async () => {
      const response = await harness.modules.ingestRoute.POST(
        new Request("https://sites.test/api/internal/matches-sidecar/ingest", {
          method: "POST",
          headers: {
            authorization: `Bearer ${TEST_ENV.MATCHES_SIDECAR_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(payload),
        }),
      );
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, "lease_lost");
    });

    const open = database.sqlite
      .prepare("SELECT state, consumed FROM quota_reservations")
      .all();
    assert.equal(open.length, 2);
    assert.ok(open.every((row) => row.state === "reserved" && row.consumed === null));
    const ledger = ledgerRow(database, result.windowFrom);
    assert.equal(ledger.used, 0);
    assert.equal(ledger.reserved, 2);
  }, LEDGER_MIGRATIONS);
});

test("G-04: a contradictory /status fails closed; a contradictory header stops the run", async () => {
  await withDatabase(async (database) => {
    const observation = await runPipeline(database, {
      overrides: {
        status: () => ({ body: apiFootballStatus({ used: 2000, limit: 1000 }) }),
      },
    });
    assert.equal(observation.result.ok, false);
    assert.equal(observation.result.reason, "observation_invalid");
    assert.equal(claimCalls(observation.calls).length, 0);
    assert.equal(callsTo(observation.calls, "v3.football.api-sports.io", "/leagues").length, 0);

    let fixtures = 0;
    const header = await runPipeline(database, {
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39, 140] }) }),
        fixtures: () => {
          fixtures += 1;
          if (fixtures === 1) {
            return new Response(JSON.stringify(apiFootballFixtures([])), {
              status: 200,
              headers: {
                "content-type": "application/json",
                "x-ratelimit-requests-limit": "100",
                "x-ratelimit-requests-remaining": "200",
              },
            });
          }
          return { body: apiFootballFixtures([]) };
        },
      },
    });
    assert.equal(header.result.ok, true);
    assert.equal(header.result.reason, "observation_invalid");
    assert.equal(fixtureCalls(header.calls).length, 1);
    assert.ok(header.result.tags.includes("observation_invalid"));
  }, LEDGER_MIGRATIONS);
});

test("G-05: Ingest derives the settlement digest itself and ignores envelope order", async () => {
  await withDatabase(async (database) => {
    const { result, payload } = await runPipeline(database, {
      overrides: { leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }) },
    });
    assert.equal(result.ok, true);

    const derived = await harness.modules.quotaContract.deriveSettlementPayloadDigest({
      runId: payload.runId,
      envelopes: payload.quota,
    });
    const reversed = await harness.modules.quotaContract.deriveSettlementPayloadDigest({
      runId: payload.runId,
      envelopes: [...payload.quota].reverse(),
    });
    assert.equal(derived, reversed);

    const stored = database.sqlite
      .prepare("SELECT settlement_digest FROM quota_reservations")
      .all();
    assert.equal(stored.length, 2);
    assert.ok(stored.every((row) => row.settlement_digest === derived));
  }, LEDGER_MIGRATIONS);
});

test("G-06: crossing 00:00 UTC stops before the next fixture and settles on the old day", async () => {
  await withDatabase(async (database) => {
    const base = new Date();
    base.setUTCHours(23, 59, 50, 0);
    const clock = fakeClock(base);
    let fixtures = 0;
    const { result, payload, calls } = await runPipeline(database, {
      clock,
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39, 140] }) }),
        fixtures: () => {
          fixtures += 1;
          if (fixtures === 1) clock.advance(20_000);
          return { body: apiFootballFixtures([]) };
        },
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.reason, "quota_day_boundary");
    assert.equal(fixtureCalls(calls).length, 1);
    assert.ok(result.tags.includes("quota_day_boundary"));
    const fixturesEnvelope = payload.quota.find((entry) => entry.planDigest);
    assert.equal(fixturesEnvelope.consumed, 1);
    assert.equal(fixturesEnvelope.quotaDay, base.toISOString().slice(0, 10));
    const ledger = ledgerRow(database, fixturesEnvelope.quotaDay);
    assert.equal(ledger.used, 2);
  }, LEDGER_MIGRATIONS);
});

test("G-07: a successful run commits run, state and both settlements in one tail", async () => {
  await withDatabase(async (database) => {
    const { result, payload } = await runPipeline(database, {
      overrides: { leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }) },
    });
    assert.equal(result.ok, true);

    const ledger = ledgerRow(database, result.windowFrom);
    assert.equal(ledger.used, 2);
    assert.equal(ledger.used_schedule, 2);
    assert.equal(ledger.reserved, 0);

    const reservations = database.sqlite
      .prepare("SELECT state, consumed, run_id, settlement_digest FROM quota_reservations")
      .all();
    assert.equal(reservations.length, 2);
    assert.ok(reservations.every((row) => row.state === "settled"));
    assert.ok(reservations.every((row) => row.run_id === payload.runId));
    assert.deepEqual(
      reservations.map((row) => row.consumed).sort((left, right) => left - right),
      [1, 1],
    );

    const run = database.sqlite
      .prepare("SELECT status FROM fixture_sync_runs WHERE run_id = ?")
      .get(payload.runId);
    assert.equal(run.status, "succeeded");
    assert.equal(
      competitionState(database, "cmp_premier_league").last_attempt_status,
      "succeeded",
    );
  }, LEDGER_MIGRATIONS);
});

/* -------------------------------------------------------------------------- */
/* D-A: the run summary must follow the Ingest verdict, both governed paths    */
/* -------------------------------------------------------------------------- */

/**
 * Run the real governed pipeline with an Ingest that refuses the evidence.
 * `overrides.ingest` replaces the route (as in G-03); otherwise the real route
 * runs and `beforeIngest` fires immediately before it, which is how a lease is
 * expired after the claim but before settlement.
 */
async function runRefusedIngest(database, {
  overrides = {},
  beforeIngest,
  sidecarEnv = {},
} = {}) {
  const route = governedRouter(harness, overrides);
  const clock = fakeClock(new Date());
  return withEnv({ ...ROUTE_ENV, ...GOVERNANCE_ENV }, async () => {
    return runSidecar(harness, {
      env: { MATCHES_QUOTA_GOVERNANCE: "enabled", ...sidecarEnv },
      now: clock.clock(),
      clock: clock.clock,
      sleep: clock.sleep,
      requestIntervalMs: 0,
      handler: async (url, init) => {
        if (url.hostname === "sites.test" && url.pathname.endsWith("/ingest")) {
          await beforeIngest?.();
        }
        return route(url, init);
      },
    });
  });
}

function succeedingProvider(overrides = {}) {
  return {
    leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
    fixtures: () => ({ body: apiFootballFixtures([]) }),
    ...overrides,
  };
}

test("D-A1: an ingest 409 lease_lost is reported as failed with its reason", async () => {
  await withDatabase(async (database) => {
    const { result } = await runRefusedIngest(database, {
      overrides: succeedingProvider(),
      beforeIngest: () => {
        // Expire the owner's lease after the claim, before settlement. The
        // reservation stays reserved; no automatic reclamation exists.
        database.sqlite
          .prepare("UPDATE pipeline_leases SET expires_at = ? WHERE lease_name = ?")
          .run("2000-01-01T00:00:00.000Z", harness.modules.quota.QUOTA_LEASE_NAME);
      },
    });

    // Pre-fix this was `{ ok: false, status: "succeeded", reason: undefined }`.
    assert.equal(result.ok, false);
    assert.equal(result.reason, "lease_lost");
    assert.equal(result.status, "failed");
    assert.notEqual(result.status, "succeeded");
    assert.equal(result.sitesStatus, 409);

    // Nothing was committed for the refused run.
    assert.equal(countRows(database.sqlite, "fixture_sync_runs"), 0);
    assert.equal(countRows(database.sqlite, "competition_sync_state"), 0);
    const open = database.sqlite
      .prepare("SELECT state, consumed FROM quota_reservations")
      .all();
    assert.equal(open.length, 2);
    assert.ok(open.every((row) => row.state === "reserved" && row.consumed === null));
  }, LEDGER_MIGRATIONS);
});

test("D-A2: an ingest 409 run_conflict is reported as failed with its reason", async () => {
  await withDatabase(async (database) => {
    const { result } = await runRefusedIngest(database, {
      overrides: succeedingProvider({
        ingest: () => ({ status: 409, body: { error: "run_conflict" } }),
      }),
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, "run_conflict");
    assert.equal(result.status, "failed");
    assert.notEqual(result.status, "succeeded");
    assert.equal(result.sitesStatus, 409);
  }, LEDGER_MIGRATIONS);
});

test("D-A3: an ingest 503 without an error body is reported as sites_http_503", async () => {
  await withDatabase(async (database) => {
    const { result } = await runRefusedIngest(database, {
      overrides: succeedingProvider({ ingest: () => ({ status: 503 }) }),
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, "sites_http_503");
    assert.equal(result.status, "failed");
    assert.notEqual(result.status, "succeeded");
    assert.equal(result.sitesStatus, 503);
  }, LEDGER_MIGRATIONS);
});

test("D-A4: an ingest network error is reported as failed with sites_network", async () => {
  await withDatabase(async (database) => {
    const { result } = await runRefusedIngest(database, {
      overrides: succeedingProvider({
        ingest: () => {
          throw new Error("ingest_network_down");
        },
      }),
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, "sites_network");
    assert.equal(result.status, "failed");
    assert.notEqual(result.status, "succeeded");
    assert.equal(result.sitesStatus, 0);
  }, LEDGER_MIGRATIONS);
});

test("D-A5: the football-data-only governed path also follows the ingest verdict", async () => {
  await withDatabase(async (database) => {
    const { result, calls } = await runRefusedIngest(database, {
      // No API-Football key selects the second governed path; football-data is
      // audit-only and therefore makes no claim.
      sidecarEnv: { API_FOOTBALL_KEY: "" },
      overrides: {
        footballData: () => ({ body: footballDataMatches([]) }),
        ingest: () => ({ status: 500, body: { error: "quota_store_unavailable" } }),
      },
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, "quota_store_unavailable");
    assert.equal(result.status, "failed");
    assert.notEqual(result.status, "succeeded");
    assert.equal(result.sitesStatus, 500);
    assert.equal(result.apiFootballRequests, 0);
    assert.equal(claimCalls(calls).length, 0, "the audit-only path must not claim");
  }, LEDGER_MIGRATIONS);
});

for (const [name, error, expected] of [
  ["aborted", new DOMException("aborted", "AbortError"), "provider_timeout"],
  ["disconnected", new TypeError("stream closed"), "provider_network"],
  ["malformed", null, "provider_invalid_response"],
]) test("INT02 governed fixtures body " + name + " settles one attempt", async () => {
  await withDatabase(async database => {
    const {payload,calls} = await runPipeline(database, {
      requestIntervalMs: 0,
      overrides: {
        leagues: () => ({ body: catalogResponse({ overlapping: [39] }) }),
        fixtures: () => new Response(error ? new ReadableStream({
          start(controller) { controller.error(error); },
        }) : "{"),
      },
    });
    assert.equal(fixtureCalls(calls).length, 1);
    assert.equal(payload.quota.find(entry => entry.planDigest).consumed, 1);
    const item = payload.results.find(row => row.provider === "api_football" && row.competitionId === "cmp_premier_league");
    assert.equal(item.success, false);
    assert.equal(item.errorClass, expected);
  }, LEDGER_MIGRATIONS);
});

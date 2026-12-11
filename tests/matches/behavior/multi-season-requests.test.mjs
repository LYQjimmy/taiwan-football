// Defect D-10 (audit M-04): the sidecar used to pick exactly one season per
// league, even when two seasons overlap the 42-day window (typical around
// 1 July). The second season was never requested, so its fixtures were silently
// absent while the run still reported success.
//
// The request planner now asks for every provider-supported season whose dates
// overlap [from, to] and de-duplicates identical league/season requests. These
// tests cover the request plan (season boundary, year boundary, multiple
// overlaps, no overlap, duplicate catalog entries) and the sidecar -> ingest ->
// API path (legal empty data, duplicate fixtures, partial failure, sync state).
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  apiFootballFixture,
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballSeason,
  apiFootballTeam,
  clearDatabase,
  countRows,
  providerRouter,
  runSidecar,
  startHarness,
  withDatabase,
} from "../support/harness.mjs";

let harness;
let previousToken;

before(async () => {
  harness = await startHarness([
    "sidecar",
    "ingestRoute",
    "ingest",
    "apiRoute",
    "catalog",
  ]);
  previousToken = process.env.MATCHES_SIDECAR_TOKEN;
  process.env.MATCHES_SIDECAR_TOKEN = "test-sidecar-token";
});

after(async () => {
  if (previousToken === undefined) delete process.env.MATCHES_SIDECAR_TOKEN;
  else process.env.MATCHES_SIDECAR_TOKEN = previousToken;
  clearDatabase();
  await harness?.close();
});

const NO_OVERLAP = apiFootballSeason({
  year: 2024,
  start: "2024-07-01",
  end: "2025-06-30",
});

function leagueIds(competition) {
  return competition.apiFootballFixtureLeagueIds ?? [competition.apiFootballId];
}

// Every catalog league gets a season that cannot overlap the test window,
// except the leagues explicitly listed in `seasonsByLeague`.
function leagueEntries(seasonsByLeague = {}) {
  return harness.modules.catalog.COMPETITIONS.flatMap((competition) =>
    leagueIds(competition).map((leagueId) => apiFootballLeagueEntry({
      leagueId,
      seasons: seasonsByLeague[leagueId] ?? [NO_OVERLAP],
    })),
  );
}

function requestedFixtures(calls, leagueId) {
  return calls
    .filter((call) =>
      call.pathname === "/fixtures" &&
      call.searchParams.league === String(leagueId),
    )
    .map((call) => call.searchParams.season);
}

function fixture(id, leagueId, date) {
  return apiFootballFixture({
    id,
    leagueId,
    date,
    status: "NS",
    round: "Regular Season - 1",
    home: apiFootballTeam({ id: id * 10, name: `Home ${id}` }),
    away: apiFootballTeam({ id: id * 10 + 1, name: `Away ${id}` }),
  });
}

test("requests every overlapping season once, including exact boundary dates", async () => {
  const { calls, result } = await runSidecar(harness, {
    now: new Date("2026-06-25T00:00:00.000Z"),
    overrides: {
      leagues: () => ({
        body: apiFootballLeagues(leagueEntries({
          39: [
            // Ends after the window starts.
            apiFootballSeason({ year: 2024, start: "2024-07-01", end: "2026-06-30" }),
            // Ends before the window starts: must not be requested.
            apiFootballSeason({ year: 2025, start: "2025-07-01", end: "2026-06-24" }),
            // Duplicate year that does overlap: one request, not two.
            apiFootballSeason({ year: 2025, start: "2025-07-02", end: "2026-06-25" }),
            // Starts inside the window.
            apiFootballSeason({ year: 2026, start: "2026-07-01", end: "2027-06-30" }),
            // Starts exactly on the window end date.
            apiFootballSeason({ year: 2027, start: "2026-08-06", end: "2027-05-31" }),
            // Starts after the window end date: must not be requested.
            apiFootballSeason({ year: 2028, start: "2026-08-07", end: "2027-05-31" }),
          ],
        })),
      }),
      fixtures: () => ({ body: apiFootballFixtures([]) }),
    },
    requestIntervalMs: 0,
  });

  assert.deepEqual(
    requestedFixtures(calls, 39).sort(),
    ["2024", "2025", "2026", "2027"],
  );
  // One /leagues request plus four /fixtures requests. Other leagues had no
  // overlapping season and must not be requested.
  assert.equal(result.apiFootballRequests, 5);
  assert.equal(
    calls.filter((call) => call.pathname === "/fixtures").length,
    4,
  );
});

test("a window crossing the year boundary requests the spanning season once", async () => {
  const { calls, result } = await runSidecar(harness, {
    now: new Date("2026-12-15T00:00:00.000Z"),
    overrides: {
      leagues: () => ({
        body: apiFootballLeagues(leagueEntries({
          39: [
            apiFootballSeason({
              year: 2026,
              start: "2026-08-01",
              end: "2027-05-31",
              current: true,
            }),
          ],
        })),
      }),
      fixtures: () => ({ body: apiFootballFixtures([]) }),
    },
    requestIntervalMs: 0,
  });

  assert.deepEqual(requestedFixtures(calls, 39), ["2026"]);
  assert.equal(result.apiFootballRequests, 2);
});

test("no overlapping season is a legal empty success with no fixture request", async () => {
  const { calls, payload, result } = await runSidecar(harness, {
    now: new Date("2027-06-15T00:00:00.000Z"),
    overrides: {
      leagues: () => ({
        body: apiFootballLeagues(leagueEntries({
          39: [
            apiFootballSeason({ year: 2024, start: "2024-07-01", end: "2025-06-30" }),
            apiFootballSeason({ year: 2025, start: "2025-07-01", end: "2026-06-30" }),
          ],
        })),
      }),
    },
    requestIntervalMs: 0,
  });

  assert.equal(requestedFixtures(calls, 39).length, 0);
  assert.equal(result.apiFootballRequests, 1);

  const premier = payload.results.filter(
    (item) =>
      item.competitionId === "cmp_premier_league" &&
      item.provider === "api_football",
  );
  assert.equal(premier.length, 1);
  assert.equal(premier[0].success, true);
  assert.deepEqual(premier[0].fixtures, []);

  await withDatabase(async ({ sqlite }) => {
    const summary = await harness.modules.ingest.ingestMatchSync(payload);
    assert.equal(summary.status, "succeeded");
    assert.equal(summary.fixturesReceived, 0);

    const response = await harness.modules.apiRoute.GET(
      new Request("https://example.test/api/matches?competition=premier-league"),
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.unavailable, false);
    assert.deepEqual(body.fixtures, []);
    assert.notEqual(body.last_synced_at, null);
    assert.equal(countRows(sqlite, "fixtures"), 0);
  });
});

test("the same fixture returned by two seasons is stored once", async () => {
  const { payload } = await runSidecar(harness, {
    now: new Date("2026-06-25T00:00:00.000Z"),
    overrides: {
      leagues: () => ({
        body: apiFootballLeagues(leagueEntries({
          39: [
            apiFootballSeason({ year: 2024, start: "2024-07-01", end: "2026-06-30" }),
            apiFootballSeason({ year: 2026, start: "2026-07-01", end: "2027-06-30" }),
          ],
        })),
      }),
      fixtures: () => ({ body: apiFootballFixtures([
        fixture(9801, 39, "2099-07-10T18:00:00.000Z"),
      ]) }),
    },
    requestIntervalMs: 0,
  });

  assert.equal(
    payload.results.filter(
      (item) =>
        item.provider === "api_football" &&
        item.success &&
        item.fixtures.length === 1,
    ).length,
    2,
  );

  await withDatabase(async ({ sqlite }) => {
    const summary = await harness.modules.ingest.ingestMatchSync(payload);
    assert.equal(summary.status, "succeeded");
    assert.equal(summary.fixturesReceived, 2);
    assert.equal(countRows(sqlite, "fixtures"), 1);

    const response = await harness.modules.apiRoute.GET(
      new Request("https://example.test/api/matches?competition=premier-league"),
    );
    const body = await response.json();
    assert.equal(body.fixtures.length, 1);
    assert.equal(body.fixtures[0].kickoffAt, "2099-07-10T18:00:00.000Z");
  });
});

test("empty fixtures from every overlapping season are a full success", async () => {
  const { calls, payload } = await runSidecar(harness, {
    now: new Date("2026-06-25T00:00:00.000Z"),
    overrides: {
      leagues: () => ({
        body: apiFootballLeagues(leagueEntries({
          39: [
            apiFootballSeason({ year: 2024, start: "2024-07-01", end: "2026-06-30" }),
            apiFootballSeason({ year: 2026, start: "2026-07-01", end: "2027-06-30" }),
          ],
        })),
      }),
      fixtures: () => ({ body: apiFootballFixtures([]) }),
    },
    requestIntervalMs: 0,
  });

  assert.deepEqual(requestedFixtures(calls, 39).sort(), ["2024", "2026"]);

  await withDatabase(async ({ sqlite }) => {
    const summary = await harness.modules.ingest.ingestMatchSync(payload);
    assert.equal(summary.status, "succeeded");
    assert.equal(summary.fixturesReceived, 0);

    const state = sqlite.prepare(
      "SELECT * FROM competition_sync_state WHERE competition_id = ?",
    ).get("cmp_premier_league");
    assert.equal(state.last_attempt_status, "succeeded");
    assert.notEqual(state.last_succeeded_at, null);
    assert.equal(state.last_succeeded_at, state.last_data_received_at);
  });
});

test("one failed season makes the competition partial and blocks a full success time", async () => {
  const seasons = [
    apiFootballSeason({ year: 2024, start: "2024-07-01", end: "2026-06-30" }),
    apiFootballSeason({ year: 2026, start: "2026-07-01", end: "2027-06-30" }),
  ];
  const overrides = {
    leagues: () => ({
      body: apiFootballLeagues(leagueEntries({ 39: seasons })),
    }),
    fixtures: (url) => url.searchParams.get("season") === "2024"
      ? {
          status: 429,
          body: apiFootballFixtures([], {
            errors: { requests: "rate limit reached" },
          }),
        }
      : {
          body: apiFootballFixtures([
            fixture(9901, 39, "2099-07-12T18:00:00.000Z"),
          ]),
        },
  };

  await withDatabase(async ({ sqlite }) => {
    let ingestSummary = null;
    const { payload, result } = await runSidecar(harness, {
      now: new Date("2026-06-25T00:00:00.000Z"),
      overrides,
      requestIntervalMs: 0,
      handler: async (url, init, call) => {
        if (url.hostname === "sites.test") {
          const response = await harness.modules.ingestRoute.POST(
            new Request(call.url, {
              method: "POST",
              headers: init.headers,
              body: init.body,
            }),
          );
          ingestSummary = await response.clone().json();
          return response;
        }
        return providerRouter(overrides)(url);
      },
    });

    assert.equal(result.ok, true);
    const premier = payload.results.filter(
      (item) =>
        item.competitionId === "cmp_premier_league" &&
        item.provider === "api_football",
    );
    assert.equal(premier.length, 2);
    assert.equal(premier.filter((item) => item.success).length, 1);
    assert.equal(premier.find((item) => !item.success).errorClass, "provider_quota");

    assert.equal(ingestSummary.ok, true);
    assert.equal(ingestSummary.status, "partial");
    assert.equal(ingestSummary.competitionsPartial, 1);
    assert.equal(ingestSummary.competitionsFailed, 1);
    assert.equal(ingestSummary.fixturesReceived, 1);

    const state = sqlite.prepare(
      "SELECT * FROM competition_sync_state WHERE competition_id = ?",
    ).get("cmp_premier_league");
    assert.equal(state.last_attempt_status, "partial");
    assert.equal(state.last_succeeded_at, null);
    assert.notEqual(state.last_data_received_at, null);

    const response = await harness.modules.apiRoute.GET(
      new Request("https://example.test/api/matches?competition=premier-league"),
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.fixtures.length, 1);
    // A partial run must not claim a full success time or leak the provider error.
    assert.equal(body.last_synced_at, null);
    assert.notEqual(body.last_data_received_at, null);
    assert.equal(JSON.stringify(body).includes("provider_quota"), false);
  });
});

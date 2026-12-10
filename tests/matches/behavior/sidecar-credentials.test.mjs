// Defect D-06 (audit M-11): a scheduled run without any provider credentials
// used to build a payload where every competition was `missing_secret`, POST
// it to ingest and report `ok: true`. Four runs per day therefore kept writing
// failed sync runs. A run with no usable provider key must stop before any
// request; losing one provider must still keep the other source.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballSeason,
  apiFootballTeam,
  findResult,
  footballDataMatch,
  footballDataMatches,
  footballDataTeam,
  runSidecar,
  startHarness,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["sidecar"]);
});

after(async () => {
  await harness?.close();
});

const NOW = new Date("2026-09-01T00:00:00.000Z");
const SEASON = apiFootballSeason({
  year: 2026,
  start: "2026-08-01",
  end: "2027-05-31",
  current: true,
});
const LEAGUE_39 = apiFootballLeagueEntry({ leagueId: 39, seasons: [SEASON] });
const KICKOFF = "2026-09-10T18:00:00.000Z";

test("a run without any provider key makes no request and does not report success", async () => {
  const { result, payload, calls } = await runSidecar(harness, {
    now: NOW,
    env: { API_FOOTBALL_KEY: undefined, FOOTBALL_DATA_KEY: undefined },
  });

  assert.equal(calls.length, 0, "no provider or ingest request may be made");
  assert.equal(payload, null);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "missing_provider_credentials");
});

test("whitespace-only provider keys count as missing", async () => {
  const { result, calls } = await runSidecar(harness, {
    now: NOW,
    env: { API_FOOTBALL_KEY: "   ", FOOTBALL_DATA_KEY: "\t" },
  });

  assert.equal(calls.length, 0);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "missing_provider_credentials");
});

// R-02: the internal delivery target is validated before any provider call.
// Spending 19 provider requests and only then failing to POST is not a run.
test("a missing internal sidecar token makes no request", async () => {
  const { result, calls } = await runSidecar(harness, {
    now: NOW,
    env: { MATCHES_SIDECAR_TOKEN: undefined },
  });

  assert.equal(calls.length, 0);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "missing_internal_secret");
});

test("a whitespace-only internal sidecar token makes no request", async () => {
  const { result, calls } = await runSidecar(harness, {
    now: NOW,
    env: { MATCHES_SIDECAR_TOKEN: "   " },
  });

  assert.equal(calls.length, 0);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "missing_internal_secret");
});

test("a non-HTTPS ingest URL makes no request", async () => {
  const { result, calls } = await runSidecar(harness, {
    now: NOW,
    env: { SITES_INTERNAL_BASE_URL: "http://sites.test" },
  });

  assert.equal(calls.length, 0);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "invalid_internal_url");
});

test("a malformed ingest URL makes no request", async () => {
  const { result, calls } = await runSidecar(harness, {
    now: NOW,
    env: { SITES_INTERNAL_BASE_URL: "not a url" },
  });

  assert.equal(calls.length, 0);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "invalid_internal_url");
});

test("a missing API-Football key keeps the football-data source and still ingests", async () => {
  const { result, payload, calls } = await runSidecar(harness, {
    now: NOW,
    env: { API_FOOTBALL_KEY: undefined },
    overrides: {
      footballData: (url) => url.pathname.includes("/PL/")
        ? {
          body: footballDataMatches([
            footballDataMatch({
              id: 8801,
              utcDate: KICKOFF,
              stage: "REGULAR_SEASON",
              matchday: 4,
              home: footballDataTeam({ id: 57, name: "Arsenal FC", shortName: "Arsenal" }),
              away: footballDataTeam({ id: 61, name: "Chelsea FC", shortName: "Chelsea" }),
            }),
          ]),
        }
        : { body: footballDataMatches([]) },
    },
  });

  assert.equal(result.ok, true);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  assert.equal(
    calls.filter((call) => call.hostname === "v3.football.api-sports.io").length,
    0,
  );
  for (const resultItem of payload.results) {
    if (resultItem.provider === "api_football") {
      assert.equal(resultItem.success, false);
      assert.equal(resultItem.errorClass, "missing_secret");
    }
  }
  const premierLeague = findResult(payload, "cmp_premier_league", "football_data");
  assert.equal(premierLeague.success, true);
  assert.equal(premierLeague.fixtures.length, 1);
  assert.equal(premierLeague.fixtures[0].providerFixtureId, "8801");
});

test("a missing football-data key keeps the API-Football source and still ingests", async () => {
  const { result, payload, calls } = await runSidecar(harness, {
    now: NOW,
    env: { FOOTBALL_DATA_KEY: undefined },
    overrides: {
      leagues: () => ({ body: apiFootballLeagues([LEAGUE_39]) }),
      fixtures: () => ({
        body: apiFootballFixtures([{
          fixture: {
            id: 501,
            date: KICKOFF,
            status: { short: "NS" },
          },
          league: { id: 39, round: "Regular Season - 4" },
          teams: {
            home: apiFootballTeam({ id: 42, name: "Arsenal" }),
            away: apiFootballTeam({ id: 49, name: "Chelsea" }),
          },
        }]),
      }),
    },
  });

  assert.equal(result.ok, true);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  assert.equal(
    calls.filter((call) => call.hostname === "api.football-data.org").length,
    0,
  );
  const premierLeague = findResult(payload, "cmp_premier_league", "api_football");
  assert.equal(premierLeague.success, true);
  assert.equal(premierLeague.fixtures.length, 1);
  assert.equal(premierLeague.fixtures[0].providerFixtureId, "501");
  for (const resultItem of payload.results) {
    if (resultItem.provider === "football_data" && resultItem.supported) {
      assert.equal(resultItem.success, false);
      assert.equal(resultItem.errorClass, "missing_secret");
    }
  }
});

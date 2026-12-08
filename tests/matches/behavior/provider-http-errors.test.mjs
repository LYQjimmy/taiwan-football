import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballSeason,
  footballDataMatches,
  findResult,
  providerRouter,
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
const LEAGUE_39 = apiFootballLeagueEntry({
  leagueId: 39,
  seasons: [apiFootballSeason({ year: 2026, start: "2026-08-01", end: "2027-05-31", current: true })],
});

function abortError() {
  return new DOMException("The operation was aborted.", "AbortError");
}

for (const [status, expected] of [
  [401, "provider_auth"],
  [403, "provider_auth"],
  [429, "provider_quota"],
  [500, "provider_5xx"],
  [503, "provider_5xx"],
]) {
  test(`API-Football /leagues ${status} is classified as ${expected}`, async () => {
    const { payload } = await runSidecar(harness, {
      now: NOW,
      overrides: {
        leagues: () => ({ status, body: { message: "provider failure" } }),
        footballData: () => ({ status: 401, body: { message: "bad token" } }),
      },
    });

    for (const result of payload.results.filter((item) => item.provider === "api_football")) {
      assert.equal(result.success, false);
      assert.equal(result.errorClass, expected);
    }
    for (const result of payload.results.filter(
      (item) => item.provider === "football_data" && item.supported,
    )) {
      assert.equal(result.errorClass, "provider_auth");
    }
  });
}

test("API-Football /leagues timeout is classified as provider_timeout", async () => {
  const { payload } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => {
        throw abortError();
      },
      footballData: () => {
        throw abortError();
      },
    },
  });

  for (const result of payload.results.filter((item) => item.provider === "api_football")) {
    assert.equal(result.errorClass, "provider_timeout");
  }
  for (const result of payload.results.filter(
    (item) => item.provider === "football_data" && item.supported,
  )) {
    assert.equal(result.errorClass, "provider_timeout");
  }
});

test("API-Football /fixtures 200 with provider errors fails only that competition", async () => {
  const { payload, calls } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ body: apiFootballLeagues([LEAGUE_39]) }),
      fixtures: () => ({
        body: apiFootballFixtures([], { errors: { requests: "rate limit reached" } }),
      }),
    },
  });

  const premierLeague = findResult(payload, "cmp_premier_league", "api_football");
  assert.equal(premierLeague.success, false);
  assert.equal(premierLeague.errorClass, "provider_application_error");

  const laliga = findResult(payload, "cmp_laliga", "api_football");
  assert.equal(laliga.success, false);
  assert.equal(laliga.errorClass, "provider_competition_missing");

  const fixtureCall = calls.find((call) => call.pathname === "/fixtures");
  assert.equal(fixtureCall.searchParams.league, "39");
  assert.equal(fixtureCall.searchParams.season, "2026");
  assert.equal(fixtureCall.searchParams.timezone, "UTC");
});

test("API-Football /fixtures 429 and 500 do not spread to other competitions", async () => {
  for (const [status, expected] of [
    [429, "provider_quota"],
    [500, "provider_5xx"],
    [403, "provider_auth"],
  ]) {
    const { payload } = await runSidecar(harness, {
      now: NOW,
      overrides: {
        leagues: () => ({ body: apiFootballLeagues([LEAGUE_39]) }),
        fixtures: () => ({ status, body: { message: "nope" } }),
      },
    });

    const premierLeague = findResult(payload, "cmp_premier_league", "api_football");
    assert.equal(premierLeague.errorClass, expected);
    const championsLeague = findResult(payload, "cmp_champions_league", "api_football");
    assert.equal(championsLeague.errorClass, "provider_competition_missing");
  }
});

test("football-data.org errors are classified without touching API-Football results", async () => {
  const { payload } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ body: apiFootballLeagues([LEAGUE_39]) }),
      footballData: () => ({ status: 429, body: { message: "quota" } }),
    },
  });

  for (const result of payload.results.filter(
    (item) => item.provider === "football_data" && item.supported,
  )) {
    assert.equal(result.success, false);
    assert.equal(result.errorClass, "provider_quota");
  }
  for (const result of payload.results.filter((item) => item.provider === "football_data" && !item.supported)) {
    assert.equal(result.supported, false);
    assert.equal(result.success, true);
  }
  assert.equal(
    new Set(
      payload.results
        .filter((item) => item.provider === "api_football")
        .map((item) => item.competitionId),
    ).size,
    13,
  );
});

test("unexpected non-JSON provider payload is classified as invalid response", async () => {
  const { payload } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ status: 200, body: null }),
    },
  });
  // A null body is not a record, so every API-Football competition fails with
  // the response-derived error class rather than being parsed as empty data.
  for (const result of payload.results.filter((item) => item.provider === "api_football")) {
    assert.equal(result.success, false);
    assert.equal(result.errorClass, "provider_invalid_response");
  }
});

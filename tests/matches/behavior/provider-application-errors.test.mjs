// Defect D-01 (audit M-27): API-Football reports application failures as
// HTTP 200 with a non-empty `errors` payload. `/leagues` used to ignore that
// payload, label every competition `provider_competition_missing` and hide the
// real cause. A legitimate empty response (`errors: []`, `response: []`) must
// still count as success.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballSeason,
  findResult,
  runSidecar,
  startHarness,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["sidecar", "catalog"]);
});

after(async () => {
  await harness?.close();
});

const NOW = new Date("2026-09-01T00:00:00.000Z");
const CURRENT_SEASON = apiFootballSeason({
  year: 2026,
  start: "2026-08-01",
  end: "2027-05-31",
  current: true,
});
const PAST_SEASON = apiFootballSeason({
  year: 2025,
  start: "2025-08-01",
  end: "2026-05-31",
});

function catalogueLeagueIds() {
  return harness.modules.catalog.COMPETITIONS.flatMap((competition) =>
    competition.apiFootballFixtureLeagueIds ?? [competition.apiFootballId]);
}

function catalogueLeagueEntries(seasonFor = () => PAST_SEASON) {
  return harness.modules.catalog.COMPETITIONS.flatMap((competition) =>
    (competition.apiFootballFixtureLeagueIds ?? [competition.apiFootballId])
      .map((leagueId) => apiFootballLeagueEntry({
        leagueId,
        seasons: [seasonFor(leagueId)],
      })),
  );
}

function apiResults(payload) {
  return payload.results.filter((result) => result.provider === "api_football");
}

function fixtureCalls(calls) {
  return calls.filter((call) => call.pathname === "/fixtures");
}

test("a valid /leagues response with no overlapping season is a successful empty result", async () => {
  const { payload } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ body: apiFootballLeagues(catalogueLeagueEntries()) }),
    },
  });

  const results = apiResults(payload);
  assert.equal(results.length, catalogueLeagueIds().length);
  for (const result of results) {
    assert.equal(result.success, true, `${result.competitionId} must succeed`);
    assert.deepEqual(result.fixtures, []);
    assert.equal(result.errorClass, undefined);
  }
});

test("a /fixtures response with an empty array and no errors is legitimate empty data", async () => {
  const entries = catalogueLeagueEntries((leagueId) =>
    leagueId === 39 ? CURRENT_SEASON : PAST_SEASON);
  const { payload, calls } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ body: apiFootballLeagues(entries) }),
      fixtures: (url) => {
        assert.equal(url.searchParams.get("league"), "39");
        return { body: apiFootballFixtures([], { errors: [] }) };
      },
    },
  });

  const premierLeague = findResult(payload, "cmp_premier_league", "api_football");
  assert.equal(premierLeague.success, true);
  assert.deepEqual(premierLeague.fixtures, []);
  assert.equal(premierLeague.errorClass, undefined);
  assert.equal(fixtureCalls(calls).length, 1);
});

const APPLICATION_ERRORS = [
  ["token", "Invalid API key", "provider_auth"],
  ["requests", "You have reached the request limit for the day", "provider_quota"],
  ["access", "You are not subscribed to this league", "provider_permission"],
  ["league", "League 999 does not exist", "provider_competition_not_found"],
  ["unexpected", "Something else went wrong", "provider_application_error"],
];

for (const [key, message, expected] of APPLICATION_ERRORS) {
  test(`/leagues HTTP 200 with an application error is classified as ${expected}`, async () => {
    const { payload, calls } = await runSidecar(harness, {
      now: NOW,
      overrides: {
        leagues: () => ({
          body: apiFootballLeagues([], { errors: { [key]: message } }),
        }),
      },
    });

    const results = apiResults(payload);
    assert.equal(results.length, harness.modules.catalog.COMPETITIONS.length);
    for (const result of results) {
      assert.equal(result.success, false, `${result.competitionId} must fail`);
      assert.equal(result.errorClass, expected);
    }
    assert.equal(
      fixtureCalls(calls).length,
      0,
      "an unusable league catalogue must not trigger fixture requests",
    );
  });

  test(`/fixtures HTTP 200 with an application error is classified as ${expected}`, async () => {
    const entries = catalogueLeagueEntries((leagueId) =>
      leagueId === 39 ? CURRENT_SEASON : PAST_SEASON);
    const { payload } = await runSidecar(harness, {
      now: NOW,
      overrides: {
        leagues: () => ({ body: apiFootballLeagues(entries) }),
        fixtures: () => ({
          body: apiFootballFixtures([], { errors: { [key]: message } }),
        }),
      },
    });

    const premierLeague = findResult(payload, "cmp_premier_league", "api_football");
    assert.equal(premierLeague.success, false);
    assert.equal(premierLeague.errorClass, expected);
    // One failed league must not mark the rest of the catalogue as failed.
    assert.equal(
      findResult(payload, "cmp_laliga", "api_football").success,
      true,
    );
  });
}

test("one failed league leaves the other competitions successful", async () => {
  const entries = catalogueLeagueEntries((leagueId) =>
    leagueId === 39 ? CURRENT_SEASON : PAST_SEASON);
  const { payload } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ body: apiFootballLeagues(entries) }),
      fixtures: () => ({
        body: apiFootballFixtures([], { errors: { requests: "rate limit reached" } }),
      }),
    },
  });

  const failures = apiResults(payload).filter((result) => !result.success);
  const successes = apiResults(payload).filter((result) => result.success);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].competitionId, "cmp_premier_league");
  assert.equal(failures[0].errorClass, "provider_quota");
  assert.equal(successes.length, catalogueLeagueIds().length - 1);
});

// R-01: an `errors` value that is non-empty but not in the documented shape
// must still fail the request. Treating it as success would silently hide an
// outage behind an empty fixture list.
const UNKNOWN_ERROR_SHAPES = [
  ["a bare number", 42],
  ["an array with a null entry", [null]],
  ["an array with an empty object", [{}]],
  ["an object with a non-string value", { unexpected: 123 }],
];

for (const [label, errors] of UNKNOWN_ERROR_SHAPES) {
  test(`${label} in /leagues errors is an application error, not success`, async () => {
    const { payload } = await runSidecar(harness, {
      now: NOW,
      overrides: {
        leagues: () => ({ body: { errors } }),
      },
    });

    const results = apiResults(payload);
    assert.equal(results.length, harness.modules.catalog.COMPETITIONS.length);
    for (const result of results) {
      assert.equal(result.success, false);
      assert.equal(result.errorClass, "provider_application_error");
    }
  });

  test(`${label} in /fixtures errors is an application error, not success`, async () => {
    const entries = catalogueLeagueEntries((leagueId) =>
      leagueId === 39 ? CURRENT_SEASON : PAST_SEASON);
    const { payload } = await runSidecar(harness, {
      now: NOW,
      overrides: {
        leagues: () => ({ body: apiFootballLeagues(entries) }),
        fixtures: () => ({ body: { errors } }),
      },
    });

    const premierLeague = findResult(payload, "cmp_premier_league", "api_football");
    assert.equal(premierLeague.success, false);
    assert.equal(premierLeague.errorClass, "provider_application_error");
  });
}

test("explicit provider errors are classified even when response is missing", async () => {
  const leaguesRun = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ body: { errors: { token: "Invalid API key" } } }),
    },
  });
  for (const result of apiResults(leaguesRun.payload)) {
    assert.equal(result.success, false);
    assert.equal(result.errorClass, "provider_auth");
  }

  const entries = catalogueLeagueEntries((leagueId) =>
    leagueId === 39 ? CURRENT_SEASON : PAST_SEASON);
  const fixturesRun = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ body: apiFootballLeagues(entries) }),
      fixtures: () => ({ body: { errors: { access: "Not subscribed" } } }),
    },
  });
  const premierLeague = findResult(
    fixturesRun.payload,
    "cmp_premier_league",
    "api_football",
  );
  assert.equal(premierLeague.success, false);
  assert.equal(premierLeague.errorClass, "provider_permission");
});

test("empty errors containers remain successful empty data", async () => {
  const entries = catalogueLeagueEntries();
  const { payload } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ body: apiFootballLeagues(entries, { errors: {} }) }),
    },
  });

  for (const result of apiResults(payload)) {
    assert.equal(result.success, true);
    assert.deepEqual(result.fixtures, []);
  }
});

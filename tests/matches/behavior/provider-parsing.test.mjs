import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  apiFootballFixture,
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
  harness = await startHarness(["sidecar", "normalize"]);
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

test("API-Football fixtures are normalized and malformed entries are dropped", async () => {
  const fixtures = [
    apiFootballFixture({
      id: 1001,
      date: "2026-09-12T11:30:00+00:00",
      status: "NS",
      round: "Regular Season - 4",
      home: apiFootballTeam({
        id: 50,
        name: "Manchester City",
        logo: "https://media.api-sports.io/football/teams/50.png",
      }),
      away: apiFootballTeam({
        id: 42,
        name: "Arsenal",
        logo: "https://evil.example/crest.png",
      }),
    }),
    // Wrong league id: the parser must not import another competition's match.
    apiFootballFixture({
      id: 1002,
      leagueId: 140,
      date: "2026-09-12T19:00:00Z",
      home: apiFootballTeam({ id: 1, name: "Home" }),
      away: apiFootballTeam({ id: 2, name: "Away" }),
    }),
    // Invalid kickoff.
    apiFootballFixture({
      id: 1003,
      date: "not-a-date",
      home: apiFootballTeam({ id: 3, name: "Home" }),
      away: apiFootballTeam({ id: 4, name: "Away" }),
    }),
    // Missing team identity.
    apiFootballFixture({
      id: 1004,
      date: "2026-09-13T19:00:00Z",
      home: { id: null, name: "Home" },
      away: apiFootballTeam({ id: 6, name: "Away" }),
    }),
    // Postponed status mapping.
    apiFootballFixture({
      id: 1005,
      date: "2026-09-20T15:00:00Z",
      status: "PST",
      home: apiFootballTeam({ id: 7, name: "Chelsea" }),
      away: apiFootballTeam({ id: 8, name: "Liverpool" }),
    }),
  ];

  const { payload } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      leagues: () => ({ body: apiFootballLeagues([LEAGUE_39]) }),
      fixtures: () => ({ body: apiFootballFixtures(fixtures) }),
    },
  });

  const result = findResult(payload, "cmp_premier_league", "api_football");
  assert.equal(result.success, true);
  assert.deepEqual(result.fixtures.map((fixture) => fixture.providerFixtureId), ["1001", "1005"]);

  const [scheduled, postponed] = result.fixtures;
  assert.equal(scheduled.kickoffAt, "2026-09-12T11:30:00.000Z");
  assert.equal(scheduled.status, "scheduled");
  assert.equal(scheduled.round, "Regular Season - 4");
  assert.equal(scheduled.homeTeam.name, "Manchester City");
  assert.equal(postponed.status, "postponed");

  const parsed = harness.modules.normalize.parseMatchSyncPayload(payload);
  const parsedFixture = findResult(parsed, "cmp_premier_league", "api_football").fixtures[0];
  assert.equal(
    parsedFixture.homeTeam.logoUrl,
    "https://media.api-sports.io/football/teams/50.png",
  );
  // Untrusted crest hosts never reach storage.
  assert.equal(parsedFixture.awayTeam.logoUrl, null);
});

test("football-data.org fixtures prefer parsed stage and fall back to matchday", async () => {
  const { payload } = await runSidecar(harness, {
    now: NOW,
    overrides: {
      footballData: (url) => {
        if (!url.pathname.includes("/PL/")) return { body: footballDataMatches([]) };
        return {
          body: footballDataMatches([
            footballDataMatch({
              id: 9001,
              utcDate: "2026-09-14T19:00:00Z",
              stage: "GROUP_STAGE",
              matchday: 2,
              home: footballDataTeam({ id: 57, name: "Arsenal FC" }),
              away: footballDataTeam({ id: 61, name: "Chelsea FC" }),
            }),
            footballDataMatch({
              id: 9002,
              utcDate: "2026-09-21T15:00:00Z",
              status: "POSTPONED",
              stage: null,
              matchday: 5,
              home: footballDataTeam({ id: 57, name: "Arsenal FC" }),
              away: footballDataTeam({ id: 65, name: "Manchester City FC" }),
            }),
          ]),
        };
      },
    },
  });

  const result = findResult(payload, "cmp_premier_league", "football_data");
  assert.equal(result.fixtures.length, 2);
  assert.equal(result.fixtures[0].round, "GROUP_STAGE - 2");
  assert.equal(result.fixtures[1].round, "Matchday 5");
  assert.equal(result.fixtures[1].status, "postponed");
});

test("payload validation rejects unknown competitions and unsafe fields", async () => {
  const base = {
    startedAt: "2026-09-01T00:00:00.000Z",
    completedAt: "2026-09-01T00:01:00.000Z",
    windowFrom: "2026-09-01",
    windowTo: "2026-10-13",
    requestCounts: { apiFootball: 1, footballData: 0 },
    results: [],
  };

  assert.throws(
    () => harness.modules.normalize.parseMatchSyncPayload({
      ...base,
      results: [{
        competitionId: "cmp_world_cup",
        provider: "api_football",
        supported: true,
        success: true,
        fixtures: [],
      }],
    }),
    /invalid_sync_payload/,
  );

  assert.throws(
    () => harness.modules.normalize.parseMatchSyncPayload({
      ...base,
      results: [{
        competitionId: "cmp_europa_league",
        provider: "football_data",
        supported: true,
        success: true,
        fixtures: [],
      }],
    }),
    /invalid_sync_payload/,
  );

  assert.throws(
    () => harness.modules.normalize.parseMatchSyncPayload({
      ...base,
      results: [{
        competitionId: "cmp_premier_league",
        provider: "api_football",
        supported: true,
        success: true,
        fixtures: [{
          provider: "api_football",
          providerFixtureId: "1",
          competitionId: "cmp_premier_league",
          kickoffAt: "2026-09-12T11:30:00.000Z",
          status: "not-a-status",
          round: null,
          homeTeam: { providerId: "1", name: "A", logoUrl: null },
          awayTeam: { providerId: "2", name: "B", logoUrl: null },
        }],
      }],
    }),
    /invalid_sync_payload/,
  );

  assert.throws(
    () => harness.modules.normalize.parseMatchSyncPayload({
      ...base,
      results: [{
        competitionId: "cmp_premier_league",
        provider: "api_football",
        supported: true,
        success: true,
        fixtures: [{
          provider: "football_data",
          providerFixtureId: "1",
          competitionId: "cmp_premier_league",
          kickoffAt: "2026-09-12T11:30:00.000Z",
          status: "scheduled",
          round: null,
          homeTeam: { providerId: "1", name: "A", logoUrl: null },
          awayTeam: { providerId: "2", name: "B", logoUrl: null },
        }],
      }],
    }),
    /invalid_sync_payload/,
  );
});

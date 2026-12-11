import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  apiFootballFixture,
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballSeason,
  apiFootballTeam,
  countRows,
  footballDataMatch,
  footballDataMatches,
  footballDataTeam,
  runSidecar,
  startHarness,
  withDatabase,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["sidecar", "normalize", "ingest", "apiRoute", "catalog"]);
});

after(async () => {
  await harness?.close();
});

function futureIso(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1_000).toISOString();
}

test("sidecar payload flows through validation, ingest, and the public API", async () => {
  await withDatabase(async ({ sqlite }) => {
    const now = new Date();
    const year = now.getUTCFullYear();
    const kickoff = futureIso(10);

    const { payload } = await runSidecar(harness, {
      now,
      overrides: {
        leagues: () => ({
          body: apiFootballLeagues([
            apiFootballLeagueEntry({
              leagueId: 39,
              seasons: [apiFootballSeason({
                year,
                start: `${year}-07-01`,
                end: `${year + 1}-06-30`,
                current: true,
              })],
            }),
            // Every other catalogue league resolves without an overlapping
            // season, so the run performs exactly one fixtures request.
            ...harness.modules.catalog.COMPETITIONS
              .flatMap((competition) =>
                competition.apiFootballFixtureLeagueIds ?? [competition.apiFootballId],
              )
              .filter((leagueId) => leagueId !== 39)
              .map((leagueId) => apiFootballLeagueEntry({
                leagueId,
                seasons: [apiFootballSeason({
                  year: year - 5,
                  start: `${year - 5}-07-01`,
                  end: `${year - 4}-06-30`,
                })],
              })),
          ]),
        }),
        fixtures: () => ({
          body: apiFootballFixtures([
            apiFootballFixture({
              id: 501,
              leagueId: 39,
              date: kickoff,
              round: "Regular Season - 4",
              home: apiFootballTeam({ id: 42, name: "Arsenal" }),
              away: apiFootballTeam({ id: 49, name: "Chelsea" }),
            }),
          ]),
        }),
        footballData: (url) => {
          if (!url.pathname.includes("/PL/")) return { body: footballDataMatches([]) };
          return {
            body: footballDataMatches([
              footballDataMatch({
                id: 8801,
                utcDate: kickoff,
                stage: "REGULAR_SEASON",
                matchday: 4,
                home: footballDataTeam({ id: 57, name: "Arsenal FC", shortName: "Arsenal" }),
                away: footballDataTeam({ id: 61, name: "Chelsea FC", shortName: "Chelsea" }),
              }),
            ]),
          };
        },
      },
    });

    const parsed = harness.modules.normalize.parseMatchSyncPayload(payload);
    const summary = await harness.modules.ingest.ingestMatchSync(parsed);

    assert.equal(summary.status, "succeeded");
    assert.equal(countRows(sqlite, "fixtures"), 1);
    assert.equal(countRows(sqlite, "teams"), 2);

    const fixture = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(fixture.api_football_fixture_id, "501");
    assert.equal(fixture.football_data_match_id, "8801");

    const response = await harness.modules.apiRoute.GET(
      new Request("https://example.test/api/matches?competition=premier-league"),
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.unavailable, false);
    assert.equal(body.fixtures.length, 1);
    assert.equal(body.fixtures[0].homeTeam.nameZh, "兵工廠");
    assert.equal(body.fixtures[0].awayTeam.nameZh, "切爾西");
    assert.equal(body.fixtures[0].status, "scheduled");
  });
});

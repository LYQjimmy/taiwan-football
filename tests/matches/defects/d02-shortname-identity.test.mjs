// Defect D-02 (audit M-15, M-21): football-data.org prefers `shortName`
// ("Bayern") while API-Football sends the full name ("Bayern Munich").
// The canonical keys diverge, ingest creates two team rows, and the
// cross-provider fixture can never merge, so the public page shows the same
// match twice.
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
  harness = await startHarness(["sidecar", "normalize", "ingest"]);
});

after(async () => {
  await harness?.close();
});

test("D-02: shortName variants must not fork one fixture into two rows", async () => {
  await withDatabase(async ({ sqlite }) => {
    const kickoff = "2026-09-19T13:30:00.000Z";
    const { payload } = await runSidecar(harness, {
      now: new Date("2026-09-01T00:00:00.000Z"),
      overrides: {
        leagues: () => ({
          body: apiFootballLeagues([
            apiFootballLeagueEntry({
              leagueId: 78,
              seasons: [apiFootballSeason({
                year: 2026,
                start: "2026-08-01",
                end: "2027-05-31",
                current: true,
              })],
            }),
          ]),
        }),
        fixtures: () => ({
          body: apiFootballFixtures([
            apiFootballFixture({
              id: 7001,
              leagueId: 78,
              date: kickoff,
              round: "Regular Season - 4",
              home: apiFootballTeam({ id: 157, name: "Bayern Munich" }),
              away: apiFootballTeam({ id: 165, name: "Borussia Dortmund" }),
            }),
          ]),
        }),
        footballData: (url) => {
          if (!url.pathname.includes("/BL1/")) return { body: footballDataMatches([]) };
          return {
            body: footballDataMatches([
              footballDataMatch({
                id: 9001,
                utcDate: kickoff,
                stage: "REGULAR_SEASON",
                matchday: 4,
                home: footballDataTeam({
                  id: 5,
                  name: "FC Bayern München",
                  shortName: "Bayern",
                }),
                away: footballDataTeam({
                  id: 4,
                  name: "Borussia Dortmund",
                  shortName: "Dortmund",
                }),
              }),
            ]),
          };
        },
      },
    });

    const parsed = harness.modules.normalize.parseMatchSyncPayload(payload);
    await harness.modules.ingest.ingestMatchSync(parsed);

    assert.equal(
      countRows(sqlite, "teams"),
      2,
      "Bayern Munich and Borussia Dortmund must each be stored once",
    );
    assert.equal(
      countRows(sqlite, "fixtures"),
      1,
      "the same match reported by both providers must be stored once",
    );
  });
});

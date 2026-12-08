// Regression tests for D-02 (audit M-15, M-21): football-data.org used to
// prefer `shortName` ("Bayern", "Dortmund"), which produced canonical keys
// that never matched API-Football's full names. The same club was stored
// twice, and the cross-provider fixture could not merge.
//
// Fixed by preferring the full name in the sidecar and normalising Unicode,
// accents and club affixes in canonicalTeamKey. Provider IDs and the existing
// Chinese translation must survive the merge and a replay.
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

test("full names from both providers merge into one team and one fixture", async () => {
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

    // The normaliser agrees even though the providers spell the club
    // differently (full name vs short name, umlaut, club prefix).
    assert.equal(
      harness.modules.normalize.canonicalTeamKey("FC Bayern München"),
      "bayern munich",
    );
    assert.equal(
      harness.modules.normalize.canonicalTeamKey("Bayern Munich"),
      "bayern munich",
    );
    assert.notEqual(
      harness.modules.normalize.canonicalTeamKey("Bayern"),
      "bayern munich",
    );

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

    const teams = sqlite
      .prepare(`
        SELECT canonical_key, name, name_zh, api_football_id, football_data_id
        FROM teams ORDER BY canonical_key
      `)
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(teams, [
      {
        canonical_key: "bayern munich",
        name: "Bayern Munich",
        name_zh: "拜仁慕尼黑",
        api_football_id: "157",
        football_data_id: "5",
      },
      {
        canonical_key: "borussia dortmund",
        name: "Borussia Dortmund",
        name_zh: "多特蒙德",
        api_football_id: "165",
        football_data_id: "4",
      },
    ]);

    const fixture = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(fixture.api_football_fixture_id, "7001");
    assert.equal(fixture.football_data_match_id, "9001");

    // Replaying the same payload must not create a second team, a scoped
    // duplicate key or a second fixture.
    await harness.modules.ingest.ingestMatchSync(parsed);
    await harness.modules.ingest.ingestMatchSync(parsed);

    assert.equal(countRows(sqlite, "teams"), 2);
    assert.equal(countRows(sqlite, "fixtures"), 1);
    const replayed = sqlite
      .prepare("SELECT canonical_key, api_football_id, football_data_id FROM teams ORDER BY canonical_key")
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(replayed, [
      {
        canonical_key: "bayern munich",
        api_football_id: "157",
        football_data_id: "5",
      },
      {
        canonical_key: "borussia dortmund",
        api_football_id: "165",
        football_data_id: "4",
      },
    ]);
  });
});

test("football-data falls back to shortName only when the full name is absent", async () => {
  const kickoff = "2026-09-20T13:30:00.000Z";
  const { payload } = await runSidecar(harness, {
    now: new Date("2026-09-01T00:00:00.000Z"),
    overrides: {
      footballData: (url) => {
        if (!url.pathname.includes("/PL/")) return { body: footballDataMatches([]) };
        return {
          body: footballDataMatches([
            footballDataMatch({
              id: 9101,
              utcDate: kickoff,
              home: footballDataTeam({ id: 57, name: null, shortName: "Arsenal" }),
              away: footballDataTeam({ id: 61, name: "Chelsea FC", shortName: "Chelsea" }),
            }),
          ]),
        };
      },
    },
  });

  const result = payload.results.find(
    (item) => item.provider === "football_data" && item.competitionId === "cmp_premier_league",
  );
  assert.equal(result.fixtures.length, 1);
  // Full name wins; shortName is only used when there is no full name.
  assert.equal(result.fixtures[0].homeTeam.name, "Arsenal");
  assert.equal(result.fixtures[0].awayTeam.name, "Chelsea FC");
  assert.equal(
    harness.modules.normalize.canonicalTeamKey(result.fixtures[0].homeTeam.name),
    "arsenal",
  );
  assert.equal(
    harness.modules.normalize.canonicalTeamKey(result.fixtures[0].awayTeam.name),
    "chelsea",
  );
});

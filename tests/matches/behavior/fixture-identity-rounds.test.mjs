// Regression tests for D-03 (audit M-22): kickoff proximity used to be treated
// as proof of identity. Two genuinely different matches between the same teams
// inside the 36h window were merged, so one match disappeared.
//
// Identity now requires competition, confirmed team identities, derived season,
// and compatible round evidence. The kickoff window only narrows candidates;
// it never decides on its own.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  countRows,
  normalizedFixture,
  normalizedTeam,
  startHarness,
  syncPayload,
  syncResult,
  withDatabase,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["ingest"]);
});

after(async () => {
  await harness?.close();
});

const HOME = normalizedTeam({ providerId: "541", name: "Real Madrid" });
const AWAY = normalizedTeam({ providerId: "529", name: "Barcelona" });

function fixtures(result) {
  return syncPayload({
    results: [
      syncResult({
        competitionId: result.competitionId ?? "cmp_laliga",
        provider: result.provider,
        fixtures: result.fixtures,
      }),
    ],
  });
}

function fixture({
  provider,
  id,
  competitionId = "cmp_laliga",
  kickoffAt,
  status = "scheduled",
  round,
  home = HOME,
  away = AWAY,
}) {
  return normalizedFixture({
    provider,
    providerFixtureId: id,
    competitionId,
    kickoffAt,
    status,
    round,
    home,
    away,
  });
}

test("distinct rounds within 36h must stay two fixtures", async () => {
  await withDatabase(async ({ sqlite }) => {
    const payload = syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture({
            provider: "api_football",
            id: "111",
            kickoffAt: "2026-09-20T18:00:00.000Z",
            round: "Matchday 5",
          })],
        }),
        syncResult({
          competitionId: "cmp_laliga",
          provider: "football_data",
          fixtures: [fixture({
            provider: "football_data",
            id: "222",
            // 30 hours later: inside the 36h window, but clearly another match.
            kickoffAt: "2026-09-22T00:00:00.000Z",
            round: "Matchday 6",
          })],
        }),
      ],
    });

    await harness.modules.ingest.ingestMatchSync(payload);

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "matches with different rounds must never be merged by kickoff proximity alone",
    );
  });
});

test("different stages within 36h stay two fixtures", async () => {
  await withDatabase(async ({ sqlite }) => {
    await harness.modules.ingest.ingestMatchSync(fixtures({
      competitionId: "cmp_champions_league",
      provider: "api_football",
      fixtures: [fixture({
        provider: "api_football",
        id: "301",
        competitionId: "cmp_champions_league",
        kickoffAt: "2026-09-20T18:00:00.000Z",
        round: "Group A - 1",
      })],
    }));
    await harness.modules.ingest.ingestMatchSync(fixtures({
      competitionId: "cmp_champions_league",
      provider: "football_data",
      fixtures: [fixture({
        provider: "football_data",
        id: "302",
        competitionId: "cmp_champions_league",
        kickoffAt: "2026-09-21T02:00:00.000Z",
        round: "Group B - 1",
      })],
    }));

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "different groups are different matches even eight hours apart",
    );
  });
});

test("the same round across the season boundary stays two fixtures", async () => {
  await withDatabase(async ({ sqlite }) => {
    // 28 June and 3 July are five days apart and share a round label, but they
    // belong to different club seasons (1 July boundary).
    await harness.modules.ingest.ingestMatchSync(fixtures({
      provider: "api_football",
      fixtures: [fixture({
        provider: "api_football",
        id: "401",
        kickoffAt: "2027-06-28T18:00:00.000Z",
        status: "postponed",
        round: "Matchday 5",
      })],
    }));
    await harness.modules.ingest.ingestMatchSync(fixtures({
      provider: "football_data",
      fixtures: [fixture({
        provider: "football_data",
        id: "402",
        kickoffAt: "2027-07-03T18:00:00.000Z",
        status: "postponed",
        round: "Matchday 5",
      })],
    }));

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "a new season starts a new identity even when the round label repeats",
    );
  });
});

test("unconfirmed team identity prevents forced deduplication", async () => {
  await withDatabase(async ({ sqlite }) => {
    // Two API-Football clubs both called "Sporting" create an ambiguous name.
    // The football-data "Sporting" therefore becomes a scoped team, even
    // though the kickoff and round match the first API fixture.
    await harness.modules.ingest.ingestMatchSync(fixtures({
      provider: "api_football",
      fixtures: [
        fixture({
          provider: "api_football",
          id: "501",
          kickoffAt: "2026-09-20T18:00:00.000Z",
          round: "Matchday 5",
          home: normalizedTeam({ providerId: "1", name: "Sporting" }),
          away: normalizedTeam({ providerId: "2", name: "Benfica" }),
        }),
        fixture({
          provider: "api_football",
          id: "502",
          kickoffAt: "2026-09-21T18:00:00.000Z",
          round: "Matchday 6",
          home: normalizedTeam({ providerId: "3", name: "Sporting" }),
          away: normalizedTeam({ providerId: "4", name: "Porto" }),
        }),
      ],
    }));
    await harness.modules.ingest.ingestMatchSync(fixtures({
      provider: "football_data",
      fixtures: [fixture({
        provider: "football_data",
        id: "503",
        kickoffAt: "2026-09-20T18:00:00.000Z",
        round: "Matchday 5",
        home: normalizedTeam({ providerId: "500", name: "Sporting" }),
        away: normalizedTeam({ providerId: "501", name: "Benfica" }),
      })],
    }));

    assert.equal(countRows(sqlite, "fixtures"), 3);
    const rows = sqlite
      .prepare("SELECT api_football_fixture_id, football_data_match_id FROM fixtures")
      .all()
      .map((row) => ({ ...row }));
    // The identical kickoff/round pair must not merge while the home-team
    // identity is unresolved.
    assert.deepEqual(rows, [
      { api_football_fixture_id: "501", football_data_match_id: null },
      { api_football_fixture_id: "502", football_data_match_id: null },
      { api_football_fixture_id: null, football_data_match_id: "503" },
    ]);
  });
});

test("different knockout stages within 36h stay two fixtures", async () => {
  await withDatabase(async ({ sqlite }) => {
    // "Semi-finals" contains "final" as a substring, but it is not the final.
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_champions_league",
          provider: "api_football",
          fixtures: [fixture({
            provider: "api_football",
            id: "601",
            competitionId: "cmp_champions_league",
            kickoffAt: "2026-05-30T18:00:00.000Z",
            round: "Final",
          })],
        }),
        syncResult({
          competitionId: "cmp_champions_league",
          provider: "football_data",
          fixtures: [fixture({
            provider: "football_data",
            id: "602",
            competitionId: "cmp_champions_league",
            kickoffAt: "2026-05-30T22:00:00.000Z",
            round: "Semi-finals",
          })],
        }),
      ],
    }));

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "Final and Semi-final are distinct matches even four hours apart",
    );
  });
});

test("a missing round number is not enough evidence to merge", async () => {
  await withDatabase(async ({ sqlite }) => {
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture({
            provider: "api_football",
            id: "701",
            kickoffAt: "2026-09-20T18:00:00.000Z",
            round: "Matchday 5",
          })],
        }),
        syncResult({
          competitionId: "cmp_laliga",
          provider: "football_data",
          fixtures: [fixture({
            provider: "football_data",
            id: "702",
            kickoffAt: "2026-09-20T18:05:00.000Z",
            round: "Matchday",
          })],
        }),
      ],
    }));

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "a round without a matchday number must not bind to a numbered round",
    );
  });
});

test("a generic group stage is not merged with a named group", async () => {
  await withDatabase(async ({ sqlite }) => {
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_champions_league",
          provider: "api_football",
          fixtures: [fixture({
            provider: "api_football",
            id: "711",
            competitionId: "cmp_champions_league",
            kickoffAt: "2026-09-20T18:00:00.000Z",
            round: "Group A - 2",
          })],
        }),
        syncResult({
          competitionId: "cmp_champions_league",
          provider: "football_data",
          fixtures: [fixture({
            provider: "football_data",
            id: "712",
            competitionId: "cmp_champions_league",
            kickoffAt: "2026-09-20T18:05:00.000Z",
            round: "Group Stage - 2",
          })],
        }),
      ],
    }));

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "a generic group stage does not prove which group a fixture belongs to",
    );
  });
});
test("a numberless league round is not enough to merge", async () => {
  await withDatabase(async ({ sqlite }) => {
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture({
            provider: "api_football",
            id: "801",
            kickoffAt: "2026-09-20T18:00:00.000Z",
            round: "Matchday",
          })],
        }),
        syncResult({
          competitionId: "cmp_laliga",
          provider: "football_data",
          fixtures: [fixture({
            provider: "football_data",
            id: "802",
            kickoffAt: "2026-09-20T18:05:00.000Z",
            round: "Matchday",
          })],
        }),
      ],
    }));

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "a league round without a number does not say which matchday it is",
    );
  });
});

test("a group round without a number is not enough to merge", async () => {
  await withDatabase(async ({ sqlite }) => {
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_champions_league",
          provider: "api_football",
          fixtures: [fixture({
            provider: "api_football",
            id: "811",
            competitionId: "cmp_champions_league",
            kickoffAt: "2026-09-20T18:00:00.000Z",
            round: "Group A",
          })],
        }),
        syncResult({
          competitionId: "cmp_champions_league",
          provider: "football_data",
          fixtures: [fixture({
            provider: "football_data",
            id: "812",
            competitionId: "cmp_champions_league",
            kickoffAt: "2026-09-20T18:05:00.000Z",
            round: "Group A",
          })],
        }),
      ],
    }));

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "group A without a matchday number could be any of the group rounds",
    );
  });
});

test("a generic group stage never merges, even when both sides agree", async () => {
  await withDatabase(async ({ sqlite }) => {
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_champions_league",
          provider: "api_football",
          fixtures: [fixture({
            provider: "api_football",
            id: "821",
            competitionId: "cmp_champions_league",
            kickoffAt: "2026-09-20T18:00:00.000Z",
            round: "Group Stage - 2",
          })],
        }),
        syncResult({
          competitionId: "cmp_champions_league",
          provider: "football_data",
          fixtures: [fixture({
            provider: "football_data",
            id: "822",
            competitionId: "cmp_champions_league",
            kickoffAt: "2026-09-20T18:05:00.000Z",
            round: "Group Stage - 2",
          })],
        }),
      ],
    }));

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "a generic group stage does not prove which group the match belongs to",
    );
  });
});

test("knockout stages that are complete without a number still merge", async () => {
  for (const round of ["Final", "Round of 16"]) {
    await withDatabase(async ({ sqlite }) => {
      await harness.modules.ingest.ingestMatchSync(syncPayload({
        results: [
          syncResult({
            competitionId: "cmp_champions_league",
            provider: "api_football",
            fixtures: [fixture({
              provider: "api_football",
              id: "831",
              competitionId: "cmp_champions_league",
              kickoffAt: "2026-05-30T18:00:00.000Z",
              round,
            })],
          }),
          syncResult({
            competitionId: "cmp_champions_league",
            provider: "football_data",
            fixtures: [fixture({
              provider: "football_data",
              id: "832",
              competitionId: "cmp_champions_league",
              kickoffAt: "2026-05-30T18:05:00.000Z",
              round,
            })],
          }),
        ],
      }));

      assert.equal(
        countRows(sqlite, "fixtures"),
        1,
        `${round} names the whole round and must merge`,
      );
      const row = sqlite.prepare("SELECT * FROM fixtures").get();
      assert.equal(row.api_football_fixture_id, "831");
      assert.equal(row.football_data_match_id, "832");
    });
  }
});

test("generic stages without a number never merge, even when both sides agree", async () => {
  for (const round of ["Play-off", "Qualification", "Preliminary round", "Knockout stage"]) {
    await withDatabase(async ({ sqlite }) => {
      await harness.modules.ingest.ingestMatchSync(syncPayload({
        results: [
          syncResult({
            competitionId: "cmp_champions_league",
            provider: "api_football",
            fixtures: [fixture({
              provider: "api_football",
              id: "841",
              competitionId: "cmp_champions_league",
              kickoffAt: "2026-07-01T18:00:00.000Z",
              round,
            })],
          }),
          syncResult({
            competitionId: "cmp_champions_league",
            provider: "football_data",
            fixtures: [fixture({
              provider: "football_data",
              id: "842",
              competitionId: "cmp_champions_league",
              kickoffAt: "2026-07-01T18:05:00.000Z",
              round,
            })],
          }),
        ],
      }));

      assert.equal(
        countRows(sqlite, "fixtures"),
        2,
        `${round} without a number does not say which stage the match is`,
      );
    });
  }
});
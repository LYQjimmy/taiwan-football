// Defect D-09 (audit M-30): World Cup qualifying fans out into seven
// API-Football league requests but was counted once. One success plus six
// failures used to mark the whole competition as succeeded, so the run status
// was "succeeded" and no failure reason reached the sync record.
//
// This file covers the sidecar -> ingest -> public API path end to end, plus
// the all-succeeded, all-failed and legitimate-empty cases. Everything is
// offline: provider responses are fixtures and `node:sqlite` backs D1.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  apiFootballFixture,
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballTeam,
  clearDatabase,
  countRows,
  providerRouter,
  runSidecar,
  startHarness,
  syncPayload,
  syncResult,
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

const WCQ_LEAGUE_IDS = new Set([29, 30, 31, 32, 33, 34, 37]);

const FIXED_NOW = new Date("2026-09-01T00:00:00.000Z");
const CURRENT_SEASON = {
  year: 2026,
  start: "2026-08-01",
  end: "2027-05-31",
  current: true,
};
const PAST_SEASON = {
  year: 2025,
  start: "2025-08-01",
  end: "2026-05-31",
};
const KICKOFF = "2026-09-11T18:00:00.000Z";

function competitionIds() {
  return harness.modules.catalog.COMPETITIONS.map((competition) => competition.id);
}

test("WCQ with one successful and six failed leagues is partial end to end", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: FIXED_NOW });
  try {
    await withDatabase(async ({ sqlite }) => {
      // Only World Cup qualifying leagues overlap the fixed window, so the run
      // fans out into exactly seven fixture requests. Every other competition
      // resolves to a successful empty season and stays fully succeeded.
      const leagueEntries = harness.modules.catalog.COMPETITIONS.flatMap(
        (competition) =>
          (competition.apiFootballFixtureLeagueIds ?? [competition.apiFootballId])
            .map((leagueId) => apiFootballLeagueEntry({
              leagueId,
              seasons: [WCQ_LEAGUE_IDS.has(leagueId) ? CURRENT_SEASON : PAST_SEASON],
            })),
      );

      const overrides = {
        leagues: () => ({ body: apiFootballLeagues(leagueEntries) }),
        fixtures: (url) => {
          const leagueId = Number(url.searchParams.get("league"));
          if (leagueId === 29) {
            return {
              body: apiFootballFixtures([
                apiFootballFixture({
                  id: 9001,
                  leagueId: 29,
                  date: KICKOFF,
                  status: "NS",
                  round: "Qualification",
                  home: apiFootballTeam({ id: 10, name: "Japan" }),
                  away: apiFootballTeam({ id: 11, name: "Korea Republic" }),
                }),
              ]),
            };
          }
          return {
            body: apiFootballFixtures([], {
              errors: { requests: "rate limit reached" },
            }),
          };
        },
      };

      let ingestSummary = null;
      const { result, payload, calls } = await runSidecar(harness, {
        now: FIXED_NOW,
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
      assert.equal(calls.filter((call) => call.method === "POST").length, 1);

      const qualifying = payload.results.filter(
        (item) =>
          item.competitionId === "cmp_world_cup_qualifiers" &&
          item.provider === "api_football",
      );
      assert.equal(qualifying.length, 7);
      assert.equal(qualifying.filter((item) => item.success).length, 1);
      for (const failed of qualifying.filter((item) => !item.success)) {
        assert.equal(failed.errorClass, "provider_quota");
      }

      assert.equal(ingestSummary.ok, true);
      assert.equal(ingestSummary.status, "partial");
      assert.equal(ingestSummary.competitionsSucceeded, 12);
      assert.equal(ingestSummary.competitionsPartial, 1);
      assert.equal(ingestSummary.competitionsFailed, 1);
      assert.equal(ingestSummary.fixturesReceived, 1);

      const run = sqlite.prepare("SELECT * FROM fixture_sync_runs").get();
      assert.equal(run.status, "partial");
      assert.equal(run.competitions_succeeded, 12);
      assert.equal(run.competitions_failed, 1);
      assert.equal(run.fixtures_received, 1);
      const reasons = JSON.parse(run.error_summary);
      assert.equal(reasons.length, 6);
      for (const reason of reasons) {
        assert.equal(reason, "cmp_world_cup_qualifiers:api_football:provider_quota");
      }

      assert.equal(countRows(sqlite, "fixtures"), 1);
      const response = await harness.modules.apiRoute.GET(
        new Request("https://example.test/api/matches?competition=world-cup-qualifiers"),
      );
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.unavailable, false);
      assert.equal(body.fixtures.length, 1);
      assert.equal(body.fixtures[0].homeTeam.name, "Japan");
      // The internal reason list stays in fixture_sync_runs, never in the
      // public payload.
      assert.equal("error_summary" in body, false);
      assert.equal(JSON.stringify(body).includes("provider_quota"), false);
    });
  } finally {
    t.mock.timers.reset();
  }
});

test("all competitions succeeded, including legitimate empty fixtures", async () => {
  await withDatabase(async ({ sqlite }) => {
    const results = competitionIds().map((competitionId) =>
      syncResult({ competitionId, provider: "api_football", fixtures: [] }));
    const summary = await harness.modules.ingest.ingestMatchSync(
      syncPayload({ results }),
    );

    assert.equal(summary.status, "succeeded");
    assert.equal(summary.competitionsSucceeded, 13);
    assert.equal(summary.competitionsPartial, 0);
    assert.equal(summary.competitionsFailed, 0);
    assert.equal(summary.fixturesReceived, 0);

    const run = sqlite.prepare("SELECT * FROM fixture_sync_runs").get();
    assert.equal(run.status, "succeeded");
    assert.equal(run.competitions_succeeded, 13);
    assert.equal(run.competitions_failed, 0);
    assert.equal(run.error_summary, null);
    assert.equal(countRows(sqlite, "fixtures"), 0);
  });
});

test("all competitions failed is reported as failed without inventing fixtures", async () => {
  await withDatabase(async ({ sqlite }) => {
    const results = competitionIds().map((competitionId) =>
      syncResult({
        competitionId,
        provider: "api_football",
        success: false,
        errorClass: "provider_quota",
      }));
    const summary = await harness.modules.ingest.ingestMatchSync(
      syncPayload({ results }),
    );

    assert.equal(summary.status, "failed");
    assert.equal(summary.competitionsSucceeded, 0);
    assert.equal(summary.competitionsPartial, 0);
    assert.equal(summary.competitionsFailed, 13);
    assert.equal(summary.fixturesReceived, 0);

    const run = sqlite.prepare("SELECT * FROM fixture_sync_runs").get();
    assert.equal(run.status, "failed");
    assert.equal(run.competitions_succeeded, 0);
    assert.equal(run.competitions_failed, 13);
    assert.equal(JSON.parse(run.error_summary).length, 13);
    assert.equal(countRows(sqlite, "fixtures"), 0);
  });
});

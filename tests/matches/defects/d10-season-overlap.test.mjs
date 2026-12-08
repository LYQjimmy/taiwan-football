// Defect D-10 (audit M-04): the sidecar picks exactly one season per league,
// even when two seasons overlap the 42-day window (typical around 1 July).
// The second season is never requested, so its fixtures are silently absent
// while the run reports success with fixtures: [].
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  apiFootballFixtures,
  apiFootballLeagueEntry,
  apiFootballLeagues,
  apiFootballSeason,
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

test("D-10: every season overlapping the window must be queried", async () => {
  const { calls } = await runSidecar(harness, {
    now: new Date("2026-06-25T00:00:00.000Z"),
    overrides: {
      leagues: () => ({
        body: apiFootballLeagues([
          apiFootballLeagueEntry({
            leagueId: 39,
            seasons: [
              // Ends 30 June, inside the window that starts 25 June.
              apiFootballSeason({ year: 2024, start: "2024-07-01", end: "2026-06-30" }),
              // Starts 1 July, still inside the same 42-day window.
              apiFootballSeason({ year: 2026, start: "2026-07-01", end: "2027-06-30" }),
            ],
          }),
        ]),
      }),
      fixtures: () => ({ body: apiFootballFixtures([]) }),
    },
  });

  const requestedSeasons = calls
    .filter((call) => call.pathname === "/fixtures")
    .map((call) => call.searchParams.season)
    .sort();

  assert.deepEqual(
    requestedSeasons,
    ["2024", "2026"],
    "both overlapping seasons must be requested",
  );
});

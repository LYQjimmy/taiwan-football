// Defect D-04 (audit M-21, M-22): fixture identity and kickoff authority are
// conflated. Identity is "same teams + within 36 hours", so when a match is
// postponed by three days the two providers' copies never merge and the
// product shows the same postponed match twice.
//
// The scenario deliberately separates the two concerns:
//
//   1. identity   — API-Football and football-data describe the same postponed
//                   fixture three days apart; it must resolve to ONE row that
//                   carries both provider IDs.
//   2. authority  — the kickoff must follow the primary provider (API-Football),
//                   not simply the later timestamp. football-data's later value
//                   must not win, while an explicit reschedule reported by
//                   API-Football must replace the stale kickoff.
//
// The providers' kickoffs differ by 72h, which is outside the 36h window, so
// the merge cannot be "proven" by time proximity alone.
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

function postponedFixture(provider, providerFixtureId, kickoffAt) {
  return normalizedFixture({
    provider,
    providerFixtureId,
    competitionId: "cmp_laliga",
    kickoffAt,
    status: "postponed",
    round: "Matchday 5",
    home: HOME,
    away: AWAY,
  });
}

function ingestPostponedPair({ apiKickoff, footballDataKickoff, completedAt }) {
  const results = [];
  if (apiKickoff) {
    results.push(syncResult({
      competitionId: "cmp_laliga",
      provider: "api_football",
      fixtures: [postponedFixture("api_football", "111", apiKickoff)],
    }));
  }
  if (footballDataKickoff) {
    results.push(syncResult({
      competitionId: "cmp_laliga",
      provider: "football_data",
      fixtures: [postponedFixture("football_data", "222", footballDataKickoff)],
    }));
  }
  return harness.modules.ingest.ingestMatchSync(syncPayload({
    completedAt,
    results,
  }));
}

test("D-04: a postponed match stays one fixture and follows the primary provider", async () => {
  await withDatabase(async ({ sqlite }) => {
    // Run 1: both providers report the same postponed fixture. The primary
    // provider keeps the original slot; football-data proposes a later date.
    await ingestPostponedPair({
      apiKickoff: "2026-09-20T18:00:00.000Z",
      footballDataKickoff: "2026-09-23T18:00:00.000Z",
      completedAt: "2026-09-18T00:01:00.000Z",
    });

    assert.equal(
      countRows(sqlite, "fixtures"),
      1,
      "a match postponed by three days must resolve to one fixture, not a duplicate",
    );

    const merged = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(merged.api_football_fixture_id, "111");
    assert.equal(merged.football_data_match_id, "222");
    assert.equal(merged.status, "postponed");
    assert.equal(
      merged.kickoff_at,
      "2026-09-20T18:00:00.000Z",
      "the later kickoff from the non-authoritative provider must not decide the schedule",
    );

    // Run 2: the primary provider announces the actual reschedule while
    // football-data is still stale. The new kickoff must be applied, and the
    // cross-provider link must survive the update.
    await ingestPostponedPair({
      apiKickoff: "2026-09-24T18:00:00.000Z",
      footballDataKickoff: "2026-09-23T18:00:00.000Z",
      completedAt: "2026-09-19T00:01:00.000Z",
    });

    assert.equal(countRows(sqlite, "fixtures"), 1);
    const rescheduled = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(rescheduled.status, "postponed");
    assert.equal(
      rescheduled.kickoff_at,
      "2026-09-24T18:00:00.000Z",
      "the primary provider's rescheduled kickoff must replace the stale one",
    );
    assert.equal(rescheduled.api_football_fixture_id, "111");
    assert.equal(rescheduled.football_data_match_id, "222");
  });
});

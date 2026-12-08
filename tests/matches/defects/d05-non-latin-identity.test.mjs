// Defect D-05 (audit M-16): canonicalTeamKey strips every non-Latin character.
// Two Chinese team names therefore both become "" and resolve to the same
// row. Ingest then builds a fixture whose home and away team are identical,
// which the schema rejects, so the whole sync batch fails and no match at all
// is stored for that competition.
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

test("D-05: non-Latin team names must keep distinct identities", async () => {
  await withDatabase(async ({ sqlite }) => {
    const payload = syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_asian_cup",
          provider: "api_football",
          fixtures: [normalizedFixture({
            provider: "api_football",
            providerFixtureId: "310",
            competitionId: "cmp_asian_cup",
            kickoffAt: "2026-09-20T12:00:00.000Z",
            round: "Group A",
            home: normalizedTeam({ providerId: "10", name: "日本" }),
            away: normalizedTeam({ providerId: "11", name: "韓國" }),
          })],
        }),
      ],
    });

    // Today this throws a schema CHECK failure while resolving both names to
    // the same canonical key.
    await harness.modules.ingest.ingestMatchSync(payload);

    assert.equal(countRows(sqlite, "teams"), 2);
    assert.equal(countRows(sqlite, "fixtures"), 1);
    const row = sqlite.prepare("SELECT home_team_id, away_team_id FROM fixtures").get();
    assert.notEqual(row.home_team_id, row.away_team_id);
  });
});

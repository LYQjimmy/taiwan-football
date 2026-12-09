// Regression tests for D-05 (audit M-16): canonicalTeamKey stripped every
// non-Latin character, so "日本" and "韓國" both became "" and collided on
// teams_canonical_key_unique. Ingest then resolved both sides of a fixture to
// one team and the batch failed on fixtures_distinct_teams_check.
//
// The canonical key now keeps letters from every script, stays non-empty, and
// is still stable across replays.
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
  harness = await startHarness(["normalize", "ingest"]);
});

after(async () => {
  await harness?.close();
});

function fixture(overrides = {}) {
  return normalizedFixture({
    provider: "api_football",
    providerFixtureId: "310",
    competitionId: "cmp_asian_cup",
    kickoffAt: "2026-09-20T12:00:00.000Z",
    round: "Group A",
    home: normalizedTeam({ providerId: "10", name: "日本" }),
    away: normalizedTeam({ providerId: "11", name: "韓國" }),
    ...overrides,
  });
}

function payload() {
  return syncPayload({
    results: [
      syncResult({
        competitionId: "cmp_asian_cup",
        provider: "api_football",
        fixtures: [fixture()],
      }),
    ],
  });
}

test("non-Latin team names keep distinct, non-empty canonical keys", async () => {
  const { canonicalTeamKey } = harness.modules.normalize;

  assert.equal(canonicalTeamKey("日本"), "日本");
  assert.equal(canonicalTeamKey("韓國"), "韓國");
  assert.notEqual(canonicalTeamKey("日本"), canonicalTeamKey("韓國"));

  // Other scripts survive.
  assert.equal(canonicalTeamKey("Зенит"), "зенит");
  assert.equal(canonicalTeamKey("한국"), "한국");

  // Latin accents are still folded for matching (regression: D-02).
  assert.equal(canonicalTeamKey("München"), "munchen");
  assert.equal(canonicalTeamKey("Mönchengladbach"), "monchengladbach");

  // Greek marks are semantic, so they are preserved rather than folded.
  const nfc = (value) => value.normalize("NFC");
  assert.equal(canonicalTeamKey("Παναθηναϊκός"), nfc("παναθηναϊκός"));
  assert.notEqual(canonicalTeamKey("Παναθηναϊκός"), canonicalTeamKey("Παναθηναικος"));

  // Japanese voiced-sound marks are part of the letter. Stripping them would
  // merge が with か, ガ with カ, パ with ハ and ヴ with ウ.
  assert.equal(canonicalTeamKey("が"), nfc("が"));
  assert.equal(canonicalTeamKey("ガ"), nfc("ガ"));
  assert.notEqual(canonicalTeamKey("が"), canonicalTeamKey("か"));
  assert.notEqual(canonicalTeamKey("ガ"), canonicalTeamKey("カ"));
  assert.notEqual(canonicalTeamKey("パ"), canonicalTeamKey("ハ"));
  assert.notEqual(canonicalTeamKey("ヴ"), canonicalTeamKey("ウ"));

  // Precomposed and decomposed input for the same kana agree.
  assert.equal(canonicalTeamKey("が"), canonicalTeamKey("か\u3099"));

  // Never empty, even when the name has no letters or digits at all.
  for (const name of ["---", "!!!", "   "]) {
    assert.ok(canonicalTeamKey(name).length > 0, `empty canonical key for ${JSON.stringify(name)}`);
  }
});

test("a non-Latin fixture is stored with two teams and one match", async () => {
  await withDatabase(async ({ sqlite }) => {
    const input = payload();
    const parsed = harness.modules.normalize.parseMatchSyncPayload(input);

    await harness.modules.ingest.ingestMatchSync(parsed);

    assert.equal(countRows(sqlite, "teams"), 2);
    assert.equal(countRows(sqlite, "fixtures"), 1);
    const row = sqlite.prepare("SELECT home_team_id, away_team_id FROM fixtures").get();
    assert.notEqual(row.home_team_id, row.away_team_id);

    const teams = sqlite
      .prepare("SELECT canonical_key, name FROM teams ORDER BY canonical_key")
      .all()
      .map((team) => ({ ...team }));
    assert.deepEqual(teams, [
      { canonical_key: "日本", name: "日本" },
      { canonical_key: "韓國", name: "韓國" },
    ]);
  });
});

test("replaying non-Latin fixtures is idempotent", async () => {
  await withDatabase(async ({ sqlite }) => {
    const parsed = harness.modules.normalize.parseMatchSyncPayload(payload());

    await harness.modules.ingest.ingestMatchSync(parsed);
    await harness.modules.ingest.ingestMatchSync(parsed);
    await harness.modules.ingest.ingestMatchSync(parsed);

    assert.equal(countRows(sqlite, "teams"), 2);
    assert.equal(countRows(sqlite, "fixtures"), 1);
    const keys = sqlite
      .prepare("SELECT canonical_key FROM teams ORDER BY canonical_key")
      .all()
      .map((team) => team.canonical_key);
    assert.deepEqual(keys, ["日本", "韓國"]);
  });
});

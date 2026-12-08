// Team identity edge cases around the D-02 / D-05 fix.
//
// The rules under test:
//   * provider IDs win: a different ID for the same display name is a
//     different club and must never be merged by name similarity;
//   * youth, reserve and women's sides keep their own keys because the
//     normaliser does not strip those markers;
//   * names are not transliterated across scripts, so Latin and CJK names for
//     the same club stay separate unless the provider ID (or a controlled
//     alias) links them.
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

function fixture(id, home, away) {
  return normalizedFixture({
    provider: "api_football",
    providerFixtureId: id,
    competitionId: "cmp_laliga",
    kickoffAt: "2026-09-20T18:00:00.000Z",
    round: "Matchday 5",
    home,
    away,
  });
}

function team(providerId, name) {
  return normalizedTeam({ providerId, name });
}

function parsedPayload(fixtures) {
  return harness.modules.normalize.parseMatchSyncPayload(syncPayload({
    results: [syncResult({
      competitionId: "cmp_laliga",
      provider: "api_football",
      fixtures,
    })],
  }));
}

test("the same name with different provider IDs stays two clubs", async () => {
  await withDatabase(async ({ sqlite }) => {
    const payload = parsedPayload([
      fixture("111", team("1", "Sporting"), team("2", "Benfica")),
      fixture("222", team("3", "Sporting"), team("4", "Porto")),
    ]);

    await harness.modules.ingest.ingestMatchSync(payload);
    await harness.modules.ingest.ingestMatchSync(payload);

    assert.equal(countRows(sqlite, "teams"), 4, "two different Sporting clubs must not merge");
    assert.equal(countRows(sqlite, "fixtures"), 2);

    const sporting = sqlite
      .prepare("SELECT canonical_key, api_football_id FROM teams WHERE name = 'Sporting' ORDER BY api_football_id")
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(sporting, [
      { canonical_key: "sporting", api_football_id: "1" },
      { canonical_key: "sporting#api_football:3", api_football_id: "3" },
    ]);
  });
});

test("youth, reserve and women's sides never merge with the senior team", async () => {
  await withDatabase(async ({ sqlite }) => {
    const { canonicalTeamKey } = harness.modules.normalize;
    assert.notEqual(canonicalTeamKey("Manchester United"), canonicalTeamKey("Manchester United U21"));
    assert.notEqual(canonicalTeamKey("Manchester United"), canonicalTeamKey("Manchester United Women"));
    assert.notEqual(canonicalTeamKey("Bayern Munich"), canonicalTeamKey("Bayern Munich II"));
    assert.notEqual(canonicalTeamKey("Barcelona"), canonicalTeamKey("Barcelona Femení"));

    const payload = parsedPayload([
      fixture("301", team("10", "Manchester United"), team("20", "Chelsea")),
      fixture("302", team("11", "Manchester United U21"), team("21", "Chelsea U21")),
      fixture("303", team("12", "Manchester United Women"), team("22", "Chelsea Women")),
    ]);

    await harness.modules.ingest.ingestMatchSync(payload);

    assert.equal(countRows(sqlite, "teams"), 6, "each side must keep its own identity");
    assert.equal(countRows(sqlite, "fixtures"), 3);

    const keys = sqlite
      .prepare("SELECT canonical_key FROM teams WHERE name LIKE 'Manchester United%' ORDER BY canonical_key")
      .all()
      .map((row) => row.canonical_key);
    assert.deepEqual(keys, [
      "manchester united",
      "manchester united u21",
      "manchester united women",
    ]);
  });
});

test("Latin and CJK names are not merged without a provider link", async () => {
  await withDatabase(async ({ sqlite }) => {
    const payload = parsedPayload([
      fixture("401", team("30", "Japan"), team("31", "Korea Republic")),
      fixture("402", team("32", "日本"), team("33", "韓国")),
    ]);

    await harness.modules.ingest.ingestMatchSync(payload);

    assert.equal(countRows(sqlite, "teams"), 4, "different scripts must not be force-merged");
    assert.equal(countRows(sqlite, "fixtures"), 2);
    const keys = sqlite
      .prepare("SELECT canonical_key FROM teams ORDER BY canonical_key")
      .all()
      .map((row) => row.canonical_key);
    assert.deepEqual(keys, ["japan", "korea republic", "日本", "韓国"]);
  });
});

test("the provider ID anchors identity across name and script changes", async () => {
  await withDatabase(async ({ sqlite }) => {
    await harness.modules.ingest.ingestMatchSync(parsedPayload([
      fixture("501", team("30", "Japan"), team("31", "Korea Republic")),
    ]));
    await harness.modules.ingest.ingestMatchSync(parsedPayload([
      fixture("501", team("30", "日本"), team("31", "韓国")),
    ]));

    assert.equal(countRows(sqlite, "teams"), 2, "a provider ID must keep the same row");
    assert.equal(countRows(sqlite, "fixtures"), 1);
    const japan = sqlite
      .prepare("SELECT canonical_key, name, api_football_id FROM teams WHERE api_football_id = '30'")
      .get();
    assert.equal(japan.canonical_key, "japan");
    assert.equal(japan.name, "日本");
  });
});

// Identity review follow-ups R-01 and R-02.
//
// R-01: a cross-provider name-only match is only safe when exactly one
//       same-name team is known. If several same-name teams exist, the new
//       provider ID must not be bound to one of them arbitrarily; it gets its
//       own provider-scoped row. Known single-candidate mappings and replays
//       keep working.
//
// R-02: a provider-scoped duplicate must not inherit the verified Chinese
//       translation of the base team it happens to share a name with.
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

function fixture(provider, id, kickoffAt, home, away) {
  return normalizedFixture({
    provider,
    providerFixtureId: id,
    competitionId: "cmp_laliga",
    kickoffAt,
    round: "Matchday 5",
    home,
    away,
  });
}

function team(providerId, name) {
  return normalizedTeam({ providerId, name });
}

function payload(provider, fixtures) {
  return harness.modules.normalize.parseMatchSyncPayload(syncPayload({
    results: [syncResult({
      competitionId: "cmp_laliga",
      provider,
      fixtures,
    })],
  }));
}

test("R-01: a cross-provider name with several same-name teams is not bound arbitrarily", async () => {
  await withDatabase(async ({ sqlite }) => {
    const api = payload("api_football", [
      fixture("api_football", "101", "2026-09-20T18:00:00.000Z", team("1", "Sporting"), team("2", "Benfica")),
      fixture("api_football", "102", "2026-09-21T18:00:00.000Z", team("3", "Sporting"), team("4", "Porto")),
    ]);
    const footballData = payload("football_data", [
      fixture("football_data", "5001", "2026-09-22T18:00:00.000Z", team("500", "Sporting"), team("501", "Braga")),
    ]);

    await harness.modules.ingest.ingestMatchSync(api);
    // Two distinct "Sporting" teams now exist, so the football-data team has
    // no evidence that would justify binding it to either one.
    await harness.modules.ingest.ingestMatchSync(footballData);

    assert.equal(countRows(sqlite, "teams"), 6);
    assert.equal(countRows(sqlite, "fixtures"), 3);

    const sporting = sqlite
      .prepare(`
        SELECT canonical_key, api_football_id, football_data_id
        FROM teams WHERE canonical_key LIKE 'sporting%'
        ORDER BY canonical_key
      `)
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(sporting, [
      {
        canonical_key: "sporting",
        api_football_id: "1",
        football_data_id: null,
      },
      {
        canonical_key: "sporting#api_football:3",
        api_football_id: "3",
        football_data_id: null,
      },
      {
        canonical_key: "sporting#football_data:500",
        api_football_id: null,
        football_data_id: "500",
      },
    ]);

    // Replaying every payload must resolve the same rows, not create more.
    for (const input of [api, footballData, api, footballData]) {
      await harness.modules.ingest.ingestMatchSync(input);
    }
    assert.equal(countRows(sqlite, "teams"), 6);
    assert.equal(countRows(sqlite, "fixtures"), 3);
    const replayed = sqlite
      .prepare("SELECT canonical_key FROM teams ORDER BY canonical_key")
      .all()
      .map((row) => row.canonical_key);
    assert.deepEqual(replayed, [
      "benfica",
      "braga",
      "porto",
      "sporting",
      "sporting#api_football:3",
      "sporting#football_data:500",
    ]);
  });
});

test("R-02: a scoped same-name team never inherits a verified translation", async () => {
  await withDatabase(async ({ sqlite }) => {
    const original = payload("api_football", [
      fixture("api_football", "201", "2026-09-20T18:00:00.000Z", team("529", "Barcelona"), team("530", "Sevilla")),
    ]);
    const other = payload("api_football", [
      fixture("api_football", "202", "2026-09-21T18:00:00.000Z", team("9999", "Barcelona"), team("531", "Valencia")),
    ]);
    const crossProvider = payload("football_data", [
      fixture("football_data", "6001", "2026-09-22T18:00:00.000Z", team("600", "Barcelona"), team("601", "Villarreal")),
    ]);

    await harness.modules.ingest.ingestMatchSync(original);
    await harness.modules.ingest.ingestMatchSync(other);
    await harness.modules.ingest.ingestMatchSync(crossProvider);

    const rows = sqlite
      .prepare(`
        SELECT canonical_key, name_zh, translation_status
        FROM teams WHERE canonical_key LIKE 'barcelona%'
        ORDER BY canonical_key
      `)
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      {
        canonical_key: "barcelona",
        name_zh: "巴塞隆納",
        translation_status: "verified",
      },
      {
        canonical_key: "barcelona#api_football:9999",
        name_zh: null,
        translation_status: "missing",
      },
      {
        canonical_key: "barcelona#football_data:600",
        name_zh: null,
        translation_status: "missing",
      },
    ]);

    // Replays must not backfill the base translation into the scoped rows.
    for (const input of [original, other, crossProvider, other, crossProvider]) {
      await harness.modules.ingest.ingestMatchSync(input);
    }
    const replayed = sqlite
      .prepare(`
        SELECT canonical_key, name_zh, translation_status
        FROM teams WHERE canonical_key LIKE 'barcelona%'
        ORDER BY canonical_key
      `)
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(replayed, rows);
  });
});

test("R-01: a known single-candidate mapping is kept and stays idempotent", async () => {
  await withDatabase(async ({ sqlite }) => {
    const api = payload("api_football", [
      fixture("api_football", "301", "2026-09-20T18:00:00.000Z", team("529", "Barcelona"), team("530", "Sevilla")),
    ]);
    // "FC Barcelona" normalises to the same base key and is the only candidate,
    // so this cross-provider mapping is legitimate and must be preserved.
    const footballData = payload("football_data", [
      fixture("football_data", "7001", "2026-09-20T18:00:00.000Z", team("5", "FC Barcelona"), team("6", "Sevilla FC")),
    ]);
    // A different football-data ID with the same name must stay separate.
    const secondFootballData = payload("football_data", [
      fixture("football_data", "7002", "2026-09-21T18:00:00.000Z", team("7", "Barcelona"), team("8", "Valencia")),
    ]);

    await harness.modules.ingest.ingestMatchSync(api);
    await harness.modules.ingest.ingestMatchSync(footballData);
    await harness.modules.ingest.ingestMatchSync(secondFootballData);

    const base = sqlite
      .prepare("SELECT canonical_key, name_zh, translation_status, api_football_id, football_data_id FROM teams WHERE canonical_key = 'barcelona'")
      .get();
    assert.deepEqual({ ...base }, {
      canonical_key: "barcelona",
      name_zh: "巴塞隆納",
      translation_status: "verified",
      api_football_id: "529",
      football_data_id: "5",
    });
    const scoped = sqlite
      .prepare("SELECT canonical_key, name_zh, translation_status, football_data_id FROM teams WHERE canonical_key = 'barcelona#football_data:7'")
      .get();
    assert.deepEqual({ ...scoped }, {
      canonical_key: "barcelona#football_data:7",
      name_zh: null,
      translation_status: "missing",
      football_data_id: "7",
    });

    for (const input of [api, footballData, secondFootballData, footballData, secondFootballData]) {
      await harness.modules.ingest.ingestMatchSync(input);
    }
    assert.equal(countRows(sqlite, "teams"), 4);
    assert.equal(countRows(sqlite, "fixtures"), 2);
    const baseAgain = sqlite
      .prepare("SELECT api_football_id, football_data_id, name_zh FROM teams WHERE canonical_key = 'barcelona'")
      .get();
    assert.deepEqual({ ...baseAgain }, {
      api_football_id: "529",
      football_data_id: "5",
      name_zh: "巴塞隆納",
    });
  });
});

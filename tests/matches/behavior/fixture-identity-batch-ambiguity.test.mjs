// Review follow-up R-02: candidate ambiguity must be checked in both
// directions for the whole batch before anything is bound. One-to-many,
// many-to-one and many-to-many candidate sets used to resolve differently
// depending on which fixture happened to be processed first.
//
// A merge is now applied only to a one-to-one pairing: the incoming fixture
// must name exactly one candidate and no other incoming fixture may claim that
// candidate. Everything else is stored separately, and replay stays idempotent.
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

function team(provider, providerId, name) {
  return normalizedTeam({ providerId, name });
}

function fixture(provider, providerFixtureId, kickoffAt, round = "Matchday 5") {
  return normalizedFixture({
    provider,
    providerFixtureId,
    competitionId: "cmp_laliga",
    kickoffAt,
    status: "scheduled",
    round,
    home: team(provider, provider === "api_football" ? "541" : "86", "Real Madrid"),
    away: team(provider, provider === "api_football" ? "529" : "81", "Barcelona"),
  });
}

async function ingestBatch(groups, completedAt) {
  await harness.modules.ingest.ingestMatchSync(syncPayload({
    completedAt,
    results: groups.map(([provider, fixtures]) =>
      syncResult({ competitionId: "cmp_laliga", provider, fixtures })),
  }));
}

function bindings(sqlite) {
  return sqlite
    .prepare(`
      SELECT api_football_fixture_id, football_data_match_id
      FROM fixtures
      ORDER BY COALESCE(api_football_fixture_id, football_data_match_id)
    `)
    .all()
    .map((row) => ({ ...row }));
}

test("two API-Football fixtures cannot both bind to one football-data row", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestBatch([
      ["football_data", [fixture("football_data", "700", "2026-09-20T18:00:00.000Z")]],
    ], "2026-09-18T00:01:00.000Z");
    await ingestBatch([
      ["api_football", [
        fixture("api_football", "701", "2026-09-20T18:00:00.000Z"),
        fixture("api_football", "702", "2026-09-20T20:00:00.000Z"),
      ]],
    ], "2026-09-18T00:02:00.000Z");

    assert.equal(
      countRows(sqlite, "fixtures"),
      3,
      "the existing row is claimed twice, so none of the API fixtures may bind",
    );
    assert.deepEqual(bindings(sqlite), [
      { api_football_fixture_id: null, football_data_match_id: "700" },
      { api_football_fixture_id: "701", football_data_match_id: null },
      { api_football_fixture_id: "702", football_data_match_id: null },
    ]);
  });
});

test("two football-data fixtures cannot both bind to one API-Football row", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestBatch([
      ["api_football", [fixture("api_football", "800", "2026-09-20T18:00:00.000Z")]],
    ], "2026-09-18T00:01:00.000Z");
    await ingestBatch([
      ["football_data", [
        fixture("football_data", "801", "2026-09-20T18:05:00.000Z"),
        fixture("football_data", "802", "2026-09-20T20:00:00.000Z"),
      ]],
    ], "2026-09-18T00:02:00.000Z");

    assert.equal(
      countRows(sqlite, "fixtures"),
      3,
      "the existing row is claimed twice, so none of the football-data fixtures may bind",
    );
    assert.deepEqual(bindings(sqlite), [
      { api_football_fixture_id: "800", football_data_match_id: null },
      { api_football_fixture_id: null, football_data_match_id: "801" },
      { api_football_fixture_id: null, football_data_match_id: "802" },
    ]);
  });
});

test("input order inside an ambiguous batch does not pick a binding", async () => {
  // Same logical batch, one API-Football fixture and two football-data
  // fixtures, listed in both orders. Neither order may bind either
  // football-data fixture to the API row.
  for (const order of [["801", "802"], ["802", "801"]]) {
    await withDatabase(async ({ sqlite }) => {
      await ingestBatch([
        ["api_football", [fixture("api_football", "800", "2026-09-20T18:00:00.000Z")]],
        ["football_data", order.map((id) => fixture(
          "football_data",
          id,
          id === "801" ? "2026-09-20T18:05:00.000Z" : "2026-09-20T20:00:00.000Z",
        ))],
      ], "2026-09-18T00:01:00.000Z");

      assert.equal(
        countRows(sqlite, "fixtures"),
        3,
        `order ${order.join(",")} must not decide which fixture binds`,
      );
      assert.deepEqual(bindings(sqlite), [
        { api_football_fixture_id: "800", football_data_match_id: null },
        { api_football_fixture_id: null, football_data_match_id: "801" },
        { api_football_fixture_id: null, football_data_match_id: "802" },
      ]);

      // Replaying the ambiguous batch must not merge or duplicate anything.
      await ingestBatch([
        ["api_football", [fixture("api_football", "800", "2026-09-20T18:00:00.000Z")]],
        ["football_data", order.map((id) => fixture(
          "football_data",
          id,
          id === "801" ? "2026-09-20T18:05:00.000Z" : "2026-09-20T20:00:00.000Z",
        ))],
      ], "2026-09-18T00:02:00.000Z");
      assert.equal(countRows(sqlite, "fixtures"), 3);
    });
  }
});

test("one-to-one pairs still merge when both are reported in one batch", async () => {
  await withDatabase(async ({ sqlite }) => {
    // Round 5 and round 6 are each described once by both providers: two
    // unambiguous pairs, even though they share the same teams.
    await ingestBatch([
      ["api_football", [
        fixture("api_football", "901", "2026-09-20T18:00:00.000Z", "Matchday 5"),
        fixture("api_football", "902", "2026-09-21T18:00:00.000Z", "Matchday 6"),
      ]],
      ["football_data", [
        fixture("football_data", "911", "2026-09-20T18:05:00.000Z", "Matchday 5"),
        fixture("football_data", "912", "2026-09-21T18:05:00.000Z", "Matchday 6"),
      ]],
    ], "2026-09-18T00:01:00.000Z");

    assert.equal(countRows(sqlite, "fixtures"), 2);
    const rows = sqlite
      .prepare("SELECT round, api_football_fixture_id, football_data_match_id FROM fixtures ORDER BY round")
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { round: "Matchday 5", api_football_fixture_id: "901", football_data_match_id: "911" },
      { round: "Matchday 6", api_football_fixture_id: "902", football_data_match_id: "912" },
    ]);
  });
});

test("swapping the result order does not change a one-to-one merge", async () => {
  await withDatabase(async ({ sqlite }) => {
    // football-data is listed before API-Football on purpose.
    await ingestBatch([
      ["football_data", [
        fixture("football_data", "911", "2026-09-20T18:05:00.000Z"),
      ]],
      ["api_football", [
        fixture("api_football", "901", "2026-09-20T18:00:00.000Z"),
      ]],
    ], "2026-09-18T00:01:00.000Z");

    assert.equal(countRows(sqlite, "fixtures"), 1);
    const row = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(row.api_football_fixture_id, "901");
    assert.equal(row.football_data_match_id, "911");
    assert.equal(row.kickoff_at, "2026-09-20T18:00:00.000Z");
  });
});

test("a same-batch round update invalidates the snapshot evidence", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestBatch([
      ["api_football", [fixture("api_football", "111", "2026-09-20T18:00:00.000Z", "Matchday 5")]],
    ], "2026-09-18T00:01:00.000Z");

    // The same API fixture is updated to another round in this batch, while a
    // new football-data fixture still matches the old snapshot round. Binding
    // it would attach the wrong match to the updated row.
    await ingestBatch([
      ["api_football", [fixture("api_football", "111", "2026-09-20T18:00:00.000Z", "Matchday 6")]],
      ["football_data", [fixture("football_data", "222", "2026-09-20T18:00:00.000Z", "Matchday 5")]],
    ], "2026-09-18T00:02:00.000Z");

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "the snapshot round conflicts with the same-batch update",
    );
    const rows = sqlite
      .prepare("SELECT round, api_football_fixture_id, football_data_match_id FROM fixtures ORDER BY round")
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { round: "Matchday 5", api_football_fixture_id: null, football_data_match_id: "222" },
      { round: "Matchday 6", api_football_fixture_id: "111", football_data_match_id: null },
    ]);
  });
});

test("a same-batch kickoff move invalidates the snapshot evidence", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestBatch([
      ["api_football", [fixture("api_football", "311", "2026-09-20T18:00:00.000Z")]],
    ], "2026-09-18T00:01:00.000Z");

    // API-Football reschedules the fixture six days out in this same batch.
    // football-data still reports the old slot, which now conflicts.
    await ingestBatch([
      ["api_football", [fixture("api_football", "311", "2026-09-26T18:00:00.000Z")]],
      ["football_data", [fixture("football_data", "312", "2026-09-20T18:00:00.000Z")]],
    ], "2026-09-18T00:02:00.000Z");

    assert.equal(
      countRows(sqlite, "fixtures"),
      2,
      "the updated kickoff is six days away from the football-data copy",
    );
    const apiRow = sqlite.prepare(
      "SELECT * FROM fixtures WHERE api_football_fixture_id = '311'",
    ).get();
    assert.equal(apiRow.kickoff_at, "2026-09-26T18:00:00.000Z");
    assert.equal(apiRow.football_data_match_id, null);
    const dataRow = sqlite.prepare(
      "SELECT * FROM fixtures WHERE football_data_match_id = '312'",
    ).get();
    assert.equal(dataRow.kickoff_at, "2026-09-20T18:00:00.000Z");
    assert.equal(dataRow.api_football_fixture_id, null);
  });
});

test("a same-batch football-data update also invalidates the snapshot", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestBatch([
      ["football_data", [fixture("football_data", "411", "2026-09-20T18:00:00.000Z", "Matchday 5")]],
    ], "2026-09-18T00:01:00.000Z");

    // The football-data row moves to round 6 while an API-Football fixture for
    // the old snapshot round arrives in the same batch.
    await ingestBatch([
      ["football_data", [fixture("football_data", "411", "2026-09-20T18:00:00.000Z", "Matchday 6")]],
      ["api_football", [fixture("api_football", "412", "2026-09-20T18:05:00.000Z", "Matchday 5")]],
    ], "2026-09-18T00:02:00.000Z");

    assert.equal(countRows(sqlite, "fixtures"), 2);
    const rows = sqlite
      .prepare("SELECT round, api_football_fixture_id, football_data_match_id FROM fixtures ORDER BY round")
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { round: "Matchday 5", api_football_fixture_id: "412", football_data_match_id: null },
      { round: "Matchday 6", api_football_fixture_id: null, football_data_match_id: "411" },
    ]);
  });
});

test("a same-batch update that agrees with the snapshot still merges", async () => {
  await withDatabase(async ({ sqlite }) => {
    await ingestBatch([
      ["api_football", [fixture("api_football", "511", "2026-09-20T18:00:00.000Z")]],
    ], "2026-09-18T00:01:00.000Z");

    // The API kickoff moves by 30 minutes and football-data reports 18:35.
    // The updated evidence and the snapshot both agree this is the same match.
    await ingestBatch([
      ["api_football", [fixture("api_football", "511", "2026-09-20T18:30:00.000Z")]],
      ["football_data", [fixture("football_data", "512", "2026-09-20T18:35:00.000Z")]],
    ], "2026-09-18T00:02:00.000Z");

    assert.equal(countRows(sqlite, "fixtures"), 1);
    const row = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(row.api_football_fixture_id, "511");
    assert.equal(row.football_data_match_id, "512");
    assert.equal(row.kickoff_at, "2026-09-20T18:30:00.000Z");
  });
});
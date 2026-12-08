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

const REAL_MADRID = normalizedTeam({ providerId: "541", name: "Real Madrid CF" });
const BARCELONA = normalizedTeam({ providerId: "529", name: "FC Barcelona" });
const REAL_MADRID_FD = normalizedTeam({ providerId: "86", name: "Real Madrid" });
const BARCELONA_FD = normalizedTeam({ providerId: "81", name: "Barcelona" });

function fixture(overrides = {}) {
  return normalizedFixture({
    provider: "api_football",
    providerFixtureId: "111",
    competitionId: "cmp_laliga",
    kickoffAt: "2026-09-20T18:00:00.000Z",
    round: "Matchday 4",
    home: REAL_MADRID,
    away: BARCELONA,
    ...overrides,
  });
}

test("same fixture from two providers merges into one row with both ids", async () => {
  await withDatabase(async ({ sqlite }) => {
    const payload = syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture()],
        }),
        syncResult({
          competitionId: "cmp_laliga",
          provider: "football_data",
          fixtures: [fixture({
            provider: "football_data",
            providerFixtureId: "222",
            kickoffAt: "2026-09-20T18:05:00.000Z",
            home: REAL_MADRID_FD,
            away: BARCELONA_FD,
          })],
        }),
      ],
    });

    await harness.modules.ingest.ingestMatchSync(payload);

    assert.equal(countRows(sqlite, "fixtures"), 1);
    assert.equal(countRows(sqlite, "teams"), 2);
    const row = sqlite.prepare("SELECT * FROM fixtures").get();
    assert.equal(row.api_football_fixture_id, "111");
    assert.equal(row.football_data_match_id, "222");
    assert.equal(row.primary_provider, "api_football");
    // API-Football stays authoritative for kickoff when it succeeded.
    assert.equal(row.kickoff_at, "2026-09-20T18:00:00.000Z");

    const teams = sqlite
      .prepare("SELECT name, name_zh, translation_status FROM teams ORDER BY canonical_key")
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(teams, [
      { name: "FC Barcelona", name_zh: "巴塞隆納", translation_status: "verified" },
      { name: "Real Madrid CF", name_zh: "皇家馬德里", translation_status: "verified" },
    ]);
  });
});

test("replaying the same payload is idempotent", async () => {
  await withDatabase(async ({ sqlite }) => {
    const payload = syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture()],
        }),
      ],
    });

    await harness.modules.ingest.ingestMatchSync(payload);
    await harness.modules.ingest.ingestMatchSync(payload);
    await harness.modules.ingest.ingestMatchSync(payload);

    assert.equal(countRows(sqlite, "fixtures"), 1);
    assert.equal(countRows(sqlite, "teams"), 2);
    assert.equal(countRows(sqlite, "fixture_sync_runs"), 3);
  });
});

test("identical kickoff in a different competition is not merged", async () => {
  await withDatabase(async ({ sqlite }) => {
    const payload = syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture()],
        }),
        syncResult({
          competitionId: "cmp_champions_league",
          provider: "api_football",
          fixtures: [fixture({
            competitionId: "cmp_champions_league",
            providerFixtureId: "999",
          })],
        }),
      ],
    });

    await harness.modules.ingest.ingestMatchSync(payload);
    assert.equal(countRows(sqlite, "fixtures"), 2);
  });
});

test("a postponed kickoff from the same provider updates the existing row", async () => {
  await withDatabase(async ({ sqlite }) => {
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture()],
        }),
      ],
    }));

    await harness.modules.ingest.ingestMatchSync(syncPayload({
      completedAt: "2026-09-18T00:01:00.000Z",
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture({
            kickoffAt: "2026-09-23T18:00:00.000Z",
            status: "postponed",
          })],
        }),
      ],
    }));

    const rows = sqlite.prepare("SELECT * FROM fixtures").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kickoff_at, "2026-09-23T18:00:00.000Z");
    assert.equal(rows[0].status, "postponed");
  });
});

test("teams without a controlled translation stay missing", async () => {
  await withDatabase(async ({ sqlite }) => {
    await harness.modules.ingest.ingestMatchSync(syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          fixtures: [fixture({
            home: normalizedTeam({ providerId: "701", name: "Wrexham AFC" }),
            away: normalizedTeam({ providerId: "702", name: "Sutton United" }),
          })],
        }),
      ],
    }));

    const rows = sqlite
      .prepare("SELECT translation_status, name_zh FROM teams ORDER BY name")
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { translation_status: "missing", name_zh: null },
      { translation_status: "missing", name_zh: null },
    ]);
  });
});

test("ingest records a failed run without fixtures when every provider fails", async () => {
  await withDatabase(async ({ sqlite }) => {
    const payload = syncPayload({
      results: [
        syncResult({
          competitionId: "cmp_laliga",
          provider: "api_football",
          success: false,
          errorClass: "provider_quota",
        }),
      ],
    });

    const result = await harness.modules.ingest.ingestMatchSync(payload);
    assert.equal(result.status, "failed");
    assert.equal(countRows(sqlite, "fixtures"), 0);
    assert.equal(countRows(sqlite, "fixture_sync_runs"), 1);
  });
});

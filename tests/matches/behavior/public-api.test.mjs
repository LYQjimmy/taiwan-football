import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  clearDatabase,
  normalizedFixture,
  normalizedTeam,
  startHarness,
  syncPayload,
  syncResult,
  withDatabase,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["apiRoute", "ingest"]);
});

after(async () => {
  clearDatabase();
  await harness?.close();
});

const HOME = normalizedTeam({ providerId: "541", name: "Real Madrid CF" });
const AWAY = normalizedTeam({ providerId: "529", name: "FC Barcelona" });

function daysFromNow(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1_000).toISOString();
}

async function seedFixture({ kickoffAt = daysFromNow(10), status = "scheduled", id = "111" } = {}) {
  await harness.modules.ingest.ingestMatchSync(syncPayload({
    windowFrom: new Date().toISOString().slice(0, 10),
    windowTo: daysFromNow(42).slice(0, 10),
    results: [
      syncResult({
        competitionId: "cmp_laliga",
        provider: "api_football",
        fixtures: [normalizedFixture({
          provider: "api_football",
          providerFixtureId: id,
          competitionId: "cmp_laliga",
          kickoffAt,
          status,
          round: "Matchday 4",
          home: HOME,
          away: AWAY,
        })],
      }),
    ],
  }));
}

async function getJson(query) {
  const response = await harness.modules.apiRoute.GET(
    new Request(`https://example.test/api/matches${query}`),
  );
  return { response, body: await response.json() };
}

test("competition listing is served without a database", async () => {
  clearDatabase();
  const { response, body } = await getJson("");
  assert.equal(response.status, 200);
  assert.equal(body.competitions.length, 13);
});

test("unknown competition returns 400", async () => {
  const { response, body } = await getJson("?competition=not-a-league");
  assert.equal(response.status, 400);
  assert.equal(body.error, "unsupported_competition");
});

test("upcoming fixtures are returned with translations and cache headers", async () => {
  await withDatabase(async () => {
    await seedFixture();
    const { response, body } = await getJson("?competition=laliga");
    assert.equal(response.status, 200);
    assert.equal(body.unavailable, false);
    assert.equal(body.fixtures.length, 1);
    assert.equal(body.fixtures[0].homeTeam.nameZh, "皇家馬德里");
    assert.equal(body.fixtures[0].awayTeam.nameZh, "巴塞隆納");
    assert.match(response.headers.get("cache-control"), /max-age=300/);
  });
});

test("database failure degrades to 503 instead of throwing", async () => {
  clearDatabase();
  const { response, body } = await getJson("?competition=laliga");
  assert.equal(response.status, 503);
  assert.equal(body.unavailable, true);
  assert.deepEqual(body.fixtures, []);
});

test("list filtering uses the current clock", async (t) => {
  await withDatabase(async () => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-01T00:00:00.000Z") });
    try {
      await seedFixture({
        id: "111",
        kickoffAt: "2026-09-10T18:00:00.000Z",
      });
      await harness.modules.ingest.ingestMatchSync(syncPayload({
        windowFrom: "2026-09-01",
        windowTo: "2026-10-13",
        completedAt: "2026-09-01T00:01:00.000Z",
        results: [
          syncResult({
            competitionId: "cmp_laliga",
            provider: "api_football",
            fixtures: [
              normalizedFixture({
                provider: "api_football",
                providerFixtureId: "222",
                competitionId: "cmp_laliga",
                kickoffAt: "2026-08-20T18:00:00.000Z",
                status: "finished",
                round: "Matchday 2",
                home: HOME,
                away: AWAY,
              }),
              normalizedFixture({
                provider: "api_football",
                providerFixtureId: "333",
                competitionId: "cmp_laliga",
                kickoffAt: "2026-08-25T18:00:00.000Z",
                status: "postponed",
                round: "Matchday 3",
                home: HOME,
                away: AWAY,
              }),
            ],
          }),
        ],
      }));

      const { body } = await getJson("?competition=laliga");
      assert.equal(body.fixtures.length, 2);
      assert.deepEqual(
        body.fixtures.map((fixture) => fixture.status).sort(),
        ["postponed", "scheduled"],
      );
    } finally {
      t.mock.timers.reset();
    }
  });
});

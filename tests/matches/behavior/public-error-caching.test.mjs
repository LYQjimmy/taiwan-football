import { importWorker } from "../../import-worker.mjs";
// Defect D-07 (audit M-33): when the database is unavailable the public API
// answers 503 but kept the normal "public, max-age=300, s-maxage=900" cache
// headers. A CDN or browser was therefore allowed to cache the outage for up
// to 15 minutes, long after the database recovered, and
// `stale-while-revalidate` extended that window further.
//
// The rule is: error responses must be no-store, successful responses keep
// their public cache policy. The checks cover the route handler directly, the
// page render, and the final response that the Cloudflare Worker returns.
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

const PRODUCTION_URL = "https://football-competition-guide-tw.jimmy484002.chatgpt.site";
const WORKER_MODULE = new URL("../../../dist/server/index.js", import.meta.url);

let harness;
let worker;

before(async () => {
  harness = await startHarness(["apiRoute", "ingest"]);
  WORKER_MODULE.searchParams.set("cache-test", `${process.pid}-${Date.now()}`);
  try {
    ({ default: worker } = await importWorker(WORKER_MODULE.href));
  } catch (error) {
    throw new Error(
      `The built worker is required for the page/Worker header checks. Run \`npm run build\` first. ${error}`,
    );
  }
});

after(async () => {
  clearDatabase();
  await harness?.close();
});

const WORKER_ENV = {
  ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
};
const WORKER_CONTEXT = { waitUntil() {}, passThroughOnException() {} };

function workerFetch(pathname) {
  return worker.fetch(
    new Request(`${PRODUCTION_URL}${pathname}`),
    WORKER_ENV,
    WORKER_CONTEXT,
  );
}

function assertNoStore(cacheControl, label) {
  assert.match(cacheControl, /no-store/, `${label}: expected no-store, received "${cacheControl}"`);
  assert.doesNotMatch(
    cacheControl,
    /max-age|s-maxage|stale-while-revalidate/,
    `${label}: an error response must not stay publicly cacheable, received "${cacheControl}"`,
  );
}

async function seedLaligaFixture() {
  await harness.modules.ingest.ingestMatchSync(syncPayload({
    windowFrom: "2026-08-17",
    windowTo: "2027-01-11",
    results: [
      syncResult({
        competitionId: "cmp_laliga",
        provider: "api_football",
        fixtures: [
          normalizedFixture({
            provider: "api_football",
            providerFixtureId: "701",
            competitionId: "cmp_laliga",
            kickoffAt: "2030-09-10T18:00:00.000Z",
            status: "scheduled",
            round: "Matchday 4",
            home: normalizedTeam({ providerId: "541", name: "Real Madrid CF" }),
            away: normalizedTeam({ providerId: "529", name: "FC Barcelona" }),
          }),
        ],
      }),
    ],
  }));
}

test("a 503 from the API route is no-store", async () => {
  clearDatabase();
  const response = await harness.modules.apiRoute.GET(
    new Request("https://example.test/api/matches?competition=laliga"),
  );

  assert.equal(response.status, 503);
  assertNoStore(response.headers.get("cache-control") ?? "", "503 route response");
  const body = await response.json();
  assert.equal(body.unavailable, true);
});

test("a 503 keeps no-store in the final Worker response", async () => {
  clearDatabase();
  const response = await workerFetch("/api/matches?competition=laliga");

  assert.equal(response.status, 503);
  assertNoStore(response.headers.get("cache-control") ?? "", "503 Worker response");
});

test("an unavailable competition page is no-store in the final Worker response", async () => {
  clearDatabase();
  const response = await workerFetch("/matches/laliga");

  assert.equal(response.status, 200);
  assertNoStore(response.headers.get("cache-control") ?? "", "unavailable page response");
  const html = await response.text();
  assert.match(html, /賽程資料暫時無法載入/);
});

test("a successful API response keeps its public cache policy", async () => {
  await withDatabase(async () => {
    await seedLaligaFixture();
    const response = await harness.modules.apiRoute.GET(
      new Request("https://example.test/api/matches?competition=laliga"),
    );

    assert.equal(response.status, 200);
    const cacheControl = response.headers.get("cache-control") ?? "";
    assert.match(cacheControl, /public/);
    assert.match(cacheControl, /max-age=300/);
    assert.match(cacheControl, /s-maxage=900/);
    assert.match(cacheControl, /stale-while-revalidate=3600/);
    assert.doesNotMatch(cacheControl, /no-store/);
    const body = await response.json();
    assert.equal(body.unavailable, false);
    assert.equal(body.fixtures.length, 1);
  });
});

test("the Worker keeps the public cache policy on a successful API response", async () => {
  await withDatabase(async () => {
    await seedLaligaFixture();
    const response = await workerFetch("/api/matches?competition=laliga");

    assert.equal(response.status, 200);
    const cacheControl = response.headers.get("cache-control") ?? "";
    assert.match(cacheControl, /public, max-age=300, s-maxage=900/);
    assert.doesNotMatch(cacheControl, /no-store/);
  });
});

test("the competition page stays no-store even when it renders data", async () => {
  await withDatabase(async () => {
    await seedLaligaFixture();
    const response = await workerFetch("/matches/laliga");

    assert.equal(response.status, 200);
    assertNoStore(response.headers.get("cache-control") ?? "", "data page response");
    const html = await response.text();
    assert.match(html, /dateTime="2030-09-10T18:00:00\.000Z"/);
    assert.match(html, /class="match-card"/);
  });
});

test("unsupported competitions and the catalogue keep a no-store / public split", async () => {
  const badRequest = await harness.modules.apiRoute.GET(
    new Request("https://example.test/api/matches?competition=not-a-league"),
  );
  assert.equal(badRequest.status, 400);
  assertNoStore(badRequest.headers.get("cache-control") ?? "", "400 response");

  const catalogue = await harness.modules.apiRoute.GET(
    new Request("https://example.test/api/matches"),
  );
  assert.equal(catalogue.status, 200);
  const catalogueCache = catalogue.headers.get("cache-control") ?? "";
  assert.match(catalogueCache, /public, max-age=300/);
  assert.doesNotMatch(catalogueCache, /no-store/);
});

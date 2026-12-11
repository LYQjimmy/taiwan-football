// Defect D-07 (audit M-33, M-34): when the database is unavailable the public
// API answers 503 but keeps the normal "public, max-age=300, s-maxage=900"
// cache headers. A CDN or browser is therefore allowed to cache the outage for
// up to 15 minutes, long after the database recovers, and `stale-while-
// revalidate` extends that window further.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { clearDatabase, startHarness } from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["apiRoute"]);
});

after(async () => {
  clearDatabase();
  await harness?.close();
});

test("D-07: a 503 degradation response must not be publicly cacheable", async () => {
  clearDatabase();
  const response = await harness.modules.apiRoute.GET(
    new Request("https://example.test/api/matches?competition=laliga"),
  );

  assert.equal(response.status, 503);
  const cacheControl = response.headers.get("cache-control") ?? "";
  assert.match(
    cacheControl,
    /no-store/,
    `expected no-store on a 503 response, received "${cacheControl}"`,
  );
  assert.doesNotMatch(cacheControl, /max-age=300|s-maxage=900/);
});

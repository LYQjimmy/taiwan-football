import { importWorker } from "../../import-worker.mjs";
// D-08 (audit M-19), page contract: the page must show the full-success time
// and the last-data time as two distinct labels, never one borrowed timestamp.
// A never-synced competition must say so instead of showing the migration time,
// and the internal attempt/error summary must not leak into the HTML.
//
// This case loads the built Worker, so `npm run build` (or
// scripts/check-local.mjs) must run first.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  clearDatabase,
  startHarness,
  syncPayload,
  syncResult,
  withDatabase,
} from "../support/harness.mjs";

const PRODUCTION_URL = "https://football-competition-guide-tw.jimmy484002.chatgpt.site";
const WORKER_MODULE = new URL("../../../dist/server/index.js", import.meta.url);
const WORKER_ENV = {
  ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
};
const WORKER_CONTEXT = { waitUntil() {}, passThroughOnException() {} };

let harness;
let worker;

before(async () => {
  harness = await startHarness(["ingest"]);
  WORKER_MODULE.searchParams.set("sync-state-page", `${process.pid}-${Date.now()}`);
  ({ default: worker } = await importWorker(WORKER_MODULE.href));
});

after(async () => {
  clearDatabase();
  await harness?.close();
});

function formatTaipei(value) {
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

async function page() {
  return worker.fetch(
    new Request(`${PRODUCTION_URL}/matches/laliga`),
    WORKER_ENV,
    WORKER_CONTEXT,
  );
}

async function ingest(completedAt, results) {
  await harness.modules.ingest.ingestMatchSync(syncPayload({
    startedAt: completedAt,
    completedAt,
    windowFrom: "2026-08-17",
    windowTo: "2027-06-30",
    results,
  }));
}

test("a never-synced competition says so and does not borrow a timestamp", async () => {
  await withDatabase(async () => {
    const response = await page();
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /完整同步：尚未同步/);
    assert.match(html, /尚未同步/);
    assert.match(html, /此賽事尚未完成首次完整同步/);
    assert.doesNotMatch(html, /資料更新：/);
    assert.doesNotMatch(html, /fixture_sync_|provider_quota|provider_auth/);
  });
});

test("full success and later data are shown as separate labels", async () => {
  await withDatabase(async () => {
    const fullSync = "2026-09-01T00:00:00.000Z";
    const partialSync = "2026-11-30T00:00:00.000Z";
    await ingest(fullSync, [
      syncResult({
        competitionId: "cmp_laliga",
        provider: "api_football",
        fixtures: [],
      }),
    ]);
    await ingest(partialSync, [
      syncResult({
        competitionId: "cmp_laliga",
        provider: "api_football",
        fixtures: [],
      }),
      syncResult({
        competitionId: "cmp_laliga",
        provider: "football_data",
        success: false,
        errorClass: "provider_quota",
      }),
    ]);

    const response = await page();
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(
      html,
      new RegExp(`完整同步：(?:<!-- -->)?${escapeRegExp(formatTaipei(fullSync))}`),
    );
    assert.match(
      html,
      new RegExp(`資料更新：(?:<!-- -->)?${escapeRegExp(formatTaipei(partialSync))}`),
    );
    // A full success with no fixtures is still "no upcoming fixtures", not
    // "never synced".
    assert.match(html, /目前尚未有未來賽程/);
    assert.doesNotMatch(html, /provider_quota|last_error_summary|last_attempt_status/);
  });
});

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

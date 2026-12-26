import assert from "node:assert/strict";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import {
  clearDatabase,
  normalizedFixture,
  normalizedTeam,
  startHarness,
  syncPayload,
  syncResult,
  withDatabase,
} from "../matches/support/harness.mjs";
import { importWorker } from "../import-worker.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PRODUCTION_URL = "https://football-competition-guide-tw.jimmy484002.chatgpt.site";

let vite;
let freeConfig;
let freshness;
let ics;
let normalize;
let harness;
let worker;

before(async () => {
  vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  freeConfig = await vite.ssrLoadModule("/lib/matches/free-config.ts");
  freshness = await vite.ssrLoadModule("/lib/matches/freshness.ts");
  ics = await vite.ssrLoadModule("/lib/matches/ics.ts");
  normalize = await vite.ssrLoadModule("/lib/matches/normalize.ts");
  harness = await startHarness(["ingest", "publicServer"]);

  const workerUrl = new URL("../../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("ag03-test", `${process.pid}-${Date.now()}`);
  ({ default: worker } = await importWorker(workerUrl.href));
});

after(async () => {
  clearDatabase();
  await harness?.close();
  await vite?.close();
});

function workerGet(pathname) {
  return worker.fetch(
    new Request(`${PRODUCTION_URL}${pathname}`, {
      headers: { accept: "text/html,application/json" },
    }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("AG-03 direct Free config validator enforces 100/day ceiling, blocks RapidAPI and unapproved secondary provider", () => {
  const nowMs = Date.UTC(2026, 11, 26, 6, 0, 0);
  const validEnv = {
    MVP_STAGE: "production",
    MVP_MATCHES_SYNC: "api-football",
    MVP_MATCHES_GRANT_REF: "grant-ag03-test",
    MVP_MATCHES_GRANT_UNTIL: "2027-01-31T00:00:00.000Z",
    MVP_FREE_PLAN: "hard-stop",
    MVP_FREE_DAILY_REQUESTS: "100",
    MVP_INTERVAL_HOURS: "12",
    MATCHES_QUOTA_GOVERNANCE: "enabled",
    MATCHES_QUOTA_LIMIT: "90",
    MATCHES_QUOTA_CAP_SCHEDULE: "80",
    MATCHES_QUOTA_CAP_RETRY: "0",
    MATCHES_QUOTA_CAP_MANUAL: "0",
    MATCHES_QUOTA_SAFETY_BUFFER: "10",
    API_FOOTBALL_KEY: "synthetic-key-value",
    MATCHES_SIDECAR_TOKEN: "synthetic-token-".repeat(2),
    SITES_INTERNAL_BASE_URL: "https://site.example.invalid",
  };

  const ok = freeConfig.validateDirectFreeMatchConfig(validEnv, nowMs);
  assert.equal(ok.ready, true);
  assert.equal(ok.lowFrequencyPlan.providerLeagueCount, 19);
  assert.equal(ok.lowFrequencyPlan.singleSeasonRequestsPerRun, 20);
  assert.equal(ok.lowFrequencyPlan.doubleSeasonRequestsPerRun, 39);
  assert.equal(ok.lowFrequencyPlan.runsPerDay, 2);
  assert.equal(ok.lowFrequencyPlan.projectedDoubleSeasonDaily, 78);
  assert.equal(ok.lowFrequencyPlan.doubleSeasonFitsScheduleCap, true);
  assert.equal(ok.lowFrequencyPlan.recommendedIntervalHours, 12);
  // Secrets must never leak into diagnostic details
  assert.doesNotMatch(JSON.stringify(ok), /synthetic-key-value|synthetic-token/);

  // RapidAPI host or key must be refused
  assert.equal(
    freeConfig.validateDirectFreeMatchConfig(
      { ...validEnv, RAPIDAPI_KEY: "bad" },
      nowMs,
    ).ready,
    false,
  );
  assert.equal(
    freeConfig.validateDirectFreeMatchConfig(
      { ...validEnv, API_FOOTBALL_HOST: "api-football-v1.p.rapidapi.com" },
      nowMs,
    ).ready,
    false,
  );

  // Unapproved secondary provider key must be refused
  assert.equal(
    freeConfig.validateDirectFreeMatchConfig(
      { ...validEnv, FOOTBALL_DATA_KEY: "unapproved" },
      nowMs,
    ).ready,
    false,
  );

  // Above 100/day ceiling, non-zero retry cap, expired grant, HTTP URL must be refused
  assert.equal(
    freeConfig.validateDirectFreeMatchConfig(
      { ...validEnv, MVP_FREE_DAILY_REQUESTS: "101" },
      nowMs,
    ).ready,
    false,
  );
  assert.equal(
    freeConfig.validateDirectFreeMatchConfig(
      { ...validEnv, MATCHES_QUOTA_CAP_RETRY: "1" },
      nowMs,
    ).ready,
    false,
  );
  assert.equal(
    freeConfig.validateDirectFreeMatchConfig(
      { ...validEnv, MVP_MATCHES_GRANT_UNTIL: "2026-01-01T00:00:00.000Z" },
      nowMs,
    ).ready,
    false,
  );
  assert.equal(
    freeConfig.validateDirectFreeMatchConfig(
      { ...validEnv, SITES_INTERNAL_BASE_URL: "http://insecure.invalid" },
      nowMs,
    ).ready,
    false,
  );
});

test("AG-03 freshness evaluator classifies fresh, aging, stale >24h, partial_only, and never_synced", () => {
  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  assert.equal(
    freshness.evaluateMatchFreshness(new Date(now - 2 * 3600_000).toISOString(), null, now).state,
    "fresh",
  );
  assert.equal(
    freshness.evaluateMatchFreshness(new Date(now - 14 * 3600_000).toISOString(), null, now).state,
    "aging",
  );
  const stale = freshness.evaluateMatchFreshness(
    new Date(now - 26 * 3600_000).toISOString(),
    null,
    now,
  );
  assert.equal(stale.state, "stale");
  assert.equal(stale.staleOver24h, true);
  assert.match(stale.hintZh, /超過 24 小時/);

  const partial = freshness.evaluateMatchFreshness(
    null,
    new Date(now - 3600_000).toISOString(),
    now,
  );
  assert.equal(partial.state, "partial_only");
  assert.match(partial.hintZh, /部分資料/);

  assert.equal(freshness.evaluateMatchFreshness(null, null, now).state, "never_synced");
});

test("AG-03 cross-surface consistency across Home, Match Centre, Competition, Search, My Football, and ICS for multi-competition, alias dedup, postponement, cancellation, and staleness", async () => {
  await withDatabase(async () => {
    const kickoff1 = new Date(Date.now() + 3 * 3600_000).toISOString();
    const kickoff2 = new Date(Date.now() + 28 * 3600_000).toISOString();
    const kickoff3 = new Date(Date.now() + 52 * 3600_000).toISOString();
    // Completed > 26h ago to also verify stale >24h freshness hint rendering
    const staleSyncAt = new Date(Date.now() - 26 * 3600_000).toISOString();
    const winFrom = new Date(Date.now() - 48 * 3600_000).toISOString().slice(0, 10);
    const winTo = new Date(Date.now() + 42 * 24 * 3600_000).toISOString().slice(0, 10);

    // Sync 1: Domestic (LaLiga), UEFA (UCL), National Team (WCQ)
    await harness.modules.ingest.ingestMatchSync(
      syncPayload({
        startedAt: staleSyncAt,
        completedAt: staleSyncAt,
        windowFrom: winFrom,
        windowTo: winTo,
        results: [
          syncResult({
            competitionId: "cmp_laliga",
            provider: "api_football",
            fixtures: [
              normalizedFixture({
                provider: "api_football",
                providerFixtureId: "ag03_ll_1",
                competitionId: "cmp_laliga",
                kickoffAt: kickoff1,
                status: "scheduled",
                round: "Regular Season - 21",
                home: normalizedTeam({ providerId: "541", name: "Real Madrid CF" }),
                away: normalizedTeam({ providerId: "529", name: "FC Barcelona" }),
              }),
              normalizedFixture({
                provider: "api_football",
                providerFixtureId: "ag03_ll_2",
                competitionId: "cmp_laliga",
                kickoffAt: kickoff2,
                status: "cancelled",
                round: "Regular Season - 21",
                home: normalizedTeam({ providerId: "530", name: "Atletico de Madrid" }),
                away: normalizedTeam({ providerId: "531", name: "Athletic Club" }),
              }),
            ],
          }),
          syncResult({
            competitionId: "cmp_champions_league",
            provider: "api_football",
            fixtures: [
              normalizedFixture({
                provider: "api_football",
                providerFixtureId: "ag03_ucl_1",
                competitionId: "cmp_champions_league",
                kickoffAt: kickoff3,
                status: "postponed",
                round: "League Stage - 7",
                home: normalizedTeam({ providerId: "505", name: "FC Internazionale Milano" }),
                away: normalizedTeam({ providerId: "157", name: "Bayern Munchen" }),
              }),
            ],
          }),
          syncResult({
            competitionId: "cmp_world_cup_qualifiers",
            provider: "api_football",
            fixtures: [
              normalizedFixture({
                provider: "api_football",
                providerFixtureId: "ag03_wcq_1",
                competitionId: "cmp_world_cup_qualifiers",
                kickoffAt: kickoff3,
                status: "scheduled",
                round: "Group A - 5",
                home: normalizedTeam({ providerId: "1", name: "Japan" }),
                away: normalizedTeam({ providerId: "2", name: "Australia" }),
              }),
            ],
          }),
        ],
      }),
    );

    // Verify public server query returns all 4 fixtures with normalized Chinese names
    const overview = await harness.modules.publicServer.listAllUpcomingFixtures(50);
    assert.equal(overview.unavailable, false);
    assert.equal(overview.fixtures.length, 4);
    const clasico = overview.fixtures.find((f) => f.competition.slug === "laliga" && f.status === "scheduled");
    const ucl = overview.fixtures.find((f) => f.competition.slug === "champions-league");
    const cancelled = overview.fixtures.find((f) => f.status === "cancelled");
    assert.equal(clasico.homeTeam.nameZh, "皇家馬德里");
    assert.equal(clasico.awayTeam.nameZh, "巴塞隆納");
    assert.equal(ucl.homeTeam.nameZh, "國際米蘭");
    assert.equal(ucl.awayTeam.nameZh, "拜仁慕尼黑");
    assert.equal(cancelled.homeTeam.nameZh, "馬德里競技");
    assert.equal(cancelled.awayTeam.nameZh, "畢爾包競技");

    // Verify consistent Taipei time + Chinese names + status + >24h freshness hint across all rendered surfaces
    const expectedKickoff = normalize.formatTaipeiKickoff(kickoff1);
    const [homeRes, matchesRes, laligaRes, searchApiRes, myRes] = await Promise.all([
      workerGet("/"),
      workerGet("/matches?view=upcoming"),
      workerGet("/matches/laliga"),
      workerGet("/api/search?q=%E5%B7%B4%E8%96%A9"),
      workerGet("/my-football"),
    ]);

    for (const res of [homeRes, matchesRes, laligaRes, searchApiRes, myRes]) {
      assert.equal(res.status, 200);
    }

    const [homeHtml, matchesHtml, laligaHtml, searchJson, myHtml] = await Promise.all([
      homeRes.text(),
      matchesRes.text(),
      laligaRes.text(),
      searchApiRes.json(),
      myRes.text(),
    ]);

    for (const html of [homeHtml, matchesHtml, laligaHtml]) {
      assert.match(html, /皇家馬德里/);
      assert.match(html, /巴塞隆納/);
      assert.match(html, /距上次完整同步已超過 24 小時/);
      assert.ok(html.includes(expectedKickoff.date), "Taipei kickoff date mismatch");
    }
    assert.match(laligaHtml, /取消/);
    assert.match(matchesHtml, /延期/);
    assert.match(matchesHtml, /國際米蘭/);
    assert.match(matchesHtml, /拜仁慕尼黑/);
    assert.match(myHtml, /My Football/);

    // Verify Search JSON matches the exact same canonical fixture & team
    assert.equal(searchJson.fixtures.length, 1);
    assert.equal(searchJson.fixtures[0].homeTeam.nameZh, "皇家馬德里");
    assert.equal(searchJson.fixtures[0].awayTeam.nameZh, "巴塞隆納");
    assert.equal(searchJson.fixtures[0].kickoffAt, kickoff1);

    // Verify ICS uses the exact same fixture data and Asia/Taipei time
    const icsText = ics.buildFixtureIcs({
      id: clasico.id,
      kickoffAt: clasico.kickoffAt,
      status: clasico.status,
      round: clasico.round,
      competitionNameZh: clasico.competition.nameZh,
      competitionShortName: clasico.competition.shortName,
      competitionSlug: clasico.competition.slug,
      homeTeamName: clasico.homeTeam.nameZh ?? clasico.homeTeam.name,
      awayTeamName: clasico.awayTeam.nameZh ?? clasico.awayTeam.name,
    });
    assert.match(icsText, /SUMMARY:皇家馬德里 vs 巴塞隆納（西甲）/);
    assert.match(icsText, new RegExp(`DTSTART;TZID=Asia/Taipei:${ics.formatIcsTaipeiLocal(kickoff1)}`));
  });
});

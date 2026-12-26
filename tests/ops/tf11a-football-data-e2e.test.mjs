import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import worker, {
  runGovernedFootballDataOnly,
  runScheduledMatchSync,
} from "../../matches-sidecar/dist/index.js";
import { localService, site, migrate, seed } from "../../scripts/mvp/local.mjs";
import { localRuntime } from "../../scripts/mvp/miniflare.mjs";
import { installFetchMock } from "../matches/support/harness.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ATTRIBUTION = "Football data provided by the Football-Data.org API";
const INTERNAL_ORIGIN = "https://tf11a-sites.invalid";
const INGEST_PATH = "/api/internal/matches-sidecar/ingest";
const CLAIM_PATH = "/api/internal/matches-sidecar/quota/claim";

async function createProductionPackage(t) {
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const dir = await mkdtemp(path.resolve(root, ".test-results/tf11a-prod-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(path.resolve(root, "dist/server"), path.resolve(dir, "server"), {
    recursive: true,
  });
  await cp(path.resolve(root, "dist/client"), path.resolve(dir, "client"), {
    recursive: true,
  });
  await cp(
    path.resolve(root, "config/mvp/production-entry.js"),
    path.resolve(dir, "server/production.js"),
  );
  const built = JSON.parse(
    await readFile(path.resolve(dir, "server/wrangler.json"), "utf8"),
  );
  await writeFile(
    path.resolve(dir, "server/wrangler.json"),
    JSON.stringify({ ...built, main: "production.js" }, null, 2) + "\n",
  );
  return dir;
}

function syntheticFootballDataMatches(baseDate) {
  // 1) Taiwan cross-day kickoff: UTC 17:30 -> next day Asia/Taipei 01:30 (上午1:30)
  const crossDayUtc = new Date(
    Date.UTC(
      baseDate.getUTCFullYear(),
      baseDate.getUTCMonth(),
      baseDate.getUTCDate() + 2,
      17,
      30,
      0,
    ),
  );
  // 2) Postponed match
  const postponedUtc = new Date(crossDayUtc.getTime() + 24 * 3600_000);
  // 3) Cancelled match
  const cancelledUtc = new Date(crossDayUtc.getTime() + 48 * 3600_000);

  return {
    crossDayUtc: crossDayUtc.toISOString(),
    postponedUtc: postponedUtc.toISOString(),
    cancelledUtc: cancelledUtc.toISOString(),
    payload: {
      matches: [
        {
          id: 910001,
          utcDate: crossDayUtc.toISOString(),
          status: "TIMED",
          stage: "REGULAR_SEASON",
          matchday: 22,
          homeTeam: {
            id: 57,
            name: "Arsenal FC",
            shortName: "Arsenal",
            crest: "https://crests.football-data.org/57.png",
          },
          awayTeam: {
            id: 61,
            name: "Chelsea FC",
            shortName: "Chelsea",
            crest: "https://crests.football-data.org/61.png",
          },
        },
        {
          id: 910002,
          utcDate: postponedUtc.toISOString(),
          status: "POSTPONED",
          stage: "REGULAR_SEASON",
          matchday: 22,
          homeTeam: {
            id: 64,
            name: "Liverpool FC",
            shortName: "Liverpool",
            crest: "https://crests.football-data.org/64.png",
          },
          awayTeam: {
            id: 65,
            name: "Manchester City FC",
            shortName: "Man City",
            crest: "https://crests.football-data.org/65.png",
          },
        },
        {
          id: 910003,
          utcDate: cancelledUtc.toISOString(),
          status: "CANCELLED",
          stage: "REGULAR_SEASON",
          matchday: 22,
          homeTeam: {
            id: 73,
            name: "Tottenham Hotspur FC",
            shortName: "Tottenham",
            crest: "https://crests.football-data.org/73.png",
          },
          awayTeam: {
            id: 67,
            name: "Newcastle United FC",
            shortName: "Newcastle",
            crest: "https://crests.football-data.org/67.png",
          },
        },
      ],
    },
  };
}

function v11Bindings(overrides = {}) {
  return {
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.1-matches",
    MVP_MATCHES_READ: "enabled",
    MVP_NEWS_READ: "off",
    MVP_MATCHES_SYNC: "football-data",
    MVP_NEWS_INTEL_INGEST: "off",
    MVP_MATCHES_GRANT_REF: "tf11a-fd-grant",
    MVP_MATCHES_GRANT_UNTIL: new Date(Date.now() + 3600_000).toISOString(),
    MATCHES_QUOTA_GOVERNANCE: "enabled",
    MATCHES_QUOTA_LIMIT: "1",
    MATCHES_QUOTA_CAP_SCHEDULE: "0",
    MATCHES_QUOTA_CAP_RETRY: "0",
    MATCHES_QUOTA_CAP_MANUAL: "0",
    MATCHES_QUOTA_SAFETY_BUFFER: "1",
    MATCHES_SIDECAR_TOKEN: "tf11a-sidecar-token-0123456789abcdef",
    ...overrides,
  };
}

function p0Bindings(overrides = {}) {
  return {
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_MATCHES_READ: "off",
    MVP_NEWS_READ: "off",
    MVP_MATCHES_SYNC: "off",
    MVP_NEWS_INTEL_INGEST: "off",
    ...overrides,
  };
}

test("TF-11A P0 rollback mode keeps five public pages healthy, distinguishes disabled state from error, and blocks internal/admin routes", async (t) => {
  const pkgDir = await createProductionPackage(t);
  const app = await site(p0Bindings(), pkgDir);
  t.after(() => app.close());
  await seed(app.db);

  for (const pathname of [
    "/",
    "/leagues",
    "/about",
    "/matches",
    "/matches/premier-league",
    "/search?q=Arsenal",
    "/my-football",
    "/transfer-news",
  ]) {
    const res = await app.dispatch(new URL(pathname, app.url), { redirect: "manual" });
    assert.equal(res.status, 200, pathname);
    const html = await res.text();
    assert.doesNotMatch(html, /合成藍隊|合成紅隊|Player A/, pathname);
    if (["/", "/matches", "/matches/premier-league"].includes(pathname)) {
      assert.match(html, /賽程功能尚未啟用/, `${pathname} must show P0 disabled state`);
      assert.doesNotMatch(html, /賽程資料暫時無法載入/, `${pathname} must not false-alert DB outage in P0`);
    }
  }

  const apiMatches = await app.dispatch(
    new URL("/api/matches?competition=premier-league", app.url),
  );
  assert.equal(apiMatches.status, 503);
  const matchesBody = await apiMatches.json();
  assert.deepEqual(matchesBody.fixtures, []);
  assert.equal(matchesBody.read_state, "disabled");
  assert.equal(matchesBody.attribution, null);

  for (const blocked of [
    ["POST", INGEST_PATH],
    ["POST", CLAIM_PATH],
    ["GET", "/admin"],
    ["GET", "/api/admin"],
    ["POST", "/api/internal/news-433"],
    ["POST", "/api/internal/news-intel/ingest"],
  ]) {
    const [method, pathname] = blocked;
    const res = await app.dispatch(new URL(pathname, app.url), {
      method,
      headers: { authorization: "Bearer synthetic" },
      redirect: "manual",
    });
    assert.equal(res.status, 404, `${method} ${pathname} must stay 404 in P0`);
  }
});

test("TF-11A single-league football-data E2E: runGovernedFootballDataOnly -> D1 -> public surfaces, ICS, Clause 9.2 crests/attribution, idempotency, rate-limit, v1.1 isolation, and Clause 9.1 revocation", async (t) => {
  const ics = await localService("lib/matches/ics.ts");
  const normalize = await localService("lib/matches/normalize.ts");

  const pkgDir = await createProductionPackage(t);
  const persistDir = await mkdtemp(path.resolve(root, ".test-results/tf11a-d1-"));

  const bindings = v11Bindings();
  let app = await site(bindings, pkgDir, persistDir);
  const closeApp = async () => {
    if (app) {
      const current = app;
      app = null;
      await current.close();
    }
  };
  t.after(async () => {
    await closeApp();
    await rm(persistDir, { recursive: true, force: true });
  });
  await migrate(app.db);
  const transport = globalThis.fetch;

  // 0. Scheduled cron handler must NOT dispatch football-data automatically.
  const cronWork = [];
  await worker.scheduled(
    { scheduledTime: Date.UTC(2026, 0, 1, 0, 17) },
    {
      ...bindings,
      FOOTBALL_DATA_KEY: "synthetic-fd-key",
      FOOTBALL_DATA_COMPETITIONS: "PL",
      SITES_INTERNAL_BASE_URL: INTERNAL_ORIGIN,
    },
    { waitUntil(promise) { cronWork.push(promise); } },
  );
  assert.equal(cronWork.length, 0, "Cron must never auto-dispatch football-data");

  // 1. State 3 (real 0 matches after successful single-league sync) vs State 2 (sync failure)
  const runSingleLeague = async ({ fdResponse, envOverrides = {}, direct = false } = {}) => {
    const fdRequests = [];
    const unexpected = [];
    const mock = installFetchMock((url, init) => {
      if (url.origin === INTERNAL_ORIGIN && url.pathname === INGEST_PATH) {
        return transport(new URL(INGEST_PATH, app.url), {
          method: init?.method ?? "POST",
          headers: init?.headers,
          body: init?.body,
          redirect: "manual",
        });
      }
      if (url.origin === "https://api.football-data.org") {
        fdRequests.push(url.pathname + url.search);
        return fdResponse(url, init);
      }
      unexpected.push(url.href);
      throw new Error(`unexpected outbound call: ${url.href}`);
    });
    try {
      const now = new Date();
      const sidecarEnv = {
        ...bindings,
        FOOTBALL_DATA_KEY: "synthetic-fd-key",
        FOOTBALL_DATA_COMPETITIONS: "PL",
        SITES_INTERNAL_BASE_URL: INTERNAL_ORIGIN,
        ...envOverrides,
      };
      const result = direct
        ? await runGovernedFootballDataOnly(
            sidecarEnv,
            now,
            () => now,
            async () => {},
            { footballDataCompetitions: ["PL"] },
            now.toISOString().slice(0, 10),
            new Date(now.getTime() + 42 * 86400_000).toISOString().slice(0, 10),
          )
        : await runScheduledMatchSync(sidecarEnv, now, {
            clock: () => now,
            sleep: async () => {},
            requestIntervalMs: 0,
          });
      assert.deepEqual(unexpected, []);
      return { result, fdRequests, calls: mock.calls };
    } finally {
      mock.restore();
    }
  };

  // 1a. First sync fails with 429 rate-limit -> UI distinguishes sync failure (State 2),
  // while guide / search / My Football stay usable!
  const rateLimitedFirst = await runSingleLeague({
    fdResponse: () => new Response(JSON.stringify({ message: "rate limit" }), { status: 429 }),
  });
  assert.equal(rateLimitedFirst.result.reason, "quota_rate_limited");
  assert.equal(rateLimitedFirst.result.footballDataRequests, 1);
  assert.equal(rateLimitedFirst.fdRequests.length, 1);
  assert.match(rateLimitedFirst.fdRequests[0], /^\/v4\/competitions\/PL\/matches\?/);

  for (const [pathname, expectedPattern] of [
    ["/", /賽程同步失敗或資料異常/],
    ["/matches", /賽程同步失敗或資料異常/],
    ["/matches/premier-league", /賽程同步失敗或資料異常/],
    ["/leagues", /五大聯賽/],
    ["/search?q=Arsenal", /全站搜尋/],
    ["/my-football", /My Football/],
  ]) {
    const res = await app.dispatch(new URL(pathname, app.url));
    assert.equal(res.status, 200, pathname);
    const html = await res.text();
    assert.match(html, expectedPattern, pathname);
    assert.doesNotMatch(html, /quota_rate_limited|last_error_summary|last_attempt_status/);
  }
  const failedApi = await app.dispatch(
    new URL("/api/matches?competition=premier-league", app.url),
  );
  assert.equal(failedApi.status, 200);
  assert.match(failedApi.headers.get("cache-control") ?? "", /no-store/);
  assert.equal((await failedApi.json()).read_state, "error");

  // 1b. Next sync succeeds with real 0 matches -> UI distinguishes genuine 0 matches (State 3)
  const emptySuccess = await runSingleLeague({
    direct: true,
    fdResponse: () => Response.json({ matches: [] }),
  });
  assert.equal(emptySuccess.result.ok, true);
  assert.equal(emptySuccess.result.sitesStatus, 200);
  assert.equal(emptySuccess.result.footballDataRequests, 1);

  const emptyPlHtml = await (
    await app.dispatch(new URL("/matches/premier-league", app.url))
  ).text();
  assert.match(emptyPlHtml, /目前尚未有未來賽程/);
  assert.doesNotMatch(emptyPlHtml, /賽程功能尚未啟用|賽程同步失敗或資料異常/);
  const emptyHomeHtml = await (await app.dispatch(new URL("/", app.url))).text();
  assert.match(emptyHomeHtml, /此區間目前沒有排定賽事/);

  // 2. Real single-league sync with cross-day, postponed, cancelled, and crest URLs
  const synth = syntheticFootballDataMatches(new Date());
  const synced1 = await runSingleLeague({
    direct: true,
    fdResponse: () => Response.json(synth.payload),
  });
  assert.equal(synced1.result.ok, true);
  assert.equal(synced1.result.sitesStatus, 200);
  assert.equal(synced1.result.apiFootballRequests, 0);
  assert.equal(synced1.result.footballDataRequests, 1);
  assert.equal(synced1.fdRequests.length, 1);
  assert.match(synced1.fdRequests[0], /^\/v4\/competitions\/PL\/matches\?/);

  // 2a. Idempotent replay of exact same ingest POST body (same runId) + second sync with same fixtures
  const ingestCall = synced1.calls.find((c) => c.pathname === INGEST_PATH);
  assert.ok(ingestCall, "ingest POST must be recorded");
  const replayRes = await app.dispatch(new URL(INGEST_PATH, app.url), {
    method: "POST",
    headers: ingestCall.headers,
    body: ingestCall.body,
  });
  assert.equal(replayRes.status, 200);
  const replayJson = await replayRes.json();
  assert.equal(replayJson.replayed, true);

  const synced2 = await runSingleLeague({
    fdResponse: () => Response.json(synth.payload),
  });
  assert.equal(synced2.result.ok, true);
  assert.equal(synced2.result.sitesStatus, 200);
  assert.equal(
    await app.db.prepare("SELECT COUNT(*) AS n FROM fixtures").first("n"),
    3,
    "duplicate sync must remain idempotent with 3 fixtures",
  );

  // 2b. Verify /api/matches: Chinese names, Clause 9.2 crest masking, attribution, timestamps
  const apiRes = await app.dispatch(
    new URL("/api/matches?competition=premier-league", app.url),
  );
  assert.equal(apiRes.status, 200);
  const apiJson = await apiRes.json();
  assert.equal(apiJson.read_state, "ready");
  assert.equal(apiJson.unavailable, false);
  assert.equal(apiJson.attribution, ATTRIBUTION);
  assert.ok(apiJson.last_synced_at, "last_synced_at must be present");
  assert.ok(apiJson.last_data_received_at, "last_data_received_at must be present");
  assert.equal(apiJson.fixtures.length, 3);
  assert.doesNotMatch(
    JSON.stringify(apiJson),
    /crests\.football-data\.org/,
    "Clause 9.2: unapproved football-data crests must be omitted from /api/matches",
  );
  for (const f of apiJson.fixtures) {
    assert.equal(f.homeTeam.logoUrl, null);
    assert.equal(f.awayTeam.logoUrl, null);
  }
  const crossDayFixture = apiJson.fixtures.find((f) => f.status === "scheduled");
  const postponedFixture = apiJson.fixtures.find((f) => f.status === "postponed");
  const cancelledFixture = apiJson.fixtures.find((f) => f.status === "cancelled");
  assert.equal(crossDayFixture.homeTeam.nameZh, "兵工廠");
  assert.equal(crossDayFixture.awayTeam.nameZh, "切爾西");
  assert.equal(postponedFixture.homeTeam.nameZh, "利物浦");
  assert.equal(postponedFixture.awayTeam.nameZh, "曼城");
  assert.equal(cancelledFixture.homeTeam.nameZh, "托特納姆熱刺");
  assert.equal(cancelledFixture.awayTeam.nameZh, "紐卡索聯");

  // 2c. Verify Home, Match Centre, Competition Page, Search, My Football HTML & /api/search
  const expectedCrossDay = normalize.formatTaipeiKickoff(synth.crossDayUtc);
  const [homeRes, matchesRes, plRes, searchPageRes, searchApiRes, myRes] =
    await Promise.all([
      app.dispatch(new URL("/", app.url)),
      app.dispatch(new URL("/matches?view=upcoming&competition=premier-league", app.url)),
      app.dispatch(new URL("/matches/premier-league", app.url)),
      app.dispatch(new URL("/search?q=%E5%85%B5%E5%B7%A5%E5%BB%A0", app.url)),
      app.dispatch(new URL("/api/search?q=Arsenal", app.url)),
      app.dispatch(new URL("/my-football", app.url)),
    ]);

  for (const res of [homeRes, matchesRes, plRes, searchPageRes, searchApiRes, myRes]) {
    assert.equal(res.status, 200);
  }
  const [homeHtml, matchesHtml, plHtml, searchHtml, searchJson, myHtml] =
    await Promise.all([
      homeRes.text(),
      matchesRes.text(),
      plRes.text(),
      searchPageRes.text(),
      searchApiRes.json(),
      myRes.text(),
    ]);

  for (const [label, html] of [
    ["home", homeHtml],
    ["matches", matchesHtml],
    ["premier-league", plHtml],
    ["search", searchHtml],
  ]) {
    assert.match(html, /兵工廠/, label);
    assert.match(html, /切爾西/, label);
    assert.ok(html.includes(expectedCrossDay.date), `${label}: Taipei cross-day date`);
    assert.match(html, /1:30/, `${label}: Taipei cross-day 1:30 time`);
    assert.ok(html.includes(ATTRIBUTION), `${label}: Clause 9.2 attribution missing`);
    assert.doesNotMatch(html, /crests\.football-data\.org/, `${label}: crest leaked`);
    assert.doesNotMatch(html, /<img[^>]+crest/, `${label}: broken crest img`);
  }
  assert.match(plHtml, /延期/);
  assert.match(plHtml, /取消/);
  assert.match(matchesHtml, /延期/);
  assert.match(matchesHtml, /取消/);
  assert.ok(myHtml.includes(ATTRIBUTION), "my-football: Clause 9.2 attribution missing");
  assert.doesNotMatch(myHtml, /crests\.football-data\.org/);

  assert.equal(searchJson.fixtures.length, 1);
  assert.equal(searchJson.fixtures[0].homeTeam.nameZh, "兵工廠");
  assert.equal(searchJson.fixtures[0].homeTeam.logoUrl, null);
  assert.equal(searchJson.scope.matchesAttribution, ATTRIBUTION);
  assert.doesNotMatch(JSON.stringify(searchJson), /crests\.football-data\.org/);

  // 2d. Verify single-match .ics for Taiwan cross-day, postponed, and cancelled fixtures
  const crossDayIcs = ics.buildFixtureIcs({
    id: crossDayFixture.id,
    kickoffAt: crossDayFixture.kickoffAt,
    status: crossDayFixture.status,
    round: crossDayFixture.round,
    competitionNameZh: "英格蘭超級聯賽",
    competitionShortName: "英超",
    competitionSlug: "premier-league",
    homeTeamName: crossDayFixture.homeTeam.nameZh,
    awayTeamName: crossDayFixture.awayTeam.nameZh,
  });
  const expectedTaipeiLocal = ics.formatIcsTaipeiLocal(synth.crossDayUtc);
  assert.match(expectedTaipeiLocal, /T013000$/, "cross-day UTC 17:30 -> Taipei 01:30");
  assert.match(crossDayIcs, new RegExp(`DTSTART;TZID=Asia/Taipei:${expectedTaipeiLocal}`));
  assert.match(crossDayIcs, /SUMMARY:兵工廠 vs 切爾西（英超）/);
  assert.match(crossDayIcs, /STATUS:CONFIRMED/);

  const postponedIcs = ics.buildFixtureIcs({
    id: postponedFixture.id,
    kickoffAt: postponedFixture.kickoffAt,
    status: postponedFixture.status,
    round: postponedFixture.round,
    competitionNameZh: "英格蘭超級聯賽",
    competitionShortName: "英超",
    competitionSlug: "premier-league",
    homeTeamName: postponedFixture.homeTeam.nameZh,
    awayTeamName: postponedFixture.awayTeam.nameZh,
  });
  assert.match(postponedIcs, /SUMMARY:\[延期\] 利物浦 vs 曼城（英超）/);
  assert.match(postponedIcs, /STATUS:TENTATIVE/);
  assert.match(postponedIcs, /TRANSP:TRANSPARENT/);

  const cancelledIcs = ics.buildFixtureIcs({
    id: cancelledFixture.id,
    kickoffAt: cancelledFixture.kickoffAt,
    status: cancelledFixture.status,
    round: cancelledFixture.round,
    competitionNameZh: "英格蘭超級聯賽",
    competitionShortName: "英超",
    competitionSlug: "premier-league",
    homeTeamName: cancelledFixture.homeTeam.nameZh,
    awayTeamName: cancelledFixture.awayTeam.nameZh,
  });
  assert.match(cancelledIcs, /SUMMARY:\[取消\] 托特納姆熱刺 vs 紐卡索聯（英超）/);
  assert.match(cancelledIcs, /STATUS:CANCELLED/);
  assert.match(cancelledIcs, /TRANSP:TRANSPARENT/);

  // 3. Rate-limit after successful sync stops cleanly and preserves existing D1 fixtures
  const rateLimitedAfter = await runSingleLeague({
    fdResponse: () => new Response(JSON.stringify({ message: "rate limit" }), { status: 429 }),
  });
  assert.equal(rateLimitedAfter.result.reason, "quota_rate_limited");
  const stillVisible = await (
    await app.dispatch(new URL("/api/matches?competition=premier-league", app.url))
  ).json();
  assert.equal(stillVisible.fixtures.length, 3, "rate-limit failure must preserve prior fixtures");

  // 4. v1.1 Matches mode strictly blocks news read/write, admin routes, and API-Football claim
  for (const [method, pathname] of [
    ["GET", "/transfer-news"],
    ["GET", "/transfer-news/any-article"],
    ["GET", "/api/news"],
    ["GET", "/api/news/any-article"],
    ["GET", "/admin"],
    ["GET", "/admin.rsc"],
    ["GET", "/api/admin"],
    ["POST", "/api/admin"],
    ["POST", "/api/internal/news-433"],
    ["GET", "/api/internal/news-sidecar/state"],
    ["POST", "/api/internal/news-intel/ingest"],
    ["POST", CLAIM_PATH],
    ["GET", INGEST_PATH],
  ]) {
    const res = await app.dispatch(new URL(pathname, app.url), {
      method,
      headers: { authorization: `Bearer ${bindings.MATCHES_SIDECAR_TOKEN}` },
      redirect: "manual",
    });
    assert.equal(res.status, 404, `v1.1 must block ${method} ${pathname}`);
  }

  // 5a. Clause 9.1 runtime D1 revocation: D1 still has 3 fixtures, but all public surfaces & ingest hide/reject immediately!
  await app.db
    .prepare(
      "INSERT INTO pipeline_leases(lease_name, owner_token, acquired_at, expires_at) VALUES (?, 'revoked', ?, '2099-01-01T00:00:00.000Z')",
    )
    .bind("matches-grant-revoked:football-data", new Date().toISOString())
    .run();

  const assertClause91Hidden = async (label) => {
    assert.equal(
      await app.db.prepare("SELECT COUNT(*) AS n FROM fixtures").first("n"),
      3,
      `${label}: D1 still holds historical rows`,
    );
    const revApi = await app.dispatch(
      new URL("/api/matches?competition=premier-league", app.url),
    );
    assert.equal(revApi.status, 200, `${label}: /api/matches`);
    assert.match(revApi.headers.get("cache-control") ?? "", /no-store/);
    const revApiJson = await revApi.json();
    assert.deepEqual(revApiJson.fixtures, [], `${label}: /api/matches must be empty`);
    assert.equal(revApiJson.attribution, null);
    assert.equal(revApiJson.read_state, "disabled");

    const revSearchApi = await (
      await app.dispatch(new URL("/api/search?q=Arsenal", app.url))
    ).json();
    assert.deepEqual(revSearchApi.fixtures, [], `${label}: /api/search fixtures must be empty`);
    assert.ok(
      revSearchApi.teams.every((team) => team.source !== "database"),
      `${label}: /api/search must not expose revoked DB teams`,
    );

    for (const pathname of [
      "/",
      "/matches",
      "/matches/premier-league",
      "/search?q=%E5%85%B5%E5%B7%A5%E5%BB%A0",
      "/my-football",
    ]) {
      const res = await app.dispatch(new URL(pathname, app.url));
      assert.equal(res.status, 200, `${label}: ${pathname}`);
      const html = await res.text();
      const forbiddenPattern =
        pathname === "/my-football"
          ? new RegExp(
              `Football-Data\\.org API|class="match-card|${synth.crossDayUtc.slice(0, 16)}|${synth.postponedUtc.slice(0, 16)}|${synth.cancelledUtc.slice(0, 16)}`,
            )
          : new RegExp(
              `Football-Data\\.org API|切爾西|托特納姆熱刺|class="match-card|${synth.crossDayUtc.slice(0, 16)}`,
            );
      assert.doesNotMatch(
        html,
        forbiddenPattern,
        `${label}: ${pathname} must immediately hide revoked football-data fixtures`,
      );
    }
  };

  await assertClause91Hidden("D1 runtime revocation");
  // Ingest must reject immediately under D1 revocation too
  const revokedIngestRes = await app.dispatch(new URL(INGEST_PATH, app.url), {
    method: "POST",
    headers: ingestCall.headers,
    body: ingestCall.body,
  });
  assert.equal(revokedIngestRes.status, 401);

  // Remove D1 revocation marker, then restart worker with expired/revoked ENV grant (Clause 9.1 env revocation)
  await app.db
    .prepare("DELETE FROM pipeline_leases WHERE lease_name = 'matches-grant-revoked:football-data'")
    .run();
  await closeApp();

  // 5b. Clause 9.1 ENV grant expiry/revocation (expired MVP_MATCHES_GRANT_UNTIL)
  app = await site(
    v11Bindings({ MVP_MATCHES_GRANT_UNTIL: "2020-01-01T00:00:00.000Z" }),
    pkgDir,
    persistDir,
  );
  await assertClause91Hidden("ENV grant expired");
  const expiredIngest = await app.dispatch(new URL(INGEST_PATH, app.url), {
    method: "POST",
    headers: ingestCall.headers,
    body: ingestCall.body,
  });
  assert.equal(expiredIngest.status, 404, "production-entry blocks ingest when grant expired");

  // Sidecar must also stop before making any outbound call when grant expired
  const expiredRun = await runSingleLeague({
    envOverrides: { MVP_MATCHES_GRANT_UNTIL: "2020-01-01T00:00:00.000Z" },
    fdResponse: () => {
      throw new Error("must not reach football-data.org after grant expiry");
    },
  });
  assert.equal(expiredRun.result.ok, false);
  assert.equal(expiredRun.result.reason, "source_grant_expired");
  assert.equal(expiredRun.fdRequests.length, 0);

  // 6. v1.1 fails closed if news read is accidentally turned on
  await closeApp();
  app = await site(v11Bindings({ MVP_NEWS_READ: "433" }), pkgDir, persistDir);
  assert.equal(
    (await app.dispatch(new URL("/", app.url))).status,
    404,
    "v1.1 must fail closed when MVP_NEWS_READ != off",
  );

  // 7. One-click rollback to P0 immediately hides all fixtures even with D1 data still present
  await closeApp();
  app = await site(p0Bindings(), pkgDir, persistDir);
  const p0Home = await app.dispatch(new URL("/", app.url));
  assert.equal(p0Home.status, 200);
  const p0HomeHtml = await p0Home.text();
  assert.match(p0HomeHtml, /賽程功能尚未啟用/);
  assert.doesNotMatch(p0HomeHtml, /切爾西|托特納姆熱刺|Football-Data\.org|class="match-card/);
});

function minimalFootballDataIngestBody() {
  const now = new Date();
  const from = now.toISOString().slice(0, 10);
  const to = new Date(now.getTime() + 42 * 86400_000).toISOString().slice(0, 10);
  return JSON.stringify({
    startedAt: now.toISOString(),
    completedAt: now.toISOString(),
    windowFrom: from,
    windowTo: to,
    requestCounts: { apiFootball: 0, footballData: 1 },
    runId: `run_${crypto.randomUUID().replace(/-/g, "")}`,
    tags: ["football_data_only"],
    results: [
      {
        competitionId: "cmp_premier_league",
        provider: "football_data",
        supported: true,
        success: true,
        fixtures: [],
      },
    ],
  });
}

async function launchWorkerWithoutDb(pkgDir, bindings) {
  const base = path.resolve(pkgDir, "server");
  const config = JSON.parse(await readFile(path.resolve(base, "wrangler.json"), "utf8"));
  const paths = (await readdir(base, { recursive: true })).filter(
    (p) => p.endsWith(".js") && p !== config.main,
  );
  const mf = localRuntime({
    host: "127.0.0.1",
    port: 0,
    modulesRoot: base,
    modules: [config.main, ...paths].map((p) => ({
      type: "ESModule",
      path: path.resolve(base, p),
    })),
    compatibilityFlags: config.compatibility_flags,
    compatibilityDate: config.compatibility_date,
    assets: {
      directory: path.resolve(pkgDir, "client"),
      binding: "ASSETS",
      routerConfig: { has_user_worker: true },
    },
    d1Databases: [],
    bindings,
    outboundService: () => new Response(null, { status: 403 }),
  });
  const url = await mf.ready;
  return {
    url,
    dispatch: (target, init) => mf.dispatchFetch(target, init),
    close: () => mf.dispose(),
  };
}

test("TF-11A fail-closed auth: missing DB binding refuses /api/internal/matches-sidecar/ingest", async (t) => {
  const authSvc = await localService("lib/matches/auth.server.ts");
  const bindings = v11Bindings();
  assert.equal(
    await authSvc.resolveExpectedMatchSidecarToken(bindings),
    null,
    "missing DB binding must resolve to null token (fail-closed)",
  );

  const pkgDir = await createProductionPackage(t);
  const app = await launchWorkerWithoutDb(pkgDir, bindings);
  t.after(() => app.close());

  const res = await app.dispatch(new URL(INGEST_PATH, app.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${bindings.MATCHES_SIDECAR_TOKEN}`,
      "content-type": "application/json",
    },
    body: minimalFootballDataIngestBody(),
  });
  assert.equal(res.status, 401, "ingest must reject when DB binding is missing");
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  assert.equal((await res.json()).error, "unauthorized");
});

test("TF-11A fail-closed auth: D1 revocation query error refuses even when process.env.MATCHES_SIDECAR_TOKEN matches", async (t) => {
  const authSvc = await localService("lib/matches/auth.server.ts");
  const bindings = v11Bindings();
  const prevToken = process.env.MATCHES_SIDECAR_TOKEN;
  process.env.MATCHES_SIDECAR_TOKEN = bindings.MATCHES_SIDECAR_TOKEN;
  t.after(() => {
    if (prevToken === undefined) delete process.env.MATCHES_SIDECAR_TOKEN;
    else process.env.MATCHES_SIDECAR_TOKEN = prevToken;
  });

  // 1. Direct helper: throwing D1 revocation query must return null (no process.env fallback)
  const throwingDb = {
    prepare() {
      return {
        bind() {
          return {
            async first() {
              throw new Error("d1_revocation_query_failed");
            },
          };
        },
      };
    },
  };
  assert.equal(
    await authSvc.resolveExpectedMatchSidecarToken({ ...bindings, DB: throwingDb }),
    null,
    "D1 error must fail closed without falling back to process.env",
  );

  // 2. api-football withinBudget() check remains strictly enforced
  const apiFootballEnv = {
    ...bindings,
    MVP_MATCHES_SYNC: "api-football",
    DB: {
      prepare() {
        return {
          bind() {
            return { async first() { return null; } };
          },
        };
      },
    },
  };
  assert.equal(
    await authSvc.resolveExpectedMatchSidecarToken(apiFootballEnv, "api-football"),
    null,
    "api-football without valid withinBudget() must still be rejected",
  );

  // 3. Real Miniflare Worker: unmigrated DB throws on pipeline_leases query -> must return 401
  const pkgDir = await createProductionPackage(t);
  const app = await site(bindings, pkgDir);
  t.after(() => app.close());

  const res = await app.dispatch(new URL(INGEST_PATH, app.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${bindings.MATCHES_SIDECAR_TOKEN}`,
      "content-type": "application/json",
    },
    body: minimalFootballDataIngestBody(),
  });
  assert.equal(
    res.status,
    401,
    "ingest must fail closed when D1 revocation query throws even with matching token",
  );
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  assert.equal((await res.json()).error, "unauthorized");
});

test("TF-11A Clause 9.1 cache & post-revocation verification: raw /api/matches and public readers stay no-store and empty after revocation", async (t) => {
  // Run directly against raw dist/server (without production-entry.js header override)
  // to prove /api/matches itself emits Cache-Control: no-store for football-data & revocation.
  const bindings = v11Bindings();
  const app = await site(bindings, "dist");
  t.after(() => app.close());
  await migrate(app.db);

  const kickoff = new Date(Date.now() + 48 * 3600_000).toISOString();
  const nowIso = new Date().toISOString();
  await app.db.batch([
    app.db
      .prepare(
        "INSERT INTO teams(team_id, canonical_key, name, name_zh, logo_url, football_data_id, translation_status, created_at, updated_at) VALUES ('t_ars', 'arsenal', 'Arsenal FC', '兵工廠', 'https://crests.football-data.org/57.png', '57', 'verified', ?, ?), ('t_che', 'chelsea', 'Chelsea FC', '切爾西', 'https://crests.football-data.org/61.png', '61', 'verified', ?, ?)",
      )
      .bind(nowIso, nowIso, nowIso, nowIso),
    app.db
      .prepare(
        "INSERT INTO fixtures(fixture_id, football_data_match_id, competition_id, home_team_id, away_team_id, kickoff_at, status, primary_provider, provider_updated_at, last_synced_at, created_at, updated_at) VALUES ('fx_fd_1', '990001', 'cmp_premier_league', 't_ars', 't_che', ?, 'scheduled', 'football_data', ?, ?, ?, ?)",
      )
      .bind(kickoff, nowIso, nowIso, nowIso, nowIso),
    app.db
      .prepare(
        "INSERT INTO competition_sync_state(competition_id, last_attempted_at, last_succeeded_at, last_data_received_at, last_attempt_status, updated_at) VALUES ('cmp_premier_league', ?, ?, ?, 'succeeded', ?)",
      )
      .bind(nowIso, nowIso, nowIso, nowIso),
  ]);

  // 1. Active football-data output on raw Worker must NOT be publicly cached
  const activeRes = await app.dispatch(
    new URL("/api/matches?competition=premier-league", app.url),
  );
  assert.equal(activeRes.status, 200);
  const activeCache = activeRes.headers.get("cache-control") ?? "";
  assert.match(activeCache, /no-store/);
  assert.doesNotMatch(activeCache, /max-age|s-maxage|stale-while-revalidate/);
  const activeJson = await activeRes.json();
  assert.equal(activeJson.fixtures.length, 1);
  assert.equal(activeJson.attribution, ATTRIBUTION);

  // 2. After D1 revocation, raw /api/matches returns empty fixtures + disabled + no-store
  await app.db
    .prepare(
      "INSERT INTO pipeline_leases(lease_name, owner_token, acquired_at, expires_at) VALUES ('matches-grant-revoked:football-data', 'revoked', ?, '2099-01-01T00:00:00.000Z')",
    )
    .bind(nowIso)
    .run();

  const revokedRes = await app.dispatch(
    new URL("/api/matches?competition=premier-league", app.url),
  );
  assert.equal(revokedRes.status, 200);
  const revokedCache = revokedRes.headers.get("cache-control") ?? "";
  assert.match(revokedCache, /no-store/);
  assert.doesNotMatch(revokedCache, /max-age|s-maxage|stale-while-revalidate/);
  const revokedJson = await revokedRes.json();
  assert.deepEqual(revokedJson.fixtures, []);
  assert.equal(revokedJson.read_state, "disabled");
  assert.equal(revokedJson.attribution, null);

  // 3. Also verify public read functions directly via localService + D1 shim return noStore: true
  const publicSvc = await localService("lib/matches/public.server.ts");
  const prevGlobalDb = globalThis.__SITES_D1_TEST_DATABASE__;
  globalThis.__SITES_D1_TEST_DATABASE__ = app.db;
  t.after(() => {
    if (prevGlobalDb === undefined) delete globalThis.__SITES_D1_TEST_DATABASE__;
    else globalThis.__SITES_D1_TEST_DATABASE__ = prevGlobalDb;
  });
  const directUpcoming = await publicSvc.listUpcomingFixtures("premier-league");
  assert.equal(directUpcoming.noStore, true);
  const directOverview = await publicSvc.listAllUpcomingFixtures(50);
  assert.equal(directOverview.noStore, true);

  // 4. Verify search & dynamic pages also return empty fixtures + no-store after revocation
  const [searchApi, plPage] = await Promise.all([
    app.dispatch(new URL("/api/search?q=Arsenal", app.url)),
    app.dispatch(new URL("/matches/premier-league", app.url)),
  ]);
  assert.equal(searchApi.status, 200);
  assert.match(searchApi.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual((await searchApi.json()).fixtures, []);
  assert.equal(plPage.status, 200);
  assert.match(plPage.headers.get("cache-control") ?? "", /no-store/);
  assert.doesNotMatch(await plPage.text(), /切爾西|Football-Data\.org API/);
});

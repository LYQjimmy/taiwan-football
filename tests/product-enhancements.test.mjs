import assert from "node:assert/strict";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { importWorker } from "./import-worker.mjs";
import { seed, site, syntheticReads } from "../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCTION_URL = "https://football-competition-guide-tw.jimmy484002.chatgpt.site";

let vite;
let ics;
let normalize;
let favorites;
let searchUtils;
let worker;

before(async () => {
  vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  ics = await vite.ssrLoadModule("/lib/matches/ics.ts");
  normalize = await vite.ssrLoadModule("/lib/matches/normalize.ts");
  favorites = await vite.ssrLoadModule("/lib/favorites.ts");
  searchUtils = await vite.ssrLoadModule("/lib/search-utils.ts");

  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("product-test", `${process.pid}-${Date.now()}`);
  ({ default: worker } = await importWorker(workerUrl.href));
});

after(async () => {
  await vite?.close();
});

async function fetchWorker(pathname) {
  return worker.fetch(
    new Request(`${PRODUCTION_URL}${pathname}`, {
      headers: { accept: "text/html,application/json" },
    }),
    {
      ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("Taipei date helpers convert UTC midnight boundaries accurately", () => {
  // 2026-12-25T16:30:00Z is 2026-12-26 00:30 in Asia/Taipei (UTC+8).
  assert.equal(normalize.taipeiDateKey("2026-12-25T16:30:00.000Z"), "2026-12-26");
  assert.equal(normalize.taipeiDateKey("2026-12-25T15:59:00.000Z"), "2026-12-25");
  assert.equal(normalize.shiftTaipeiDateKey("2026-12-31", 1), "2027-01-01");
  assert.equal(normalize.shiftTaipeiDateKey("2026-03-01", -1), "2026-02-28");
  assert.equal(normalize.isValidDateKey("2026-12-26"), true);
  assert.equal(normalize.isValidDateKey("2026-02-30"), false);
  assert.equal(normalize.isValidDateKey("not-a-date"), false);
  assert.match(normalize.formatTaipeiDateHeading("2026-12-26"), /12月26日/);
});

test("ICS export generates valid RFC 5545 Asia/Taipei event for scheduled fixtures", () => {
  const output = ics.buildFixtureIcs(
    {
      id: "fix_1001",
      kickoffAt: "2026-12-26T19:45:00.000Z", // 2026-12-27 03:45 Asia/Taipei
      status: "scheduled",
      round: "Matchday 18",
      competitionNameZh: "西班牙甲級聯賽",
      competitionShortName: "西甲",
      competitionSlug: "laliga",
      homeTeamName: "皇家馬德里",
      awayTeamName: "巴塞隆納",
      siteUrl: PRODUCTION_URL,
    },
    new Date("2026-12-26T00:00:00.000Z"),
  );

  assert.match(output, /^BEGIN:VCALENDAR\r\n/);
  assert.match(output, /\r\nEND:VCALENDAR\r\n$/);
  assert.match(output, /TZID:Asia\/Taipei/);
  assert.match(output, /TZOFFSETFROM:\+0800/);
  assert.match(output, /TZOFFSETTO:\+0800/);
  assert.match(output, /METHOD:PUBLISH/);
  assert.match(output, /UID:fixture-fix_1001@footballman\.tw/);
  assert.doesNotMatch(output, /^SEQUENCE:/m);
  assert.match(output, /DTSTART;TZID=Asia\/Taipei:20261227T034500/);
  assert.match(output, /DTEND;TZID=Asia\/Taipei:20261227T054500/);
  assert.match(output, /STATUS:CONFIRMED/);
  assert.match(output, /TRANSP:OPAQUE/);
  assert.match(output, /SUMMARY:皇家馬德里 vs 巴塞隆納（西甲）/);
  assert.match(output.replace(/\r\n /g, ""), /重新匯入無法保證自動更新既有行程/);

  // Every line must respect RFC 5545 75-octet fold limit.
  const encoder = new TextEncoder();
  for (const line of output.split("\r\n")) {
    assert.ok(
      encoder.encode(line).length <= 75,
      `Line exceeded 75 octets: ${line}`,
    );
  }
});

test("ICS export handles UTC+8 year rollover, text escaping, and invalid kickoff", () => {
  // 2026-12-31T17:30:00Z is 2027-01-01 01:30 Asia/Taipei (UTC+8).
  const rollover = ics.buildFixtureIcs(
    {
      id: "fix_year_end",
      kickoffAt: "2026-12-31T17:30:00.000Z",
      status: "scheduled",
      round: "Round; 1, Final\\Test\nExtra",
      competitionNameZh: "英格蘭超級聯賽",
      competitionShortName: "英超",
      competitionSlug: "premier-league",
      homeTeamName: "Club, A",
      awayTeamName: "Club; B",
    },
    new Date("2026-12-31T00:00:00.000Z"),
  );
  assert.match(rollover, /DTSTART;TZID=Asia\/Taipei:20270101T013000/);
  assert.match(rollover, /DTEND;TZID=Asia\/Taipei:20270101T033000/);
  // Unfold before verifying escaped TEXT characters.
  const unfolded = rollover.replace(/\r\n /g, "");
  assert.match(unfolded, /SUMMARY:Club\\, A vs Club\\; B（英超）/);
  assert.match(unfolded, /Round\\; 1\\, Final\\\\Test\\nExtra/);

  assert.throws(
    () =>
      ics.buildFixtureIcs({
        id: "fix_bad",
        kickoffAt: "not-a-valid-date",
        status: "scheduled",
        competitionNameZh: "英超",
        competitionShortName: "英超",
        competitionSlug: "premier-league",
        homeTeamName: "A",
        awayTeamName: "B",
      }),
    /invalid_fixture_kickoff/,
  );
});

test("ICS export handles postponed, suspended, and cancelled fixture states", () => {
  const base = {
    id: "fix_2002",
    kickoffAt: "2026-12-27T14:00:00.000Z",
    competitionNameZh: "英格蘭超級聯賽",
    competitionShortName: "英超",
    competitionSlug: "premier-league",
    homeTeamName: "兵工廠",
    awayTeamName: "利物浦",
  };

  const scheduled = ics.buildFixtureIcs({ ...base, status: "scheduled" });
  const postponed = ics.buildFixtureIcs({ ...base, status: "postponed" });
  assert.match(postponed, /STATUS:TENTATIVE/);
  assert.match(postponed, /METHOD:PUBLISH/);
  assert.match(postponed, /TRANSP:TRANSPARENT/);
  assert.match(postponed, /SUMMARY:\[延期\] 兵工廠 vs 利物浦（英超）/);
  assert.match(postponed.replace(/\r\n /g, ""), /重新匯入無法保證自動更新既有行事曆行程/);
  assert.doesNotMatch(postponed, /^SEQUENCE:/m);

  const cancelled = ics.buildFixtureIcs({ ...base, status: "cancelled" });
  assert.match(cancelled, /STATUS:CANCELLED/);
  assert.match(cancelled, /METHOD:PUBLISH/);
  assert.match(cancelled, /TRANSP:TRANSPARENT/);
  assert.match(cancelled, /SUMMARY:\[取消\] 兵工廠 vs 利物浦（英超）/);
  assert.match(cancelled, /UID:fixture-fix_2002@footballman\.tw/);
  assert.match(cancelled.replace(/\r\n /g, ""), /無法保證自動刪除或更新已匯入的既有行程/);
  assert.doesNotMatch(cancelled, /^SEQUENCE:/m);

  // Stable UID must remain identical across scheduled -> postponed -> cancelled,
  // while never fabricating a non-monotonic SEQUENCE number from status.
  const extractUid = (text) => text.match(/^UID:(.+)$/m)?.[1];
  assert.equal(extractUid(scheduled), "fixture-fix_2002@footballman.tw");
  assert.equal(extractUid(postponed), extractUid(scheduled));
  assert.equal(extractUid(cancelled), extractUid(scheduled));
  assert.doesNotMatch(scheduled, /^SEQUENCE:/m);

  const suspended = ics.buildFixtureIcs({ ...base, status: "suspended" });
  assert.match(suspended, /STATUS:TENTATIVE/);
  assert.match(suspended, /METHOD:PUBLISH/);
  assert.doesNotMatch(suspended, /^SEQUENCE:/m);
  assert.match(suspended, /SUMMARY:\[暫停\] 兵工廠 vs 利物浦（英超）/);

  assert.equal(
    ics.buildFixtureIcsFilename({ ...base, status: "postponed" }),
    "premier-league-20261227-兵工廠-vs-利物浦-postponed.ics",
  );
  assert.equal(
    ics.buildFixtureIcsFilename({ ...base, status: "cancelled" }),
    "premier-league-20261227-兵工廠-vs-利物浦-cancelled.ics",
  );
});

test("Favorites state validates, toggles, and matches fixtures across leagues and teams", () => {
  assert.deepEqual(favorites.parseFavoritesJson("not-json"), favorites.EMPTY_FAVORITES);

  const sanitized = favorites.sanitizeFavoritesState({
    version: 1,
    competitions: ["premier-league", "invalid-slug", "premier-league"],
    teams: [
      { name: "Real Madrid CF", nameZh: "皇家馬德里" },
      { name: "Real Madrid", nameZh: "皇家馬德里" },
    ],
  });
  assert.deepEqual(sanitized.competitions, ["premier-league"]);
  assert.equal(sanitized.teams.length, 1);
  assert.equal(sanitized.teams[0].key, "real madrid");

  const toggledOff = favorites.toggleFavoriteCompetitionInState(sanitized, "premier-league");
  assert.deepEqual(toggledOff.competitions, []);

  const withLaliga = favorites.toggleFavoriteCompetitionInState(toggledOff, "laliga");
  const sampleFixture = {
    id: "fix_1",
    kickoffAt: "2026-12-27T20:00:00.000Z",
    status: "scheduled",
    round: "Matchday 19",
    competition: {
      id: "cmp_laliga",
      slug: "laliga",
      shortName: "西甲",
      name: "LaLiga",
      nameZh: "西班牙甲級聯賽",
      category: "domestic_league",
    },
    homeTeam: { id: "t1", name: "Real Madrid", nameZh: "皇家馬德里", logoUrl: null },
    awayTeam: { id: "t2", name: "FC Barcelona", nameZh: "巴塞隆納", logoUrl: null },
  };
  const reasons = favorites.fixtureMatchReasons(sampleFixture, withLaliga);
  assert.equal(reasons.matchedCompetition, true);
  assert.deepEqual(reasons.matchedTeams, ["皇家馬德里"]);
});

test("Bilingual search matches Chinese, English, and common football aliases", () => {
  assert.ok(searchUtils.searchCompetitions("英超").some((c) => c.slug === "premier-league"));
  assert.ok(searchUtils.searchCompetitions("Premier League").some((c) => c.slug === "premier-league"));
  assert.ok(searchUtils.searchCompetitions("UCL").some((c) => c.slug === "champions-league"));
  assert.ok(searchUtils.searchCompetitions("歐冠").some((c) => c.slug === "champions-league"));

  const teamsZh = searchUtils.searchTeams("巴薩", []);
  assert.ok(teamsZh.some((t) => t.canonicalKey === "barcelona"));

  const teamsEn = searchUtils.searchTeams("Arsenal", []);
  assert.ok(teamsEn.some((t) => t.canonicalKey === "arsenal"));

  const sampleFixtures = [
    {
      id: "fix_el_clasico",
      kickoffAt: "2026-12-28T20:00:00.000Z",
      status: "scheduled",
      round: "Matchday 19",
      competition: {
        id: "cmp_laliga",
        slug: "laliga",
        shortName: "西甲",
        name: "LaLiga",
        nameZh: "西班牙甲級聯賽",
        category: "domestic_league",
      },
      homeTeam: { id: "t1", name: "Real Madrid CF", nameZh: "皇家馬德里", logoUrl: null },
      awayTeam: { id: "t2", name: "FC Barcelona", nameZh: "巴塞隆納", logoUrl: null },
    },
  ];
  assert.equal(searchUtils.searchFixtures("皇馬", sampleFixtures).length, 1);
  assert.equal(searchUtils.searchFixtures("barcelona", sampleFixtures).length, 1);
  assert.equal(searchUtils.searchFixtures("西甲 巴薩", sampleFixtures).length, 1);

  const sampleNews = [
    {
      id: "art_1",
      title: "皇家馬德里關注英超中場",
      summary: "來源指出 Real Madrid 正評估補強選項。",
      category: "transfer",
      subcategory: null,
      source: "fabriziorom",
      published_at: "2026-12-25T10:00:00.000Z",
      updated_at: "2026-12-25T10:00:00.000Z",
      players: [],
      clubs: ["Real Madrid"],
      competitions: ["LaLiga"],
      transfer: null,
      sources: [],
    },
  ];
  assert.equal(searchUtils.searchNewsArticles("皇馬", sampleNews).length, 1);
  assert.equal(searchUtils.searchNewsArticles("Real Madrid", sampleNews).length, 1);
});

test("New search, My Football, and API routes return expected status, scope, and no-store headers", async () => {
  const [searchPageRes, searchApiRes, badApiRes, myFootballRes] = await Promise.all([
    fetchWorker("/search?q=%E5%B7%B4%E5%A1%9E%E9%9A%86%E7%B4%8D"),
    fetchWorker("/api/search?q=Arsenal"),
    fetchWorker("/api/search?q=Arsenal&type=unknown"),
    fetchWorker("/my-football"),
  ]);

  assert.equal(searchPageRes.status, 200);
  assert.match(searchPageRes.headers.get("cache-control") ?? "", /no-store/);
  const searchHtml = await searchPageRes.text();
  assert.match(searchHtml, /實際搜尋範圍/);
  assert.match(searchHtml, /巴塞隆納/);

  assert.equal(searchApiRes.status, 200);
  assert.match(searchApiRes.headers.get("cache-control") ?? "", /no-store/);
  const searchJson = await searchApiRes.json();
  assert.equal(searchJson.query, "Arsenal");
  assert.ok(searchJson.teams.some((t) => t.canonicalKey === "arsenal"));
  assert.equal(searchJson.scope.competitionsTotal, 13);

  assert.equal(badApiRes.status, 400);

  assert.equal(myFootballRes.status, 200);
  assert.match(myFootballRes.headers.get("cache-control") ?? "", /no-store/);
  const myHtml = await myFootballRes.text();
  assert.match(myHtml, /My Football/);
  assert.match(myHtml, /LocalStorage/);
});

test("Search category filtering reports consistent active-category count while preserving all tab counts", async () => {
  const [teamsApiRes, emptyNewsApiRes, emptyNewsPageRes, teamsPageRes] = await Promise.all([
    fetchWorker("/api/search?q=Arsenal&type=teams"),
    fetchWorker("/api/search?q=Arsenal&type=news"),
    fetchWorker("/search?q=Arsenal&type=news"),
    fetchWorker("/search?q=Arsenal&type=teams"),
  ]);

  assert.equal(teamsApiRes.status, 200);
  const teamsJson = await teamsApiRes.json();
  assert.equal(teamsJson.type, "teams");
  assert.equal(teamsJson.teams.length, 1);
  assert.equal(teamsJson.competitions.length, 0);
  assert.equal(teamsJson.fixtures.length, 0);
  assert.equal(teamsJson.news.length, 0);
  assert.equal(teamsJson.visibleCount, 1);
  assert.equal(teamsJson.counts.teams, 1);
  assert.ok(teamsJson.counts.total >= 1);

  assert.equal(emptyNewsApiRes.status, 200);
  const emptyNewsJson = await emptyNewsApiRes.json();
  assert.equal(emptyNewsJson.type, "news");
  assert.equal(emptyNewsJson.news.length, 0);
  assert.equal(emptyNewsJson.visibleCount, 0);
  assert.equal(emptyNewsJson.counts.news, 0);
  assert.equal(emptyNewsJson.counts.teams, 1);
  assert.ok(emptyNewsJson.counts.total >= 1);

  assert.equal(emptyNewsPageRes.status, 200);
  const emptyNewsHtml = await emptyNewsPageRes.text();
  assert.match(emptyNewsHtml, /在「(?:<!-- -->)?新聞(?:<!-- -->)?」分類顯示/);
  assert.match(emptyNewsHtml, /<strong>0<\/strong>\s*筆結果/);
  assert.match(emptyNewsHtml, /球隊(?:<!-- -->)? \((?:<!-- -->)?1(?:<!-- -->)?\)/);
  assert.match(emptyNewsHtml, /新聞(?:<!-- -->)? \((?:<!-- -->)?0(?:<!-- -->)?\)/);
  assert.match(emptyNewsHtml, /在「新聞」分類找不到符合「Arsenal」的結果/);

  assert.equal(teamsPageRes.status, 200);
  const teamsHtml = await teamsPageRes.text();
  assert.match(teamsHtml, /在「(?:<!-- -->)?球隊(?:<!-- -->)?」分類顯示/);
  assert.match(teamsHtml, /<strong>1<\/strong>\s*筆結果/);
});

test("Search, My Football, and Worker routes enforce release flags, revocation, admin boundary, and no-store isolation on real Miniflare D1", async () => {
  // 1. Flags disabled: neither D1 fixtures nor published news leak via search or My Football.
  const locked = await site({});
  try {
    await seed(locked.db);
    const apiNewsRes = await fetch(new URL("/api/search?q=Player", locked.url));
    assert.equal(apiNewsRes.status, 200);
    assert.match(apiNewsRes.headers.get("cache-control") ?? "", /private,\s*no-store/);
    const apiNews = await apiNewsRes.json();
    assert.equal(apiNews.news.length, 0);
    assert.equal(apiNews.scope.matchesUnavailable, true);

    const apiMatchRes = await fetch(new URL("/api/search?q=%E5%90%88%E6%88%90", locked.url));
    const apiMatch = await apiMatchRes.json();
    assert.equal(apiMatch.fixtures.length, 0);
    assert.equal(apiMatch.teams.length, 0);

    const myRes = await fetch(new URL("/my-football", locked.url));
    assert.equal(myRes.status, 200);
    assert.match(myRes.headers.get("cache-control") ?? "", /private,\s*no-store/);
    const myHtml = await myRes.text();
    assert.doesNotMatch(myHtml, /合成藍隊|Player A/);

    // Admin routes remain denied without operator auth.
    assert.equal((await fetch(new URL("/admin", locked.url))).status, 404);
    assert.equal((await fetch(new URL("/api/admin", locked.url))).status, 404);
  } finally {
    await locked.close();
  }

  // 2. Flags enabled: returns approved 433 news and synthetic fixtures, then hides news immediately on grant revocation.
  const enabled = await site(syntheticReads);
  try {
    await seed(enabled.db);
    const beforeApi = await (await fetch(new URL("/api/search?q=Player", enabled.url))).json();
    assert.equal(beforeApi.news.length, 1);
    assert.match(beforeApi.news[0].title, /Player A/);

    const beforeMatches = await (await fetch(new URL("/api/search?q=%E5%90%88%E6%88%90", enabled.url))).json();
    assert.equal(beforeMatches.fixtures.length, 1);
    assert.equal(beforeMatches.scope.matchesUnavailable, false);

    // Cache isolation on HTML, JSON, and RSC endpoints.
    for (const pathname of ["/search?q=Player", "/search.rsc", "/my-football", "/my-football.rsc", "/api/search?q=Player"]) {
      const res = await fetch(new URL(pathname, enabled.url));
      assert.match(
        res.headers.get("cache-control") ?? "",
        /private,\s*no-store/,
        `Expected private, no-store on ${pathname}`,
      );
    }

    // Revoke 433 grant (R-01): Search, My Football, and Home must immediately stop serving Player A.
    await enabled.db.prepare("DELETE FROM pipeline_leases WHERE lease_name='news-grant:433'").run();
    const afterApi = await (await fetch(new URL("/api/search?q=Player", enabled.url))).json();
    assert.equal(afterApi.news.length, 0);

    for (const pathname of ["/", "/search?q=Player", "/my-football"]) {
      const html = await (await fetch(new URL(pathname, enabled.url))).text();
      assert.doesNotMatch(html, /Player A/, `Revoked edition leaked on ${pathname}`);
    }
  } finally {
    await enabled.close();
  }
});

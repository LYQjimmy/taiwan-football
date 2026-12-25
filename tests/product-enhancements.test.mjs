import assert from "node:assert/strict";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { importWorker } from "./import-worker.mjs";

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
  assert.match(output, /DTSTART;TZID=Asia\/Taipei:20261227T034500/);
  assert.match(output, /DTEND;TZID=Asia\/Taipei:20261227T054500/);
  assert.match(output, /STATUS:CONFIRMED/);
  assert.match(output, /TRANSP:OPAQUE/);
  assert.match(output, /SUMMARY:皇家馬德里 vs 巴塞隆納（西甲）/);

  // Every line must respect RFC 5545 75-octet fold limit.
  const encoder = new TextEncoder();
  for (const line of output.split("\r\n")) {
    assert.ok(
      encoder.encode(line).length <= 75,
      `Line exceeded 75 octets: ${line}`,
    );
  }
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

  const postponed = ics.buildFixtureIcs({ ...base, status: "postponed" });
  assert.match(postponed, /STATUS:TENTATIVE/);
  assert.match(postponed, /METHOD:PUBLISH/);
  assert.match(postponed, /TRANSP:TRANSPARENT/);
  assert.match(postponed, /SUMMARY:\[延期\] 兵工廠 vs 利物浦（英超）/);
  assert.match(postponed, /延期/);

  const cancelled = ics.buildFixtureIcs({ ...base, status: "cancelled" });
  assert.match(cancelled, /STATUS:CANCELLED/);
  assert.match(cancelled, /METHOD:CANCEL/);
  assert.match(cancelled, /TRANSP:TRANSPARENT/);
  assert.match(cancelled, /SUMMARY:\[取消\] 兵工廠 vs 利物浦（英超）/);
  assert.match(cancelled, /UID:fixture-fix_2002@footballman\.tw/);

  const suspended = ics.buildFixtureIcs({ ...base, status: "suspended" });
  assert.match(suspended, /STATUS:TENTATIVE/);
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

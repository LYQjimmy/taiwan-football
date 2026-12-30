import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { seed, site } from "../../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PRODUCTION_URL =
  "https://football-competition-guide-tw.jimmy484002.chatgpt.site";

let vite;
let ics;

before(async () => {
  vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  ics = await vite.ssrLoadModule("/lib/matches/ics.ts");
});

after(async () => {
  await vite?.close();
});

test("Wave 1: Single-team season/range .ics export preserves Asia/Taipei cross-day, postponed/cancelled, dedup, and RFC 5545 folding", () => {
  const fixtures = [
    {
      id: "fix_late",
      kickoffAt: "2026-12-31T17:30:00.000Z", // 2027-01-01 01:30 Asia/Taipei
      status: "postponed",
      round: "Matchday 20",
      competitionNameZh: "西班牙甲級聯賽",
      competitionShortName: "西甲",
      competitionSlug: "laliga",
      homeTeamName: "巴塞隆納",
      awayTeamName: "馬德里競技",
    },
    {
      id: "fix_early",
      kickoffAt: "2026-12-25T19:45:00.000Z", // 2026-12-26 03:45 Asia/Taipei
      status: "scheduled",
      round: "Matchday 19",
      competitionNameZh: "西班牙甲級聯賽",
      competitionShortName: "西甲",
      competitionSlug: "laliga",
      homeTeamName: "皇家馬德里",
      awayTeamName: "巴塞隆納",
    },
    // Duplicate id should be deduplicated
    {
      id: "fix_early",
      kickoffAt: "2026-12-25T19:45:00.000Z",
      status: "scheduled",
      round: "Matchday 19",
      competitionNameZh: "西班牙甲級聯賽",
      competitionShortName: "西甲",
      competitionSlug: "laliga",
      homeTeamName: "皇家馬德里",
      awayTeamName: "巴塞隆納",
    },
    {
      id: "fix_cancelled",
      kickoffAt: "2027-01-10T14:00:00.000Z", // 2027-01-10 22:00 Asia/Taipei
      status: "cancelled",
      round: "Matchday 21",
      competitionNameZh: "歐洲冠軍聯賽",
      competitionShortName: "歐冠",
      competitionSlug: "champions-league",
      homeTeamName: "巴塞隆納",
      awayTeamName: "拜仁慕尼黑",
    },
  ];

  // 1. Full season export
  const seasonIcs = ics.buildTeamScheduleIcs(
    {
      teamName: "巴塞隆納",
      teamKey: "barcelona",
      fixtures,
      siteUrl: PRODUCTION_URL,
    },
    new Date("2026-12-20T00:00:00.000Z"),
  );

  assert.match(seasonIcs, /^BEGIN:VCALENDAR\r\n/);
  assert.match(seasonIcs, /\r\nEND:VCALENDAR\r\n$/);
  assert.equal((seasonIcs.match(/^BEGIN:VEVENT$/gm) ?? []).length, 3);
  assert.equal((seasonIcs.match(/^END:VEVENT$/gm) ?? []).length, 3);
  assert.doesNotMatch(seasonIcs, /^SEQUENCE:/m);
  assert.match(seasonIcs, /X-WR-TIMEZONE:Asia\/Taipei/);
  assert.match(seasonIcs, /TZID:Asia\/Taipei/);

  const unfolded = seasonIcs.replace(/\r\n /g, "");
  assert.match(unfolded, /X-WR-CALNAME:巴塞隆納賽程（整季已同步賽程）｜FOOTBALL 101/);
  assert.match(unfolded, /UID:fixture-fix_early@footballman\.tw/);
  assert.match(unfolded, /UID:fixture-fix_late@footballman\.tw/);
  assert.match(unfolded, /UID:fixture-fix_cancelled@footballman\.tw/);
  assert.match(unfolded, /DTSTART;TZID=Asia\/Taipei:20261226T034500/);
  assert.match(unfolded, /DTSTART;TZID=Asia\/Taipei:20270101T013000/);
  assert.match(unfolded, /SUMMARY:\[延期\] 巴塞隆納 vs 馬德里競技（西甲）/);
  assert.match(unfolded, /SUMMARY:\[取消\] 巴塞隆納 vs 拜仁慕尼黑（歐冠）/);

  // Chronological order: fix_early before fix_late before fix_cancelled
  assert.ok(
    unfolded.indexOf("UID:fixture-fix_early@footballman.tw") <
      unfolded.indexOf("UID:fixture-fix_late@footballman.tw"),
  );
  assert.ok(
    unfolded.indexOf("UID:fixture-fix_late@footballman.tw") <
      unfolded.indexOf("UID:fixture-fix_cancelled@footballman.tw"),
  );

  // Every folded line <= 75 UTF-8 octets
  const encoder = new TextEncoder();
  for (const line of seasonIcs.split("\r\n")) {
    assert.ok(encoder.encode(line).length <= 75, `Line exceeded 75 octets: ${line}`);
  }

  // 2. Date-range filtered export (inclusive Asia/Taipei date keys)
  const rangeIcs = ics.buildTeamScheduleIcs(
    {
      teamName: "巴塞隆納",
      teamKey: "barcelona",
      fixtures,
      fromDateKey: "2026-12-26",
      toDateKey: "2027-01-01",
    },
    new Date("2026-12-20T00:00:00.000Z"),
  );
  assert.equal((rangeIcs.match(/^BEGIN:VEVENT$/gm) ?? []).length, 2);
  assert.doesNotMatch(rangeIcs, /fix_cancelled/);

  // 3. Empty range throws cleanly
  assert.throws(
    () =>
      ics.buildTeamScheduleIcs({
        teamName: "巴塞隆納",
        fixtures,
        fromDateKey: "2028-01-01",
        toDateKey: "2028-01-31",
      }),
    /empty_team_schedule/,
  );

  // 4. Deterministic filenames
  assert.equal(
    ics.buildTeamScheduleIcsFilename({
      teamName: "巴塞隆納",
      teamKey: "barcelona",
      rangeSlug: "season",
    }),
    "team-barcelona-season.ics",
  );
  assert.equal(
    ics.buildTeamScheduleIcsFilename({
      teamName: "巴塞隆納",
      teamKey: "barcelona",
      fromDateKey: "2026-12-26",
      toDateKey: "2027-01-24",
    }),
    "team-barcelona-20261226-20270124.ics",
  );
});

test("Wave 1: PWA manifest and static-only service worker preserve no-store and SSR/RSC safety", async () => {
  const manifestRaw = await readFile(
    path.resolve(root, "public/manifest.webmanifest"),
    "utf8",
  );
  const manifest = JSON.parse(manifestRaw);
  assert.equal(manifest.lang, "zh-Hant-TW");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/matches");
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 1);
  assert.ok(manifest.icons.some((icon) => icon.src === "/pwa-icon.svg"));

  const swSource = await readFile(path.resolve(root, "lib/pwa/service-worker.ts"), "utf8");
  assert.match(swSource, /NEVER_CACHE_RE/);
  assert.match(swSource, /no-store/);
  assert.match(swSource, /private/);
  assert.match(swSource, /rsc/);
  assert.match(swSource, /request\.mode === "navigate"/);
  // Offline fallback response itself must remain private, no-store
  assert.match(swSource, /"Cache-Control":\s*"private, no-store"/);
});

test("Wave 1: production-entry serves PWA manifest and sw.js cleanly while preserving fail-closed and no-store rules", async (t) => {
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const pkgDir = await mkdtemp(path.resolve(root, ".test-results/wave1-prod-"));
  t.after(() => rm(pkgDir, { recursive: true, force: true }));
  await cp(path.resolve(root, "dist/server"), path.resolve(pkgDir, "server"), {
    recursive: true,
  });
  await cp(path.resolve(root, "dist/client"), path.resolve(pkgDir, "client"), {
    recursive: true,
  });
  await cp(
    path.resolve(root, "config/mvp/production-entry.js"),
    path.resolve(pkgDir, "server/production.js"),
  );
  const built = JSON.parse(
    await readFile(path.resolve(pkgDir, "server/wrangler.json"), "utf8"),
  );
  await writeFile(
    path.resolve(pkgDir, "server/wrangler.json"),
    JSON.stringify({ ...built, main: "production.js" }, null, 2) + "\n",
  );

  const app = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.1-matches",
      MVP_MATCHES_READ: "off",
      MVP_NEWS_READ: "off",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_INTEL_INGEST: "off",
    },
    pkgDir,
  );
  t.after(() => app.close());
  await seed(app.db);

  const [manifestRes, swRes, iconRes, homeRes] = await Promise.all([
    app.dispatch(new URL("/manifest.webmanifest", app.url)),
    app.dispatch(new URL("/sw.js", app.url)),
    app.dispatch(new URL("/pwa-icon.svg", app.url)),
    app.dispatch(new URL("/", app.url)),
  ]);

  assert.equal(manifestRes.status, 200);
  const parsedManifest = JSON.parse(await manifestRes.text());
  assert.equal(parsedManifest.lang, "zh-Hant-TW");
  assert.equal(parsedManifest.display, "standalone");

  assert.equal(swRes.status, 200);
  assert.equal(swRes.headers.get("cache-control"), "no-cache");
  assert.equal(swRes.headers.get("x-content-type-options"), "nosniff");
  const swText = await swRes.text();
  assert.match(swText, /NEVER_CACHE_RE/);

  assert.equal(iconRes.status, 200);
  assert.equal(homeRes.status, 200);
  assert.match(homeRes.headers.get("cache-control") ?? "", /private,\s*no-store/);
  const homeHtml = await homeRes.text();
  assert.match(homeHtml, /manifest\.webmanifest/);

  // Direct verification of production-entry.js header enforcement when run_worker_first is active
  const stubDir = await mkdtemp(path.resolve(root, ".test-results/wave1-entry-"));
  t.after(() => rm(stubDir, { recursive: true, force: true }));
  await writeFile(
    path.resolve(stubDir, "index.js"),
    "export default { async fetch(req) { const p = new URL(req.url).pathname; if (p === '/sw.js') return new Response('// sw', { status: 200, headers: { 'Content-Type': 'text/javascript; charset=utf-8' } }); return new Response('<html>ok</html>', { headers: { 'Content-Type': 'text/html' } }); } };\n",
  );
  await cp(
    path.resolve(root, "config/mvp/production-entry.js"),
    path.resolve(stubDir, "production.js"),
  );
  const { default: prodEntry } = await import(
    `file:///${path.resolve(stubDir, "production.js").replaceAll("\\", "/")}`
  );
  const prodEnv = {
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.1-matches",
    MVP_MATCHES_READ: "off",
    MVP_NEWS_READ: "off",
    MVP_MATCHES_SYNC: "off",
    MVP_NEWS_INTEL_INGEST: "off",
    ASSETS: {
      fetch: async (req) => {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/manifest.webmanifest") return new Response("{}", { status: 200 });
        if (pathname === "/sw.js") return new Response("// sw", { status: 200, headers: { "Content-Type": "text/javascript" } });
        return new Response("not found", { status: 404 });
      },
    },
  };
  const directManifest = await prodEntry.fetch(new Request(`${PRODUCTION_URL}/manifest.webmanifest`), prodEnv, {});
  assert.equal(directManifest.status, 200);
  assert.match(directManifest.headers.get("content-type") ?? "", /manifest\+json/);
  assert.equal(directManifest.headers.get("x-content-type-options"), "nosniff");

  const directSw = await prodEntry.fetch(new Request(`${PRODUCTION_URL}/sw.js`), prodEnv, {});
  assert.equal(directSw.status, 200);
  assert.equal(directSw.headers.get("cache-control"), "no-cache");
  assert.equal(directSw.headers.get("x-content-type-options"), "nosniff");

  // Fail-closed still blocks admin & internal routes
  for (const blocked of ["/admin", "/api/admin", "/api/internal/news-intel/ingest", "/transfer-news"]) {
    assert.equal((await app.dispatch(new URL(blocked, app.url))).status, 404, blocked);
  }
});

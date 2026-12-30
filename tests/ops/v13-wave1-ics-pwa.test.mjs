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

test("Wave 1: PWA manifest and P1-02-R1 hardened service worker enforce no-cache revalidation, /assets bypass, precache checks, _rsc bypass, and purge on revoke/404", async () => {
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

  const swMod = await vite.ssrLoadModule("/lib/pwa/service-worker.ts");
  const swSource = swMod.SERVICE_WORKER_SOURCE;
  assert.doesNotMatch(swSource, /cache\.addAll\(/, "must not blindly call cache.addAll without header/MIME checks");
  assert.doesNotMatch(swSource, /IMMUTABLE_HASHED_ASSET_RE/, "P1-02-R1: must remove prefix-based cache-first regex");
  assert.match(swSource, /tf-static-v3/);
  assert.match(swSource, /searchParams\.has\("_rsc"\)/);
  assert.match(swSource, /FORBIDDEN_CONTENT_TYPES/);
  assert.match(swSource, /REVALIDATED_STATIC_ASSET_RE/);
  assert.match(swSource, /NEVER_CACHE_RE[\s\S]*assets/);
  assert.match(swSource, /cache:\s*"no-cache"/);
  assert.match(swSource, /"Cache-Control":\s*"private, no-store"/);

  // Execute the actual SERVICE_WORKER_SOURCE inside an in-memory ServiceWorker mock harness
  const listeners = new Map();
  const stores = new Map([
    ["tf-static-v1", new Map([["/old-v1", new Response("stale-v1")]])],
    ["tf-static-v2", new Map([["/old-v2", new Response("stale-v2")]])],
  ]);
  const deleteCalls = [];
  const makeCache = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    const keyOf = (req) => (typeof req === "string" ? req : new URL(req.url).pathname);
    return {
      put: async (req, res) => { map.set(keyOf(req), res); },
      match: async (req) => map.get(keyOf(req)),
      delete: async (req) => {
        const key = keyOf(req);
        deleteCalls.push({ cache: name, key });
        return map.delete(key);
      },
    };
  };
  const cachesMock = {
    open: async (name) => makeCache(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (req) => {
      for (const name of stores.keys()) {
        const hit = await makeCache(name).match(req);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  let mockFetchHandler = async () => new Response("missing", { status: 404 });
  const fetchCalls = [];
  const mockSelf = {
    location: { origin: PRODUCTION_URL },
    addEventListener: (type, fn) => listeners.set(type, fn),
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  const runner = new Function("self", "caches", "fetch", "Response", "URL", swSource);
  runner(
    mockSelf,
    cachesMock,
    (req, init) => {
      fetchCalls.push({
        path: typeof req === "string" ? req : new URL(req.url).pathname,
        init: init ?? null,
      });
      return mockFetchHandler(req, init);
    },
    Response,
    URL,
  );

  // 1. Install precache checks no-store/private & Content-Type (skips unsafe responses) and uses cache: "no-cache"
  mockFetchHandler = async (input) => {
    const p = typeof input === "string" ? input : new URL(input.url).pathname;
    if (p === "/favicon.svg") {
      return new Response("<svg/>", {
        status: 200,
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" },
      });
    }
    if (p === "/pwa-icon.svg") {
      // Must NOT be cached because Cache-Control has no-store
      return new Response("<svg/>", {
        status: 200,
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "private, no-store" },
      });
    }
    if (p === "/manifest.webmanifest") {
      // Must NOT be cached when returning text/html error page
      return new Response("<html>error</html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    return new Response("not found", { status: 404 });
  };
  const installWaits = [];
  listeners.get("install")({ waitUntil: (p) => installWaits.push(p) });
  await Promise.all(installWaits);
  const v3Store = stores.get("tf-static-v3");
  assert.ok(v3Store.has("/favicon.svg"), "valid 200 static svg should be precached in tf-static-v3");
  assert.equal(v3Store.has("/pwa-icon.svg"), false, "no-store asset must NOT be precached");
  assert.equal(v3Store.has("/manifest.webmanifest"), false, "text/html response must NOT be precached");
  assert.ok(
    fetchCalls.every((c) => c.init?.cache === "no-cache"),
    "precache fetches must pass { cache: 'no-cache' }",
  );

  // Activate cleans up stale cache versions tf-static-v1 & tf-static-v2
  const activateWaits = [];
  listeners.get("activate")({ waitUntil: (p) => activateWaits.push(p) });
  await Promise.all(activateWaits);
  assert.equal(stores.has("tf-static-v1"), false, "activate must remove tf-static-v1");
  assert.equal(stores.has("tf-static-v2"), false, "activate must remove tf-static-v2");
  assert.equal(stores.has("tf-static-v3"), true, "activate keeps tf-static-v3");

  // Helper to dispatch fetch event to SW
  const dispatchSwFetch = async (urlStr, { method = "GET", mode = "cors", headers = {} } = {}) => {
    let responded = null;
    const req = {
      url: urlStr,
      method,
      mode,
      headers: new Headers(headers),
    };
    listeners.get("fetch")({
      request: req,
      respondWith: (promise) => { responded = promise; },
    });
    return responded ? { intercepted: true, response: await responded } : { intercepted: false, response: null };
  };

  // 2. Explicit bypass for /assets/* (P1-02-R1), ?_rsc=, RSC: 1 header, .rsc, /api/*, /admin*
  for (const bypassUrl of [
    `${PRODUCTION_URL}/assets/logo.svg`,
    `${PRODUCTION_URL}/assets/team.png`,
    `${PRODUCTION_URL}/matches?_rsc=1a2b3c`,
    `${PRODUCTION_URL}/_next/static/chunk.js?_rsc=xyz`,
    `${PRODUCTION_URL}/matches.rsc`,
    `${PRODUCTION_URL}/api/matches`,
    `${PRODUCTION_URL}/admin`,
  ]) {
    const res = await dispatchSwFetch(bypassUrl);
    assert.equal(res.intercepted, false, `SW must bypass ${bypassUrl}`);
  }
  assert.equal(v3Store.has("/assets/logo.svg"), false);
  assert.equal(v3Store.has("/assets/team.png"), false);
  const rscHeaderRes = await dispatchSwFetch(`${PRODUCTION_URL}/_next/static/chunk.js`, {
    headers: { rsc: "1" },
  });
  assert.equal(rscHeaderRes.intercepted, false, "SW must bypass RSC: 1 header");

  // 3. P1-02-R1: /_next/static/chunk.js MUST use revalidated network-first with { cache: "no-cache" }, NOT cache-first!
  fetchCalls.length = 0;
  deleteCalls.length = 0;
  mockFetchHandler = async () =>
    new Response("console.log('v1');", {
      status: 200,
      headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "public, max-age=31536000" },
    });
  const chunk1 = await dispatchSwFetch(`${PRODUCTION_URL}/_next/static/chunk.js`);
  assert.equal(chunk1.intercepted, true);
  assert.equal(await chunk1.response.text(), "console.log('v1');");
  assert.equal(v3Store.has("/_next/static/chunk.js"), true);
  assert.equal(fetchCalls.at(-1)?.init?.cache, "no-cache");

  // Upstream updates /_next/static/chunk.js -> MUST NOT serve stale cached v1 (not cache-first!)
  mockFetchHandler = async () =>
    new Response("console.log('v2');", {
      status: 200,
      headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "public, max-age=31536000" },
    });
  const chunk2 = await dispatchSwFetch(`${PRODUCTION_URL}/_next/static/chunk.js`);
  assert.equal(chunk2.intercepted, true);
  assert.equal(await chunk2.response.text(), "console.log('v2');", "/_next/static/chunk.js must revalidate via network-first");
  assert.equal(fetchCalls.at(-1)?.init?.cache, "no-cache");

  // Upstream returns HTTP 404 on /_next/static/chunk.js -> MUST call cache.delete() and purge cached entry!
  mockFetchHandler = async () =>
    new Response("not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  const chunk404 = await dispatchSwFetch(`${PRODUCTION_URL}/_next/static/chunk.js`);
  assert.equal(chunk404.response.status, 404);
  assert.equal(v3Store.has("/_next/static/chunk.js"), false, "HTTP 404 must purge cached /_next/static/chunk.js");
  assert.ok(deleteCalls.some((d) => d.key === "/_next/static/chunk.js"), "cache.delete must be called on 404");

  // Upstream returns Cache-Control: private on /_next/static/chunk.js -> MUST purge stale cache
  v3Store.set("/_next/static/chunk.js", new Response("stale"));
  mockFetchHandler = async () =>
    new Response("console.log('private');", {
      status: 200,
      headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "private" },
    });
  const chunkPrivate = await dispatchSwFetch(`${PRODUCTION_URL}/_next/static/chunk.js`);
  assert.equal(await chunkPrivate.response.text(), "console.log('private');");
  assert.equal(v3Store.has("/_next/static/chunk.js"), false, "Cache-Control: private must purge cached asset");

  // Content-Type validation: static path returning text/html MUST NOT be cached
  mockFetchHandler = async () =>
    new Response("<html>404</html>", {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  const htmlOnStatic = await dispatchSwFetch(`${PRODUCTION_URL}/_next/static/fake-html.js`);
  assert.equal(htmlOnStatic.intercepted, true);
  assert.equal(v3Store.has("/_next/static/fake-html.js"), false, "text/html on static path must never be cached");

  // 4. Unhashed static asset (/manifest.webmanifest): network-first with { cache: "no-cache" } + deletes stale cache on no-store / offline fallback
  mockFetchHandler = async () =>
    new Response('{"v":1}', {
      status: 200,
      headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "public, max-age=60" },
    });
  const m1 = await dispatchSwFetch(`${PRODUCTION_URL}/manifest.webmanifest`);
  assert.equal(await m1.response.text(), '{"v":1}');
  assert.equal(v3Store.has("/manifest.webmanifest"), true);
  assert.equal(fetchCalls.at(-1)?.init?.cache, "no-cache");

  // Offline fallback returns cached manifest when network throws
  mockFetchHandler = async () => {
    throw new Error("offline");
  };
  const mOffline = await dispatchSwFetch(`${PRODUCTION_URL}/manifest.webmanifest`);
  assert.equal(await mOffline.response.text(), '{"v":1}');

  // Upstream revokes cacheability with private, no-store -> stale cache entry MUST be deleted!
  deleteCalls.length = 0;
  mockFetchHandler = async () =>
    new Response('{"v":3}', {
      status: 200,
      headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "private, no-store" },
    });
  const m3 = await dispatchSwFetch(`${PRODUCTION_URL}/manifest.webmanifest`);
  assert.equal(await m3.response.text(), '{"v":3}');
  assert.equal(v3Store.has("/manifest.webmanifest"), false, "no-store response must purge stale cached unhashed asset");
  assert.ok(deleteCalls.some((d) => d.key === "/manifest.webmanifest"), "cache.delete must be called on no-store");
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

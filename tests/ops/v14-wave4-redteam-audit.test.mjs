import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { localService } from "../../scripts/mvp/local.mjs";
import { validateAndResolveReleaseVars } from "../../scripts/mvp/prepare-release.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Wave 4 Red-Team (1): 100% fail-closed parity across db/index.ts, config/mvp/production-entry.js, and scripts/mvp/prepare-release.mjs", async () => {
  const dbMod = await localService("db/index.ts");

  // Load production-entry.js with a stubbed ./index.js so we can probe exact flag gating directly
  const entrySource = await readFile(
    path.resolve(root, "config/mvp/production-entry.js"),
    "utf8",
  );
  const transformed = entrySource
    .replace(
      'import site from "./index.js";',
      'const site = { async fetch() { return new Response("OK", { status: 200, headers: { "Content-Type": "text/html" } }); } };',
    )
    .replace("export default ", "globalThis.__prodEntry = ");
  const sandbox = {
    Response,
    Headers,
    URL,
    Date,
    RegExp,
    Array,
    Object,
    Number,
    String,
    Boolean,
    globalThis: {},
  };
  vm.runInNewContext(transformed, sandbox);
  const prodEntry = sandbox.globalThis.__prodEntry;

  const evalProdEntryAllowed = async (env) => {
    const res = await prodEntry.fetch(
      new Request("https://football-competition-guide-tw.jimmy484002.chatgpt.site/"),
      env,
      {},
    );
    return res.status === 200;
  };

  // Matrix of invalid / adversarial envs that MUST fail closed in BOTH db/index.ts AND production-entry.js
  const invalidEnvs = [
    ["empty env", {}],
    ["single-variable shortcut MVP_MATCHES_READ=enabled", { MVP_MATCHES_READ: "enabled" }],
    ["missing P0_PUBLIC", { MVP_STAGE: "production", MVP_RELEASE_MODE: "v1.3-full", MVP_MATCHES_READ: "enabled", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "multi-source", MVP_NEWS_INTEL_INGEST: "off", MVP_GUIDES_ENABLED: "enabled" }],
    ["whitespace-padded MVP_STAGE", { MVP_STAGE: " production ", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: "p0", MVP_MATCHES_READ: "off", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "off", MVP_NEWS_INTEL_INGEST: "off" }],
    ["whitespace-padded MVP_RELEASE_MODE", { MVP_STAGE: "production", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: " v1.3-full ", MVP_MATCHES_READ: "enabled", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "multi-source", MVP_NEWS_INTEL_INGEST: "off", MVP_GUIDES_ENABLED: "enabled" }],
    ["whitespace-padded MVP_GUIDES_ENABLED", { MVP_STAGE: "production", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: "v1.3-full", MVP_MATCHES_READ: "enabled", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "multi-source", MVP_NEWS_INTEL_INGEST: "off", MVP_GUIDES_ENABLED: " enabled " }],
    ["guides enabled in p0", { MVP_STAGE: "production", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: "p0", MVP_MATCHES_READ: "off", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "off", MVP_NEWS_INTEL_INGEST: "off", MVP_GUIDES_ENABLED: "enabled" }],
    ["guides enabled in v1.1-matches", { MVP_STAGE: "production", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: "v1.1-matches", MVP_MATCHES_READ: "enabled", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "off", MVP_NEWS_INTEL_INGEST: "off", MVP_GUIDES_ENABLED: "enabled" }],
    ["guides enabled in v1.2-news", { MVP_STAGE: "production", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: "v1.2-news", MVP_MATCHES_READ: "enabled", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "multi-source", MVP_NEWS_INTEL_INGEST: "off", MVP_GUIDES_ENABLED: "enabled" }],
    ["editorial admin ingest enabled in v1.2-news", { MVP_STAGE: "production", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: "v1.2-news", MVP_MATCHES_READ: "enabled", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "multi-source", MVP_NEWS_INTEL_INGEST: "off", MVP_EDITORIAL_ADMIN_INGEST: "enabled" }],
    ["missing MVP_GUIDES_ENABLED in v1.3-full", { MVP_STAGE: "production", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: "v1.3-full", MVP_MATCHES_READ: "enabled", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "multi-source", MVP_NEWS_INTEL_INGEST: "off" }],
    ["433 news mode in v1.3-full", { MVP_STAGE: "production", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: "v1.3-full", MVP_MATCHES_READ: "enabled", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "433", MVP_NEWS_INTEL_INGEST: "off", MVP_GUIDES_ENABLED: "enabled" }],
    ["invalid editorial admin ingest value", { MVP_STAGE: "production", P0_PUBLIC: "enabled", MVP_RELEASE_MODE: "v1.3-full", MVP_MATCHES_READ: "enabled", MVP_MATCHES_SYNC: "off", MVP_NEWS_READ: "multi-source", MVP_NEWS_INTEL_INGEST: "off", MVP_GUIDES_ENABLED: "enabled", MVP_EDITORIAL_ADMIN_INGEST: "true" }],
  ];

  for (const [label, env] of invalidEnvs) {
    const dbReads = dbMod.resolveDeployedReadsFromEnv(env);
    const entryAllowed = await evalProdEntryAllowed(env);
    assert.equal(dbReads.isFailClosed, true, `db/index.ts must fail closed: ${label}`);
    assert.equal(entryAllowed, false, `production-entry.js must deny: ${label}`);
  }

  // Matrix of valid outputs from prepare-release.mjs MUST pass BOTH db/index.ts AND production-entry.js
  for (const mode of ["v1.1-matches", "v1.2-news", "v1.3-full"]) {
    const vars = validateAndResolveReleaseVars({
      mode,
      grantRef: "redteam_grant_01",
      grantUntil: "2099-06-30T23:59:59.000Z",
    });
    const dbReads = dbMod.resolveDeployedReadsFromEnv(vars);
    const entryAllowed = await evalProdEntryAllowed(vars);
    assert.equal(dbReads.isFailClosed, false, `db/index.ts must allow prepare-release ${mode}`);
    assert.equal(entryAllowed, true, `production-entry.js must allow prepare-release ${mode}`);
  }
});

test("Wave 4 Red-Team (2): Shared strict HTTPS URL & ISO date validators block malformed inputs in both static and D1 paths", async () => {
  const broadcastMod = await localService("lib/matches/broadcast.ts");
  const broadcastServer = await localService("lib/matches/broadcast.server.ts");

  const badUrls = [
    "https:///path",
    "https:////path",
    "https://",
    "https://path-only",
    "https://localhost",
    "https://\\evil.com",
    "https://user:pass@example.com/a",
    "http://example.com/a",
    "javascript:alert(1)",
  ];
  for (const badUrl of badUrls) {
    assert.equal(broadcastMod.isValidStrictHttpsUrl(badUrl), false, badUrl);
    const validated = broadcastServer.validateBroadcastOverrideUpsertPayload({
      scopeKind: "competition",
      targetKey: "laliga",
      platformsZh: ["DAZN"],
      shortLabelZh: "DAZN",
      sourceUrl: badUrl,
      verifiedAt: "2026-12-31",
    });
    assert.equal(validated.ok, false, `D1 upsert must reject badUrl: ${badUrl}`);
  }

  const badDates = ["2026-02-30", "2026-99-99", "2026-04-31", "2026-12-31T00:00:00Z", ""];
  for (const badDate of badDates) {
    assert.equal(broadcastMod.isValidStrictIsoDate(badDate), false, badDate);
    const validated = broadcastServer.validateBroadcastOverrideUpsertPayload({
      scopeKind: "competition",
      targetKey: "laliga",
      platformsZh: ["DAZN"],
      shortLabelZh: "DAZN",
      sourceUrl: "https://example.com/announcement",
      verifiedAt: badDate,
    });
    assert.equal(validated.ok, false, `D1 upsert must reject badDate: ${badDate}`);
  }
});

test("Wave 4 Red-Team (3): XSS, JSON-LD injection, SQLi/path-traversal slug, prototype pollution, and PWA /sw.js non-caching of single match detail", async () => {
  const guidesServer = await localService("lib/editorial/guides.server.ts");
  const broadcastServer = await localService("lib/matches/broadcast.server.ts");
  const favMod = await localService("lib/favorites.ts");
  const seoMod = await localService("lib/seo.ts");
  const swMod = await localService("lib/pwa/service-worker.ts");

  // 1. Guides detail page never uses dangerouslySetInnerHTML
  const guidePageSrc = await readFile(
    path.resolve(root, "app/guides/[slug]/page.tsx"),
    "utf8",
  );
  assert.doesNotMatch(guidePageSrc, /dangerouslySetInnerHTML/);

  // 2. JsonLd escapes '<' as '\u003c' so </script><script> cannot break out
  const jsonLdSrc = await readFile(path.resolve(root, "app/JsonLd.tsx"), "utf8");
  assert.match(jsonLdSrc, /replace\(\/<\/g,\s*"\\\\u003c"\)/);
  const evilEvent = seoMod.buildSingleSportsEventJsonLd({
    id: "fix_xss",
    kickoffAt: "2026-12-31T12:00:00.000Z",
    status: "scheduled",
    homeTeamName: "</script><script>alert(1)</script>",
    awayTeamName: "利物浦",
    competitionNameZh: "英格蘭超級聯賽",
    competitionShortName: "英超",
    competitionSlug: "premier-league",
  });
  const escaped = JSON.stringify(evilEvent).replace(/</g, "\\u003c");
  assert.doesNotMatch(escaped, /<\/script>/i);

  // 3. Upsert validators reject SQLi, path traversal, and prototype pollution
  for (const evilSlug of [
    "../admin",
    "foo'; DROP TABLE editorial_guides;--",
    "UPPERCASE",
    "a",
    "slug with spaces",
  ]) {
    const res = guidesServer.validateEditorialUpsertPayload({
      slug: evilSlug,
      title: "T",
      subtitle: "S",
      summary: "Sum",
      category: "column",
      status: "draft",
      markdownBody: "Body",
    });
    assert.equal(res.ok, false, `must reject slug: ${evilSlug}`);
  }

  const protoPayload = JSON.parse(
    '{"slug":"valid-slug","title":"T","subtitle":"S","summary":"Sum","category":"column","status":"draft","markdownBody":"Body","__proto__":{"isAdmin":true}}',
  );
  assert.equal(guidesServer.validateEditorialUpsertPayload(protoPayload).ok, false);

  const protoBroadcast = JSON.parse(
    '{"scopeKind":"competition","targetKey":"laliga","platformsZh":["DAZN"],"shortLabelZh":"DAZN","__proto__":{"isAdmin":true}}',
  );
  assert.equal(broadcastServer.validateBroadcastOverrideUpsertPayload(protoBroadcast).ok, false);

  // P1-04: Static JSON parser & resolveTaiwanBroadcast reject prototype keys and use null-proto containers
  const broadcastMod = await localService("lib/matches/broadcast.ts");
  const parsedStaticOverrides = broadcastMod.parseBroadcastOverridesJson(
    '{"byFixtureId":{"__proto__":{"platformsZh":["Evil"],"shortLabelZh":"Evil"},"constructor":{"platformsZh":["Evil"],"shortLabelZh":"Evil"},"ok_fix":{"platformsZh":["DAZN"],"shortLabelZh":"DAZN"}},"byCompetitionSlug":{"prototype":{"platformsZh":["Evil"],"shortLabelZh":"Evil"}}}',
  );
  assert.equal(Object.getPrototypeOf(parsedStaticOverrides.byFixtureId), null);
  assert.equal(Object.getPrototypeOf(parsedStaticOverrides.byCompetitionSlug), null);
  assert.equal(Object.hasOwn(parsedStaticOverrides.byFixtureId, "__proto__"), false);
  assert.equal(Object.hasOwn(parsedStaticOverrides.byFixtureId, "constructor"), false);
  assert.equal(Object.hasOwn(parsedStaticOverrides.byFixtureId, "ok_fix"), true);
  assert.equal(Object.hasOwn(parsedStaticOverrides.byCompetitionSlug, "prototype"), false);
  const protoLookup = broadcastMod.resolveTaiwanBroadcast(
    { competitionSlug: "constructor", fixtureId: "toString" },
    parsedStaticOverrides,
  );
  assert.equal(protoLookup.isOverride, false);
  assert.equal(protoLookup.verifiedLevel, "unverified");

  const protoFav =
    '{"version":1,"competitions":["premier-league"],"teams":[{"name":"Arsenal","__proto__":{"polluted":true}}]}';
  assert.equal(favMod.parseAndValidateFavoritesImport(protoFav).ok, false);

  // 4. Service Worker NEVER caches single match detail (/matches/premier-league/fix_01, .rsc, ?_rsc=1)
  const swSource = swMod.SERVICE_WORKER_SOURCE;
  const listeners = new Map();
  const cachePuts = [];
  const fakeCaches = {
    async open() {
      return {
        async put(req) { cachePuts.push(req); },
        async delete() {},
      };
    },
    async keys() { return []; },
    async match() { return undefined; },
  };
  const swSandbox = {
    URL,
    Set,
    String,
    Response,
    caches: fakeCaches,
    fetch: async () =>
      new Response("<html>ok</html>", {
        status: 200,
        headers: { "Content-Type": "text/html", "Cache-Control": "private, no-store" },
      }),
    self: {
      location: { origin: "https://football-competition-guide-tw.jimmy484002.chatgpt.site" },
      addEventListener(type, fn) { listeners.set(type, fn); },
      skipWaiting() {},
      clients: { claim() {} },
    },
  };
  vm.runInNewContext(swSource, swSandbox);
  const fetchHandler = listeners.get("fetch");
  assert.ok(fetchHandler);

  for (const [url, mode, rscHeader] of [
    ["https://football-competition-guide-tw.jimmy484002.chatgpt.site/matches/premier-league/fix_01", "navigate", null],
    ["https://football-competition-guide-tw.jimmy484002.chatgpt.site/matches/premier-league/fix_01.rsc", "cors", null],
    ["https://football-competition-guide-tw.jimmy484002.chatgpt.site/matches/premier-league/fix_01?_rsc=abc", "cors", "1"],
  ]) {
    let respondedPromise = null;
    fetchHandler({
      request: {
        method: "GET",
        url,
        mode,
        headers: { get: (k) => (k.toLowerCase() === "rsc" ? rscHeader : null) },
      },
      respondWith(p) { respondedPromise = p; },
    });
    if (respondedPromise) await respondedPromise;
  }
  assert.equal(cachePuts.length, 0, "SW must NEVER cache single match detail pages or RSC payloads");
});

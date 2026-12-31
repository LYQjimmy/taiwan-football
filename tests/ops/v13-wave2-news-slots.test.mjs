import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { localService, migrate, site } from "../../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NOW = Date.parse("2026-12-26T10:00:00.000Z");
const FUTURE_EXPIRY = "2099-06-01T00:00:00.000Z";
const SIDECAR_TOKEN = "v13-wave2-news-intel-token-0123456789abcdef";

let vite;
let termsMod;
let registryMod;
let engineMod;
let presentationMod;

before(async () => {
  vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  termsMod = await vite.ssrLoadModule("/lib/news/intelligence/taiwan-terms.ts");
  registryMod = await vite.ssrLoadModule("/lib/news/intelligence/registry.ts");
  engineMod = await vite.ssrLoadModule("/lib/news/intelligence/engine.ts");
  presentationMod = await vite.ssrLoadModule("/lib/news/intelligence/presentation.ts");
});

after(async () => {
  await vite?.close();
});

function buildActiveRegistry() {
  const reg = new registryMod.NewsSourceRegistry();
  const activate = (id, scope, grantRef) => {
    const base = reg.get(id);
    reg.register({
      ...base,
      enabled: true,
      status: "active",
      authorizationScope: scope,
      grantRef,
      expiresAt: FUTURE_EXPIRY,
    });
  };
  activate("club-official-sites", "summary_with_attribution", "grant_club_01");
  activate("bbc-sport-rss", "summary_with_attribution", "grant_bbc_01");
  activate("guardian-football-rss", "summary_with_attribution", "grant_guardian_01");
  activate("433", "summary_with_attribution", "grant_433_01");
  return reg;
}

test("Wave 2: Taiwan zh-TW player & club normalization deduplicates Mainland/HK/English variants", () => {
  assert.equal(termsMod.normalizeTaiwanClubName("阿森納"), "兵工廠");
  assert.equal(termsMod.normalizeTaiwanClubName("阿仙奴"), "兵工廠");
  assert.equal(termsMod.normalizeTaiwanClubName("Arsenal FC"), "兵工廠");
  assert.equal(termsMod.normalizeTaiwanClubName("巴塞羅那"), "巴塞隆納");
  assert.equal(termsMod.normalizeTaiwanClubName("車路士"), "切爾西");
  assert.equal(termsMod.normalizeTaiwanClubName("那不勒斯"), "拿坡里");

  assert.equal(termsMod.normalizeTaiwanPlayerName("Kylian Mbappé"), "姆巴佩");
  assert.equal(termsMod.normalizeTaiwanPlayerName("麥巴比"), "姆巴佩");
  assert.equal(termsMod.normalizeTaiwanPlayerName("貝林厄姆"), "貝林漢姆");
  assert.equal(termsMod.normalizeTaiwanPlayerName("美斯"), "梅西");
  assert.equal(termsMod.normalizeTaiwanPlayerName("沙拿"), "薩拉赫");

  assert.deepEqual(
    termsMod.normalizeTaiwanEntities(["Arsenal", "阿森納", "兵工廠", "Barcelona", "巴塞羅那"], "club"),
    ["兵工廠", "巴塞隆納"],
  );
  assert.deepEqual(
    termsMod.normalizeTaiwanEntities(["Jude Bellingham", "貝林厄姆", "比寧咸"], "player"),
    ["貝林漢姆"],
  );
});

test("Wave 2: Anti-rehash (洗稿) collapse, mandatory HTTPS attribution, conservative tiers, and Romano block", () => {
  const reg = buildActiveRegistry();

  // 1. Rehash/洗稿 by aggregator mimicking BBC Sport without explicit "via BBC" must collapse into BBC cluster
  const res = engineMod.aggregateNewsIntelligence(
    [
      {
        observationId: "obs_bbc_1",
        sourceId: "bbc-sport-rss",
        providerKind: "rss",
        canonicalUrl: "https://www.bbc.com/sport/football/articles/wirtz-transfer",
        publishedAt: "2026-12-26T08:00:00.000Z",
        observedAt: "2026-12-26T08:05:00.000Z",
        headline: "Arsenal open formal negotiations to sign Florian Wirtz in summer window",
        excerpt: "Premier League club Arsenal have opened formal negotiations for Florian Wirtz ahead of the summer window.",
        language: "en",
        category: "transfer",
        eventTopicKey: "wirtz-arsenal",
        players: ["Florian Wirtz"],
        clubs: ["Arsenal"],
        competitions: ["Premier League"],
        grantRef: "grant_bbc_01",
        claim: {
          toClub: "Arsenal",
          stage: "negotiations",
          stance: "report",
          summaryFactZh: "兵工廠已就維爾茨轉會展開正式談判。",
        },
      },
      {
        observationId: "obs_433_rehash",
        sourceId: "433",
        providerKind: "meta",
        canonicalUrl: "https://www.instagram.com/p/rehash123/",
        publishedAt: "2026-12-26T08:30:00.000Z",
        observedAt: "2026-12-26T08:31:00.000Z",
        headline: "Arsenal open formal negotiations to sign Florian Wirtz in summer window!",
        excerpt: "Premier League club Arsenal have opened formal negotiations for Florian Wirtz ahead of the summer window.",
        language: "en",
        category: "transfer",
        eventTopicKey: "wirtz-arsenal",
        players: ["華迪斯"],
        clubs: ["阿森納"],
        competitions: ["Premier League"],
        grantRef: "grant_433_01",
        claim: {
          toClub: "阿森納",
          stage: "negotiations",
          stance: "report",
        },
      },
      // Invalid non-HTTPS URL must be rejected
      {
        observationId: "obs_http_bad",
        sourceId: "guardian-football-rss",
        providerKind: "rss",
        canonicalUrl: "http://www.theguardian.com/football/2026/wirtz",
        publishedAt: "2026-12-26T09:00:00.000Z",
        observedAt: "2026-12-26T09:01:00.000Z",
        headline: "Guardian report",
        excerpt: "HTTP url must fail closed",
        language: "en",
        category: "transfer",
        eventTopicKey: "wirtz-arsenal",
        players: ["Florian Wirtz"],
        clubs: ["Arsenal"],
        competitions: ["Premier League"],
        grantRef: "grant_guardian_01",
        claim: { toClub: "Arsenal", stage: "negotiations", stance: "report" },
      },
      // Fabrizio Romano variant must always be rejected
      {
        observationId: "obs_romano_bad",
        sourceId: "433",
        providerKind: "meta",
        canonicalUrl: "https://www.instagram.com/p/romano-leak/",
        publishedAt: "2026-12-26T09:10:00.000Z",
        observedAt: "2026-12-26T09:11:00.000Z",
        headline: "Here we go via Fabrizio Romano",
        excerpt: "Fabrizio Romano confirms deal",
        language: "en",
        category: "transfer",
        eventTopicKey: "wirtz-arsenal",
        players: ["Florian Wirtz"],
        clubs: ["Arsenal"],
        competitions: ["Premier League"],
        grantRef: "grant_433_01",
        claim: { toClub: "Arsenal", stage: "agreement", stance: "confirm" },
      },
    ],
    reg,
    NOW,
  );

  assert.equal(res.events.length, 1);
  const event = res.events[0];
  // Rehash collapsed into BBC cluster: independent source count remains 1, NOT 2!
  assert.equal(event.credibility.independentSourceCount, 1);
  assert.equal(event.credibility.syndicationCollapsedCount, 1);
  // "Arsenal" and "阿森納" normalized to "兵工廠" with zero false club_conflict!
  assert.equal(event.credibility.hasContradiction, false);
  assert.deepEqual(event.clubs, ["兵工廠"]);
  assert.deepEqual(event.players, ["維爾茨"]);

  assert.ok(
    res.rejected.some((r) => r.observationId === "obs_http_bad" && r.reason === "disallowed_source_url"),
  );
  assert.ok(
    res.rejected.some((r) => r.observationId === "obs_romano_bad" && r.reason === "source_prohibited"),
  );

  // Conservative 3-tier reader badge mapping
  assert.equal(presentationMod.mapGradeToConservativeTier("official_confirmed"), "official");
  assert.equal(presentationMod.mapGradeToConservativeTier("high_credibility"), "authoritative_media");
  assert.equal(presentationMod.mapGradeToConservativeTier("credible"), "authoritative_media");
  assert.equal(presentationMod.mapGradeToConservativeTier("unverified"), "market_rumour");
  assert.equal(presentationMod.mapGradeToConservativeTier("disputed"), "disputed");

  // Verified public source filter drops http:// and Romano links
  const filtered = presentationMod.filterVerifiedPublicSources([
    { name: "BBC Sport", permalink: "https://www.bbc.com/sport/football/1", published_at: "2026-12-26T08:00:00.000Z" },
    { name: "Bad HTTP", permalink: "http://example.com/news", published_at: "2026-12-26T08:00:00.000Z" },
    { name: "Fabrizio Romano", permalink: "https://instagram.com/fabriziorom", published_at: "2026-12-26T08:00:00.000Z" },
  ]);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].name, "BBC Sport");
});

test("Wave 2: RelatedNewsSlot hides cleanly in v1.1-matches (zero 404 links) and renders with attribution in v1.2-news", async (t) => {
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const pkgDir = await mkdtemp(path.resolve(root, ".test-results/wave2-prod-"));
  const persistDir = await mkdtemp(path.resolve(root, ".test-results/wave2-db-"));
  t.after(() => rm(pkgDir, { recursive: true, force: true }));
  t.after(() => rm(persistDir, { recursive: true, force: true }));

  await cp(path.resolve(root, "dist/server"), path.resolve(pkgDir, "server"), { recursive: true });
  await cp(path.resolve(root, "dist/client"), path.resolve(pkgDir, "client"), { recursive: true });
  await cp(path.resolve(root, "config/mvp/production-entry.js"), path.resolve(pkgDir, "server/production.js"));
  const built = JSON.parse(await readFile(path.resolve(pkgDir, "server/wrangler.json"), "utf8"));
  await writeFile(
    path.resolve(pkgDir, "server/wrangler.json"),
    JSON.stringify({ ...built, main: "production.js" }, null, 2) + "\n",
  );

  // Seed one published multi-source news article about Arsenal / Premier League
  const pipelineSvc = await localService("lib/news/intelligence/pipeline.server.ts");
  const v12App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.2-news",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "multi-source",
      MVP_NEWS_INTEL_INGEST: "off",
      NEWS_SIDECAR_TOKEN: SIDECAR_TOKEN,
    },
    pkgDir,
    persistDir,
  );
  try {
    await migrate(v12App.db);
    await pipelineSvc.ensureSourceRegistrySeeded(v12App.db);
    const sources = await pipelineSvc.listPersistedSources(v12App.db);
    const bbc = sources.find((s) => s.sourceId === "bbc-sport-rss");
    const guardian = sources.find((s) => s.sourceId === "guardian-football-rss");
    await pipelineSvc.upsertSourceRegistryEntry(v12App.db, {
      ...bbc,
      enabled: true,
      status: "active",
      authorizationScope: "summary_with_attribution",
      grantRef: "wave2_bbc_01",
      expiresAt: FUTURE_EXPIRY,
    });
    await pipelineSvc.upsertSourceRegistryEntry(v12App.db, {
      ...guardian,
      enabled: true,
      status: "active",
      authorizationScope: "summary_with_attribution",
      grantRef: "wave2_guardian_01",
      expiresAt: FUTURE_EXPIRY,
    });

    await pipelineSvc.ingestMultiSourceObservations(v12App.db, [
      {
        observationId: "w2_bbc_arsenal",
        sourceId: "bbc-sport-rss",
        providerKind: "rss",
        canonicalUrl: "https://www.bbc.com/sport/football/articles/arsenal-w2",
        publishedAt: "2026-12-26T08:00:00.000Z",
        observedAt: "2026-12-26T08:02:00.000Z",
        headline: "Arsenal complete talks for Declan Rice extension",
        excerpt: "BBC Sport reports Premier League club Arsenal close to agreement.",
        language: "en",
        category: "transfer",
        eventTopicKey: "rice-arsenal-w2",
        players: ["Declan Rice"],
        clubs: ["Arsenal"],
        competitions: ["Premier League"],
        grantRef: "wave2_bbc_01",
        claim: {
          toClub: "Arsenal",
          stage: "agreement",
          stance: "confirm",
          summaryFactZh: "兵工廠與賴斯就合約進展達成共識。",
        },
      },
      {
        observationId: "w2_guardian_arsenal",
        sourceId: "guardian-football-rss",
        providerKind: "rss",
        canonicalUrl: "https://www.theguardian.com/football/2026/dec/26/arsenal-w2",
        publishedAt: "2026-12-26T08:15:00.000Z",
        observedAt: "2026-12-26T08:16:00.000Z",
        headline: "Guardian confirms Arsenal agreement with Declan Rice",
        excerpt: "Independent confirmation from The Guardian on Premier League talks.",
        language: "en",
        category: "transfer",
        eventTopicKey: "rice-arsenal-w2",
        players: ["Declan Rice"],
        clubs: ["Arsenal"],
        competitions: ["Premier League"],
        grantRef: "wave2_guardian_01",
        claim: {
          toClub: "Arsenal",
          stage: "agreement",
          stance: "confirm",
          summaryFactZh: "衛報獨立確認兵工廠與賴斯達成協議。",
        },
      },
    ]);

    // In v1.2-news mode: PL competition page displays RelatedNewsSlot with verified source link & conservative badge
    const plRes = await v12App.dispatch(new URL("/matches/premier-league", v12App.url));
    assert.equal(plRes.status, 200);
    const plHtml = await plRes.text();
    assert.match(plHtml, /英超相關轉會與動態/);
    assert.match(plHtml, /權威媒體/);
    assert.match(plHtml, /https:\/\/www\.bbc\.com\/sport\/football\/articles\/arsenal-w2/);
    assert.match(plHtml, /href="\/transfer-news\//);

    // Fail-closed: POST /api/internal/news-intel/ingest returns 404 when MVP_NEWS_INTEL_INGEST=off
    const ingestBlocked = await v12App.dispatch(
      new URL("/api/internal/news-intel/ingest", v12App.url),
      {
        method: "POST",
        headers: { Authorization: `Bearer ${SIDECAR_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jobs: [] }),
      },
    );
    assert.equal(ingestBlocked.status, 404);
    assert.equal((await v12App.dispatch(new URL("/admin", v12App.url))).status, 404);
  } finally {
    await v12App.close();
  }

  // Same D1 database under v1.1-matches mode: RelatedNewsSlot MUST stay hidden with ZERO /transfer-news links
  const v11App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.1-matches",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
    },
    pkgDir,
    persistDir,
  );
  try {
    const plRes = await v11App.dispatch(new URL("/matches/premier-league", v11App.url));
    assert.equal(plRes.status, 200);
    const plHtml = await plRes.text();
    assert.doesNotMatch(plHtml, /href="\/transfer-news/);
    assert.doesNotMatch(plHtml, /英超相關轉會與動態/);
    assert.equal((await v11App.dispatch(new URL("/transfer-news", v11App.url))).status, 404);
  } finally {
    await v11App.close();
  }
});

test("Wave 2 (P1-01): Flag evaluation & news readers fail closed on production/runtime errors without touching D1", async () => {
  const dbMod = await localService("db/index.ts");
  const newsPubMod = await localService("lib/news/public.server.ts");

  // 1. Throwing env loader in Worker runtime -> strictly CLOSED_DEPLOYED_READS
  const workerThrow = await dbMod.evaluateDeployedReads({
    isWorkerRuntime: true,
    isNodeRuntime: false,
    loadEnv: async () => {
      throw new Error("env_binding_unavailable");
    },
  });
  assert.equal(workerThrow.isFailClosed, true);
  assert.equal(workerThrow.news, false);
  assert.equal(workerThrow.newsMode, "off");
  assert.equal(workerThrow.matches, false);
  assert.equal(workerThrow.guides, false);
  assert.deepEqual(workerThrow.allowedMatchProviders, []);

  // 2. Missing/null env even in non-worker runtime -> strictly CLOSED_DEPLOYED_READS
  const nullEnv = await dbMod.evaluateDeployedReads({
    isWorkerRuntime: false,
    isNodeRuntime: true,
    loadEnv: async () => null,
  });
  assert.equal(nullEnv.isFailClosed, true);
  assert.equal(nullEnv.news, false);
  assert.equal(nullEnv.guides, false);
  assert.equal(nullEnv.matches, false);

  // 3. MVP_STAGE=production with missing cloudflare:workers -> strictly CLOSED_DEPLOYED_READS (never fail-open!)
  const prodMissing = await dbMod.evaluateDeployedReads({
    isWorkerRuntime: false,
    isNodeRuntime: true,
    processEnv: { MVP_STAGE: "production", MVP_GUIDES_ENABLED: "enabled", MVP_NEWS_READ: "multi-source" },
    loadEnv: async () => {
      const err = new Error("Only URLs with a scheme in: file, data, and node are supported");
      err.code = "ERR_UNSUPPORTED_ESM_URL_SCHEME";
      throw err;
    },
  });
  assert.equal(prodMissing.isFailClosed, true);
  assert.equal(prodMissing.news, false);
  assert.equal(prodMissing.guides, false);
  assert.equal(prodMissing.matches, false);

  // 4. Nav & sitemap helpers strictly return false on CLOSED_DEPLOYED_READS
  assert.equal(await dbMod.isPublicNewsNavEnabled(workerThrow), false);
  assert.equal(await dbMod.isPublicGuidesNavEnabled(workerThrow), false);
  assert.equal(await dbMod.isPublicNewsSitemapEnabled(workerThrow), false);

  // 5. News public readers MUST return empty/null WITHOUT calling db.prepare() when flags fail closed or news=off
  let d1Calls = 0;
  const spyDb = {
    prepare() {
      d1Calls += 1;
      throw new Error("D1 must never be queried when fail-closed or news is disabled");
    },
  };
  const listedClosed = await newsPubMod.listPublishedNewsWithIntelligence(
    { readsOverride: workerThrow },
    spyDb,
  );
  assert.deepEqual(listedClosed.articles, []);
  assert.equal(d1Calls, 0);

  const detailClosed = await newsPubMod.getPublishedNewsArticleWithIntelligence(
    "00000000-0000-4000-8000-000000000001",
    spyDb,
    Date.now(),
    workerThrow,
  );
  assert.equal(detailClosed, null);
  assert.equal(d1Calls, 0);

  // 6. Explicit MVP_NEWS_READ=off (complete valid v1.1-matches production flags) also skips D1 completely
  const newsOff = dbMod.resolveDeployedReadsFromEnv({
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.1-matches",
    MVP_MATCHES_READ: "enabled",
    MVP_MATCHES_SYNC: "off",
    MVP_NEWS_READ: "off",
    MVP_NEWS_INTEL_INGEST: "off",
  });
  assert.equal(newsOff.isFailClosed, false);
  const listedOff = await newsPubMod.listPublishedNewsWithIntelligence(
    { readsOverride: newsOff },
    spyDb,
  );
  assert.deepEqual(listedOff.articles, []);
  assert.equal(d1Calls, 0);

  // 7. P1-01-R1 + P1-01-R2: Empty env, whitespace-padded flags, missing P0_PUBLIC, missing core flags,
  //    single-env shortcuts, invalid staging flags, and cross-mode violations MUST strictly fail closed
  const validV13Prod = {
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.3-full",
    MVP_MATCHES_READ: "enabled",
    MVP_MATCHES_SYNC: "off",
    MVP_NEWS_READ: "multi-source",
    MVP_NEWS_INTEL_INGEST: "off",
    MVP_GUIDES_ENABLED: "enabled",
  };
  const failClosedCases = [
    ["empty env {}", {}],
    [
      "missing MVP_STAGE with all features enabled",
      {
        MVP_MATCHES_READ: "enabled",
        MVP_NEWS_READ: "multi-source",
        MVP_GUIDES_ENABLED: "enabled",
      },
    ],
    [
      "invalid MVP_STAGE",
      {
        MVP_STAGE: "dev",
        MVP_MATCHES_READ: "enabled",
        MVP_NEWS_READ: "multi-source",
        MVP_GUIDES_ENABLED: "enabled",
      },
    ],
    [
      "P1-01-R2: whitespace-padded MVP_STAGE",
      {
        ...validV13Prod,
        MVP_STAGE: " production ",
      },
    ],
    [
      "P1-01-R2: whitespace-padded MVP_RELEASE_MODE",
      {
        ...validV13Prod,
        MVP_RELEASE_MODE: " v1.3-full ",
      },
    ],
    [
      "P1-01-R2: valid v1.3-full missing MVP_MATCHES_SYNC",
      {
        MVP_STAGE: "production",
        P0_PUBLIC: "enabled",
        MVP_RELEASE_MODE: "v1.3-full",
        MVP_MATCHES_READ: "enabled",
        MVP_NEWS_READ: "multi-source",
        MVP_NEWS_INTEL_INGEST: "off",
        MVP_GUIDES_ENABLED: "enabled",
      },
    ],
    [
      "P1-01-R2: bare { MVP_STAGE: 'production' } without P0_PUBLIC/core flags",
      {
        MVP_STAGE: "production",
      },
    ],
    [
      "P1-01-R2: production + P0_PUBLIC=disabled with otherwise valid v1.3 flags",
      {
        ...validV13Prod,
        P0_PUBLIC: "disabled",
      },
    ],
    [
      "P1-01-R2: REL_ADMIN_ORIGIN alone cannot bypass P0_PUBLIC/core flags",
      {
        MVP_STAGE: "production",
        REL_ADMIN_ORIGIN: "https://ops.invalid",
        MVP_NEWS_READ: "multi-source",
        MVP_MATCHES_READ: "enabled",
      },
    ],
    [
      "P1-01-R2: REL_NEWS_SYNC alone cannot bypass P0_PUBLIC/core flags",
      {
        MVP_STAGE: "production",
        REL_NEWS_SYNC: "433",
        MVP_NEWS_READ: "433",
      },
    ],
    [
      "P1-01-R2: MVP_MATCHES_GRANT_REF alone cannot bypass P0_PUBLIC/core flags",
      {
        MVP_STAGE: "production",
        MVP_MATCHES_GRANT_REF: "grant_123456",
        MVP_MATCHES_READ: "enabled",
        MVP_MATCHES_SYNC: "football-data",
      },
    ],
    [
      "P1-01-R2: staging with unknown MVP_RELEASE_MODE=bogus",
      {
        MVP_STAGE: "staging",
        MVP_RELEASE_MODE: "bogus",
        MVP_MATCHES_READ: "enabled",
        MVP_NEWS_READ: "433",
      },
    ],
    [
      "P1-01-R2: staging with unknown MVP_MATCHES_SYNC=bogus",
      {
        MVP_STAGE: "staging",
        MVP_MATCHES_SYNC: "bogus",
        MVP_MATCHES_READ: "enabled",
        MVP_NEWS_READ: "433",
      },
    ],
    [
      "production + p0 + MVP_NEWS_READ=multi-source",
      {
        MVP_STAGE: "production",
        P0_PUBLIC: "enabled",
        MVP_RELEASE_MODE: "p0",
        MVP_MATCHES_READ: "off",
        MVP_MATCHES_SYNC: "off",
        MVP_NEWS_READ: "multi-source",
        MVP_NEWS_INTEL_INGEST: "off",
      },
    ],
    [
      "production + v1.2-news + MVP_NEWS_READ=433",
      {
        MVP_STAGE: "production",
        P0_PUBLIC: "enabled",
        MVP_RELEASE_MODE: "v1.2-news",
        MVP_MATCHES_READ: "enabled",
        MVP_MATCHES_SYNC: "off",
        MVP_NEWS_READ: "433",
        MVP_NEWS_INTEL_INGEST: "off",
      },
    ],
    [
      "production + v1.3-full + MVP_NEWS_READ=433",
      {
        MVP_STAGE: "production",
        P0_PUBLIC: "enabled",
        MVP_RELEASE_MODE: "v1.3-full",
        MVP_MATCHES_READ: "enabled",
        MVP_MATCHES_SYNC: "off",
        MVP_NEWS_READ: "433",
        MVP_NEWS_INTEL_INGEST: "off",
        MVP_GUIDES_ENABLED: "enabled",
      },
    ],
    [
      "production + v1.1-matches + MVP_GUIDES_ENABLED=enabled",
      {
        MVP_STAGE: "production",
        P0_PUBLIC: "enabled",
        MVP_RELEASE_MODE: "v1.1-matches",
        MVP_MATCHES_READ: "enabled",
        MVP_MATCHES_SYNC: "off",
        MVP_NEWS_READ: "off",
        MVP_NEWS_INTEL_INGEST: "off",
        MVP_GUIDES_ENABLED: "enabled",
      },
    ],
    [
      "production + unknown MVP_RELEASE_MODE",
      {
        MVP_STAGE: "production",
        P0_PUBLIC: "enabled",
        MVP_RELEASE_MODE: "v9.9-unknown",
        MVP_MATCHES_READ: "enabled",
        MVP_MATCHES_SYNC: "off",
        MVP_NEWS_READ: "off",
        MVP_NEWS_INTEL_INGEST: "off",
      },
    ],
  ];

  for (const [label, envCase] of failClosedCases) {
    const resolved = dbMod.resolveDeployedReadsFromEnv(envCase);
    assert.equal(resolved.isFailClosed, true, `${label}: isFailClosed`);
    assert.equal(resolved.news, false, `${label}: news`);
    assert.equal(resolved.newsMode, "off", `${label}: newsMode`);
    assert.equal(resolved.matches, false, `${label}: matches`);
    assert.equal(resolved.guides, false, `${label}: guides`);
    assert.deepEqual(resolved.allowedMatchProviders, [], `${label}: allowedMatchProviders`);
    assert.equal(await dbMod.isPublicNewsNavEnabled(resolved), false, `${label}: news nav`);
    assert.equal(await dbMod.isPublicNewsSitemapEnabled(resolved), false, `${label}: news sitemap`);
    assert.equal(await dbMod.isPublicGuidesNavEnabled(resolved), false, `${label}: guides nav`);
  }

  // 8. P1-01-R1: Non-test Node runtime (without NODE_TEST_CONTEXT / NODE_ENV=test / MVP_LOCAL_NODE_TEST=1) MUST fail closed
  const nonTestNodeFallback = await dbMod.evaluateDeployedReads({
    isWorkerRuntime: false,
    isNodeRuntime: true,
    processEnv: {},
    loadEnv: async () => {
      const err = new Error("Only URLs with a scheme in: file, data, and node are supported");
      err.code = "ERR_UNSUPPORTED_ESM_URL_SCHEME";
      throw err;
    },
  });
  assert.equal(nonTestNodeFallback.isFailClosed, true);
  assert.equal(nonTestNodeFallback.news, false);
  assert.equal(nonTestNodeFallback.matches, false);
  assert.equal(nonTestNodeFallback.guides, false);
  assert.deepEqual(nonTestNodeFallback.allowedMatchProviders, []);
  assert.equal(await dbMod.isPublicNewsSitemapEnabled(nonTestNodeFallback), false);

  // Explicit non-production Node test context still works for unit tests
  const explicitNodeTestFallback = await dbMod.evaluateDeployedReads({
    isWorkerRuntime: false,
    isNodeRuntime: true,
    processEnv: { NODE_TEST_CONTEXT: "child-v8" },
    loadEnv: async () => {
      const err = new Error("Only URLs with a scheme in: file, data, and node are supported");
      err.code = "ERR_UNSUPPORTED_ESM_URL_SCHEME";
      throw err;
    },
  });
  assert.equal(explicitNodeTestFallback.isFailClosed, false);
  assert.equal(explicitNodeTestFallback.isLocalNodeTestContext, true);
});

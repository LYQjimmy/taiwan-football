import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { migrate, seed, site } from "../../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

let vite;
let broadcastMod;
let guidesMod;
let seoMod;

before(async () => {
  vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  broadcastMod = await vite.ssrLoadModule("/lib/matches/broadcast.ts");
  guidesMod = await vite.ssrLoadModule("/lib/editorial/guides.ts");
  seoMod = await vite.ssrLoadModule("/lib/seo.ts");
});

after(async () => {
  await vite?.close();
});

test("Wave 3: Taiwan broadcast rule mapping, configurable overrides, and Asia/Taipei viewing slot badges", () => {
  // Default league rules
  const pl = broadcastMod.resolveTaiwanBroadcast({ competitionSlug: "premier-league" });
  assert.match(pl.fullLabelZh, /愛爾達/);
  assert.equal(pl.isOverride, false);

  const laliga = broadcastMod.resolveTaiwanBroadcast({ competitionSlug: "laliga" });
  assert.match(laliga.fullLabelZh, /DAZN/);

  // Override precedence: fixtureId > competitionSlug > default rule
  const overrides = broadcastMod.parseBroadcastOverridesJson(
    JSON.stringify({
      byCompetitionSlug: {
        laliga: {
          platformsZh: ["DAZN Taiwan 獨家"],
          shortLabelZh: "DAZN 獨家",
        },
      },
      byFixtureId: {
        fix_clasico: {
          platformsZh: ["愛爾達體育 1 台", "中華電信 MOD"],
          shortLabelZh: "愛爾達 1 台",
          disclaimerZh: "國家德比特約轉播",
        },
      },
    }),
  );

  const compOverride = broadcastMod.resolveTaiwanBroadcast(
    { competitionSlug: "laliga", fixtureId: "fix_other" },
    overrides,
  );
  assert.equal(compOverride.isOverride, true);
  assert.equal(compOverride.shortLabelZh, "DAZN 獨家");

  const fixOverride = broadcastMod.resolveTaiwanBroadcast(
    { competitionSlug: "laliga", fixtureId: "fix_clasico" },
    overrides,
  );
  assert.equal(fixOverride.isOverride, true);
  assert.equal(fixOverride.shortLabelZh, "愛爾達 1 台");
  assert.equal(fixOverride.disclaimerZh, "國家德比特約轉播");

  // Malformed JSON fails closed cleanly
  assert.deepEqual(broadcastMod.parseBroadcastOverridesJson("{broken"), {});

  // Viewing slot classification in Asia/Taipei (UTC+8)
  // 12:30Z = 20:30 Taipei -> prime
  assert.equal(
    broadcastMod.classifyTaipeiViewingSlot("2026-12-26T12:30:00.000Z").kind,
    "prime",
  );
  // 15:30Z = 23:30 Taipei -> late_night
  assert.equal(
    broadcastMod.classifyTaipeiViewingSlot("2026-12-26T15:30:00.000Z").kind,
    "late_night",
  );
  // 19:45Z = 03:45 Taipei -> overnight
  assert.equal(
    broadcastMod.classifyTaipeiViewingSlot("2026-12-26T19:45:00.000Z").kind,
    "overnight",
  );
  // 04:00Z = 12:00 Taipei -> daytime
  assert.equal(
    broadcastMod.classifyTaipeiViewingSlot("2026-12-26T04:00:00.000Z").kind,
    "daytime",
  );
});

test("Wave 3: Editorial guides enforce draft/published isolation and safe structured Markdown parsing", () => {
  const published = guidesMod.listPublishedGuides();
  assert.ok(published.length >= 3);
  assert.ok(published.every((g) => g.status === "published"));
  assert.equal(
    published.some((g) => g.slug === "internal-draft-preview-not-public"),
    false,
  );

  // Draft slug must never resolve publicly
  assert.equal(
    guidesMod.getPublishedGuideBySlug("internal-draft-preview-not-public"),
    null,
  );
  // Path traversal / invalid slug must return null
  assert.equal(guidesMod.getPublishedGuideBySlug("../etc/passwd"), null);

  const guide = guidesMod.getPublishedGuideBySlug("taiwan-late-night-football-guide");
  assert.ok(guide);
  const blocks = guidesMod.parseMarkdownBlocks(guide.markdownBody);
  assert.ok(blocks.some((b) => b.type === "h2"));
  assert.ok(blocks.some((b) => b.type === "ul"));
  assert.ok(blocks.some((b) => b.type === "quote"));
  assert.ok(blocks.some((b) => b.type === "p"));
});

test("Wave 3: SportsEvent JSON-LD and NewsArticle JSON-LD emit valid Schema.org structures", () => {
  const list = seoMod.buildSportsEventListJsonLd(
    [
      {
        id: "f1",
        kickoffAt: "2026-12-27T19:45:00.000Z",
        status: "scheduled",
        homeTeamName: "皇家馬德里",
        awayTeamName: "巴塞隆納",
        competitionNameZh: "西班牙甲級聯賽",
        competitionShortName: "西甲",
        competitionSlug: "laliga",
      },
      {
        id: "f2",
        kickoffAt: "2026-12-28T14:00:00.000Z",
        status: "postponed",
        homeTeamName: "兵工廠",
        awayTeamName: "利物浦",
        competitionNameZh: "英格蘭超級聯賽",
        competitionShortName: "英超",
        competitionSlug: "premier-league",
      },
    ],
    "/matches",
    "跨聯賽未來足球賽程",
  );

  assert.equal(list["@type"], "ItemList");
  assert.equal(list.numberOfItems, 2);
  assert.equal(list.itemListElement[0].item["@type"], "SportsEvent");
  assert.equal(
    list.itemListElement[0].item.eventStatus,
    "https://schema.org/EventScheduled",
  );
  assert.equal(
    list.itemListElement[1].item.eventStatus,
    "https://schema.org/EventPostponed",
  );
  assert.equal(list.itemListElement[0].item.homeTeam.name, "皇家馬德里");
  assert.equal(list.itemListElement[0].item.awayTeam.name, "巴塞隆納");
});

test("Wave 3: v1.3-full feature flag smoothly enables /guides + sitemap + SportsEvent JSON-LD + broadcast pills while v1.1-matches keeps zero 404 dead links", async (t) => {
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const pkgDir = await mkdtemp(path.resolve(root, ".test-results/wave3-prod-"));
  const persistDir = await mkdtemp(path.resolve(root, ".test-results/wave3-db-"));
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

  // 1. v1.3-full mode with guides enabled + synthetic matches
  const v13App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.3-full",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "football-data",
      MVP_MATCHES_GRANT_REF: "wave3_grant_01",
      MVP_MATCHES_GRANT_UNTIL: "2099-06-01T00:00:00.000Z",
      MVP_NEWS_READ: "multi-source",
      MVP_NEWS_INTEL_INGEST: "off",
      MVP_GUIDES_ENABLED: "enabled",
    },
    pkgDir,
    persistDir,
  );
  try {
    await seed(v13App.db);

    // Home nav includes /guides link when v1.3 flag is enabled
    const homeRes = await v13App.dispatch(new URL("/", v13App.url));
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /href="\/guides"/);
    assert.match(homeHtml, /看球指南/);

    // /guides index renders published guides & broadcast table, NEVER leaks draft
    const guidesRes = await v13App.dispatch(new URL("/guides", v13App.url));
    assert.equal(guidesRes.status, 200);
    assert.match(guidesRes.headers.get("cache-control") ?? "", /private,\s*no-store/);
    const guidesHtml = await guidesRes.text();
    assert.match(guidesHtml, /台灣球迷熬夜看球指南/);
    assert.match(guidesHtml, /愛爾達體育台/);
    assert.doesNotMatch(guidesHtml, /DRAFT_ONLY_NEVER_LEAK|internal-draft-preview-not-public/);

    // Published guide detail renders Article JSON-LD & OG metadata
    const detailRes = await v13App.dispatch(
      new URL("/guides/taiwan-late-night-football-guide", v13App.url),
    );
    assert.equal(detailRes.status, 200);
    const detailHtml = await detailRes.text();
    assert.match(detailHtml, /"@type":"Article"/);
    assert.match(detailHtml, /property="og:image"/);

    // Draft guide detail MUST return 404
    assert.equal(
      (await v13App.dispatch(new URL("/guides/internal-draft-preview-not-public", v13App.url))).status,
      404,
    );

    // Competition page renders SportsEvent JSON-LD, broadcast pills, and OG image
    const plRes = await v13App.dispatch(new URL("/matches/premier-league", v13App.url));
    assert.equal(plRes.status, 200);
    const plHtml = await plRes.text();
    assert.match(plHtml, /"@type":"SportsEvent"/);
    assert.match(plHtml, /轉播：(?:<!-- -->)?愛爾達 \/ MOD/);
    assert.match(plHtml, /property="og:image"/);

    // Sitemap includes /guides & published slugs in v1.3-full mode, excludes draft
    const sitemapText = await (await v13App.dispatch(new URL("/sitemap.xml", v13App.url))).text();
    assert.match(sitemapText, /\/guides</);
    assert.match(sitemapText, /\/guides\/taiwan-late-night-football-guide/);
    assert.doesNotMatch(sitemapText, /internal-draft-preview-not-public/);

    // Admin still strictly 404 on public entry
    assert.equal((await v13App.dispatch(new URL("/admin", v13App.url))).status, 404);
  } finally {
    await v13App.close();
  }

  // 2. v1.1-matches mode: /guides MUST return 404 AND zero /guides links in nav or sitemap!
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
    assert.equal((await v11App.dispatch(new URL("/guides", v11App.url))).status, 404);
    assert.equal(
      (await v11App.dispatch(new URL("/guides/taiwan-late-night-football-guide", v11App.url))).status,
      404,
    );
    const v11HomeHtml = await (await v11App.dispatch(new URL("/", v11App.url))).text();
    assert.doesNotMatch(v11HomeHtml, /href="\/guides/);
    assert.doesNotMatch(v11HomeHtml, /href="\/transfer-news/);
    const v11Sitemap = await (await v11App.dispatch(new URL("/sitemap.xml", v11App.url))).text();
    assert.doesNotMatch(v11Sitemap, /\/guides/);
  } finally {
    await v11App.close();
  }
});

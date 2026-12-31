import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { localService, migrate, seed, site } from "../../scripts/mvp/local.mjs";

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

test("Wave 3 (F-01..F-05 + R1): Verified 2026/27 Taiwan broadcast rules, metadata fields, evidence-checked overrides, and Asia/Taipei viewing slots", () => {
  const ELTA_URL = "https://eltaott.tv/customer/announcement_content/51";
  const DAZN_URL =
    "https://www.dazn.com/zh-TW/news/%E8%B6%B3%E7%90%83/%E4%B8%96%E7%95%8C%E7%9B%83%E5%86%A0%E8%BB%8D%E5%9B%9E%E5%88%B0%E5%86%A0%E8%BB%8D%E7%9A%84%E7%94%A2%E5%9C%B0-2026-27%E8%A5%BF%E7%94%B2816%E9%96%8B%E8%B8%A2dazn%E5%85%A8%E5%8F%B0%E7%8D%A8%E5%AE%B6%E8%BD%89%E6%92%AD/1wmy9iafv6bnp145trx4foneuz";

  // F-01: Premier League & Champions League -> ELTA.tv + MOD only (Hami Video excluded; PL does NOT promise 380 matches)
  for (const slug of ["premier-league", "champions-league"]) {
    const rule = broadcastMod.resolveTaiwanBroadcast({ competitionSlug: slug });
    assert.equal(rule.season, "2026/27", slug);
    assert.equal(rule.verifiedLevel, "primary_rights", slug);
    assert.equal(rule.sourceUrl, ELTA_URL, slug);
    assert.equal(rule.verifiedAt, "2026-12-31", slug);
    assert.ok(rule.rightsHolderZh.includes("愛爾達"), slug);
    assert.ok(rule.coverageScopeZh.includes("Hami Video 無授權播出"), slug);
    assert.deepEqual(rule.platformsZh, ["愛爾達體育台（ELTA.tv）", "中華電信 MOD"], slug);
    assert.equal(rule.isOverride, false);
  }
  const plRule = broadcastMod.resolveTaiwanBroadcast({ competitionSlug: "premier-league" });
  assert.doesNotMatch(plRule.coverageScopeZh, /380/, "Premier League must not promise all 380 matches");
  assert.doesNotMatch(plRule.disclaimerZh, /380/, "Premier League disclaimer must not promise all 380 matches");
  assert.match(plRule.coverageScopeZh, /ELTA\.tv 提供每輪精選場次，MOD 提供精選轉播，Hami Video 無授權播出/);

  // F-02: LaLiga -> DAZN Taiwan exclusive (NO ELTA!)
  const laliga = broadcastMod.resolveTaiwanBroadcast({ competitionSlug: "laliga" });
  assert.equal(laliga.season, "2026/27");
  assert.equal(laliga.verifiedLevel, "primary_rights");
  assert.equal(laliga.sourceUrl, DAZN_URL);
  assert.equal(laliga.verifiedAt, "2026-12-31");
  assert.deepEqual(laliga.platformsZh, ["DAZN Taiwan"]);
  assert.doesNotMatch(laliga.fullLabelZh, /愛爾達/);
  assert.match(laliga.coverageScopeZh, /380/);

  // F-03 & F-04: Bundesliga, Serie A, Ligue 1, Europa League, Conference League, Nations League -> ELTA + MOD + Hami (NO DAZN, NO UEFA.tv)
  for (const slug of [
    "bundesliga",
    "serie-a",
    "ligue-1",
    "europa-league",
    "conference-league",
    "nations-league",
  ]) {
    const rule = broadcastMod.resolveTaiwanBroadcast({ competitionSlug: slug });
    assert.equal(rule.season, "2026/27", slug);
    assert.equal(rule.verifiedLevel, "primary_rights", slug);
    assert.equal(rule.sourceUrl, ELTA_URL, slug);
    assert.equal(rule.verifiedAt, "2026-12-31", slug);
    assert.deepEqual(
      rule.platformsZh,
      ["愛爾達體育台（ELTA.tv）", "中華電信 MOD", "Hami Video（精選場次）"],
      slug,
    );
    assert.doesNotMatch(rule.fullLabelZh, /DAZN|UEFA\.tv/i, slug);
  }

  // F-05: Unverified international tournaments -> announcement_pending, null sourceUrl/verifiedAt
  for (const slug of ["euro", "copa-america", "asian-cup", "world-cup-qualifiers"]) {
    const rule = broadcastMod.resolveTaiwanBroadcast({ competitionSlug: slug });
    assert.equal(rule.verifiedLevel, "announcement_pending", slug);
    assert.equal(rule.sourceUrl, null, slug);
    assert.equal(rule.verifiedAt, null, slug);
    assert.match(rule.fullLabelZh, /依當屆台灣官方轉播公告為準/, slug);
  }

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
          platformsZh: ["DAZN Taiwan 1 台"],
          shortLabelZh: "DAZN 1 台",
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
  // R1 data quality: override WITHOUT its own sourceUrl/verifiedAt MUST downgrade and never inherit base primary_rights/sourceUrl/verifiedAt
  assert.equal(compOverride.verifiedLevel, "unverified_override");
  assert.equal(compOverride.sourceUrl, null);
  assert.equal(compOverride.verifiedAt, null);

  const fixOverride = broadcastMod.resolveTaiwanBroadcast(
    { competitionSlug: "laliga", fixtureId: "fix_clasico" },
    overrides,
  );
  assert.equal(fixOverride.isOverride, true);
  assert.equal(fixOverride.shortLabelZh, "DAZN 1 台");
  assert.equal(fixOverride.disclaimerZh, "國家德比特約轉播");
  assert.equal(fixOverride.verifiedLevel, "unverified_override");
  assert.equal(fixOverride.sourceUrl, null);
  assert.equal(fixOverride.verifiedAt, null);

  // DQ-R3: Confirm verified ELTA and DAZN 2026/27 primary URLs pass strict validation
  assert.equal(broadcastMod.isValidStrictHttpsUrl(ELTA_URL), true);
  assert.equal(broadcastMod.isValidStrictHttpsUrl(DAZN_URL), true);

  // Override WITH its own valid HTTPS sourceUrl & real YYYY-MM-DD verifiedAt preserves its own evidence
  const evidencedOverrides = broadcastMod.parseBroadcastOverridesJson(
    JSON.stringify({
      byFixtureId: {
        fix_verified_elta: {
          platformsZh: ["愛爾達體育台（ELTA.tv）"],
          shortLabelZh: "愛爾達",
          sourceUrl: ELTA_URL,
          verifiedAt: "2026-12-31",
        },
        fix_verified_dazn: {
          platformsZh: ["DAZN Taiwan 1 台"],
          shortLabelZh: "DAZN 1 台",
          sourceUrl: DAZN_URL,
          verifiedAt: "2026-12-31",
        },
        // Invalid dates paired with a VALID URL
        fix_bad_feb30: {
          platformsZh: ["DAZN Taiwan 1 台"],
          shortLabelZh: "DAZN 1 台",
          sourceUrl: "https://example.com/announcement",
          verifiedAt: "2026-02-30",
        },
        fix_bad_9999: {
          platformsZh: ["DAZN Taiwan 1 台"],
          shortLabelZh: "DAZN 1 台",
          sourceUrl: "https://example.com/announcement",
          verifiedAt: "2026-99-99",
        },
        fix_bad_apr31: {
          platformsZh: ["DAZN Taiwan 1 台"],
          shortLabelZh: "DAZN 1 台",
          sourceUrl: "https://example.com/announcement",
          verifiedAt: "2026-04-31",
        },
        // Invalid URLs paired with a VALID date "2026-12-31"
        fix_bad_triple_slash: {
          platformsZh: ["DAZN Taiwan 1 台"],
          shortLabelZh: "DAZN 1 台",
          sourceUrl: "https:///path",
          verifiedAt: "2026-12-31",
        },
        fix_bad_empty_host: {
          platformsZh: ["DAZN Taiwan 1 台"],
          shortLabelZh: "DAZN 1 台",
          sourceUrl: "https://",
          verifiedAt: "2026-12-31",
        },
        fix_bad_single_label: {
          platformsZh: ["DAZN Taiwan 1 台"],
          shortLabelZh: "DAZN 1 台",
          sourceUrl: "https://path-only",
          verifiedAt: "2026-12-31",
        },
        fix_bad_http_scheme: {
          platformsZh: ["DAZN Taiwan 1 台"],
          shortLabelZh: "DAZN 1 台",
          sourceUrl: "http://example.com",
          verifiedAt: "2026-12-31",
        },
      },
    }),
  );

  for (const [label, fixtureId, expectedUrl] of [
    ["ELTA announcement URL", "fix_verified_elta", ELTA_URL],
    ["DAZN 2026/27 LaLiga URL", "fix_verified_dazn", DAZN_URL],
  ]) {
    const verifiedOverride = broadcastMod.resolveTaiwanBroadcast(
      { competitionSlug: "laliga", fixtureId },
      evidencedOverrides,
    );
    assert.equal(verifiedOverride.isOverride, true, label);
    assert.equal(verifiedOverride.verifiedLevel, "primary_rights", label);
    assert.equal(verifiedOverride.sourceUrl, expectedUrl, label);
    assert.equal(verifiedOverride.verifiedAt, "2026-12-31", label);
  }

  // DQ-R2 & DQ-R3: Decoupled invalid-date and invalid-URL cases via JSON parser MUST downgrade to unverified_override with BOTH sourceUrl & verifiedAt = null
  for (const [label, fixtureId] of [
    ["invalid date 2026-02-30 with valid URL", "fix_bad_feb30"],
    ["invalid date 2026-99-99 with valid URL", "fix_bad_9999"],
    ["invalid date 2026-04-31 with valid URL", "fix_bad_apr31"],
    ["triple-slash URL https:///path with valid date", "fix_bad_triple_slash"],
    ["empty-host URL https:// with valid date", "fix_bad_empty_host"],
    ["single-label URL https://path-only with valid date", "fix_bad_single_label"],
    ["non-HTTPS URL http://example.com with valid date", "fix_bad_http_scheme"],
  ]) {
    const resolved = broadcastMod.resolveTaiwanBroadcast(
      { competitionSlug: "laliga", fixtureId },
      evidencedOverrides,
    );
    assert.equal(resolved.isOverride, true, label);
    assert.equal(resolved.verifiedLevel, "unverified_override", label);
    assert.equal(resolved.sourceUrl, null, `${label}: sourceUrl must be null`);
    assert.equal(resolved.verifiedAt, null, `${label}: verifiedAt must be null`);
  }

  // DQ-R3: Direct programmatic overrides (bypassing JSON parser) - decoupled invalid URLs paired with valid date "2026-12-31"
  for (const badUrl of [
    "https:///path",
    "https:////path",
    "https://",
    "https://path-only",
    "https://localhost",
    "https://\\example.com",
    "https://user:pass@example.com/news",
    "http://example.com",
    "https://.example.com/a",
    "https://example.com./a",
    "https://example..com/a",
    " https://example.com/a",
  ]) {
    assert.equal(broadcastMod.isValidStrictHttpsUrl(badUrl), false, `must reject URL: ${badUrl}`);
    const directBadUrl = broadcastMod.resolveTaiwanBroadcast(
      { competitionSlug: "laliga", fixtureId: "fix_direct_bad_url" },
      {
        byFixtureId: {
          fix_direct_bad_url: {
            platformsZh: ["DAZN Taiwan"],
            shortLabelZh: "DAZN",
            sourceUrl: badUrl,
            verifiedAt: "2026-12-31",
          },
        },
      },
    );
    assert.equal(directBadUrl.verifiedLevel, "unverified_override", `direct bad URL: ${badUrl}`);
    assert.equal(directBadUrl.sourceUrl, null, `direct bad URL sourceUrl: ${badUrl}`);
    assert.equal(directBadUrl.verifiedAt, null, `direct bad URL verifiedAt: ${badUrl}`);
  }

  // DQ-R3: Direct programmatic overrides (bypassing JSON parser) - decoupled invalid dates paired with valid URL
  for (const badDate of ["2026-02-30", "2026-99-99", "2026-04-31"]) {
    assert.equal(broadcastMod.isValidStrictIsoDate(badDate), false, `must reject date: ${badDate}`);
    const directBadDate = broadcastMod.resolveTaiwanBroadcast(
      { competitionSlug: "laliga", fixtureId: "fix_direct_bad_date" },
      {
        byFixtureId: {
          fix_direct_bad_date: {
            platformsZh: ["DAZN Taiwan"],
            shortLabelZh: "DAZN",
            sourceUrl: "https://example.com/announcement",
            verifiedAt: badDate,
          },
        },
      },
    );
    assert.equal(directBadDate.verifiedLevel, "unverified_override", `direct bad date: ${badDate}`);
    assert.equal(directBadDate.sourceUrl, null, `direct bad date sourceUrl: ${badDate}`);
    assert.equal(directBadDate.verifiedAt, null, `direct bad date verifiedAt: ${badDate}`);
  }

  // Malformed JSON fails closed cleanly
  assert.deepEqual(broadcastMod.parseBroadcastOverridesJson("{broken"), {});

  // Viewing slot classification in Asia/Taipei (UTC+8)
  assert.equal(
    broadcastMod.classifyTaipeiViewingSlot("2026-12-26T12:30:00.000Z").kind,
    "prime",
  );
  assert.equal(
    broadcastMod.classifyTaipeiViewingSlot("2026-12-26T15:30:00.000Z").kind,
    "late_night",
  );
  assert.equal(
    broadcastMod.classifyTaipeiViewingSlot("2026-12-26T19:45:00.000Z").kind,
    "overnight",
  );
  assert.equal(
    broadcastMod.classifyTaipeiViewingSlot("2026-12-26T04:00:00.000Z").kind,
    "daytime",
  );
});

test("Wave 3 (F-06..F-07): Editorial guides enforce draft/published isolation, safe Markdown parsing, and verified 2026/27 facts", () => {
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

  // F-06: Focus match preview guide accurately states both Bundesliga and Ligue 1 are 18-team, 34-round leagues
  const previewGuide = guidesMod.getPublishedGuideBySlug("focus-match-preview-checklist");
  assert.ok(previewGuide);
  assert.match(previewGuide.markdownBody, /德甲與法甲皆採 18 隊、34 輪/);
  assert.match(previewGuide.markdownBody, /英超、西甲與義甲採 20 隊、38 輪/);

  // F-07: Broadcast guide accurately aligns with 2026/27 rights (DAZN exclusive LaLiga, no Hami for PL/CL, Hami精選 for BL1/SA/FL1/EL/UECL)
  const broadcastGuide = guidesMod.getPublishedGuideBySlug("taiwan-legal-broadcast-guide");
  assert.ok(broadcastGuide);
  const broadcastText = [
    broadcastGuide.subtitle,
    broadcastGuide.summary,
    ...broadcastGuide.keyTakeaways,
    broadcastGuide.markdownBody,
  ].join("\n");
  assert.match(broadcastText, /DAZN Taiwan 全台獨家/);
  assert.match(broadcastText, /全季 38 輪 380 場/);
  assert.match(broadcastText, /ELTA\.tv 提供每輪精選場次、MOD 提供精選轉播/);
  assert.doesNotMatch(broadcastText, /英超[^\n。]*380\s*場/);
  assert.match(broadcastText, /Hami Video 無授權播出/);
  assert.match(broadcastText, /德甲、義甲、法甲、歐霸、歐會/);
  assert.doesNotMatch(broadcastText, /UEFA\.tv/i);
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
    assert.doesNotMatch(v11Sitemap, /\/transfer-news/, "P1-03: v1.1-matches sitemap must NOT include /transfer-news");
  } finally {
    await v11App.close();
  }

  // 3. P1-03: Verify v1.2-news mode sitemap includes /transfer-news and excludes /guides;
  //    and P0 mode sitemap includes /transfer-news (matching production-entry p0Pages) and excludes /guides
  const v12App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.2-news",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "multi-source",
      MVP_NEWS_INTEL_INGEST: "off",
    },
    pkgDir,
    persistDir,
  );
  try {
    const v12Sitemap = await (await v12App.dispatch(new URL("/sitemap.xml", v12App.url))).text();
    assert.match(v12Sitemap, /\/transfer-news</);
    assert.doesNotMatch(v12Sitemap, /\/guides/);
    assert.equal((await v12App.dispatch(new URL("/guides", v12App.url))).status, 404);
  } finally {
    await v12App.close();
  }

  const p0App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "p0",
      MVP_MATCHES_READ: "off",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
    },
    pkgDir,
    persistDir,
  );
  try {
    const p0Sitemap = await (await p0App.dispatch(new URL("/sitemap.xml", p0App.url))).text();
    assert.match(p0Sitemap, /\/transfer-news</);
    assert.doesNotMatch(p0Sitemap, /\/guides/);
    assert.equal((await p0App.dispatch(new URL("/guides", p0App.url))).status, 404);
  } finally {
    await p0App.close();
  }

  // 4. Direct unit matrix check for P1-03 + P1-01 fail-closed in buildSitemapEntries
  const dbMod = await localService("db/index.ts");
  const sitemapMod = await localService("app/sitemap.ts");
  const urlsFor = async (reads) =>
    (await sitemapMod.buildSitemapEntries(reads, true)).map((entry) => new URL(entry.url).pathname);

  const closedUrls = await urlsFor(dbMod.CLOSED_DEPLOYED_READS);
  assert.equal(closedUrls.includes("/matches"), true, "fail-closed sitemap keeps core static routes");
  assert.equal(closedUrls.includes("/transfer-news"), false, "fail-closed sitemap must omit /transfer-news");
  assert.equal(closedUrls.includes("/guides"), false, "fail-closed sitemap must omit /guides");

  // P1-01-R1 sitemap boundary checks: empty env, missing MVP_STAGE, and cross-mode violations MUST exclude both /transfer-news and /guides
  for (const [label, invalidEnv] of [
    ["empty env {}", {}],
    [
      "missing MVP_STAGE with all flags enabled",
      {
        MVP_MATCHES_READ: "enabled",
        MVP_NEWS_READ: "multi-source",
        MVP_GUIDES_ENABLED: "enabled",
      },
    ],
    [
      "production + p0 + MVP_NEWS_READ=multi-source",
      {
        MVP_STAGE: "production",
        MVP_RELEASE_MODE: "p0",
        MVP_NEWS_READ: "multi-source",
      },
    ],
    [
      "production + v1.2-news + MVP_NEWS_READ=433",
      {
        MVP_STAGE: "production",
        MVP_RELEASE_MODE: "v1.2-news",
        MVP_MATCHES_READ: "enabled",
        MVP_NEWS_READ: "433",
      },
    ],
    [
      "production + v1.3-full + MVP_NEWS_READ=433",
      {
        MVP_STAGE: "production",
        MVP_RELEASE_MODE: "v1.3-full",
        MVP_MATCHES_READ: "enabled",
        MVP_NEWS_READ: "433",
        MVP_GUIDES_ENABLED: "enabled",
      },
    ],
  ]) {
    const resolved = dbMod.resolveDeployedReadsFromEnv(invalidEnv);
    assert.equal(resolved.isFailClosed, true, `${label} must fail closed`);
    const urls = await urlsFor(resolved);
    assert.equal(urls.includes("/transfer-news"), false, `${label}: sitemap must exclude /transfer-news`);
    assert.equal(urls.includes("/guides"), false, `${label}: sitemap must exclude /guides`);
  }

  const v11Urls = await urlsFor(
    dbMod.resolveDeployedReadsFromEnv({
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.1-matches",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
    }),
  );
  assert.equal(v11Urls.includes("/transfer-news"), false);
  assert.equal(v11Urls.includes("/guides"), false);

  const v12NewsOffUrls = await urlsFor(
    dbMod.resolveDeployedReadsFromEnv({
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.2-news",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
    }),
  );
  assert.equal(v12NewsOffUrls.includes("/transfer-news"), false);
  assert.equal(v12NewsOffUrls.includes("/guides"), false);

  const v13Urls = await urlsFor(
    dbMod.resolveDeployedReadsFromEnv({
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.3-full",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "multi-source",
      MVP_NEWS_INTEL_INGEST: "off",
      MVP_GUIDES_ENABLED: "enabled",
    }),
  );
  assert.equal(v13Urls.includes("/transfer-news"), true);
  assert.equal(v13Urls.includes("/guides"), true);
  assert.equal(v13Urls.includes("/guides/taiwan-late-night-football-guide"), true);
  assert.equal(v13Urls.includes("/guides/internal-draft-preview-not-public"), false);
});

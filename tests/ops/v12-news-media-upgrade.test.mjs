import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import test, { before } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { admin, origin } from "../../scripts/mvp/admin-fixture.mjs";
import { localService, migrate, site } from "../../scripts/mvp/local.mjs";
import { evaluateNewsSyncResponse } from "../../scripts/ops/news-sync-runner.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SIDECAR_TOKEN = "synthetic-v12-media-upgrade-token-0123456789ab";
const GEMINI_KEY = "synthetic-gemini-media-key-0123456789abcdef";
const FUTURE_EXPIRY = "2099-06-01T00:00:00.000Z";

let summarizerMod;
let hotnessMod;
let registryMod;
let photoCatalogMod;
let providersMod;
let pipelineMod;

before(async () => {
  [
    summarizerMod,
    hotnessMod,
    registryMod,
    photoCatalogMod,
    providersMod,
    pipelineMod,
  ] = await Promise.all([
    localService("lib/news/summarizer.server.ts"),
    localService("lib/news/intelligence/hotness.ts"),
    localService("lib/news/intelligence/registry.ts"),
    localService("lib/news/photo-catalog.ts"),
    localService("lib/news/intelligence/providers.ts"),
    localService("lib/news/intelligence/pipeline.server.ts"),
  ]);
});

function makeGeminiResponse(payloadObj) {
  return JSON.stringify({
    candidates: [
      {
        content: {
          role: "model",
          parts: [{ text: JSON.stringify(payloadObj) }],
        },
      },
    ],
  });
}

async function activateSources(db, sourceIds) {
  await pipelineMod.ensureSourceRegistrySeeded(db);
  const sources = await pipelineMod.listPersistedSources(db);
  for (const id of sourceIds) {
    const base = sources.find((s) => s.sourceId === id);
    assert.ok(base, `Expected source ${id} in registry`);
    await pipelineMod.upsertSourceRegistryEntry(db, {
      ...base,
      enabled: true,
      status: "active",
      authorizationScope: "summary_with_attribution",
      grantRef: `grant_upg_${id.replace(/-/g, "_")}`,
      expiresAt: FUTURE_EXPIRY,
    });
  }
}

test("Upgrade 1 & 3 E2E: Deep 3-4 paragraph bodyParagraphsZh, 3-5 bullets, maxOutputTokens=2048, non-transfer timeline fix (no 傳聞), and editorial photo rendering", async (t) => {
  const persistDir = await mkdtemp(
    path.resolve(root, ".test-results", "v12-media-deep-"),
  );

  const capturedPayloads = [];
  const longRssText =
    "Pep Guardiola has signed a new contract extension with Manchester City following discussions with club executives. " +
    "The Catalan head coach reflected on the squad rebuild, injury setbacks in midfield, and the club's Champions League ambitions for the upcoming campaign. ".repeat(
      12,
    );

  const mockOutbound = async (request) => {
    const url = new URL(request.url);
    if (
      url.hostname === "www.theguardian.com" &&
      url.pathname === "/football/rss"
    ) {
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>The Guardian Football</title>
    <item>
      <guid>https://www.theguardian.com/football/2026/dec/31/guardiola-man-city-contract-review</guid>
      <title>Guardiola signs Manchester City extension and reviews season challenges</title>
      <link>https://www.theguardian.com/football/2026/dec/31/guardiola-man-city-contract-review</link>
      <pubDate>Thu, 31 Dec 2026 09:00:00 GMT</pubDate>
      <description><![CDATA[<p>Manchester City manager Pep Guardiola has agreed to stay and discussed the squad outlook.</p>]]></description>
      <content:encoded><![CDATA[<p>${longRssText}</p>]]></content:encoded>
    </item>
  </channel>
</rss>`,
        { status: 200, headers: { "content-type": "application/rss+xml" } },
      );
    }

    if (url.hostname === "generativelanguage.googleapis.com") {
      assert.match(
        url.pathname,
        /\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/,
        "Default model must be gemini-3.5-flash-lite",
      );
      const reqBody = await request.json();
      capturedPayloads.push(reqBody);
      assert.equal(reqBody.generationConfig?.maxOutputTokens, 2048);

      return new Response(
        makeGeminiResponse({
          titleZh: "瓜迪奧拉續留曼城掌兵符，回顧賽季陣容考驗與歐冠布局",
          summaryZh:
            "衛報報導指出，曼城主帥瓜迪奧拉已與球團高層達成續約共識，並針對中場傷病潮、陣容換血節奏及歐冠競爭力提出明確藍圖，穩定藍月亮中長期建隊方向。",
          bulletPointsZh: [
            "曼城高層與瓜迪奧拉完成續約討論，確認延續既有執教核心架構",
            "瓜迪奧拉直言本季中場傷病潮暴露陣容深度考驗，須加速新血整合",
            "球團將以英超穩定搶分與歐冠淘汰賽競爭力作為下一階段重點目標",
            "此舉消弭外界對曼城帥位更迭的猜測，有助穩定更衣室與引援談判",
          ],
          bodyParagraphsZh: [
            "根據英國衛報最新報導，英超勁旅曼城已與主帥瓜迪奧拉就合約延長達成重要進展。這位西班牙教頭在與管理層深入會談後決定繼續留隊領軍，消息一出立即成為英超冬季檔期的核心焦點，也為近期備受討論的曼城帥位動向畫下階段性句點。",
            "回顧本賽季賽程，曼城在中場與防線輪換上接連遭遇傷病衝擊，使得球隊在英超密集賽程與歐冠雙線作戰中面臨更高壓的體能考驗。瓜迪奧拉在受訪與內部檢討中強調，如何在維持控球體系強度的同時逐步完成陣容新老交替，將是球團未來兩個轉會窗最關鍵的課題。",
            "從聯賽與歐戰格局來看，瓜迪奧拉留任不僅穩住曼城更衣室軍心，也能在後續爭取主力續約與潛在補強談判中維持高度吸引力。接下來台灣球迷可持續關注曼城官方公告的正式合約細節，以及冬季與夏季陣容調整是否鎖定中場輪換戰力。",
          ],
          category: "personnel",
          stageLabelZh: "人事動態",
          involvedClubsZh: ["Manchester City"],
          involvedPlayersZh: ["Pep Guardiola"],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    return new Response("Not Found", { status: 404 });
  };

  const app = await site(
    {
      ...admin,
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.2-news",
      MVP_NEWS_READ: "multi-source",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_INTEL_INGEST: "enabled",
      MVP_NEWS_AI_SUMMARIZER: "enabled",
      NEWS_SIDECAR_TOKEN: SIDECAR_TOKEN,
      GEMINI_API_KEY: GEMINI_KEY,
      REL_GEMINI_DAY_LIMIT: "20",
      REL_GEMINI_RPM: "4",
    },
    "dist",
    persistDir,
    mockOutbound,
  );
  t.after(async () => {
    await app.close();
    await rm(persistDir, { recursive: true, force: true }).catch(() => {});
  });

  await migrate(app.db);
  await activateSources(app.db, ["guardian-football-rss"]);

  const ingestRes = await app.dispatch(
    origin + "/api/internal/news-intel/ingest",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${SIDECAR_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jobs: [
          {
            sourceId: "guardian-football-rss",
            request: {
              sourceId: "guardian-football-rss",
              feedUrl: "https://www.theguardian.com/football/rss",
            },
          },
        ],
      }),
    },
  );
  assert.equal(ingestRes.status, 200);
  const ingestBody = await ingestRes.json();
  assert.equal(ingestBody.summarizedCount, 1);
  assert.equal(capturedPayloads.length, 1);

  // Verify richer RSS prompt preserves > 1,500 chars up to 2,500 chars
  const sentPrompt = capturedPayloads[0].contents?.[0]?.parts?.[0]?.text ?? "";
  assert.ok(
    sentPrompt.length > 1500,
    `Expected rich RSS context > 1500 chars in prompt, got ${sentPrompt.length}`,
  );

  // Verify /api/news returns body_paragraphs & synchronized body
  const apiList = await (await app.dispatch(origin + "/api/news")).json();
  assert.equal(apiList.articles.length, 1);
  const art = apiList.articles[0];
  assert.equal(art.category, "personnel");
  assert.equal(art.bullet_points.length, 4);
  assert.equal(art.body_paragraphs.length, 3);
  assert.equal(art.body, art.body_paragraphs.join("\n\n"));

  // Verify /transfer-news hero editorial card renders local Etihad Stadium photo & NO nested <a>
  const listHtml = await (await app.dispatch(origin + "/transfer-news")).text();
  assert.match(listHtml, /news-hero-card/);
  assert.match(listHtml, /\/images\/news\/etihad-stadium\.jpg/);

  // Verify /transfer-news/[id] renders ALL 3 paragraphs, ALL 4 bullets, photo attribution,
  // and timeline does NOT falsely print "傳聞" for personnel/major_news!
  const detailHtml = await (
    await app.dispatch(origin + `/transfer-news/${art.id}`)
  ).text();
  assert.match(detailHtml, /\/images\/news\/etihad-stadium\.jpg/);
  assert.match(detailHtml, /照片來源：Steven Haslington（CC BY-SA 2\.0/);
  assert.match(detailHtml, /根據英國衛報最新報導/);
  assert.match(detailHtml, /回顧本賽季賽程/);
  assert.match(detailHtml, /從聯賽與歐戰格局來看/);
  assert.match(detailHtml, /曼城高層與瓜迪奧拉完成續約討論/);
  assert.match(detailHtml, /此舉消弭外界對曼城帥位更迭的猜測/);

  const timelineSection = detailHtml.match(
    /<section class="news-timeline"[\s\S]*?<\/section>/,
  );
  assert.ok(timelineSection, "Expected timeline section in detail page");
  assert.doesNotMatch(
    timelineSection[0],
    /<strong>傳聞<\/strong>/,
    "Non-transfer personnel/major_news timeline MUST NOT mislabel as 傳聞",
  );
  assert.match(
    timelineSection[0],
    /<strong>(?:媒體報導|人事動態|人物專訪／分析|官方消息)<\/strong>/,
  );

  // Also verify unit-level resolveTimelineStageLabelZh for major_news & personnel
  const engineMod = await localService("lib/news/intelligence/engine.ts");
  assert.equal(
    engineMod.resolveTimelineStageLabelZh({
      category: "major_news",
      stage: "rumour",
      stance: "report",
      reliabilityTier: "tier_1_media",
      headline: "Premier League year in review: key tactical shifts",
    }),
    "人物專訪／分析",
  );
  assert.equal(
    engineMod.resolveTimelineStageLabelZh({
      category: "major_news",
      stage: "rumour",
      stance: "report",
      reliabilityTier: "tier_1_media",
      headline: "Arsenal defeat Chelsea in thrilling London derby",
    }),
    "媒體報導",
  );
  assert.equal(
    engineMod.resolveTimelineStageLabelZh({
      category: "major_news",
      stage: "rumour",
      stance: "report",
      reliabilityTier: "official",
      headline: "UEFA announces Champions League schedule update",
    }),
    "官方消息",
  );
});

test("Upgrade 2: Hotness ranker, 5 candidate sources (fail-closed), Guardian multi-feed single-source dedup, RPM=4 smooth queueing, and strict fail-closed on real 429/daily quota", async (t) => {
  // 1. Verify all 5 new candidate sources exist in DEFAULT_SOURCE_REGISTRY and default fail-closed
  const requiredNewSources = [
    ["sky-sports-football", "tier_1_media", ["skysports.com"], false],
    ["espn-soccer-rss", "tier_1_media", ["espn.com", "espn.co.uk"], false],
    ["cbs-sports-soccer", "tier_1_media", ["cbssports.com"], false],
    ["marca-en-football", "tier_1_media", ["uecdn.es", "marca.com"], false],
    ["football-italia-rss", "tier_2_media", ["football-italia.net"], true],
  ];
  for (const [id, tier, domains, syndRisk] of requiredNewSources) {
    const entry = registryMod.DEFAULT_SOURCE_REGISTRY.find(
      (s) => s.sourceId === id,
    );
    assert.ok(entry, `Missing candidate source ${id}`);
    assert.equal(entry.enabled, false, `${id} must default disabled`);
    assert.equal(entry.status, "candidate", `${id} must default candidate`);
    assert.equal(entry.providerKind, "rss");
    assert.equal(entry.reliabilityTier, tier);
    assert.deepEqual([...entry.allowedDomains], domains);
    assert.equal(entry.isSyndicationRisk, syndRisk);
  }

  // 2. Verify Guardian dual feeds (football/rss + football/transfer-window/rss) keep independentSourceCount = 1
  const reg = new registryMod.NewsSourceRegistry();
  const guardianBase = reg.get("guardian-football-rss");
  assert.ok(
    registryMod.isAllowedSourceUrl(
      guardianBase,
      "https://www.theguardian.com/football/rss",
    ),
  );
  assert.ok(
    registryMod.isAllowedSourceUrl(
      guardianBase,
      "https://www.theguardian.com/football/transfer-window/rss",
    ),
  );

  // 3. Simulate 12 stories in one ingest with RPM=4:
  //    2 obscure chatter, 6 ordinary, 4 hot (Real Madrid, Arsenal+multi-source, Champions League, Liverpool)
  const persistDir = await mkdtemp(
    path.resolve(root, ".test-results", "v12-hotness-rpm-"),
  );
  const app = await site(
    {
      ...admin,
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.2-news",
      MVP_NEWS_READ: "multi-source",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_INTEL_INGEST: "enabled",
      MVP_NEWS_AI_SUMMARIZER: "enabled",
      NEWS_SIDECAR_TOKEN: SIDECAR_TOKEN,
      GEMINI_API_KEY: GEMINI_KEY,
      REL_GEMINI_DAY_LIMIT: "20",
      REL_GEMINI_RPM: "4",
    },
    "dist",
    persistDir,
  );
  t.after(async () => {
    await app.close();
    await rm(persistDir, { recursive: true, force: true }).catch(() => {});
  });

  await migrate(app.db);
  await activateSources(app.db, [
    "bbc-sport-rss",
    "guardian-football-rss",
    "sky-sports-football",
  ]);

  const nowIso = "2026-12-31T10:00:00.000Z";
  const nowMs = Date.parse(nowIso);
  const makeObs = (id, sourceId, url, topicKey, headline, excerpt, extra = {}) => ({
    observationId: id,
    sourceId,
    providerKind: "rss",
    canonicalUrl: url,
    publishedAt: "2026-12-31T09:00:00.000Z",
    observedAt: nowIso,
    headline,
    excerpt,
    language: "en",
    category: "transfer",
    eventTopicKey: topicKey,
    players: extra.players ?? [],
    clubs: extra.clubs ?? [],
    competitions: extra.competitions ?? [],
    grantRef: `grant_upg_${sourceId.replace(/-/g, "_")}`,
    claim: { stage: "rumour", stance: "report" },
  });

  // 12 distinct stories (hot-1 has 2 independent sources BBC + Sky Sports with different raw URL slugs!)
  const batchObservations = [
    // 2 obscure chatter / lower-tier stories (put FIRST in input to prove sorting works!)
    makeObs(
      "obs-chatter-1",
      "bbc-sport-rss",
      "https://www.bbc.com/sport/football/articles/c1111111111o",
      "chatter-quiz-1",
      "Football Weekly Podcast and League Two transfer quiz",
      "Test your knowledge in our weekly lower league quiz and predictions.",
    ),
    makeObs(
      "obs-chatter-2",
      "guardian-football-rss",
      "https://www.theguardian.com/football/2026/dec/31/fpl-poll-national-league",
      "chatter-poll-2",
      "Fantasy football poll and National League predictions column",
      "Vote in our weekly poll and read our non-league betting odds.",
    ),
    // 6 ordinary mid-table stories
    ...Array.from({ length: 6 }, (_, i) =>
      makeObs(
        `obs-normal-${i + 1}`,
        "bbc-sport-rss",
        `https://www.bbc.com/sport/football/articles/cnorm00000${i + 1}o`,
        `normal-story-${i + 1}`,
        `Midfield squad update at Championship side ${i + 1}`,
        `Routine training report ahead of weekend domestic fixture ${i + 1}.`,
      ),
    ),
    // 4 HOT stories:
    // Hot #1: Arsenal + Zubimendi covered by BOTH BBC and Sky Sports (different raw slugs -> auto-clustered!)
    makeObs(
      "obs-hot-arsenal-bbc",
      "bbc-sport-rss",
      "https://www.bbc.com/sport/football/articles/carsenal001o",
      "carsenal001o",
      "Arsenal open talks to sign Martin Zubimendi in transfer bid",
      "BBC Sport understands Arsenal have stepped up transfer talks for Zubimendi.",
    ),
    makeObs(
      "obs-hot-arsenal-sky",
      "sky-sports-football",
      "https://www.skysports.com/football/news/11670/arsenal-zubimendi-talks",
      "arsenal-zubimendi-talks",
      "Arsenal in formal transfer talks for Martin Zubimendi deal",
      "Sky Sports News reports Arsenal are pushing to agree terms for Zubimendi.",
    ),
    // Hot #2: Real Madrid + Mbappe + Champions League
    makeObs(
      "obs-hot-rm",
      "guardian-football-rss",
      "https://www.theguardian.com/football/2026/dec/31/real-madrid-mbappe-ucl",
      "hot-real-madrid-mbappe",
      "Real Madrid star Kylian Mbappe injury blow ahead of Champions League clash",
      "Real Madrid face an anxious wait over Kylian Mbappe before the Champions League knockout tie.",
    ),
    // Hot #3: Liverpool + Salah contract + Premier League title race
    makeObs(
      "obs-hot-liv",
      "bbc-sport-rss",
      "https://www.bbc.com/sport/football/articles/cliv0000001o",
      "hot-liverpool-salah",
      "Liverpool open contract talks with Mohamed Salah amid Premier League title race",
      "Liverpool hope to finalize a new deal for Mohamed Salah as the Premier League title race intensifies.",
    ),
    // Hot #4: Barcelona + Bayern Munich Champions League transfer deal
    makeObs(
      "obs-hot-barca",
      "sky-sports-football",
      "https://www.skysports.com/football/news/11833/barcelona-bayern-transfer",
      "hot-barca-bayern",
      "Barcelona and Bayern Munich battle for signing ahead of Champions League",
      "Barcelona and Bayern Munich have both submitted offers in a major Champions League transfer race.",
    ),
  ];

  const summarizedPrompts = [];
  const mockGeminiFetch = async (_url, init) => {
    const parsed = JSON.parse(init.body);
    const userPrompt = parsed.contents?.[0]?.parts?.[0]?.text ?? "";
    summarizedPrompts.push(userPrompt);
    const idx = summarizedPrompts.length;
    return new Response(
      makeGeminiResponse({
        titleZh: `焦點新聞整理第 ${idx} 則：歐洲豪門最新動態追蹤`,
        summaryZh:
          "綜合一線歐洲足球媒體報導，豪門球會近期針對主力陣容與轉會布局展開關鍵推進，成為台灣球迷關注焦點。",
        bulletPointsZh: [
          "歐洲一線媒體同步揭露球會最新談判與備戰進度",
          "涉及歐冠與主流聯賽爭冠核心陣容調整方向",
          "後續仍待球團官方公告確認具體細節與時程",
        ],
        bodyParagraphsZh: [
          "根據最新外媒報導，歐洲豪門球團在冬窗與歐冠賽程交會之際加速啟動陣容調整作業，相關核心人員動向已引起歐洲足壇高度矚目。",
          "從本季賽程密度與戰術配置來看，球團管理層正同步評估傷病風險與主力合約進度，以確保聯賽爭冠與歐戰雙線競爭力。",
          "外界普遍認為後續數週將是談判與備戰的關鍵觀察期，台灣球迷可持續鎖定球會第一方官方聲明與後續發展。",
        ],
        category: "transfer",
        stageLabelZh: "談判中",
        involvedClubsZh: ["兵工廠"],
        involvedPlayersZh: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const ingResult = await pipelineMod.ingestMultiSourceObservations(
    app.db,
    batchObservations,
    {
      nowMs,
      env: {
        MVP_NEWS_AI_SUMMARIZER: "enabled",
        GEMINI_API_KEY: GEMINI_KEY,
        REL_GEMINI_DAY_LIMIT: "20",
        REL_GEMINI_RPM: "4",
        MVP_NEWS_AI_MAX_PER_INGEST: "10",
      },
      fetchFn: mockGeminiFetch,
      retry5xxDelayMs: 0,
    },
  );

  // Assert exactly 4 hottest topics were summarized, 8 smoothly queued as pendingSummaryCount, 0 failures!
  assert.equal(ingResult.summarizedCount, 4);
  assert.equal(ingResult.pendingSummaryCount, 8);
  assert.equal(ingResult.summarizerFailedCount, 0);
  assert.deepEqual(ingResult.summarizerErrorCodes, []);
  assert.equal(ingResult.summarizerQuotaHalted, false);
  assert.equal(summarizedPrompts.length, 4);

  // Verify cross-source Arsenal+Zubimendi (BBC + Sky Sports) was clustered and ranked #1!
  assert.match(summarizedPrompts[0], /Zubimendi/);
  assert.match(summarizedPrompts[0], /BBC Sport/);
  assert.match(summarizedPrompts[0], /Sky Sports/);

  // Verify all 4 summarized stories are the 4 HOT stories, and ZERO chatter/normal stories!
  const joinedPrompts = summarizedPrompts.join("\n---\n");
  assert.match(joinedPrompts, /Zubimendi/);
  assert.match(joinedPrompts, /Mbappe/);
  assert.match(joinedPrompts, /Salah/);
  assert.match(joinedPrompts, /Barcelona/);
  assert.doesNotMatch(joinedPrompts, /Podcast|National League|Championship side/);

  // Verify news-sync-runner treats smooth RPM queueing as passed: true
  const smoothVerdict = evaluateNewsSyncResponse({
    status: 200,
    requestedCount: 3,
    body: {
      ok: true,
      providerResults: [
        { sourceId: "bbc-sport-rss", ok: true, discovered: 8 },
        { sourceId: "guardian-football-rss", ok: true, discovered: 2 },
        { sourceId: "sky-sports-football", ok: true, discovered: 2 },
      ],
      persistedCount: ingResult.persistedObservationIds.length,
      rejectedCount: 0,
      summarizedCount: ingResult.summarizedCount,
      skippedAlreadySummarized: ingResult.skippedAlreadySummarized,
      pendingSummaryCount: ingResult.pendingSummaryCount,
      summarizerFailedCount: ingResult.summarizerFailedCount,
      summarizerErrorCodes: ingResult.summarizerErrorCodes,
      quotaHalted: ingResult.summarizerQuotaHalted,
    },
  });
  assert.equal(
    smoothVerdict.passed,
    true,
    `Smooth RPM queueing must pass CI runner: ${JSON.stringify(smoothVerdict)}`,
  );

  // 4. Verify real daily quota exhaustion STILL fails closed (passed: false)!
  const dailyExhaustedIng = await pipelineMod.ingestMultiSourceObservations(
    app.db,
    [
      makeObs(
        "obs-daily-exhaust",
        "bbc-sport-rss",
        "https://www.bbc.com/sport/football/articles/cdaily99999o",
        "daily-quota-check",
        "Real Madrid eye new defender transfer",
        "Real Madrid are tracking a new centre-back.",
      ),
    ],
    {
      nowMs,
      env: {
        MVP_NEWS_AI_SUMMARIZER: "enabled",
        GEMINI_API_KEY: GEMINI_KEY,
        // Already used 4 calls today -> daily limit of 4 is exhausted!
        REL_GEMINI_DAY_LIMIT: "4",
        REL_GEMINI_RPM: "6",
      },
      fetchFn: mockGeminiFetch,
      retry5xxDelayMs: 0,
    },
  );
  assert.equal(dailyExhaustedIng.summarizerFailedCount, 1);
  assert.deepEqual(dailyExhaustedIng.summarizerErrorCodes, ["quota_exhausted"]);
  assert.equal(dailyExhaustedIng.summarizerQuotaHalted, true);

  const dailyFailVerdict = evaluateNewsSyncResponse({
    status: 200,
    requestedCount: 1,
    body: {
      ok: true,
      providerResults: [{ sourceId: "bbc-sport-rss", ok: true, discovered: 1 }],
      summarizerFailedCount: dailyExhaustedIng.summarizerFailedCount,
      summarizerErrorCodes: dailyExhaustedIng.summarizerErrorCodes,
      quotaHalted: dailyExhaustedIng.summarizerQuotaHalted,
    },
  });
  assert.equal(dailyFailVerdict.passed, false);
  assert.ok(dailyFailVerdict.summary.reasons.includes("quota_exhausted"));
  assert.ok(dailyFailVerdict.summary.reasons.includes("quota_halted"));
});

test("Upgrade 1 Stability: Transient HTTP 503 retries exactly once without double-deducting D1 quota; persistent 503 fails with gemini_http_5xx; 429 never retries", async (t) => {
  const persistDir = await mkdtemp(
    path.resolve(root, ".test-results", "v12-retry-5xx-"),
  );
  const app = await site(
    {
      ...admin,
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.2-news",
      MVP_NEWS_READ: "multi-source",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_INTEL_INGEST: "enabled",
      MVP_NEWS_AI_SUMMARIZER: "enabled",
      NEWS_SIDECAR_TOKEN: SIDECAR_TOKEN,
      GEMINI_API_KEY: GEMINI_KEY,
    },
    "dist",
    persistDir,
  );
  t.after(async () => {
    await app.close();
    await rm(persistDir, { recursive: true, force: true }).catch(() => {});
  });

  await migrate(app.db);
  await activateSources(app.db, ["bbc-sport-rss"]);

  const env = {
    MVP_NEWS_AI_SUMMARIZER: "enabled",
    GEMINI_API_KEY: GEMINI_KEY,
    REL_GEMINI_DAY_LIMIT: "20",
    REL_GEMINI_RPM: "6",
  };
  const nowMs = Date.parse("2026-12-31T10:00:00.000Z");

  // Case A: First 503, second 200 -> succeeds and consumes ONLY 1 D1 quota slot
  let callsA = 0;
  const fetch503Then200 = async () => {
    callsA += 1;
    if (callsA === 1) {
      return new Response("Service Unavailable", { status: 503 });
    }
    return new Response(
      makeGeminiResponse({
        titleZh: "皇家馬德里評估中場補強人選，鎖定歐洲聯賽主力",
        summaryZh:
          "據 BBC Sport 報導，西甲皇家馬德里正密切評估中場陣容深度，將多名歐洲聯賽主力納入後續轉會觀察名單。",
        bulletPointsZh: [
          "BBC Sport 報導皇家馬德里啟動中場引援前置評估",
          "球團著重考察具備歐冠經驗的年輕中場球員",
          "目前仍處觀察階段，尚未提出正式書面報價",
        ],
        bodyParagraphsZh: [
          "根據 BBC Sport 消息，西甲豪門皇家馬德里近期正積極檢視中場輪換配置，並針對歐洲主流聯賽多名主力球員展開持續追蹤與背景評估。",
          "隨著多線作戰賽程壓力增加，球團高層希望在既有核心班底之外提前儲備中場戰力，以維持西甲與歐冠雙線競爭優勢。",
          "目前雙方尚未進入正式報價程序，後續動向將視賽季後半段傷病狀況與球團正式公告而定。",
        ],
        category: "transfer",
        stageLabelZh: "轉會觀察",
        involvedClubsZh: ["皇家馬德里"],
        involvedPlayersZh: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const ingA = await pipelineMod.ingestMultiSourceObservations(
    app.db,
    [
      {
        observationId: "obs-503-recover",
        sourceId: "bbc-sport-rss",
        providerKind: "rss",
        canonicalUrl: "https://www.bbc.com/sport/football/articles/c503rec0001o",
        publishedAt: "2026-12-31T09:00:00.000Z",
        observedAt: "2026-12-31T09:05:00.000Z",
        headline: "Real Madrid assess midfield transfer options",
        excerpt: "BBC Sport reports Real Madrid are assessing midfielders.",
        language: "en",
        category: "transfer",
        eventTopicKey: "retry-503-recover",
        players: [],
        clubs: ["Real Madrid"],
        competitions: ["La Liga"],
        grantRef: "grant_upg_bbc_sport_rss",
        claim: { stage: "rumour", stance: "report" },
      },
    ],
    { nowMs, env, fetchFn: fetch503Then200, retry5xxDelayMs: 0 },
  );

  assert.equal(callsA, 2, "Transient 503 must retry exactly once");
  assert.equal(ingA.summarizedCount, 1);
  assert.equal(ingA.summarizerFailedCount, 0);
  const quotaCountAfterA = await app.db
    .prepare(
      "SELECT COUNT(*) AS n FROM pipeline_leases WHERE lease_name GLOB 'news-intel:call:*'",
    )
    .first("n");
  assert.equal(
    quotaCountAfterA,
    1,
    "Single 5xx retry MUST NOT double-deduct D1 Gemini quota slot",
  );

  // Case B: Consecutive 503 + 503 -> stops after 2 calls, returns gemini_http_5xx, runner passed=false
  let callsB = 0;
  const fetchAlways503 = async () => {
    callsB += 1;
    return new Response("Upstream 503", { status: 503 });
  };
  const ingB = await pipelineMod.ingestMultiSourceObservations(
    app.db,
    [
      {
        observationId: "obs-503-fail",
        sourceId: "bbc-sport-rss",
        providerKind: "rss",
        canonicalUrl: "https://www.bbc.com/sport/football/articles/c503fail002o",
        publishedAt: "2026-12-31T09:10:00.000Z",
        observedAt: "2026-12-31T09:15:00.000Z",
        headline: "Arsenal track young striker",
        excerpt: "BBC Sport reports Arsenal are tracking a young striker.",
        language: "en",
        category: "transfer",
        eventTopicKey: "retry-503-fail",
        players: [],
        clubs: ["Arsenal"],
        competitions: ["Premier League"],
        grantRef: "grant_upg_bbc_sport_rss",
        claim: { stage: "rumour", stance: "report" },
      },
    ],
    { nowMs, env, fetchFn: fetchAlways503, retry5xxDelayMs: 0 },
  );
  assert.equal(callsB, 2, "Persistent 503 must try at most twice (1 initial + 1 retry)");
  assert.equal(ingB.summarizerFailedCount, 1);
  assert.deepEqual(ingB.summarizerErrorCodes, ["gemini_http_5xx"]);
  const fail503Verdict = evaluateNewsSyncResponse({
    status: 200,
    requestedCount: 1,
    body: {
      ok: true,
      providerResults: [{ sourceId: "bbc-sport-rss", ok: true, discovered: 1 }],
      summarizerFailedCount: ingB.summarizerFailedCount,
      summarizerErrorCodes: ingB.summarizerErrorCodes,
      quotaHalted: ingB.summarizerQuotaHalted,
    },
  });
  assert.equal(fail503Verdict.passed, false);
  assert.ok(fail503Verdict.summary.reasons.includes("gemini_http_5xx"));

  // Case C: HTTP 429 and HTTP 400 MUST NEVER retry (strictly 1 call)
  for (const status of [429, 400]) {
    let callsC = 0;
    const res = await summarizerMod.summarizeNewsEventWithGemini(
      {
        eventTopicKey: `no-retry-${status}`,
        observations: [
          {
            observationId: `obs-${status}`,
            sourceId: "bbc-sport-rss",
            sourceDisplayName: "BBC Sport",
            canonicalUrl: "https://www.bbc.com/sport/football/articles/c429test001o",
            publishedAt: "2026-12-31T09:00:00.000Z",
            headline: "Arsenal transfer update",
            excerpt: "BBC Sport transfer update.",
          },
        ],
      },
      {
        env,
        retry5xxDelayMs: 0,
        fetchFn: async () => {
          callsC += 1;
          return new Response("Error", { status });
        },
      },
    );
    assert.equal(res.ok, false);
    assert.equal(callsC, 1, `HTTP ${status} must NEVER retry`);
    assert.equal(
      res.errorCode,
      status === 429 ? "gemini_429" : "gemini_http_4xx",
    );
  }
});

test("Upgrade 3: Photo catalog integrity (12 real local JPEGs, 15KB-350KB, valid magic bytes, free licenses), smart club matching, and production-entry asset serving", async () => {
  const catalog = photoCatalogMod.NEWS_PHOTO_CATALOG;
  assert.ok(
    catalog.length >= 10 && catalog.length <= 12,
    `Expected 10-12 photos in catalog, got ${catalog.length}`,
  );

  const seenPaths = new Set();
  for (const entry of catalog) {
    assert.ok(
      entry.path.startsWith("/images/news/"),
      `Photo path must be local /images/news/...: ${entry.path}`,
    );
    assert.equal(entry.path, `/images/news/${entry.filename}`);
    assert.ok(!seenPaths.has(entry.path), `Duplicate photo path: ${entry.path}`);
    seenPaths.add(entry.path);

    // Licensing & attribution completeness
    assert.ok(entry.altZh.length >= 6, `Missing altZh for ${entry.id}`);
    assert.ok(entry.artist.trim().length >= 2, `Missing artist for ${entry.id}`);
    assert.ok(
      /^(CC0|Public domain|CC BY(?:-SA)?\s*[0-9.]+)/i.test(entry.licenseName),
      `Unsupported license for ${entry.id}: ${entry.licenseName}`,
    );
    assert.doesNotMatch(
      entry.licenseName,
      /\bNC\b|\bND\b|non-?commercial/i,
      `Commercial-safe license required for ${entry.id}`,
    );
    assert.match(entry.licenseUrl, /^https:\/\//);
    assert.match(entry.commonsUrl, /^https:\/\/commons\.wikimedia\.org\//);

    // Physical file integrity, size bounds (15 KB - 350 KB), and binary magic bytes
    const filePath = path.resolve(root, "public", "images", "news", entry.filename);
    const st = await stat(filePath);
    assert.ok(
      st.size >= 15 * 1024 && st.size <= 350 * 1024,
      `${entry.filename} size ${st.size} bytes out of 15KB-350KB range`,
    );
    const buf = await readFile(filePath);
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isWebp =
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP";
    assert.ok(
      isJpeg || isWebp,
      `${entry.filename} must have valid JPEG or WebP magic bytes`,
    );
  }

  // Smart club-to-stadium matching
  assert.equal(
    photoCatalogMod.resolveArticlePhoto({
      id: "art-arsenal",
      title: "阿森納啟動冬季中場補強談判",
      category: "transfer",
      clubs: ["兵工廠"],
    }).filename,
    "emirates-stadium.jpg",
  );
  assert.equal(
    photoCatalogMod.resolveArticlePhoto({
      id: "art-rm",
      title: "皇馬主帥回應歐冠傷病考驗",
      category: "personnel",
      clubs: ["皇家馬德里"],
    }).filename,
    "santiago-bernabeu.jpg",
  );
  assert.equal(
    photoCatalogMod.resolveArticlePhoto({
      id: "art-bayern",
      title: "拜仁慕尼黑德甲爭冠關鍵戰報",
      category: "major_news",
      clubs: ["拜仁慕尼黑"],
    }).filename,
    "allianz-arena.jpg",
  );
  assert.equal(
    photoCatalogMod.resolveArticlePhoto({
      id: "art-milan",
      title: "國際米蘭與 AC 米蘭備戰德比戰",
      category: "major_news",
      clubs: ["國際米蘭"],
    }).filename,
    "san-siro.jpg",
  );

  // Adjacent generic cards avoid repeating the exact same fallback image
  const genericArticles = [
    { id: "gen-1", title: "歐洲足總公布賽程調整", category: "major_news" },
    { id: "gen-2", title: "國際足壇冬季轉會窗開啟", category: "major_news" },
    { id: "gen-3", title: "歐洲聯賽裁判制度新規定", category: "major_news" },
  ];
  const assigned = photoCatalogMod.assignArticlePhotos(genericArticles);
  assert.notEqual(assigned.get("gen-1").id, assigned.get("gen-2").id);
  assert.notEqual(assigned.get("gen-2").id, assigned.get("gen-3").id);

  // Verify production-entry.js allows /images/news/*.jpg while rejecting traversal
  const entrySource = await readFile(
    path.resolve(root, "config/mvp/production-entry.js"),
    "utf8",
  );
  const transformed = entrySource
    .replace(
      'import site from "./index.js";',
      'const site = { async fetch() { return new Response("SITE", { status: 200 }); } };',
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
  const prodEnv = {
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.2-news",
    MVP_MATCHES_READ: "enabled",
    MVP_MATCHES_SYNC: "off",
    MVP_NEWS_READ: "multi-source",
    MVP_NEWS_INTEL_INGEST: "enabled",
    MVP_NEWS_AI_SUMMARIZER: "enabled",
    ASSETS: {
      async fetch() {
        return new Response("IMG_OK", {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        });
      },
    },
  };
  const okImg = await prodEntry.fetch(
    new Request("https://football-competition-guide-tw.jimmy484002.chatgpt.site/images/news/emirates-stadium.jpg"),
    prodEnv,
    {},
  );
  assert.equal(okImg.status, 200);
  const badPath = await prodEntry.fetch(
    new Request("https://football-competition-guide-tw.jimmy484002.chatgpt.site/images/news/../secret.jpg"),
    prodEnv,
    {},
  );
  assert.equal(badPath.status, 404);
});

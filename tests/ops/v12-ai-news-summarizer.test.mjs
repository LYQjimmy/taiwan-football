import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import test, { before } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { admin, origin } from "../../scripts/mvp/admin-fixture.mjs";
import { localService, migrate, site } from "../../scripts/mvp/local.mjs";
import {
  parseReleaseArgs,
  validateAndResolveReleaseVars,
} from "../../scripts/mvp/prepare-release.mjs";
import { evaluateNewsSyncResponse } from "../../scripts/ops/news-sync-runner.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SIDECAR_TOKEN = "synthetic-v12-summarizer-token-0123456789abcdef";
const GEMINI_KEY = "synthetic-gemini-api-key-0123456789abcdef";
const FUTURE_EXPIRY = "2099-06-01T00:00:00.000Z";

let providersMod;
let engineMod;
let presentationMod;
let termsMod;
let summarizerMod;

before(async () => {
  [providersMod, engineMod, presentationMod, termsMod, summarizerMod] =
    await Promise.all([
      localService("lib/news/intelligence/providers.ts"),
      localService("lib/news/intelligence/engine.ts"),
      localService("lib/news/intelligence/presentation.ts"),
      localService("lib/news/intelligence/taiwan-terms.ts"),
      localService("lib/news/summarizer.server.ts"),
    ]);
});

const BBC_GIBBERISH_URL =
  "https://www.bbc.com/sport/football/articles/cmq55wzx0vgyo";
const GUARDIAN_SLUG_URL =
  "https://www.theguardian.com/football/2026/dec/30/stoke-rule-out-promotion-womens-team-wsl2-billionaire-owner";

const SAMPLE_BBC_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>BBC Sport - Football</title>
    <item>
      <guid isPermaLink="false">bbc-cmq55wzx0vgyo</guid>
      <title><![CDATA[Arsenal open talks to sign midfielder Martin Zubimendi from Real Sociedad]]></title>
      <link>${BBC_GIBBERISH_URL}</link>
      <pubDate>Wed, 30 Dec 2026 09:00:00 GMT</pubDate>
      <description><![CDATA[<p>Arsenal have opened formal discussions with Real Sociedad over a summer move for Spain midfielder Martin Zubimendi, BBC Sport understands.</p>]]></description>
    </item>
  </channel>
</rss>`;

const SAMPLE_GUARDIAN_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>The Guardian - Football</title>
    <item>
      <guid>${GUARDIAN_SLUG_URL}</guid>
      <title>Stoke rule out promotion push for women's team to WSL2 despite billionaire owner</title>
      <link>${GUARDIAN_SLUG_URL}</link>
      <pubDate>Wed, 30 Dec 2026 10:30:00 GMT</pubDate>
      <description>&lt;p&gt;Stoke City have told staff they will not pursue promotion for their women&amp;rsquo;s team into WSL2 next season despite backing from billionaire owner John Coates.&lt;/p&gt;</description>
      <content:encoded><![CDATA[<p>Club executives cited infrastructure priorities and academy restructuring as key reasons behind the decision.</p>]]></content:encoded>
    </item>
  </channel>
</rss>`;

function makeGeminiSuccessBody(payloadObj) {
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

async function activateRssSources(pipelineSvc, db) {
  await pipelineSvc.ensureSourceRegistrySeeded(db);
  const sources = await pipelineSvc.listPersistedSources(db);
  for (const id of ["bbc-sport-rss", "guardian-football-rss"]) {
    const base = sources.find((s) => s.sourceId === id);
    assert.ok(base, `missing default source ${id}`);
    await pipelineSvc.upsertSourceRegistryEntry(db, {
      ...base,
      enabled: true,
      status: "active",
      authorizationScope: "summary_with_attribution",
      grantRef: `grant_v12_${id.replace(/-/g, "_")}`,
      expiresAt: FUTURE_EXPIRY,
    });
  }
}

test("v1.2 Unit: RSS HTML stripping, anti-gibberish quality gate, Taiwan terms, and strict source URL allowlist", () => {
  // 1. Guardian RSS entity-encoded HTML & content:encoded are cleanly stripped and combined
  const guardianItems = providersMod.parseSafeRssItems(SAMPLE_GUARDIAN_RSS);
  assert.equal(guardianItems.length, 1);
  assert.doesNotMatch(guardianItems[0].description, /<p>|<\/p>|&lt;|&rsquo;/);
  assert.match(guardianItems[0].description, /Stoke City have told staff/);
  assert.match(guardianItems[0].description, /infrastructure priorities/);

  // 2. Anti-gibberish gate rejects BBC random IDs, URL slugs, canned sentences, and Romano
  const badCases = [
    ["BBC random ID", "cmq55wzx0vgyo", "某則測試摘要內容超過十個字元"],
    ["BBC ID with prefix", "【具可信度】cmq55wzx0vgyo：傳聞", "兵工廠針對中場補強展開評估與討論。"],
    ["Guardian URL slug", "stoke-rule-out-promotion-womens-team-wsl2-billionaire-owner", "斯托克城女足相關報導內容整理。"],
    ["Canned template", "兵工廠最新轉會消息", "兵工廠目前進度標示為「傳聞」。由 1 個可追溯出處之獨立媒體來源報導。"],
    ["Fabrizio Romano", "兵工廠接近簽下新援", "根據 Fabrizio Romano 消息指出雙方已達成協議。"],
    ["English-only title", "Arsenal open talks for midfielder", "兵工廠已就中場球員轉會展開談判。"],
  ];
  for (const [label, title, summary] of badCases) {
    const check = engineMod.evaluatePublicContentQuality(title, summary);
    assert.equal(check.ok, false, `Quality gate must reject: ${label}`);
  }

  const goodCheck = engineMod.evaluatePublicContentQuality(
    "兵工廠與皇家社會就蘇比門迪展開轉會談判",
    "據 BBC Sport 報導，英超兵工廠已就西班牙中場蘇比門迪的轉會案，與西甲皇家社會展開正式接觸，雙方正評估夏季轉會可行性。",
  );
  assert.equal(goodCheck.ok, true, JSON.stringify(goodCheck.reasons));

  // 3. Taiwan prose normalization + AI summary schema validation
  assert.equal(
    termsMod.normalizeTaiwanTermsInText("阿森納與車路士爭奪麥巴比，巴塞羅那也在關注。"),
    "兵工廠與切爾西爭奪姆巴佩，巴塞隆納也在關注。",
  );

  const validated = summarizerMod.validateAndNormalizeAiSummary(
    {
      titleZh: "阿森納就蘇比門迪轉會與皇家社會展開談判",
      summaryZh:
        "據 BBC Sport 報導，阿森納已與西甲皇家社會展開正式接觸，討論今年夏季引進西班牙中場蘇比門迪的轉會可能。",
      bulletPointsZh: [
        "阿森納已向皇家社會展開正式轉會接觸",
        "焦點鎖定西班牙中場蘇比門迪於夏季轉會窗的動向",
      ],
      bodyZh:
        "英超豪門阿森納持續規劃中場補強。根據 BBC Sport 掌握的消息，球團已與西甲皇家社會展開正式會談，評估夏季引進西班牙國腳中場蘇比門迪的可行性。",
      category: "transfer",
      stageLabelZh: "談判中",
      involvedClubsZh: ["阿森納", "Real Sociedad"],
      involvedPlayersZh: ["Martin Zubimendi"],
    },
    {
      sourceFingerprint: "fp-test-01",
      model: "gemini-2.5-flash",
      generatedAt: "2026-12-30T11:00:00.000Z",
    },
  );
  assert.equal(validated.ok, true);
  assert.match(validated.summary.titleZh, /兵工廠/);
  assert.doesNotMatch(validated.summary.titleZh, /阿森納/);
  assert.ok(validated.summary.involvedClubsZh.includes("兵工廠"));

  // 4. Strict public source URL filter enforces HTTPS + authorized domain allowlist + no Romano
  const filtered = presentationMod.filterVerifiedPublicSources([
    { name: "BBC Sport Football RSS", permalink: BBC_GIBBERISH_URL, published_at: "2026-12-30T09:00:00.000Z" },
    { name: "The Guardian Football RSS", permalink: GUARDIAN_SLUG_URL, published_at: "2026-12-30T10:30:00.000Z" },
    { name: "Unauthorized Site", permalink: "https://untrusted-blog.example.com/post", published_at: "2026-12-30T10:00:00.000Z" },
    { name: "Plain HTTP", permalink: "http://www.bbc.com/sport/football/1", published_at: "2026-12-30T10:00:00.000Z" },
    { name: "Fabrizio Romano", permalink: "https://www.instagram.com/fabriziorom/p/123/", published_at: "2026-12-30T10:00:00.000Z" },
  ]);
  assert.equal(filtered.length, 2);
  assert.equal(presentationMod.formatCardSourceLabel(filtered[0]), "BBC Sport ↗");
  assert.equal(presentationMod.formatCardSourceLabel(filtered[1]), "The Guardian 衛報 ↗");
});

test("v1.2 Miniflare E2E (1): Mock Gemini generates zh-TW cards, detail page, clickable HTTPS links, accurate category, and skips re-summarizing unchanged articles", async (t) => {
  const persistDir = await mkdtemp(path.resolve(".test-results", "v12-ai-sum-ok-"));
  const pipelineSvc = await localService("lib/news/intelligence/pipeline.server.ts");

  let geminiCallCount = 0;
  const mockOutbound = async (request) => {
    const url = new URL(request.url);

    if (url.hostname === "www.bbc.com" && url.pathname === "/sport/football/rss.xml") {
      return new Response(SAMPLE_BBC_RSS, {
        status: 200,
        headers: { "content-type": "application/rss+xml" },
      });
    }
    if (url.hostname === "www.theguardian.com" && url.pathname === "/football/rss") {
      return new Response(SAMPLE_GUARDIAN_RSS, {
        status: 200,
        headers: { "content-type": "application/rss+xml" },
      });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      geminiCallCount += 1;
      assert.equal(request.method, "POST");
      assert.equal(
        request.headers.get("x-goog-api-key"),
        GEMINI_KEY,
        "GEMINI_API_KEY must be passed strictly in x-goog-api-key header",
      );
      assert.equal(url.search, "", "API key must never appear in query string");
      assert.match(url.pathname, /\/v1beta\/models\/gemini-2\.5-flash:generateContent$/);
      const reqBody = await request.json();
      assert.equal(reqBody.generationConfig?.responseMimeType, "application/json");
      const userText = reqBody.contents?.[0]?.parts?.[0]?.text ?? "";

      if (userText.includes("Zubimendi")) {
        return new Response(
          makeGeminiSuccessBody({
            titleZh: "兵工廠與皇家社會展開正式談判，鎖定西班牙中場蘇比門迪",
            summaryZh:
              "據 BBC Sport 報導，英超兵工廠已就西班牙中場蘇比門迪的轉會案，與西甲皇家社會展開正式討論，評估於今年夏季轉會窗引進這位中場主力。",
            bulletPointsZh: [
              "BBC Sport 掌握消息，兵工廠已與皇家社會展開正式轉會接觸",
              "目標為西班牙國腳中場蘇比門迪，計畫鎖定夏季轉會窗補強",
              "目前仍處於球會協商階段，尚未公布最終轉會費或簽約進度",
            ],
            bodyZh:
              "英超勁旅兵工廠正積極為中場陣容尋求長期補強。根據 BBC Sport 報導，兵工廠已與西甲球會皇家社會展開正式談判，討論今年夏天簽下西班牙中場蘇比門迪的可能性。報導指出雙方已進入實質接觸階段，但目前尚未揭露具體轉會條件。",
            category: "transfer",
            stageLabelZh: "談判中",
            involvedClubsZh: ["Arsenal", "皇家社會"],
            involvedPlayersZh: ["蘇比門迪"],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (userText.includes("Stoke")) {
        return new Response(
          makeGeminiSuccessBody({
            titleZh: "斯托克城排除女足衝擊 WSL2 升級計畫，資源轉向青訓與硬體",
            summaryZh:
              "據衛報報導，儘管擁有億萬富豪老闆支持，斯托克城已向內部表明下賽季不推動女足隊衝擊英格蘭女足次級聯賽 WSL2 升級，並以硬體與青訓重組為優先考量。",
            bulletPointsZh: [
              "斯托克城球團高層通知內部，下賽季不推動女足隊升級至 WSL2",
              "即便有億萬富豪老闆科茨背後支持，球團仍決定暫緩女足升級投入",
              "管理層表示決策主因在於優先配置硬體設施與青訓重組資源",
            ],
            bodyZh:
              "根據英國衛報報導，斯托克城球團已告知工作人員，儘管獲得億萬富豪老闆約翰科茨的資金支持，下個賽季仍不會推動旗下女足球隊爭取升上英格蘭女子超級聯賽第二級別（WSL2）。球團高層指出，目前將以基礎設施建設與青訓體系調整作為首要任務。",
            category: "major_news",
            stageLabelZh: "女足焦點",
            involvedClubsZh: ["斯托克城"],
            involvedPlayersZh: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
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
      MVP_NEWS_AI_MODEL: "gemini-2.5-flash",
      NEWS_SIDECAR_TOKEN: SIDECAR_TOKEN,
      GEMINI_API_KEY: GEMINI_KEY,
      REL_GEMINI_DAY_LIMIT: "20",
      REL_GEMINI_RPM: "6",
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
  await activateRssSources(pipelineSvc, app.db);

  const ingestPayload = {
    jobs: [
      {
        sourceId: "bbc-sport-rss",
        request: {
          sourceId: "bbc-sport-rss",
          feedUrl: "https://www.bbc.com/sport/football/rss.xml",
        },
      },
      {
        sourceId: "guardian-football-rss",
        request: {
          sourceId: "guardian-football-rss",
          feedUrl: "https://www.theguardian.com/football/rss",
        },
      },
    ],
  };

  // Run 1: Both brand-new RSS stories summarized by mock Gemini
  const res1 = await app.dispatch(origin + "/api/internal/news-intel/ingest", {
    method: "POST",
    headers: {
      authorization: `Bearer ${SIDECAR_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(ingestPayload),
  });
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.equal(body1.ok, true);
  assert.equal(body1.summarizedCount, 2);
  assert.equal(body1.skippedAlreadySummarized, 0);
  assert.equal(body1.pendingSummaryCount, 0);
  assert.equal(geminiCallCount, 2);

  // Verify news-sync-runner surfaces the new summarizer counters cleanly without leaks
  const eval1 = evaluateNewsSyncResponse({
    status: 200,
    body: body1,
    requestedCount: 2,
  });
  assert.equal(eval1.passed, true);
  assert.equal(eval1.summary.summarizedCount, 2);
  assert.equal(eval1.summary.skippedAlreadySummarized, 0);
  assert.equal(eval1.summary.pendingSummaryCount, 0);
  assert.doesNotMatch(JSON.stringify(eval1.summary), new RegExp(GEMINI_KEY));

  // Verify /api/news returns concrete zh-TW articles with accurate categories & verified sources
  const apiList = await (await app.dispatch(origin + "/api/news")).json();
  assert.equal(apiList.articles.length, 2);

  const arsenalArt = apiList.articles.find((a) => a.title.includes("兵工廠"));
  const stokeArt = apiList.articles.find((a) => a.title.includes("斯托克城"));
  assert.ok(arsenalArt, "Expected Arsenal zh-TW article in /api/news");
  assert.ok(stokeArt, "Expected Stoke women's zh-TW article in /api/news");
  assert.equal(arsenalArt.category, "transfer");
  assert.equal(stokeArt.category, "major_news");
  assert.equal(stokeArt.transfer, null, "Non-transfer major_news must not carry transfer block");
  assert.equal(arsenalArt.ai_summarized, true);
  assert.ok(Array.isArray(arsenalArt.bullet_points) && arsenalArt.bullet_points.length >= 2);
  assert.ok(typeof arsenalArt.body === "string" && arsenalArt.body.length >= 40);
  assert.equal(arsenalArt.sources[0].permalink, BBC_GIBBERISH_URL);
  assert.equal(stokeArt.sources[0].permalink, GUARDIAN_SLUG_URL);

  // Verify /transfer-news HTML shows clean zh-TW cards, categories, conservative badges, and clickable HTTPS links
  const listHtml = await (await app.dispatch(origin + "/transfer-news")).text();
  assert.match(listHtml, /兵工廠與皇家社會展開正式談判/);
  assert.match(listHtml, /斯托克城排除女足衝擊 WSL2 升級計畫/);
  assert.match(listHtml, /轉會動態/);
  assert.match(listHtml, /足壇焦點/);
  assert.match(listHtml, /權威媒體/);
  assert.match(listHtml, /BBC Sport ↗/);
  assert.match(listHtml, /The Guardian 衛報 ↗/);
  assert.match(listHtml, /target="_blank" rel="noopener noreferrer"/);
  assert.match(listHtml, new RegExp(BBC_GIBBERISH_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(listHtml, new RegExp(GUARDIAN_SLUG_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  // Strictly ZERO gibberish titles, ZERO canned templates, ZERO ugly 【具可信度】 prefixes
  assert.doesNotMatch(listHtml, /目前進度標示為|【具可信度】|由 1 個可追溯出處之獨立媒體來源報導/);

  // Verify /transfer-news/[id] detail page shows bullets, full body, club tags, and original sources list
  const detailHtml = await (
    await app.dispatch(origin + `/transfer-news/${stokeArt.id}`)
  ).text();
  assert.match(detailHtml, /重點整理/);
  assert.match(detailHtml, /事件概述/);
  assert.match(detailHtml, /相關球隊與球員/);
  assert.match(detailHtml, /斯托克城/);
  assert.match(detailHtml, /原始消息來源/);
  assert.match(detailHtml, /The Guardian 衛報 原始報導（theguardian\.com）↗/);
  assert.match(detailHtml, /原文標題：Stoke rule out promotion push/);
  assert.doesNotMatch(detailHtml, /目前進度標示為/);

  // Run 2: Re-ingesting identical RSS feed MUST NOT re-call Gemini!
  const res2 = await app.dispatch(origin + "/api/internal/news-intel/ingest", {
    method: "POST",
    headers: {
      authorization: `Bearer ${SIDECAR_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(ingestPayload),
  });
  assert.equal(res2.status, 200);
  const body2 = await res2.json();
  assert.equal(body2.summarizedCount, 0);
  assert.equal(body2.skippedAlreadySummarized, 2);
  assert.equal(body2.pendingSummaryCount, 0);
  assert.equal(geminiCallCount, 2, "Already summarized unchanged articles MUST NOT re-call Gemini");
});

test("v1.2 Miniflare E2E (2): Fail-Closed Anti-Gibberish Gate blocks BBC random IDs & Guardian slugs when summarizer is off, fails with 429, or stale D1 rows exist", async (t) => {
  const persistDir = await mkdtemp(path.resolve(".test-results", "v12-ai-sum-off-"));
  const pipelineSvc = await localService("lib/news/intelligence/pipeline.server.ts");

  let geminiMode = "429";
  let geminiCalls = 0;

  const mockOutbound = async (request) => {
    const url = new URL(request.url);
    if (url.hostname === "www.bbc.com") {
      return new Response(SAMPLE_BBC_RSS, { status: 200, headers: { "content-type": "application/rss+xml" } });
    }
    if (url.hostname === "www.theguardian.com") {
      return new Response(SAMPLE_GUARDIAN_RSS, { status: 200, headers: { "content-type": "application/rss+xml" } });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      geminiCalls += 1;
      if (geminiMode === "429") {
        return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      }
    }
    return new Response("Not Found", { status: 404 });
  };

  // Phase A: MVP_NEWS_AI_SUMMARIZER = "off" -> zero Gemini calls, both items saved as draft, ZERO public leakage
  let app = await site(
    {
      ...admin,
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.2-news",
      MVP_NEWS_READ: "multi-source",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_INTEL_INGEST: "enabled",
      MVP_NEWS_AI_SUMMARIZER: "off",
      NEWS_SIDECAR_TOKEN: SIDECAR_TOKEN,
      GEMINI_API_KEY: GEMINI_KEY,
    },
    "dist",
    persistDir,
    mockOutbound,
  );
  t.after(async () => {
    await app?.close();
    await rm(persistDir, { recursive: true, force: true }).catch(() => {});
  });

  await migrate(app.db);
  await activateRssSources(pipelineSvc, app.db);

  const ingestPayload = {
    jobs: [
      { sourceId: "bbc-sport-rss", request: { sourceId: "bbc-sport-rss", feedUrl: "https://www.bbc.com/sport/football/rss.xml" } },
      { sourceId: "guardian-football-rss", request: { sourceId: "guardian-football-rss", feedUrl: "https://www.theguardian.com/football/rss" } },
    ],
  };

  const offRes = await (
    await app.dispatch(origin + "/api/internal/news-intel/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${SIDECAR_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(ingestPayload),
    })
  ).json();

  assert.equal(offRes.ok, true);
  assert.equal(geminiCalls, 0, "Summarizer off must make zero Gemini calls");
  assert.equal(offRes.summarizedCount, 0);
  assert.equal(offRes.pendingSummaryCount, 2);
  assert.ok(offRes.recalculated.every((r) => r.articleStatus === "draft"));

  const apiWhenOff = await (await app.dispatch(origin + "/api/news")).json();
  assert.deepEqual(apiWhenOff.articles, []);
  const htmlWhenOff = await (await app.dispatch(origin + "/transfer-news")).text();
  assert.doesNotMatch(
    htmlWhenOff,
    /cmq55wzx0vgyo|stoke-rule-out-promotion|目前進度標示為/,
  );

  // Even if legacy gibberish rows were force-marked `published` in D1, read-time quality gate STILL hides them!
  await app.db
    .prepare("UPDATE news_articles SET article_status = 'published', published_at = '2026-12-30T12:00:00.000Z'")
    .run();
  await app.db
    .prepare("UPDATE article_revisions SET article_status = 'published', published_at = '2026-12-30T12:00:00.000Z'")
    .run();
  const apiStaleLegacy = await (await app.dispatch(origin + "/api/news")).json();
  assert.deepEqual(
    apiStaleLegacy.articles,
    [],
    "Read-time anti-gibberish gate must hide pre-existing published slug/BBC-ID rows",
  );

  // Phase B: MVP_NEWS_AI_SUMMARIZER = "enabled" but Gemini returns HTTP 429 -> pauses quota, stays draft, zero public leakage
  await app.close();
  app = await site(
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
    mockOutbound,
  );

  const res429 = await (
    await app.dispatch(origin + "/api/internal/news-intel/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${SIDECAR_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(ingestPayload),
    })
  ).json();

  assert.equal(res429.ok, true);
  assert.equal(res429.quotaHalted, true);
  assert.equal(res429.summarizedCount, 0);
  assert.equal(res429.pendingSummaryCount, 2);
  assert.equal(geminiCalls, 1, "First 429 must immediately pause and avoid burning remaining items");
  assert.ok(res429.recalculated.every((r) => r.articleStatus === "draft"));

  const apiAfter429 = await (await app.dispatch(origin + "/api/news")).json();
  assert.deepEqual(apiAfter429.articles, []);
});

test("v1.2 Release Parity: prepare-release --news-ai-summarizer aligns 100% fail-closed with db/index.ts & production-entry.js and preserves v1.1-matches", async () => {
  const dbMod = await localService("db/index.ts");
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
  const evalEntry = async (env) =>
    (
      await prodEntry.fetch(
        new Request("https://football-competition-guide-tw.jimmy484002.chatgpt.site/"),
        env,
        {},
      )
    ).status === 200;

  // CLI arg parsing
  const parsedArgs = parseReleaseArgs([
    "--mode",
    "v1.2-news",
    "--news-ai-summarizer",
    "enabled",
    "--matches-sync",
    "off",
  ]);
  assert.equal(parsedArgs.newsAiSummarizer, "enabled");

  // Valid combinations across v1.1-matches (omitted/off), v1.2-news, v1.3-full
  const v11Vars = validateAndResolveReleaseVars({
    mode: "v1.1-matches",
    matchesSync: "off",
  });
  assert.equal("MVP_NEWS_AI_SUMMARIZER" in v11Vars, false);
  assert.equal(dbMod.resolveDeployedReadsFromEnv(v11Vars).isFailClosed, false);
  assert.equal(await evalEntry(v11Vars), true);

  for (const mode of ["v1.2-news", "v1.3-full"]) {
    for (const flag of ["off", "enabled"]) {
      const vars = validateAndResolveReleaseVars({
        mode,
        matchesSync: "off",
        newsAiSummarizer: flag,
      });
      assert.equal(vars.MVP_NEWS_AI_SUMMARIZER, flag);
      assert.equal(dbMod.resolveDeployedReadsFromEnv(vars).isFailClosed, false);
      assert.equal(await evalEntry(vars), true);
    }
  }

  // Invalid / cross-mode / whitespace-padded combinations MUST fail closed everywhere
  for (const badOpts of [
    { mode: "v1.1-matches", matchesSync: "off", newsAiSummarizer: "enabled" },
    { mode: "v1.2-news", matchesSync: "off", newsAiSummarizer: " enabled " },
    { mode: "v1.2-news", matchesSync: "off", newsAiSummarizer: "true" },
    { mode: "v1.3-full", matchesSync: "off", newsAiSummarizer: "on" },
  ]) {
    assert.throws(() => validateAndResolveReleaseVars(badOpts));
  }

  const invalidRuntimeEnvs = [
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "p0",
      MVP_MATCHES_READ: "off",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
      MVP_NEWS_AI_SUMMARIZER: "enabled",
    },
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.1-matches",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
      MVP_NEWS_AI_SUMMARIZER: "enabled",
    },
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.2-news",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "multi-source",
      MVP_NEWS_INTEL_INGEST: "enabled",
      MVP_NEWS_AI_SUMMARIZER: " enabled ",
    },
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.3-full",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "multi-source",
      MVP_NEWS_INTEL_INGEST: "enabled",
      MVP_GUIDES_ENABLED: "enabled",
      MVP_NEWS_AI_SUMMARIZER: "true",
    },
  ];
  for (const env of invalidRuntimeEnvs) {
    assert.equal(dbMod.resolveDeployedReadsFromEnv(env).isFailClosed, true);
    assert.equal(await evalEntry(env), false);
  }
});

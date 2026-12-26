import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { admin, grantOperator, jwt, origin } from "../../scripts/mvp/admin-fixture.mjs";
import { localService, migrate, site } from "../../scripts/mvp/local.mjs";

const SIDECAR_TOKEN = "synthetic-intel-sidecar-token-0123456789abcdef";
const FUTURE_EXPIRY = "2099-06-01T00:00:00.000Z";
const PAST_EXPIRY = "2020-01-01T00:00:00.000Z";

function multiSourceBindings(extra = {}) {
  return {
    ...admin,
    MVP_NEWS_READ: "multi-source",
    MVP_MATCHES_READ: "enabled",
    MVP_NEWS_INTEL_INGEST: "enabled",
    NEWS_SIDECAR_TOKEN: SIDECAR_TOKEN,
    GEMINI_SEARCH_GROUNDING_ENABLED: "true",
    GEMINI_SEARCH_PRICING_CONFIRMED: "true",
    GEMINI_SEARCH_QUOTA_CONFIRMED: "true",
    GEMINI_SEARCH_TERMS_CONFIRMED: "true",
    GEMINI_SEARCH_MODEL: "gemini-2.5-flash",
    GEMINI_SEARCH_DAILY_CAP: "1",
    GEMINI_API_KEY: "synthetic-gemini-key-0000000000000000",
    ...extra,
  };
}

async function activateSource(pipelineSvc, db, base, scope, grantRef, expiresAt = FUTURE_EXPIRY) {
  return pipelineSvc.upsertSourceRegistryEntry(db, {
    ...base,
    enabled: true,
    status: "active",
    authorizationScope: scope,
    grantRef,
    expiresAt,
  });
}

test("R1-01/R1-02/R1-03/R1-04: real Miniflare D1 + Worker + publication gate + cross-page consistency + restart recovery + quota halt", async (t) => {
  const persistDir = await mkdtemp(path.resolve(".test-results", "intel-e2e-"));
  const pipelineSvc = await localService("lib/news/intelligence/pipeline.server.ts");
  let app = await site(multiSourceBindings(), "dist", persistDir);
  t.after(async () => {
    try {
      await app?.close();
    } finally {
      await rm(persistDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  await migrate(app.db);
  await grantOperator(app.db);
  await pipelineSvc.ensureSourceRegistrySeeded(app.db);

  const authHeaders = { "Cf-Access-Jwt-Assertion": jwt() };
  const postAdmin = (fields) =>
    app.dispatch(origin + "/api/admin", {
      method: "POST",
      headers: {
        ...authHeaders,
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields).toString(),
      redirect: "manual",
    });

  const postIntelIngest = (payload, token = SIDECAR_TOKEN) =>
    app.dispatch(origin + "/api/internal/news-intel/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });

  // 0. Internal ingest route fails closed on bad token
  assert.equal((await postIntelIngest({ jobs: [] }, "wrong-token")).status, 404);

  // 1. Activate authorized candidate sources in D1 (while Romano remains permanently blocked!)
  const defaults = await pipelineSvc.listPersistedSources(app.db);
  const byId = new Map(defaults.map((s) => [s.sourceId, s]));
  for (const s of defaults) {
    assert.equal(s.enabled, false, `all default sources must start disabled (${s.sourceId})`);
  }
  await assert.rejects(
    () =>
      activateSource(
        pipelineSvc,
        app.db,
        byId.get("fabriziorom"),
        "full_syndication",
        "attempt_romano_01",
      ),
    /source_prohibited/,
  );

  await activateSource(pipelineSvc, app.db, byId.get("bbc-sport-rss"), "summary_with_attribution", "grant_bbc_01");
  await activateSource(pipelineSvc, app.db, byId.get("guardian-football-rss"), "summary_with_attribution", "grant_guardian_01");
  await activateSource(pipelineSvc, app.db, byId.get("club-official-sites"), "summary_with_attribution", "grant_club_01");
  await activateSource(pipelineSvc, app.db, byId.get("433"), "summary_with_attribution", "grant_433_01");
  await activateSource(pipelineSvc, app.db, byId.get("gemini-search-grounding"), "metadata_only", "grant_grounding_01");

  // 2. Full Worker discovery -> persistence -> publication gate -> public site using Mock AI Search + RSS
  const cycle1Res = await postIntelIngest({
    jobs: [
      {
        sourceId: "gemini-search-grounding",
        request: { sourceId: "gemini-search-grounding", query: "Saka Arsenal" },
        mockPayload: {
          query: "Saka Arsenal",
          observedAt: "2026-12-26T08:00:00.000Z",
          groundingMetadata: {
            groundingChunks: [
              { web: { uri: "https://www.bbc.com/sport/football/articles/midfielder-k", title: "BBC Sport" } },
              { web: { uri: "https://www.bbc.com/sport/football/articles/ai-only-rumor", title: "BBC Sport" } },
            ],
          },
          candidates: [
            {
              eventTopicKey: "midfielder-k-arsenal",
              category: "transfer",
              headline: "Arsenal target Midfielder K",
              excerpt: "Grounded BBC discovery",
              citedUri: "https://www.bbc.com/sport/football/articles/midfielder-k",
              originSourceId: "bbc-sport-rss",
              players: ["Midfielder K"],
              clubs: ["Arsenal"],
              competitions: ["Premier League"],
              stage: "official", // AI Search MUST NOT self-certify official_confirmed!
              stance: "confirm",
            },
            {
              eventTopicKey: "ai-search-only-event",
              category: "transfer",
              headline: "AI Search only discovery",
              excerpt: "No authorized primary observation exists",
              citedUri: "https://www.bbc.com/sport/football/articles/ai-only-rumor",
              players: ["Ghost Player"],
              clubs: ["Chelsea"],
              competitions: ["Premier League"],
              stage: "official",
              stance: "confirm",
            },
          ],
        },
      },
      {
        sourceId: "bbc-sport-rss",
        request: { sourceId: "bbc-sport-rss", query: "midfielder-k-arsenal" },
        mockPayload: `<?xml version="1.0"?><rss><channel><item><title>Arsenal in talks for Midfielder K</title><link>https://www.bbc.com/sport/football/articles/midfielder-k</link><pubDate>Sat, 26 Dec 2026 07:30:00 GMT</pubDate><description>BBC Sport reports Arsenal opened formal talks for Midfielder K.</description></item></channel></rss>`,
      },
    ],
  });
  assert.equal(cycle1Res.status, 200);
  const cycle1 = await cycle1Res.json();
  assert.equal(cycle1.ok, true);
  assert.equal(cycle1.quotaHalted, false);

  // R1-03 #6: AI Search alone MUST stay blocked (never published!)
  const aiOnlyRecalc = cycle1.recalculated.find((r) => r.topicKey === "ai-search-only-event");
  assert.ok(aiOnlyRecalc);
  assert.notEqual(aiOnlyRecalc.articleStatus, "published");

  // Midfielder K backed by authorized BBC Sport RSS (with AI Search collapsed into same BBC origin -> 1 independent source, grade = credible)
  const kRecalc = cycle1.recalculated.find((r) => r.topicKey === "midfielder-k-arsenal");
  assert.ok(kRecalc && kRecalc.articleId);
  assert.equal(kRecalc.articleStatus, "published");
  assert.equal(kRecalc.grade, "credible");

  // Verify Gemini daily cap (1/day) halts safely on 2nd AI Search call & persists pause in D1
  const cycle2Res = await postIntelIngest({
    jobs: [
      {
        sourceId: "gemini-search-grounding",
        request: { sourceId: "gemini-search-grounding", query: "Second query exceeding cap" },
        mockPayload: { query: "q2", observedAt: "2026-12-26T08:10:00.000Z", candidates: [] },
      },
    ],
  });
  const cycle2 = await cycle2Res.json();
  assert.equal(cycle2.quotaHalted, true);
  assert.equal(cycle2.providerResults[0].error, "model_quota_exhausted");

  // 3. Credibility Upgrade: add independent Guardian report -> high_credibility (高可信度), then Club Official Website -> official_confirmed (官方確認)
  const upgrade1 = await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "obs-guardian-k",
      sourceId: "guardian-football-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.theguardian.com/football/2026/dec/26/midfielder-k-arsenal",
      publishedAt: "2026-12-26T08:15:00.000Z",
      observedAt: "2026-12-26T08:16:00.000Z",
      headline: "Arsenal reach agreement for Midfielder K",
      excerpt: "The Guardian understands Arsenal agreed terms with Midfielder K.",
      language: "en",
      category: "transfer",
      eventTopicKey: "midfielder-k-arsenal",
      players: ["Midfielder K"],
      clubs: ["Arsenal"],
      competitions: ["Premier League"],
      grantRef: "grant_guardian_01",
      claim: { toClub: "Arsenal", stage: "agreement", stance: "report", summaryFactZh: "兵工廠與中場球員 K 已就轉會達成協議。" },
    },
  ]);
  assert.equal(upgrade1.recalculated[0].grade, "high_credibility");

  const upgrade2 = await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "obs-official-k",
      sourceId: "club-official-sites",
      providerKind: "official_website",
      canonicalUrl: "https://www.arsenal.com/news/midfielder-k-signs",
      publishedAt: "2026-12-26T09:00:00.000Z",
      observedAt: "2026-12-26T09:01:00.000Z",
      headline: "Midfielder K signs for Arsenal",
      excerpt: "Arsenal Football Club officially announces the signing of Midfielder K.",
      language: "en",
      category: "transfer",
      eventTopicKey: "midfielder-k-arsenal",
      players: ["Midfielder K"],
      clubs: ["Arsenal"],
      competitions: ["Premier League"],
      grantRef: "grant_club_01",
      claim: { toClub: "Arsenal", stage: "official", stance: "confirm", summaryFactZh: "兵工廠官網正式宣布簽下中場球員 K。" },
    },
  ]);
  assert.equal(upgrade2.recalculated[0].grade, "official_confirmed");
  const kArticleId = upgrade2.recalculated[0].articleId;

  // Verify IDENTICAL credibility ("官方確認") across Home, News Centre, Detail, Search, My Football & API!
  for (const pathCheck of [
    "/",
    "/transfer-news",
    `/transfer-news/${kArticleId}`,
    "/search?q=Midfielder",
    "/my-football",
  ]) {
    const html = await (await app.dispatch(origin + pathCheck)).text();
    assert.match(html, /官方確認/, `Expected 官方確認 on ${pathCheck}`);
  }
  const detailOfficialHtml = await (await app.dispatch(origin + `/transfer-news/${kArticleId}`)).text();
  assert.match(detailOfficialHtml, /事件發展時間軸（台灣時間）/);
  assert.match(detailOfficialHtml, /arsenal\.com/);

  // 4. R1-03 #1: Three distinct outlets citing the SAME reporter = 1 independent source!
  const sameReporter = await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "rep-bbc",
      sourceId: "bbc-sport-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.bbc.com/sport/football/articles/rep-1",
      publishedAt: "2026-12-26T06:00:00.000Z",
      observedAt: "2026-12-26T06:01:00.000Z",
      headline: "Striker R linked to Liverpool per journalist David Ornstein",
      excerpt: "Citing journalist David Ornstein on Striker R talks.",
      language: "en",
      category: "transfer",
      eventTopicKey: "striker-r-same-reporter",
      players: ["Striker R"],
      clubs: ["Liverpool"],
      competitions: ["Premier League"],
      citedReporter: "David Ornstein",
      grantRef: "grant_bbc_01",
      claim: { toClub: "Liverpool", stage: "negotiations", stance: "report" },
    },
    {
      observationId: "rep-guardian",
      sourceId: "guardian-football-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.theguardian.com/football/2026/dec/26/rep-2",
      publishedAt: "2026-12-26T06:30:00.000Z",
      observedAt: "2026-12-26T06:31:00.000Z",
      headline: "Liverpool eye Striker R",
      excerpt: "According to journalist David Ornstein, Liverpool opened talks.",
      language: "en",
      category: "transfer",
      eventTopicKey: "striker-r-same-reporter",
      players: ["Striker R"],
      clubs: ["Liverpool"],
      competitions: ["Premier League"],
      citedReporter: "David Ornstein",
      grantRef: "grant_guardian_01",
      claim: { toClub: "Liverpool", stage: "negotiations", stance: "report" },
    },
    {
      observationId: "rep-433",
      sourceId: "433",
      providerKind: "meta",
      canonicalUrl: "https://www.instagram.com/p/rep3/",
      publishedAt: "2026-12-26T07:00:00.000Z",
      observedAt: "2026-12-26T07:01:00.000Z",
      headline: "Striker R to Liverpool via reporter David Ornstein",
      excerpt: "433 repost citing David Ornstein.",
      language: "en",
      category: "transfer",
      eventTopicKey: "striker-r-same-reporter",
      players: ["Striker R"],
      clubs: ["Liverpool"],
      competitions: ["Premier League"],
      citedReporter: "David Ornstein",
      grantRef: "grant_433_01",
      claim: { toClub: "Liverpool", stage: "negotiations", stance: "report" },
    },
  ]);
  const repRow = await app.db
    .prepare("SELECT independent_source_count, syndication_collapsed_count, credibility_grade FROM news_event_intelligence WHERE event_topic_key = 'striker-r-same-reporter'")
    .first();
  assert.equal(repRow.independent_source_count, 1, "3 outlets citing same reporter MUST equal 1 independent source");
  assert.equal(repRow.syndication_collapsed_count, 2);
  assert.notEqual(repRow.credibility_grade, "high_credibility");

  // 5. R1-03 #2: Unverifiable origin -> conservative credibility ("unverified"), blocked from auto-publish!
  const unverifiedOrigin = await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "unv-1",
      sourceId: "bbc-sport-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.bbc.com/sport/football/articles/gossip-col",
      publishedAt: "2026-12-26T06:00:00.000Z",
      observedAt: "2026-12-26T06:01:00.000Z",
      headline: "Gossip: Sources say Defender U could leave",
      excerpt: "Unconfirmed reports claim Defender U is wanted abroad.",
      language: "en",
      category: "transfer",
      eventTopicKey: "defender-u-unverified-origin",
      players: ["Defender U"],
      clubs: ["Inter"],
      competitions: ["Serie A"],
      originUnverified: true,
      grantRef: "grant_bbc_01",
      claim: { toClub: "Inter", stage: "rumour", stance: "report" },
    },
    {
      observationId: "unv-2",
      sourceId: "guardian-football-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.theguardian.com/football/2026/dec/26/rumour-mill",
      publishedAt: "2026-12-26T06:30:00.000Z",
      observedAt: "2026-12-26T06:31:00.000Z",
      headline: "Rumour Mill: Reports suggest Defender U interest",
      excerpt: "According to reports, Inter monitor Defender U.",
      language: "en",
      category: "transfer",
      eventTopicKey: "defender-u-unverified-origin",
      players: ["Defender U"],
      clubs: ["Inter"],
      competitions: ["Serie A"],
      originUnverified: true,
      grantRef: "grant_guardian_01",
      claim: { toClub: "Inter", stage: "rumour", stance: "report" },
    },
  ]);
  assert.equal(unverifiedOrigin.recalculated[0].grade, "unverified");
  assert.equal(unverifiedOrigin.recalculated[0].articleStatus, "draft");

  // 6. R1-03 #4: Contradiction -> disputed, stops auto-publish, AND blocks direct admin approval (409)!
  const conflictRes = await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "conf-bbc",
      sourceId: "bbc-sport-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.bbc.com/sport/football/articles/conf-1",
      publishedAt: "2026-12-26T07:00:00.000Z",
      observedAt: "2026-12-26T07:01:00.000Z",
      headline: "Winger X agrees Barcelona move",
      excerpt: "BBC Sport reports agreement reached.",
      language: "en",
      category: "transfer",
      eventTopicKey: "winger-x-conflict",
      players: ["Winger X"],
      clubs: ["Barcelona"],
      competitions: ["LaLiga"],
      grantRef: "grant_bbc_01",
      claim: { toClub: "Barcelona", stage: "agreement", stance: "report" },
    },
    {
      observationId: "conf-club-deny",
      sourceId: "club-official-sites",
      providerKind: "official_website",
      canonicalUrl: "https://www.fcbarcelona.com/en/news/winger-x-denial",
      publishedAt: "2026-12-26T07:30:00.000Z",
      observedAt: "2026-12-26T07:31:00.000Z",
      headline: "FC Barcelona denies Winger X agreement",
      excerpt: "Official statement denying any deal.",
      language: "en",
      category: "transfer",
      eventTopicKey: "winger-x-conflict",
      players: ["Winger X"],
      clubs: ["Barcelona"],
      competitions: ["LaLiga"],
      grantRef: "grant_club_01",
      claim: { toClub: "Barcelona", stage: "collapsed", stance: "deny" },
    },
  ]);
  assert.equal(conflictRes.recalculated[0].grade, "disputed");
  assert.equal(conflictRes.recalculated[0].articleStatus, "draft");
  const confIntel = await app.db
    .prepare("SELECT event_id, evidence_hash FROM news_event_intelligence WHERE event_topic_key = 'winger-x-conflict'")
    .first();
  assert.equal(
    (await postAdmin({ action: "approveIntel", eventId: confIntel.event_id, evidenceHash: confIntel.evidence_hash })).status,
    409,
    "Contradictory disputed event MUST NOT be directly approvable",
  );

  // 7. News Correction updates revision & public page immediately
  await pipelineSvc.correctIntelObservation(app.db, "obs-official-k", {
    claim: { summaryFactZh: "更正：兵工廠官網確認簽下中場球員 K（五年長約）。" },
  });
  const correctedHtml = await (await app.dispatch(origin + `/transfer-news/${kArticleId}`)).text();
  assert.match(correctedHtml, /更正：兵工廠官網確認簽下中場球員 K/);

  // 8. Admin Human Review: single-source 433 event starts as draft -> Admin approves via /api/admin -> visible -> Admin withdraws observation -> 404!
  const single433 = await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "obs-433-review",
      sourceId: "433",
      providerKind: "meta",
      canonicalUrl: "https://www.instagram.com/p/review433/",
      publishedAt: "2026-12-26T08:30:00.000Z",
      observedAt: "2026-12-26T08:31:00.000Z",
      headline: "Forward M linked to Bayern",
      excerpt: "Single aggregator report.",
      language: "en",
      category: "transfer",
      eventTopicKey: "forward-m-bayern",
      players: ["Forward M"],
      clubs: ["Bayern"],
      competitions: ["Bundesliga"],
      grantRef: "grant_433_01",
      claim: { toClub: "Bayern", stage: "rumour", stance: "report", summaryFactZh: "前鋒 M 傳出與拜仁慕尼黑聯繫。" },
    },
  ]);
  assert.equal(single433.recalculated[0].articleStatus, "draft");
  const mArticleId = single433.recalculated[0].articleId;
  assert.equal((await app.dispatch(origin + `/api/news/${mArticleId}`)).status, 404);

  const mIntel = await app.db
    .prepare("SELECT event_id, evidence_hash FROM news_event_intelligence WHERE event_topic_key = 'forward-m-bayern'")
    .first();
  const reviewPageRes = await app.dispatch(origin + `/admin?intelEvent=${mIntel.event_id}`, { headers: authHeaders });
  assert.equal(reviewPageRes.status, 200);
  assert.match(await reviewPageRes.text(), /核准此多來源版本/);

  assert.equal(
    (await postAdmin({ action: "approveIntel", eventId: mIntel.event_id, evidenceHash: mIntel.evidence_hash })).status,
    303,
  );
  assert.equal((await app.dispatch(origin + `/api/news/${mArticleId}`)).status, 200);

  // Withdraw observation via Admin -> immediately hides article (404)
  assert.equal(
    (await postAdmin({ action: "withdrawIntelObs", observationId: "obs-433-review" })).status,
    303,
  );
  assert.equal((await app.dispatch(origin + `/api/news/${mArticleId}`)).status, 404);

  // 9. Credibility Downgrade on Instant Source Revocation via /api/admin:
  // Revoking `club-official-sites` downgrades Midfielder K from 官方確認 -> 高可信度 (BBC + Guardian still authorized!)
  assert.equal(
    (await postAdmin({ action: "revokeSource", sourceId: "club-official-sites" })).status,
    303,
  );
  const downgradedHtml = await (await app.dispatch(origin + `/transfer-news/${kArticleId}`)).text();
  assert.match(downgradedHtml, /高可信度/);
  assert.doesNotMatch(downgradedHtml, /arsenal\.com/);

  // 10. WORKER COLD RESTART PERSISTENCE CHECK (real disk-backed Miniflare D1!)
  await app.close();
  app = await site(multiSourceBindings(), "dist", persistDir);

  // Verify after cold restart:
  // (a) Admin sees revoked `club-official-sites`, paused Gemini quota alert, and intact disputed review queue
  const afterRestartAdmin = await (
    await app.dispatch(origin + "/api/admin", { headers: authHeaders })
  ).json();
  assert.doesNotMatch(
    JSON.stringify(afterRestartAdmin),
    /owner_token|caption_raw|private-grant|access_token/i,
  );
  const clubSourceAfter = afterRestartAdmin.sourceRegistry.find((s) => s.sourceId === "club-official-sites");
  assert.equal(clubSourceAfter.status, "revoked");
  assert.equal(clubSourceAfter.enabled, false);
  assert.equal(afterRestartAdmin.intelGeminiQuota.paused, true);
  assert.ok(afterRestartAdmin.health.alerts.some((a) => a.code === "news_intel_gemini_paused"));

  // (b) Public pages STILL consistently show Midfielder K as 高可信度 after restart
  for (const pathCheck of ["/", "/transfer-news", `/transfer-news/${kArticleId}`, "/search?q=Midfielder"]) {
    const html = await (await app.dispatch(origin + pathCheck)).text();
    assert.match(html, /高可信度/, `Expected persisted 高可信度 after restart on ${pathCheck}`);
  }

  // (c) Gemini quota pause persists after restart — new AI Search call still halts fail-closed
  const afterRestartGrounding = await postIntelIngest({
    jobs: [
      {
        sourceId: "gemini-search-grounding",
        request: { sourceId: "gemini-search-grounding", query: "After restart" },
        mockPayload: { query: "q3", observedAt: "2026-12-26T09:30:00.000Z", candidates: [] },
      },
    ],
  });
  const afterRestartCycle = await afterRestartGrounding.json();
  assert.equal(afterRestartCycle.quotaHalted, true);

  // 11. R1-03 #5: Grant Expiration immediately recalculates & hides public article on next read (no cron needed!)
  await app.db
    .prepare("UPDATE news_source_registry SET expires_at = ? WHERE source_id IN ('bbc-sport-rss', 'guardian-football-rss')")
    .bind(PAST_EXPIRY)
    .run();
  assert.equal((await app.dispatch(origin + `/api/news/${kArticleId}`)).status, 404);
  const searchAfterExpiry = await (await app.dispatch(origin + "/api/search?q=Midfielder")).json();
  assert.equal(searchAfterExpiry.counts.news, 0);
});

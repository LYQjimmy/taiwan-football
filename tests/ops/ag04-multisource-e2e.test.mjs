import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { admin, grantOperator, jwt, origin } from "../../scripts/mvp/admin-fixture.mjs";
import { localService, migrate, site } from "../../scripts/mvp/local.mjs";

const SIDECAR_TOKEN = "synthetic-intel-sidecar-token-0123456789abcdef";
const REL_NEWS_TOKEN = "synthetic-rel-news-token-0123456789abcdef012345";
const REL_NEWS_GRANT = "synthetic-rel-news-grant-0123456789abcdef012345";
const GEMINI_KEY = "synthetic-gemini-key-0000000000000000";
const FUTURE_EXPIRY = "2099-06-01T00:00:00.000Z";
const PAST_EXPIRY = "2020-01-01T00:00:00.000Z";

function multiSourceBindings(extra = {}) {
  return {
    ...admin,
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.2-news",
    MVP_NEWS_READ: "multi-source",
    MVP_MATCHES_READ: "enabled",
    MVP_MATCHES_SYNC: "off",
    MVP_NEWS_INTEL_INGEST: "enabled",
    NEWS_SIDECAR_TOKEN: SIDECAR_TOKEN,
    REL_NEWS_SYNC: "433",
    REL_NEWS_UNTIL: FUTURE_EXPIRY,
    REL_NEWS_TOKEN,
    REL_NEWS_GRANT,
    REL_META_PERMISSION: "business-discovery-433",
    META_PAGE_ACCESS_TOKEN: "synthetic-meta-token",
    META_IG_BUSINESS_ACCOUNT_ID: "1234567890",
    META_GRAPH_API_VERSION: "v21.0",
    REL_GEMINI_FREE: "confirmed",
    REL_GEMINI_DAY_LIMIT: "4",
    REL_GEMINI_RPM: "4",
    GEMINI_SEARCH_GROUNDING_ENABLED: "true",
    GEMINI_SEARCH_PRICING_CONFIRMED: "true",
    GEMINI_SEARCH_QUOTA_CONFIRMED: "true",
    GEMINI_SEARCH_TERMS_CONFIRMED: "true",
    GEMINI_SEARCH_MODEL: "gemini-2.5-flash",
    GEMINI_SEARCH_DAILY_CAP: "4",
    GEMINI_API_KEY: GEMINI_KEY,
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

test("AG-04-R2: real HTTP adapters (Gemini Grounding, RSS 2.0, Atom, Official Club HTML), prod entry isolation, collision-free IDs, scope isolation, shared Gemini quota, and restart recovery", async (t) => {
  const persistDir = await mkdtemp(path.resolve(".test-results", "intel-r2-e2e-"));
  const pipelineSvc = await localService("lib/news/intelligence/pipeline.server.ts");

  // Dynamic mock HTTP responder intercepted at Miniflare outbound boundary (ZERO real external calls!)
  let bbcRssVersion = 1;
  let geminiMode = "ok";
  const outboundCalls = [];

  const mockOutbound = async (request) => {
    const url = new URL(request.url);
    outboundCalls.push({ method: request.method, url: request.url, hasKeyHeader: Boolean(request.headers.get("x-goog-api-key")) });

    // 1. Official Gemini Google Search Grounding REST endpoint
    if (url.hostname === "generativelanguage.googleapis.com") {
      assert.equal(request.method, "POST");
      assert.equal(request.headers.get("x-goog-api-key"), GEMINI_KEY, "API key must be in x-goog-api-key header, never query string");
      assert.equal(url.search, "", "API key must never appear in query string");
      const reqBody = await request.json();
      assert.deepEqual(reqBody.tools, [{ google_search: {} }], "Must send official google_search tool");

      if (geminiMode === "429") {
        return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      }

      const groundingResponse = {
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                {
                  text: JSON.stringify({
                    candidates: [
                      {
                        eventTopicKey: "midfielder-k-arsenal",
                        category: "transfer",
                        headline: "Arsenal target Midfielder K",
                        excerpt: "AI_SEARCH_INTERNAL_TEXT_NEVER_PUBLIC",
                        citedUri: "https://www.bbc.com/sport/football/articles/midfielder-k",
                        originSourceId: "bbc-sport-rss",
                        players: ["Midfielder K"],
                        clubs: ["Arsenal"],
                        competitions: ["Premier League"],
                        stage: "official", // AI attempting to self-certify official MUST be downgraded!
                        stance: "confirm",
                        summaryFactZh: "AI_SEARCH_SUMMARY_MUST_NEVER_LEAK",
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
                      {
                        eventTopicKey: "fabricated-event",
                        category: "transfer",
                        headline: "Fabricated URL not in groundingChunks",
                        excerpt: "Hallucination",
                        citedUri: "https://www.arsenal.com/news/hallucinated-fake",
                        players: ["Fake"],
                        clubs: ["Arsenal"],
                        competitions: ["Premier League"],
                        stage: "official",
                        stance: "confirm",
                      },
                      {
                        eventTopicKey: "romano-smuggle",
                        category: "transfer",
                        headline: "Via Fabrizio Romano",
                        excerpt: "Prohibited",
                        citedUri: "https://www.instagram.com/fabriziorom/p/forbidden",
                        players: ["Blocked"],
                        clubs: ["Arsenal"],
                        competitions: ["Premier League"],
                        stage: "agreement",
                        stance: "report",
                      },
                    ],
                  }),
                },
              ],
            },
            groundingMetadata: {
              webSearchQueries: ["Arsenal Midfielder K transfer"],
              groundingChunks: [
                { web: { uri: "https://www.bbc.com/sport/football/articles/midfielder-k", title: "BBC Sport" } },
                { web: { uri: "https://www.bbc.com/sport/football/articles/ai-only-rumor", title: "BBC Sport" } },
              ],
            },
          },
        ],
      };
      return new Response(JSON.stringify(groundingResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    // 2. BBC Sport RSS 2.0 (day 1, day 2 different item at index 0, correction, redirect, XXE)
    if (url.hostname === "www.bbc.com" && url.pathname === "/sport/football/rss.xml") {
      if (bbcRssVersion === 1) {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
            <item>
              <guid>bbc-guid-midfielder-k</guid>
              <title>Arsenal in talks for Midfielder K</title>
              <link>https://www.bbc.com/sport/football/articles/midfielder-k</link>
              <pubDate>Sat, 26 Dec 2026 07:30:00 GMT</pubDate>
              <description>BBC Sport reports Arsenal opened formal talks for Midfielder K.</description>
            </item>
            <item>
              <guid>bbc-guid-day1-story2</guid>
              <title>Chelsea bid for Defender Z</title>
              <link>https://www.bbc.com/sport/football/articles/defender-z</link>
              <pubDate>Sat, 26 Dec 2026 07:45:00 GMT</pubDate>
              <description>BBC Sport reports Chelsea submitted a bid for Defender Z.</description>
            </item>
          </channel></rss>`,
          { status: 200, headers: { "content-type": "application/rss+xml" } },
        );
      }
      if (bbcRssVersion === 2) {
        // Day 2: brand new story at position 0 + updated headline/description for midfielder-k (correction)
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
            <item>
              <guid>bbc-guid-day2-new-story</guid>
              <title>Liverpool agree deal for Winger N</title>
              <link>https://www.bbc.com/sport/football/articles/winger-n-day2</link>
              <pubDate>Sun, 27 Dec 2026 08:00:00 GMT</pubDate>
              <description>Brand new Day 2 story at index 0 must NOT collide with Day 1 item 0.</description>
            </item>
            <item>
              <guid>bbc-guid-midfielder-k</guid>
              <title>Arsenal reach agreement for Midfielder K (Updated)</title>
              <link>https://www.bbc.com/sport/football/articles/midfielder-k</link>
              <pubDate>Sat, 26 Dec 2026 07:30:00 GMT</pubDate>
              <description>Updated correction: BBC Sport confirms Arsenal agreed terms for Midfielder K.</description>
            </item>
            <item>
              <guid>bbc-guid-day1-story2</guid>
              <title>Chelsea bid for Defender Z</title>
              <link>https://www.bbc.com/sport/football/articles/defender-z</link>
              <pubDate>Sat, 26 Dec 2026 07:45:00 GMT</pubDate>
              <description>Re-fetched withdrawn story must NEVER be resurrected.</description>
            </item>
          </channel></rss>`,
          { status: 200, headers: { "content-type": "application/rss+xml" } },
        );
      }
    }

    if (url.hostname === "www.bbc.com" && url.pathname === "/sport/football/xxe.xml") {
      return new Response(
        `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&xxe;</title><link>https://www.bbc.com/sport/1</link></item></channel></rss>`,
        { status: 200, headers: { "content-type": "application/xml" } },
      );
    }

    if (url.hostname === "www.bbc.com" && url.pathname === "/sport/football/redirect.xml") {
      return new Response(null, { status: 302, headers: { location: "https://evil.invalid/ssrf" } });
    }

    // 3. The Guardian Atom 1.0 feed
    if (url.hostname === "www.theguardian.com" && url.pathname === "/football/rss") {
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <id>guardian-atom-midfielder-k</id>
            <title>Arsenal reach agreement for Midfielder K</title>
            <link href="https://www.theguardian.com/football/2026/dec/26/midfielder-k-arsenal" />
            <published>2026-12-26T08:15:00.000Z</published>
            <summary>The Guardian understands Arsenal agreed terms for Midfielder K.</summary>
          </entry>
        </feed>`,
        { status: 200, headers: { "content-type": "application/atom+xml" } },
      );
    }

    // 4. Club Official Website HTML with JSON-LD NewsArticle
    if (url.hostname === "www.arsenal.com" && url.pathname === "/news/midfielder-k-signs") {
      return new Response(
        `<!doctype html><html><head>
          <title>Midfielder K signs for Arsenal | Arsenal.com</title>
          <script type="application/ld+json">${JSON.stringify({
            "@context": "https://schema.org",
            "@type": "NewsArticle",
            headline: "Midfielder K signs for Arsenal",
            description: "Arsenal Football Club officially announces the signing of Midfielder K.",
            datePublished: "2026-12-26T09:00:00.000Z",
            url: "https://www.arsenal.com/news/midfielder-k-signs",
          })}</script>
        </head><body><h1>Midfielder K signs for Arsenal</h1></body></html>`,
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }

    return new Response("Not Found", { status: 404 });
  };

  let app = await site(multiSourceBindings(), "dist", persistDir, mockOutbound);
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

  // Provision valid 433 D1 grants so we can verify shared Gemini pause/quota interaction with legacy /api/internal/news-433
  for (const purpose of ["grant", "access", "model"]) {
    await app.db
      .prepare(
        "INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?)",
      )
      .bind(`news-${purpose}:433`, REL_NEWS_GRANT, FUTURE_EXPIRY)
      .run();
  }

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

  // =========================================================================
  // ADVERSARIAL TEST 1 (Item 2): Production entry rejects ALL test overrides & bad tokens
  // =========================================================================
  assert.equal((await postIntelIngest({ jobs: [] }, "wrong-token")).status, 404);
  for (const forbiddenBody of [
    { jobs: [], nowMs: 1700000000000 },
    { jobs: [{ sourceId: "bbc-sport-rss", request: { sourceId: "bbc-sport-rss" }, mockPayload: "<rss/>" }] },
    { jobs: [{ sourceId: "gemini-search-grounding", request: { sourceId: "gemini-search-grounding" }, simulateGemini429: true }] },
    { jobs: [], allowMockPayload: true },
  ]) {
    const r = await postIntelIngest(forbiddenBody);
    assert.equal(r.status, 400, `Forbidden test override must be rejected with 400: ${JSON.stringify(forbiddenBody)}`);
    const body = await r.json();
    assert.equal(body.error, "test_overrides_forbidden_in_production");
  }

  // Activate candidate sources in D1 (Romano remains permanently prohibited!)
  const defaults = await pipelineSvc.listPersistedSources(app.db);
  const byId = new Map(defaults.map((s) => [s.sourceId, s]));
  await assert.rejects(
    () => activateSource(pipelineSvc, app.db, byId.get("fabriziorom"), "full_syndication", "attempt_romano_01"),
    /source_prohibited/,
  );
  await activateSource(pipelineSvc, app.db, byId.get("bbc-sport-rss"), "summary_with_attribution", "grant_bbc_01");
  await activateSource(pipelineSvc, app.db, byId.get("guardian-football-rss"), "summary_with_attribution", "grant_guardian_01");
  await activateSource(pipelineSvc, app.db, byId.get("club-official-sites"), "summary_with_attribution", "grant_club_01");
  await activateSource(pipelineSvc, app.db, byId.get("433"), "summary_with_attribution", "grant_433_01");
  await activateSource(pipelineSvc, app.db, byId.get("gemini-search-grounding"), "metadata_only", "grant_grounding_01");

  // =========================================================================
  // ADVERSARIAL TEST 2 (Item 1): SSRF / Redirect / XXE protection on real HTTP adapters
  // =========================================================================
  const beforeSecCalls = outboundCalls.length;
  const ssrfRes = await (
    await postIntelIngest({
      jobs: [
        { sourceId: "bbc-sport-rss", request: { sourceId: "bbc-sport-rss", feedUrl: "https://evil.invalid/rss.xml" } },
        { sourceId: "bbc-sport-rss", request: { sourceId: "bbc-sport-rss", feedUrl: "http://127.0.0.1/internal" } },
        { sourceId: "club-official-sites", request: { sourceId: "club-official-sites", pageUrls: ["https://evil.invalid/fake-official"] } },
      ],
    })
  ).json();
  assert.equal(outboundCalls.length, beforeSecCalls, "Disallowed/SSRF URLs must be blocked BEFORE fetch()");
  assert.ok(ssrfRes.providerResults.every((r) => !r.ok));

  const xxeAndRedirectRes = await (
    await postIntelIngest({
      jobs: [
        { sourceId: "bbc-sport-rss", request: { sourceId: "bbc-sport-rss", feedUrl: "https://www.bbc.com/sport/football/xxe.xml" } },
        { sourceId: "bbc-sport-rss", request: { sourceId: "bbc-sport-rss", feedUrl: "https://www.bbc.com/sport/football/redirect.xml" } },
      ],
    })
  ).json();
  assert.equal(xxeAndRedirectRes.providerResults[0].error, "rss_xxe_rejected");
  assert.equal(xxeAndRedirectRes.providerResults[1].error, "provider_network_or_redirect");

  // =========================================================================
  // TEST 3 (Items 1, 3, 4): Real HTTP Gemini Grounding + BBC RSS 2.0 + Guardian Atom + Arsenal Official HTML
  // =========================================================================
  const cycle1Res = await postIntelIngest({
    jobs: [
      {
        sourceId: "gemini-search-grounding",
        request: { sourceId: "gemini-search-grounding", query: "Arsenal Midfielder K transfer" },
      },
      {
        sourceId: "bbc-sport-rss",
        request: {
          sourceId: "bbc-sport-rss",
          feedUrl: "https://www.bbc.com/sport/football/rss.xml",
          players: ["Midfielder K"],
          clubs: ["Arsenal"],
          competitions: ["Premier League"],
        },
      },
    ],
  });
  assert.equal(cycle1Res.status, 200);
  const cycle1 = await cycle1Res.json();
  assert.equal(cycle1.ok, true);
  assert.equal(cycle1.quotaHalted, false);
  // Gemini Grounding accepted ONLY the 2 grounded non-Romano items (rejected fabricated-event & romano-smuggle!)
  assert.equal(cycle1.providerResults[0].discovered, 2);
  // BBC RSS discovered both Day 1 items with distinct collision-free SHA-256 IDs
  assert.equal(cycle1.providerResults[1].discovered, 2);

  // Item 4 check: AI Search ONLY event stays blocked; AND AI Search text NEVER leaks into public Midfielder K page!
  const aiOnlyRecalc = cycle1.recalculated.find((r) => r.topicKey === "ai-search-only-event");
  assert.notEqual(aiOnlyRecalc.articleStatus, "published");
  const kRecalc = cycle1.recalculated.find((r) => r.topicKey === "midfielder-k");
  assert.ok(kRecalc && kRecalc.articleId);
  assert.equal(kRecalc.articleStatus, "published");
  assert.equal(kRecalc.grade, "credible");
  const kHtml1 = await (await app.dispatch(origin + `/transfer-news/${kRecalc.articleId}`)).text();
  assert.doesNotMatch(kHtml1, /AI_SEARCH_INTERNAL_TEXT_NEVER_PUBLIC|AI_SEARCH_SUMMARY_MUST_NEVER_LEAK|gemini-search-grounding/);

  // Verify Guardian Atom + Arsenal Official Club HTML upgrade Midfielder K -> 高可信度 -> 官方確認
  const cycleOfficialRes = await (
    await postIntelIngest({
      jobs: [
        {
          sourceId: "guardian-football-rss",
          request: {
            sourceId: "guardian-football-rss",
            feedUrl: "https://www.theguardian.com/football/rss",
            eventTopicKey: "midfielder-k",
            players: ["Midfielder K"],
            clubs: ["Arsenal"],
            competitions: ["Premier League"],
          },
        },
        {
          sourceId: "club-official-sites",
          request: {
            sourceId: "club-official-sites",
            pageUrls: ["https://www.arsenal.com/news/midfielder-k-signs"],
            eventTopicKey: "midfielder-k",
            players: ["Midfielder K"],
            clubs: ["Arsenal"],
            competitions: ["Premier League"],
          },
        },
      ],
    })
  ).json();
  assert.equal(cycleOfficialRes.recalculated[0].grade, "official_confirmed");
  const officialHtml = await (await app.dispatch(origin + `/transfer-news/${kRecalc.articleId}`)).text();
  assert.match(officialHtml, /官方確認/);
  assert.match(officialHtml, /arsenal\.com/);

  // =========================================================================
  // TEST 4 (Item 3): Collision-Free observationId across days, corrections & STICKY withdrawal!
  // =========================================================================
  const day1ObsRows = (
    await app.db
      .prepare("SELECT observation_id, event_topic_key, revision_number FROM news_intel_observations WHERE source_id = 'bbc-sport-rss' ORDER BY observation_id")
      .all()
  ).results;
  assert.equal(day1ObsRows.length, 2);
  assert.notEqual(day1ObsRows[0].observation_id, day1ObsRows[1].observation_id);
  const kBbcObs = day1ObsRows.find((r) => r.event_topic_key === "midfielder-k");
  const zBbcObs = day1ObsRows.find((r) => r.event_topic_key === "defender-z");
  assert.ok(kBbcObs && zBbcObs);

  // Admin withdraws Defender Z observation -> immediately 404
  const zArticle = await app.db
    .prepare("SELECT a.article_id FROM news_articles a JOIN news_event_intelligence ei USING(event_id) WHERE ei.event_topic_key = 'defender-z'")
    .first();
  assert.equal((await postAdmin({ action: "withdrawIntelObs", observationId: zBbcObs.observation_id })).status, 303);
  assert.equal((await app.dispatch(origin + `/api/news/${zArticle.article_id}`)).status, 404);

  // Day 2 RSS re-fetch: brand-new story at index 0 + updated Midfielder K + still-listed Defender Z
  bbcRssVersion = 2;
  const day2Res = await (
    await postIntelIngest({
      jobs: [
        {
          sourceId: "bbc-sport-rss",
          request: { sourceId: "bbc-sport-rss", feedUrl: "https://www.bbc.com/sport/football/rss.xml" },
        },
      ],
    })
  ).json();
  assert.equal(day2Res.providerResults[0].discovered, 3);

  const day2ObsRows = (
    await app.db
      .prepare("SELECT observation_id, event_topic_key, revision_number, withdrawn_at FROM news_intel_observations WHERE source_id = 'bbc-sport-rss'")
      .all()
  ).results;
  assert.equal(day2ObsRows.length, 3, "Day 2 item 0 must get a brand new observationId without overwriting Day 1 items");
  const kAfterDay2 = day2ObsRows.find((r) => r.observation_id === kBbcObs.observation_id);
  const zAfterDay2 = day2ObsRows.find((r) => r.observation_id === zBbcObs.observation_id);
  assert.equal(kAfterDay2.revision_number, 2, "Updated headline/description increments revision_number cleanly");
  assert.ok(zAfterDay2.withdrawn_at, "Re-fetching RSS feed MUST NOT resurrect withdrawn observation");
  assert.equal((await app.dispatch(origin + `/api/news/${zArticle.article_id}`)).status, 404);

  // =========================================================================
  // TEST 5 (Item 4): Strict Authorization Scope Isolation (`metadata_only` vs public)
  // =========================================================================
  // Downgrade BBC to `metadata_only` temporarily and ingest a mixed event (433 public + BBC metadata_only)
  await activateSource(pipelineSvc, app.db, byId.get("bbc-sport-rss"), "metadata_only", "grant_bbc_meta_01");
  const scopeTest = await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "scope-433-pub",
      sourceId: "433",
      providerKind: "meta",
      canonicalUrl: "https://www.instagram.com/p/scope433/",
      publishedAt: "2026-12-26T08:00:00.000Z",
      observedAt: "2026-12-26T08:01:00.000Z",
      headline: "Forward S linked to Milan",
      excerpt: "Public 433 rumour.",
      language: "en",
      category: "transfer",
      eventTopicKey: "forward-s-scope-isolation",
      players: ["Forward S"],
      clubs: ["AC Milan"],
      competitions: ["Serie A"],
      grantRef: "grant_433_01",
      claim: { toClub: "AC Milan", stage: "rumour", stance: "report", summaryFactZh: "前鋒 S 傳出與 AC 米蘭聯繫。" },
    },
    {
      observationId: "scope-bbc-meta-only",
      sourceId: "bbc-sport-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.bbc.com/sport/football/articles/meta-only-secret",
      publishedAt: "2026-12-26T08:05:00.000Z",
      observedAt: "2026-12-26T08:06:00.000Z",
      headline: "BBC metadata-only headline",
      excerpt: "METADATA_ONLY_EXCERPT_DO_NOT_LEAK",
      language: "en",
      category: "transfer",
      eventTopicKey: "forward-s-scope-isolation",
      players: ["Forward S"],
      clubs: ["AC Milan"],
      competitions: ["Serie A"],
      grantRef: "grant_bbc_meta_01",
      claim: { toClub: "AC Milan", stage: "agreement", stance: "report", summaryFactZh: "METADATA_ONLY_SUMMARY_DO_NOT_LEAK" },
    },
  ]);
  // BBC is metadata_only so it MUST NOT upgrade 433 to `credible` (must remain `unverified` + draft!)
  assert.equal(scopeTest.recalculated[0].grade, "unverified");
  assert.equal(scopeTest.recalculated[0].articleStatus, "draft");
  const scopeIntelRow = await app.db
    .prepare("SELECT original_sources_json, timeline_json, event_id, evidence_hash FROM news_event_intelligence WHERE event_topic_key = 'forward-s-scope-isolation'")
    .first();
  assert.doesNotMatch(scopeIntelRow.original_sources_json, /meta-only-secret|bbc-sport-rss/);
  assert.doesNotMatch(scopeIntelRow.timeline_json, /meta-only-secret|bbc-sport-rss/);
  // Even after admin approves the 433 draft, metadata_only content MUST NOT appear on the public page!
  assert.equal(
    (await postAdmin({ action: "approveIntel", eventId: scopeIntelRow.event_id, evidenceHash: scopeIntelRow.evidence_hash })).status,
    303,
  );
  const scopePubHtml = await (await app.dispatch(origin + `/transfer-news/${scopeTest.recalculated[0].articleId}`)).text();
  assert.doesNotMatch(scopePubHtml, /METADATA_ONLY_EXCERPT_DO_NOT_LEAK|METADATA_ONLY_SUMMARY_DO_NOT_LEAK|meta-only-secret/);

  // Restore BBC public grant for remaining tests
  await activateSource(pipelineSvc, app.db, byId.get("bbc-sport-rss"), "summary_with_attribution", "grant_bbc_01");

  // =========================================================================
  // TEST 6 (Item 5): Unified Shared Gemini Quota & Fault Halt across BOTH `news-intel` AND `rel-433`
  // =========================================================================
  // 6a. Previous 1 Gemini Grounding call is reflected in BOTH `geminiQuota.usedToday` (rel-433) and `intelGeminiQuota.used`!
  const adminSnapBefore = await (await app.dispatch(origin + "/api/admin", { headers: authHeaders })).json();
  assert.equal(adminSnapBefore.geminiQuota.usedToday, 1);
  assert.equal(adminSnapBefore.intelGeminiQuota.used, 1);

  // 6b. Triggering `pause433` via Admin IMMEDIATELY halts `news-intel` Gemini Grounding (0 outbound Gemini calls!)
  assert.equal((await postAdmin({ action: "pause433" })).status, 303);
  const geminiCallsBeforeRelPause = outboundCalls.filter((c) => c.url.includes("generativelanguage")).length;
  const haltedByRelPause = await (
    await postIntelIngest({
      jobs: [{ sourceId: "gemini-search-grounding", request: { sourceId: "gemini-search-grounding", query: "blocked by rel433 pause" } }],
    })
  ).json();
  assert.equal(haltedByRelPause.quotaHalted, true);
  assert.match(haltedByRelPause.providerResults[0].error, /^paused:/);
  assert.equal(
    outboundCalls.filter((c) => c.url.includes("generativelanguage")).length,
    geminiCallsBeforeRelPause,
    "Active rel433:pause must stop news-intel BEFORE calling Gemini",
  );

  // Resume rel433:pause so we can test the reverse direction: real HTTP 429 in news-intel halts BOTH news-intel AND rel-433!
  assert.equal((await postAdmin({ action: "resume433" })).status, 303);
  geminiMode = "429";
  const hit429 = await (
    await postIntelIngest({
      jobs: [{ sourceId: "gemini-search-grounding", request: { sourceId: "gemini-search-grounding", query: "trigger real 429" } }],
    })
  ).json();
  assert.equal(hit429.quotaHalted, true);
  assert.equal(hit429.providerResults[0].error, "model_quota_429");
  assert.equal(hit429.providerResults[0].httpStatus, 429);

  // Legacy /api/internal/news-433 MUST now refuse fail-closed (403) because shared `news-intel:pause` is active!
  const currentSlot = String(Math.floor(Date.now() / 3600000) * 3600000);
  const relBlockedRes = await app.dispatch("https://news-internal.invalid/api/internal/news-433", {
    method: "POST",
    headers: {
      authorization: `Bearer ${REL_NEWS_TOKEN}`,
      "x-news-slot": currentSlot,
      "content-length": "0",
    },
  });
  assert.equal(relBlockedRes.status, 403, "news-intel 429 pause MUST also halt legacy /api/internal/news-433");

  // =========================================================================
  // TEST 7 (R1-02 / R1-03 #5): Worker Cold Restart Persistence & Live Grant Expiry
  // =========================================================================
  await app.close();
  app = await site(multiSourceBindings(), "dist", persistDir, mockOutbound);

  const afterRestartAdmin = await (await app.dispatch(origin + "/api/admin", { headers: authHeaders })).json();
  assert.equal(afterRestartAdmin.geminiQuota.paused, true);
  assert.equal(afterRestartAdmin.intelGeminiQuota.paused, true);
  assert.equal(afterRestartAdmin.intelGeminiQuota.pauseReason, "model_quota_429");

  // Official Midfielder K remains 官方確認 identically across public pages after cold restart
  for (const p of ["/", "/transfer-news", `/transfer-news/${kRecalc.articleId}`, "/search?q=Midfielder"]) {
    const html = await (await app.dispatch(origin + p)).text();
    assert.match(html, /官方確認/, `Expected persisted 官方確認 after restart on ${p}`);
  }

  // Expiring all supporting sources immediately hides Midfielder K on next read (no cron needed!)
  await app.db
    .prepare("UPDATE news_source_registry SET expires_at = ? WHERE source_id IN ('club-official-sites','bbc-sport-rss','guardian-football-rss')")
    .bind(PAST_EXPIRY)
    .run();
  assert.equal((await app.dispatch(origin + `/api/news/${kRecalc.articleId}`)).status, 404);
  const searchExpired = await (await app.dispatch(origin + "/api/search?q=Midfielder")).json();
  assert.equal(searchExpired.counts.news, 0);
});

test("AG-04-R2/R1-03: 3-outlets-same-reporter collapse, unverified-origin conservatism, contradiction 409 block, and instant source revocation downgrade", async (t) => {
  const pipelineSvc = await localService("lib/news/intelligence/pipeline.server.ts");
  const app = await site(multiSourceBindings());
  t.after(() => app.close());

  await migrate(app.db);
  await grantOperator(app.db);
  await pipelineSvc.ensureSourceRegistrySeeded(app.db);

  const defaults = await pipelineSvc.listPersistedSources(app.db);
  const byId = new Map(defaults.map((s) => [s.sourceId, s]));
  await activateSource(pipelineSvc, app.db, byId.get("bbc-sport-rss"), "summary_with_attribution", "grant_bbc_01");
  await activateSource(pipelineSvc, app.db, byId.get("guardian-football-rss"), "summary_with_attribution", "grant_guardian_01");
  await activateSource(pipelineSvc, app.db, byId.get("club-official-sites"), "summary_with_attribution", "grant_club_01");
  await activateSource(pipelineSvc, app.db, byId.get("433"), "summary_with_attribution", "grant_433_01");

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

  // 1. Three distinct outlets citing the same reporter = 1 independent source
  await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "rep-bbc",
      sourceId: "bbc-sport-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.bbc.com/sport/football/articles/rep-1",
      publishedAt: "2026-12-26T06:00:00.000Z",
      observedAt: "2026-12-26T06:01:00.000Z",
      headline: "Striker R linked to Liverpool per journalist David Ornstein",
      excerpt: "Citing journalist David Ornstein.",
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
      excerpt: "According to journalist David Ornstein.",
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
      headline: "Striker R via reporter David Ornstein",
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
  assert.equal(repRow.independent_source_count, 1);
  assert.equal(repRow.syndication_collapsed_count, 2);
  assert.notEqual(repRow.credibility_grade, "high_credibility");

  // 2. Unverifiable origin stays conservative (`unverified` + `draft`)
  const unv = await pipelineSvc.ingestMultiSourceObservations(app.db, [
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
  ]);
  assert.equal(unv.recalculated[0].grade, "unverified");
  assert.equal(unv.recalculated[0].articleStatus, "draft");

  // 3. Contradiction (even when denial comes from a `metadata_only` official source!) forces `disputed` & blocks direct approval (409)
  await activateSource(pipelineSvc, app.db, byId.get("club-official-sites"), "metadata_only", "grant_club_meta_01");
  const conflictRes = await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "conf-bbc",
      sourceId: "bbc-sport-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.bbc.com/sport/football/articles/conf-1",
      publishedAt: "2026-12-26T07:00:00.000Z",
      observedAt: "2026-12-26T07:01:00.000Z",
      headline: "Winger X agrees Barcelona move",
      excerpt: "BBC Sport reports agreement.",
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
      grantRef: "grant_club_meta_01",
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
  );

  // 4. Instant revocation via `/api/admin` downgrades 官方確認 -> 高可信度 & strips revoked URL
  await activateSource(pipelineSvc, app.db, byId.get("club-official-sites"), "summary_with_attribution", "grant_club_pub_01");
  const multiEv = await pipelineSvc.ingestMultiSourceObservations(app.db, [
    {
      observationId: "rev-bbc",
      sourceId: "bbc-sport-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.bbc.com/sport/football/articles/rev-1",
      publishedAt: "2026-12-26T05:00:00.000Z",
      observedAt: "2026-12-26T05:01:00.000Z",
      headline: "Midfielder V signs for Arsenal",
      excerpt: "BBC Sport report.",
      language: "en",
      category: "transfer",
      eventTopicKey: "midfielder-v-revoke",
      players: ["Midfielder V"],
      clubs: ["Arsenal"],
      competitions: ["Premier League"],
      grantRef: "grant_bbc_01",
      claim: { toClub: "Arsenal", stage: "agreement", stance: "report" },
    },
    {
      observationId: "rev-guardian",
      sourceId: "guardian-football-rss",
      providerKind: "rss",
      canonicalUrl: "https://www.theguardian.com/football/2026/dec/26/rev-2",
      publishedAt: "2026-12-26T05:30:00.000Z",
      observedAt: "2026-12-26T05:31:00.000Z",
      headline: "Arsenal complete Midfielder V deal",
      excerpt: "Guardian report.",
      language: "en",
      category: "transfer",
      eventTopicKey: "midfielder-v-revoke",
      players: ["Midfielder V"],
      clubs: ["Arsenal"],
      competitions: ["Premier League"],
      grantRef: "grant_guardian_01",
      claim: { toClub: "Arsenal", stage: "agreement", stance: "report" },
    },
    {
      observationId: "rev-official",
      sourceId: "club-official-sites",
      providerKind: "official_website",
      canonicalUrl: "https://www.arsenal.com/news/midfielder-v-official",
      publishedAt: "2026-12-26T06:00:00.000Z",
      observedAt: "2026-12-26T06:01:00.000Z",
      headline: "Midfielder V officially joins Arsenal",
      excerpt: "Official club statement.",
      language: "en",
      category: "transfer",
      eventTopicKey: "midfielder-v-revoke",
      players: ["Midfielder V"],
      clubs: ["Arsenal"],
      competitions: ["Premier League"],
      grantRef: "grant_club_pub_01",
      claim: { toClub: "Arsenal", stage: "official", stance: "confirm" },
    },
  ]);
  const vArticleId = multiEv.recalculated[0].articleId;
  assert.match(await (await app.dispatch(origin + `/transfer-news/${vArticleId}`)).text(), /官方確認/);
  assert.equal((await postAdmin({ action: "revokeSource", sourceId: "club-official-sites" })).status, 303);
  const afterRevHtml = await (await app.dispatch(origin + `/transfer-news/${vArticleId}`)).text();
  assert.match(afterRevHtml, /高可信度/);
  assert.doesNotMatch(afterRevHtml, /arsenal\.com/);
});

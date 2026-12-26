import { importWorker } from "./import-worker.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const productionUrl =
  "https://football-competition-guide-tw.jimmy484002.chatgpt.site";
const mode = process.env.SEO_TEST_MODE ?? "production";
const workerUrl = new URL("../dist/server/index.js", import.meta.url);
workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
const { default: worker } = await importWorker(workerUrl.href);

async function fetchPath(pathname) {
  return worker.fetch(
    new Request(`${productionUrl}${pathname}`, {
      headers: { accept: "text/html,application/xml,text/plain" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

function elementAttributes(html, elementName) {
  const tags = html.match(new RegExp(`<${elementName}\\b[^>]*>`, "gi")) ?? [];

  return tags.map((tag) => {
    const attributes = {};
    const pattern = /([\w:-]+)=["']([^"']*)["']/g;
    let match;

    while ((match = pattern.exec(tag))) {
      attributes[match[1].toLowerCase()] = match[2];
    }

    return attributes;
  });
}

function metaContent(html, key, value) {
  const metadata = elementAttributes(html, "meta").find(
    (attributes) => attributes[key] === value,
  );

  return metadata?.content ?? null;
}

function canonicalUrl(html) {
  const canonical = elementAttributes(html, "link").find(
    (attributes) => attributes.rel === "canonical",
  );

  return canonical?.href ?? null;
}

function documentTitle(html) {
  return html.match(/<title>([^<]+)<\/title>/i)?.[1] ?? null;
}

function jsonLdGraphs(html) {
  return [
    ...html.matchAll(
      /<script(?=[^>]*type=["']application\/ld\+json["'])[^>]*>([\s\S]*?)<\/script>/gi,
    ),
  ].map((match) => JSON.parse(match[1]));
}

function schemaTypes(documents) {
  return documents.flatMap((document) => {
    const nodes = Array.isArray(document?.["@graph"])
      ? document["@graph"]
      : [document];

    return nodes.flatMap((node) => {
      const value = node?.["@type"];
      return Array.isArray(value) ? value : value ? [value] : [];
    });
  });
}

test(
  "production pages expose unique metadata, canonical URLs, and server HTML",
  { skip: mode !== "production" },
  async () => {
    const [homeResponse, leaguesResponse] = await Promise.all([
      fetchPath("/"),
      fetchPath("/leagues"),
    ]);

    assert.equal(homeResponse.status, 200);
    assert.equal(leaguesResponse.status, 200);

    const [home, leagues] = await Promise.all([
      homeResponse.text(),
      leaguesResponse.text(),
    ]);

    assert.match(home, /<html lang="zh-Hant-TW">/);
    assert.equal(documentTitle(home), "職業足球賽制介紹｜FOOTBALL 101");
    assert.equal(
      documentTitle(leagues),
      "歐洲五大聯賽介紹｜FOOTBALL 101",
    );
    assert.notEqual(documentTitle(home), documentTitle(leagues));

    assert.equal(
      metaContent(home, "name", "description"),
      "以繁體中文介紹職業足球的聯賽、盃賽、歐洲賽事、積分與晉級規則，協助新球迷快速理解足球賽制。",
    );
    assert.equal(
      metaContent(leagues, "name", "description"),
      "認識英超、西甲、德甲、義甲與法甲的聯賽特色，以及各聯賽具代表性的足球俱樂部與球星。",
    );

    assert.equal(canonicalUrl(home), `${productionUrl}/`);
    assert.equal(canonicalUrl(leagues), `${productionUrl}/leagues`);
    assert.match(metaContent(home, "name", "robots") ?? "", /index/i);
    assert.match(metaContent(home, "name", "robots") ?? "", /follow/i);
    assert.match(metaContent(leagues, "name", "robots") ?? "", /index/i);
    assert.equal(
      metaContent(home, "name", "google-site-verification"),
      "arfLr26sXfT41sYNU1FdqoBIzWJoTW51WZ2cPBgMY-A",
    );

    assert.equal(
      metaContent(home, "property", "og:url"),
      `${productionUrl}/`,
    );
    assert.equal(
      metaContent(leagues, "property", "og:url"),
      `${productionUrl}/leagues`,
    );
    assert.equal(metaContent(home, "property", "og:locale"), "zh_TW");
    assert.equal(metaContent(leagues, "property", "og:locale"), "zh_TW");
    assert.equal(
      metaContent(home, "name", "twitter:card"),
      "summary_large_image",
    );
    assert.equal(
      metaContent(leagues, "name", "twitter:card"),
      "summary_large_image",
    );

    assert.equal((home.match(/<h1\b/gi) ?? []).length, 1);
    assert.equal((leagues.match(/<h1\b/gi) ?? []).length, 1);
    assert.match(home, /歐洲五大聯賽是全世界最受矚目的五個聯賽/);
    assert.match(leagues, /英超全名為「英格蘭足球超級聯賽」/);
    assert.match(home, /<a[^>]*href="\/leagues"/i);
    assert.match(leagues, /<a[^>]*href="\/"/i);
    assert.match(home, /新球迷入坑指南/);
    assert.match(home, /<a[^>]*href="\/matches"/i);
    assert.match(home, /<a[^>]*href="\/transfer-news"/i);
    assert.match(home, /<a[^>]*href="\/about"/i);

    const matchesIndex = home.indexOf('href="/matches"');
    const newsIndex = home.indexOf('href="/transfer-news"');
    const guideIndex = home.indexOf("新球迷入坑指南");
    const aboutIndex = home.indexOf('href="/about"');
    assert.ok(matchesIndex < newsIndex);
    assert.ok(newsIndex < guideIndex);
    assert.ok(guideIndex < aboutIndex);
  },
);

test(
  "production structured data matches the visible page types",
  { skip: mode !== "production" },
  async () => {
    const [homeResponse, leaguesResponse] = await Promise.all([
      fetchPath("/"),
      fetchPath("/leagues"),
    ]);
    const [home, leagues] = await Promise.all([
      homeResponse.text(),
      leaguesResponse.text(),
    ]);
    const homeTypes = schemaTypes(jsonLdGraphs(home));
    const leagueTypes = schemaTypes(jsonLdGraphs(leagues));

    assert.ok(homeTypes.includes("Organization"));
    assert.ok(homeTypes.includes("WebSite"));
    assert.ok(leagueTypes.includes("Organization"));
    assert.ok(leagueTypes.includes("Article"));
    assert.doesNotMatch(leagues, /"datePublished"|"dateModified"/);
  },
);

test(
  "production sitemap contains the canonical match-centre routes",
  { skip: mode !== "production" },
  async () => {
    const response = await fetchPath("/sitemap.xml");
    assert.equal(response.status, 200);
    const xml = await response.text();
    const locations = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (match) => match[1],
    );

    assert.deepEqual(locations, [
      `${productionUrl}/`,
      `${productionUrl}/leagues`,
      `${productionUrl}/matches`,
      `${productionUrl}/matches/premier-league`,
      `${productionUrl}/matches/laliga`,
      `${productionUrl}/matches/bundesliga`,
      `${productionUrl}/matches/serie-a`,
      `${productionUrl}/matches/ligue-1`,
      `${productionUrl}/matches/champions-league`,
      `${productionUrl}/matches/europa-league`,
      `${productionUrl}/matches/conference-league`,
      `${productionUrl}/matches/nations-league`,
      `${productionUrl}/matches/euro`,
      `${productionUrl}/matches/copa-america`,
      `${productionUrl}/matches/asian-cup`,
      `${productionUrl}/matches/world-cup-qualifiers`,
      `${productionUrl}/transfer-news`,
      `${productionUrl}/about`,
    ]);
    assert.doesNotMatch(xml, /<lastmod>|<changefreq>|<priority>/i);
    for (const location of locations) {
      assert.doesNotMatch(
        location,
        /\/admin|\/api|\/login|\/register|\/preview|\/draft|\/test|\?/i,
      );
    }
  },
);

test(
  "about page preserves the supplied public profile copy",
  { skip: mode !== "production" },
  async () => {
    const response = await fetchPath("/about");
    assert.equal(response.status, 200);
    const html = await response.text();

    assert.equal(documentTitle(html), "關於我｜FOOTBALL 101");
    assert.equal(canonicalUrl(html), `${productionUrl}/about`);
    assert.match(metaContent(html, "name", "robots") ?? "", /index/i);
    assert.match(html, /大家好我是來自宜蘭的足球愛好者，目前是115學年度的大一新生。歡迎大家跟我一起追球!我是巴塞隆納的球迷/);
    assert.match(html, /這個網站是我暑假的一個小小的專題實作，雖然大部分都是AI做的\(新球迷入坑指南全部的文案都是我自己打的喔!\)/);
    assert.match(html, /有任何有關網站的問題歡迎私訓我!\(請不要騷擾\)/);
    assert.match(html, /@li\.yan\.qing/);
    assert.match(html, /ji970802/);
    assert.match(html, /台灣足球人 @footballman\.tw/);
  },
);

test(
  "production robots allows public content and blocks reserved paths",
  { skip: mode !== "production" },
  async () => {
    const response = await fetchPath("/robots.txt");
    assert.equal(response.status, 200);
    const robots = await response.text();

    assert.match(robots, /^User-Agent: \*$/m);
    assert.match(robots, /^Allow: \/$/m);
    assert.doesNotMatch(robots, /^Disallow: \/$/m);
    for (const path of [
      "/admin",
      "/api",
      "/login",
      "/register",
      "/preview",
      "/draft",
      "/test",
    ]) {
      assert.match(robots, new RegExp(`^Disallow: ${path}$`, "m"));
    }
    assert.match(
      robots,
      new RegExp(`^Sitemap: ${productionUrl}/sitemap\\.xml$`, "m"),
    );
  },
);

test(
  "query and trailing-slash variants do not create a second canonical",
  { skip: mode !== "production" },
  async () => {
    const queryResponse = await fetchPath("/leagues?utm_source=seo-test");
    assert.equal(queryResponse.status, 200);
    assert.equal(canonicalUrl(await queryResponse.text()), `${productionUrl}/leagues`);

    const slashResponse = await fetchPath("/leagues/");
    if (slashResponse.status >= 300 && slashResponse.status < 400) {
      assert.match(slashResponse.headers.get("location") ?? "", /\/leagues$/);
    } else {
      assert.equal(slashResponse.status, 200);
      assert.equal(
        canonicalUrl(await slashResponse.text()),
        `${productionUrl}/leagues`,
      );
    }
  },
);

test(
  "404 responses are not indexable",
  { skip: mode !== "production" },
  async () => {
    const response = await fetchPath("/missing-seo-test-page");
    assert.equal(response.status, 404);
    const html = await response.text();
    assert.match(metaContent(html, "name", "robots") ?? "", /noindex/i);
  },
);

test(
  "match centre and all thirteen competition routes are indexable and public",
  { skip: mode !== "production" },
  async () => {
    const competitionRoutes = [
      "premier-league", "laliga", "bundesliga", "serie-a", "ligue-1",
      "champions-league", "europa-league", "conference-league", "nations-league",
      "euro", "copa-america", "asian-cup", "world-cup-qualifiers",
    ];
    const [matchesResponse, newsResponse, sitemapResponse, ...competitionResponses] = await Promise.all([
      fetchPath("/matches"),
      fetchPath("/transfer-news"),
      fetchPath("/sitemap.xml"),
      ...competitionRoutes.map((route) => fetchPath(`/matches/${route}`)),
    ]);

    assert.equal(matchesResponse.status, 200);
    assert.equal(newsResponse.status, 200);
    for (const response of competitionResponses) assert.equal(response.status, 200);

    const [matches, news, sitemap] = await Promise.all([
      matchesResponse.text(),
      newsResponse.text(),
      sitemapResponse.text(),
    ]);

    assert.equal(documentTitle(matches), "比賽中心｜FOOTBALL 101");
    assert.equal(documentTitle(news), "轉會＆重大新聞｜FOOTBALL 101");
    assert.match(matches, /五大聯賽/);
    assert.match(matches, /歐洲賽事/);
    assert.match(matches, /國家隊/);
    assert.match(matches, /歐國盃/);
    assert.match(matches, /美洲盃/);
    assert.match(matches, /亞洲盃/);
    assert.match(matches, /世界盃資格賽/);
    assert.doesNotMatch(matches, /功能待開發，敬請期待/);
    assert.match(news, /新聞正在整理中|新聞資料暫時無法載入/);
    assert.match(metaContent(matches, "name", "robots") ?? "", /index/i);
    assert.match(metaContent(news, "name", "robots") ?? "", /index/i);
    assert.equal(canonicalUrl(matches), `${productionUrl}/matches`);
    assert.equal(canonicalUrl(news), `${productionUrl}/transfer-news`);
    assert.match(sitemap, /\/matches\/nations-league/);
    assert.match(sitemap, /\/transfer-news/);

    const competitionHtml = await Promise.all(
      competitionResponses.map((response) => response.text()),
    );
    assert.equal(documentTitle(competitionHtml[1]), "西甲比賽｜FOOTBALL 101");
    assert.equal(
      canonicalUrl(competitionHtml[1]),
      `${productionUrl}/matches/laliga`,
    );
    for (const html of competitionHtml) {
      assert.match(metaContent(html, "name", "robots") ?? "", /index/i);
      assert.doesNotMatch(html, /即時比分|球員評分|控球率|先發陣容/);
    }
  },
);

test(
  "preview build defaults to noindex and publishes no sitemap URLs",
  { skip: mode !== "preview" },
  async () => {
    const [homeResponse, leaguesResponse, robotsResponse, sitemapResponse] =
      await Promise.all([
        fetchPath("/"),
        fetchPath("/leagues"),
        fetchPath("/robots.txt"),
        fetchPath("/sitemap.xml"),
      ]);
    const [home, leagues, robots, sitemap] = await Promise.all([
      homeResponse.text(),
      leaguesResponse.text(),
      robotsResponse.text(),
      sitemapResponse.text(),
    ]);

    assert.match(metaContent(home, "name", "robots") ?? "", /noindex/i);
    assert.match(metaContent(home, "name", "robots") ?? "", /nofollow/i);
    assert.match(metaContent(leagues, "name", "robots") ?? "", /noindex/i);
    assert.match(robots, /^Disallow: \/$/m);
    assert.doesNotMatch(robots, /^Allow: \/$/m);
    assert.doesNotMatch(sitemap, /<loc>/i);
  },
);

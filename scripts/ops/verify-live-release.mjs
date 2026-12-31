import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const VALID_VERIFY_MODES = Object.freeze([
  "p0",
  "v1.1-matches",
  "v1.2-news",
  "v1.3-full",
]);

const MAJOR_SIX_LEAGUE_SLUGS = new Set([
  "premier-league",
  "laliga",
  "bundesliga",
  "serie-a",
  "ligue-1",
  "champions-league",
]);

const FOOTBALL_DATA_CREST_RE = /crests\.football-data\.org|[a-z0-9.-]*\.football-data\.org/i;
const CJK_RE = /[\u4e00-\u9fff]/;

export function parseVerifyArgs(argv) {
  const args = {
    baseUrl: "",
    mode: "",
    matchesRead: undefined,
    newsRead: undefined,
    guidesEnabled: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--base-url") {
      args.baseUrl = argv[++i] ?? "";
    } else if (token === "--mode") {
      args.mode = argv[++i] ?? "";
    } else if (token === "--matches-read") {
      args.matchesRead = argv[++i] ?? "";
    } else if (token === "--news-read") {
      args.newsRead = argv[++i] ?? "";
    } else if (token === "--guides-enabled") {
      args.guidesEnabled = argv[++i] ?? "";
    } else {
      throw new Error(`unknown_arg:${token}`);
    }
  }
  return args;
}

/**
 * Resolves the expected route/sitemap/matches gating matrix for a release mode,
 * supporting P2-03 optional flag overrides (`matchesRead`, `newsRead`, `guidesEnabled`)
 * so legal feature-off combinations within a mode (e.g. `v1.3-full` with
 * `MVP_GUIDES_ENABLED="off"` or `MVP_NEWS_READ="off"`) verify cleanly.
 */
export function expectedRouteMatrixForMode(mode, overrides = {}) {
  if (!VALID_VERIFY_MODES.includes(mode)) {
    throw new Error(`invalid_mode:${JSON.stringify(mode)}`);
  }

  const defaultMatchesRead = mode === "p0" ? "off" : "enabled";
  const defaultNewsRead =
    mode === "p0" || mode === "v1.1-matches" ? "off" : "multi-source";
  const defaultGuidesEnabled = mode === "v1.3-full" ? "enabled" : "off";

  const matchesRead = overrides.matchesRead ?? defaultMatchesRead;
  const newsRead = overrides.newsRead ?? defaultNewsRead;
  const guidesEnabled = overrides.guidesEnabled ?? defaultGuidesEnabled;

  if (matchesRead !== "enabled" && matchesRead !== "off") {
    throw new Error(`invalid_matches_read:${JSON.stringify(matchesRead)}`);
  }
  if (mode === "p0" && matchesRead !== "off") {
    throw new Error(`forbidden_matches_read_in_p0:${JSON.stringify(matchesRead)}`);
  }

  if (newsRead !== "multi-source" && newsRead !== "off") {
    throw new Error(`invalid_news_read:${JSON.stringify(newsRead)}`);
  }
  if ((mode === "p0" || mode === "v1.1-matches") && newsRead !== "off") {
    throw new Error(`forbidden_news_read_in_${mode}:${JSON.stringify(newsRead)}`);
  }

  if (guidesEnabled !== "enabled" && guidesEnabled !== "off") {
    throw new Error(`invalid_guides_enabled:${JSON.stringify(guidesEnabled)}`);
  }
  if (mode !== "v1.3-full" && guidesEnabled !== "off") {
    throw new Error(`forbidden_guides_enabled_in_${mode}:${JSON.stringify(guidesEnabled)}`);
  }

  const newsAllowed = mode === "p0" || newsRead === "multi-source";
  const guidesAllowed = mode === "v1.3-full" && guidesEnabled === "enabled";
  const matchesEnabled = matchesRead === "enabled";

  return {
    matchesEnabled,
    newsAllowed,
    guidesAllowed,
    expect200: [
      "/",
      "/leagues",
      "/matches",
      "/about",
      "/search",
      "/my-football",
      "/robots.txt",
      "/sitemap.xml",
      "/sw.js",
      "/manifest.webmanifest",
      "/api/matches",
      "/api/search",
      ...(newsAllowed ? ["/transfer-news", "/api/news"] : []),
      ...(guidesAllowed ? ["/guides", "/guides/taiwan-late-night-football-guide"] : []),
    ],
    expect404: [
      "/admin",
      "/api/admin",
      "/api/internal/news-433",
      "/api/internal/matches-sidecar/ingest",
      "/api/internal/news-intel/ingest",
      "/api/internal/editorial/upsert",
      "/api/internal/broadcast-overrides/upsert",
      "/guides/internal-draft-preview-not-public",
      ...(!newsAllowed ? ["/transfer-news", "/api/news"] : []),
      ...(!guidesAllowed ? ["/guides", "/guides/taiwan-late-night-football-guide"] : []),
    ],
    sitemapExpectNews: newsAllowed,
    sitemapExpectGuides: guidesAllowed,
  };
}

export function findUntranslatedMajorSixTeams(fixtures) {
  const untranslated = [];
  if (!Array.isArray(fixtures)) return untranslated;
  for (const fixture of fixtures) {
    const slug = fixture?.competition?.slug ?? fixture?.competitionSlug ?? "";
    if (!MAJOR_SIX_LEAGUE_SLUGS.has(slug)) continue;
    for (const side of ["homeTeam", "awayTeam"]) {
      const team = fixture?.[side];
      if (!team || typeof team !== "object") continue;
      const display = typeof team.nameZh === "string" && team.nameZh.trim()
        ? team.nameZh.trim()
        : typeof team.name === "string"
          ? team.name.trim()
          : "";
      if (!display || !CJK_RE.test(display)) {
        untranslated.push({
          fixtureId: fixture.id ?? null,
          competitionSlug: slug,
          side,
          name: team.name ?? null,
          nameZh: team.nameZh ?? null,
        });
      }
    }
  }
  return untranslated;
}

export function findCrestUrlLeaks(payloadText) {
  if (typeof payloadText !== "string") return [];
  const matches = payloadText.match(new RegExp(FOOTBALL_DATA_CREST_RE.source, "gi"));
  return matches ? [...new Set(matches)] : [];
}

/**
 * Read-only live/local release health verifier. Performs GET requests only.
 */
export async function verifyLiveRelease({
  baseUrl,
  mode,
  matchesRead,
  newsRead,
  guidesEnabled,
  fetchImpl = fetch,
}) {
  if (typeof baseUrl !== "string" || baseUrl.trim().length === 0) {
    throw new Error("missing_base_url");
  }
  let normalizedOrigin;
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("invalid_protocol");
    }
    normalizedOrigin = parsed.origin;
  } catch {
    throw new Error(`invalid_base_url:${baseUrl}`);
  }

  const matrix = expectedRouteMatrixForMode(mode, {
    matchesRead,
    newsRead,
    guidesEnabled,
  });
  const checks = [];
  const record = (name, ok, detail, extra = {}) => {
    const status = extra.skipped ? "skipped" : ok ? "passed" : "failed";
    checks.push({
      name,
      ok: Boolean(ok),
      skipped: Boolean(extra.skipped),
      status,
      detail,
    });
  };

  async function get(pathname, headers = {}) {
    const url = new URL(pathname, `${normalizedOrigin}/`).toString();
    const res = await fetchImpl(url, { method: "GET", headers, redirect: "manual" });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text };
  }

  // 1. Route gating matrix (200 vs hard 404)
  let matchesApiBody = null;
  let matchesApiText = "";
  let matchesApiCacheControl = "";
  let matchesPageText = "";
  let sitemapText = "";
  let swCacheControl = "";

  for (const path of matrix.expect200) {
    const res = await get(path);
    const ok = res.status === 200;
    record(`route_200:${path}`, ok, `status=${res.status}`);
    if (path === "/api/matches") {
      matchesApiText = res.text;
      matchesApiCacheControl = res.headers.get("cache-control") ?? "";
      try {
        matchesApiBody = JSON.parse(res.text);
      } catch {
        matchesApiBody = null;
      }
    } else if (path === "/matches") {
      matchesPageText = res.text;
    } else if (path === "/sitemap.xml") {
      sitemapText = res.text;
    } else if (path === "/sw.js") {
      swCacheControl = res.headers.get("cache-control") ?? "";
    }
  }

  for (const path of matrix.expect404) {
    const res = await get(path);
    const ok = res.status === 404;
    record(`route_404:${path}`, ok, `status=${res.status}`);
  }

  // 2. /api/matches Cache-Control: no-store
  const hasNoStore = /\bno-store\b/i.test(matchesApiCacheControl);
  record(
    "api_matches_no_store",
    hasNoStore,
    `cache-control=${matchesApiCacheControl || "(missing)"}`,
  );

  // 3 & 4. Check all 6 major leagues via /api/matches?competition=<slug> + /matches HTML
  const plPage = await get("/matches/premier-league");
  const crestLeaks = [
    ...findCrestUrlLeaks(matchesApiText),
    ...findCrestUrlLeaks(matchesPageText),
    ...findCrestUrlLeaks(plPage.text),
  ];

  const allSixFixtures = [];
  const leagueApiNoStoreFailures = [];

  for (const slug of MAJOR_SIX_LEAGUE_SLUGS) {
    const compRes = await get(`/api/matches?competition=${slug}`);
    const compCc = compRes.headers.get("cache-control") ?? "";
    if (!/\bno-store\b/i.test(compCc)) {
      leagueApiNoStoreFailures.push(`${slug}:${compCc || "(missing)"}`);
    }
    crestLeaks.push(...findCrestUrlLeaks(compRes.text));
    if (matrix.matchesEnabled && compRes.status !== 200) {
      leagueApiNoStoreFailures.push(`${slug}:status=${compRes.status}`);
      continue;
    }
    try {
      const parsed = JSON.parse(compRes.text);
      const list = Array.isArray(parsed?.fixtures) ? parsed.fixtures : [];
      for (const fixture of list) {
        allSixFixtures.push({ ...fixture, competitionSlug: slug });
      }
    } catch {
      if (matrix.matchesEnabled) {
        leagueApiNoStoreFailures.push(`${slug}:invalid_json`);
      }
    }
  }

  record(
    "major_six_api_matches_no_store",
    leagueApiNoStoreFailures.length === 0,
    leagueApiNoStoreFailures.length === 0
      ? `checked ${MAJOR_SIX_LEAGUE_SLUGS.size} leagues (no-store)`
      : `issues=${leagueApiNoStoreFailures.join(",")}`,
  );

  const topLevelFixtures = Array.isArray(matchesApiBody?.fixtures)
    ? matchesApiBody.fixtures
    : [];
  const combinedFixtures = [...allSixFixtures, ...topLevelFixtures];

  // P2-04: Sample at least 1 single match detail page + its RSC request for no-store & zero crest leaks
  const sampleFixture = combinedFixtures.find(
    (f) => typeof f?.id === "string" && f.id.length > 0 && typeof f?.competitionSlug === "string",
  );
  if (matrix.matchesEnabled && sampleFixture) {
    const detailPath = `/matches/${sampleFixture.competitionSlug}/${sampleFixture.id}`;
    const [detailHtmlRes, detailRscRes] = await Promise.all([
      get(detailPath),
      get(`${detailPath}.rsc`, { Accept: "text/x-component" }),
    ]);
    const htmlCc = detailHtmlRes.headers.get("cache-control") ?? "";
    const rscCc = detailRscRes.headers.get("cache-control") ?? "";
    const detailCrestLeaks = [
      ...findCrestUrlLeaks(detailHtmlRes.text),
      ...findCrestUrlLeaks(detailRscRes.text),
    ];
    crestLeaks.push(...detailCrestLeaks);

    const detailIssues = [];
    if (detailHtmlRes.status !== 200) detailIssues.push(`html_status=${detailHtmlRes.status}`);
    if (!/\bno-store\b/i.test(htmlCc)) detailIssues.push(`html_cc=${htmlCc || "(missing)"}`);
    if (detailRscRes.status !== 200) detailIssues.push(`rsc_status=${detailRscRes.status}`);
    if (!/\bno-store\b/i.test(rscCc)) detailIssues.push(`rsc_cc=${rscCc || "(missing)"}`);
    if (detailCrestLeaks.length > 0) detailIssues.push(`crest_leaks=${detailCrestLeaks.join(",")}`);

    record(
      "single_match_detail_sample",
      detailIssues.length === 0,
      detailIssues.length === 0
        ? `sampled=${detailPath} (html+rsc 200, no-store, 0 crest leaks)`
        : `sampled=${detailPath} issues=${detailIssues.join(";")}`,
    );
  } else {
    record(
      "single_match_detail_sample",
      true,
      matrix.matchesEnabled
        ? "not_verified: 0 fixtures available to sample single match detail"
        : "not_verified: matches read disabled in mode/options",
      { skipped: true },
    );
  }

  const uniqueCrestLeaks = [...new Set(crestLeaks)];
  record(
    "zero_football_data_crest_leaks",
    uniqueCrestLeaks.length === 0,
    uniqueCrestLeaks.length === 0 ? "0 leaks" : `leaks=${uniqueCrestLeaks.join(",")}`,
  );

  // P2-04: Do NOT report major_six_leagues_zh_tw_complete as verified passed when 0 fixtures exist
  if (combinedFixtures.length === 0) {
    record(
      "major_six_leagues_zh_tw_complete",
      true,
      "not_verified: 0 fixtures across major 6 leagues",
      { skipped: true },
    );
  } else {
    const untranslated = findUntranslatedMajorSixTeams(combinedFixtures);
    record(
      "major_six_leagues_zh_tw_complete",
      untranslated.length === 0,
      untranslated.length === 0
        ? `checked=${combinedFixtures.length} fixtures, 0 untranslated`
        : `untranslated=${JSON.stringify(untranslated.slice(0, 5))}`,
    );
  }

  // 5. /sitemap.xml consistency with release mode & flag overrides
  const hasTransferNewsInSitemap = /\/transfer-news</.test(sitemapText);
  const hasGuidesInSitemap = /\/guides</.test(sitemapText);
  const hasDraftInSitemap = /internal-draft-preview-not-public/.test(sitemapText);
  const sitemapConsistent =
    hasTransferNewsInSitemap === matrix.sitemapExpectNews &&
    hasGuidesInSitemap === matrix.sitemapExpectGuides &&
    !hasDraftInSitemap;
  record(
    "sitemap_mode_consistency",
    sitemapConsistent,
    `news=${hasTransferNewsInSitemap}(expect:${matrix.sitemapExpectNews}), guides=${hasGuidesInSitemap}(expect:${matrix.sitemapExpectGuides}), draft=${hasDraftInSitemap}`,
  );

  // 6. /sw.js no-cache header
  const hasSwNoCache = /\bno-cache\b/i.test(swCacheControl);
  record(
    "sw_js_no_cache",
    hasSwNoCache,
    `cache-control=${swCacheControl || "(missing)"}`,
  );

  const failed = checks.filter((c) => !c.ok);
  const skipped = checks.filter((c) => c.skipped);
  const passed = checks.filter((c) => c.ok && !c.skipped);
  return {
    ok: failed.length === 0,
    mode,
    baseUrl: normalizedOrigin,
    totalChecks: checks.length,
    passedChecks: passed.length,
    skippedChecks: skipped.length,
    failedChecks: failed.length,
    failures: failed,
    checks,
  };
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = parseVerifyArgs(process.argv.slice(2));
  verifyLiveRelease({
    baseUrl: args.baseUrl,
    mode: args.mode,
    matchesRead: args.matchesRead,
    newsRead: args.newsRead,
    guidesEnabled: args.guidesEnabled,
  })
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) {
        process.exitCode = 1;
      }
    })
    .catch((error) => {
      console.error(
        JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      process.exitCode = 1;
    });
}

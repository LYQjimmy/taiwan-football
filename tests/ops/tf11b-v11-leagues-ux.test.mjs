import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runScheduledMatchSync } from "../../matches-sidecar/dist/index.js";
import { localService, migrate, seed, site } from "../../scripts/mvp/local.mjs";
import { installFetchMock } from "../matches/support/harness.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const INTERNAL_ORIGIN = "https://tf11b-sites.invalid";
const INGEST_PATH = "/api/internal/matches-sidecar/ingest";
const ATTRIBUTION = "Football data provided by the Football-Data.org API";

const SIX_LEAGUES = [
  { code: "PL", slug: "premier-league", id: "cmp_premier_league", shortName: "英超" },
  { code: "PD", slug: "laliga", id: "cmp_laliga", shortName: "西甲" },
  { code: "SA", slug: "serie-a", id: "cmp_serie_a", shortName: "義甲" },
  { code: "BL1", slug: "bundesliga", id: "cmp_bundesliga", shortName: "德甲" },
  { code: "FL1", slug: "ligue-1", id: "cmp_ligue_1", shortName: "法甲" },
  { code: "CL", slug: "champions-league", id: "cmp_champions_league", shortName: "歐冠" },
];

async function createProductionPackage(t) {
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const dir = await mkdtemp(path.resolve(root, ".test-results/tf11b-prod-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(path.resolve(root, "dist/server"), path.resolve(dir, "server"), {
    recursive: true,
  });
  await cp(path.resolve(root, "dist/client"), path.resolve(dir, "client"), {
    recursive: true,
  });
  await cp(
    path.resolve(root, "config/mvp/production-entry.js"),
    path.resolve(dir, "server/production.js"),
  );
  const built = JSON.parse(
    await readFile(path.resolve(dir, "server/wrangler.json"), "utf8"),
  );
  await writeFile(
    path.resolve(dir, "server/wrangler.json"),
    JSON.stringify({ ...built, main: "production.js" }, null, 2) + "\n",
  );
  return dir;
}

function v11Bindings(overrides = {}) {
  return {
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.1-matches",
    MVP_MATCHES_READ: "enabled",
    MVP_NEWS_READ: "off",
    MVP_MATCHES_SYNC: "football-data",
    MVP_NEWS_INTEL_INGEST: "off",
    MVP_MATCHES_GRANT_REF: "tf11b-fd-grant",
    MVP_MATCHES_GRANT_UNTIL: new Date(Date.now() + 3600_000).toISOString(),
    MATCHES_QUOTA_GOVERNANCE: "enabled",
    MATCHES_QUOTA_LIMIT: "1",
    MATCHES_QUOTA_CAP_SCHEDULE: "0",
    MATCHES_QUOTA_CAP_RETRY: "0",
    MATCHES_QUOTA_CAP_MANUAL: "0",
    MATCHES_QUOTA_SAFETY_BUFFER: "1",
    MATCHES_SIDECAR_TOKEN: "tf11b-sidecar-token-0123456789abcdef",
    ...overrides,
  };
}

function buildLeaguePayload(code, count, baseDate) {
  const pools = {
    PL: [
      { id: 1001, name: "Coventry City FC", shortName: "Coventry", tla: "COV" },
      { id: 1002, name: "Nottingham Forest FC", shortName: "Nott'm Forest", tla: "NFO" },
      { id: 1003, name: "Crystal Palace FC", shortName: "Crystal Palace", tla: "CRY" },
      { id: 1004, name: "Brighton & Hove Albion FC", shortName: "Brighton Hove", tla: "BHA" },
      { id: 1005, name: "Hull City AFC", shortName: "Hull City", tla: "HUL" },
      { id: 1006, name: "Leeds United FC", shortName: "Leeds United", tla: "LEE" },
      { id: 1007, name: "Everton FC", shortName: "Everton", tla: "EVE" },
      { id: 1008, name: "Arsenal FC", shortName: "Arsenal", tla: "ARS" },
      { id: 1009, name: "Chelsea FC", shortName: "Chelsea", tla: "CHE" },
      { id: 1010, name: "Manchester United FC", shortName: "Man United", tla: "MUN" },
      { id: 1011, name: "Manchester City FC", shortName: "Man City", tla: "MCI" },
      { id: 1012, name: "Liverpool FC", shortName: "Liverpool", tla: "LIV" },
    ],
    PD: [
      { id: 2001, name: "Real Madrid CF", shortName: "Real Madrid", tla: "RMA" },
      { id: 2002, name: "FC Barcelona", shortName: "Barça", tla: "BAR" },
      { id: 2003, name: "Club Atlético de Madrid", shortName: "Atleti", tla: "ATM" },
      { id: 2004, name: "Deportivo Alavés", shortName: "Alavés", tla: "ALA" },
      { id: 2005, name: "Real Betis Balompié", shortName: "Real Betis", tla: "BET" },
      { id: 2006, name: "RC Celta de Vigo", shortName: "Celta", tla: "CEL" },
      { id: 2007, name: "CD Leganés", shortName: "Leganés", tla: "LEG" },
      { id: 2008, name: "Athletic Club", shortName: "Athletic", tla: "ATH" },
    ],
    SA: [
      { id: 3001, name: "FC Internazionale Milano", shortName: "Inter", tla: "INT" },
      { id: 3002, name: "AC Milan", shortName: "Milan", tla: "MIL" },
      { id: 3003, name: "Juventus FC", shortName: "Juventus", tla: "JUV" },
      { id: 3004, name: "SSC Napoli", shortName: "Napoli", tla: "NAP" },
      { id: 3005, name: "ACF Fiorentina", shortName: "Fiorentina", tla: "FIO" },
      { id: 3006, name: "AS Roma", shortName: "Roma", tla: "ROM" },
      { id: 3007, name: "Como 1907", shortName: "Como", tla: "COM" },
      { id: 3008, name: "Hellas Verona FC", shortName: "Verona", tla: "VER" },
    ],
    BL1: [
      { id: 4001, name: "FC Bayern München", shortName: "Bayern", tla: "FCB" },
      { id: 4002, name: "Borussia Dortmund", shortName: "Dortmund", tla: "BVB" },
      { id: 4003, name: "Bayer 04 Leverkusen", shortName: "Leverkusen", tla: "B04" },
      { id: 4004, name: "RB Leipzig", shortName: "RB Leipzig", tla: "RBL" },
      { id: 4005, name: "1. FC Köln", shortName: "Köln", tla: "KOE" },
      { id: 4006, name: "Borussia Mönchengladbach", shortName: "M'gladbach", tla: "BMG" },
      { id: 4007, name: "TSG 1899 Hoffenheim", shortName: "Hoffenheim", tla: "TSG" },
      { id: 4008, name: "VfB Stuttgart", shortName: "Stuttgart", tla: "VFB" },
    ],
    FL1: [
      { id: 5001, name: "Paris Saint-Germain FC", shortName: "PSG", tla: "PSG" },
      { id: 5002, name: "Olympique de Marseille", shortName: "Marseille", tla: "OM" },
      { id: 5003, name: "Olympique Lyonnais", shortName: "Lyon", tla: "OL" },
      { id: 5004, name: "AS Monaco FC", shortName: "Monaco", tla: "ASM" },
      { id: 5005, name: "AS Saint-Étienne", shortName: "Saint-Étienne", tla: "STE" },
      { id: 5006, name: "Stade Brestois 29", shortName: "Brest", tla: "BRE" },
      { id: 5007, name: "RC Strasbourg Alsace", shortName: "Strasbourg", tla: "STR" },
      { id: 5008, name: "Lille OSC", shortName: "Lille", tla: "LIL" },
    ],
    CL: [
      { id: 6001, name: "FK Bodø/Glimt", shortName: "Bodø/Glimt", tla: "BOD" },
      { id: 6002, name: "FC København", shortName: "København", tla: "FCK" },
      { id: 6003, name: "SK Slavia Praha", shortName: "Slavia Praha", tla: "SLA" },
      { id: 6004, name: "AC Sparta Praha", shortName: "Sparta Praha", tla: "SPA" },
      { id: 6005, name: "FC Red Bull Salzburg", shortName: "Salzburg", tla: "RBS" },
      { id: 6006, name: "Royale Union Saint-Gilloise", shortName: "Union SG", tla: "USG" },
      { id: 6007, name: "FK Crvena zvezda", shortName: "Crvena zvezda", tla: "CZV" },
      { id: 6008, name: "Galatasaray SK", shortName: "Galatasaray", tla: "GAL" },
    ],
  };

  const teams = pools[code];
  const leagueIndex = SIX_LEAGUES.findIndex((item) => item.code === code);
  const matches = [];
  for (let i = 0; i < count; i += 1) {
    const homeIdx = i % teams.length;
    const awayIdx = (i + 1 + Math.floor(i / teams.length)) % teams.length;
    const safeAway = awayIdx === homeIdx ? (homeIdx + 1) % teams.length : awayIdx;
    const kickoff = new Date(
      baseDate.getTime() + (2 + (i % 28)) * 86400_000 + ((i + leagueIndex) % 8) * 3600_000,
    );
    matches.push({
      id: (leagueIndex + 1) * 100000 + i + 1,
      utcDate: kickoff.toISOString(),
      status: i === 0 ? "TIMED" : i === 1 ? "POSTPONED" : "SCHEDULED",
      stage: "REGULAR_SEASON",
      matchday: Math.floor(i / 4) + 1,
      homeTeam: {
        ...teams[homeIdx],
        crest: `https://crests.football-data.org/${teams[homeIdx].id}.png`,
      },
      awayTeam: {
        ...teams[safeAway],
        crest: `https://crests.football-data.org/${teams[safeAway].id}.png`,
      },
    });
  }
  return { matches };
}

test("TF-11B Module 1: Full Traditional Chinese team dictionary, accent/affix normalization, and bilingual search aliases", async () => {
  const teamNames = await localService("lib/matches/team-names.ts");
  const searchUtils = await localService("lib/search-utils.ts");

  assert.ok(
    Object.keys(teamNames.TEAM_NAMES_ZH).length >= 180,
    `Expected >=180 Traditional Chinese team names, got ${Object.keys(teamNames.TEAM_NAMES_ZH).length}`,
  );

  // All 7 missing clubs reported on production PL page
  const required = [
    ["Coventry City FC", "科芬特里"],
    ["Nottingham Forest FC", "諾丁漢森林"],
    ["Crystal Palace FC", "水晶宮"],
    ["Brighton & Hove Albion FC", "布萊頓"],
    ["Hull City AFC", "赫爾城"],
    ["Leeds United FC", "里茲聯"],
    ["Everton FC", "艾佛頓"],
    // Promoted / relegated PL clubs
    ["Sunderland AFC", "桑德蘭"],
    ["Burnley FC", "伯恩利"],
    ["Sheffield United FC", "雪菲爾聯"],
    ["Leicester City FC", "萊斯特城"],
    ["Southampton FC", "南安普頓"],
    ["Ipswich Town FC", "伊普斯維奇"],
    ["Middlesbrough FC", "米德斯堡"],
    ["Luton Town FC", "盧頓"],
    ["Wolverhampton Wanderers FC", "狼隊"],
    // Accented & prefixed Big-5 + UCL clubs
    ["FC Bayern München", "拜仁慕尼黑"],
    ["Borussia Mönchengladbach", "門興格拉德巴赫"],
    ["1. FC Köln", "科隆"],
    ["1. FSV Mainz 05", "美因茨"],
    ["TSG 1899 Hoffenheim", "霍芬海姆"],
    ["VfB Stuttgart", "斯圖加特"],
    ["VfL Wolfsburg", "狼堡"],
    ["SV Werder Bremen", "文達不來梅"],
    ["RB Leipzig", "RB萊比錫"],
    ["Bayer 04 Leverkusen", "勒沃庫森"],
    ["Club Atlético de Madrid", "馬德里競技"],
    ["Deportivo Alavés", "阿拉維斯"],
    ["CD Leganés", "萊加內斯"],
    ["Real Betis Balompié", "皇家貝提斯"],
    ["RC Celta de Vigo", "塞爾塔維戈"],
    ["FC Internazionale Milano", "國際米蘭"],
    ["SSC Napoli", "拿坡里"],
    ["ACF Fiorentina", "佛倫提那"],
    ["AS Saint-Étienne", "聖艾蒂安"],
    ["Olympique de Marseille", "馬賽"],
    ["Olympique Lyonnais", "里昂"],
    ["FK Bodø/Glimt", "博德閃耀"],
    ["FC København", "哥本哈根"],
    ["SK Slavia Praha", "布拉格斯拉維亞"],
    ["AC Sparta Praha", "布拉格斯巴達"],
    ["FC Red Bull Salzburg", "薩爾斯堡紅牛"],
    ["Royale Union Saint-Gilloise", "聖基萊斯聯"],
    ["FK Crvena zvezda", "貝爾格勒紅星"],
    ["Qarabağ FK", "卡拉巴克"],
    ["ŠK Slovan Bratislava", "布拉提斯拉瓦斯拉夫人"],
  ];

  for (const [raw, expectedZh] of required) {
    assert.equal(
      teamNames.resolveChineseTeamName(raw),
      expectedZh,
      `${raw} must resolve to ${expectedZh}`,
    );
  }

  // Fallback via shortName and 3-letter TLA
  assert.equal(teamNames.resolveChineseTeamName("Unknown Club", "Arsenal"), "兵工廠");
  assert.equal(teamNames.resolveChineseTeamName("Unknown Club", null, "NFO"), "諾丁漢森林");
  assert.equal(teamNames.resolveChineseTeamName("Unknown Club", null, "PSG"), "巴黎聖日耳曼");

  // Search aliases: zh-TW nicknames, English, and 3-letter TLAs
  const aliasCases = [
    ["皇馬", "real madrid"],
    ["巴薩", "barcelona"],
    ["國米", "inter milan"],
    ["熱刺", "tottenham hotspur"],
    ["森林", "nottingham forest"],
    ["PSG", "paris saint germain"],
    ["多特", "borussia dortmund"],
    ["拜仁", "bayern munich"],
    ["COV", "coventry city"],
    ["HUL", "hull city"],
    ["LEE", "leeds united"],
    ["BHA", "brighton"],
    ["CRY", "crystal palace"],
    ["EVE", "everton"],
    ["NFO", "nottingham forest"],
  ];
  for (const [query, expectedKey] of aliasCases) {
    const hits = searchUtils.searchTeams(query, []);
    assert.ok(
      hits.some((team) => team.canonicalKey === expectedKey),
      `searchTeams(${JSON.stringify(query)}) should include ${expectedKey}`,
    );
  }
});

test("TF-11B Module 2: Geometric TeamBadge palette coverage and deterministic fallback", async () => {
  const teamColors = await localService("lib/matches/team-colors.ts");

  const classicClubs = [
    ["Manchester United FC", "MUN", "topband"],
    ["Manchester City FC", "MCI", "solid"],
    ["Chelsea FC", "CHE", "solid"],
    ["Arsenal FC", "ARS", "sides"],
    ["Liverpool FC", "LIV", "solid"],
    ["Tottenham Hotspur FC", "TOT", "solid"],
    ["Crystal Palace FC", "CRY", "stripes"],
    ["Brighton & Hove Albion FC", "BHA", "stripes"],
    ["Newcastle United FC", "NEW", "stripes"],
    ["Aston Villa FC", "AVL", "halves"],
    ["Nottingham Forest FC", "NFO", "solid"],
    ["Borussia Dortmund", "BVB", "solid"],
    ["Juventus FC", "JUV", "stripes"],
    ["FC Internazionale Milano", "INT", "stripes"],
    ["AC Milan", "MIL", "stripes"],
    ["FC Barcelona", "BAR", "stripes"],
    ["Real Madrid CF", "RMA", "sash"],
    ["Atlético Madrid", "ATM", "stripes"],
    ["FC Bayern München", "BAY", "topband"],
    ["Paris Saint-Germain FC", "PSG", "sash"],
    ["Coventry City FC", "COV", "halves"],
    ["Hull City AFC", "HUL", "stripes"],
    ["Leeds United FC", "LEE", "topband"],
  ];

  for (const [name, monogram, pattern] of classicClubs) {
    const visual = teamColors.resolveTeamBadgeVisual(name);
    assert.equal(visual.monogram, monogram, `${name} monogram`);
    assert.equal(visual.pattern, pattern, `${name} pattern`);
    assert.match(visual.primary, /^#[0-9A-Fa-f]{6}$/);
    assert.match(visual.secondary, /^#[0-9A-Fa-f]{6}$/);
    assert.match(visual.text, /^#[0-9A-Fa-f]{6}$/);
  }

  // Deterministic hash fallback for unlisted teams
  const a = teamColors.resolveTeamBadgeVisual("Synthetic Harbor FC");
  const b = teamColors.resolveTeamBadgeVisual("Synthetic Harbor FC");
  assert.deepEqual(a, b);
  assert.ok(a.monogram.length >= 2 && a.monogram.length <= 3);
});

test("TF-11B Module 3: 6-league 360-fixture sync stress test (Miniflare D1), read-time zh-TW enrichment, TeamBadge SVG, Clause 9.2, nav 404 fix, idempotency, 429 & partial failure", async (t) => {
  const pkgDir = await createProductionPackage(t);
  const bindings = v11Bindings();
  const app = await site(bindings, pkgDir);
  t.after(() => app.close());
  await migrate(app.db);
  const transport = globalThis.fetch;

  const baseDate = new Date();
  const leaguePayloads = Object.fromEntries(
    SIX_LEAGUES.map((league) => [league.code, buildLeaguePayload(league.code, 60, baseDate)]),
  );

  // 1. Seed a legacy English-only team + fixture row to verify read-time zh-TW override,
  //    AND a provider-scoped duplicate (#) to verify R-02 protection stays intact.
  const nowIso = new Date().toISOString();
  const futureIso = new Date(Date.now() + 5 * 86400_000).toISOString();
  await app.db.batch([
    app.db.prepare(
      "INSERT OR IGNORE INTO competitions (competition_id, slug, name, name_zh, category, display_order, enabled, api_football_id, football_data_code, logo_url, created_at, updated_at) VALUES ('cmp_premier_league', 'premier-league', 'Premier League', '英格蘭超級聯賽', 'domestic_league', 1, 1, 39, 'PL', 'https://media.api-sports.io/football/leagues/39.png', ?, ?)",
    ).bind(nowIso, nowIso),
    app.db.prepare(
      "INSERT INTO teams (team_id, canonical_key, name, name_zh, logo_url, football_data_id, translation_status, created_at, updated_at) VALUES ('legacy_cov', 'coventry city', 'Coventry City FC', NULL, 'https://crests.football-data.org/9999.png', '9999', 'missing', ?, ?)",
    ).bind(nowIso, nowIso),
    app.db.prepare(
      "INSERT INTO teams (team_id, canonical_key, name, name_zh, logo_url, football_data_id, translation_status, created_at, updated_at) VALUES ('legacy_scoped', 'barcelona#football_data:8888', 'Barcelona', NULL, NULL, '8888', 'missing', ?, ?)",
    ).bind(nowIso, nowIso),
    app.db.prepare(
      "INSERT INTO fixtures (fixture_id, football_data_match_id, competition_id, home_team_id, away_team_id, kickoff_at, status, round, primary_provider, provider_updated_at, last_synced_at, created_at, updated_at) VALUES ('legacy_fix_1', '8880001', 'cmp_premier_league', 'legacy_cov', 'legacy_scoped', ?, 'scheduled', 'Matchday 1', 'football_data', ?, ?, ?, ?)",
    ).bind(futureIso, nowIso, nowIso, nowIso, nowIso),
  ]);

  const legacyApi = await (await app.dispatch(new URL("/api/matches?competition=premier-league", app.url))).json();
  assert.equal(legacyApi.fixtures.length, 1);
  assert.equal(legacyApi.fixtures[0].homeTeam.nameZh, "科芬特里", "read-time zh-TW enrichment fills NULL D1 name_zh");
  assert.equal(legacyApi.fixtures[0].homeTeam.logoUrl, null, "Clause 9.2 masks football-data crest");
  assert.equal(legacyApi.fixtures[0].awayTeam.nameZh, null, "R-02: scoped duplicate (#) must NOT inherit base translation");

  // Clean legacy row before 360-fixture stress test
  await app.db.batch([
    app.db.prepare("DELETE FROM fixtures WHERE fixture_id = 'legacy_fix_1'"),
    app.db.prepare("DELETE FROM teams WHERE team_id IN ('legacy_cov', 'legacy_scoped')"),
  ]);

  // 2. Full 6-league sync (360 fixtures = 60 per league) with pacing check & per-league isolated ingest
  const runSixLeagues = async ({ fdHandler, sleepCalls = [], intervalMs = 1200, ingestOverride } = {}) => {
    const fdRequests = [];
    const ingestPosts = [];
    const mock = installFetchMock((url, init) => {
      if (url.origin === INTERNAL_ORIGIN && url.pathname === INGEST_PATH) {
        ingestPosts.push(JSON.parse(String(init?.body ?? "{}")));
        if (ingestOverride) {
          const override = ingestOverride(ingestPosts.length, ingestPosts.at(-1));
          if (override) return override;
        }
        return transport(new URL(INGEST_PATH, app.url), {
          method: "POST",
          headers: init?.headers,
          body: init?.body,
          redirect: "manual",
        });
      }
      if (url.origin === "https://api.football-data.org") {
        fdRequests.push(url.pathname + url.search);
        return fdHandler(url);
      }
      throw new Error(`unexpected outbound call: ${url.href}`);
    });
    try {
      let fakeNow = Date.now();
      const result = await runScheduledMatchSync(
        {
          ...bindings,
          FOOTBALL_DATA_KEY: "synthetic-fd-key",
          FOOTBALL_DATA_COMPETITIONS: "PL,PD,SA,BL1,FL1,CL",
          SITES_INTERNAL_BASE_URL: INTERNAL_ORIGIN,
        },
        new Date(fakeNow),
        {
          clock: () => new Date(fakeNow),
          sleep: async (ms) => {
            sleepCalls.push(ms);
            fakeNow += ms;
          },
          footballDataRequestIntervalMs: intervalMs,
        },
      );
      return { result, fdRequests, ingestPosts };
    } finally {
      mock.restore();
    }
  };

  const sleepCalls = [];
  const synced1 = await runSixLeagues({
    sleepCalls,
    fdHandler: (url) => {
      const code = url.pathname.split("/")[3];
      return Response.json(leaguePayloads[code], {
        headers: { "X-Requests-Available-Minute": "8", "X-RequestCounter-Reset": "45" },
      });
    },
  });

  assert.equal(synced1.result.ok, true, JSON.stringify(synced1.result));
  assert.equal(synced1.result.status, "succeeded");
  assert.equal(synced1.result.sitesStatus, 200);
  assert.equal(synced1.result.footballDataRequests, 6);
  assert.equal(synced1.result.competitionsSucceeded, 6);
  assert.equal(synced1.result.competitionsFailed, 0);
  assert.equal(synced1.ingestPosts.length, 6, "6-league sync must split into 6 per-league ingest POSTs");
  assert.ok(sleepCalls.length >= 5 && sleepCalls.every((ms) => ms >= 1200), "sequential pacing must enforce >=1200ms between leagues");
  assert.equal(await app.db.prepare("SELECT COUNT(*) AS n FROM fixtures").first("n"), 360);

  // 3. Repeat sync must remain idempotent (still 360 fixtures)
  const synced2 = await runSixLeagues({
    intervalMs: 0,
    fdHandler: (url) => {
      const code = url.pathname.split("/")[3];
      return Response.json(leaguePayloads[code]);
    },
  });
  assert.equal(synced2.result.ok, true);
  assert.equal(await app.db.prepare("SELECT COUNT(*) AS n FROM fixtures").first("n"), 360);

  // 4. Verify all 6 competition APIs + zh-TW names + Clause 9.2 crest masking
  for (const league of SIX_LEAGUES) {
    const res = await app.dispatch(new URL(`/api/matches?competition=${league.slug}`, app.url));
    assert.equal(res.status, 200, league.slug);
    const json = await res.json();
    assert.equal(json.fixtures.length, 60, `${league.slug} fixture count`);
    assert.equal(json.attribution, ATTRIBUTION);
    assert.doesNotMatch(JSON.stringify(json), /crests\.football-data\.org/);
    for (const fixture of json.fixtures) {
      assert.ok(fixture.homeTeam.nameZh, `${league.slug} missing zh name for ${fixture.homeTeam.name}`);
      assert.ok(fixture.awayTeam.nameZh, `${league.slug} missing zh name for ${fixture.awayTeam.name}`);
      assert.equal(fixture.homeTeam.logoUrl, null);
      assert.equal(fixture.awayTeam.logoUrl, null);
    }
  }

  // 5. Verify v1.1 public HTML: inline SVG TeamBadge, all 7 PL clubs zh-TW, ZERO /transfer-news dead links, ZERO crest leaks
  const pagesToCheck = [
    "/",
    "/leagues",
    "/about",
    "/matches",
    "/matches/premier-league",
    "/matches/laliga",
    "/matches/serie-a",
    "/matches/bundesliga",
    "/matches/ligue-1",
    "/matches/champions-league",
    "/search?q=%E7%9A%87%E9%A6%AC",
    "/my-football",
  ];
  for (const pathname of pagesToCheck) {
    const res = await app.dispatch(new URL(pathname, app.url));
    assert.equal(res.status, 200, pathname);
    const html = await res.text();
    assert.doesNotMatch(html, /href="\/transfer-news/, `${pathname} must have NO dead /transfer-news links in v1.1-matches`);
    assert.doesNotMatch(html, /crests\.football-data\.org/, `${pathname} must not leak football-data crests`);
    if (pathname === "/" || pathname.startsWith("/matches") || pathname.startsWith("/search")) {
      assert.match(html, /即將推出/, `${pathname} should show non-clickable coming-soon nav label`);
    }
    if (pathname === "/matches/premier-league") {
      for (const zhName of ["科芬特里", "諾丁漢森林", "水晶宮", "布萊頓", "赫爾城", "里茲聯", "艾佛頓"]) {
        assert.match(html, new RegExp(zhName), `PL page must display ${zhName}`);
      }
      assert.match(html, /data-team-monogram="COV"/, "PL page must render inline SVG TeamBadge");
      assert.match(html, /<svg[^>]+viewBox="0 0 40 40"/, "inline SVG badge must be rendered");
    }
    if (pathname === "/matches/champions-league") {
      assert.match(html, /博德閃耀/);
      assert.match(html, /哥本哈根/);
    }
  }

  // Verify production-entry still strictly blocks /transfer-news, /api/news, /admin
  for (const blocked of ["/transfer-news", "/api/news", "/admin"]) {
    assert.equal((await app.dispatch(new URL(blocked, app.url))).status, 404, blocked);
  }

  // 6. Rate limit (429) on league #2 must stop fetching leagues #3..#6
  const rateLimited = await runSixLeagues({
    intervalMs: 0,
    fdHandler: (url) => {
      const code = url.pathname.split("/")[3];
      if (code === "PD") {
        return new Response(JSON.stringify({ message: "rate limit" }), { status: 429 });
      }
      return Response.json(leaguePayloads[code]);
    },
  });
  assert.equal(rateLimited.fdRequests.length, 2, "must stop fetching remaining leagues after 429");
  assert.equal(rateLimited.result.reason, "quota_rate_limited");
  assert.equal(rateLimited.result.competitionsSucceeded, 1);
  assert.equal(rateLimited.result.competitionsFailed, 5);
  assert.equal(await app.db.prepare("SELECT COUNT(*) AS n FROM fixtures").first("n"), 360, "429 must preserve existing fixtures");

  // 7. X-Requests-Available-Minute: 0 must stop fetching remaining leagues proactively
  const exhausted = await runSixLeagues({
    intervalMs: 0,
    fdHandler: (url) => {
      const code = url.pathname.split("/")[3];
      return Response.json(leaguePayloads[code], {
        headers: { "X-Requests-Available-Minute": "0", "X-RequestCounter-Reset": "30" },
      });
    },
  });
  assert.equal(exhausted.fdRequests.length, 1, "must stop when X-Requests-Available-Minute hits 0");
  assert.equal(exhausted.result.reason, "quota_rate_limited");

  // 8. Isolated per-league ingest failure (league #3 returns HTTP 500) must not block other 5 leagues
  const partialIngest = await runSixLeagues({
    intervalMs: 0,
    fdHandler: (url) => {
      const code = url.pathname.split("/")[3];
      return Response.json(leaguePayloads[code]);
    },
    ingestOverride: (index) =>
      index === 3 ? Response.json({ error: "ingest_failed" }, { status: 500 }) : null,
  });
  assert.equal(partialIngest.result.ok, false);
  assert.equal(partialIngest.result.status, "partial");
  assert.equal(partialIngest.result.competitionsSucceeded, 5);
  assert.equal(partialIngest.result.competitionsFailed, 1);
  assert.equal(partialIngest.ingestPosts.length, 6, "all 6 leagues attempted independently");
});

test("TF-11B Module 3: P0 mode remains completely healthy with zero synthetic leaks", async (t) => {
  const pkgDir = await createProductionPackage(t);
  const app = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_MATCHES_READ: "off",
      MVP_NEWS_READ: "off",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_INTEL_INGEST: "off",
    },
    pkgDir,
  );
  t.after(() => app.close());
  await seed(app.db);

  for (const pathname of ["/", "/leagues", "/about", "/matches", "/matches/premier-league", "/transfer-news", "/search?q=Player", "/my-football"]) {
    const res = await app.dispatch(new URL(pathname, app.url));
    assert.equal(res.status, 200, pathname);
    const html = await res.text();
    assert.doesNotMatch(html, /Player A|合成藍隊|合成紅隊/);
  }
});

test("TF-11B Module 4: prepare-v11.mjs outputs BOM-free JSON with crons:[] and no crest grant; matches-sync.yml has kill-switch gate", async (t) => {
  // Test prepare-v11.mjs against a temporary mock production build folder
  const resultsDir = path.resolve(root, ".test-results");
  await mkdir(resultsDir, { recursive: true });
  const tempBuild = await mkdtemp(path.resolve(resultsDir, "prod-build-"));
  const folderName = path.basename(tempBuild);
  t.after(() => rm(tempBuild, { recursive: true, force: true }));

  await mkdir(path.resolve(tempBuild, "package/server"), { recursive: true });
  await mkdir(path.resolve(tempBuild, "package/client"), { recursive: true });
  await mkdir(path.resolve(tempBuild, "package/migrations"), { recursive: true });
  await writeFile(path.resolve(tempBuild, "package/server/production.js"), "export default { fetch() { return new Response('ok'); } };\n");
  await writeFile(
    path.resolve(tempBuild, "package/server/wrangler.public.json"),
    JSON.stringify({
      name: "tw-football-production",
      account_id: "62de04a2ef811663c77861fddfd535b0",
      main: "production.js",
      compatibility_date: "2026-05-15",
      compatibility_flags: ["nodejs_compat"],
      no_bundle: true,
      workers_dev: true,
      preview_urls: false,
      routes: [],
      triggers: { crons: ["0 * * * *"] },
      assets: { binding: "ASSETS", directory: "../client", run_worker_first: true },
      d1_databases: [{ binding: "DB", database_name: "tw-football-production-db", database_id: "16d5f4a0-bd18-4974-bc47-d91b58d6b3e7", migrations_dir: "../migrations" }],
      vars: {
        MVP_STAGE: "production",
        P0_PUBLIC: "enabled",
        MVP_MATCHES_READ: "off",
        MVP_NEWS_READ: "off",
        MVP_MATCHES_SYNC: "off",
        MVP_NEWS_INTEL_INGEST: "off",
        MVP_MATCHES_CREST_GRANT: "football-data-approved",
        CUSTOM_KEEP_VAR: "preserved",
      },
    }, null, 2) + "\n",
  );

  const outPath = path.resolve(tempBuild, "wrangler.v11.json");
  const grantUntil = new Date(Date.now() + 90 * 86400_000).toISOString();
  execFileSync(
    process.execPath,
    [
      path.resolve(root, "scripts/mvp/prepare-v11.mjs"),
      "--build-folder",
      folderName,
      "--grant-ref",
      "tf11b-test-grant",
      "--grant-until",
      grantUntil,
      "--out",
      outPath,
      "--skip-dry-run",
    ],
    { cwd: root, windowsHide: true, encoding: "utf8" },
  );

  const rawBytes = await readFile(outPath);
  assert.ok(
    !(rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf),
    "wrangler.v11.json must NOT contain UTF-8 BOM",
  );
  const parsed = JSON.parse(rawBytes.toString("utf8"));
  assert.deepEqual(parsed.triggers, { crons: [] });
  assert.equal(parsed.vars.CUSTOM_KEEP_VAR, "preserved");
  assert.equal(parsed.vars.MVP_RELEASE_MODE, "v1.1-matches");
  assert.equal(parsed.vars.MVP_MATCHES_READ, "enabled");
  assert.equal(parsed.vars.MVP_NEWS_READ, "off");
  assert.equal(parsed.vars.MVP_MATCHES_SYNC, "football-data");
  assert.equal(parsed.vars.MVP_MATCHES_GRANT_REF, "tf11b-test-grant");
  assert.equal(parsed.vars.MVP_MATCHES_GRANT_UNTIL, grantUntil);
  assert.equal("MVP_MATCHES_CREST_GRANT" in parsed.vars, false, "Clause 9.2: crest grant must be stripped");

  // Validate .github/workflows/matches-sync.yml invariants
  const workflowText = await readFile(path.resolve(root, ".github/workflows/matches-sync.yml"), "utf8");
  assert.doesNotMatch(workflowText, /\t/, "YAML must not contain tabs");
  assert.match(workflowText, /workflow_dispatch:/);
  assert.match(workflowText, /cron:\s*"0 0,12 \* \* \*"/);
  assert.match(workflowText, /MATCHES_SYNC_ENABLED/);
  assert.match(workflowText, /exit 0/);
  assert.match(workflowText, /runScheduledMatchSync/);
  assert.match(workflowText, /res\.ok !== true \|\|/);
  assert.match(workflowText, /res\.sitesStatus !== 200/);
  assert.match(workflowText, /failedCount !== 0/);
  assert.match(workflowText, /succeededCount !== requestedCount/);
  assert.match(workflowText, /res\.status === "succeeded"/);
  assert.doesNotMatch(workflowText, /echo.*\$\{\{\s*secrets\./, "never log secrets");
});

async function evaluateWorkflowGateFromFile(res, competitionsCsv = "PL,PD,SA,BL1,FL1,CL") {
  const workflowText = await readFile(path.resolve(root, ".github/workflows/matches-sync.yml"), "utf8");
  const match = workflowText.match(/const requestedList = [\s\S]*?process\.exitCode = 1;\s*\}/);
  assert.ok(match, "workflow evaluation block must exist in matches-sync.yml");
  const runner = new Function("env", "res", "console", "process", match[0]);
  const proc = { exitCode: 0 };
  const logs = [];
  runner(
    { FOOTBALL_DATA_COMPETITIONS: competitionsCsv },
    res,
    { log: (line) => logs.push(line) },
    proc,
  );
  return { exitCode: proc.exitCode, summary: JSON.parse(logs[0] ?? "{}") };
}

test("TF11B-R01 scenario 1: 6/6 leagues succeed (HTTP 200) -> res.ok true, workflow exit 0", async (t) => {
  const baseDate = new Date();
  const leaguePayloads = Object.fromEntries(
    SIX_LEAGUES.map((league) => [league.code, buildLeaguePayload(league.code, 2, baseDate)]),
  );
  const mock = installFetchMock((url) => {
    if (url.origin === INTERNAL_ORIGIN && url.pathname === INGEST_PATH) {
      return Response.json({ ok: true }, { status: 200 });
    }
    if (url.origin === "https://api.football-data.org") {
      const code = url.pathname.split("/")[3];
      return Response.json(leaguePayloads[code]);
    }
    throw new Error(`unexpected outbound call: ${url.href}`);
  });
  t.after(() => mock.restore());

  const res = await runScheduledMatchSync(
    {
      ...v11Bindings(),
      FOOTBALL_DATA_KEY: "synthetic-fd-key",
      FOOTBALL_DATA_COMPETITIONS: "PL,PD,SA,BL1,FL1,CL",
      SITES_INTERNAL_BASE_URL: INTERNAL_ORIGIN,
    },
    baseDate,
    { clock: () => baseDate, sleep: async () => {}, footballDataRequestIntervalMs: 0 },
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, "succeeded");
  assert.equal(res.sitesStatus, 200);
  assert.equal(res.competitionsRequested, 6);
  assert.equal(res.competitionsSucceeded, 6);
  assert.equal(res.competitionsFailed, 0);

  const wf = await evaluateWorkflowGateFromFile(res);
  assert.equal(wf.exitCode, 0);
  assert.equal(wf.summary.competitionsSucceeded, 6);
  assert.equal(wf.summary.competitionsFailed, 0);
});

test("TF11B-R01 scenario 2: 5/6 succeed and 1/6 fetch fails with HTTP 200 ingest -> res.ok false, workflow exit 1", async (t) => {
  const baseDate = new Date();
  const leaguePayloads = Object.fromEntries(
    SIX_LEAGUES.map((league) => [league.code, buildLeaguePayload(league.code, 2, baseDate)]),
  );
  const mock = installFetchMock((url) => {
    if (url.origin === INTERNAL_ORIGIN && url.pathname === INGEST_PATH) {
      return Response.json({ ok: true }, { status: 200 });
    }
    if (url.origin === "https://api.football-data.org") {
      const code = url.pathname.split("/")[3];
      if (code === "CL") {
        return new Response(JSON.stringify({ message: "upstream 500" }), { status: 500 });
      }
      return Response.json(leaguePayloads[code]);
    }
    throw new Error(`unexpected outbound call: ${url.href}`);
  });
  t.after(() => mock.restore());

  const res = await runScheduledMatchSync(
    {
      ...v11Bindings(),
      FOOTBALL_DATA_KEY: "synthetic-fd-key",
      FOOTBALL_DATA_COMPETITIONS: "PL,PD,SA,BL1,FL1,CL",
      SITES_INTERNAL_BASE_URL: INTERNAL_ORIGIN,
    },
    baseDate,
    { clock: () => baseDate, sleep: async () => {}, footballDataRequestIntervalMs: 0 },
  );

  assert.equal(res.ok, false, "1 failed fetch must set res.ok=false even when all ingests return HTTP 200");
  assert.equal(res.status, "partial");
  assert.equal(res.sitesStatus, 200);
  assert.equal(res.reason, "provider_5xx");
  assert.equal(res.competitionsRequested, 6);
  assert.equal(res.competitionsSucceeded, 5);
  assert.equal(res.competitionsFailed, 1);

  const wf = await evaluateWorkflowGateFromFile(res);
  assert.equal(wf.exitCode, 1, "workflow must fail on 5/6 partial sync");
  assert.equal(wf.summary.ok, false);
  assert.equal(wf.summary.competitionsFailed, 1);
});

test("TF11B-R01 scenario 3: 0/6 fetch fail with HTTP 200 ingest -> res.ok false, res.status failed, workflow exit 1", async (t) => {
  const baseDate = new Date();
  const mock = installFetchMock((url) => {
    if (url.origin === INTERNAL_ORIGIN && url.pathname === INGEST_PATH) {
      return Response.json({ ok: true }, { status: 200 });
    }
    if (url.origin === "https://api.football-data.org") {
      return new Response(JSON.stringify({ message: "upstream 500" }), { status: 500 });
    }
    throw new Error(`unexpected outbound call: ${url.href}`);
  });
  t.after(() => mock.restore());

  const res = await runScheduledMatchSync(
    {
      ...v11Bindings(),
      FOOTBALL_DATA_KEY: "synthetic-fd-key",
      FOOTBALL_DATA_COMPETITIONS: "PL,PD,SA,BL1,FL1,CL",
      SITES_INTERNAL_BASE_URL: INTERNAL_ORIGIN,
    },
    baseDate,
    { clock: () => baseDate, sleep: async () => {}, footballDataRequestIntervalMs: 0 },
  );

  assert.equal(res.ok, false);
  assert.equal(res.status, "failed");
  assert.equal(res.sitesStatus, 200);
  assert.equal(res.reason, "provider_5xx");
  assert.equal(res.competitionsRequested, 6);
  assert.equal(res.competitionsSucceeded, 0);
  assert.equal(res.competitionsFailed, 6);

  const wf = await evaluateWorkflowGateFromFile(res);
  assert.equal(wf.exitCode, 1, "workflow must fail on 0/6 sync");
  assert.equal(wf.summary.status, "failed");
  assert.equal(wf.summary.competitionsSucceeded, 0);
  assert.equal(wf.summary.competitionsFailed, 6);
});

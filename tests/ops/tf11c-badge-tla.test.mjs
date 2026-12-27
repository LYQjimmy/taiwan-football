import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { localService, migrate, site } from "../../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const THIRTEEN_MISSING_CLUBS = [
  { api: "Levante UD", zh: "萊萬特", tla: "LEV", aliases: ["萊萬特", "Levante"] },
  { api: "Real Racing Club de Santander", zh: "桑坦德競技", tla: "RAC", aliases: ["桑坦德", "桑坦德競技", "Racing Santander"] },
  { api: "Málaga CF", zh: "馬拉加", tla: "MAL", aliases: ["馬拉加", "Malaga"] },
  { api: "Bologna FC 1909", zh: "波隆那", tla: "BOL", aliases: ["波隆那", "博洛尼亞", "Bologna"] },
  { api: "SV 07 Elversberg", zh: "艾費斯堡", tla: "ELV", aliases: ["艾費斯堡", "埃爾弗斯貝格", "Elversberg"] },
  { api: "ES Troyes AC", zh: "特魯瓦", tla: "TRO", aliases: ["特魯瓦", "Troyes"] },
  { api: "Stade Rennais FC 1901", zh: "雷恩", tla: "REN", aliases: ["雷恩", "Rennes", "Stade Rennais"] },
  { api: "Le Mans FC", zh: "勒芒", tla: "LEM", aliases: ["勒芒", "Le Mans"] },
  { api: "Racing Club de Lens", zh: "朗斯", tla: "LEN", aliases: ["朗斯", "RC Lens", "Lens"] },
  { api: "PAE AEK", zh: "AEK雅典", tla: "AEK", aliases: ["AEK雅典", "雅典AEK", "AEK Athens"] },
  { api: "Club Brugge KV", zh: "布魯日", tla: "CLU", aliases: ["布魯日", "Club Brugge"] },
  { api: "Sabah FK", zh: "薩巴赫", tla: "SAB", aliases: ["薩巴赫", "Sabah"] },
  { api: "Viking FK", zh: "維京", tla: "VIK", aliases: ["維京", "Viking"] },
];

const PREMIER_LEAGUE_28_TLAS = [
  ["Arsenal FC", "ARS"],
  ["Aston Villa FC", "AVL"],
  ["Brighton & Hove Albion FC", "BHA"],
  ["AFC Bournemouth", "BOU"],
  ["Brentford FC", "BRE"],
  ["Burnley FC", "BUR"],
  ["Chelsea FC", "CHE"],
  ["Coventry City FC", "COV"],
  ["Crystal Palace FC", "CRY"],
  ["Everton FC", "EVE"],
  ["Fulham FC", "FUL"],
  ["Hull City AFC", "HUL"],
  ["Ipswich Town FC", "IPS"],
  ["Leeds United FC", "LEE"],
  ["Leicester City FC", "LEI"],
  ["Liverpool FC", "LIV"],
  ["Luton Town FC", "LUT"],
  ["Manchester City FC", "MCI"],
  ["Middlesbrough FC", "MID"],
  ["Manchester United FC", "MUN"],
  ["Newcastle United FC", "NEW"],
  ["Nottingham Forest FC", "NFO"],
  ["Sheffield United FC", "SHU"],
  ["Southampton FC", "SOU"],
  ["Sunderland AFC", "SUN"],
  ["Tottenham Hotspur FC", "TOT"],
  ["West Ham United FC", "WHU"],
  ["Wolverhampton Wanderers FC", "WOL"],
];

function srgbToLinear(channel) {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex) {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function badgeSignature(visual) {
  return JSON.stringify({
    shape: visual.shape,
    pattern: visual.pattern,
    primary: visual.primary,
    secondary: visual.secondary,
    accent: visual.accent ?? null,
    accent2: visual.accent2 ?? null,
    border: visual.border ?? null,
    ring: visual.ring ?? null,
    needsPlate: Boolean(visual.needsPlate),
  });
}

async function createProductionPackage(t) {
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const dir = await mkdtemp(path.resolve(root, ".test-results/tf11c-prod-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(path.resolve(root, "dist/server"), path.resolve(dir, "server"), { recursive: true });
  await cp(path.resolve(root, "dist/client"), path.resolve(dir, "client"), { recursive: true });
  await cp(path.resolve(root, "config/mvp/production-entry.js"), path.resolve(dir, "server/production.js"));
  const built = JSON.parse(await readFile(path.resolve(dir, "server/wrangler.json"), "utf8"));
  await writeFile(
    path.resolve(dir, "server/wrangler.json"),
    JSON.stringify({ ...built, main: "production.js" }, null, 2) + "\n",
  );
  return dir;
}

test("TF-11C Item 1: 13 missing clubs translate to Taiwan zh-TW, match aliases, and normalize founding years without breaking leading years", async () => {
  const teamNames = await localService("lib/matches/team-names.ts");
  const normalize = await localService("lib/matches/normalize.ts");
  const teamColors = await localService("lib/matches/team-colors.ts");
  const searchUtils = await localService("lib/search-utils.ts");

  for (const club of THIRTEEN_MISSING_CLUBS) {
    assert.equal(
      teamNames.resolveChineseTeamName(club.api),
      club.zh,
      `${club.api} must resolve to ${club.zh}`,
    );
    assert.equal(
      teamNames.displayTeamName({ name: club.api, nameZh: null }),
      club.zh,
      `displayTeamName fallback for ${club.api}`,
    );
    const visual = teamColors.resolveTeamBadgeVisual(club.api);
    assert.equal(visual.monogram, club.tla, `${club.api} TLA must be ${club.tla}`);
    assert.match(visual.monogram, /^[A-Z0-9]{3}$/);
    // Ensure every club is explicitly curated (not hash fallback)
    const key = normalize.canonicalTeamKey(club.api);
    assert.ok(
      key in teamColors.TEAM_BADGE_COLORS,
      `${club.api} (key=${key}) must exist in TEAM_BADGE_COLORS`,
    );

    for (const alias of club.aliases) {
      const hits = searchUtils.searchTeams(alias, []);
      assert.ok(
        hits.some((entry) => entry.canonicalKey === key),
        `searchTeams(${JSON.stringify(alias)}) should include ${key}`,
      );
    }
  }

  // Trailing 4-digit founding year stripping vs leading-year preservation
  assert.equal(normalize.canonicalTeamKey("Bologna FC 1909"), "bologna");
  assert.equal(normalize.canonicalTeamKey("Stade Rennais FC 1901"), "rennes");
  assert.equal(normalize.canonicalTeamKey("Real Racing Club de Santander"), "racing santander");
  assert.equal(normalize.canonicalTeamKey("Racing Club de Santander"), "racing santander");
  assert.equal(normalize.canonicalTeamKey("TSG 1899 Hoffenheim"), "hoffenheim");
  assert.equal(normalize.canonicalTeamKey("1860 Munich"), "1860 munich", "must preserve leading founding year");
  assert.ok(normalize.canonicalTeamKey("1860 Munich").includes("1860"));

  // Preserved contracts: Wrexham stays untranslated; #-scoped keys do not inherit translations
  assert.equal(teamNames.resolveChineseTeamName("Wrexham AFC"), null);
  assert.equal(
    teamNames.displayTeamName({
      name: "Levante UD",
      nameZh: null,
      canonicalKey: "levante#football_data:999",
    }),
    "Levante UD",
  );
});

test("TF-11C Item 2: Premier League 28 official broadcast TLAs and LaLiga/Big-5/UCL disambiguation", async () => {
  const teamColors = await localService("lib/matches/team-colors.ts");
  const normalize = await localService("lib/matches/normalize.ts");

  for (const [clubName, expectedTla] of PREMIER_LEAGUE_28_TLAS) {
    const visual = teamColors.resolveTeamBadgeVisual(clubName);
    assert.equal(visual.monogram, expectedTla, `${clubName} must use official PL TLA ${expectedTla}`);
    assert.match(visual.monogram, /^[A-Z0-9]{3}$/);
  }

  // LaLiga screenshot supplement
  const ath = teamColors.resolveTeamBadgeVisual("Athletic Club");
  assert.equal(ath.monogram, "ATH", "Athletic Club must stay ATH (not BIL)");
  const elc = teamColors.resolveTeamBadgeVisual("Elche CF");
  assert.equal(elc.monogram, "ELC", "Elche CF must stay ELC");
  const dep = teamColors.resolveTeamBadgeVisual("Deportivo de La Coruña");
  assert.equal(dep.monogram, "DEP", "Deportivo de La Coruña must be DEP (not DEC)");
  assert.equal(dep.pattern, "stripes");
  assert.equal(dep.primary, "#0055A4");
  assert.equal(dep.secondary, "#FFFFFF");
  assert.ok(normalize.canonicalTeamKey("Deportivo de La Coruña") in teamColors.TEAM_BADGE_COLORS);

  const lev = teamColors.resolveTeamBadgeVisual("Levante UD");
  assert.equal(lev.monogram, "LEV");
  assert.equal(lev.pattern, "stripes");
  assert.equal(lev.primary, "#003C8F");
  assert.equal(lev.secondary, "#9E1B32");
  assert.equal(lev.accent, "#5C2D91");

  const rac = teamColors.resolveTeamBadgeVisual("Real Racing Club de Santander");
  assert.equal(rac.monogram, "RAC");
  assert.equal(rac.primary, "#007A33");
  assert.equal(rac.secondary, "#FFFFFF");

  const mal = teamColors.resolveTeamBadgeVisual("Málaga CF");
  assert.equal(mal.monogram, "MAL");
  assert.equal(mal.pattern, "stripes");
  assert.equal(mal.primary, "#009FE3");
  assert.equal(mal.secondary, "#FFFFFF");

  // Non-colliding Big-5 broadcast codes (BAR/BAY instead of FCB, etc.)
  assert.equal(teamColors.resolveTeamBadgeVisual("FC Barcelona").monogram, "BAR");
  assert.equal(teamColors.resolveTeamBadgeVisual("FC Bayern München").monogram, "BAY");
  assert.equal(teamColors.resolveTeamBadgeVisual("Holstein Kiel").monogram, "KIE");
  assert.equal(teamColors.resolveTeamBadgeVisual("Stade Brestois 29").monogram, "BST");
  assert.equal(teamColors.resolveTeamBadgeVisual("RC Lens").monogram, "LEN");
  assert.equal(teamColors.resolveTeamBadgeVisual("FC Red Bull Salzburg").monogram, "SAL");

  // Fallback stripping for unknown European-prefixed clubs
  const unknown = teamColors.deriveTeamMonogram("PAE Olympian Club");
  assert.match(unknown, /^[A-Z0-9]{3}$/);
  assert.notEqual(unknown, "PAE");
});

test("TF-11C Item 3: De-clashing signatures, WCAG AA >= 4.5:1 across all palettes, pure inline SVG", async () => {
  const teamColors = await localService("lib/matches/team-colors.ts");

  const clashGroups = [
    ["Manchester United FC", "Nottingham Forest FC"],
    ["Arsenal FC", "Liverpool FC"],
    ["Manchester City FC", "Coventry City FC"],
    ["Tottenham Hotspur FC", "Fulham FC", "Leeds United FC"],
    ["Aston Villa FC", "West Ham United FC", "Burnley FC"],
  ];

  for (const group of clashGroups) {
    const seen = new Map();
    for (const club of group) {
      const sig = badgeSignature(teamColors.resolveTeamBadgeVisual(club));
      assert.equal(
        seen.has(sig),
        false,
        `Visual clash between ${club} and ${seen.get(sig)} in group [${group.join(", ")}]`,
      );
      seen.set(sig, club);
    }
  }

  // Every curated entry must emit 3-char uppercase alphanumeric monogram & meet WCAG AA >= 4.5:1
  const plateBg = "#0F1716";
  const plateText = "#FFFFFF";
  assert.ok(contrastRatio(plateText, plateBg) >= 4.5);

  const lowContrast = [];
  for (const [key, entry] of Object.entries(teamColors.TEAM_BADGE_COLORS)) {
    const visual = teamColors.resolveTeamBadgeVisual(key, null, key);
    assert.match(visual.monogram, /^[A-Z0-9]{3}$/, `${key} monogram ${visual.monogram}`);
    if (!visual.needsPlate) {
      const ratio = contrastRatio(visual.text, visual.primary);
      if (ratio < 4.5) {
        lowContrast.push(`${key}: ${visual.text} on ${visual.primary} = ${ratio.toFixed(2)}:1`);
      }
    }
  }
  assert.deepEqual(lowContrast, [], `Curated badges below WCAG AA 4.5:1:\n${lowContrast.join("\n")}`);

  // Pure inline SVG & zero external URLs in TeamBadge.tsx
  const badgeSource = await readFile(path.resolve(root, "app/components/TeamBadge.tsx"), "utf8");
  assert.doesNotMatch(badgeSource, /crests\.football-data\.org|api-sports\.io/);
  assert.match(badgeSource, /<svg/);
  assert.match(badgeSource, /rgba\(15,\s*23,\s*22,\s*0\.92\)/);
});

test("TF-11C read-time zh-TW enrichment & Clause 9.2 for the 13 clubs on Miniflare", async (t) => {
  const pkgDir = await createProductionPackage(t);
  const app = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.1-matches",
      MVP_MATCHES_READ: "enabled",
      MVP_NEWS_READ: "off",
      MVP_MATCHES_SYNC: "football-data",
      MVP_NEWS_INTEL_INGEST: "off",
      MVP_MATCHES_GRANT_REF: "tf11c-fd-grant",
      MVP_MATCHES_GRANT_UNTIL: new Date(Date.now() + 3600_000).toISOString(),
    },
    pkgDir,
  );
  t.after(() => app.close());
  await migrate(app.db);

  const nowIso = new Date().toISOString();
  const futureIso = new Date(Date.now() + 3 * 86400_000).toISOString();
  const stmts = [
    app.db.prepare(
      "INSERT OR IGNORE INTO competitions (competition_id, slug, name, name_zh, category, display_order, enabled, api_football_id, football_data_code, logo_url, created_at, updated_at) VALUES ('cmp_champions_league', 'champions-league', 'UEFA Champions League', '歐洲冠軍聯賽', 'international_club', 6, 1, 2, 'CL', NULL, ?, ?)",
    ).bind(nowIso, nowIso),
  ];

  // Insert all 13 missing clubs + Deportivo with NULL name_zh to verify read-time override
  const sample = [
    ...THIRTEEN_MISSING_CLUBS,
    { api: "Deportivo de La Coruña", zh: "拉科魯尼亞", tla: "DEP" },
  ];
  for (let i = 0; i < sample.length; i += 1) {
    stmts.push(
      app.db.prepare(
        "INSERT INTO teams (team_id, canonical_key, name, name_zh, logo_url, football_data_id, translation_status, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, 'missing', ?, ?)",
      ).bind(
        `tf11c_t_${i}`,
        `raw_${i}`,
        sample[i].api,
        `https://crests.football-data.org/${9000 + i}.png`,
        String(9000 + i),
        nowIso,
        nowIso,
      ),
    );
  }
  for (let i = 0; i < sample.length; i += 2) {
    stmts.push(
      app.db.prepare(
        "INSERT INTO fixtures (fixture_id, football_data_match_id, competition_id, home_team_id, away_team_id, kickoff_at, status, round, primary_provider, provider_updated_at, last_synced_at, created_at, updated_at) VALUES (?, ?, 'cmp_champions_league', ?, ?, ?, 'scheduled', 'League Phase', 'football_data', ?, ?, ?, ?)",
      ).bind(
        `tf11c_f_${i}`,
        String(99000 + i),
        `tf11c_t_${i}`,
        `tf11c_t_${i + 1}`,
        futureIso,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
      ),
    );
  }
  await app.db.batch(stmts);

  const apiRes = await app.dispatch(new URL("/api/matches?competition=champions-league", app.url));
  assert.equal(apiRes.status, 200);
  const apiJson = await apiRes.json();
  assert.doesNotMatch(JSON.stringify(apiJson), /crests\.football-data\.org/);

  const seenZh = new Map();
  for (const fx of apiJson.fixtures) {
    seenZh.set(fx.homeTeam.name, fx.homeTeam.nameZh);
    seenZh.set(fx.awayTeam.name, fx.awayTeam.nameZh);
    assert.equal(fx.homeTeam.logoUrl, null);
    assert.equal(fx.awayTeam.logoUrl, null);
  }
  for (const club of sample) {
    assert.equal(seenZh.get(club.api), club.zh, `API read-time zh-TW for ${club.api}`);
  }

  const html = await (await app.dispatch(new URL("/matches/champions-league", app.url))).text();
  assert.doesNotMatch(html, /crests\.football-data\.org/);
  for (const club of sample) {
    assert.match(html, new RegExp(club.zh), `HTML must contain ${club.zh}`);
    assert.match(html, new RegExp(`data-team-monogram="${club.tla}"`), `HTML must render ${club.tla}`);
  }
});

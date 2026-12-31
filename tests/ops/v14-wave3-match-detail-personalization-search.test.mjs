import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { localService, migrate, site } from "../../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Wave 3 (unit): merged favorites .ics dedup/folding, strict favorites JSON import/export validation, and broadcast platform search filtering", async () => {
  const icsMod = await localService("lib/matches/ics.ts");
  const favMod = await localService("lib/favorites.ts");
  const searchUtils = await localService("lib/search-utils.ts");

  // 1. Merged favorites .ics deduplicates identical fixture IDs and folds <= 75 UTF-8 bytes
  const sharedFixture = {
    id: "fix_overlap_01",
    kickoffAt: "2026-12-27T19:45:00.000Z",
    status: "scheduled",
    round: "Matchday 18",
    competitionNameZh: "英格蘭超級聯賽",
    competitionShortName: "英超",
    competitionSlug: "premier-league",
    homeTeamName: "兵工廠",
    awayTeamName: "利物浦",
    broadcastNote: "愛爾達體育台（ELTA.tv）、中華電信 MOD",
  };
  const secondFixture = {
    id: "fix_laliga_02",
    kickoffAt: "2026-12-28T20:00:00.000Z",
    status: "postponed",
    round: "Matchday 19",
    competitionNameZh: "西班牙甲級聯賽",
    competitionShortName: "西甲",
    competitionSlug: "laliga",
    homeTeamName: "皇家馬德里",
    awayTeamName: "巴塞隆納",
    broadcastNote: "DAZN Taiwan",
  };
  const ics = icsMod.buildMergedFavoritesIcs({
    fixtures: [sharedFixture, sharedFixture, secondFixture],
    label: "我的收藏賽程",
    siteUrl: "https://football-competition-guide-tw.jimmy484002.chatgpt.site",
  });
  const veventCount = (ics.match(/BEGIN:VEVENT/g) ?? []).length;
  assert.equal(veventCount, 2, "duplicate fixture id must be deduplicated");
  assert.match(ics, /TZID:Asia\/Taipei/);
  assert.match(ics, /DAZN Taiwan/);
  assert.match(ics, /STATUS:TENTATIVE/);
  for (const line of ics.split("\r\n")) {
    assert.ok(
      Buffer.byteLength(line, "utf8") <= 75,
      `ICS line exceeded 75 bytes: ${line}`,
    );
  }

  // 2. Favorites JSON backup round-trip and strict schema/security validation
  const exported = favMod.exportFavoritesBackupJson({
    version: 1,
    competitions: ["premier-league", "laliga"],
    teams: [{ key: "arsenal", name: "Arsenal FC", nameZh: "兵工廠" }],
    updatedAt: "2026-12-31T00:00:00.000Z",
  });
  const imported = favMod.parseAndValidateFavoritesImport(exported);
  assert.equal(imported.ok, true);
  assert.deepEqual(imported.state.competitions, ["premier-league", "laliga"]);
  assert.equal(imported.state.teams.length, 1);
  assert.equal(imported.state.teams[0].key, "arsenal");

  // Reject malformed, oversized, prototype-polluting, or invalid-schema JSON
  assert.equal(favMod.parseAndValidateFavoritesImport("{broken").ok, false);
  assert.equal(favMod.parseAndValidateFavoritesImport("[]").ok, false);
  assert.equal(
    favMod.parseAndValidateFavoritesImport(
      '{"version":1,"competitions":[],"teams":[],"__proto__":{"polluted":true}}',
    ).ok,
    false,
  );
  assert.equal(
    favMod.parseAndValidateFavoritesImport(
      JSON.stringify({ version: 2, competitions: [], teams: [] }),
    ).ok,
    false,
  );
  assert.equal(
    favMod.parseAndValidateFavoritesImport(
      JSON.stringify({ version: 1, competitions: ["nonexistent-league"], teams: [] }),
    ).ok,
    false,
  );
  assert.equal(
    favMod.parseAndValidateFavoritesImport("x".repeat(favMod.FAVORITES_IMPORT_MAX_BYTES + 10)).ok,
    false,
  );

  // P2-01: Oversized backup file MUST be rejected by file.size pre-check BEFORE calling file.text()
  let textCalled = false;
  const oversizedFileResult = await favMod.readAndValidateFavoritesBackupFile({
    size: favMod.FAVORITES_IMPORT_MAX_BYTES + 1,
    async text() {
      textCalled = true;
      return "{}";
    },
  });
  assert.equal(oversizedFileResult.ok, false);
  assert.equal(textCalled, false, "P2-01: file.text() must NOT be called when file.size exceeds cap");

  // 3. Broadcast platform search filtering aligns with 2026/27 Taiwan rights
  const sampleFixtures = [
    {
      id: "f_pl",
      kickoffAt: "2026-12-27T12:30:00.000Z",
      status: "scheduled",
      round: null,
      competition: { id: "c1", slug: "premier-league", shortName: "英超", name: "Premier League", nameZh: "英格蘭超級聯賽", category: "domestic_league" },
      homeTeam: { id: "t1", name: "Arsenal FC", nameZh: "兵工廠", logoUrl: null },
      awayTeam: { id: "t2", name: "Liverpool FC", nameZh: "利物浦", logoUrl: null },
    },
    {
      id: "f_pd",
      kickoffAt: "2026-12-27T20:00:00.000Z",
      status: "scheduled",
      round: null,
      competition: { id: "c2", slug: "laliga", shortName: "西甲", name: "LaLiga", nameZh: "西班牙甲級聯賽", category: "domestic_league" },
      homeTeam: { id: "t3", name: "Real Madrid CF", nameZh: "皇家馬德里", logoUrl: null },
      awayTeam: { id: "t4", name: "FC Barcelona", nameZh: "巴塞隆納", logoUrl: null },
    },
    {
      id: "f_bl1",
      kickoffAt: "2026-12-27T14:30:00.000Z",
      status: "scheduled",
      round: null,
      competition: { id: "c3", slug: "bundesliga", shortName: "德甲", name: "Bundesliga", nameZh: "德國甲級聯賽", category: "domestic_league" },
      homeTeam: { id: "t5", name: "FC Bayern München", nameZh: "拜仁慕尼黑", logoUrl: null },
      awayTeam: { id: "t6", name: "Borussia Dortmund", nameZh: "多特蒙德", logoUrl: null },
    },
  ];

  assert.deepEqual(
    searchUtils.filterFixturesByBroadcastPlatform(sampleFixtures, "dazn").map((f) => f.id),
    ["f_pd"],
  );
  assert.deepEqual(
    searchUtils.filterFixturesByBroadcastPlatform(sampleFixtures, "hami").map((f) => f.id),
    ["f_bl1"],
    "Hami Video must exclude Premier League (no rights) and LaLiga (DAZN exclusive)",
  );
  assert.deepEqual(
    searchUtils.filterFixturesByBroadcastPlatform(sampleFixtures, "elta").map((f) => f.id),
    ["f_pl", "f_bl1"],
  );
});

test("Wave 3 (Miniflare E2E): single match detail (Clause 9.1 revoke + 9.2 crest mask + JSON-LD + upcoming), My Football UI, and Search broadcast + guides flag isolation", async (t) => {
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const pkgDir = await mkdtemp(path.resolve(root, ".test-results/wave3-v14-pkg-"));
  const persistDir = await mkdtemp(path.resolve(root, ".test-results/wave3-v14-db-"));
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

  const v13Bindings = {
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.3-full",
    MVP_MATCHES_READ: "enabled",
    MVP_MATCHES_SYNC: "football-data",
    MVP_MATCHES_GRANT_REF: "wave3_v14_grant_01",
    MVP_MATCHES_GRANT_UNTIL: "2099-06-01T00:00:00.000Z",
    MVP_NEWS_READ: "multi-source",
    MVP_NEWS_INTEL_INGEST: "off",
    MVP_GUIDES_ENABLED: "enabled",
  };

  const app = await site(v13Bindings, pkgDir, persistDir);
  try {
    await migrate(app.db);
    const future1 = new Date(Date.now() + 2 * 24 * 3600_000).toISOString();
    const future2 = new Date(Date.now() + 5 * 24 * 3600_000).toISOString();
    const future3 = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const nowIso = new Date().toISOString();

    await app.db.batch([
      app.db
        .prepare(
          "INSERT INTO teams(team_id, canonical_key, name, name_zh, logo_url, football_data_id, translation_status) VALUES (?, ?, ?, ?, ?, ?, 'verified')",
        )
        .bind("t_ars", "arsenal", "Arsenal FC", "兵工廠", "https://crests.football-data.org/57.png", "57"),
      app.db
        .prepare(
          "INSERT INTO teams(team_id, canonical_key, name, name_zh, logo_url, football_data_id, translation_status) VALUES (?, ?, ?, ?, ?, ?, 'verified')",
        )
        .bind("t_liv", "liverpool", "Liverpool FC", "利物浦", "https://crests.football-data.org/64.png", "64"),
      app.db
        .prepare(
          "INSERT INTO teams(team_id, canonical_key, name, name_zh, logo_url, football_data_id, translation_status) VALUES (?, ?, ?, ?, ?, ?, 'verified')",
        )
        .bind("t_rm", "real madrid", "Real Madrid CF", "皇家馬德里", "https://crests.football-data.org/86.png", "86"),
      app.db
        .prepare(
          "INSERT INTO teams(team_id, canonical_key, name, name_zh, logo_url, football_data_id, translation_status) VALUES (?, ?, ?, ?, ?, ?, 'verified')",
        )
        .bind("t_fcb", "barcelona", "FC Barcelona", "巴塞隆納", "https://crests.football-data.org/81.png", "81"),
      app.db
        .prepare(
          "INSERT INTO fixtures(fixture_id, competition_id, home_team_id, away_team_id, kickoff_at, status, round, primary_provider, last_synced_at) VALUES (?, ?, ?, ?, ?, 'scheduled', ?, 'football_data', ?)",
        )
        .bind("fix_pl_main", "cmp_premier_league", "t_ars", "t_liv", future1, "Matchday 20", nowIso),
      app.db
        .prepare(
          "INSERT INTO fixtures(fixture_id, competition_id, home_team_id, away_team_id, kickoff_at, status, round, primary_provider, last_synced_at) VALUES (?, ?, ?, ?, ?, 'scheduled', ?, 'football_data', ?)",
        )
        .bind("fix_pl_next", "cmp_premier_league", "t_ars", "t_rm", future2, "Matchday 21", nowIso),
      app.db
        .prepare(
          "INSERT INTO fixtures(fixture_id, competition_id, home_team_id, away_team_id, kickoff_at, status, round, primary_provider, last_synced_at) VALUES (?, ?, ?, ?, ?, 'scheduled', ?, 'football_data', ?)",
        )
        .bind("fix_pd_clasico", "cmp_laliga", "t_rm", "t_fcb", future3, "Matchday 22", nowIso),
    ]);

    // 1. Single match detail page returns 200, private no-store, zero football-data crest URLs, SportsEvent JSON-LD, broadcast source, upcoming preview, related guides
    const detailRes = await app.dispatch(
      new URL("/matches/premier-league/fix_pl_main", app.url),
    );
    assert.equal(detailRes.status, 200);
    assert.match(detailRes.headers.get("cache-control") ?? "", /private,\s*no-store/);
    const detailHtml = await detailRes.text();
    assert.match(detailHtml, /兵工廠/);
    assert.match(detailHtml, /利物浦/);
    assert.match(detailHtml, /"@type":"SportsEvent"/);
    assert.match(detailHtml, /https:\/\/eltaott\.tv\/customer\/announcement_content\/51/);
    assert.match(detailHtml, /fix_pl_next/);
    assert.match(detailHtml, /複製球迷分享文案/);
    assert.match(detailHtml, /相關台灣看球指南/);
    assert.doesNotMatch(
      detailHtml,
      /crests\.football-data\.org/i,
      "Clause 9.2: single match detail must NEVER leak football-data.org crest URLs",
    );

    // 2. Non-existent fixture -> hard 404
    assert.equal(
      (await app.dispatch(new URL("/matches/premier-league/does_not_exist", app.url))).status,
      404,
    );

    // 3. My Football page renders merged export & backup controls
    const myRes = await app.dispatch(new URL("/my-football", app.url));
    assert.equal(myRes.status, 200);
    const myHtml = await myRes.text();
    assert.match(myHtml, /匯出收藏 JSON/);
    assert.match(myHtml, /匯入收藏 JSON/);

    // 4. Search API: broadcast filter & published guides in v1.3-full
    const daznApi = await app.dispatch(new URL("/api/search?broadcast=dazn", app.url));
    assert.equal(daznApi.status, 200);
    const daznJson = await daznApi.json();
    assert.deepEqual(
      daznJson.fixtures.map((f) => f.id),
      ["fix_pd_clasico"],
    );

    const invalidBroadcastApi = await app.dispatch(
      new URL("/api/search?broadcast=pirate_stream", app.url),
    );
    assert.equal(invalidBroadcastApi.status, 400);

    const guidesApi = await app.dispatch(
      new URL("/api/search?q=%E7%86%AC%E5%A4%9C&type=guides", app.url),
    );
    assert.equal(guidesApi.status, 200);
    const guidesJson = await guidesApi.json();
    assert.equal(guidesJson.scope.guidesEnabled, true);
    assert.ok(guidesJson.guides.some((g) => g.slug === "taiwan-late-night-football-guide"));
    assert.equal(
      guidesJson.guides.some((g) => g.slug === "internal-draft-preview-not-public"),
      false,
    );

    // 5. Clause 9.1 revocation IMMEDIATELY returns hard 404 on single match detail page
    await app.db
      .prepare(
        "INSERT INTO pipeline_leases(lease_name, owner_token, acquired_at, expires_at) VALUES ('matches-grant-revoked:football-data', 'revoke_op', ?, '2099-01-01T00:00:00.000Z')",
      )
      .bind(nowIso)
      .run();
    const revokedRes = await app.dispatch(
      new URL("/matches/premier-league/fix_pl_main", app.url),
    );
    assert.equal(revokedRes.status, 404, "Clause 9.1: revoked provider must hard-404 match detail");
    assert.match(revokedRes.headers.get("cache-control") ?? "", /private,\s*no-store/);
    // Remove revocation lease for subsequent v1.1 check
    await app.db
      .prepare("DELETE FROM pipeline_leases WHERE lease_name = 'matches-grant-revoked:football-data'")
      .run();
  } finally {
    await app.close();
  }

  // 6. v1.1-matches mode: match detail hides guides (zero 404 dead links), search hides guides completely
  const v11App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.1-matches",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "football-data",
      MVP_MATCHES_GRANT_REF: "wave3_v14_grant_01",
      MVP_MATCHES_GRANT_UNTIL: "2099-06-01T00:00:00.000Z",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
    },
    pkgDir,
    persistDir,
  );
  try {
    const v11Detail = await v11App.dispatch(
      new URL("/matches/premier-league/fix_pl_main", v11App.url),
    );
    assert.equal(v11Detail.status, 200);
    const v11DetailHtml = await v11Detail.text();
    assert.doesNotMatch(v11DetailHtml, /href="\/guides/);

    const v11SearchApi = await v11App.dispatch(
      new URL("/api/search?q=%E7%86%AC%E5%A4%9C", v11App.url),
    );
    assert.equal(v11SearchApi.status, 200);
    const v11SearchJson = await v11SearchApi.json();
    assert.equal(v11SearchJson.scope.guidesEnabled, false);
    assert.equal(v11SearchJson.scope.guidesScanned, 0);
    assert.deepEqual(v11SearchJson.guides, []);

    const v11SearchPage = await (
      await v11App.dispatch(new URL("/search?q=%E7%86%AC%E5%A4%9C", v11App.url))
    ).text();
    assert.doesNotMatch(v11SearchPage, /href="\/guides/);
  } finally {
    await v11App.close();
  }
});

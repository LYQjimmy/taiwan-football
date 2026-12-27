import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let vite;
let catalog;
let normalize;
let reconcile;

before(async () => {
  vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  catalog = await vite.ssrLoadModule("/lib/matches/catalog.ts");
  normalize = await vite.ssrLoadModule("/lib/matches/normalize.ts");
  reconcile = await vite.ssrLoadModule("/lib/matches/reconcile.ts");
});

after(async () => {
  await vite?.close();
});

test("competition catalog exposes all thirteen requested routes", () => {
  assert.deepEqual(
    catalog.COMPETITIONS.map((competition) => competition.slug),
    [
      "premier-league",
      "laliga",
      "bundesliga",
      "serie-a",
      "ligue-1",
      "champions-league",
      "europa-league",
      "conference-league",
      "nations-league",
      "euro",
      "copa-america",
      "asian-cup",
      "world-cup-qualifiers",
    ],
  );
  assert.equal(new Set(catalog.COMPETITIONS.map((competition) => competition.id)).size, 13);
  assert.deepEqual(
    catalog.COMPETITIONS.filter((competition) => competition.footballDataCode).map(
      (competition) => competition.slug,
    ),
    [
      "premier-league",
      "laliga",
      "bundesliga",
      "serie-a",
      "ligue-1",
      "champions-league",
    ],
  );
});

test("UTC kickoffs are formatted with the Asia/Taipei timezone", () => {
  assert.deepEqual(normalize.formatTaipeiKickoff("2026-03-28T20:00:00.000Z"), {
    date: "3月29日 週日",
    time: "上午4:00",
  });
  assert.deepEqual(normalize.formatTaipeiKickoff("2026-10-25T00:30:00.000Z"), {
    date: "10月25日 週日",
    time: "上午8:30",
  });
});

test("provider statuses map to clear canonical disruption states", () => {
  assert.equal(normalize.mapApiFootballStatus("PST"), "postponed");
  assert.equal(normalize.mapApiFootballStatus("CANC"), "cancelled");
  assert.equal(normalize.mapApiFootballStatus("SUSP"), "suspended");
  assert.equal(normalize.mapFootballDataStatus("POSTPONED"), "postponed");
  assert.equal(normalize.mapFootballDataStatus("CANCELLED"), "cancelled");
  assert.equal(normalize.mapFootballDataStatus("SUSPENDED"), "suspended");
});

test("team aliases converge on one provider-independent canonical key", () => {
  assert.equal(normalize.canonicalTeamKey("Real Madrid CF"), "real madrid");
  assert.equal(normalize.canonicalTeamKey("Real Madrid"), "real madrid");
  assert.equal(normalize.canonicalTeamKey("FC Internazionale Milano"), "inter milan");
  assert.equal(normalize.canonicalTeamKey("Inter"), "inter milan");
});

test("same cross-provider fixture is deduplicated while separate fixtures remain distinct", () => {
  const existing = {
    competition_id: "cmp_laliga",
    home_team_id: "team_real_madrid",
    away_team_id: "team_barcelona",
    kickoff_at: "2026-08-23T19:30:00.000Z",
    status: "scheduled",
    round: "Matchday 2",
    api_football_fixture_id: "123",
    football_data_match_id: null,
  };
  assert.equal(reconcile.isFixtureDeduplicationCandidate(existing, {
    provider: "football_data",
    competitionId: "cmp_laliga",
    homeTeamId: "team_real_madrid",
    awayTeamId: "team_barcelona",
    kickoffAt: "2026-08-23T19:30:00.000Z",
    status: "scheduled",
    round: "Regular Season - 2",
  }), true);
  assert.equal(reconcile.isFixtureDeduplicationCandidate(existing, {
    provider: "football_data",
    competitionId: "cmp_laliga",
    homeTeamId: "team_real_madrid",
    awayTeamId: "team_barcelona",
    kickoffAt: "2026-08-30T19:30:00.000Z",
    status: "scheduled",
    round: "Regular Season - 2",
  }), false);
  // Proximity alone is not enough: a different round stays a different match.
  assert.equal(reconcile.isFixtureDeduplicationCandidate(existing, {
    provider: "football_data",
    competitionId: "cmp_laliga",
    homeTeamId: "team_real_madrid",
    awayTeamId: "team_barcelona",
    kickoffAt: "2026-08-24T19:30:00.000Z",
    status: "scheduled",
    round: "Regular Season - 3",
  }), false);
});

test("round compatibility uses a controlled stage map, not substring matching", () => {
  const compatible = (left, right) =>
    reconcile.roundsAreCompatible(
      reconcile.roundIdentity(left),
      reconcile.roundIdentity(right),
    );

  // "Final" is a substring of "Semi-final" and "Quarter-final", but the
  // stages are genuinely different matches.
  assert.equal(compatible("Final", "Semi-final"), false);
  assert.equal(compatible("Semi-finals - 1", "Quarter-finals - 1"), false);
  assert.equal(compatible("Quarter-final 1", "Quarter-final 2"), false);
  assert.equal(compatible("Final", "Final"), true);

  // Round numbers and knockout sizes must agree exactly.
  assert.equal(compatible("Round of 16", "Round of 32"), false);
  assert.equal(compatible("Round of 16", "Round of 16"), true);

  // Missing round or group information is never enough evidence.
  assert.equal(compatible("Matchday 5", "Matchday"), false);
  assert.equal(compatible("Group A", "Group Stage"), false);
  assert.equal(compatible("Group A - 2", "Group B - 2"), false);
  assert.equal(compatible("Group A - 2", "Group A - 2"), true);
  assert.equal(compatible("Matchday 5", "Regular Season - 5"), true);
  assert.equal(compatible("Group Stage - 2", "Group A - 2"), false);

  // Numberless league and group rounds are not a stage: they do not say which
  // round it is, so two providers agreeing on "Matchday" is still ambiguous.
  assert.equal(compatible("Matchday", "Matchday"), false);
  assert.equal(compatible("Group A", "Group A"), false);
  assert.equal(compatible("Group Stage - 2", "Group Stage - 2"), false);
  assert.equal(compatible("Group Stage", "Group Stage"), false);

  // Knockout stages are complete without a number and may merge.
  assert.equal(compatible("Final", "Final"), true);
  assert.equal(compatible("Semi-final", "Semi-final"), true);
  assert.equal(compatible("Round of 16", "Round of 16"), true);
  assert.equal(compatible("Final - 1", "Final"), false);

  // Generic stages are not complete without a number, so two providers
  // agreeing on the generic name is still ambiguous.
  assert.equal(compatible("Play-off", "Play-off"), false);
  assert.equal(compatible("Qualification", "Qualification"), false);
  assert.equal(compatible("Preliminary round", "Preliminary round"), false);
  assert.equal(compatible("Knockout stage", "Knockout stage"), false);

  // Unrecognised stages are not compared by text similarity at all.
  assert.equal(reconcile.roundIdentity("Championship Round 3"), null);
  assert.equal(reconcile.roundIdentity("Championship Final"), null);
  assert.equal(reconcile.roundIdentity(""), null);
});

test("ingest validation refuses paid-only secondary coverage and unknown competitions", () => {
  const base = {
    startedAt: "2026-08-17T00:00:00.000Z",
    completedAt: "2026-08-17T00:01:00.000Z",
    windowFrom: "2026-08-17",
    windowTo: "2026-09-28",
    requestCounts: { apiFootball: 10, footballData: 6 },
  };
  assert.throws(() => normalize.parseMatchSyncPayload({
    ...base,
    results: [{
      competitionId: "cmp_europa_league",
      provider: "football_data",
      supported: true,
      success: true,
      fixtures: [],
    }],
  }), /invalid_sync_payload/);
  assert.throws(() => normalize.parseMatchSyncPayload({
    ...base,
    results: [{
      competitionId: "cmp_world_cup",
      provider: "api_football",
      supported: true,
      success: true,
      fixtures: [],
    }],
  }), /invalid_sync_payload/);
});

test("public pages query only their competition and remain safe on provider failure", async () => {
  const publicServer = await readFile(path.join(root, "lib/matches/public.server.ts"), "utf8");
  const page = await readFile(path.join(root, "app/matches/[competition]/page.tsx"), "utf8");
  const api = await readFile(path.join(root, "app/api/matches/route.ts"), "utf8");
  assert.match(publicServer, /WHERE c\.slug = \?/);
  assert.match(publicServer, /catch \{/);
  assert.match(publicServer, /unavailable: true/);
  assert.match(page, /(?:displayTeamName\(team\)|team\.nameZh \?\? team\.name)/);
  assert.doesNotMatch(page + api, /API_FOOTBALL_KEY|FOOTBALL_DATA_KEY|x-apisports-key|X-Auth-Token/);
  assert.doesNotMatch(page + api, /api-football|football-data\.org/);
});

test("fixture cards stay compact and show only teams, crests, date, time, or status", async () => {
  const page = await readFile(path.join(root, "app/matches/[competition]/page.tsx"), "utf8");
  const styles = await readFile(path.join(root, "app/globals.css"), "utf8");
  assert.match(page, /match-card__teams/);
  assert.match(page, /match-card__schedule/);
  assert.match(page, /kickoff\.date/);
  assert.match(page, /status \? .*match-status.* : <strong>\{kickoff\.time\}<\/strong>/s);
  assert.doesNotMatch(page, /主隊|客隊|>VS<|台灣時間<\/span>/);
  assert.match(styles, /\.match-grid \{[^}]*repeat\(2, minmax\(0, 1fr\)\)/s);
  assert.match(styles, /@media \(max-width: 760px\)[\s\S]*\.match-grid \{ grid-template-columns: 1fr; \}/);
});

test("additional national-team competitions are first-class active routes", async () => {
  const page = await readFile(path.join(root, "app/matches/page.tsx"), "utf8");
  for (const name of ["歐國盃", "美洲盃", "亞洲盃", "世界盃資格賽"]) {
    assert.ok(catalog.COMPETITIONS.some((competition) => competition.shortName === name));
  }
  for (const slug of ["euro", "copa-america", "asian-cup", "world-cup-qualifiers"]) {
    assert.ok(catalog.COMPETITIONS.some((competition) => competition.slug === slug));
  }
  assert.doesNotMatch(page, /competition-card--disabled|disabled\s+key=/);
});

test("match schema separates canonical and provider IDs and tracks missing translations", async () => {
  const schema = await readFile(path.join(root, "db/schema.ts"), "utf8");
  assert.match(schema, /fixtureId: text\("fixture_id"\)\.primaryKey\(\)/);
  assert.match(schema, /apiFootballFixtureId: text\("api_football_fixture_id"\)/);
  assert.match(schema, /footballDataMatchId: text\("football_data_match_id"\)/);
  assert.match(schema, /teamId: text\("team_id"\)\.primaryKey\(\)/);
  assert.match(schema, /translationStatus: text\("translation_status"\)/);
});

test("incremental D1 migration preserves News V1 and creates optimized match tables", async () => {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  for (const migration of [
    "drizzle/0000_lush_power_pack.sql",
    "drizzle/0001_news_system_v1.sql",
    "drizzle/0002_smiling_dreaming_celestial.sql",
  ]) {
    const sql = await readFile(path.join(root, migration), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) database.exec(statement);
    }
  }
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM competitions").get().count,
    9,
  );
  assert.ok(database.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'news_articles'",
  ).get());
  assert.ok(database.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'fixtures'",
  ).get());
  const plan = database.prepare(`
    EXPLAIN QUERY PLAN
    SELECT * FROM fixtures
    WHERE competition_id = ? AND status = ? AND kickoff_at >= ?
  `).all("cmp_laliga", "scheduled", "2026-08-17T00:00:00.000Z");
  assert.match(JSON.stringify(plan), /fixtures_competition_status_kickoff_idx/);
  database.close();
});

test("sidecar keeps provider keys in headers and records the single/double-season request envelope", async () => {
  const sidecar = await readFile(path.join(root, "matches-sidecar/src/index.ts"), "utf8");
  const config = await readFile(path.join(root, "matches-sidecar/wrangler.jsonc"), "utf8");
  const providerLeagueCount = catalog.COMPETITIONS.reduce(
    (total, competition) => total +
      (competition.apiFootballFixtureLeagueIds?.length ?? 1),
    0,
  );
  const secondaryCount = catalog.COMPETITIONS.filter(
    (competition) => competition.footballDataCode,
  ).length;

  // API-Football provider requests per run: one /leagues plus one /fixtures
  // per league ID per overlapping season.
  const apiFootballSingle = 1 + providerLeagueCount;
  const apiFootballDouble = 1 + providerLeagueCount * 2;
  // Worker subrequests: provider calls plus the final ingest POST.
  const workerSingle = apiFootballSingle + secondaryCount + 1;
  const workerDouble = apiFootballDouble + secondaryCount + 1;
  // The /leagues call and the first /fixtures call run back to back; every
  // later /fixtures call waits 7 s. Fixture requests are 19 / 38, so the
  // pacing is 18 / 37 gaps.
  const throttleSingle = (providerLeagueCount - 1) * 7;
  const throttleDouble = (providerLeagueCount * 2 - 1) * 7;

  assert.equal(providerLeagueCount, 19);
  assert.equal(workerSingle, 27);
  assert.equal(workerDouble, 46);
  assert.equal(throttleSingle, 126);
  assert.equal(throttleDouble, 259);
  // 80/day is the single-season API-Football rate. 156/day is only the
  // double-season assumption for all four rounds; it is not an absolute cap.
  assert.equal(apiFootballSingle * 4, 80);
  assert.equal(apiFootballDouble * 4, 156);
  assert.ok(apiFootballDouble * 4 > 100);
  // Cloudflare's free subrequest limit is 50 per invocation.
  assert.ok(workerDouble <= 50);
  assert.equal(secondaryCount * 4, 24);
  assert.match(sidecar, /"x-apisports-key": key/);
  assert.match(sidecar, /"X-Auth-Token": key/);
  assert.match(sidecar, /authorization: `Bearer \$\{token\}`/);
  assert.doesNotMatch(sidecar, /access_token=|api_key=|API_FOOTBALL_KEY\}\)|FOOTBALL_DATA_KEY\}\)/);
  assert.match(sidecar, /API_FOOTBALL_REQUEST_INTERVAL_MS = 7_000/);
  assert.deepEqual(JSON.parse(config).triggers.crons, []);
  assert.doesNotMatch(config, /"\*\/5/);
});

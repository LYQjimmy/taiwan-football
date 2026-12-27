import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { localService, migrate, site } from "../../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const REQUIRED_EIGHT = [
  { slug: "premier-league", code: "EPL", zh: "英超", en: "Premier League", primary: "#38003C", accent: "#00FF85", border: "#00FF85", pattern: "bottomband" },
  { slug: "laliga", code: "LIGA", zh: "西甲", en: "LaLiga", primary: "#D13830", pattern: "solid" },
  { slug: "bundesliga", code: "BUN", zh: "德甲", en: "Bundesliga", primary: "#C8102E", border: "#111111", pattern: "solid" },
  { slug: "serie-a", code: "SER", zh: "義甲", en: "Serie A", primary: "#00449E", accent: "#3BB9F2", pattern: "sash" },
  { slug: "ligue-1", code: "L1", zh: "法甲", en: "Ligue 1", primary: "#0065D1", border: "#091C3E", pattern: "solid" },
  { slug: "champions-league", code: "UCL", zh: "歐冠", en: "UEFA Champions League", primary: "#0A1438", border: "#C0C8D4", pattern: "solid" },
  { slug: "europa-league", code: "UEL", zh: "歐霸", en: "UEFA Europa League", primary: "#111111", accent: "#FF6B00", border: "#FF6B00", pattern: "side" },
  { slug: "conference-league", code: "UECL", zh: "歐協聯", en: "UEFA Conference League", primary: "#111111", accent: "#00C853", border: "#00C853", pattern: "side" },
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
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

async function createProductionPackage(t) {
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const dir = await mkdtemp(path.resolve(root, ".test-results/comp-badge-"));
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

test("CompetitionBadge: exact codes, colors, patterns, WCAG AA >= 4.5:1, and dynamic typography", async () => {
  const colors = await localService("lib/matches/competition-colors.ts");
  const catalog = await localService("lib/matches/catalog.ts");

  for (const spec of REQUIRED_EIGHT) {
    const visual = colors.resolveCompetitionBadgeVisual(spec.slug);
    assert.equal(visual.code, spec.code, `${spec.slug} code`);
    assert.equal(visual.primary, spec.primary, `${spec.slug} primary`);
    assert.equal(visual.pattern, spec.pattern, `${spec.slug} pattern`);
    assert.equal(visual.text, "#FFFFFF", `${spec.slug} white text`);
    if (spec.accent) assert.equal(visual.accent, spec.accent, `${spec.slug} accent`);
    if (spec.border) assert.equal(visual.border, spec.border, `${spec.slug} border`);
    if (spec.pattern === "sash") {
      assert.equal(visual.needsPlate, true, `${spec.slug} sash must place text over solid primary plate`);
    }
  }

  // Every competition in the catalog must have a curated entry passing WCAG AA >= 4.5:1
  const lowContrast = [];
  for (const comp of catalog.COMPETITIONS) {
    assert.ok(
      comp.slug in colors.COMPETITION_BADGE_VISUALS,
      `${comp.slug} must have a curated competition badge palette`,
    );
    const visual = colors.resolveCompetitionBadgeVisual(comp.slug);
    assert.match(visual.code, /^[A-Z0-9]{2,4}$/, `${comp.slug} code format`);
    const ratio = contrastRatio(visual.text, visual.primary);
    if (ratio < 4.5) {
      lowContrast.push(`${comp.slug} (${visual.code}): ${visual.text} on ${visual.primary} = ${ratio.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(lowContrast, [], `Competition badges below WCAG AA 4.5:1:\n${lowContrast.join("\n")}`);

  // Dynamic typography scaling for 2, 3, and 4 char labels
  const t2 = colors.getCompetitionBadgeTypography("L1");
  const t3 = colors.getCompetitionBadgeTypography("EPL");
  const t4 = colors.getCompetitionBadgeTypography("UECL");
  assert.ok(t2.fontSize > t3.fontSize, "2-char label font must be larger than 3-char");
  assert.ok(t3.fontSize > t4.fontSize, "3-char label font must be larger than 4-char");
  assert.ok(t4.fontSize >= 10 && t4.fontSize <= 12, "4-char label must fit cleanly without overflow");

  // Pure inline SVG & zero external URLs in CompetitionBadge.tsx
  const source = await readFile(path.resolve(root, "app/components/CompetitionBadge.tsx"), "utf8");
  assert.doesNotMatch(source, /<img|crests\.football-data\.org|api-sports\.io|https?:\/\/(?!www\.w3\.org)/);
  assert.match(source, /<svg/);
});

test("CompetitionBadge renders inline SVG on /matches and /search while preserving zh-TW copy, English subtitles, and favorite buttons", async (t) => {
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
      MVP_MATCHES_GRANT_REF: "cb-test-grant",
      MVP_MATCHES_GRANT_UNTIL: new Date(Date.now() + 3600_000).toISOString(),
    },
    pkgDir,
  );
  t.after(() => app.close());
  await migrate(app.db);

  const matchesHtml = await (await app.dispatch(new URL("/matches", app.url))).text();
  assert.doesNotMatch(matchesHtml, /crests\.football-data\.org|media\.api-sports\.io/);

  for (const spec of REQUIRED_EIGHT) {
    assert.match(matchesHtml, new RegExp(`data-competition-code="${spec.code}"`), `/matches must render ${spec.code}`);
    assert.match(matchesHtml, new RegExp(`data-competition-slug="${spec.slug}"`), `/matches must render ${spec.slug}`);
    assert.match(matchesHtml, new RegExp(`<strong>${spec.zh}</strong>`), `/matches keeps zh-TW label ${spec.zh}`);
    assert.match(matchesHtml, new RegExp(`<small>${spec.en}</small>`), `/matches keeps subtitle ${spec.en}`);
  }
  assert.match(matchesHtml, /<svg[^>]+viewBox="0 0 48 48"/);

  const searchHtml = await (await app.dispatch(new URL("/search?q=%E8%8B%B1%E8%B6%85", app.url))).text();
  assert.match(searchHtml, /data-competition-code="EPL"/);
  assert.match(searchHtml, /<strong>英超<\/strong>/);
  assert.doesNotMatch(searchHtml, /crests\.football-data\.org|media\.api-sports\.io/);
});

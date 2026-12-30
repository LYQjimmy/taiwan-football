import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { localService, migrate, migrations, seedMatches, site } from "../../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Wave 2 (0009 migration): idempotent SQL execution and Drizzle CHECK constraints enforce draft/published & scope rules", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const tag of migrations) {
      db.exec(await readFile(path.resolve(root, "drizzle", `${tag}.sql`), "utf8"));
    }
    // Re-running 0009 must be 100% idempotent
    const sql0009 = await readFile(
      path.resolve(root, "drizzle/0009_editorial_and_broadcast_overrides.sql"),
      "utf8",
    );
    db.exec(sql0009);

    // CHECK constraint rejects published row without published_at
    assert.throws(() => {
      db.exec(`
        INSERT INTO editorial_guides (guide_id, slug, title, subtitle, summary, category, status, markdown_body, published_at)
        VALUES ('g1', 'bad-pub', 'T', 'S', 'Sum', 'column', 'published', 'Body', NULL);
      `);
    });
    // CHECK constraint rejects invalid broadcast scope_kind
    assert.throws(() => {
      db.exec(`
        INSERT INTO broadcast_overrides (override_id, scope_kind, target_key, platforms_json, short_label_zh)
        VALUES ('b1', 'invalid_scope', 'laliga', '["DAZN"]', 'DAZN');
      `);
    });
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("Wave 2 (D1 read & degradation + Wave 0 strict evidence check): works before 0009 is applied, fails closed on disabled flags, and downgrades tampered D1 broadcast evidence", async () => {
  const guidesServer = await localService("lib/editorial/guides.server.ts");
  const broadcastServer = await localService("lib/matches/broadcast.server.ts");
  const broadcastMod = await localService("lib/matches/broadcast.ts");
  const dbMod = await localService("db/index.ts");

  // Fake D1 throwing "no such table" (simulating pre-0009 production D1)
  const pre0009D1 = {
    prepare() {
      return {
        bind() { return this; },
        async all() { throw new Error("D1_ERROR: no such table: editorial_guides"); },
        async first() { throw new Error("D1_ERROR: no such table: editorial_guides"); },
      };
    },
  };

  // Fail-closed ALWAYS returns empty/null even with static fallback available
  assert.deepEqual(
    await guidesServer.listPublishedGuidesServer({
      readsOverride: dbMod.CLOSED_DEPLOYED_READS,
      db: pre0009D1,
    }),
    [],
  );
  assert.equal(
    await guidesServer.getPublishedGuideBySlugServer("taiwan-late-night-football-guide", {
      readsOverride: dbMod.CLOSED_DEPLOYED_READS,
      db: pre0009D1,
    }),
    null,
  );
  assert.deepEqual(
    await broadcastServer.loadBroadcastOverridesFromD1({
      readsOverride: dbMod.CLOSED_DEPLOYED_READS,
      db: pre0009D1,
    }),
    {},
  );

  // Enabled v1.3-full smoothly degrades to built-in static baseline when 0009 table does not exist
  const v13Reads = dbMod.resolveDeployedReadsFromEnv({
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.3-full",
    MVP_MATCHES_READ: "enabled",
    MVP_MATCHES_SYNC: "off",
    MVP_NEWS_READ: "multi-source",
    MVP_NEWS_INTEL_INGEST: "off",
    MVP_GUIDES_ENABLED: "enabled",
  });
  const staticFallback = await guidesServer.listPublishedGuidesServer({
    readsOverride: v13Reads,
    db: pre0009D1,
  });
  assert.ok(staticFallback.length >= 3);
  assert.equal(
    staticFallback.some((g) => g.slug === "internal-draft-preview-not-public"),
    false,
  );

  // Tampered D1 broadcast row with invalid URL ("https:///path") + valid date MUST downgrade to unverified_override
  const tamperedBroadcastD1 = {
    prepare() {
      return {
        async all() {
          return {
            results: [
              {
                override_id: "competition:laliga",
                scope_kind: "competition",
                target_key: "laliga",
                platforms_json: JSON.stringify(["自訂平台"]),
                short_label_zh: "自訂平台",
                disclaimer_zh: "測試覆寫",
                season: "2026/27",
                rights_holder_zh: "測試方",
                coverage_scope_zh: "精選",
                source_url: "https:///path",
                verified_at: "2026-12-31",
                active: 1,
                updated_at: "2026-12-31T00:00:00.000Z",
              },
            ],
          };
        },
      };
    },
  };
  const overrides = await broadcastServer.loadBroadcastOverridesFromD1({
    readsOverride: v13Reads,
    db: tamperedBroadcastD1,
  });
  const resolved = broadcastMod.resolveTaiwanBroadcast(
    { competitionSlug: "laliga" },
    overrides,
  );
  assert.equal(resolved.isOverride, true);
  assert.equal(resolved.verifiedLevel, "unverified_override");
  assert.equal(resolved.sourceUrl, null);
  assert.equal(resolved.verifiedAt, null);
});

test("Wave 2 (Miniflare E2E): controlled internal upsert APIs, zero-redeploy D1 guides & broadcast overrides, draft/archived 404 isolation, and pre-0009 graceful fallback", async (t) => {
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const pkgDir = await mkdtemp(path.resolve(root, ".test-results/wave2-pkg-"));
  const persistDir = await mkdtemp(path.resolve(root, ".test-results/wave2-db-"));
  const pre0009PersistDir = await mkdtemp(path.resolve(root, ".test-results/wave2-pre0009-db-"));
  t.after(() => rm(pkgDir, { recursive: true, force: true }));
  t.after(() => rm(persistDir, { recursive: true, force: true }));
  t.after(() => rm(pre0009PersistDir, { recursive: true, force: true }));

  await cp(path.resolve(root, "dist/server"), path.resolve(pkgDir, "server"), { recursive: true });
  await cp(path.resolve(root, "dist/client"), path.resolve(pkgDir, "client"), { recursive: true });
  await cp(path.resolve(root, "config/mvp/production-entry.js"), path.resolve(pkgDir, "server/production.js"));
  const built = JSON.parse(await readFile(path.resolve(pkgDir, "server/wrangler.json"), "utf8"));
  await writeFile(
    path.resolve(pkgDir, "server/wrangler.json"),
    JSON.stringify({ ...built, main: "production.js" }, null, 2) + "\n",
  );

  const ADMIN_TOKEN = "wave2-editorial-admin-secret-token-2026";
  const v13Bindings = {
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.3-full",
    MVP_MATCHES_READ: "enabled",
    MVP_MATCHES_SYNC: "football-data",
    MVP_MATCHES_GRANT_REF: "wave2_grant_01",
    MVP_MATCHES_GRANT_UNTIL: "2099-06-01T00:00:00.000Z",
    MVP_NEWS_READ: "multi-source",
    MVP_NEWS_INTEL_INGEST: "off",
    MVP_GUIDES_ENABLED: "enabled",
    MVP_EDITORIAL_ADMIN_INGEST: "enabled",
    EDITORIAL_ADMIN_TOKEN: ADMIN_TOKEN,
  };

  // A. Pre-0009 D1 (only 0000-0008 applied) smoothly serves built-in baseline guides & broadcast rules
  const preApp = await site(v13Bindings, pkgDir, pre0009PersistDir);
  try {
    await migrate(preApp.db, migrations.slice(0, 9)); // 0000..0008 only
    await seedMatches(preApp.db);
    const res = await preApp.dispatch(new URL("/guides", preApp.url));
    assert.equal(res.status, 200);
    assert.match(await res.text(), /台灣球迷熬夜看球指南/);
    // Upsert against pre-0009 D1 MUST fail closed with 500 (missing table)
    const upsertFail = await preApp.dispatch(
      new URL("/api/internal/editorial/upsert", preApp.url),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
        body: JSON.stringify({
          slug: "pre-0009-test",
          title: "測試",
          subtitle: "副標",
          summary: "摘要",
          category: "column",
          status: "published",
          markdownBody: "## 內文",
        }),
      },
    );
    assert.equal(upsertFail.status, 500);
  } finally {
    await preApp.close();
  }

  // B. Full 0009 D1: security boundary + zero-redeploy publish/draft/archive + broadcast override
  const app = await site(v13Bindings, pkgDir, persistDir);
  try {
    await migrate(app.db);
    await seedMatches(app.db);

    // Public admin routes still hard 404
    assert.equal((await app.dispatch(new URL("/admin", app.url))).status, 404);
    assert.equal((await app.dispatch(new URL("/api/admin", app.url))).status, 404);

    // GET or bad Bearer token on internal upsert endpoints -> 404
    assert.equal(
      (await app.dispatch(new URL("/api/internal/editorial/upsert", app.url))).status,
      404,
    );
    assert.equal(
      (
        await app.dispatch(new URL("/api/internal/editorial/upsert", app.url), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer wrong-token-0000000000",
          },
          body: "{}",
        })
      ).status,
      404,
    );

    // Invalid payloads -> 400
    const badSlugRes = await app.dispatch(
      new URL("/api/internal/editorial/upsert", app.url),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
        body: JSON.stringify({
          slug: "../etc/passwd",
          title: "Bad",
          subtitle: "Sub",
          summary: "Sum",
          category: "column",
          status: "published",
          markdownBody: "Body",
        }),
      },
    );
    assert.equal(badSlugRes.status, 400);

    const badEvidenceRes = await app.dispatch(
      new URL("/api/internal/broadcast-overrides/upsert", app.url),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
        body: JSON.stringify({
          scopeKind: "competition",
          targetKey: "premier-league",
          platformsZh: ["愛爾達"],
          shortLabelZh: "愛爾達",
          sourceUrl: "https:///path",
          verifiedAt: "2026-12-31",
        }),
      },
    );
    assert.equal(badEvidenceRes.status, 400);

    // Valid editorial publish -> immediately live on /guides, /guides/<slug>, /sitemap.xml
    const pubRes = await app.dispatch(
      new URL("/api/internal/editorial/upsert", app.url),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
        body: JSON.stringify({
          slug: "v14-d1-live-column",
          title: "D1 即時專欄：免重部署發布測試",
          subtitle: "驗證 v1.4 免重部署 D1 專欄流程",
          summary: "這篇文章透過受控內部端點寫入 D1，無需重新部署即可上線。",
          category: "column",
          status: "published",
          competitionSlugs: ["premier-league"],
          tags: ["D1專欄", "免重部署"],
          keyTakeaways: ["透過 0009 migration 與受控內部端點即時生效"],
          markdownBody: "## 即時上線\n\n這段內容來自 D1 `editorial_guides`。",
          readingMinutes: 3,
        }),
      },
    );
    assert.equal(pubRes.status, 200);

    const detailRes = await app.dispatch(new URL("/guides/v14-d1-live-column", app.url));
    assert.equal(detailRes.status, 200);
    assert.match(await detailRes.text(), /D1 即時專欄：免重部署發布測試/);

    const listHtml = await (await app.dispatch(new URL("/guides", app.url))).text();
    assert.match(listHtml, /v14-d1-live-column/);

    const sitemapXml = await (await app.dispatch(new URL("/sitemap.xml", app.url))).text();
    assert.match(sitemapXml, /\/guides\/v14-d1-live-column</);

    // Draft / archived isolation: archive a previously published D1 guide AND override a static guide to draft
    for (const [slug, status] of [
      ["v14-d1-live-column", "archived"],
      ["taiwan-late-night-football-guide", "draft"],
    ]) {
      const updateRes = await app.dispatch(
        new URL("/api/internal/editorial/upsert", app.url),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${ADMIN_TOKEN}`,
          },
          body: JSON.stringify({
            slug,
            title: "Hidden Guide",
            subtitle: "Hidden",
            summary: "Hidden",
            category: "column",
            status,
            markdownBody: "HIDDEN_DRAFT_BODY",
          }),
        },
      );
      assert.equal(updateRes.status, 200);
      assert.equal((await app.dispatch(new URL(`/guides/${slug}`, app.url))).status, 404);
    }

    const listAfterHide = await (await app.dispatch(new URL("/guides", app.url))).text();
    assert.doesNotMatch(listAfterHide, /v14-d1-live-column/);
    assert.doesNotMatch(listAfterHide, /taiwan-late-night-football-guide/);
    const sitemapAfterHide = await (await app.dispatch(new URL("/sitemap.xml", app.url))).text();
    assert.doesNotMatch(sitemapAfterHide, /v14-d1-live-column/);
    assert.doesNotMatch(sitemapAfterHide, /taiwan-late-night-football-guide/);

    // Valid broadcast override -> reflected immediately on /matches/premier-league
    const bcRes = await app.dispatch(
      new URL("/api/internal/broadcast-overrides/upsert", app.url),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
        body: JSON.stringify({
          scopeKind: "competition",
          targetKey: "premier-league",
          platformsZh: ["愛爾達體育 1 台（D1 即時覆寫）"],
          shortLabelZh: "愛爾達 1 台覆寫",
          disclaimerZh: "依最新公告調整",
          sourceUrl: "https://eltaott.tv/customer/announcement_content/51",
          verifiedAt: "2026-12-31",
          active: true,
        }),
      },
    );
    assert.equal(bcRes.status, 200);
    const bcJson = await bcRes.json();
    assert.equal(bcJson.verifiedLevel, "primary_rights");

    const plHtml = await (await app.dispatch(new URL("/matches/premier-league", app.url))).text();
    assert.match(plHtml, /愛爾達體育 1 台（D1 即時覆寫）/);
  } finally {
    await app.close();
  }

  // C. Flag off or non-v1.3 mode strictly rejects internal editorial upsert (404)
  const v12App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.2-news",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "off",
      MVP_NEWS_READ: "multi-source",
      MVP_NEWS_INTEL_INGEST: "off",
      EDITORIAL_ADMIN_TOKEN: ADMIN_TOKEN,
    },
    pkgDir,
    persistDir,
  );
  try {
    const blocked = await v12App.dispatch(
      new URL("/api/internal/editorial/upsert", v12App.url),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
        body: JSON.stringify({ slug: "blocked" }),
      },
    );
    assert.equal(blocked.status, 404);
  } finally {
    await v12App.close();
  }
});

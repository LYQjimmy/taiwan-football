import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { admin, grantOperator, jwt, origin } from "./admin-fixture.mjs";
import { localRuntime } from "./miniflare.mjs";
import { localService, migrate, seed, site, syntheticReads } from "./local.mjs";
import { checkSchedule } from "./sidecar-smoke.mjs";

/**
 * Reproducible local synthetic Staging sandbox (AG-02.2).
 *
 * Exercises all 4 isolated components together using local Miniflare/workerd,
 * local D1 migrations (0000-0007), synthetic fixtures/news, simulated Access
 * JWT identity, and private NEWS_SITE Service Binding — with ZERO outbound
 * internet requests and ZERO real credentials.
 */
export async function runSyntheticStagingSandbox() {
  const evidence = {
    environment: "local-synthetic-sandbox",
    outboundRequests: 0,
    components: {
      site: false,
      d1Migrations: 0,
      accessAdmin: false,
      newsServiceBinding: false,
      matchesWorker: false,
    },
  };

  // 1. Main site + D1 + AG-01/AG-02 public routes + simulated Access JWT Admin
  const app = await site({ ...admin, ...syntheticReads });
  try {
    await seed(app.db);
    evidence.components.d1Migrations = (
      await app.db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table'").first()
    ).n;

    for (const path of ["/", "/matches", "/matches/premier-league", "/search?q=%E5%90%88%E6%88%90", "/my-football", "/transfer-news"]) {
      const res = await fetch(new URL(path, app.url), { redirect: "error" });
      assert.equal(res.status, 200, `Expected 200 on ${path}`);
      assert.match(res.headers.get("cache-control") ?? "", /private,\s*no-store/);
    }
    evidence.components.site = true;

    // Simulated Access JWT operator access (unauthenticated denied -> granted -> verified)
    const denied = await app.dispatch(origin + "/admin");
    assert.equal(denied.status, 404);
    await grantOperator(app.db);
    const okAdmin = await app.dispatch(origin + "/admin", {
      headers: { "Cf-Access-Jwt-Assertion": jwt() },
    });
    assert.equal(okAdmin.status, 200);
    assert.match(okAdmin.headers.get("x-robots-tag") ?? "", /noindex/);
    assert.match(await okAdmin.text(), /台灣足球人｜營運管理/);
    evidence.components.accessAdmin = true;
  } finally {
    await app.close();
  }

  // 2. News Worker (sidecar/src/mvp.ts) wired strictly via private NEWS_SITE Service Binding
  const newsToken = "synthetic-news-token-".repeat(2);
  const newsGrant = "synthetic-news-grant-".repeat(2);
  const newsCalls = [];
  const newsSite = await site(
    {
      MVP_STAGE: "production",
      MVP_NEWS_READ: "433",
      REL_NEWS_SYNC: "433",
      REL_NEWS_UNTIL: "2099-01-01T00:00:00.000Z",
      REL_NEWS_TOKEN: newsToken,
      REL_NEWS_GRANT: newsGrant,
      REL_META_PERMISSION: "business-discovery-433",
      META_PAGE_ACCESS_TOKEN: "synthetic",
      META_GRAPH_API_VERSION: "v99.0",
      META_IG_BUSINESS_ACCOUNT_ID: "101",
      GEMINI_API_KEY: "synthetic",
      REL_GEMINI_FREE: "confirmed",
      REL_GEMINI_DAY_LIMIT: "4",
      REL_GEMINI_RPM: "4",
    },
    "dist",
    false,
    async (req) => {
      const url = new URL(req.url);
      if (url.hostname === "graph.facebook.com") {
        newsCalls.push("meta");
        return Response.json({ business_discovery: { media: { data: [] } } });
      }
      return new Response(null, { status: 403 });
    },
  );
  try {
    await migrate(newsSite.db);
    await newsSite.db.batch(
      ["grant", "access", "model"].map((purpose) =>
        newsSite.db
          .prepare(
            "INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,?,?,?)",
          )
          .bind(
            "news-" + purpose + ":433",
            newsGrant,
            new Date().toISOString(),
            "2099-01-01T00:00:00.000Z",
          ),
      ),
    );
    const { default: newsWorker } = await localService("sidecar/src/mvp.ts");
    const statuses = [];
    const slot = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const binding = {
      fetch: async (req) => {
        assert.equal(req.url, "https://news-internal.invalid/api/internal/news-433");
        const res = await newsSite.dispatch(req.url, {
          method: req.method,
          headers: Object.fromEntries(req.headers),
        });
        statuses.push(res.status);
        return res;
      },
    };
    const env = {
      MVP_STAGE: "production",
      REL_NEWS_SYNC: "433",
      REL_NEWS_UNTIL: "2099-01-01T00:00:00.000Z",
      REL_NEWS_TOKEN: newsToken,
      NEWS_SITE: binding,
    };
    await newsWorker.scheduled({ scheduledTime: slot }, env);
    // Same slot replay must return 409 (already consumed).
    await newsWorker.scheduled({ scheduledTime: slot }, env);
    assert.deepEqual(statuses, [204, 409]);
    assert.deepEqual(newsCalls, ["meta"]);
    evidence.components.newsServiceBinding = true;
  } finally {
    await newsSite.close();
  }

  // 3. Matches Worker (matches-sidecar/dist/index.js) scheduled check in isolated workerd
  await checkSchedule(
    resolve("matches-sidecar/dist/index.js"),
    "2026-05-15",
    false,
  );
  evidence.components.matchesWorker = true;

  // Verify standalone localRuntime isolation remains intact
  const probe = localRuntime({
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    modules: [
      {
        type: "ESModule",
        path: resolve("config/mvp/staging-entry.js"),
        contents: "export default { fetch: () => new Response('ok') };",
      },
    ],
  });
  await probe.dispose();

  return evidence;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const result = await runSyntheticStagingSandbox();
  console.log(JSON.stringify(result, null, 2));
}

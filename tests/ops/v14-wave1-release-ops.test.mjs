import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { localService, seed, site } from "../../scripts/mvp/local.mjs";
import {
  buildReleaseWranglerConfig,
  validateAndResolveReleaseVars,
} from "../../scripts/mvp/prepare-release.mjs";
import {
  CONTROLLED_ERROR_CODES,
  evaluateNewsSyncResponse,
  parseAndValidateNewsSyncJobs,
  runNewsSync,
} from "../../scripts/ops/news-sync-runner.mjs";
import {
  expectedRouteMatrixForMode,
  findCrestUrlLeaks,
  findUntranslatedMajorSixTeams,
  parseVerifyArgs,
  verifyLiveRelease,
} from "../../scripts/ops/verify-live-release.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Wave 1 (prepare-release): exact flag matrix parity with db/index.ts & production-entry, fail-closed invalid modes/grants, no BOM, crons:[], no crest grant", async (t) => {
  const dbMod = await localService("db/index.ts");
  const futureUntil = "2099-06-30T23:59:59.000Z";
  const grantRef = "v14_wave1_grant_01";

  // 1. Valid modes produce exact vars accepted by db/index.ts (not fail-closed)
  for (const mode of ["v1.1-matches", "v1.2-news", "v1.3-full"]) {
    const vars = validateAndResolveReleaseVars({
      mode,
      grantRef,
      grantUntil: futureUntil,
    });
    assert.equal(vars.MVP_STAGE, "production");
    assert.equal(vars.P0_PUBLIC, "enabled");
    assert.equal(vars.MVP_RELEASE_MODE, mode);
    assert.equal("MVP_MATCHES_CREST_GRANT" in vars, false);

    const resolved = dbMod.resolveDeployedReadsFromEnv(vars);
    assert.equal(resolved.isFailClosed, false, `${mode} must pass db/index.ts`);
    assert.equal(resolved.releaseMode, mode);
    assert.equal(resolved.matches, true);
    assert.equal(resolved.news, mode !== "v1.1-matches");
    assert.equal(resolved.guides, mode === "v1.3-full");
    assert.equal(resolved.footballDataCrestAllowed, false);
  }

  // 2. Fail-closed rejections: invalid mode, whitespace padding (no .trim()), missing/expired grant, cross-mode leakage
  for (const [label, opts] of [
    ["empty mode", { mode: "", grantRef, grantUntil: futureUntil }],
    ["unknown mode", { mode: "v9.9-beta", grantRef, grantUntil: futureUntil }],
    ["whitespace-padded mode", { mode: " v1.3-full ", grantRef, grantUntil: futureUntil }],
    ["whitespace-padded flag", { mode: "v1.3-full", guides: " enabled ", grantRef, grantUntil: futureUntil }],
    ["missing grantRef with sync on", { mode: "v1.1-matches", grantUntil: futureUntil }],
    ["short grantRef", { mode: "v1.1-matches", grantRef: "abc", grantUntil: futureUntil }],
    ["expired grantUntil", { mode: "v1.2-news", grantRef, grantUntil: "2020-01-01T00:00:00.000Z" }],
    ["non-canonical grantUntil", { mode: "v1.2-news", grantRef, grantUntil: "2099-06-30T23:59:59Z" }],
    ["news enabled in v1.1-matches", { mode: "v1.1-matches", newsRead: "multi-source", grantRef, grantUntil: futureUntil }],
    ["guides enabled in v1.2-news", { mode: "v1.2-news", guides: "enabled", grantRef, grantUntil: futureUntil }],
    ["433 news mode rejected in prod", { mode: "v1.2-news", newsRead: "433", grantRef, grantUntil: futureUntil }],
    ["editorial admin ingest rejected in v1.2-news", { mode: "v1.2-news", editorialAdminIngest: "enabled", grantRef, grantUntil: futureUntil }],
    ["partial grant with sync off", { mode: "v1.3-full", matchesSync: "off", grantRef }],
  ]) {
    assert.throws(() => validateAndResolveReleaseVars(opts), `must reject: ${label}`);
  }

  // 3. buildReleaseWranglerConfig actively strips MVP_MATCHES_CREST_GRANT and forces triggers.crons: []
  const built = buildReleaseWranglerConfig({
    baseConfig: {
      name: "tw-football-production",
      main: "production.js",
      triggers: { crons: ["0 * * * *"] },
      assets: { directory: "../client" },
      d1_databases: [{ binding: "DB", migrations_dir: "../migrations" }],
      vars: {
        MVP_MATCHES_CREST_GRANT: "should_be_removed",
      },
    },
    serverDir: path.resolve(root, ".test-results/fake/package/server"),
    outDir: path.resolve(root, ".test-results/fake"),
    releaseVars: validateAndResolveReleaseVars({
      mode: "v1.3-full",
      grantRef,
      grantUntil: futureUntil,
    }),
  });
  assert.deepEqual(built.triggers, { crons: [] });
  assert.equal("MVP_MATCHES_CREST_GRANT" in built.vars, false);

  // 4. CLI fail-closed exit code != 0 and no file emitted on invalid args
  const tmpDir = await mkdtemp(path.resolve(root, ".test-results/wave1-prep-"));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const badOut = path.resolve(tmpDir, "wrangler.bad.json");
  let failed = false;
  try {
    execFileSync(
      process.execPath,
      [
        path.resolve(root, "scripts/mvp/prepare-release.mjs"),
        "--mode",
        "invalid-mode",
        "--out",
        badOut,
        "--skip-dry-run",
      ],
      { cwd: root, stdio: "pipe", windowsHide: true },
    );
  } catch (err) {
    failed = err.status !== 0;
  }
  assert.equal(failed, true, "CLI must exit non-zero on invalid mode");
  await assert.rejects(readFile(badOut), { code: "ENOENT" });

  // 5. CLI emits BOM-free wrangler.<mode>.json using synthetic prod-build folder
  const fakeFolder = "prod-build-AbCd12";
  const fakeBuildRoot = path.resolve(root, ".test-results", fakeFolder);
  const fakeServerDir = path.resolve(fakeBuildRoot, "package/server");
  t.after(() => rm(fakeBuildRoot, { recursive: true, force: true }));
  await mkdir(fakeServerDir, { recursive: true });
  await writeFile(
    path.resolve(fakeServerDir, "wrangler.public.json"),
    JSON.stringify({
      name: "tw-football-production",
      main: "production.js",
      triggers: { crons: ["*/5 * * * *"] },
      assets: { binding: "ASSETS", directory: "../client" },
      d1_databases: [{ binding: "DB", migrations_dir: "../migrations" }],
      vars: { MVP_MATCHES_CREST_GRANT: "leak_attempt" },
    }),
  );

  for (const mode of ["v1.1-matches", "v1.2-news", "v1.3-full"]) {
    execFileSync(
      process.execPath,
      [
        path.resolve(root, "scripts/mvp/prepare-release.mjs"),
        "--mode",
        mode,
        "--grant-ref",
        grantRef,
        "--grant-until",
        futureUntil,
        "--build-folder",
        fakeFolder,
        "--skip-dry-run",
      ],
      { cwd: root, stdio: "pipe", windowsHide: true },
    );
    const outPath = path.resolve(fakeBuildRoot, `wrangler.${mode}.json`);
    const rawBytes = await readFile(outPath);
    assert.equal(rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf, false, "BOM forbidden");
    const parsed = JSON.parse(rawBytes.toString("utf8"));
    assert.deepEqual(parsed.triggers, { crons: [] });
    assert.equal(parsed.vars.MVP_RELEASE_MODE, mode);
    assert.equal(parsed.vars.P0_PUBLIC, "enabled");
    assert.equal("MVP_MATCHES_CREST_GRANT" in parsed.vars, false);
  }
});

test("Wave 1 (news-sync.yml & runner): kill switch, least privilege, anti-false-green, and permanent Fabrizio Romano block", async () => {
  // 1. Static audit of .github/workflows/news-sync.yml
  const yml = await readFile(path.resolve(root, ".github/workflows/news-sync.yml"), "utf8");
  assert.match(yml, /permissions:\s*\n\s*contents:\s*read/);
  assert.match(yml, /persist-credentials:\s*false/);
  assert.match(yml, /NEWS_SYNC_ENABLED:\s*\$\{\{\s*vars\.NEWS_SYNC_ENABLED\s*\}\}/);
  assert.match(yml, /NEWS_SIDECAR_TOKEN:\s*\$\{\{\s*secrets\.NEWS_SIDECAR_TOKEN\s*\}\}/);
  // Ensure no direct ${{ github.event.inputs... }} inside shell run blocks
  const runBlocks = [...yml.matchAll(/run:\s*\|?([\s\S]*?)(?:\n\s*- name:|\n*$)/g)].map((m) => m[1]);
  for (const block of runBlocks) {
    assert.doesNotMatch(block, /\$\{\{/, "Workflow run blocks must never interpolate GitHub expressions directly");
  }

  // 2. Kill switch disabled -> skips with zero network calls
  let fetchCalled = false;
  const skipped = await runNewsSync(
    { NEWS_SYNC_ENABLED: "false" },
    async () => {
      fetchCalled = true;
      throw new Error("should_not_fetch");
    },
  );
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.passed, true);
  assert.equal(fetchCalled, false);

  // 3. Permanent Fabrizio Romano exclusion
  for (const badJobs of [
    JSON.stringify([{ sourceId: "fabriziorom", request: { query: "arsenal" } }]),
    JSON.stringify([{ sourceId: "bbc-sport-rss", request: { query: "Fabrizio Romano transfer" } }]),
    JSON.stringify([{ sourceId: "bbc-sport-rss", request: { feedUrl: "https://example.com/fabrizio-romano.xml" } }]),
    JSON.stringify([{ sourceId: "bbc-sport-rss", request: { query: "arsenal" }, mockPayload: {} }]),
  ]) {
    assert.throws(() => parseAndValidateNewsSyncJobs(badJobs));
  }

  // 4. Anti-false-green evaluation + P2-05 controlled error reason codes (never leak raw upstream error strings)
  const partialFail = evaluateNewsSyncResponse({
    status: 200,
    requestedCount: 2,
    body: {
      ok: true,
      providerResults: [
        { sourceId: "bbc-sport-rss", ok: true, discovered: 3 },
        {
          sourceId: "club-official-sites",
          ok: false,
          discovered: 0,
          httpStatus: 502,
          error: "RAW_SECRET_TOKEN=leaked_upstream_stack_trace_502",
        },
      ],
      persistedCount: 3,
      rejectedCount: 0,
      quotaHalted: false,
    },
  });
  assert.equal(partialFail.passed, false);
  const partialSummaryJson = JSON.stringify(partialFail.summary);
  assert.doesNotMatch(
    partialSummaryJson,
    /RAW_SECRET_TOKEN|leaked_upstream_stack_trace/,
    "P2-05: CI summary must never leak raw upstream error strings",
  );
  assert.ok(partialFail.summary.reasons.includes("partial_failure"));
  for (const reason of partialFail.summary.reasons) {
    assert.ok(CONTROLLED_ERROR_CODES.includes(reason), `uncontrolled reason: ${reason}`);
  }
  assert.deepEqual(partialFail.summary.failedProviderCodes, [
    { sourceId: "club-official-sites", code: "http_5xx" },
  ]);

  const netErrRun = await runNewsSync(
    {
      NEWS_SYNC_ENABLED: "true",
      SITES_INTERNAL_BASE_URL: "https://example.workers.dev",
      NEWS_SIDECAR_TOKEN: "synthetic-token-1234567890",
      NEWS_SYNC_JOBS_JSON: JSON.stringify([
        { sourceId: "bbc-sport-rss", request: { feedUrl: "https://feeds.bbci.co.uk/sport/football/rss.xml" } },
      ]),
    },
    async () => {
      throw new Error("ECONNREFUSED secret_host_details_must_not_leak");
    },
  );
  assert.equal(netErrRun.passed, false);
  assert.deepEqual(netErrRun.summary.reasons, ["network_error"]);
  assert.doesNotMatch(JSON.stringify(netErrRun.summary), /secret_host_details/);

  const quotaFail = evaluateNewsSyncResponse({
    status: 200,
    requestedCount: 1,
    body: {
      ok: true,
      providerResults: [{ sourceId: "gemini-discovery", ok: true, discovered: 0 }],
      quotaHalted: true,
    },
  });
  assert.equal(quotaFail.passed, false);

  const allOk = evaluateNewsSyncResponse({
    status: 200,
    requestedCount: 1,
    body: {
      ok: true,
      providerResults: [{ sourceId: "bbc-sport-rss", ok: true, discovered: 2 }],
      persistedCount: 2,
      rejectedCount: 0,
      quotaHalted: false,
    },
  });
  assert.equal(allOk.passed, true);

  // 5. Full runner with mocked fetch (zero real network)
  const validJobsJson = JSON.stringify([
    { sourceId: "bbc-sport-rss", request: { feedUrl: "https://feeds.bbci.co.uk/sport/football/rss.xml" } },
  ]);
  const runResult = await runNewsSync(
    {
      NEWS_SYNC_ENABLED: "true",
      SITES_INTERNAL_BASE_URL: "https://example.workers.dev",
      NEWS_SIDECAR_TOKEN: "synthetic-token-1234567890",
      NEWS_SYNC_JOBS_JSON: validJobsJson,
    },
    async (url, init) => {
      assert.equal(url, "https://example.workers.dev/api/internal/news-intel/ingest");
      assert.equal(init.method, "POST");
      assert.equal(init.headers.Authorization, "Bearer synthetic-token-1234567890");
      return new Response(
        JSON.stringify({
          ok: true,
          providerResults: [{ sourceId: "bbc-sport-rss", ok: true, discovered: 1 }],
          persistedCount: 1,
          rejectedCount: 0,
          quotaHalted: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  );
  assert.equal(runResult.skipped, false);
  assert.equal(runResult.passed, true);
});

test("Wave 1 (verify-live-release): validates route gating, no-store, zero crest leaks, zh-TW completeness, sitemap & sw.js across modes on local Miniflare", async (t) => {
  // Unit checks for detectors
  assert.equal(findCrestUrlLeaks("https://crests.football-data.org/57.png").length, 1);
  assert.equal(findCrestUrlLeaks("https://example.com/safe.svg").length, 0);
  assert.equal(
    findUntranslatedMajorSixTeams([
      {
        id: "f1",
        competition: { slug: "premier-league" },
        homeTeam: { name: "Arsenal FC", nameZh: "兵工廠" },
        awayTeam: { name: "Unknown English FC", nameZh: null },
      },
    ]).length,
    1,
  );
  assert.equal(
    findUntranslatedMajorSixTeams([
      {
        id: "f2",
        competition: { slug: "premier-league" },
        homeTeam: { name: "Arsenal FC", nameZh: "兵工廠" },
        awayTeam: { name: "Liverpool FC", nameZh: "利物浦" },
      },
    ]).length,
    0,
  );

  // Miniflare end-to-end verification across v1.1-matches and v1.3-full
  await mkdir(path.resolve(root, ".test-results"), { recursive: true });
  const pkgDir = await mkdtemp(path.resolve(root, ".test-results/wave1-verify-pkg-"));
  const persistDir = await mkdtemp(path.resolve(root, ".test-results/wave1-verify-db-"));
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

  const v13App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.3-full",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "football-data",
      MVP_MATCHES_GRANT_REF: "wave1_verify_grant",
      MVP_MATCHES_GRANT_UNTIL: "2099-06-01T00:00:00.000Z",
      MVP_NEWS_READ: "multi-source",
      MVP_NEWS_INTEL_INGEST: "off",
      MVP_GUIDES_ENABLED: "enabled",
    },
    pkgDir,
    persistDir,
  );
  try {
    await seed(v13App.db);
    const report = await verifyLiveRelease({
      baseUrl: v13App.url.toString(),
      mode: "v1.3-full",
      fetchImpl: (url, init) => v13App.dispatch(url, init),
    });
    assert.equal(report.ok, true, JSON.stringify(report.failures));
    // P2-04: Sampled single match detail page + RSC check ran and passed
    const detailSampleCheck = report.checks.find(
      (c) => c.name === "single_match_detail_sample",
    );
    assert.ok(detailSampleCheck, "must include single_match_detail_sample check");
    assert.equal(detailSampleCheck.status, "passed");
    assert.equal(detailSampleCheck.skipped, false);
    const zhCheck = report.checks.find(
      (c) => c.name === "major_six_leagues_zh_tw_complete",
    );
    assert.equal(zhCheck?.status, "passed");
  } finally {
    await v13App.close();
  }

  // P2-03: v1.3-full with guidesEnabled="off" & newsRead="off" legal override combination passes cleanly
  assert.deepEqual(
    parseVerifyArgs([
      "--base-url",
      "https://example.com",
      "--mode",
      "v1.3-full",
      "--matches-read",
      "enabled",
      "--news-read",
      "off",
      "--guides-enabled",
      "off",
    ]),
    {
      baseUrl: "https://example.com",
      mode: "v1.3-full",
      matchesRead: "enabled",
      newsRead: "off",
      guidesEnabled: "off",
    },
  );
  assert.throws(() =>
    expectedRouteMatrixForMode("v1.2-news", { guidesEnabled: "enabled" }),
  );
  assert.throws(() =>
    expectedRouteMatrixForMode("v1.1-matches", { newsRead: "multi-source" }),
  );

  const v13GuidesOffApp = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.3-full",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "football-data",
      MVP_MATCHES_GRANT_REF: "wave1_verify_grant",
      MVP_MATCHES_GRANT_UNTIL: "2099-06-01T00:00:00.000Z",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
      MVP_GUIDES_ENABLED: "off",
    },
    pkgDir,
    persistDir,
  );
  try {
    const report = await verifyLiveRelease({
      baseUrl: v13GuidesOffApp.url.toString(),
      mode: "v1.3-full",
      newsRead: "off",
      guidesEnabled: "off",
      fetchImpl: (url, init) => v13GuidesOffApp.dispatch(url, init),
    });
    assert.equal(report.ok, true, JSON.stringify(report.failures));
  } finally {
    await v13GuidesOffApp.close();
  }

  // P2-04: 0 fixtures across major 6 leagues MUST mark zh-TW coverage as skipped/not_verified (never verified passed)
  const emptyPersistDir = await mkdtemp(
    path.resolve(root, ".test-results/wave1-verify-empty-db-"),
  );
  t.after(() => rm(emptyPersistDir, { recursive: true, force: true }));
  const emptyV11App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.1-matches",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "football-data",
      MVP_MATCHES_GRANT_REF: "wave1_verify_grant",
      MVP_MATCHES_GRANT_UNTIL: "2099-06-01T00:00:00.000Z",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
    },
    pkgDir,
    emptyPersistDir,
  );
  try {
    const { migrate } = await import("../../scripts/mvp/local.mjs");
    await migrate(emptyV11App.db);
    const emptyReport = await verifyLiveRelease({
      baseUrl: emptyV11App.url.toString(),
      mode: "v1.1-matches",
      fetchImpl: (url, init) => emptyV11App.dispatch(url, init),
    });
    assert.equal(emptyReport.ok, true, JSON.stringify(emptyReport.failures));
    const emptyZhCheck = emptyReport.checks.find(
      (c) => c.name === "major_six_leagues_zh_tw_complete",
    );
    assert.equal(emptyZhCheck?.status, "skipped");
    assert.equal(emptyZhCheck?.skipped, true);
    assert.match(emptyZhCheck?.detail ?? "", /not_verified/);
    assert.ok(emptyReport.skippedChecks >= 1);
  } finally {
    await emptyV11App.close();
  }

  const v11App = await site(
    {
      MVP_STAGE: "production",
      P0_PUBLIC: "enabled",
      MVP_RELEASE_MODE: "v1.1-matches",
      MVP_MATCHES_READ: "enabled",
      MVP_MATCHES_SYNC: "football-data",
      MVP_MATCHES_GRANT_REF: "wave1_verify_grant",
      MVP_MATCHES_GRANT_UNTIL: "2099-06-01T00:00:00.000Z",
      MVP_NEWS_READ: "off",
      MVP_NEWS_INTEL_INGEST: "off",
    },
    pkgDir,
    persistDir,
  );
  try {
    const report = await verifyLiveRelease({
      baseUrl: v11App.url.toString(),
      mode: "v1.1-matches",
      fetchImpl: (url, init) => v11App.dispatch(url, init),
    });
    assert.equal(report.ok, true, JSON.stringify(report.failures));
  } finally {
    await v11App.close();
  }
});

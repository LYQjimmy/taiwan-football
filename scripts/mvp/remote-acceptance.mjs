import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * AG-02.5 Operator-Authorized Remote Acceptance Verifier (READ-ONLY).
 *
 * - Strictly refuses remote execution inside CI/GitHub Actions.
 * - Strictly refuses remote targets without explicit `--confirm-authorized=yes`.
 * - Performs ONLY read-only GET requests; never writes D1, never triggers sync,
 *   never calls external provider APIs, and never prints secrets/tokens.
 * - Supports `--mode=local-mock` for offline verification against local Miniflare.
 */

export function parseAcceptanceArgs(argv) {
  const opts = {
    mode: "remote",
    profile: "staging",
    targetUrl: "",
    confirmAuthorized: false,
  };
  for (const arg of argv) {
    if (arg.startsWith("--mode=")) opts.mode = arg.slice(7);
    else if (arg.startsWith("--profile=")) opts.profile = arg.slice(10);
    else if (arg.startsWith("--target-url=")) opts.targetUrl = arg.slice(13);
    else if (arg === "--confirm-authorized=yes") opts.confirmAuthorized = true;
  }
  return opts;
}

export function assertAcceptanceAllowed(opts, env = process.env) {
  if (!["remote", "local-mock"].includes(opts.mode)) {
    throw new Error("acceptance_refused:invalid_mode");
  }
  if (!["staging", "production"].includes(opts.profile)) {
    throw new Error("acceptance_refused:invalid_profile");
  }
  if (opts.mode === "remote") {
    if (env.CI || env.GITHUB_ACTIONS) {
      throw new Error("acceptance_refused:remote_disabled_in_ci");
    }
    if (!opts.confirmAuthorized) {
      throw new Error("acceptance_refused:missing_explicit_authorization");
    }
    let parsed;
    try {
      parsed = new URL(opts.targetUrl);
    } catch {
      throw new Error("acceptance_refused:invalid_target_url");
    }
    if (parsed.protocol !== "https:") {
      throw new Error("acceptance_refused:https_required");
    }
    if (["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) {
      throw new Error("acceptance_refused:use_local_mock_for_loopback");
    }
  }
}

export async function runReadOnlyAcceptance({
  baseUrl,
  profile,
  environmentLabel,
  transport = fetch,
  extraHeaders = {},
}) {
  const checks = [];
  const check = async (name, path, verify) => {
    const started = Date.now();
    try {
      const response = await transport(new URL(path, baseUrl), {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: { accept: "text/html,application/json,text/plain", ...extraHeaders },
      });
      const body = await response.text();
      await verify(response, body);
      checks.push({
        name,
        path,
        ok: true,
        status: response.status,
        durationMs: Date.now() - started,
      });
    } catch (error) {
      checks.push({
        name,
        path,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - started,
      });
    }
  };

  const isStaging = profile === "staging";
  const assertNoStore = (res) =>
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  const assertStagingHeaders = (res, isHtml) => {
    if (!isStaging) return;
    assert.match(res.headers.get("x-robots-tag") ?? "", /noindex/);
    assertNoStore(res);
    if (isHtml) {
      assert.match(res.headers.get("content-security-policy") ?? "", /img-src 'self'/);
    }
  };

  await check("home", "/", (res, body) => {
    assert.equal(res.status, 200);
    assertNoStore(res);
    assertStagingHeaders(res, true);
    assert.match(body, /<h1/);
    if (isStaging) assert.match(body, /name="robots"[^>]*content="noindex/i);
  });

  await check("matches-centre", "/matches", (res, body) => {
    assert.equal(res.status, 200);
    assertNoStore(res);
    assertStagingHeaders(res, true);
    assert.match(body, /比賽中心/);
  });

  await check("matches-competition", "/matches/premier-league", (res, body) => {
    assert.equal(res.status, 200);
    assertNoStore(res);
    assertStagingHeaders(res, true);
    assert.match(body, /英超/);
  });

  await check("search-page", "/search?q=Arsenal", (res, body) => {
    assert.equal(res.status, 200);
    assertNoStore(res);
    assertStagingHeaders(res, true);
    assert.match(body, /實際搜尋範圍/);
  });

  await check("search-api", "/api/search?q=Arsenal", (res, body) => {
    assert.equal(res.status, 200);
    assertNoStore(res);
    const json = JSON.parse(body);
    assert.equal(json.query, "Arsenal");
    assert.equal(typeof json.visibleCount, "number");
  });

  await check("my-football", "/my-football", (res, body) => {
    assert.equal(res.status, 200);
    assertNoStore(res);
    assertStagingHeaders(res, true);
    assert.match(body, /My Football/);
  });

  await check("transfer-news", "/transfer-news", (res, body) => {
    assert.equal(res.status, 200);
    assertNoStore(res);
    assertStagingHeaders(res, true);
    assert.match(body, /轉會/);
  });

  await check("matches-api-invalid", "/api/matches?competition=invalid", (res) => {
    assert.equal(res.status, 400);
    assertNoStore(res);
  });

  await check("robots", "/robots.txt", (res, body) => {
    assert.equal(res.status, 200);
    if (isStaging) {
      assert.match(body, /Disallow: \//);
    } else {
      assert.match(body, /Disallow: \/admin/);
    }
  });

  await check("sitemap", "/sitemap.xml", (res) => {
    assert.equal(res.status, isStaging ? 404 : 200);
  });

  for (const locked of ["/admin", "/api/admin", "/api/internal/news-433"]) {
    await check(`locked:${locked}`, locked, (res) => {
      assert.equal(res.status, 404);
      assertNoStore(res);
    });
  }

  await check("locked:/api/internal/news-sidecar/state", "/api/internal/news-sidecar/state", (res) => {
    const allowed = isStaging ? [404] : [401, 404];
    assert.ok(allowed.includes(res.status), `unexpected status ${res.status}`);
    if (isStaging) assertNoStore(res);
  });

  await check("locked:/api/internal/matches-sidecar/ingest", "/api/internal/matches-sidecar/ingest", (res) => {
    const allowed = isStaging ? [404] : [401, 404, 405];
    assert.ok(allowed.includes(res.status), `unexpected status ${res.status}`);
    if (isStaging) assertNoStore(res);
  });

  const passed = checks.filter((c) => c.ok).length;
  return {
    environment: environmentLabel,
    profile,
    checkedAt: new Date().toISOString(),
    readOnly: true,
    passed,
    failed: checks.length - passed,
    total: checks.length,
    ok: passed === checks.length,
    checks,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const opts = parseAcceptanceArgs(process.argv.slice(2));
  assertAcceptanceAllowed(opts);
  if (opts.mode === "local-mock") {
    const { seed, site } = await import("./local.mjs");
    const app = await site();
    try {
      await seed(app.db);
      const report = await runReadOnlyAcceptance({
        baseUrl: app.url,
        profile: "production",
        environmentLabel: "local-mock",
      });
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
    } finally {
      await app.close();
    }
  } else {
    const report = await runReadOnlyAcceptance({
      baseUrl: opts.targetUrl,
      profile: opts.profile,
      environmentLabel: "remote-authorized",
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  }
}

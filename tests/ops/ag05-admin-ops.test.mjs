import assert from "node:assert/strict";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import {
  admin,
  grantOperator,
  jwt,
  origin,
  subject,
} from "../../scripts/mvp/admin-fixture.mjs";
import { seed, site } from "../../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

let vite;
let readiness;

before(async () => {
  vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  readiness = await vite.ssrLoadModule("/lib/ops/launch-readiness.ts");
});

after(async () => {
  await vite?.close();
});

test("AG-05 upgraded private admin console exposes health alerts, 13 competitions freshness, fault history, audit log, and emergency pause/resume without leaking secrets", async (t) => {
  const app = await site({ ...admin, MVP_NEWS_READ: "433", MVP_MATCHES_READ: "enabled" });
  t.after(() => app.close());
  await seed(app.db);
  await grantOperator(app.db);

  const authHeaders = { "Cf-Access-Jwt-Assertion": jwt() };
  const postAdmin = (fields, from = origin) =>
    app.dispatch(origin + "/api/admin", {
      method: "POST",
      headers: {
        ...authHeaders,
        origin: from,
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields).toString(),
      redirect: "manual",
    });

  // 1. Inspect upgraded JSON snapshot and HTML console
  const apiRes = await app.dispatch(origin + "/api/admin", { headers: authHeaders });
  assert.equal(apiRes.status, 200);
  const data = await apiRes.json();
  assert.doesNotMatch(
    JSON.stringify(data),
    /owner_token|caption_raw|private-grant|access_token/i,
  );
  assert.ok(Array.isArray(data.competitions) && data.competitions.length === 13);
  assert.ok(Array.isArray(data.syncHistory));
  assert.ok(Array.isArray(data.auditLog));
  assert.ok(["healthy", "degraded", "halted"].includes(data.health.level));
  // Seeded fixture has no sync run row -> drift alert must be raised
  assert.ok(data.health.alerts.some((a) => a.code === "matches_fixture_drift"));

  const htmlRes = await app.dispatch(origin + "/admin", { headers: authHeaders });
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /13 項賽事新鮮度監控/);
  assert.match(html, /比賽同步歷史與故障診斷/);
  assert.match(html, /近期操作與事件稽核紀錄/);
  assert.match(html, /緊急停機與授權控制/);
  assert.ok(!html.includes(subject));

  // 2. Emergency pause433 + audit record + CSRF protection
  assert.equal((await postAdmin({ action: "pause433" }, "https://evil.invalid")).status, 403);
  assert.equal((await postAdmin({ action: "pause433" })).status, 303);

  const pausedSnap = await (
    await app.dispatch(origin + "/api/admin", { headers: authHeaders })
  ).json();
  assert.equal(pausedSnap.geminiQuota.paused, true);
  assert.equal(pausedSnap.geminiQuota.pauseReason, "manual_pause");
  assert.equal(pausedSnap.health.level, "halted");
  assert.ok(pausedSnap.health.alerts.some((a) => a.code === "news_433_paused"));
  assert.ok(pausedSnap.auditLog.some((a) => a.target === "rel433:pause"));

  // Add a synthetic Gemini reservation row to verify resume433 NEVER wipes quota reservations
  await app.db
    .prepare(
      "INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES ('rel433:call:2026-12-26:keep-me','slot','2026-12-26T00:00:00.000Z','2099-01-01T00:00:00.000Z')",
    )
    .run();

  // 3. Resume433 succeeds when valid 433 grants exist, preserving reservation row
  assert.equal((await postAdmin({ action: "resume433" })).status, 303);
  const resumedSnap = await (
    await app.dispatch(origin + "/api/admin", { headers: authHeaders })
  ).json();
  assert.equal(resumedSnap.geminiQuota.paused, false);
  const keptCall = await app.db
    .prepare("SELECT 1 FROM pipeline_leases WHERE lease_name='rel433:call:2026-12-26:keep-me'")
    .first();
  assert.ok(keptCall, "resume433 must preserve existing Gemini reservation rows");

  // 4. Resume433 fails closed (409) when paused AND 433 grants are revoked/missing
  assert.equal((await postAdmin({ action: "pause433" })).status, 303);
  await app.db
    .prepare("DELETE FROM pipeline_leases WHERE lease_name='news-grant:433'")
    .run();
  assert.equal((await postAdmin({ action: "resume433" })).status, 409);

  // 5. Operator grant revocation immediately blocks admin actions (404)
  await app.db
    .prepare("DELETE FROM pipeline_leases WHERE lease_name=?")
    .bind("rel-admin:" + subject)
    .run();
  assert.equal((await postAdmin({ action: "pause433" })).status, 404);
});

test("AG-05 launch readiness checker strictly distinguishes LOCAL_VERIFIED, REMOTE_VERIFIED, PENDING_APPROVAL, and BLOCKED", () => {
  const localOnly = readiness.evaluateLaunchReadiness({
    localCiPassed: true,
    typecheckPassed: true,
    rscVerified: true,
    auditZeroHigh: true,
    stagingLocalSmokePassed: true,
    recoveryDrillPassed: true,
    stagingTrustRootConfigured: false,
    cronsEmptyInRepo: true,
    // Even if someone passes a local-mock acceptance report, it MUST NOT count as REMOTE_VERIFIED
    remoteStagingAcceptance: {
      environment: "local-mock",
      profile: "staging",
      ok: true,
      checkedAt: "2026-12-26T00:00:00.000Z",
    },
  });

  assert.equal(localOnly.readyForRemoteStaging, false);
  assert.equal(localOnly.readyForProductionLaunch, false);
  assert.equal(localOnly.summary.remoteVerified, 0);
  assert.ok(localOnly.summary.localVerified >= 3);
  assert.ok(localOnly.summary.pendingApproval >= 3);
  assert.equal(localOnly.summary.blocked, 1); // missing staging trust root

  // Only genuine remote-authorized acceptance + explicit human approvals unlock launch flags
  const approvedAndRemote = readiness.evaluateLaunchReadiness({
    localCiPassed: true,
    typecheckPassed: true,
    rscVerified: true,
    auditZeroHigh: true,
    stagingLocalSmokePassed: true,
    recoveryDrillPassed: true,
    stagingTrustRootConfigured: true,
    cronsEmptyInRepo: true,
    remoteStagingAcceptance: {
      environment: "remote-authorized",
      profile: "staging",
      ok: true,
      checkedAt: "2026-12-26T00:00:00.000Z",
    },
    humanApprovals: {
      matchesDirectFree: true,
      news433AndGeminiFree: false,
      adminAccessOperators: true,
      stagingDeploy: true,
      productionDeploy: true,
    },
  });
  assert.equal(approvedAndRemote.readyForRemoteStaging, true);
  assert.equal(approvedAndRemote.readyForProductionLaunch, true);
  assert.ok(approvedAndRemote.summary.remoteVerified >= 2);
});

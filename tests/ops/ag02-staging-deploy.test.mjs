import assert from "node:assert/strict";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import {
  assertAcceptanceAllowed,
  parseAcceptanceArgs,
  runReadOnlyAcceptance,
} from "../../scripts/mvp/remote-acceptance.mjs";
import { runSyntheticStagingSandbox } from "../../scripts/mvp/staging-sandbox.mjs";
import { seed, site } from "../../scripts/mvp/local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const uid = (n) => `12345678-1234-4000-8000-${String(n).padStart(12, "0")}`;

let vite;
let recovery;

before(async () => {
  vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  recovery = await vite.ssrLoadModule("/lib/ops/deploy-recovery.ts");
});

after(async () => {
  await vite?.close();
});

test("AG-02 deploy recovery stops immediately and forbids downward SQL on migration failure", () => {
  const decision = recovery.evaluateDeploymentRecovery({
    migrationAttempted: true,
    migrationSucceeded: false,
    targets: [
      {
        role: "site",
        attempted: false,
        succeeded: false,
        previousVersionId: uid(1),
        expectedVersionId: uid(2),
        observedVersionId: uid(1),
        previousVersionSafe: true,
      },
    ],
  });
  assert.equal(decision.verdict, "STOP_MIGRATION_FAILED");
  assert.equal(decision.safeToContinue, false);
  assert.equal(decision.forbidDownwardMigration, true);
  assert.deepEqual(decision.rollbackSteps, []);
  assert.ok(decision.reasons.includes("migration_failed"));
});

test("AG-02 deploy recovery orders sidecar rollback before site on partial deployment", () => {
  const decision = recovery.evaluateDeploymentRecovery({
    migrationAttempted: true,
    migrationSucceeded: true,
    targets: [
      {
        role: "site",
        attempted: true,
        succeeded: true,
        previousVersionId: uid(1),
        expectedVersionId: uid(10),
        observedVersionId: uid(10),
        previousVersionSafe: true,
      },
      {
        role: "matches",
        attempted: true,
        succeeded: true,
        previousVersionId: uid(2),
        expectedVersionId: uid(20),
        observedVersionId: uid(20),
        previousVersionSafe: true,
      },
      {
        role: "news",
        attempted: true,
        succeeded: false,
        previousVersionId: uid(3),
        expectedVersionId: uid(30),
        observedVersionId: uid(3),
        previousVersionSafe: true,
        errorCode: "upload_timeout",
      },
    ],
  });
  assert.equal(decision.verdict, "STOP_AND_ROLLBACK");
  assert.equal(decision.safeToContinue, false);
  assert.deepEqual(
    decision.rollbackSteps.map((s) => s.role),
    ["matches", "site"],
  );
  assert.equal(
    decision.rollbackSteps[0].command,
    `node scripts/mvp/staging.mjs rollback matches ${uid(2)}`,
  );
  assert.equal(
    decision.rollbackSteps[1].command,
    `node scripts/mvp/staging.mjs rollback site ${uid(1)}`,
  );
});

test("AG-02 deploy recovery holds and isolates when safe previous version is missing or drift occurs", () => {
  const noPrev = recovery.evaluateDeploymentRecovery({
    migrationAttempted: false,
    migrationSucceeded: true,
    targets: [
      {
        role: "site",
        attempted: true,
        succeeded: true,
        previousVersionId: uid(1),
        expectedVersionId: uid(10),
        observedVersionId: uid(99), // version mismatch
        previousVersionSafe: false,
      },
    ],
  });
  assert.equal(noPrev.verdict, "HOLD_AND_ISOLATE");
  assert.ok(noPrev.reasons.includes("version_mismatch:site"));
  assert.ok(noPrev.reasons.includes("no_safe_previous_version:site"));

  const clean = recovery.evaluateDeploymentRecovery({
    migrationAttempted: true,
    migrationSucceeded: true,
    targets: [
      {
        role: "site",
        attempted: true,
        succeeded: true,
        previousVersionId: uid(1),
        expectedVersionId: uid(10),
        observedVersionId: uid(10),
        previousVersionSafe: true,
      },
    ],
  });
  assert.equal(clean.verdict, "PROCEED_TO_ACCEPTANCE");
  assert.equal(clean.safeToContinue, true);
});

test("AG-02 pre-deploy checklist enforces trust root, zero cost, isolation, and credential separation", () => {
  const nowMs = Date.UTC(2026, 11, 26, 6, 0, 0);
  const valid = {
    accountId: "a".repeat(32),
    databaseId: uid(1),
    approvalKeySpki: "MCowBQYDK2VwAyEAtest",
    commit: "b".repeat(40),
    branch: "development",
    artifactDigest: "c".repeat(64),
    builtAtMs: nowMs - 60_000,
    nowMs,
    maxAdditionalTwd: 0,
    workersFree: true,
    d1Free: true,
    headroomConfirmed: true,
    cronsEmpty: true,
    publicRoutesEmpty: true,
    separateReadWriteTokens: true,
    ciEnvironment: false,
  };
  assert.equal(recovery.validatePreDeployChecklist(valid).ready, true);
  assert.equal(
    recovery.validatePreDeployChecklist({ ...valid, approvalKeySpki: null }).ready,
    false,
  );
  assert.equal(
    recovery.validatePreDeployChecklist({ ...valid, maxAdditionalTwd: 1 }).ready,
    false,
  );
  assert.equal(
    recovery.validatePreDeployChecklist({ ...valid, cronsEmpty: false }).ready,
    false,
  );
  assert.equal(
    recovery.validatePreDeployChecklist({ ...valid, ciEnvironment: true }).ready,
    false,
  );
});

test("AG-02 remote acceptance tool refuses unauthorized or CI remote calls and passes local mock", async () => {
  assert.throws(
    () =>
      assertAcceptanceAllowed(
        parseAcceptanceArgs(["--mode=remote", "--target-url=https://staging.example.test"]),
        {},
      ),
    /missing_explicit_authorization/,
  );
  assert.throws(
    () =>
      assertAcceptanceAllowed(
        parseAcceptanceArgs([
          "--mode=remote",
          "--target-url=https://staging.example.test",
          "--confirm-authorized=yes",
        ]),
        { CI: "true" },
      ),
    /remote_disabled_in_ci/,
  );
  assert.throws(
    () =>
      assertAcceptanceAllowed(
        parseAcceptanceArgs([
          "--mode=remote",
          "--target-url=http://staging.example.test",
          "--confirm-authorized=yes",
        ]),
        {},
      ),
    /https_required/,
  );

  const app = await site();
  try {
    await seed(app.db);
    const report = await runReadOnlyAcceptance({
      baseUrl: app.url,
      profile: "production",
      environmentLabel: "local-mock",
    });
    assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => !c.ok)));
    assert.equal(report.environment, "local-mock");
    assert.equal(report.readOnly, true);
  } finally {
    await app.close();
  }
});

test("AG-02 reproducible synthetic staging sandbox verifies site, D1, Access admin, news Service Binding, and matches Worker", async () => {
  const evidence = await runSyntheticStagingSandbox();
  assert.equal(evidence.environment, "local-synthetic-sandbox");
  assert.equal(evidence.outboundRequests, 0);
  assert.equal(evidence.components.site, true);
  assert.ok(evidence.components.d1Migrations >= 10);
  assert.equal(evidence.components.accessAdmin, true);
  assert.equal(evidence.components.newsServiceBinding, true);
  assert.equal(evidence.components.matchesWorker, true);
});

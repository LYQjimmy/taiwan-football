import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

/**
 * AG-05.7 CLI Formal Launch Readiness Checker.
 *
 * Inspects local build/test artifacts and repository trust config (READ-ONLY),
 * never contacts Cloudflare or providers, and explicitly separates:
 * LOCAL_VERIFIED vs REMOTE_VERIFIED vs PENDING_APPROVAL vs BLOCKED.
 */

async function readJsonSafe(filepath) {
  try {
    return JSON.parse(await readFile(filepath, "utf8"));
  } catch {
    return null;
  }
}

export async function generateLaunchReadinessReport(options = {}) {
  const root = options.root ?? resolve(fileURLToPath(import.meta.url), "../../..");
  const vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  try {
    const { evaluateLaunchReadiness } = await vite.ssrLoadModule(
      "/lib/ops/launch-readiness.ts",
    );

    const summary = await readJsonSafe(resolve(root, ".test-results/summary.json"));
    const localCiPassed =
      Array.isArray(summary?.steps) &&
      summary.steps.length > 0 &&
      summary.steps.every((s) => s.exitCode === 0);

    const trust = await readJsonSafe(
      resolve(root, "config/mvp/staging-trust.json"),
    );
    const stagingTrustRootConfigured = Boolean(
      trust &&
        typeof trust.accountId === "string" &&
        /^[a-f0-9]{32}$/.test(trust.accountId) &&
        typeof trust.databaseId === "string" &&
        trust.databaseId !== "00000000-0000-4000-8000-000000000000" &&
        typeof trust.approvalKeySpki === "string" &&
        trust.approvalKeySpki.trim().length > 0,
    );

    const sidecarCfg = await readJsonSafe(resolve(root, "sidecar/wrangler.jsonc"));
    const matchesCfg = await readJsonSafe(
      resolve(root, "matches-sidecar/wrangler.jsonc"),
    );
    const stagingCfg = await readJsonSafe(resolve(root, "config/mvp/staging.json"));
    const cronsEmptyInRepo =
      Array.isArray(sidecarCfg?.triggers?.crons) &&
      sidecarCfg.triggers.crons.length === 0 &&
      Array.isArray(matchesCfg?.triggers?.crons) &&
      matchesCfg.triggers.crons.length === 0 &&
      Array.isArray(stagingCfg?.triggers?.crons) &&
      stagingCfg.triggers.crons.length === 0;

    const evidence = await readJsonSafe(
      resolve(root, ".test-results/launch-evidence.json"),
    );
    const stagingManifest = await readJsonSafe(
      resolve(root, ".test-results/staging/manifest.json"),
    );

    const remoteStagingAcceptance = options.remoteStagingPath
      ? await readJsonSafe(resolve(root, options.remoteStagingPath))
      : null;
    const remoteProductionAcceptance = options.remoteProductionPath
      ? await readJsonSafe(resolve(root, options.remoteProductionPath))
      : null;

    const report = evaluateLaunchReadiness({
      localCiPassed: options.localCiPassed ?? localCiPassed,
      typecheckPassed:
        options.typecheckPassed ?? evidence?.typecheckPassed === true,
      rscVerified: options.rscVerified ?? evidence?.rscVerified === true,
      auditZeroHigh: options.auditZeroHigh ?? evidence?.auditZeroHigh === true,
      stagingLocalSmokePassed:
        options.stagingLocalSmokePassed ??
        (evidence?.stagingLocalSmokePassed === true &&
          Boolean(stagingManifest?.artifacts?.site?.sha256)),
      recoveryDrillPassed:
        options.recoveryDrillPassed ?? evidence?.recoveryDrillPassed === true,
      stagingTrustRootConfigured,
      cronsEmptyInRepo,
      remoteStagingAcceptance,
      remoteProductionAcceptance,
      humanApprovals: options.humanApprovals,
    });

    await mkdir(resolve(root, ".test-results"), { recursive: true });
    await writeFile(
      resolve(root, ".test-results/launch-readiness.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
    return report;
  } finally {
    await vite.close();
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = new Set(process.argv.slice(2));
  const opts = {};
  if (args.has("--typecheck-passed")) opts.typecheckPassed = true;
  if (args.has("--rsc-verified")) opts.rscVerified = true;
  if (args.has("--audit-zero-high")) opts.auditZeroHigh = true;
  if (args.has("--staging-smoke-passed")) opts.stagingLocalSmokePassed = true;
  if (args.has("--recovery-passed")) opts.recoveryDrillPassed = true;
  const report = await generateLaunchReadinessReport(opts);
  console.log(JSON.stringify(report, null, 2));
}

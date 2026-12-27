import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { cleanEnv } from "./staging-artifact.mjs";

const outputDir = resolve(".test-results");
const pointerPath = resolve(outputDir, "production-build.json");

function parseArgs(argv) {
  const args = {
    grantRef: "",
    grantUntil: "",
    buildFolder: "",
    out: "",
    skipDryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--grant-ref") {
      args.grantRef = argv[++i] ?? "";
    } else if (token === "--grant-until") {
      args.grantUntil = argv[++i] ?? "";
    } else if (token === "--build-folder") {
      args.buildFolder = argv[++i] ?? "";
    } else if (token === "--out") {
      args.out = argv[++i] ?? "";
    } else if (token === "--skip-dry-run") {
      args.skipDryRun = true;
    } else {
      throw new Error(`unknown_arg:${token}`);
    }
  }
  return args;
}

function validateGrant(grantRef, grantUntil) {
  assert.match(
    grantRef,
    /^[A-Za-z0-9_-]{6,80}$/,
    "--grant-ref must match /^[A-Za-z0-9_-]{6,80}$/",
  );
  const endMs = Date.parse(grantUntil);
  assert.ok(Number.isFinite(endMs), "--grant-until must be a valid ISO-8601 UTC timestamp");
  assert.equal(
    new Date(endMs).toISOString(),
    grantUntil,
    "--grant-until must be canonical ISO-8601 UTC (e.g. 2027-06-30T23:59:59.000Z)",
  );
  assert.ok(endMs > Date.now(), "--grant-until must be in the future");
}

function toPosix(pathValue) {
  return pathValue.replaceAll("\\", "/");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  validateGrant(args.grantRef, args.grantUntil);

  let folder = args.buildFolder;
  if (!folder) {
    const pointer = JSON.parse(await readFile(pointerPath, "utf8"));
    folder = pointer?.folder ?? "";
  }
  assert.match(folder, /^prod-build-[a-zA-Z0-9]{6}$/, "invalid production build folder");

  const buildRoot = resolve(outputDir, folder);
  const serverDir = resolve(buildRoot, "package/server");
  const baseConfigPath = resolve(serverDir, "wrangler.public.json");
  const baseConfig = JSON.parse(await readFile(baseConfigPath, "utf8"));

  const outPath = args.out ? resolve(args.out) : resolve(buildRoot, "wrangler.v11.json");
  const outDir = dirname(outPath);

  const relMain = toPosix(relative(outDir, resolve(serverDir, baseConfig.main)));
  const relAssets = toPosix(relative(outDir, resolve(serverDir, baseConfig.assets.directory)));
  const relMigrations = toPosix(
    relative(outDir, resolve(serverDir, baseConfig.d1_databases[0].migrations_dir)),
  );

  const nextVars = {
    ...(baseConfig.vars ?? {}),
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: "v1.1-matches",
    MVP_MATCHES_READ: "enabled",
    MVP_NEWS_READ: "off",
    MVP_MATCHES_SYNC: "football-data",
    MVP_NEWS_INTEL_INGEST: "off",
    MVP_MATCHES_GRANT_REF: args.grantRef,
    MVP_MATCHES_GRANT_UNTIL: args.grantUntil,
    MATCHES_QUOTA_GOVERNANCE: "enabled",
    MATCHES_QUOTA_LIMIT: "1",
    MATCHES_QUOTA_CAP_SCHEDULE: "0",
    MATCHES_QUOTA_CAP_RETRY: "0",
    MATCHES_QUOTA_CAP_MANUAL: "0",
    MATCHES_QUOTA_SAFETY_BUFFER: "1",
  };
  // Clause 9.2 defense: never enable football-data crests automatically.
  delete nextVars.MVP_MATCHES_CREST_GRANT;

  const v11Config = {
    ...baseConfig,
    main: relMain,
    triggers: { crons: [] },
    assets: {
      ...baseConfig.assets,
      directory: relAssets,
    },
    d1_databases: baseConfig.d1_databases.map((db, idx) =>
      idx === 0 ? { ...db, migrations_dir: relMigrations } : db,
    ),
    vars: nextVars,
  };

  // Write UTF-8 strictly without BOM.
  const payload = JSON.stringify(v11Config, null, 2) + "\n";
  const bytes = Buffer.from(payload, "utf8");
  assert.ok(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf), "BOM forbidden");
  await writeFile(outPath, bytes);

  if (!args.skipDryRun) {
    execFileSync(
      process.execPath,
      [
        resolve("node_modules/wrangler/bin/wrangler.js"),
        "deploy",
        "--dry-run",
        "--config",
        outPath,
      ],
      {
        cwd: outDir,
        env: cleanEnv(),
        stdio: "inherit",
        windowsHide: true,
      },
    );
  }

  console.log(
    "PREPARE_V11_PASS",
    JSON.stringify({
      folder,
      outPath,
      grantRef: args.grantRef,
      grantUntil: args.grantUntil,
      crons: v11Config.triggers.crons,
      crestGrantPresent: "MVP_MATCHES_CREST_GRANT" in v11Config.vars,
      dryRunExecuted: !args.skipDryRun,
    }),
  );
}

main().catch((error) => {
  console.error("PREPARE_V11_FAIL", error instanceof Error ? error.message : String(error));
  process.exit(1);
});

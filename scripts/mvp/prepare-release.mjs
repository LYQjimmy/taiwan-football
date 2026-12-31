import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanEnv } from "./staging-artifact.mjs";

const outputDir = resolve(".test-results");
const pointerPath = resolve(outputDir, "production-build.json");

export const VALID_RELEASE_MODES = Object.freeze([
  "v1.1-matches",
  "v1.2-news",
  "v1.3-full",
]);

const VALID_MATCHES_SYNC = new Set(["football-data", "api-football", "off"]);
const VALID_ENABLED_OFF = new Set(["enabled", "off"]);
const VALID_PROD_NEWS_READ = new Set(["multi-source", "off"]);
const GRANT_REF_RE = /^[A-Za-z0-9_-]{6,80}$/;
const NEWS_AI_MODEL_RE = /^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/i;

function isExact(value, set) {
  return typeof value === "string" && set.has(value);
}

export function parseReleaseArgs(argv) {
  const args = {
    mode: "",
    grantRef: undefined,
    grantUntil: undefined,
    matchesRead: "enabled",
    matchesSync: "football-data",
    newsRead: undefined,
    newsIntelIngest: "off",
    newsAiSummarizer: undefined,
    newsAiModel: undefined,
    guides: undefined,
    editorialAdminIngest: undefined,
    buildFolder: "",
    out: "",
    skipDryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--mode") {
      args.mode = argv[++i] ?? "";
    } else if (token === "--grant-ref") {
      args.grantRef = argv[++i] ?? "";
    } else if (token === "--grant-until") {
      args.grantUntil = argv[++i] ?? "";
    } else if (token === "--matches-read") {
      args.matchesRead = argv[++i] ?? "";
    } else if (token === "--matches-sync") {
      args.matchesSync = argv[++i] ?? "";
    } else if (token === "--news-read") {
      args.newsRead = argv[++i] ?? "";
    } else if (token === "--news-intel-ingest") {
      args.newsIntelIngest = argv[++i] ?? "";
    } else if (token === "--news-ai-summarizer") {
      args.newsAiSummarizer = argv[++i] ?? "";
    } else if (token === "--news-ai-model") {
      args.newsAiModel = argv[++i] ?? "";
    } else if (token === "--guides") {
      args.guides = argv[++i] ?? "";
    } else if (token === "--editorial-admin-ingest") {
      args.editorialAdminIngest = argv[++i] ?? "";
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

export function validateGrantPair(grantRef, grantUntil, nowMs = Date.now()) {
  if (typeof grantRef !== "string" || !GRANT_REF_RE.test(grantRef)) {
    throw new Error("invalid_grant_ref: --grant-ref must match /^[A-Za-z0-9_-]{6,80}$/");
  }
  if (typeof grantUntil !== "string" || grantUntil.length === 0) {
    throw new Error("invalid_grant_until: --grant-until is required");
  }
  const endMs = Date.parse(grantUntil);
  if (!Number.isFinite(endMs)) {
    throw new Error("invalid_grant_until: --grant-until must be a valid ISO-8601 UTC timestamp");
  }
  if (new Date(endMs).toISOString() !== grantUntil) {
    throw new Error(
      "invalid_grant_until: --grant-until must be canonical ISO-8601 UTC (e.g. 2027-06-30T23:59:59.000Z)",
    );
  }
  if (endMs <= nowMs) {
    throw new Error("expired_grant_until: --grant-until must be in the future");
  }
}

/**
 * Validates CLI / programmatic release options strictly fail-closed using exact
 * equality (`===`, no `.trim()`), matching `config/mvp/production-entry.js` and
 * `db/index.ts` 100%.
 */
export function validateAndResolveReleaseVars(options, nowMs = Date.now()) {
  const mode = options?.mode;
  if (
    mode !== "v1.1-matches" &&
    mode !== "v1.2-news" &&
    mode !== "v1.3-full"
  ) {
    throw new Error(
      `invalid_mode: --mode must be exact v1.1-matches | v1.2-news | v1.3-full (got ${JSON.stringify(mode)})`,
    );
  }

  const matchesRead = options.matchesRead ?? "enabled";
  if (!isExact(matchesRead, VALID_ENABLED_OFF)) {
    throw new Error(`invalid_matches_read:${JSON.stringify(matchesRead)}`);
  }

  const matchesSync = options.matchesSync ?? "football-data";
  if (!isExact(matchesSync, VALID_MATCHES_SYNC)) {
    throw new Error(`invalid_matches_sync:${JSON.stringify(matchesSync)}`);
  }

  const newsIntelIngest = options.newsIntelIngest ?? "off";
  if (!isExact(newsIntelIngest, VALID_ENABLED_OFF)) {
    throw new Error(`invalid_news_intel_ingest:${JSON.stringify(newsIntelIngest)}`);
  }

  let newsRead = options.newsRead;
  let newsAiSummarizer = options.newsAiSummarizer;
  const newsAiModel = options.newsAiModel;
  if (newsAiModel !== undefined) {
    if (
      typeof newsAiModel !== "string" ||
      newsAiModel.length > 64 ||
      !NEWS_AI_MODEL_RE.test(newsAiModel)
    ) {
      throw new Error(`invalid_news_ai_model:${JSON.stringify(newsAiModel)}`);
    }
  }
  if (mode === "v1.1-matches") {
    if (newsRead === undefined) newsRead = "off";
    if (newsAiSummarizer === undefined) newsAiSummarizer = "off";
    if (newsRead !== "off") {
      throw new Error(`forbidden_news_read_in_v11:${JSON.stringify(newsRead)}`);
    }
    if (newsIntelIngest !== "off") {
      throw new Error(`forbidden_news_intel_ingest_in_v11:${JSON.stringify(newsIntelIngest)}`);
    }
    if (newsAiSummarizer !== "off") {
      throw new Error(`forbidden_news_ai_summarizer_in_v11:${JSON.stringify(newsAiSummarizer)}`);
    }
    if (newsAiModel !== undefined) {
      throw new Error(`forbidden_news_ai_model_in_v11:${JSON.stringify(newsAiModel)}`);
    }
  } else {
    if (newsRead === undefined) newsRead = "multi-source";
    if (newsAiSummarizer === undefined) newsAiSummarizer = "off";
    if (!isExact(newsRead, VALID_PROD_NEWS_READ)) {
      throw new Error(`invalid_news_read:${JSON.stringify(newsRead)}`);
    }
    if (!isExact(newsAiSummarizer, VALID_ENABLED_OFF)) {
      throw new Error(`invalid_news_ai_summarizer:${JSON.stringify(newsAiSummarizer)}`);
    }
  }

  let guides = options.guides;
  if (mode === "v1.3-full") {
    if (guides === undefined) guides = "enabled";
    if (!isExact(guides, VALID_ENABLED_OFF)) {
      throw new Error(`invalid_guides_flag:${JSON.stringify(guides)}`);
    }
  } else {
    if (guides === undefined) guides = "off";
    if (guides !== "off") {
      throw new Error(`forbidden_guides_in_${mode}:${JSON.stringify(guides)}`);
    }
  }

  let editorialAdminIngest = options.editorialAdminIngest;
  if (mode === "v1.3-full") {
    if (editorialAdminIngest === undefined) editorialAdminIngest = "off";
    if (!isExact(editorialAdminIngest, VALID_ENABLED_OFF)) {
      throw new Error(`invalid_editorial_admin_ingest:${JSON.stringify(editorialAdminIngest)}`);
    }
  } else {
    if (editorialAdminIngest === undefined) editorialAdminIngest = "off";
    if (editorialAdminIngest !== "off") {
      throw new Error(
        `forbidden_editorial_admin_ingest_in_${mode}:${JSON.stringify(editorialAdminIngest)}`,
      );
    }
  }

  const hasGrantRef = options.grantRef !== undefined;
  const hasGrantUntil = options.grantUntil !== undefined;
  if (matchesSync !== "off") {
    validateGrantPair(options.grantRef, options.grantUntil, nowMs);
  } else if (hasGrantRef || hasGrantUntil) {
    // Reject partial or invalid grant params even when sync is off.
    validateGrantPair(options.grantRef, options.grantUntil, nowMs);
  }

  const vars = {
    MVP_STAGE: "production",
    P0_PUBLIC: "enabled",
    MVP_RELEASE_MODE: mode,
    MVP_MATCHES_READ: matchesRead,
    MVP_NEWS_READ: newsRead,
    MVP_MATCHES_SYNC: matchesSync,
    MVP_NEWS_INTEL_INGEST: newsIntelIngest,
    ...(mode !== "v1.1-matches"
      ? {
          MVP_NEWS_AI_SUMMARIZER: newsAiSummarizer,
          ...(newsAiModel !== undefined ? { MVP_NEWS_AI_MODEL: newsAiModel } : {}),
        }
      : {}),
    MVP_GUIDES_ENABLED: guides,
    ...(mode === "v1.3-full"
      ? { MVP_EDITORIAL_ADMIN_INGEST: editorialAdminIngest }
      : {}),
  };

  if (matchesSync !== "off") {
    vars.MVP_MATCHES_GRANT_REF = options.grantRef;
    vars.MVP_MATCHES_GRANT_UNTIL = options.grantUntil;
    vars.MATCHES_QUOTA_GOVERNANCE = "enabled";
    vars.MATCHES_QUOTA_LIMIT = "1";
    vars.MATCHES_QUOTA_CAP_SCHEDULE = "0";
    vars.MATCHES_QUOTA_CAP_RETRY = "0";
    vars.MATCHES_QUOTA_CAP_MANUAL = "0";
    vars.MATCHES_QUOTA_SAFETY_BUFFER = "1";
  }

  return vars;
}

function toPosix(pathValue) {
  return pathValue.replaceAll("\\", "/");
}

export function buildReleaseWranglerConfig({
  baseConfig,
  serverDir,
  outDir,
  releaseVars,
}) {
  const relMain = toPosix(relative(outDir, resolve(serverDir, baseConfig.main)));
  const relAssets = toPosix(
    relative(outDir, resolve(serverDir, baseConfig.assets.directory)),
  );
  const relMigrations = toPosix(
    relative(outDir, resolve(serverDir, baseConfig.d1_databases[0].migrations_dir)),
  );

  const nextVars = {
    ...(baseConfig.vars ?? {}),
    ...releaseVars,
  };
  // Clause 9.2 defense: never enable football-data crests automatically.
  delete nextVars.MVP_MATCHES_CREST_GRANT;
  if (releaseVars.MVP_MATCHES_SYNC === "off") {
    delete nextVars.MVP_MATCHES_GRANT_REF;
    delete nextVars.MVP_MATCHES_GRANT_UNTIL;
  }
  if (releaseVars.MVP_RELEASE_MODE === "v1.1-matches") {
    delete nextVars.MVP_NEWS_AI_SUMMARIZER;
    delete nextVars.MVP_NEWS_AI_MODEL;
  } else if (releaseVars.MVP_NEWS_AI_MODEL === undefined) {
    delete nextVars.MVP_NEWS_AI_MODEL;
  }
  if (releaseVars.MVP_RELEASE_MODE !== "v1.3-full") {
    delete nextVars.MVP_EDITORIAL_ADMIN_INGEST;
  }

  return {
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
}

export async function prepareRelease(argv = process.argv.slice(2)) {
  const args = parseReleaseArgs(argv);
  const releaseVars = validateAndResolveReleaseVars(args);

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

  const outPath = args.out
    ? resolve(args.out)
    : resolve(buildRoot, `wrangler.${args.mode}.json`);
  const outDir = dirname(outPath);

  const config = buildReleaseWranglerConfig({
    baseConfig,
    serverDir,
    outDir,
    releaseVars,
  });

  // Write UTF-8 strictly without BOM.
  const payload = JSON.stringify(config, null, 2) + "\n";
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

  return {
    folder,
    mode: args.mode,
    outPath,
    crons: config.triggers.crons,
    crestGrantPresent: "MVP_MATCHES_CREST_GRANT" in config.vars,
    dryRunExecuted: !args.skipDryRun,
    vars: config.vars,
  };
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  prepareRelease()
    .then((summary) => {
      console.log(
        "PREPARE_RELEASE_PASS",
        JSON.stringify({
          folder: summary.folder,
          mode: summary.mode,
          outPath: summary.outPath,
          crons: summary.crons,
          crestGrantPresent: summary.crestGrantPresent,
          dryRunExecuted: summary.dryRunExecuted,
        }),
      );
    })
    .catch((error) => {
      console.error(
        "PREPARE_RELEASE_FAIL",
        error instanceof Error ? error.message : String(error),
      );
      process.exit(1);
    });
}

import "server-only";

import { drizzle } from "drizzle-orm/d1";
import {
  footballDataCrestAllowed,
  matchGrantProvider,
  type MatchRelease,
} from "../lib/mvp-release";
import * as schema from "./schema";

type D1TestGlobal = typeof globalThis & {
  __SITES_D1_TEST_DATABASE__?: D1Database;
};

export type DeployedReadsEnv = MatchRelease & {
  P0_PUBLIC?: string;
  MVP_NEWS_READ?: string;
  MVP_MATCHES_READ?: string;
  MVP_NEWS_INTEL_INGEST?: string;
  MVP_NEWS_AI_SUMMARIZER?: string;
  MVP_NEWS_AI_MODEL?: string;
  MVP_GUIDES_ENABLED?: string;
  MVP_EDITORIAL_ADMIN_INGEST?: string;
  MVP_RELEASE_MODE?: string;
  REL_ADMIN_ORIGIN?: string;
  REL_NEWS_SYNC?: string;
};

export type DeployedReads = {
  stage: string | null;
  releaseMode: string | null;
  news: boolean;
  newsMode: "off" | "433" | "multi-source";
  matches: boolean;
  guides: boolean;
  allowedMatchProviders: readonly ("api_football" | "football_data")[];
  footballDataCrestAllowed: boolean;
  /** True when flag resolution failed closed due to missing/invalid/errored runtime env. */
  isFailClosed: boolean;
  /**
   * True ONLY inside an explicit non-production Node.js unit test process
   * outside Cloudflare Workers where `cloudflare:workers` does not exist.
   */
  isLocalNodeTestContext: boolean;
};

export const CLOSED_DEPLOYED_READS: Readonly<DeployedReads> = Object.freeze({
  stage: "production",
  releaseMode: null,
  news: false,
  newsMode: "off",
  matches: false,
  guides: false,
  allowedMatchProviders: [],
  footballDataCrestAllowed: false,
  isFailClosed: true,
  isLocalNodeTestContext: false,
});

function isCloudflareWorkerRuntime(): boolean {
  const ua =
    typeof globalThis.navigator?.userAgent === "string"
      ? globalThis.navigator.userAgent
      : "";
  return (
    ua.includes("Cloudflare-Workers") ||
    typeof (globalThis as Record<string, unknown>).WebSocketPair !== "undefined"
  );
}

function isMissingCloudflareSchemeInNode(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  const message = String((error as { message?: unknown }).message ?? "");
  return (
    code === "ERR_UNSUPPORTED_ESM_URL_SCHEME" ||
    code === "ERR_MODULE_NOT_FOUND" ||
    /Only URLs with a scheme|Cannot find package 'cloudflare:workers'|Cannot find module 'cloudflare:workers'/i.test(
      message,
    )
  );
}

function hasExplicitNodeTestSignal(
  procEnv: Record<string, string | undefined> | undefined,
): boolean {
  if (!procEnv) return false;
  return (
    Boolean(procEnv.NODE_TEST_CONTEXT) ||
    procEnv.NODE_ENV === "test" ||
    procEnv.MVP_LOCAL_NODE_TEST === "1"
  );
}

function isExactOptionalOff(value: unknown): boolean {
  return value === undefined || value === "off";
}

function isExactEnabledOrOff(value: unknown): boolean {
  return value === "enabled" || value === "off";
}

function isExactMatchSync(value: unknown): boolean {
  return (
    value === "football-data" || value === "api-football" || value === "off"
  );
}

function isExactNewsReadProd(value: unknown): boolean {
  return value === "multi-source" || value === "off";
}

const NEWS_AI_MODEL_RE = /^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/i;

function isValidOptionalNewsAiModel(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "string" &&
      value.length <= 64 &&
      NEWS_AI_MODEL_RE.test(value))
  );
}

function isKnownReleaseMode(value: unknown): boolean {
  return (
    value === "p0" ||
    value === "v1.1-matches" ||
    value === "v1.2-news" ||
    value === "v1.3-full"
  );
}

/**
 * Validates runtime flags strictly fail-closed using exact string equality (`===`, no `.trim()`):
 * - Missing or unrecognized `MVP_STAGE` (must be exact `"production"` or `"staging"`)
 *   immediately returns `CLOSED_DEPLOYED_READS`.
 * - In `"production"`, enforces 100% equivalence with `config/mvp/production-entry.js`:
 *   requires `P0_PUBLIC === "enabled"` and explicit valid values for all 4 core flags
 *   (`MVP_MATCHES_READ`, `MVP_NEWS_READ`, `MVP_MATCHES_SYNC`, `MVP_NEWS_INTEL_INGEST`),
 *   plus explicit `MVP_GUIDES_ENABLED` (`"enabled" | "off"`) in `v1.3-full`.
 *   No single-variable direct-worker shortcut or missing-flag fallback is permitted.
 * - In `"staging"`, preserves dual-provider staging reads while strictly rejecting
 *   whitespace-padded or unknown release mode / feature flag values.
 */
export function resolveDeployedReadsFromEnv(
  env: DeployedReadsEnv | null | undefined,
): DeployedReads {
  if (!env || typeof env !== "object") {
    return CLOSED_DEPLOYED_READS;
  }

  if (!isValidOptionalNewsAiModel(env.MVP_NEWS_AI_MODEL)) {
    return CLOSED_DEPLOYED_READS;
  }

  if (env.MVP_STAGE === "staging") {
    if (
      env.MVP_RELEASE_MODE !== undefined &&
      !isKnownReleaseMode(env.MVP_RELEASE_MODE)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    if (
      env.MVP_NEWS_READ !== undefined &&
      env.MVP_NEWS_READ !== "off" &&
      env.MVP_NEWS_READ !== "433" &&
      env.MVP_NEWS_READ !== "multi-source"
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    if (
      env.MVP_MATCHES_READ !== undefined &&
      !isExactEnabledOrOff(env.MVP_MATCHES_READ)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    if (
      env.MVP_MATCHES_SYNC !== undefined &&
      !isExactMatchSync(env.MVP_MATCHES_SYNC)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    if (
      env.MVP_NEWS_INTEL_INGEST !== undefined &&
      !isExactEnabledOrOff(env.MVP_NEWS_INTEL_INGEST)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    if (
      env.MVP_NEWS_AI_SUMMARIZER !== undefined &&
      !isExactEnabledOrOff(env.MVP_NEWS_AI_SUMMARIZER)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    if (
      env.MVP_GUIDES_ENABLED !== undefined &&
      !isExactEnabledOrOff(env.MVP_GUIDES_ENABLED)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    if (
      env.MVP_EDITORIAL_ADMIN_INGEST !== undefined &&
      !isExactEnabledOrOff(env.MVP_EDITORIAL_ADMIN_INGEST)
    ) {
      return CLOSED_DEPLOYED_READS;
    }

    const newsMode =
      env.MVP_NEWS_READ === "multi-source"
        ? ("multi-source" as const)
        : env.MVP_NEWS_READ === "433"
          ? ("433" as const)
          : ("off" as const);
    const matchesEnabled = env.MVP_MATCHES_READ === "enabled";
    const guidesEnabled = env.MVP_GUIDES_ENABLED === "enabled";
    return {
      stage: "staging",
      releaseMode: env.MVP_RELEASE_MODE ?? null,
      news: newsMode !== "off",
      newsMode,
      matches: matchesEnabled,
      guides: guidesEnabled,
      allowedMatchProviders: matchesEnabled
        ? ["api_football", "football_data"]
        : [],
      footballDataCrestAllowed: footballDataCrestAllowed(env),
      isFailClosed: false,
      isLocalNodeTestContext: false,
    };
  }

  if (env.MVP_STAGE !== "production" || env.P0_PUBLIC !== "enabled") {
    return CLOSED_DEPLOYED_READS;
  }

  // Exact 100% match with config/mvp/production-entry.js
  const isP0 =
    (env.MVP_RELEASE_MODE === undefined || env.MVP_RELEASE_MODE === "p0") &&
    env.MVP_MATCHES_READ === "off" &&
    env.MVP_MATCHES_SYNC === "off" &&
    env.MVP_NEWS_READ === "off" &&
    env.MVP_NEWS_INTEL_INGEST === "off" &&
    isExactOptionalOff(env.MVP_NEWS_AI_SUMMARIZER) &&
    isExactOptionalOff(env.MVP_GUIDES_ENABLED) &&
    isExactOptionalOff(env.MVP_EDITORIAL_ADMIN_INGEST);

  if (isP0) {
    return {
      stage: "production",
      releaseMode: "p0",
      news: false,
      newsMode: "off",
      matches: false,
      guides: false,
      allowedMatchProviders: [],
      footballDataCrestAllowed: false,
      isFailClosed: false,
      isLocalNodeTestContext: false,
    };
  }

  const isV11Matches =
    env.MVP_RELEASE_MODE === "v1.1-matches" &&
    isExactEnabledOrOff(env.MVP_MATCHES_READ) &&
    isExactMatchSync(env.MVP_MATCHES_SYNC) &&
    env.MVP_NEWS_READ === "off" &&
    env.MVP_NEWS_INTEL_INGEST === "off" &&
    isExactOptionalOff(env.MVP_NEWS_AI_SUMMARIZER) &&
    isExactOptionalOff(env.MVP_GUIDES_ENABLED) &&
    isExactOptionalOff(env.MVP_EDITORIAL_ADMIN_INGEST);

  if (isV11Matches) {
    const matchesEnabled = env.MVP_MATCHES_READ === "enabled";
    const grantedProvider = matchGrantProvider(env);
    return {
      stage: "production",
      releaseMode: "v1.1-matches",
      news: false,
      newsMode: "off",
      matches: matchesEnabled,
      guides: false,
      allowedMatchProviders:
        matchesEnabled && grantedProvider
          ? [grantedProvider === "football-data" ? "football_data" : "api_football"]
          : [],
      footballDataCrestAllowed: footballDataCrestAllowed(env),
      isFailClosed: false,
      isLocalNodeTestContext: false,
    };
  }

  const isV12News =
    env.MVP_RELEASE_MODE === "v1.2-news" &&
    isExactEnabledOrOff(env.MVP_MATCHES_READ) &&
    isExactMatchSync(env.MVP_MATCHES_SYNC) &&
    isExactNewsReadProd(env.MVP_NEWS_READ) &&
    isExactEnabledOrOff(env.MVP_NEWS_INTEL_INGEST) &&
    (env.MVP_NEWS_AI_SUMMARIZER === undefined ||
      isExactEnabledOrOff(env.MVP_NEWS_AI_SUMMARIZER)) &&
    isExactOptionalOff(env.MVP_GUIDES_ENABLED) &&
    isExactOptionalOff(env.MVP_EDITORIAL_ADMIN_INGEST);

  if (isV12News) {
    const newsMode =
      env.MVP_NEWS_READ === "multi-source"
        ? ("multi-source" as const)
        : ("off" as const);
    const matchesEnabled = env.MVP_MATCHES_READ === "enabled";
    const grantedProvider = matchGrantProvider(env);
    return {
      stage: "production",
      releaseMode: "v1.2-news",
      news: newsMode === "multi-source",
      newsMode,
      matches: matchesEnabled,
      guides: false,
      allowedMatchProviders:
        matchesEnabled && grantedProvider
          ? [grantedProvider === "football-data" ? "football_data" : "api_football"]
          : [],
      footballDataCrestAllowed: footballDataCrestAllowed(env),
      isFailClosed: false,
      isLocalNodeTestContext: false,
    };
  }

  const isV13Full =
    env.MVP_RELEASE_MODE === "v1.3-full" &&
    isExactEnabledOrOff(env.MVP_MATCHES_READ) &&
    isExactMatchSync(env.MVP_MATCHES_SYNC) &&
    isExactNewsReadProd(env.MVP_NEWS_READ) &&
    isExactEnabledOrOff(env.MVP_NEWS_INTEL_INGEST) &&
    (env.MVP_NEWS_AI_SUMMARIZER === undefined ||
      isExactEnabledOrOff(env.MVP_NEWS_AI_SUMMARIZER)) &&
    isExactEnabledOrOff(env.MVP_GUIDES_ENABLED) &&
    (env.MVP_EDITORIAL_ADMIN_INGEST === undefined ||
      isExactEnabledOrOff(env.MVP_EDITORIAL_ADMIN_INGEST));

  if (isV13Full) {
    const newsMode =
      env.MVP_NEWS_READ === "multi-source"
        ? ("multi-source" as const)
        : ("off" as const);
    const matchesEnabled = env.MVP_MATCHES_READ === "enabled";
    const guidesEnabled = env.MVP_GUIDES_ENABLED === "enabled";
    const grantedProvider = matchGrantProvider(env);
    return {
      stage: "production",
      releaseMode: "v1.3-full",
      news: newsMode === "multi-source",
      newsMode,
      matches: matchesEnabled,
      guides: guidesEnabled,
      allowedMatchProviders:
        matchesEnabled && grantedProvider
          ? [grantedProvider === "football-data" ? "football_data" : "api_football"]
          : [],
      footballDataCrestAllowed: footballDataCrestAllowed(env),
      isFailClosed: false,
      isLocalNodeTestContext: false,
    };
  }

  // Any unrecognized mode or incomplete/invalid flag combination fails closed
  return CLOSED_DEPLOYED_READS;
}

function readRuntimeProcessEnv(): Record<string, string | undefined> | undefined {
  const liveEnv = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  const staticEnv = typeof process !== "undefined" ? process.env : undefined;
  if (liveEnv && staticEnv && liveEnv !== staticEnv) {
    return { ...liveEnv, ...staticEnv };
  }
  return liveEnv ?? staticEnv;
}

/**
 * Pure, testable flag evaluator enforcing fail-closed behavior in production,
 * in Cloudflare Workers, on invalid/missing stage/flags, or outside an explicit
 * non-production Node.js test harness.
 */
export async function evaluateDeployedReads(options?: {
  loadEnv?: () => Promise<DeployedReadsEnv | null | undefined>;
  isWorkerRuntime?: boolean;
  processEnv?: Record<string, string | undefined>;
  isNodeRuntime?: boolean;
}): Promise<DeployedReads> {
  const isWorker = options?.isWorkerRuntime ?? isCloudflareWorkerRuntime();
  const procEnv =
    options?.processEnv !== undefined
      ? options.processEnv
      : readRuntimeProcessEnv();
  const isNode =
    options?.isNodeRuntime ??
    (typeof process !== "undefined" && Boolean(process.versions?.node));
  const loader =
    options?.loadEnv ??
    (async () => {
      const mod = await import("cloudflare:workers");
      return mod.env as DeployedReadsEnv | undefined;
    });

  try {
    const env = await loader();
    if (!env || typeof env !== "object") {
      return CLOSED_DEPLOYED_READS;
    }
    return resolveDeployedReadsFromEnv(env);
  } catch (error) {
    // Strictly fail closed in Cloudflare Workers, in production stage, outside
    // an explicit Node.js test context, or on any unexpected loader failure.
    if (
      isWorker ||
      !isNode ||
      procEnv?.MVP_STAGE === "production" ||
      !hasExplicitNodeTestSignal(procEnv) ||
      !isMissingCloudflareSchemeInNode(error)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    // Explicit non-production Node.js unit-test fallback (outside Cloudflare Workers).
    return {
      stage: procEnv?.MVP_STAGE ?? null,
      releaseMode: procEnv?.MVP_RELEASE_MODE ?? null,
      news: procEnv?.MVP_NEWS_READ !== "off",
      newsMode:
        procEnv?.MVP_NEWS_READ === "433"
          ? "433"
          : procEnv?.MVP_NEWS_READ === "off"
            ? "off"
            : "multi-source",
      matches: procEnv?.MVP_MATCHES_READ !== "off",
      guides: procEnv?.MVP_GUIDES_ENABLED === "enabled",
      allowedMatchProviders:
        procEnv?.MVP_MATCHES_READ === "off"
          ? []
          : ["api_football", "football_data"],
      footballDataCrestAllowed: false,
      isFailClosed: false,
      isLocalNodeTestContext: true,
    };
  }
}

export async function deployedReads(): Promise<DeployedReads> {
  return evaluateDeployedReads();
}

/**
 * Returns whether public UI navigation should link to `/transfer-news`.
 * Strictly fails closed (`false`) when flags are unavailable, invalid,
 * in `v1.1-matches`, or when `MVP_NEWS_READ === "off"`.
 */
export async function isPublicNewsNavEnabled(
  readsOverride?: DeployedReads,
): Promise<boolean> {
  const reads = readsOverride ?? (await deployedReads());
  if (reads.isFailClosed) return false;
  if (reads.releaseMode === "v1.1-matches") return false;
  return reads.news;
}

/**
 * Returns whether `/sitemap.xml` should include `/transfer-news`.
 * Strictly fails closed (`false`) on any fail-closed/invalid/empty env.
 * Only includes `/transfer-news` for verified `p0`, enabled `v1.2-news`/`v1.3-full`,
 * or an explicit non-production Node test context.
 */
export async function isPublicNewsSitemapEnabled(
  readsOverride?: DeployedReads,
): Promise<boolean> {
  const reads = readsOverride ?? (await deployedReads());
  if (reads.isFailClosed) return false;
  if (reads.isLocalNodeTestContext) return reads.news;
  if (reads.releaseMode === "v1.1-matches") return false;
  if (reads.stage === "production" && reads.releaseMode === "p0") return true;
  return reads.news;
}

/**
 * Returns whether public UI navigation and sitemap should expose `/guides`
 * (v1.3 editorial guides & focus match viewing column).
 * Strictly fails closed (`false`) when flags are unavailable or outside `v1.3-full`.
 */
export async function isPublicGuidesNavEnabled(
  readsOverride?: DeployedReads,
): Promise<boolean> {
  const reads = readsOverride ?? (await deployedReads());
  if (reads.isFailClosed) return false;
  return reads.guides;
}

export async function getD1(): Promise<D1Database> {
  let database: D1Database | undefined;

  try {
    const { env } = await import("cloudflare:workers");
    database = env.DB;
  } catch {
    database = (globalThis as D1TestGlobal).__SITES_D1_TEST_DATABASE__;
  }

  if (!database) {
    throw new Error(
      "Cloudflare D1 binding `DB` is unavailable. Set the `d1` field in .openai/hosting.json to `DB` or let your control plane inject the real binding values before using the database."
    );
  }

  return database;
}

export async function getDb() {
  return drizzle(await getD1(), { schema });
}

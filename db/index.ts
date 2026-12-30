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
  MVP_GUIDES_ENABLED?: string;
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

function isOffOrUnset(value: unknown): boolean {
  return value === undefined || value === "" || value === "off";
}

function isEnabledOrOffOrUnset(value: unknown): boolean {
  return value === "enabled" || isOffOrUnset(value);
}

function isValidMatchSyncFlag(value: unknown): boolean {
  return (
    isOffOrUnset(value) ||
    value === "football-data" ||
    value === "api-football"
  );
}

/**
 * Validates runtime flags strictly fail-closed:
 * - Missing, empty, or unrecognized `MVP_STAGE` (must be `"production"` or `"staging"`)
 *   immediately returns `CLOSED_DEPLOYED_READS`.
 * - In `"production"`, enforces the exact release-mode flag matrix aligned 100% with
 *   `config/mvp/production-entry.js` (`p0`, `v1.1-matches`, `v1.2-news`, `v1.3-full`);
 *   any invalid release mode or cross-mode flag violation returns `CLOSED_DEPLOYED_READS`.
 */
export function resolveDeployedReadsFromEnv(
  env: DeployedReadsEnv | null | undefined,
): DeployedReads {
  if (!env || typeof env !== "object") {
    return CLOSED_DEPLOYED_READS;
  }

  const stage = typeof env.MVP_STAGE === "string" ? env.MVP_STAGE.trim() : "";
  if (stage !== "production" && stage !== "staging") {
    return CLOSED_DEPLOYED_READS;
  }

  const rawReleaseMode =
    typeof env.MVP_RELEASE_MODE === "string" ? env.MVP_RELEASE_MODE.trim() : "";

  if (stage === "staging") {
    if (
      env.MVP_NEWS_READ !== undefined &&
      env.MVP_NEWS_READ !== "" &&
      env.MVP_NEWS_READ !== "off" &&
      env.MVP_NEWS_READ !== "433" &&
      env.MVP_NEWS_READ !== "multi-source"
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    if (!isEnabledOrOffOrUnset(env.MVP_MATCHES_READ)) {
      return CLOSED_DEPLOYED_READS;
    }
    if (!isEnabledOrOffOrUnset(env.MVP_GUIDES_ENABLED)) {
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
      releaseMode: rawReleaseMode || null,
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

  // stage === "production"
  // Internal pre-v1.1 direct-worker control-plane contexts (private admin / 433 / matches-release)
  // have no MVP_RELEASE_MODE and no P0_PUBLIC, and carry explicit operator/schedule/grant bindings.
  const isInternalDirectWorkerContext =
    rawReleaseMode === "" &&
    env.P0_PUBLIC === undefined &&
    Boolean(env.REL_ADMIN_ORIGIN || env.REL_NEWS_SYNC || env.MVP_MATCHES_GRANT_REF);

  if (isInternalDirectWorkerContext) {
    if (
      env.MVP_NEWS_READ !== undefined &&
      env.MVP_NEWS_READ !== "" &&
      env.MVP_NEWS_READ !== "off" &&
      env.MVP_NEWS_READ !== "433" &&
      env.MVP_NEWS_READ !== "multi-source"
    ) {
      return CLOSED_DEPLOYED_READS;
    }
    if (!isEnabledOrOffOrUnset(env.MVP_MATCHES_READ) || !isOffOrUnset(env.MVP_GUIDES_ENABLED)) {
      return CLOSED_DEPLOYED_READS;
    }
    const newsMode =
      env.MVP_NEWS_READ === "multi-source"
        ? ("multi-source" as const)
        : env.MVP_NEWS_READ === "433"
          ? ("433" as const)
          : ("off" as const);
    const matchesEnabled = env.MVP_MATCHES_READ === "enabled";
    const grantedProvider = matchGrantProvider(env);
    const allowedMatchProviders: readonly ("api_football" | "football_data")[] =
      !matchesEnabled
        ? []
        : grantedProvider
          ? [grantedProvider === "football-data" ? "football_data" : "api_football"]
          : [];
    return {
      stage: "production",
      releaseMode: null,
      news: newsMode !== "off",
      newsMode,
      matches: matchesEnabled,
      guides: false,
      allowedMatchProviders,
      footballDataCrestAllowed: footballDataCrestAllowed(env),
      isFailClosed: false,
      isLocalNodeTestContext: false,
    };
  }

  // Strict production release-mode matrix aligned 100% with config/mvp/production-entry.js
  const effectiveMode = rawReleaseMode || "p0";

  if (effectiveMode === "p0") {
    if (
      !isOffOrUnset(env.MVP_MATCHES_READ) ||
      !isOffOrUnset(env.MVP_NEWS_READ) ||
      !isOffOrUnset(env.MVP_MATCHES_SYNC) ||
      !isOffOrUnset(env.MVP_NEWS_INTEL_INGEST) ||
      !isOffOrUnset(env.MVP_GUIDES_ENABLED)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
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

  if (effectiveMode === "v1.1-matches") {
    if (
      !isOffOrUnset(env.MVP_NEWS_READ) ||
      !isOffOrUnset(env.MVP_NEWS_INTEL_INGEST) ||
      !isOffOrUnset(env.MVP_GUIDES_ENABLED) ||
      !isEnabledOrOffOrUnset(env.MVP_MATCHES_READ) ||
      !isValidMatchSyncFlag(env.MVP_MATCHES_SYNC)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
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

  if (effectiveMode === "v1.2-news") {
    const validNewsRead =
      env.MVP_NEWS_READ === "multi-source" || isOffOrUnset(env.MVP_NEWS_READ);
    if (
      !validNewsRead ||
      !isOffOrUnset(env.MVP_GUIDES_ENABLED) ||
      !isEnabledOrOffOrUnset(env.MVP_MATCHES_READ) ||
      !isValidMatchSyncFlag(env.MVP_MATCHES_SYNC) ||
      !isEnabledOrOffOrUnset(env.MVP_NEWS_INTEL_INGEST)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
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

  if (effectiveMode === "v1.3-full") {
    const validNewsRead =
      env.MVP_NEWS_READ === "multi-source" || isOffOrUnset(env.MVP_NEWS_READ);
    if (
      !validNewsRead ||
      !isEnabledOrOffOrUnset(env.MVP_GUIDES_ENABLED) ||
      !isEnabledOrOffOrUnset(env.MVP_MATCHES_READ) ||
      !isValidMatchSyncFlag(env.MVP_MATCHES_SYNC) ||
      !isEnabledOrOffOrUnset(env.MVP_NEWS_INTEL_INGEST)
    ) {
      return CLOSED_DEPLOYED_READS;
    }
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

  // Unknown MVP_RELEASE_MODE fails closed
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

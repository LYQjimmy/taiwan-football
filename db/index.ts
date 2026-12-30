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
  MVP_NEWS_READ?: string;
  MVP_MATCHES_READ?: string;
  MVP_GUIDES_ENABLED?: string;
  MVP_RELEASE_MODE?: string;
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
  /** True when flag resolution failed closed due to missing/errored runtime env. */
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

export function resolveDeployedReadsFromEnv(
  env: DeployedReadsEnv | null | undefined,
): DeployedReads {
  if (!env || typeof env !== "object") {
    return CLOSED_DEPLOYED_READS;
  }
  const releaseMode =
    typeof env.MVP_RELEASE_MODE === "string" && env.MVP_RELEASE_MODE.trim()
      ? env.MVP_RELEASE_MODE.trim()
      : null;
  const isProduction = env.MVP_STAGE === "production";
  const rawNewsMode =
    env.MVP_NEWS_READ === "multi-source"
      ? ("multi-source" as const)
      : env.MVP_NEWS_READ === "433"
        ? ("433" as const)
        : ("off" as const);
  const newsMode = releaseMode === "v1.1-matches" ? ("off" as const) : rawNewsMode;
  const matchesEnabled = env.MVP_MATCHES_READ === "enabled";
  const guidesEnabled =
    env.MVP_GUIDES_ENABLED === "enabled" &&
    (!isProduction || releaseMode === "v1.3-full");
  const grantedProvider = isProduction ? matchGrantProvider(env) : null;
  const allowedMatchProviders: readonly ("api_football" | "football_data")[] =
    !matchesEnabled
      ? []
      : isProduction
        ? grantedProvider
          ? [grantedProvider === "football-data" ? "football_data" : "api_football"]
          : []
        : ["api_football", "football_data"];

  return {
    stage: typeof env.MVP_STAGE === "string" ? env.MVP_STAGE : null,
    releaseMode,
    news: newsMode !== "off",
    newsMode,
    matches: matchesEnabled,
    guides: guidesEnabled,
    allowedMatchProviders,
    footballDataCrestAllowed: footballDataCrestAllowed(env),
    isFailClosed: false,
    isLocalNodeTestContext: false,
  };
}

/**
 * Pure, testable flag evaluator enforcing fail-closed behavior in production
 * or whenever runtime flags cannot be reliably loaded.
 */
export async function evaluateDeployedReads(options?: {
  loadEnv?: () => Promise<DeployedReadsEnv | null | undefined>;
  isWorkerRuntime?: boolean;
  processEnv?: Record<string, string | undefined>;
  isNodeRuntime?: boolean;
}): Promise<DeployedReads> {
  const isWorker = options?.isWorkerRuntime ?? isCloudflareWorkerRuntime();
  const procEnv =
    options?.processEnv ??
    (typeof process !== "undefined" ? process.env : undefined);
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
    // Strictly fail closed in Cloudflare Workers, in production stage, or on any
    // unexpected runtime/loader failure.
    if (
      isWorker ||
      !isNode ||
      procEnv?.MVP_STAGE === "production" ||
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
 * Strictly fails closed (`false`) when flags are unavailable, in `v1.1-matches`,
 * or when `MVP_NEWS_READ === "off"`.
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
 * Aligns strictly with `config/mvp/production-entry.js`:
 * - fail-closed / `v1.1-matches`: false
 * - `p0` (or explicit non-production Node test context): true
 * - `v1.2-news` / `v1.3-full`: true only when `reads.news` is enabled
 */
export async function isPublicNewsSitemapEnabled(
  readsOverride?: DeployedReads,
): Promise<boolean> {
  const reads = readsOverride ?? (await deployedReads());
  if (reads.isFailClosed) return false;
  if (reads.isLocalNodeTestContext) return reads.news;
  if (reads.releaseMode === "v1.1-matches") return false;
  if (!reads.releaseMode || reads.releaseMode === "p0") return true;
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

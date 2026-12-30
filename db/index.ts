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

// The Node service tests supply their own database. The deployed Worker
// requires an explicit opt-in for each public data set.
export async function deployedReads() {
  try {
    const { env } = await import("cloudflare:workers");
    const flags = env as MatchRelease & {
      MVP_NEWS_READ?: string;
      MVP_MATCHES_READ?: string;
      MVP_GUIDES_ENABLED?: string;
    };
    const newsMode =
      flags.MVP_NEWS_READ === "multi-source"
        ? ("multi-source" as const)
        : flags.MVP_NEWS_READ === "433"
          ? ("433" as const)
          : ("off" as const);
    const matchesEnabled = flags.MVP_MATCHES_READ === "enabled";
    const isProduction = flags.MVP_STAGE === "production";
    const releaseMode = (env as { MVP_RELEASE_MODE?: string }).MVP_RELEASE_MODE ?? null;
    const guidesEnabled =
      flags.MVP_GUIDES_ENABLED === "enabled" &&
      (!isProduction || releaseMode === "v1.3-full");
    const grantedProvider = isProduction ? matchGrantProvider(flags) : null;
    const allowedMatchProviders: readonly ("api_football" | "football_data")[] =
      !matchesEnabled
        ? []
        : isProduction
          ? grantedProvider
            ? [grantedProvider === "football-data" ? "football_data" : "api_football"]
            : []
          : ["api_football", "football_data"];
    return {
      stage: flags.MVP_STAGE ?? null,
      releaseMode,
      news: newsMode !== "off",
      newsMode,
      matches: matchesEnabled,
      guides: guidesEnabled,
      allowedMatchProviders,
      footballDataCrestAllowed: footballDataCrestAllowed(flags),
    };
  } catch {
    return null;
  }
}

/**
 * Returns whether public UI navigation should link to `/transfer-news`.
 * In `v1.1-matches` mode the Worker blocks `/transfer-news` with 404, and when
 * `MVP_NEWS_READ === "off"` news reads are disabled, so links are hidden or
 * rendered as a non-clickable "coming soon" label to prevent dead clicks.
 */
export async function isPublicNewsNavEnabled(): Promise<boolean> {
  const reads = await deployedReads();
  if (!reads) return true;
  if (reads.releaseMode === "v1.1-matches") return false;
  if (reads.newsMode === "off") return false;
  return true;
}

/**
 * Returns whether public UI navigation and sitemap should expose `/guides`
 * (v1.3 editorial guides & focus match viewing column).
 * Fails closed (`false`) in P0, v1.1-matches, and v1.2-news so no 404 dead links appear.
 */
export async function isPublicGuidesNavEnabled(): Promise<boolean> {
  const reads = await deployedReads();
  if (!reads) {
    return typeof process !== "undefined" && process.env?.MVP_GUIDES_ENABLED === "enabled";
  }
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

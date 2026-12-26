import "server-only";

import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";

type D1TestGlobal = typeof globalThis & {
  __SITES_D1_TEST_DATABASE__?: D1Database;
};

// The Node service tests supply their own database. The deployed Worker
// requires an explicit opt-in for each public data set.
export async function deployedReads() {
  try {
    const { env } = await import("cloudflare:workers");
    const flags = env as { MVP_NEWS_READ?: string; MVP_MATCHES_READ?: string };
    const newsMode =
      flags.MVP_NEWS_READ === "multi-source"
        ? ("multi-source" as const)
        : flags.MVP_NEWS_READ === "433"
          ? ("433" as const)
          : ("off" as const);
    return {
      news: newsMode !== "off",
      newsMode,
      matches: flags.MVP_MATCHES_READ === "enabled",
    };
  } catch {
    return null;
  }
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

/**
 * Phase 1A-6c — best-effort daily `/leagues` catalog cache.
 *
 * The cache is a pure, serializable adapter over Cloudflare's runtime Cache
 * API (`caches.default`) with no new binding, table, route or Durable Object.
 * It is deliberately scoped to the catalog: a hit skips the billable `/leagues`
 * request for the same UTC quota day, but the run still makes its governed
 * catalog claim and settles it with `consumed = 0` (unused unit returned), so
 * the lease pairing and the guarded settlement are unchanged.
 *
 * Honesty rules:
 *   * only a structurally valid catalog body is ever written;
 *   * a failed or incomplete catalog is never cached, and an expired/invalid
 *     entry is never served as a fallback for a failed fetch;
 *   * an entry is only valid on its own UTC day, before `expiresAt`, with a
 *     matching whole-body digest (integrity check);
 *   * Cache API is best-effort and per-colo: a read/write failure is a miss,
 *     never a run failure. Cross-colo inconsistency only means another fetch.
 */

import { sha256Hex } from "./quota-contract";

export const CATALOG_CACHE_VERSION = "catalog-cache-v1";
export const CATALOG_CACHE_KEY =
  "https://matches-catalog-cache.invalid/api-football/leagues/v1";

export type CatalogCacheEntry = {
  version: string;
  fetchedAt: string;
  quotaDay: string;
  expiresAt: string;
  digest: string;
  body: unknown;
};

export type CatalogCacheStatus = "hit" | "miss" | "invalid" | "disabled";

export type CatalogCacheReadResult =
  | { status: "hit"; entry: CatalogCacheEntry; body: unknown }
  | { status: "miss" }
  | { status: "invalid"; reason: string };

/**
 * Minimal storage adapter. `read` returns the serialized entry or null;
 * `write` stores it with a TTL hint. Implementations must not throw for
 * best-effort semantics, but every caller also catches defensively.
 */
export type CatalogCacheStore = {
  read(key: string): Promise<string | null>;
  write(key: string, serialized: string, ttlSeconds: number): Promise<void>;
  remove(key: string): Promise<void>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Stable JSON encoding for the integrity digest (sorted object keys). */
export function canonicalCatalogJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalCatalogJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalCatalogJson(record[key])}`)
    .join(",")}}`;
}

export async function catalogBodyDigest(body: unknown): Promise<string> {
  return sha256Hex(canonicalCatalogJson(body));
}

/**
 * The same structural rule the uncached fetch applies to `/leagues`: an object
 * whose `response` is an array. Entries are still parsed individually by the
 * planner; a body that leads to `catalog_incomplete` is not cached.
 */
export function isValidCatalogBody(body: unknown): boolean {
  return isRecord(body) && Array.isArray(body.response);
}

export function catalogQuotaDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * A daily cache entry expires at the end of its UTC quota day. Catalog season
 * boundaries do not depend on the time of day, and pinning the day makes a
 * cache hit unable to cross the 00:00 UTC quota boundary.
 */
export function catalogCacheExpiresAt(now: Date): string {
  return `${catalogQuotaDay(now)}T23:59:59.999Z`;
}

export async function createCatalogCacheEntry(
  body: unknown,
  now: Date,
): Promise<CatalogCacheEntry> {
  const observedAt = now.toISOString();
  return {
    version: CATALOG_CACHE_VERSION,
    fetchedAt: observedAt,
    quotaDay: catalogQuotaDay(now),
    expiresAt: catalogCacheExpiresAt(now),
    digest: await catalogBodyDigest(body),
    body,
  };
}

/**
 * Validate and parse a stored entry against the injected clock. Any tampered,
 * truncated, wrong-day, expired or future-dated entry is `invalid` (a miss
 * with a reason), never a hit.
 */
export async function readCatalogCache(
  store: CatalogCacheStore,
  now: Date,
): Promise<CatalogCacheReadResult> {
  let raw: string | null;
  try {
    raw = await store.read(CATALOG_CACHE_KEY);
  } catch {
    return { status: "miss" };
  }
  if (raw === null || raw === undefined) return { status: "miss" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: "invalid", reason: "malformed_json" };
  }
  if (!isRecord(parsed) || parsed.version !== CATALOG_CACHE_VERSION) {
    return { status: "invalid", reason: "version_mismatch" };
  }
  const {
    fetchedAt,
    quotaDay,
    expiresAt,
    digest,
    body,
  } = parsed as Partial<CatalogCacheEntry>;
  if (
    typeof fetchedAt !== "string" ||
    typeof quotaDay !== "string" ||
    typeof expiresAt !== "string" ||
    typeof digest !== "string"
  ) {
    return { status: "invalid", reason: "missing_fields" };
  }
  const fetchedMs = Date.parse(fetchedAt);
  const expiresMs = Date.parse(expiresAt);
  const nowMs = now.getTime();
  if (Number.isNaN(fetchedMs) || Number.isNaN(expiresMs)) {
    return { status: "invalid", reason: "invalid_timestamp" };
  }
  if (quotaDay !== catalogQuotaDay(now)) {
    return { status: "invalid", reason: "wrong_day" };
  }
  if (expiresMs <= nowMs) {
    return { status: "invalid", reason: "expired" };
  }
  if (fetchedMs > nowMs) {
    return { status: "invalid", reason: "future_entry" };
  }
  if (!isValidCatalogBody(body)) {
    return { status: "invalid", reason: "invalid_body" };
  }
  if ((await catalogBodyDigest(body)) !== digest) {
    return { status: "invalid", reason: "digest_mismatch" };
  }
  return {
    status: "hit",
    entry: {
      version: CATALOG_CACHE_VERSION,
      fetchedAt,
      quotaDay,
      expiresAt,
      digest,
      body,
    },
    body,
  };
}

/**
 * Best-effort write. Refuses invalid bodies and never throws; returns whether
 * the store accepted the entry. Callers only write after a fetch whose plan was
 * complete, so failures and `catalog_incomplete` bodies are never cached.
 */
export async function writeCatalogCache(
  store: CatalogCacheStore,
  body: unknown,
  now: Date,
): Promise<boolean> {
  if (!isValidCatalogBody(body)) return false;
  try {
    const entry = await createCatalogCacheEntry(body, now);
    const ttlSeconds = Math.max(
      1,
      Math.ceil((Date.parse(entry.expiresAt) - now.getTime()) / 1_000),
    );
    await store.write(CATALOG_CACHE_KEY, JSON.stringify(entry), ttlSeconds);
    return true;
  } catch {
    return false;
  }
}

/**
 * Runtime adapter over the Cache API global. Returns null when the runtime has
 * no `caches.default` (for example Node tests that do not inject a store), in
 * which case the sidecar simply treats the cache as absent.
 */
export function createRuntimeCatalogCacheStore(): CatalogCacheStore | null {
  const cache = (
    globalThis as unknown as {
      caches?: { default?: Cache };
    }
  ).caches?.default;
  if (!cache || typeof cache.match !== "function" || typeof cache.put !== "function") {
    return null;
  }
  return {
    async read(key) {
      try {
        const response = await cache.match(new Request(key, { method: "GET" }));
        return response ? await response.text() : null;
      } catch {
        return null;
      }
    },
    async write(key, serialized, ttlSeconds) {
      try {
        await cache.put(
          new Request(key, { method: "GET" }),
          new Response(serialized, {
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": `public, max-age=${ttlSeconds}`,
            },
          }),
        );
      } catch {
        // Best-effort: a cache write failure never fails the run.
      }
    },
    async remove(key) {
      try {
        if (typeof cache.delete === "function") {
          await cache.delete(new Request(key, { method: "GET" }));
        }
      } catch {
        // Best-effort: an invalid entry is overwritten on the next write.
      }
    },
  };
}

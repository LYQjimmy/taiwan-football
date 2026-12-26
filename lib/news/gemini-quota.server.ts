import "server-only";
import { sqlNow } from "./observation-sql";

/**
 * Shared Gemini Free-tier quota, RPM, and fail-closed fault pause governance
 * across BOTH legacy `rel-433` and multi-source `news-intel` pipelines.
 *
 * Uses Google Gemini's official Pacific-day calendar (`America/Los_Angeles`)
 * and counts `rel433:call:<day>:*` + `news-intel:call:<day>:*` together in D1
 * `pipeline_leases` so neither pipeline can bypass the shared daily cap, RPM
 * ceiling, or active fault pause.
 */

export const REL433_PAUSE_LEASE = "rel433:pause";
export const INTEL_PAUSE_LEASE = "news-intel:pause";

export const SHARED_PAUSE_EXISTS_SQL =
  "EXISTS(SELECT 1 FROM pipeline_leases WHERE lease_name IN ('rel433:pause','news-intel:pause'))";

export const SHARED_RPM_COUNT_SQL = `(SELECT count(*) FROM pipeline_leases
  WHERE (lease_name GLOB 'rel433:call:*' OR lease_name GLOB 'news-intel:call:*')
    AND acquired_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-60 seconds'))`;

export function geminiPacificDay(nowMs: number = Date.now()): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Los_Angeles",
  }).format(nowMs);
}

function parseBoundedInt(
  value: string | undefined,
  min: number,
  max: number,
): number | null {
  if (!value || !/^[1-9]\d{0,2}$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isInteger(parsed) && parsed >= min && parsed <= max
    ? parsed
    : null;
}

/**
 * Resolves the strictest effective shared daily Gemini cap across both pipelines.
 * Never exceeds 96/day under Free-tier governance.
 */
export function resolveSharedGeminiDailyLimit(
  env?: Record<string, string | undefined>,
): number {
  const relCap = parseBoundedInt(env?.REL_GEMINI_DAY_LIMIT, 1, 96);
  const intelCap = parseBoundedInt(env?.GEMINI_SEARCH_DAILY_CAP, 1, 96);
  if (relCap !== null && intelCap !== null) return Math.min(relCap, intelCap);
  return intelCap ?? relCap ?? 20;
}

export function resolveSharedGeminiRpmLimit(
  env?: Record<string, string | undefined>,
): number {
  return parseBoundedInt(env?.REL_GEMINI_RPM, 1, 6) ?? 4;
}

export type SharedGeminiQuotaStatus = {
  day: string;
  timezone: "America/Los_Angeles";
  limit: number;
  rpmLimit: number;
  used: number;
  usedLastMinute: number;
  remaining: number;
  paused: boolean;
  pauseReason: string | null;
  pausedBy: "rel433" | "news-intel" | "both" | null;
};

export async function getSharedGeminiQuotaStatus(
  db: D1Database,
  env?: Record<string, string | undefined>,
  nowMs: number = Date.now(),
): Promise<SharedGeminiQuotaStatus> {
  const day = geminiPacificDay(nowMs);
  const limit = resolveSharedGeminiDailyLimit(env);
  const rpmLimit = resolveSharedGeminiRpmLimit(env);
  const relGlob = `rel433:call:${day}:*`;
  const intelGlob = `news-intel:call:${day}:*`;

  const [pauseRows, counts] = await Promise.all([
    db
      .prepare(
        "SELECT lease_name, owner_token AS reason FROM pipeline_leases WHERE lease_name IN ('rel433:pause','news-intel:pause')",
      )
      .all<{ lease_name: string; reason: string }>(),
    db
      .prepare(
        `SELECT
           (SELECT count(*) FROM pipeline_leases WHERE lease_name GLOB ? OR lease_name GLOB ?) AS used,
           ${SHARED_RPM_COUNT_SQL} AS rpm`,
      )
      .bind(relGlob, intelGlob)
      .first<{ used: number; rpm: number }>(),
  ]);

  const pauses = pauseRows.results ?? [];
  const hasRel = pauses.some((p) => p.lease_name === REL433_PAUSE_LEASE);
  const hasIntel = pauses.some((p) => p.lease_name === INTEL_PAUSE_LEASE);
  const pausedBy =
    hasRel && hasIntel
      ? "both"
      : hasRel
        ? "rel433"
        : hasIntel
          ? "news-intel"
          : null;
  const used = counts?.used ?? 0;

  return {
    day,
    timezone: "America/Los_Angeles",
    limit,
    rpmLimit,
    used,
    usedLastMinute: counts?.rpm ?? 0,
    remaining: Math.max(0, limit - used),
    paused: pauses.length > 0,
    pauseReason: pauses[0]?.reason ?? null,
    pausedBy,
  };
}

export async function setIntelGeminiPause(
  db: D1Database,
  reason: string,
  nowMs: number = Date.now(),
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  await db
    .prepare(
      `INSERT INTO pipeline_leases(lease_name, owner_token, acquired_at, expires_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(lease_name) DO UPDATE SET
         owner_token = excluded.owner_token,
         acquired_at = excluded.acquired_at,
         expires_at = excluded.expires_at`,
    )
    .bind(INTEL_PAUSE_LEASE, reason.slice(0, 80), nowIso, nowIso)
    .run();
}

export async function clearIntelGeminiPause(db: D1Database): Promise<boolean> {
  const res = await db
    .prepare("DELETE FROM pipeline_leases WHERE lease_name = ?")
    .bind(INTEL_PAUSE_LEASE)
    .run();
  return Boolean(res.meta?.changes);
}

/**
 * Atomically reserves one shared Gemini quota unit for `news-intel` in D1
 * `pipeline_leases`, checking BOTH pipelines' daily calls, shared 60s RPM,
 * and BOTH `rel433:pause` and `news-intel:pause`.
 */
export async function reserveSharedIntelGeminiSlot(
  db: D1Database,
  env?: Record<string, string | undefined>,
  nowMs: number = Date.now(),
): Promise<
  | { ok: true; leaseName: string; remaining: number }
  | { ok: false; reason: string }
> {
  const status = await getSharedGeminiQuotaStatus(db, env, nowMs);
  if (status.paused) {
    return {
      ok: false,
      reason: `paused:${status.pauseReason ?? status.pausedBy ?? "unknown"}`,
    };
  }
  if (status.used >= status.limit) {
    await setIntelGeminiPause(db, "model_quota_exhausted", nowMs);
    return { ok: false, reason: "model_quota_exhausted" };
  }
  if (status.usedLastMinute >= status.rpmLimit) {
    return { ok: false, reason: "model_rpm_exhausted" };
  }

  const day = status.day;
  const relGlob = `rel433:call:${day}:*`;
  const intelGlob = `news-intel:call:${day}:*`;
  const leaseName = `news-intel:call:${day}:${crypto.randomUUID()}`;

  // Clean up >8-day-old call leases (matching rel-433 retention)
  await db
    .prepare(
      `DELETE FROM pipeline_leases
       WHERE lease_name GLOB 'news-intel:call:*'
         AND acquired_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days')`,
    )
    .run();

  const res = await db
    .prepare(
      `INSERT INTO pipeline_leases(lease_name, owner_token, acquired_at, expires_at)
       SELECT ?, 'intel-slot', ${sqlNow}, strftime('%Y-%m-%dT%H:%M:%fZ','now','+8 days')
       WHERE NOT ${SHARED_PAUSE_EXISTS_SQL}
         AND (SELECT count(*) FROM pipeline_leases WHERE lease_name GLOB ? OR lease_name GLOB ?) < ?
         AND ${SHARED_RPM_COUNT_SQL} < ?`,
    )
    .bind(leaseName, relGlob, intelGlob, status.limit, status.rpmLimit)
    .run();

  if (!res.meta?.changes) {
    const after = await getSharedGeminiQuotaStatus(db, env, nowMs);
    if (after.used >= after.limit) {
      await setIntelGeminiPause(db, "model_quota_exhausted", nowMs);
      return { ok: false, reason: "model_quota_exhausted" };
    }
    return { ok: false, reason: after.paused ? "paused" : "model_rpm_exhausted" };
  }

  return {
    ok: true,
    leaseName,
    remaining: Math.max(0, status.limit - status.used - 1),
  };
}

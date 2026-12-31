import "server-only";

import { deployedReads, getD1, type DeployedReads } from "../../db";
import {
  createNullProtoRecord,
  isReservedPrototypeKey,
  isValidStrictHttpsUrl,
  isValidStrictIsoDate,
  type BroadcastOverrideEntry,
  type BroadcastOverrideTable,
} from "./broadcast";

type BroadcastOverrideRow = {
  override_id: string;
  scope_kind: string;
  target_key: string;
  platforms_json: string;
  short_label_zh: string;
  disclaimer_zh: string | null;
  season: string | null;
  rights_holder_zh: string | null;
  coverage_scope_zh: string | null;
  source_url: string | null;
  verified_at: string | null;
  active: number;
  updated_at: string;
};

const TARGET_KEY_RE = /^[a-zA-Z0-9:_-]{2,80}$/;

function extractErrorText(error: unknown): string {
  const parts: string[] = [];
  let cur: unknown = error;
  for (let depth = 0; depth < 4 && cur != null; depth += 1) {
    if (typeof cur === "string") {
      parts.push(cur);
      break;
    }
    if (typeof cur === "object") {
      const obj = cur as { message?: unknown; cause?: unknown };
      if (typeof obj.message === "string") parts.push(obj.message);
      cur = obj.cause;
    } else {
      break;
    }
  }
  return parts.join(" | ");
}

const MISSING_TABLE_RE =
  /\bno such table:\s*(?:main\.)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([^\s:;,)('"`\[\]]+))(?=$|[\s:;,)(\]])/gi;

export function isExactMissingTableError(
  error: unknown,
  expectedTableName: string,
): boolean {
  const text = extractErrorText(error);
  for (const m of text.matchAll(MISSING_TABLE_RE)) {
    const matchedName = m[1] ?? m[2] ?? m[3] ?? m[4];
    if (matchedName === expectedTableName) {
      return true;
    }
  }
  return false;
}

export function isMissingBroadcastOverridesTableError(error: unknown): boolean {
  return isExactMissingTableError(error, "broadcast_overrides");
}

function isMissingD1BindingInExplicitNodeTest(
  error: unknown,
  explicitDbProvided: boolean,
): boolean {
  if (explicitDbProvided) return false;
  const ua =
    typeof globalThis.navigator?.userAgent === "string"
      ? globalThis.navigator.userAgent
      : "";
  const isWorker =
    ua.includes("Cloudflare-Workers") ||
    typeof (globalThis as Record<string, unknown>).WebSocketPair !== "undefined";
  if (isWorker) return false;
  const procEnv = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  const isNodeTest = Boolean(
    procEnv?.NODE_TEST_CONTEXT ||
      procEnv?.NODE_ENV === "test" ||
      procEnv?.MVP_LOCAL_NODE_TEST === "1",
  );
  if (!isNodeTest) return false;
  const hasTestDb = Boolean(
    (globalThis as { __SITES_D1_TEST_DATABASE__?: unknown })
      .__SITES_D1_TEST_DATABASE__,
  );
  if (hasTestDb) return false;
  return /Cloudflare D1 binding `DB` is unavailable/i.test(extractErrorText(error));
}

function hasOwnDangerousKey(obj: Record<string, unknown>): boolean {
  return (
    Object.prototype.hasOwnProperty.call(obj, "__proto__") ||
    Object.prototype.hasOwnProperty.call(obj, "constructor") ||
    Object.prototype.hasOwnProperty.call(obj, "prototype")
  );
}

function rowToBroadcastOverrideEntry(
  row: BroadcastOverrideRow,
): BroadcastOverrideEntry | null {
  let platformsRaw: unknown;
  try {
    platformsRaw = JSON.parse(row.platforms_json);
  } catch {
    return null;
  }
  const platformsZh = Array.isArray(platformsRaw)
    ? platformsRaw
        .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        .map((p) => p.trim().slice(0, 64))
        .slice(0, 4)
    : [];
  const shortLabelZh =
    typeof row.short_label_zh === "string" ? row.short_label_zh.trim().slice(0, 48) : "";
  if (!shortLabelZh || platformsZh.length === 0) return null;

  // Enforce Wave 0 strict evidence validation on ALL D1-loaded overrides.
  const sourceUrl = isValidStrictHttpsUrl(row.source_url) ? row.source_url : null;
  const verifiedAt = isValidStrictIsoDate(row.verified_at) ? row.verified_at : null;

  return {
    platformsZh,
    shortLabelZh,
    disclaimerZh: row.disclaimer_zh?.trim().slice(0, 120) || undefined,
    season: row.season?.trim().slice(0, 24) || undefined,
    rightsHolderZh: row.rights_holder_zh?.trim().slice(0, 64) || undefined,
    coverageScopeZh: row.coverage_scope_zh?.trim().slice(0, 80) || undefined,
    sourceUrl: sourceUrl && verifiedAt ? sourceUrl : null,
    verifiedAt: sourceUrl && verifiedAt ? verifiedAt : null,
  };
}

export type BroadcastOverridesLoadStatus =
  | "ok"
  | "missing_table"
  | "read_error";

export type BroadcastOverridesLoadResult = {
  status: BroadcastOverridesLoadStatus;
  overrides: BroadcastOverrideTable;
};

function emptySafeOverrideTable(unavailable = false): BroadcastOverrideTable {
  return unavailable
    ? {
        byFixtureId: createNullProtoRecord<BroadcastOverrideEntry>(),
        byCompetitionSlug: createNullProtoRecord<BroadcastOverrideEntry>(),
        unavailable: true,
      }
    : {
        byFixtureId: createNullProtoRecord<BroadcastOverrideEntry>(),
        byCompetitionSlug: createNullProtoRecord<BroadcastOverrideEntry>(),
      };
}

/**
 * Loads active broadcast overrides from D1 (`broadcast_overrides`) for
 * `v1.1-matches` and above, explicitly distinguishing:
 * - `status: "ok"` (query succeeded, including empty table)
 * - `status: "missing_table"` (explicit `no such table: broadcast_overrides`, pre-0009)
 * - `status: "read_error"` (any other D1 failure -> sets `overrides.unavailable = true`
 *   so `resolveTaiwanBroadcast` degrades to `temporarily_unavailable` instead of
 *   reviving potentially stale `primary_rights` rules)
 *
 * P1-04: All returned maps use `Object.create(null)` and reject reserved prototype keys.
 */
export async function loadBroadcastOverridesFromD1(options?: {
  readsOverride?: DeployedReads;
  db?: D1Database;
}): Promise<BroadcastOverridesLoadResult> {
  const reads = options?.readsOverride ?? (await deployedReads());
  if (reads.isFailClosed || !reads.matches) {
    return { status: "ok", overrides: emptySafeOverrideTable(false) };
  }

  const explicitDb = options?.db;
  try {
    const db = explicitDb ?? (await getD1());
    const result = await db
      .prepare(
        `SELECT override_id, scope_kind, target_key, platforms_json, short_label_zh,
                disclaimer_zh, season, rights_holder_zh, coverage_scope_zh,
                source_url, verified_at, active, updated_at
         FROM broadcast_overrides
         WHERE active = 1`,
      )
      .all<BroadcastOverrideRow>();

    const byFixtureId = createNullProtoRecord<BroadcastOverrideEntry>();
    const byCompetitionSlug = createNullProtoRecord<BroadcastOverrideEntry>();
    for (const row of result.results ?? []) {
      if (
        typeof row.target_key !== "string" ||
        !TARGET_KEY_RE.test(row.target_key) ||
        isReservedPrototypeKey(row.target_key)
      ) {
        continue;
      }
      const entry = rowToBroadcastOverrideEntry(row);
      if (!entry) continue;
      if (row.scope_kind === "fixture") {
        byFixtureId[row.target_key] = entry;
      } else if (row.scope_kind === "competition") {
        byCompetitionSlug[row.target_key] = entry;
      }
    }
    return { status: "ok", overrides: { byFixtureId, byCompetitionSlug } };
  } catch (error) {
    if (
      isMissingBroadcastOverridesTableError(error) ||
      isMissingD1BindingInExplicitNodeTest(error, explicitDb !== undefined)
    ) {
      return { status: "missing_table", overrides: emptySafeOverrideTable(false) };
    }
    return { status: "read_error", overrides: emptySafeOverrideTable(true) };
  }
}

export type BroadcastOverrideUpsertInput = {
  scopeKind: "competition" | "fixture";
  targetKey: string;
  platformsZh: string[];
  shortLabelZh: string;
  disclaimerZh: string | null;
  season: string | null;
  rightsHolderZh: string | null;
  coverageScopeZh: string | null;
  sourceUrl: string | null;
  verifiedAt: string | null;
  active: boolean;
};

export function validateBroadcastOverrideUpsertPayload(
  raw: unknown,
): { ok: true; data: BroadcastOverrideUpsertInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_payload" };
  }
  const obj = raw as Record<string, unknown>;
  if (hasOwnDangerousKey(obj)) {
    return { ok: false, error: "forbidden_object_key" };
  }

  if (obj.scopeKind !== "competition" && obj.scopeKind !== "fixture") {
    return { ok: false, error: "invalid_scope_kind" };
  }
  if (
    typeof obj.targetKey !== "string" ||
    !TARGET_KEY_RE.test(obj.targetKey) ||
    isReservedPrototypeKey(obj.targetKey)
  ) {
    return { ok: false, error: "invalid_target_key" };
  }
  if (!Array.isArray(obj.platformsZh) || obj.platformsZh.length === 0 || obj.platformsZh.length > 4) {
    return { ok: false, error: "invalid_platforms_zh" };
  }
  const platformsZh: string[] = [];
  for (const p of obj.platformsZh) {
    if (typeof p !== "string" || !p.trim() || p.trim().length > 64) {
      return { ok: false, error: "invalid_platforms_zh" };
    }
    platformsZh.push(p.trim());
  }

  const shortLabelZh =
    typeof obj.shortLabelZh === "string" ? obj.shortLabelZh.trim() : "";
  if (!shortLabelZh || shortLabelZh.length > 48) {
    return { ok: false, error: "invalid_short_label_zh" };
  }

  const optStr = (val: unknown, maxLen: number): string | null | undefined => {
    if (val === undefined || val === null) return null;
    if (typeof val !== "string") return undefined;
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (trimmed.length > maxLen) return undefined;
    return trimmed;
  };

  const disclaimerZh = optStr(obj.disclaimerZh, 120);
  const season = optStr(obj.season, 24);
  const rightsHolderZh = optStr(obj.rightsHolderZh, 64);
  const coverageScopeZh = optStr(obj.coverageScopeZh, 80);
  if (
    disclaimerZh === undefined ||
    season === undefined ||
    rightsHolderZh === undefined ||
    coverageScopeZh === undefined
  ) {
    return { ok: false, error: "invalid_optional_text_field" };
  }

  const hasSourceUrl = obj.sourceUrl !== undefined && obj.sourceUrl !== null;
  const hasVerifiedAt = obj.verifiedAt !== undefined && obj.verifiedAt !== null;
  let sourceUrl: string | null = null;
  let verifiedAt: string | null = null;
  if (hasSourceUrl || hasVerifiedAt) {
    if (
      !isValidStrictHttpsUrl(obj.sourceUrl) ||
      !isValidStrictIsoDate(obj.verifiedAt)
    ) {
      return { ok: false, error: "invalid_broadcast_evidence" };
    }
    sourceUrl = obj.sourceUrl;
    verifiedAt = obj.verifiedAt;
  }

  const active =
    obj.active === undefined
      ? true
      : typeof obj.active === "boolean"
        ? obj.active
        : null;
  if (active === null) {
    return { ok: false, error: "invalid_active_flag" };
  }

  return {
    ok: true,
    data: {
      scopeKind: obj.scopeKind,
      targetKey: obj.targetKey,
      platformsZh,
      shortLabelZh,
      disclaimerZh,
      season,
      rightsHolderZh,
      coverageScopeZh,
      sourceUrl,
      verifiedAt,
      active,
    },
  };
}

export async function upsertBroadcastOverrideInD1(
  db: D1Database,
  input: BroadcastOverrideUpsertInput,
  nowIso: string = new Date().toISOString(),
): Promise<{
  overrideId: string;
  scopeKind: "competition" | "fixture";
  targetKey: string;
  active: boolean;
  verifiedLevel: "primary_rights" | "unverified_override";
  updatedAt: string;
}> {
  const overrideId = `${input.scopeKind}:${input.targetKey}`;
  await db
    .prepare(
      `INSERT INTO broadcast_overrides (
         override_id, scope_kind, target_key, platforms_json, short_label_zh,
         disclaimer_zh, season, rights_holder_zh, coverage_scope_zh,
         source_url, verified_at, active, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope_kind, target_key) DO UPDATE SET
         platforms_json = excluded.platforms_json,
         short_label_zh = excluded.short_label_zh,
         disclaimer_zh = excluded.disclaimer_zh,
         season = excluded.season,
         rights_holder_zh = excluded.rights_holder_zh,
         coverage_scope_zh = excluded.coverage_scope_zh,
         source_url = excluded.source_url,
         verified_at = excluded.verified_at,
         active = excluded.active,
         updated_at = excluded.updated_at`,
    )
    .bind(
      overrideId,
      input.scopeKind,
      input.targetKey,
      JSON.stringify(input.platformsZh),
      input.shortLabelZh,
      input.disclaimerZh,
      input.season,
      input.rightsHolderZh,
      input.coverageScopeZh,
      input.sourceUrl,
      input.verifiedAt,
      input.active ? 1 : 0,
      nowIso,
    )
    .run();

  return {
    overrideId,
    scopeKind: input.scopeKind,
    targetKey: input.targetKey,
    active: input.active,
    verifiedLevel:
      input.sourceUrl && input.verifiedAt ? "primary_rights" : "unverified_override",
    updatedAt: nowIso,
  };
}

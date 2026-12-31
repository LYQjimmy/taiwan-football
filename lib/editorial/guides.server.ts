import "server-only";

import { deployedReads, getD1, type DeployedReads } from "../../db";
import {
  EDITORIAL_GUIDES,
  getPublishedGuideBySlug,
  type EditorialCategory,
  type EditorialGuide,
  type EditorialStatus,
} from "./guides";

type EditorialGuideRow = {
  guide_id: string;
  slug: string;
  title: string;
  subtitle: string;
  summary: string;
  category: string;
  status: string;
  competition_slugs_json: string;
  team_keys_json: string;
  tags_json: string;
  key_takeaways_json: string;
  markdown_body: string;
  reading_minutes: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
};

const SLUG_RE = /^[a-z0-9-]{2,80}$/;
const COMP_SLUG_RE = /^[a-z0-9-]{2,40}$/;
const VALID_CATEGORIES = new Set<EditorialCategory>([
  "match_preview",
  "late_night_guide",
  "column",
]);
const VALID_STATUSES = new Set<EditorialStatus>([
  "draft",
  "published",
  "archived",
]);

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

/**
 * Strictly matches ONLY the explicit missing-table error for the exact table name
 * (pre-0009 migration state). Similar table names (e.g. `-backup`, `.old`, `_backup`)
 * and general D1 timeouts, network, permission, or SQL errors MUST return false so
 * callers fail closed instead of reviving static rows.
 */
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

export function isMissingEditorialGuidesTableError(error: unknown): boolean {
  return isExactMissingTableError(error, "editorial_guides");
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

function safeParseStringArray(raw: string | null | undefined, maxItems: number): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim())
      .slice(0, maxItems);
  } catch {
    return [];
  }
}

function rowToEditorialGuide(row: EditorialGuideRow): EditorialGuide | null {
  if (!SLUG_RE.test(row.slug)) return null;
  if (!VALID_CATEGORIES.has(row.category as EditorialCategory)) return null;
  if (!VALID_STATUSES.has(row.status as EditorialStatus)) return null;
  const readingMinutes =
    typeof row.reading_minutes === "number" && Number.isFinite(row.reading_minutes)
      ? Math.max(1, Math.min(60, Math.trunc(row.reading_minutes)))
      : 3;
  return {
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle,
    summary: row.summary,
    category: row.category as EditorialCategory,
    status: row.status as EditorialStatus,
    competitionSlugs: safeParseStringArray(row.competition_slugs_json, 20),
    teamKeys: safeParseStringArray(row.team_keys_json, 30),
    tags: safeParseStringArray(row.tags_json, 12),
    keyTakeaways: safeParseStringArray(row.key_takeaways_json, 10),
    markdownBody: row.markdown_body,
    readingMinutes,
    publishedAt: row.published_at ?? row.updated_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Lists published guides from D1 (`editorial_guides`) merged with built-in
 * static baseline guides.
 * - Strictly fails closed (`[]`) when `reads.isFailClosed || !reads.guides`.
 * - Same slug prefers D1 over static; if D1 marks a slug `draft` or `archived`,
 *   it is strictly excluded from public output.
 * - Smoothly degrades to static baseline guides ONLY when migration 0009 has not
 *   yet been applied (`no such table: editorial_guides`). Any other D1 read error
 *   strictly fails closed (`[]`) so unpublished/archived guides can never revive.
 */
export async function listPublishedGuidesServer(options?: {
  category?: EditorialCategory;
  competitionSlug?: string;
  readsOverride?: DeployedReads;
  db?: D1Database;
}): Promise<EditorialGuide[]> {
  const reads = options?.readsOverride ?? (await deployedReads());
  if (reads.isFailClosed || !reads.guides) {
    return [];
  }

  const mergedBySlug = new Map<string, EditorialGuide>();
  for (const guide of EDITORIAL_GUIDES) {
    mergedBySlug.set(guide.slug, guide);
  }

  const explicitDb = options?.db;
  try {
    const db = explicitDb ?? (await getD1());
    const result = await db
      .prepare(
        `SELECT guide_id, slug, title, subtitle, summary, category, status,
                competition_slugs_json, team_keys_json, tags_json, key_takeaways_json,
                markdown_body, reading_minutes, published_at, created_at, updated_at
         FROM editorial_guides`,
      )
      .all<EditorialGuideRow>();
    for (const row of result.results ?? []) {
      const parsed = rowToEditorialGuide(row);
      if (parsed) {
        mergedBySlug.set(parsed.slug, parsed);
      }
    }
  } catch (error) {
    if (
      !isMissingEditorialGuidesTableError(error) &&
      !isMissingD1BindingInExplicitNodeTest(error, explicitDb !== undefined)
    ) {
      // P1-01: Non-missing-table D1 error MUST fail closed (never revive static guides)
      return [];
    }
  }

  return [...mergedBySlug.values()]
    .filter((guide) => {
      if (guide.status !== "published") return false;
      if (options?.category && guide.category !== options.category) return false;
      if (
        options?.competitionSlug &&
        !guide.competitionSlugs.includes(options.competitionSlug)
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Resolves a single published guide by slug from D1 first, then static baseline.
 * - Strictly fails closed (`null`) when `reads.isFailClosed || !reads.guides`.
 * - If D1 has a row for `slug` with `draft` or `archived`, strictly returns `null`
 *   (never falls back to static).
 * - Smoothly degrades to static baseline ONLY on explicit `no such table: editorial_guides`.
 *   Any other D1 error strictly fails closed (`null` -> hard HTTP 404).
 */
export async function getPublishedGuideBySlugServer(
  slug: string,
  options?: {
    readsOverride?: DeployedReads;
    db?: D1Database;
  },
): Promise<EditorialGuide | null> {
  const reads = options?.readsOverride ?? (await deployedReads());
  if (reads.isFailClosed || !reads.guides) {
    return null;
  }
  const clean = slug.trim().toLowerCase();
  if (!SLUG_RE.test(clean)) return null;

  const explicitDb = options?.db;
  try {
    const db = explicitDb ?? (await getD1());
    const row = await db
      .prepare(
        `SELECT guide_id, slug, title, subtitle, summary, category, status,
                competition_slugs_json, team_keys_json, tags_json, key_takeaways_json,
                markdown_body, reading_minutes, published_at, created_at, updated_at
         FROM editorial_guides
         WHERE slug = ?
         LIMIT 1`,
      )
      .bind(clean)
      .first<EditorialGuideRow>();
    if (row) {
      const parsed = rowToEditorialGuide(row);
      if (!parsed || parsed.status !== "published") {
        return null;
      }
      return parsed;
    }
  } catch (error) {
    if (
      !isMissingEditorialGuidesTableError(error) &&
      !isMissingD1BindingInExplicitNodeTest(error, explicitDb !== undefined)
    ) {
      // P1-01: Non-missing-table D1 error MUST fail closed (hard 404)
      return null;
    }
  }

  return getPublishedGuideBySlug(clean);
}

export type EditorialUpsertInput = {
  slug: string;
  title: string;
  subtitle: string;
  summary: string;
  category: EditorialCategory;
  status: EditorialStatus;
  competitionSlugs: string[];
  teamKeys: string[];
  tags: string[];
  keyTakeaways: string[];
  markdownBody: string;
  readingMinutes: number;
  publishedAt: string | null;
};

function hasOwnDangerousKey(obj: Record<string, unknown>): boolean {
  return (
    Object.prototype.hasOwnProperty.call(obj, "__proto__") ||
    Object.prototype.hasOwnProperty.call(obj, "constructor") ||
    Object.prototype.hasOwnProperty.call(obj, "prototype")
  );
}

function sanitizeStringList(
  raw: unknown,
  maxItems: number,
  maxLength: number,
  pattern?: RegExp,
): string[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > maxItems) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > maxLength) return null;
    if (pattern && !pattern.test(trimmed)) return null;
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

export function validateEditorialUpsertPayload(
  raw: unknown,
  nowIso: string = new Date().toISOString(),
): { ok: true; data: EditorialUpsertInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_payload" };
  }
  const obj = raw as Record<string, unknown>;
  if (hasOwnDangerousKey(obj)) {
    return { ok: false, error: "forbidden_object_key" };
  }

  if (typeof obj.slug !== "string" || !SLUG_RE.test(obj.slug)) {
    return { ok: false, error: "invalid_slug" };
  }
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  if (!title || title.length > 140) return { ok: false, error: "invalid_title" };

  const subtitle = typeof obj.subtitle === "string" ? obj.subtitle.trim() : "";
  if (!subtitle || subtitle.length > 220) {
    return { ok: false, error: "invalid_subtitle" };
  }

  const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
  if (!summary || summary.length > 400) {
    return { ok: false, error: "invalid_summary" };
  }

  if (
    typeof obj.category !== "string" ||
    !VALID_CATEGORIES.has(obj.category as EditorialCategory)
  ) {
    return { ok: false, error: "invalid_category" };
  }

  if (
    typeof obj.status !== "string" ||
    !VALID_STATUSES.has(obj.status as EditorialStatus)
  ) {
    return { ok: false, error: "invalid_status" };
  }

  const markdownBody =
    typeof obj.markdownBody === "string" ? obj.markdownBody.trim() : "";
  if (!markdownBody || markdownBody.length > 30000) {
    return { ok: false, error: "invalid_markdown_body" };
  }

  const readingMinutes =
    obj.readingMinutes === undefined
      ? 3
      : typeof obj.readingMinutes === "number" &&
          Number.isInteger(obj.readingMinutes) &&
          obj.readingMinutes >= 1 &&
          obj.readingMinutes <= 60
        ? obj.readingMinutes
        : null;
  if (readingMinutes === null) {
    return { ok: false, error: "invalid_reading_minutes" };
  }

  const competitionSlugs = sanitizeStringList(
    obj.competitionSlugs,
    20,
    40,
    COMP_SLUG_RE,
  );
  if (competitionSlugs === null) {
    return { ok: false, error: "invalid_competition_slugs" };
  }

  const teamKeys = sanitizeStringList(obj.teamKeys, 30, 80);
  if (teamKeys === null) return { ok: false, error: "invalid_team_keys" };

  const tags = sanitizeStringList(obj.tags, 12, 32);
  if (tags === null) return { ok: false, error: "invalid_tags" };

  const keyTakeaways = sanitizeStringList(obj.keyTakeaways, 10, 200);
  if (keyTakeaways === null) {
    return { ok: false, error: "invalid_key_takeaways" };
  }

  let publishedAt: string | null = null;
  if (obj.publishedAt !== undefined && obj.publishedAt !== null) {
    if (typeof obj.publishedAt !== "string") {
      return { ok: false, error: "invalid_published_at" };
    }
    const ms = Date.parse(obj.publishedAt);
    if (!Number.isFinite(ms)) {
      return { ok: false, error: "invalid_published_at" };
    }
    publishedAt = new Date(ms).toISOString();
  } else if (obj.status === "published") {
    publishedAt = nowIso;
  }

  return {
    ok: true,
    data: {
      slug: obj.slug,
      title,
      subtitle,
      summary,
      category: obj.category as EditorialCategory,
      status: obj.status as EditorialStatus,
      competitionSlugs,
      teamKeys,
      tags,
      keyTakeaways,
      markdownBody,
      readingMinutes,
      publishedAt,
    },
  };
}

export async function upsertEditorialGuideInD1(
  db: D1Database,
  input: EditorialUpsertInput,
  nowIso: string = new Date().toISOString(),
): Promise<{ guideId: string; slug: string; status: EditorialStatus; updatedAt: string }> {
  const guideId = `guide_${input.slug}`;
  await db
    .prepare(
      `INSERT INTO editorial_guides (
         guide_id, slug, title, subtitle, summary, category, status,
         competition_slugs_json, team_keys_json, tags_json, key_takeaways_json,
         markdown_body, reading_minutes, published_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         title = excluded.title,
         subtitle = excluded.subtitle,
         summary = excluded.summary,
         category = excluded.category,
         status = excluded.status,
         competition_slugs_json = excluded.competition_slugs_json,
         team_keys_json = excluded.team_keys_json,
         tags_json = excluded.tags_json,
         key_takeaways_json = excluded.key_takeaways_json,
         markdown_body = excluded.markdown_body,
         reading_minutes = excluded.reading_minutes,
         published_at = COALESCE(excluded.published_at, editorial_guides.published_at),
         updated_at = excluded.updated_at`,
    )
    .bind(
      guideId,
      input.slug,
      input.title,
      input.subtitle,
      input.summary,
      input.category,
      input.status,
      JSON.stringify(input.competitionSlugs),
      JSON.stringify(input.teamKeys),
      JSON.stringify(input.tags),
      JSON.stringify(input.keyTakeaways),
      input.markdownBody,
      input.readingMinutes,
      input.publishedAt,
      nowIso,
      nowIso,
    )
    .run();

  return {
    guideId,
    slug: input.slug,
    status: input.status,
    updatedAt: nowIso,
  };
}

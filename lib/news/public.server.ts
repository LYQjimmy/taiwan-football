import "server-only";

import { PUBLIC_EVENT, PENDING_ARTICLE } from "./publication";
import { getD1 } from "../../db";

export type PublicNewsSource = {
  name: string;
  permalink: string;
  published_at: string;
};

export type PublicNewsArticle = {
  id: string;
  title: string;
  summary: string;
  category: "transfer" | "personnel" | "major_news";
  subcategory: string | null;
  source: string;
  published_at: string;
  updated_at: string;
  players: string[];
  clubs: string[];
  competitions: string[];
  transfer: null | {
    from_club: string | null;
    to_club: string | null;
    status: string | null;
    bid_status: string | null;
    outcome: string | null;
    agreement_scope: string | null;
    official_basis: string | null;
    fee: Record<string, unknown> | null;
    contract_length: string | null;
  };
  sources: PublicNewsSource[];
};

type PublicRow = {
  article_id: string;
  title: string;
  summary: string;
  category: PublicNewsArticle["category"];
  subcategory: string | null;
  primary_source: string;
  published_at: string;
  updated_at: string;
  person_text: string | null;
  from_club_text: string | null;
  to_club_text: string | null;
  competition_text: string | null;
  transfer_status: string | null;
  bid_status: string | null;
  transfer_outcome: string | null;
  agreement_scope: string | null;
  official_basis: string | null;
  transfer_fee_json: string | null;
  contract_length: string | null;
};

const BASE_SELECT = `SELECT
  a.article_id, r.title, r.summary, e.category, e.subcategory, e.primary_source,
  a.published_at, a.updated_at, e.person_text, e.from_club_text, e.to_club_text,
  e.competition_text, e.transfer_status, e.bid_status, e.transfer_outcome,
  e.agreement_scope, e.official_basis, e.transfer_fee_json, e.contract_length
FROM news_articles a
JOIN article_revisions r ON r.article_id = a.article_id AND r.revision_number = a.current_revision_number
JOIN news_events e ON e.event_id = a.event_id
WHERE a.article_status = 'published' AND r.article_status = 'published' AND a.published_at IS NOT NULL AND r.published_at IS NOT NULL AND ${PUBLIC_EVENT} AND NOT EXISTS (${PENDING_ARTICLE})`;

function decodeCursor(value: string | null): { publishedAt: string; id: string } | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(atob(value.replace(/-/g, "+").replace(/_/g, "/"))) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const row = parsed as Record<string, unknown>;
    if (typeof row.publishedAt !== "string" || typeof row.id !== "string" || Number.isNaN(Date.parse(row.publishedAt))) return null;
    return { publishedAt: row.publishedAt, id: row.id };
  } catch {
    return null;
  }
}

function encodeCursor(row: PublicRow): string {
  return btoa(JSON.stringify({ publishedAt: row.published_at, id: row.article_id }))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function safeFee(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function sourcesFor(database: D1Database, articleId: string): Promise<PublicNewsSource[]> {
  const result = await database.prepare(`SELECT DISTINCT p.source AS name, p.source_permalink AS permalink,
    p.source_published_at AS published_at
    FROM news_articles a JOIN event_sources es ON es.event_id = a.event_id
    JOIN raw_posts p ON p.raw_post_id = es.raw_post_id
    WHERE a.article_id = ? AND p.unavailable_at IS NULL
    ORDER BY p.source_published_at ASC`).bind(articleId).all<PublicNewsSource>();
  return (result.results ?? []).map((row) => ({
    name: row.name,
    permalink: row.permalink,
    published_at: row.published_at,
  }));
}

async function toDto(database: D1Database, row: PublicRow): Promise<PublicNewsArticle> {
  const clubs = [...new Set([row.from_club_text, row.to_club_text].filter((value): value is string => Boolean(value)))];
  return {
    id: row.article_id,
    title: row.title,
    summary: row.summary,
    category: row.category,
    subcategory: row.subcategory,
    source: row.primary_source,
    published_at: row.published_at,
    updated_at: row.updated_at,
    players: row.person_text ? [row.person_text] : [],
    clubs,
    competitions: row.competition_text ? [row.competition_text] : [],
    transfer: row.category === "transfer" ? {
      from_club: row.from_club_text,
      to_club: row.to_club_text,
      status: row.transfer_status,
      bid_status: row.bid_status,
      outcome: row.transfer_outcome,
      agreement_scope: row.agreement_scope,
      official_basis: row.official_basis,
      fee: safeFee(row.transfer_fee_json),
      contract_length: row.contract_length,
    } : null,
    sources: await sourcesFor(database, row.article_id),
  };
}

export type NewsQuery = {
  category?: PublicNewsArticle["category"];
  source?: "fabriziorom" | "433";
  limit?: number;
  cursor?: string | null;
};

export async function listPublishedNews(query: NewsQuery = {}, database?: D1Database): Promise<{ articles: PublicNewsArticle[]; next_cursor: string | null }> {
  const db = database ?? await getD1();
  const limit = Math.max(1, Math.min(query.limit ?? 12, 24));
  const cursor = decodeCursor(query.cursor ?? null);
  if (query.cursor && !cursor) throw new Error("invalid_cursor");
  const conditions: string[] = [];
  const binds: D1Value[] = [];
  if (query.category) { conditions.push("e.category = ?"); binds.push(query.category); }
  if (query.source) {
    conditions.push("EXISTS (SELECT 1 FROM event_sources fs JOIN raw_posts fp ON fp.raw_post_id = fs.raw_post_id WHERE fs.event_id = e.event_id AND fp.source = ?)");
    binds.push(query.source);
  }
  if (cursor) {
    conditions.push("(a.published_at < ? OR (a.published_at = ? AND a.article_id < ?))");
    binds.push(cursor.publishedAt, cursor.publishedAt, cursor.id);
  }
  const sql = `${BASE_SELECT} ${conditions.length ? `AND ${conditions.join(" AND ")}` : ""}
    ORDER BY a.published_at DESC, a.article_id DESC LIMIT ?`;
  const result = await db.prepare(sql).bind(...binds, limit + 1).all<PublicRow>();
  const rows = result.results ?? [];
  const page = rows.slice(0, limit);
  return {
    articles: await Promise.all(page.map((row) => toDto(db, row))),
    next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1]) : null,
  };
}

export async function getPublishedNewsArticle(id: string, database?: D1Database): Promise<PublicNewsArticle | null> {
  if (!/^[0-9a-f-]{20,64}$/i.test(id)) return null;
  const db = database ?? await getD1();
  const row = await db.prepare(`${BASE_SELECT} AND a.article_id = ? LIMIT 1`).bind(id).first<PublicRow>();
  return row ? toDto(db, row) : null;
}

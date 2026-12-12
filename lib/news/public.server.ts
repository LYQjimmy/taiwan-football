import "server-only";

import type { AssertionForArticle, TransferStatus } from "./types";
import { citedFacts, claimBinding, supportedClaim, eligibleEvidence, evidenceRelations } from "./article-evidence";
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
  sources_json: string;
  citations_json: string;
  event_state: string;
  published_at: string;
  updated_at: string;
  person_text: string | null;
  from_club_text: string | null;
  to_club_text: string | null;
  competition_text: string | null;
  transfer_status: TransferStatus | null;
  bid_status: string | null;
  transfer_outcome: string | null;
  agreement_scope: string | null;
  official_basis: string | null;
  transfer_fee_json: string | null;
  contract_length: string | null;
};

// Resolve the immutable revision and its complete public source set in one SQLite snapshot.
const cited = `${evidenceRelations} JOIN article_evidence ae ON ae.assertion_id=s.assertion_id
  WHERE ae.article_revision_id=r.article_revision_id AND es.event_id=e.event_id AND ${eligibleEvidence}
  AND json_extract(CASE WHEN json_valid(ae.supported_claim) THEN ae.supported_claim END,'$.field')='summary'
  AND length(trim(json_extract(CASE WHEN json_valid(ae.supported_claim) THEN ae.supported_claim END,'$.text')))>0`;
const usedIds = "CASE WHEN json_valid(r.used_assertion_ids_json) THEN r.used_assertion_ids_json ELSE '[]' END";
const exactEvidence = `json_type(${usedIds})='array' AND json_array_length(${usedIds})>0
  AND json_array_length(${usedIds})=(SELECT COUNT(*) FROM article_evidence ae WHERE ae.article_revision_id=r.article_revision_id)
  AND json_array_length(${usedIds})=(SELECT COUNT(DISTINCT s.assertion_id) ${cited}
    AND s.assertion_id IN (SELECT value FROM json_each(${usedIds}) WHERE type='text'))`;

const BASE_SELECT = `SELECT
  a.article_id, r.title, r.summary, e.category, e.subcategory, e.primary_source, e.event_state,
  (SELECT json_group_array(json_object('assertion_id',s.assertion_id,'source',s.source,'subject_text',s.subject_text,
    'predicate',s.predicate,'object_text',s.object_text,'modality',s.modality,'evidence_excerpt',s.evidence_excerpt,
    'caption',v.caption_raw,'binding',ae.supported_claim)) ${cited}) citations_json,
  (SELECT json_group_array(json_object('name',name,'permalink',permalink,'published_at',published_at)) FROM
    (SELECT s.source name,v.source_permalink permalink,MIN(v.source_published_at) published_at ${cited} GROUP BY s.source,v.source_permalink ORDER BY published_at,name,permalink)) sources_json,
  a.published_at, a.updated_at, e.person_text, e.from_club_text, e.to_club_text,
  e.competition_text, e.transfer_status, e.bid_status, e.transfer_outcome,
  e.agreement_scope, e.official_basis, e.transfer_fee_json, e.contract_length
FROM news_articles a
JOIN article_revisions r ON r.article_id = a.article_id AND r.revision_number = a.current_revision_number
JOIN news_events e ON e.event_id = a.event_id
WHERE r.body IS NULL AND a.article_status = 'published' AND r.article_status = 'published' AND a.published_at IS NOT NULL AND r.published_at IS NOT NULL AND ${exactEvidence} AND ${PUBLIC_EVENT} AND NOT EXISTS (${PENDING_ARTICLE})`;

type Citation = AssertionForArticle & { caption: string; binding: string };

function verifiedRow(row: PublicRow): PublicRow | null {
  if (row.person_text === "" || row.competition_text === "" || row.subcategory !== null || row.from_club_text !== null || row.official_basis !== null ||
      row.transfer_fee_json !== null || row.contract_length !== null) return null;
  const identity = {
    category: row.category, players: row.person_text ? [row.person_text] : [],
    to_club: row.to_club_text, competitions: row.competition_text ? [row.competition_text] : [],
  };
  const citations = JSON.parse(row.citations_json) as Citation[];
  const ordered: string[] = [];
  const frames = [];
  const bindings = [];
  let headline = false;
  let legacyCount = 0;
  for (const citation of citations) {
    const claim = supportedClaim(identity, citation, citation.caption);
    if (!claim) return null;
    // SQL has already required a valid JSON binding for every citation.
    const binding = JSON.parse(citation.binding);
    const legacy = binding.position === undefined;
    const position = legacy ? legacyCount++ : binding.position;
    if (!Number.isInteger(position) || position < 0 || position >= citations.length || ordered[position] !== undefined) return null;
    if (legacy) {
      // Older editions only recorded summary text. Only a single distinct
      // sentence can unambiguously reconstruct both fields without ordering.
      if (binding.text !== claim.text || row.title !== claim.text || row.summary !== claim.text) return null;
    } else {
      bindings.push({ text: claim.text, position, encoded: citation.binding });
    }
    if (!legacy && position === 0 && citation.source !== row.primary_source) return null;
    headline ||= claim.text === row.title;
    ordered[position] = claim.text;
    frames.push(claim.facts);
  }
  if (legacyCount && (legacyCount !== citations.length || !citations.some(c => c.source === row.primary_source))) return null;
  if (!headline || [...new Set(ordered)].join("") !== row.summary) return null;
  const facts = citedFacts(row.category, frames);
  if (!facts || row.transfer_outcome !== facts.transfer_outcome ||
      (facts.bid_status && row.bid_status !== facts.bid_status) ||
      (facts.agreement_scope && row.agreement_scope !== facts.agreement_scope) ||
      row.event_state !== (facts.transfer_outcome === "completed" ? "confirmed" : "developing")) return null;
  if (legacyCount && ((row.bid_status !== facts.bid_status && row.bid_status !== "none") ||
      row.agreement_scope !== facts.agreement_scope)) return null;
  const retained = {
    bid: !facts.bid_status && row.bid_status ? row.bid_status : undefined,
    scope: !facts.agreement_scope && row.agreement_scope ? row.agreement_scope : undefined,
  };
  for (const { text, position, encoded } of bindings) {
    if (claimBinding(text, position, text === row.title, row.transfer_status, retained) !== encoded) return null;
  }
  if (row.transfer_status !== facts.transfer_status &&
      (!facts.transfer_outcome || facts.transfer_outcome === "pending" || legacyCount > 0)) return null;
  return { ...row, transfer_status: facts.transfer_status, bid_status: facts.bid_status, agreement_scope: facts.agreement_scope };
}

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

function toDto(row: PublicRow): PublicNewsArticle {
  const sources = JSON.parse(row.sources_json) as PublicNewsSource[];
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
    sources,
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
    conditions.push(`EXISTS (SELECT 1 ${cited} AND s.source=?)`);
    binds.push(query.source);
  }
  // Verify before counting rows toward a page. A damaged first batch must not
  // hide subsequent valid articles or cause an empty page with a stale cursor.
  const rows: PublicRow[] = [];
  let after = cursor;
  const batchSize = limit + 1;
  while (rows.length <= limit) {
    const filters = [...conditions];
    const values = [...binds];
    if (after) {
      filters.push("(a.published_at < ? OR (a.published_at = ? AND a.article_id < ?))");
      values.push(after.publishedAt, after.publishedAt, after.id);
    }
    const sql = `${BASE_SELECT} ${filters.length ? `AND ${filters.join(" AND ")}` : ""}
      ORDER BY a.published_at DESC, a.article_id DESC LIMIT ?`;
    const batch: PublicRow[] = (await db.prepare(sql).bind(...values, batchSize).all<PublicRow>()).results ?? [];
    for (const row of batch) {
      const verified = verifiedRow(row);
      if (verified) rows.push(verified);
    }
    if (batch.length < batchSize) break;
    const last = batch[batch.length - 1];
    after = { publishedAt: last.published_at, id: last.article_id };
  }
  const page = rows.slice(0, limit);
  return {
    articles: page.map(toDto),
    next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1]) : null,
  };
}

export async function getPublishedNewsArticle(id: string, database?: D1Database): Promise<PublicNewsArticle | null> {
  if (!/^[0-9a-f-]{20,64}$/i.test(id)) return null;
  const db = database ?? await getD1();
  const row = await db.prepare(`${BASE_SELECT} AND a.article_id = ? LIMIT 1`).bind(id).first<PublicRow>();
  const verified = row && verifiedRow(row);
  return verified ? toDto(verified) : null;
}

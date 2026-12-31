import "server-only";
import { ARTICLE_SCHEMA_VERSION, citationOrigin, encodeSnapshot, publicArticle, type EditionClaim } from "./public-snapshot";

import type { AssertionForArticle, TransferStatus } from "./types";
import { citedFacts, claimBinding, supportedClaim, eligibleEvidence, evidenceRelations } from "./article-evidence";
import { READABLE_EVENT, PENDING_ARTICLE } from "./publication";
import { deployedReads, getD1, type DeployedReads } from "../../db";
import { allowedEdition } from "../mvp-release";
import { enforceConservativeStageLabel } from "./intelligence/engine";
import {
  INTEL_ARTICLE_SCHEMA_VERSION,
  reverifyIntelEventForPublicRead,
} from "./intelligence/pipeline.server";
import {
  articleIntelligenceFromEvent,
  assessPublishedArticleIntelligence,
  evaluatePublicContentQuality,
  filterVerifiedPublicSources,
  type ArticleIntelligenceSummary,
} from "./intelligence/presentation";
import { normalizeTaiwanEntities } from "./intelligence/taiwan-terms";
import {
  extractValidAiSummaryFromSnapshot,
  hasAiSummaryInSnapshot,
  validateSummaryParagraphs,
} from "./summarizer.server";

export type PublicNewsSource = {
  name: string;
  permalink: string;
  published_at: string;
  headline?: string;
};

export type PublicNewsArticle = {
  id: string;
  title: string;
  summary: string;
  bullet_points?: string[];
  body_paragraphs?: string[];
  body?: string | null;
  stage_label_zh?: string | null;
  ai_summarized?: boolean;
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
  event_id: string;
  event_key: string;
  transfer_window: string | null;
  article_revision_id: string;
  revision_number: number;
  revision_published_at: string;
  schema_version: string;
  public_snapshot_json: string | null;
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
  e.event_id, e.event_key, e.transfer_window, r.article_revision_id, r.revision_number,
  r.published_at revision_published_at, r.schema_version, r.public_snapshot_json,
  a.article_id, r.title, r.summary, e.category, e.subcategory, e.primary_source, e.event_state,
  (SELECT json_group_array(json_object('assertion_id',s.assertion_id,'source',s.source,'subject_text',s.subject_text,
    'predicate',s.predicate,'object_text',s.object_text,'modality',s.modality,'evidence_excerpt',s.evidence_excerpt,
    'origin',${citationOrigin},'caption',v.caption_raw,'binding',ae.supported_claim)) ${cited}) citations_json,
  a.published_at, a.updated_at, e.person_text, e.from_club_text, e.to_club_text,
  e.competition_text, e.transfer_status, e.bid_status, e.transfer_outcome,
  e.agreement_scope, e.official_basis, e.transfer_fee_json, e.contract_length
FROM news_articles a
JOIN article_revisions r ON r.article_id = a.article_id AND r.revision_number = a.current_revision_number
JOIN news_events e ON e.event_id = a.event_id
WHERE r.body IS NULL AND a.article_status = 'published' AND r.article_status = 'published' AND a.published_at IS NOT NULL AND r.published_at IS NOT NULL AND ${exactEvidence} AND ${READABLE_EVENT} AND NOT EXISTS (${PENDING_ARTICLE})`;

type Citation = AssertionForArticle & { origin: EditionClaim["origin"]; caption: string; binding: string };

function verifiedRow(row: PublicRow): PublicNewsArticle | null {
  if (row.person_text === "" || row.competition_text === "" || row.subcategory !== null || row.from_club_text !== null || row.official_basis !== null ||
      row.transfer_fee_json !== null || row.contract_length !== null) return null;
  const identity = {
    category: row.category, players: row.person_text ? [row.person_text] : [],
    to_club: row.to_club_text, competitions: row.competition_text ? [row.competition_text] : [],
  };
  const citations = JSON.parse(row.citations_json) as Citation[];
  const ordered: string[] = [];
  const claims: EditionClaim[] = [];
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
    claims[position] = { origin: citation.origin, evidence_excerpt: claim.excerpt, supported_claim: claim.text, facts: claim.facts };
  }
  if (legacyCount && (legacyCount !== citations.length || !citations.some(c => c.source === row.primary_source))) return null;
  if (!headline || [...new Set(ordered)].join("") !== row.summary) return null;
  const facts = citedFacts(row.category, claims.map(c => c.facts));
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
  const article = publicArticle(row, facts, claims);
  // A NULL pre-0004 row is valid only under its original live checks.
  // Never reconstruct an archive from it or downgrade a damaged new edition.
  if (row.schema_version === ARTICLE_SCHEMA_VERSION) {
    if (legacyCount || row.public_snapshot_json !== encodeSnapshot(row, article, claims)) return null;
  } else if (row.public_snapshot_json !== null || !["v1", "news-understanding-v1"].includes(row.schema_version)) {
    return null;
  }
  return article;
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

function encodeCursor(row: PublicNewsArticle): string {
  return btoa(JSON.stringify({ publishedAt: row.published_at, id: row.id }))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

type IntelPublicRow = {
  article_id: string;
  event_id: string;
  review_state: string;
  published_at: string;
  updated_at: string;
  category: PublicNewsArticle["category"];
  title: string;
  summary: string;
  body: string | null;
  public_snapshot_json: string | null;
};

async function verifiedIntelArticle(
  db: D1Database,
  row: IntelPublicRow,
  nowMs: number,
): Promise<{
  article: PublicNewsArticle;
  intelligence: ArticleIntelligenceSummary;
} | null> {
  const verified = await reverifyIntelEventForPublicRead(
    db,
    row.event_id,
    row.review_state,
    nowMs,
  );
  if (!verified) return null;
  const { event, sourceFingerprint } = verified;

  const hasStoredAiSummary = hasAiSummaryInSnapshot(row.public_snapshot_json);
  const parsedAiSummary = extractValidAiSummaryFromSnapshot(
    row.public_snapshot_json,
    event.credibility.grade,
  );
  // P1-02: Strict read-time source fingerprint verification.
  // If any contributing source expired, was revoked, or changed since AI generation,
  // discard the stale AI summary immediately (never leak revoked source content!).
  const aiSummary =
    parsedAiSummary &&
    sourceFingerprint.length > 0 &&
    parsedAiSummary.sourceFingerprint === sourceFingerprint
      ? parsedAiSummary
      : null;
  if (hasStoredAiSummary && !aiSummary) {
    return null;
  }

  const effectiveCategory = aiSummary ? aiSummary.category : event.category;
  const effectiveTitle = aiSummary ? aiSummary.titleZh : event.titleZh;
  const effectiveSummary = aiSummary ? aiSummary.summaryZh : event.summaryZh;
  const effectiveStageLabelZh = aiSummary
    ? enforceConservativeStageLabel(
        aiSummary.stageLabelZh,
        event.credibility.grade,
        effectiveCategory,
      )
    : undefined;

  // Read-time Fail-Closed Anti-Gibberish Gate:
  // Even if legacy gibberish/slug/canned rows exist in D1, never render them publicly.
  const quality = evaluatePublicContentQuality(effectiveTitle, effectiveSummary);
  if (!quality.ok) return null;

  const verifiedSources = filterVerifiedPublicSources(
    event.originalSources.map((src) => ({
      name: src.displayName,
      permalink: src.url,
      published_at: src.publishedAt,
      ...(src.headline ? { headline: src.headline } : {}),
    })),
  );
  if (verifiedSources.length === 0) return null;

  const latestStage = event.latestStage;
  const outcome =
    effectiveCategory !== "transfer"
      ? null
      : latestStage === "completed" ||
          latestStage === "collapsed" ||
          latestStage === "cancelled" ||
          latestStage === "staying"
        ? latestStage
        : "pending";
  const status =
    effectiveCategory !== "transfer"
      ? null
      : latestStage &&
          [
            "rumour",
            "interest",
            "contact",
            "negotiations",
            "bid",
            "agreement",
            "official",
          ].includes(latestStage)
        ? latestStage
        : latestStage === "medical"
          ? "agreement"
          : null;

  const players = aiSummary
    ? normalizeTaiwanEntities(
        [...aiSummary.involvedPlayersZh, ...event.players],
        "player",
      )
    : event.players;
  const clubs = aiSummary
    ? normalizeTaiwanEntities(
        [...aiSummary.involvedClubsZh, ...event.clubs],
        "club",
      )
    : event.clubs;

  // P1-05: Enforce read-time per-paragraph anti-gibberish verification on both
  // AI body paragraphs and any legacy fallback `body` split before publishing.
  let verifiedBodyParagraphs: string[] | undefined;
  let verifiedBody: string | null = null;
  if (aiSummary) {
    const rawParas =
      aiSummary.bodyParagraphsZh && aiSummary.bodyParagraphsZh.length > 0
        ? aiSummary.bodyParagraphsZh
        : aiSummary.bodyZh.split(/\n+/);
    const paraCheck = validateSummaryParagraphs(effectiveTitle, rawParas);
    if (!paraCheck.ok) return null;
    verifiedBodyParagraphs = paraCheck.paragraphs;
    verifiedBody = paraCheck.paragraphs.join("\n\n");
  } else if (row.body && row.body.trim().length > 0) {
    const paraCheck = validateSummaryParagraphs(
      effectiveTitle,
      row.body.split(/\n+/),
    );
    if (!paraCheck.ok) return null;
    verifiedBodyParagraphs = paraCheck.paragraphs;
    verifiedBody = paraCheck.paragraphs.join("\n\n");
  }

  const article: PublicNewsArticle = {
    id: row.article_id,
    title: effectiveTitle,
    summary: effectiveSummary,
    ...(aiSummary
      ? {
          bullet_points: aiSummary.bulletPointsZh,
          body_paragraphs: verifiedBodyParagraphs,
          body: verifiedBody,
          stage_label_zh: effectiveStageLabelZh,
          ai_summarized: true,
        }
      : {
          ...(verifiedBodyParagraphs
            ? { body_paragraphs: verifiedBodyParagraphs }
            : {}),
          body: verifiedBody,
          ai_summarized: false,
        }),
    category: effectiveCategory,
    subcategory: null,
    source:
      event.independentClusters[0]?.originSourceId ??
      event.originalSources[0]?.sourceId ??
      "multi-source",
    published_at: row.published_at,
    updated_at: event.updatedAt > row.updated_at ? event.updatedAt : row.updated_at,
    players,
    clubs,
    competitions: event.competitions,
    transfer:
      effectiveCategory === "transfer"
        ? {
            from_club: null,
            to_club: clubs[0] ?? null,
            status,
            bid_status: null,
            outcome,
            agreement_scope: null,
            official_basis: event.credibility.hasOfficialConfirmation
              ? "first_party_official_website"
              : null,
            fee: null,
            contract_length: null,
          }
        : null,
    sources: verifiedSources,
  };

  return {
    article,
    intelligence: articleIntelligenceFromEvent(event, { effectiveCategory }),
  };
}

export type NewsQuery = {
  category?: PublicNewsArticle["category"];
  source?: string;
  limit?: number;
  cursor?: string | null;
  nowMs?: number;
  readsOverride?: DeployedReads;
};

export async function listPublishedNewsWithIntelligence(
  query: NewsQuery = {},
  database?: D1Database,
): Promise<{
  articles: PublicNewsArticle[];
  intelligenceByArticleId: Record<string, ArticleIntelligenceSummary>;
  next_cursor: string | null;
}> {
  const reads = query.readsOverride ?? (await deployedReads());
  if (reads.isFailClosed || !reads.news) {
    return { articles: [], intelligenceByArticleId: {}, next_cursor: null };
  }
  const newsMode = reads.newsMode === "multi-source" ? "multi-source" : "433";
  const enforceEditionPolicy = !reads.isLocalNodeTestContext;
  const db = database ?? (await getD1());
  const limit = Math.max(1, Math.min(query.limit ?? 12, 24));
  const cursor = decodeCursor(query.cursor ?? null);
  if (query.cursor && !cursor) throw new Error("invalid_cursor");
  const nowMs = query.nowMs ?? Date.now();

  const conditions: string[] = [];
  const binds: D1Value[] = [];
  if (query.category) {
    conditions.push("e.category = ?");
    binds.push(query.category);
  }
  if (query.source) {
    conditions.push(`EXISTS (SELECT 1 ${cited} AND s.source=?)`);
    binds.push(query.source);
  }

  // 1. Existing V1 / 433 verified editions
  const combined: Array<{
    article: PublicNewsArticle;
    intelligence: ArticleIntelligenceSummary;
  }> = [];
  let after = cursor;
  const batchSize = limit + 1;
  while (combined.length <= limit) {
    const filters = [...conditions];
    const values = [...binds];
    if (after) {
      filters.push(
        "(a.published_at < ? OR (a.published_at = ? AND a.article_id < ?))",
      );
      values.push(after.publishedAt, after.publishedAt, after.id);
    }
    const sql = `${BASE_SELECT} ${filters.length ? `AND ${filters.join(" AND ")}` : ""}
      ORDER BY a.published_at DESC, a.article_id DESC LIMIT ?`;
    const batch: PublicRow[] =
      (await db.prepare(sql).bind(...values, batchSize).all<PublicRow>())
        .results ?? [];
    for (const row of batch) {
      const verified = verifiedRow(row);
      if (verified && (!enforceEditionPolicy || allowedEdition(verified, newsMode))) {
        combined.push({
          article: verified,
          intelligence: assessPublishedArticleIntelligence(verified),
        });
      }
    }
    if (batch.length < batchSize) break;
    const last = batch[batch.length - 1];
    after = { publishedAt: last.published_at, id: last.article_id };
  }

  // 2. Unified multi-source `news-intel-v1` editions in the SAME `news_articles` table
  if (newsMode === "multi-source") {
    const intelFilters: string[] = [
      "r.schema_version = ?",
      "a.article_status = 'published'",
      "r.article_status = 'published'",
      "a.published_at IS NOT NULL",
      "e.merged_into_event_id IS NULL",
    ];
    const intelBinds: D1Value[] = [INTEL_ARTICLE_SCHEMA_VERSION];
    if (query.category) {
      intelFilters.push("e.category = ?");
      intelBinds.push(query.category);
    }
    if (cursor) {
      intelFilters.push(
        "(a.published_at < ? OR (a.published_at = ? AND a.article_id < ?))",
      );
      intelBinds.push(cursor.publishedAt, cursor.publishedAt, cursor.id);
    }
    const intelRows =
      (
        await db
          .prepare(
            `SELECT a.article_id, a.event_id, e.review_state, a.published_at, a.updated_at,
                    e.category, r.title, r.summary, r.body, r.public_snapshot_json
             FROM news_articles a
             JOIN article_revisions r ON r.article_id = a.article_id AND r.revision_number = a.current_revision_number
             JOIN news_events e ON e.event_id = a.event_id
             WHERE ${intelFilters.join(" AND ")}
             ORDER BY a.published_at DESC, a.article_id DESC LIMIT ?`,
          )
          .bind(...intelBinds, batchSize * 2)
          .all<IntelPublicRow>()
      ).results ?? [];

    for (const row of intelRows) {
      const verified = await verifiedIntelArticle(db, row, nowMs);
      if (!verified) continue;
      if (
        query.source &&
        verified.article.source !== query.source &&
        !verified.article.sources.some((s) => s.name === query.source)
      ) {
        continue;
      }
      if (!enforceEditionPolicy || allowedEdition(verified.article, newsMode)) {
        combined.push(verified);
      }
    }
  }

  combined.sort((a, b) => {
    const t = b.article.published_at.localeCompare(a.article.published_at);
    return t !== 0 ? t : b.article.id.localeCompare(a.article.id);
  });

  const pageItems = combined.slice(0, limit);
  const intelligenceByArticleId: Record<string, ArticleIntelligenceSummary> = {};
  for (const item of pageItems) {
    intelligenceByArticleId[item.article.id] = item.intelligence;
  }

  return {
    articles: pageItems.map((i) => i.article),
    intelligenceByArticleId,
    next_cursor:
      combined.length > limit
        ? encodeCursor(pageItems[pageItems.length - 1].article)
        : null,
  };
}

export async function listPublishedNews(
  query: NewsQuery = {},
  database?: D1Database,
): Promise<{ articles: PublicNewsArticle[]; next_cursor: string | null }> {
  const { articles, next_cursor } = await listPublishedNewsWithIntelligence(
    query,
    database,
  );
  return { articles, next_cursor };
}

export async function getPublishedNewsArticleWithIntelligence(
  id: string,
  database?: D1Database,
  nowMs: number = Date.now(),
  readsOverride?: DeployedReads,
): Promise<{
  article: PublicNewsArticle;
  intelligence: ArticleIntelligenceSummary;
} | null> {
  const reads = readsOverride ?? (await deployedReads());
  if (reads.isFailClosed || !reads.news) return null;
  const newsMode = reads.newsMode === "multi-source" ? "multi-source" : "433";
  const enforceEditionPolicy = !reads.isLocalNodeTestContext;
  if (!/^[0-9a-f-]{20,64}$/i.test(id)) return null;
  const db = database ?? (await getD1());

  // 1. Try existing V1 / 433 edition
  const row = await db
    .prepare(`${BASE_SELECT} AND a.article_id = ? LIMIT 1`)
    .bind(id)
    .first<PublicRow>();
  const article = row && verifiedRow(row);
  if (article && (!enforceEditionPolicy || allowedEdition(article, newsMode))) {
    return {
      article,
      intelligence: assessPublishedArticleIntelligence(article),
    };
  }

  // 2. Try unified multi-source `news-intel-v1` edition
  if (newsMode === "multi-source") {
    const intelRow = await db
      .prepare(
        `SELECT a.article_id, a.event_id, e.review_state, a.published_at, a.updated_at,
                e.category, r.title, r.summary, r.body, r.public_snapshot_json
         FROM news_articles a
         JOIN article_revisions r ON r.article_id = a.article_id AND r.revision_number = a.current_revision_number
         JOIN news_events e ON e.event_id = a.event_id
         WHERE a.article_id = ? AND r.schema_version = ?
           AND a.article_status = 'published' AND r.article_status = 'published'
           AND a.published_at IS NOT NULL AND e.merged_into_event_id IS NULL
         LIMIT 1`,
      )
      .bind(id, INTEL_ARTICLE_SCHEMA_VERSION)
      .first<IntelPublicRow>();
    if (intelRow) {
      const verified = await verifiedIntelArticle(db, intelRow, nowMs);
      if (verified && (!enforceEditionPolicy || allowedEdition(verified.article, newsMode))) {
        return verified;
      }
    }
  }
  return null;
}

export async function getPublishedNewsArticle(
  id: string,
  database?: D1Database,
): Promise<PublicNewsArticle | null> {
  const res = await getPublishedNewsArticleWithIntelligence(id, database);
  return res?.article ?? null;
}

import type { citedFacts } from "./article-evidence";
import type { PublicNewsArticle, PublicNewsSource } from "./public.server";

// This version belongs to article_revisions, independent of the extraction prompt.
export const ARTICLE_SCHEMA_VERSION = "news-public-snapshot-v2";

// Use identical provenance on initial selection, in the commit gate, and on read.
// Only the matched span is archived, never the full post or internal event state.
export const citationOrigin = `json_object(
  'assertion_id',s.assertion_id,'raw_post_id',s.raw_post_id,'revision_id',v.revision_id,
  'observation_id',o.observation_id,'observation_seq',o.seq,'content_hash',v.content_hash,'source',s.source,'permalink',v.source_permalink,
  'published_at',v.source_published_at,'evidence_excerpt',s.evidence_excerpt)`;

export type CitationOrigin = {
  assertion_id: string;
  raw_post_id: string;
  revision_id: string;
  observation_id: string;
  observation_seq: number;
  content_hash: string;
  source: string;
  permalink: string;
  published_at: string;
  evidence_excerpt: string;
};

type Facts = NonNullable<ReturnType<typeof citedFacts>>;
export type EditionClaim = {
  origin: CitationOrigin;
  evidence_excerpt: string;
  supported_claim: string;
  facts: Partial<Facts>;
};

type Edition = {
  event_id: string;
  event_key: string;
  transfer_window: string | null;
  article_id: string;
  article_revision_id: string;
  revision_number: number;
  revision_published_at: string;
  published_at: string;
  updated_at: string;
  category: PublicNewsArticle["category"];
  person_text: string | null;
  competition_text: string | null;
  to_club_text: string | null;
  primary_source: string;
  title: string;
  summary: string;
};

function publicSources(claims: EditionClaim[]) {
  const sources = new Map<string, PublicNewsSource>();
  for (const { origin: { source: name, permalink, published_at } } of claims) {
    const key = name + ":" + permalink;
    const prior = sources.get(key);
    if (!prior || published_at < prior.published_at) sources.set(key, { name, permalink, published_at });
  }
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  return [...sources.values()].sort((a, b) => compare(a.published_at, b.published_at) ||
    compare(a.name, b.name) || compare(a.permalink, b.permalink));
}

// Both paths supply independently verified facts from U. Unsupported fields
// stay null. In particular, never copy retained progress, bids or scope here.
export function publicArticle(row: Edition, facts: Facts, claims: EditionClaim[]): PublicNewsArticle {
  return {
    id: row.article_id, title: row.title, summary: row.summary,
    category: row.category, subcategory: null, source: row.primary_source,
    published_at: row.published_at, updated_at: row.updated_at,
    players: row.person_text ? [row.person_text] : [],
    clubs: row.to_club_text ? [row.to_club_text] : [],
    competitions: row.competition_text ? [row.competition_text] : [],
    transfer: row.category === "transfer" ? {
      from_club: null, to_club: row.to_club_text, status: facts.transfer_status,
      bid_status: facts.bid_status, outcome: facts.transfer_outcome, agreement_scope: facts.agreement_scope,
      official_basis: null, fee: null, contract_length: null,
    } : null,
    sources: publicSources(claims),
  };
}

// The v2 encoding is canonical. Rebuild it from live evidence on public reads
// rather than parsing or serving potentially corrupt stored JSON.
export function encodeSnapshot(row: Edition, article: PublicNewsArticle, claims: EditionClaim[]) {
  return JSON.stringify({
    format_version: 2, event_id: row.event_id, event_key: row.event_key, transfer_window: row.transfer_window,
    article_revision_id: row.article_revision_id, revision_number: row.revision_number,
    published_at: row.revision_published_at, article,
    evidence: claims.map(({ origin, evidence_excerpt, supported_claim, facts }, position) => {
      const fields = ["summary", "category", "clubs", "sources"];
      if (article.title === supported_claim) fields.push("title");
      if (position === 0) fields.push("source");
      if (article.players.length) fields.push("players");
      if (article.competitions.length) fields.push("competitions");
      if (article.transfer) {
        fields.push("transfer.to_club");
        if (facts.transfer_status) fields.push("transfer.status");
        if (facts.bid_status) fields.push("transfer.bid_status");
        if (facts.agreement_scope) fields.push("transfer.agreement_scope");
        // Pending is derived from all cited frames lacking a terminal outcome.
        if (facts.transfer_outcome || article.transfer.outcome === "pending") fields.push("transfer.outcome");
      }
      // A source assertion can span an unrelated report. Freeze only the
      // verified sentence, preserving shorter quotes without final punctuation.
      const quote = origin.evidence_excerpt.trim();
      return { ...origin, evidence_excerpt: evidence_excerpt.includes(quote) ? quote : evidence_excerpt, supported_claim, fields };
    }),
  });
}

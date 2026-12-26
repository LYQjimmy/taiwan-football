import "server-only";
import {
  BatchInterrupted, commit, evidenceGuard, inputGuard, leaseGuard, leasedWrite, liveTask,
  requireEvidence, requireSQL, sqlNow, stageFence, staleWrite, taskGuards, versionGuard,
  versions, evidenceState, type Claim, type Lease,
} from "./write-fence.server";
import { ARTICLE_SCHEMA_VERSION, citationOrigin, encodeSnapshot, publicArticle, type CitationOrigin } from "./public-snapshot";
import { citedFacts, claimBinding, conflictingRevisionBid, eligibleEvidence, evidenceRelations, PublicationHold, qualifiedExcerpt, renderingBlocker, supportedClaim } from "./article-evidence";

import { PENDING_ARTICLE, PUBLIC_EVENT, UNDISPUTED, retainedProgress, assessPublication, compatibleBidDecisions, differingFinalBids, type ExistingEvent } from "./publication";
import type { NewsField } from "./validation";
import { getD1 } from "../../db";
import { addUsage } from "../ai/gemini-contract";
import { AIProviderError, GeminiProvider } from "../ai/gemini.server";
import {
  ARTICLE_PROMPT_VERSION,
  NEWS_PIPELINE_VERSION,
  NEWS_PROMPT_VERSION,
  NEWS_SCHEMA_VERSION,
  type AIProvider,
  type AIUsage,
  type AssertionForArticle,
  type EventCandidateProposal,
  type RawPostAIInput,
} from "./types";
import {
  buildEventKey,
  deterministicEligibility,
  enforceAnalysisInvariants,
  publicClub,
  unsafeNewsData,
  transferWindowFor,
} from "./rules";

import { liveExpiry, modelInput, modelGrant } from "./observation-sql";
import { NEWS_DUAL_PROTOCOL, NEWS_SINGLE_SOURCE_PROTOCOL, type NewsProtocol } from "./single-source";

export type PendingRevision = {
  only433?: boolean;
  observation_id: string;
  observation_seq: number;
  grant_id: string;
  raw_post_id: string;
  revision_id: string;
  content_hash: string;
  source: "fabriziorom" | "433";
  caption_raw: string | null;
  source_published_at: string;
};

type ExistingArticle = {
  article_status: string;
  published_at: string | null;
  article_id: string;
  current_revision_number: number;
  current_revision_id: string | null;
  current_used_assertion_ids_json: string | null;
};

export type ProcessingSummary = {
  attempted: number;
  succeeded: number;
  retryable: number;
  needsReview: number;
  rejected: number;
};

function changes(result: D1Result): number {
  return typeof result.meta?.changes === "number" ? result.meta.changes : result.success ? 1 : 0;
}

function boundedRetryAt(retryCount: number): string {
  const seconds = Math.min(6 * 60 * 60, 60 * 2 ** Math.min(retryCount, 8));
  return new Date(Date.now() + seconds * 1_000).toISOString();
}

async function acquireLease(database: D1Database, leaseName: string, seconds = 120): Promise<string | null> {
  const owner = crypto.randomUUID();
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + seconds * 1_000).toISOString();
  const result = await database.prepare(`INSERT INTO pipeline_leases (lease_name, owner_token, expires_at, acquired_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(lease_name) DO UPDATE SET owner_token = excluded.owner_token, expires_at = excluded.expires_at, acquired_at = excluded.acquired_at
    WHERE NOT ${liveExpiry("pipeline_leases")}`).bind(leaseName, owner, expires, now).run();
  return result.success && changes(result) > 0 ? owner : null;
}

async function releaseLease(database: D1Database, leaseName: string, owner: string): Promise<void> {
  await database.prepare(`DELETE FROM pipeline_leases WHERE lease_name = ? AND owner_token = ? AND ${liveExpiry()}`).bind(leaseName, owner).run();
}

// A processing row is reclaimable only after its particular parent or child
// lease is gone. Give pre-upgrade processing rows the former ten-minute grace.
const ready = `(pr.status IN ('pending','retryable') AND (pr.next_retry_at IS NULL OR pr.next_retry_at <= ${sqlNow}))
  OR (pr.status='processing' AND NOT ${liveTask} AND
    (EXISTS (SELECT 1 FROM pipeline_leases WHERE lease_name='news-task:'||pr.run_id)
      OR pr.started_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','-10 minutes')))`;

async function pendingRows(database: D1Database, limit: number, only433 = false) {
  const rows = await database.prepare(`SELECT p.raw_post_id, r.revision_id, r.content_hash, p.source,
    o.observation_id,o.seq observation_seq,g.owner_token grant_id,
    r.caption_raw, r.source_published_at FROM raw_posts p ${modelInput}
    LEFT JOIN processing_runs pr ON pr.revision_id=r.revision_id AND pr.pipeline_version=?
    WHERE ${only433 ? "p.source='433' AND" : ""} (pr.run_id IS NULL OR (pr.input_observation_id IS NOT o.observation_id AND NOT ${liveTask}) OR ${ready})
    ORDER BY r.source_published_at ASC LIMIT ?`).bind(NEWS_PIPELINE_VERSION, limit).all<PendingRevision>();
  return rows.results ?? [];
}

async function claimProcessingRun(db: D1Database, row: PendingRevision,
  provider: Pick<AIProvider, "provider" | "model">, lease: Lease): Promise<Claim | null> {
  const existing = await db.prepare(`SELECT run_id, input_observation_id, retry_count FROM processing_runs
    WHERE revision_id=? AND pipeline_version=?`).bind(row.revision_id, NEWS_PIPELINE_VERSION)
    .first<{ run_id: string; input_observation_id: string | null; retry_count: number }>();
  const runId = existing?.run_id ?? crypto.randomUUID();
  const generation = crypto.randomUUID();
  const token = JSON.stringify({ route: lease.name, owner: lease.owner, generation,
    obs: row.observation_id, seq: row.observation_seq, grant: row.grant_id });
  const claim = { runId, retryCount: existing?.input_observation_id === row.observation_id ? existing.retry_count : 0, lease, generation };
  try {
    await commit(db, [
      leaseGuard(db, lease), inputGuard(db, row),
      existing ? requireSQL(db, `EXISTS (SELECT 1 FROM processing_runs pr WHERE run_id=? AND retry_count=? AND input_observation_id IS ?
        AND ((pr.input_observation_id IS NOT ? AND NOT ${liveTask}) OR ${ready}))`,
        runId, existing.retry_count, existing.input_observation_id, row.observation_id) :
        requireSQL(db, "NOT EXISTS (SELECT 1 FROM processing_runs WHERE revision_id=? AND pipeline_version=?)",
          row.revision_id, NEWS_PIPELINE_VERSION),
      existing ? db.prepare(`UPDATE processing_runs SET status='processing', started_at=${sqlNow}, updated_at=${sqlNow},
        completed_at=NULL, next_retry_at=NULL, error_class=NULL, input_observation_id=?, retry_count=?, input_tokens=NULL,
        output_tokens=NULL, provider=?, model=?, prompt_version=?, schema_version=? WHERE run_id=?`).bind(
          row.observation_id,claim.retryCount,provider.provider,provider.model,NEWS_PROMPT_VERSION,NEWS_SCHEMA_VERSION,runId) :
        db.prepare(`INSERT INTO processing_runs (run_id, raw_post_id, revision_id, input_observation_id, input_content_hash,
          pipeline_version, provider, model, prompt_version, schema_version, status, retry_count, started_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', 0, ${sqlNow}, ${sqlNow}, ${sqlNow})`).bind(
          runId, row.raw_post_id, row.revision_id, row.observation_id, row.content_hash, NEWS_PIPELINE_VERSION,
          provider.provider, provider.model, NEWS_PROMPT_VERSION, NEWS_SCHEMA_VERSION),
      db.prepare(`INSERT INTO pipeline_leases (lease_name,owner_token,expires_at,acquired_at)
        SELECT ?,?,expires_at,${sqlNow} FROM pipeline_leases WHERE lease_name=? AND owner_token=?
        ON CONFLICT(lease_name) DO UPDATE SET owner_token=excluded.owner_token,
        expires_at=excluded.expires_at, acquired_at=excluded.acquired_at`).bind("news-task:" + runId, token, lease.name, lease.owner),
      ...taskGuards(db, row, claim),
    ]);
    return claim;
  } catch (error) {
    if (staleWrite(error)) return null;
    throw error;
  }
}

export async function markRun(database: D1Database, row: PendingRevision, claim: Claim, status: string, options: {
  errorClass?: string | null;
  retryCount?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  processed?: boolean;
  editions?: D1PreparedStatement[];
} = {}): Promise<void> {
  const now = new Date().toISOString();
  const nextRetry = status === "retryable" ? boundedRetryAt(options.retryCount ?? 1) : null;
  await commit(database, [
    ...taskGuards(database, row, claim), versionGuard(database, claim),
    ...(status === "needs_review" && !options.processed ? [] : [evidenceGuard(database, claim)]),
    ...(options.editions ?? []),
    ...(options.processed ? [database.prepare("UPDATE raw_posts SET processed=1 WHERE raw_post_id=?").bind(row.raw_post_id)] : []),
    ...taskGuards(database, row, claim),
    database.prepare(`UPDATE processing_runs SET status = ?, retry_count = ?, next_retry_at = ?, error_class = ?,
      input_tokens = ?, output_tokens = ?, completed_at = ?, updated_at = ? WHERE run_id = ?`).bind(
      status, options.retryCount ?? 0, nextRetry, options.errorClass ?? null,
      options.inputTokens ?? null, options.outputTokens ?? null,
      status === "retryable" ? null : now, now, claim.runId),
    requireSQL(database, `EXISTS (SELECT 1 FROM processing_runs pr JOIN raw_posts p USING(raw_post_id)
      WHERE pr.run_id=? AND pr.status=? AND (?=0 OR p.processed=1))`, claim.runId, status, options.processed ? 1 : 0),
    database.prepare("DELETE FROM pipeline_leases WHERE lease_name=?").bind("news-task:" + claim.runId),
    leaseGuard(database, claim.lease),
  ]);
}

async function planAssertions(database: D1Database, writes: D1PreparedStatement[], row: PendingRevision, runId: string, proposal: ReturnType<typeof enforceAnalysisInvariants>): Promise<AssertionForArticle[]> {
  const now = new Date().toISOString();
  const current = await database.prepare(`SELECT 1 FROM raw_posts p JOIN raw_post_revisions v
    ON v.revision_id=p.current_revision_id AND v.raw_post_id=p.raw_post_id AND v.content_hash=p.content_hash
    WHERE p.raw_post_id=? AND v.revision_id=? AND p.source=? AND p.unavailable_at IS NULL AND v.unavailable_at IS NULL`).bind(row.raw_post_id, row.revision_id, row.source).first();
  if (!current) throw new AIProviderError("schema_invalid", false);
  const stored = await database.prepare("SELECT * FROM source_assertions WHERE observation_id=?")
    .bind(row.observation_id).all<AssertionForArticle & { assertion_type: string; raw_post_id: string }>();
  // Rejoin the analysis to durable IDs by immutable extraction content. A retry
  // can reorder the model output. An ambiguous or changed extraction needs review.
  const identity = (a: Pick<AssertionForArticle, "subject_text" | "predicate" | "object_text" | "modality" | "evidence_excerpt"> & { assertion_type: string }) =>
    JSON.stringify([a.assertion_type, a.subject_text, a.predicate, a.object_text, a.modality, a.evidence_excerpt]);
  const keys = proposal.assertions.map(identity);
  if (new Set(keys).size !== keys.length) throw new AIProviderError("schema_invalid", false);
  const persisted = stored.results ?? [];
  if (persisted.length) {
    const byKey = new Map(persisted.map(a => [identity(a), a]));
    if (byKey.size !== keys.length || persisted.length !== keys.length) throw new AIProviderError("schema_invalid", false);
    return keys.map(key => {
      const a = byKey.get(key);
      if (!a || a.raw_post_id !== row.raw_post_id || a.source !== row.source) throw new AIProviderError("schema_invalid", false);
      return a;
    });
  }

  const assertions = proposal.assertions.map((assertion) => ({
    ...assertion,
    assertion_id: crypto.randomUUID(),
    source: row.source,
  }));
  if (assertions.length === 0) return [];
  const statements = [
    ...assertions.flatMap((assertion) => [
    database.prepare(`INSERT INTO source_assertions (
      assertion_id, raw_post_id, revision_id, observation_id, source, assertion_type, subject_text, predicate,
      object_text, modality, evidence_excerpt, confidence, normalized_json, assertion_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`).bind(
      assertion.assertion_id, row.raw_post_id, row.revision_id, row.observation_id, row.source, assertion.assertion_type,
      assertion.subject_text, assertion.predicate, assertion.object_text, assertion.modality,
      assertion.evidence_excerpt, assertion.confidence,
      proposal.decision === "needs_review" ? "needs_review" : "active", now, now,
    ),
    database.prepare(`INSERT INTO assertion_status_history (
      history_id, assertion_id, previous_status, next_status, reason, processing_run_id, cause_observation_id, created_at
    ) VALUES (?, ?, NULL, ?, 'initial_extraction', ?, ?, ?)`).bind(
      crypto.randomUUID(), assertion.assertion_id,
      proposal.decision === "needs_review" ? "needs_review" : "active", runId, row.observation_id, now,
    ),
    ]),
  ];
  writes.push(...statements);
  return assertions.map((assertion) => ({
    assertion_id: assertion.assertion_id,
    source: row.source,
    subject_text: assertion.subject_text,
    predicate: assertion.predicate,
    object_text: assertion.object_text,
    modality: assertion.modality,
    evidence_excerpt: assertion.evidence_excerpt,
  }));
}

// A later edition can omit an established fact. Only a real citation in an
// installed edition of this event can supply the historical comparison.
async function loadCitedHistory(database: D1Database, existing: ExistingEvent, event: EventCandidateProposal) {
  type HistoricalClaim = AssertionForArticle & {
    caption_raw: string;
    revision_number: number;
    current_revision_number: number;
    cited_text: string;
  };
  const history = await database.prepare(`SELECT s.assertion_id, s.source, s.subject_text, s.predicate,
      s.object_text, s.modality, s.evidence_excerpt, v.caption_raw, r.revision_number, a.current_revision_number,
      json_extract(CASE WHEN json_valid(ae.supported_claim) THEN ae.supported_claim END, '$.text') AS cited_text
    ${evidenceRelations}
    JOIN article_evidence ae ON ae.assertion_id = s.assertion_id
    JOIN article_revisions r ON r.article_revision_id = ae.article_revision_id
    JOIN news_articles a ON a.article_id = r.article_id AND a.event_id = es.event_id
    WHERE es.event_id = ? AND ${eligibleEvidence} AND es.source_role <> 'pending_revision'
      AND json_extract(CASE WHEN json_valid(ae.supported_claim) THEN ae.supported_claim END, '$.field') = 'summary'
      AND json_type(CASE WHEN json_valid(r.used_assertion_ids_json) THEN r.used_assertion_ids_json END) = 'array'
      AND instr(r.summary, json_extract(CASE WHEN json_valid(ae.supported_claim) THEN ae.supported_claim END, '$.text')) > 0
      AND r.revision_number <= a.current_revision_number AND r.article_status = 'published'
      AND r.published_at IS NOT NULL AND s.assertion_id IN (
        SELECT value FROM json_each(CASE WHEN json_valid(r.used_assertion_ids_json) THEN r.used_assertion_ids_json ELSE '[]' END)
        WHERE type = 'text')
    ORDER BY r.revision_number DESC`).bind(existing.event_id).all<HistoricalClaim>();

  // Recover omitted fields from older editions written before retention was
  // introduced. Never combine different editions to guess the current round.
  const currentClaims: HistoricalClaim[] = [];
  const identity = { ...event, to_club: publicClub(event) };
  let bidRevision: number | undefined;
  existing.bidEvidence = [];
  for (const item of history.results ?? []) {
    const claim = supportedClaim(identity, item, item.caption_raw);
    if (!claim || claim.text !== item.cited_text) continue;
    if (item.revision_number === item.current_revision_number) currentClaims.push(item);
    if (claim.facts.agreement_scope) existing.agreement_scope ??= claim.facts.agreement_scope;
    if (!claim.facts.bid_status) continue;
    bidRevision ??= item.revision_number;
    if (item.revision_number !== bidRevision) continue;
    existing.bid_status ??= claim.facts.bid_status;
    if (existing.bid_status === claim.facts.bid_status) existing.bidEvidence.push(item);
  }
  return currentClaims;
}

async function stageEvent(database: D1Database, writes: D1PreparedStatement[], row: PendingRevision, event: EventCandidateProposal,
  assertions: AssertionForArticle[], runId: string, needsReview: boolean) {
  const eventKey = buildEventKey(event, row.source_published_at);
  const window = event.category === "transfer" ? transferWindowFor(row.source_published_at) : null;
  const existing = await database.prepare(`SELECT e.event_id, e.transfer_status, e.transfer_outcome, e.bid_status,
    e.agreement_scope, e.last_source_published_at, (${PUBLIC_EVENT}) AS publishable FROM news_events e
    WHERE e.event_key = ? AND e.transfer_window IS ? AND e.merged_into_event_id IS NULL LIMIT 1`)
    .bind(eventKey, window).first<ExistingEvent>();
  const now = new Date().toISOString();
  const eventId = existing?.event_id ?? crypto.randomUUID();
  // Never consult another source's history or reuse a mixed event for
  // the single-source workflow, even if an old grant is still live.
  if (row.only433 && existing && await database.prepare(
    "SELECT 1 FROM event_sources es JOIN raw_posts p USING(raw_post_id) WHERE es.event_id=? AND p.source IS NOT '433'"
  ).bind(eventId).first()) throw new PublicationHold(event);
  const referenced = [...new Set(event.assertion_indexes)].flatMap(i => assertions[i] ? [assertions[i]] : []);
  const caption = row.caption_raw ?? "";
  // Exclude individual hypotheticals before bid inference, conflict checks
  // and event linking. Keep the original caption for context in every check.
  const candidates = referenced.filter(a => !qualifiedExcerpt(caption, a.evidence_excerpt));
  const holdInput = { eventId, existing, blocked: true, publish: false, material: false, selected: [] };
  if (referenced.length && !candidates.length) return holdInput;
  const mixed = candidates.length < referenced.length;
  let currentClaims: Awaited<ReturnType<typeof loadCitedHistory>> | undefined;
  let comparison = event;
  if (existing && event.category === "transfer") {
    // A missing label or one taken from a hypothetical bid cannot outweigh
    // a documented opposite bid. This does not add a public citation.
    if (mixed || !event.bid_status || event.bid_status === "none") {
      const decisions = new Set(candidates.map(a => supportedClaim(event, a, caption)?.facts.bid_status).filter(Boolean));
      if (decisions.size === 1) comparison = { ...event, bid_status: [...decisions][0] ?? null };
    }
    if (differingFinalBids(existing.bid_status, comparison.bid_status) || !existing.bid_status || !existing.agreement_scope) {
      currentClaims = await loadCitedHistory(database, existing, event);
    }
  }
  const { action, selected, conflicts } = assessPublication(existing, comparison, row.source_published_at, candidates, caption);
  // Even a link to a needs_review assertion closes PUBLIC_EVENT. Leave ignored
  // input on its own processing run, without changing the current publication.
  if (action === "ignore") return { eventId, existing, blocked: false, publish: false, material: false, selected: [] };
  const blocked = needsReview || action === "conflict" || action === "review";
  const material = existing && event.category === "transfer" && (
    (event.transfer_outcome && event.transfer_outcome !== "pending" && event.transfer_outcome !== existing.transfer_outcome) ||
    (existing.transfer_status && retainedProgress(existing, event) !== existing.transfer_status) ||
    (event.bid_status && event.bid_status !== "none" && event.bid_status !== existing.bid_status) ||
    (event.agreement_scope && event.agreement_scope !== "unknown" && event.agreement_scope !== existing.agreement_scope)
  );
  if (existing?.publishable && action !== "conflict" && (blocked || material)) {
    // Compare the source itself against live claims in U, independently of
    // the new model's labels. This comparison can only reject the new run.
    // Require the entire report so a clipped sentence cannot mask a denial.
    const liveClaims = currentClaims ?? await loadCitedHistory(database, existing, event);
    const identity = { ...event, to_club: publicClub(event) };
    // A proposal may still carry the hypothetical outcome. Isolate that
    // proposal only when every remaining claim repeats U and no unaccounted
    // factual sentence (e.g. a denial) would be discarded.
    if (mixed) {
      const matches = candidates.map(a => supportedClaim(identity, a, caption));
      const cited = new Set(liveClaims.map(prior => prior.cited_text));
      if (matches.every(match => match && cited.has(match.text)) &&
          caption.split(/(?<=[.!?。！？])\s*/u).filter(Boolean).every(part =>
            matches.some(match => match?.excerpt.includes(part)) || qualifiedExcerpt(caption, part))) return holdInput;
    }
    if (liveClaims.some(prior => {
      if (prior.caption_raw === caption) return true;
      const match = supportedClaim(identity, { ...prior, evidence_excerpt: caption }, caption);
      return match?.text === prior.cited_text && match.excerpt.trim() === caption.trim();
    })) return holdInput;
  }
  const statements: D1PreparedStatement[] = [];
  if (!existing) {
    // Leave proposed facts unset until the article and event can be promoted together.
    statements.push(database.prepare(`INSERT INTO news_events (
      event_id, category, subcategory, event_state, primary_source, person_text, from_club_text,
      to_club_text, competition_text, transfer_window, event_proposition, event_key,
      first_source_published_at, last_source_published_at, review_state, created_at, updated_at
    ) VALUES (?, ?, ?, 'developing', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      eventId, event.category, event.subcategory, row.source, event.players[0] ?? null, event.from_club,
      publicClub(event), event.competitions[0] ?? null, window, event.event_proposition, eventKey,
      row.source_published_at, row.source_published_at, blocked ? "needs_review" : "auto_approved", now, now,
    ));
  }
  if (blocked) {
    statements.push(
      database.prepare("UPDATE news_events SET review_state = 'needs_review', updated_at = ? WHERE event_id = ?")
        .bind(now, eventId),
      database.prepare("UPDATE news_articles SET article_status = 'superseded', updated_at = ? WHERE event_id = ? AND article_status = 'published'")
        .bind(now, eventId),
    );
  }
  for (const [index, assertion] of selected.entries()) {
    const disputed = conflicts.has(assertion.assertion_id);
    const role = disputed ? "contradicting" : blocked ? "needs_review" : material ? "pending_revision" : !existing && index === 0 ? "primary" : "corroborating";
    statements.push(database.prepare(`INSERT OR IGNORE INTO event_sources (
      event_id, raw_post_id, assertion_id, source_role, merge_confidence, added_at
    ) VALUES (?, ?, ?, ?, ?, ?)`).bind(eventId, row.raw_post_id, assertion.assertion_id, role, 1, now));
    if (blocked) {
      statements.push(
        database.prepare(`INSERT INTO assertion_status_history
          (history_id, assertion_id, previous_status, next_status, reason, processing_run_id, cause_observation_id, created_at)
          SELECT ?, assertion_id, assertion_status, 'needs_review', ?, ?, ?, ? FROM source_assertions
          WHERE assertion_id = ? AND assertion_status = 'active'`)
          .bind(crypto.randomUUID(), disputed ? "transfer_conflict" : "event_review", runId, row.observation_id, now, assertion.assertion_id),
        database.prepare("UPDATE source_assertions SET assertion_status = 'needs_review', updated_at = ? WHERE assertion_id = ? AND assertion_status = 'active'")
          .bind(now, assertion.assertion_id),
      );
    }
  }
  writes.push(...statements);
  return { eventId, existing, blocked, selected, material: Boolean(material), publish: !blocked && action === "publish" };
}

async function eventEvidence(database: D1Database, eventId: string, event: EventCandidateProposal, revisionId: string, selected: AssertionForArticle[]) {
  if (renderingBlocker(event)) return [];
  const approvedIds = new Set(selected.map(a => a.assertion_id));
  const rows = await database.prepare(`SELECT s.assertion_id,s.subject_text,s.predicate,s.object_text,s.modality,s.evidence_excerpt,s.source,
    ${citationOrigin} origin_json,v.caption_raw ${evidenceRelations} WHERE es.event_id=? AND ${eligibleEvidence} AND ${modelGrant}`)
    .bind(eventId).all<AssertionForArticle & { origin_json: string; caption_raw: string }>();
  const evidence = (rows.results ?? []).flatMap(({ caption_raw, origin_json, ...a }) => {
    const origin = JSON.parse(origin_json) as CitationOrigin;
    const { revision_id } = origin;
    if (revision_id === revisionId && !approvedIds.has(a.assertion_id)) return [];
    const claim = supportedClaim({ ...event, to_club: publicClub(event) }, a, caption_raw);
    return claim ? [{
      origin, facts: claim.facts, bidRound: claim.bidRound,
      draft: { ...a, evidence_excerpt: claim.excerpt, supported_claim: claim.text, current_input: revision_id === revisionId },
    }] : [];
  });
  const current = evidence.filter(a => a.draft.current_input);
  // A valid claim cannot stand in for a second, incompatible selected assertion.
  const renderedIds = new Set(current.map(a => a.draft.assertion_id));
  if (selected.some(a => !renderedIds.has(a.assertion_id))) return [];
  if (!compatibleBidDecisions(event, current)) return [];
  // Check specific relations against Events. The legacy "pending" label
  // describes only the outcome, so its progress still comes from the quote.
  const statuses = current.filter(a => a.draft.predicate.toLowerCase() !== "pending")
    .map(a => a.facts.transfer_status).filter(Boolean);
  if (event.transfer_status && statuses.length && !statuses.includes(event.transfer_status)) return [];
  const currentClaims = new Set(current.map(a => a.draft.supported_claim));
  return evidence.filter(a => currentClaims.has(a.draft.supported_claim));
}

function evidenceMismatch(outputField: NewsField) {
  return new AIProviderError("schema_invalid", false, { outputFailure: "evidence_mismatch", outputField });
}

type WriterRequest = { eventKey: string; ids: string[] };

// Check the complete writer input, including candidates that might not end
// up in U. No grant or lease owner is sent to a provider.
export async function authorizeModel(db: D1Database, row: PendingRevision, claim: Claim, writer?: WriterRequest) {
  const checks = [...taskGuards(db,row,claim),versionGuard(db,claim),evidenceGuard(db,claim)];
  if (writer) {
    const { eventKey, ids } = writer;
    if (!ids.length || new Set(ids).size !== ids.length) throw new Error("run_not_claimed");
    checks.push(requireSQL(db,`EXISTS (SELECT 1 FROM pipeline_leases task,
      json_each(json_extract(task.owner_token,'$.keys')) k
      JOIN news_events e ON e.event_key=json_extract(k.value,'$[0]')
        AND e.transfer_window IS json_extract(k.value,'$[1]')
      WHERE task.lease_name=? AND e.event_key=? AND e.merged_into_event_id IS NULL
        AND (SELECT COUNT(DISTINCT s.assertion_id) ${evidenceRelations}
          WHERE es.event_id=e.event_id AND ${eligibleEvidence} AND ${modelGrant}
          AND s.assertion_id IN (SELECT value FROM json_each(?)))=?)`,
      "news-task:"+claim.runId,eventKey,JSON.stringify(ids),ids.length));
  }
  await commit(db,checks);
}

async function planArticle(database: D1Database, writes: D1PreparedStatement[], row: Pick<PendingRevision,"only433"|"observation_id"|"revision_id"|"source_published_at"|"caption_raw">, previous: ExistingEvent | null, material: boolean, eventId: string, event: EventCandidateProposal, selected: AssertionForArticle[], provider: AIProvider,
  work: { correction: { approval?:string; revision:string; evidence:Awaited<ReturnType<typeof eventEvidence>> } }
    | { consumed: AIUsage; authorize: (request: WriterRequest) => Promise<void> }): Promise<void> {
  const correction = "correction" in work ? work.correction : undefined;
  const assertions = correction?.evidence ?? await eventEvidence(database, eventId, event, row.revision_id, selected);
  if (!assertions.length || (row.only433 && assertions.some(a => a.draft.source !== '433'))) throw new PublicationHold(event);
  const beforeSend = async () => {
    if ("authorize" in work) await work.authorize({
      eventKey: buildEventKey(event,row.source_published_at),
      ids: assertions.map(a=>a.draft.assertion_id),
    });
  };
  // Custom providers also need a guard on entry. Gemini checks again after
  // its asynchronous configuration lookup, immediately before fetch.
  await beforeSend();
  // Keep the validation snapshot independent of any mutations by a provider.
  const proposal = await provider.writeArticle({
    event: { ...event, assertion_indexes: [], event_proposition: assertions.map(a => a.draft.supported_claim).join("") },
    assertions: assertions.map(a => ({ ...a.draft })),
  }, beforeSend);
  if ("consumed" in work) addUsage(work.consumed, proposal.usage);
  if (unsafeNewsData(proposal.value)) throw new AIProviderError("schema_invalid", false);
  const ids = proposal.value.used_assertion_ids;
  const byId = new Map(assertions.map(({ draft, origin, facts }) => [draft.assertion_id, { ...draft, origin, facts }]));
  const used = ids.map(id => byId.get(id));
  if (!ids.length || ids.length > 30 || new Set(ids).size !== ids.length ||
    used.some(a => !a) || ((!previous || material) && !used.some(a => a?.current_input))) throw evidenceMismatch("used_assertion_ids");
  const claims = [...new Set(ids.map(id => byId.get(id)!.supported_claim))];
  const facts = citedFacts(event.category, ids.map(id => byId.get(id)!.facts));
  if (!facts) throw evidenceMismatch("used_assertion_ids");
  if (!claims.includes(proposal.value.title)) throw evidenceMismatch("title");
  if (proposal.value.summary !== claims.join("")) throw evidenceMismatch("summary");
  if (event.transfer_outcome && event.transfer_outcome !== facts.transfer_outcome) throw evidenceMismatch("transfer_outcome");
  if (event.bid_status && event.bid_status !== "none" && event.bid_status !== facts.bid_status) throw evidenceMismatch("bid_status");
  if (event.agreement_scope && event.agreement_scope !== "unknown" && event.agreement_scope !== facts.agreement_scope)
    throw evidenceMismatch("agreement_scope");
  const verified = { ...event, ...facts };
  const currentUsed = selected.filter(a => ids.includes(a.assertion_id));
  if (!correction && currentUsed.length && assessPublication(previous, verified, row.source_published_at, currentUsed, row.caption_raw ?? "").action !== "publish")
    throw evidenceMismatch("used_assertion_ids");
  const progress = retainedProgress(previous, verified);
  const retained = {
    bid: !facts.bid_status && previous?.bid_status ? previous.bid_status : undefined,
    scope: !facts.agreement_scope && previous?.agreement_scope ? previous.agreement_scope : undefined,
  };
  const bindings = new Map(ids.map((id, position) => {
    const text = byId.get(id)!.supported_claim;
    return [id, claimBinding(text, position, text === proposal.value.title, progress, retained)];
  }));
  const existing = await database.prepare(`SELECT a.article_id, a.article_status, a.published_at, a.current_revision_number,
    (SELECT article_revision_id FROM article_revisions WHERE article_id = a.article_id AND revision_number = a.current_revision_number) AS current_revision_id,
    (SELECT used_assertion_ids_json FROM article_revisions WHERE article_id = a.article_id AND revision_number = a.current_revision_number) AS current_used_assertion_ids_json
    FROM news_articles a WHERE a.event_id = ? LIMIT 1`).bind(eventId).first<ExistingArticle>();
  const evidenceKey = JSON.stringify([...proposal.value.used_assertion_ids].sort());
  if (existing?.article_status === "superseded" && !used.some(a => a?.current_input)) throw new AIProviderError("schema_invalid", false);
  if (existing?.article_status === "published" && existing.current_used_assertion_ids_json && !correction?.approval) {
    try {
      const currentKey = JSON.stringify((JSON.parse(existing.current_used_assertion_ids_json) as string[]).sort());
      if (currentKey === evidenceKey && !material) {
        const rows = await database.prepare(`SELECT ae.assertion_id,ae.supported_claim,r.title,r.summary FROM article_evidence ae
          JOIN article_revisions r ON r.article_revision_id=ae.article_revision_id WHERE r.article_revision_id=?`)
          .bind(existing.current_revision_id).all<{ assertion_id: string; supported_claim: string; title: string; summary: string }>();
        if (rows.results?.length === ids.length && rows.results.every(r => byId.has(r.assertion_id) &&
          r.title === proposal.value.title && r.summary === proposal.value.summary &&
          r.supported_claim === bindings.get(r.assertion_id))) return;
      }
    } catch {
      // A malformed legacy evidence list is replaced by a valid revision below.
    }
  }
  const articleId = existing?.article_id ?? crypto.randomUUID();
  const revisionNumber = (existing?.current_revision_number ?? 0) + 1;
  const revisionId = correction?.revision ?? crypto.randomUUID();
  const now = new Date().toISOString();
  const citations = ids.map(id => byId.get(id)!);
  const edition = {
    event_id: eventId, event_key: buildEventKey(event, row.source_published_at),
    transfer_window: event.category === "transfer" ? transferWindowFor(row.source_published_at) : null,
    article_id: articleId, article_revision_id: revisionId, revision_number: revisionNumber,
    published_at: existing?.published_at ?? now, updated_at: now, revision_published_at: now,
    category: event.category, person_text: event.players[0] ?? null, to_club_text: publicClub(event),
    competition_text: event.competitions[0] ?? null, primary_source: citations[0].source,
    title: proposal.value.title, summary: proposal.value.summary,
  };
  const snapshot = encodeSnapshot(edition, publicArticle(edition, facts, citations), citations);
  // Recheck after generation, inside the same D1 batch as the revision and public facts.
  // Every dependent write requires this fresh revision ID. A closed gate leaves no new version.
  const gate = `EXISTS (SELECT 1 FROM news_events e WHERE e.event_id = ? AND ${correction?.approval ? UNDISPUTED : PUBLIC_EVENT}
    AND (SELECT COUNT(DISTINCT s.assertion_id) ${evidenceRelations} WHERE es.event_id=e.event_id AND ${eligibleEvidence}
      AND ${citationOrigin} IN (SELECT value FROM json_each(?))) = ?
    AND e.event_key = ? AND e.transfer_window IS ?
    AND e.category = ? AND e.person_text IS ? AND e.to_club_text IS ? AND e.competition_text IS ?
    AND e.from_club_text IS NULL AND e.subcategory IS NULL
    AND e.last_source_published_at = ? AND NOT EXISTS (${PENDING_ARTICLE} AND (held.observation_id IS NOT ? OR held.assertion_status IS NOT 'active'
      OR held.assertion_id NOT IN (SELECT value FROM json_each(?)) OR ? = 0)))`;
  const guard = [
    eventId, JSON.stringify(citations.map(c => c.origin)), ids.length, edition.event_key, edition.transfer_window,
    edition.category, edition.person_text, edition.to_club_text, edition.competition_text,
    previous?.last_source_published_at ?? row.source_published_at, row.observation_id, evidenceKey, material ? 1 : 0,
  ];
  const installed = "EXISTS (SELECT 1 FROM article_revisions WHERE article_revision_id = ?)";
  const statements = [
    existing
      ? database.prepare(`UPDATE news_articles SET article_status='published', current_revision_number = ?, published_at = COALESCE(published_at, ?), updated_at = ?
          WHERE article_id = ? AND (article_status='published' OR (article_status='superseded' AND
            ${correction?.approval ? "1" : `EXISTS (SELECT 1 FROM event_sources old JOIN assertion_status_history h USING(assertion_id)
              JOIN raw_post_observations cause ON cause.observation_id=h.cause_observation_id
              WHERE old.event_id=news_articles.event_id AND h.next_status IN ('superseded','retracted')
                AND cause.raw_post_id=old.raw_post_id)`})) AND current_revision_number = ? AND published_at IS ? AND ${gate}`)
        .bind(revisionNumber, now, now, articleId, existing.current_revision_number, existing.published_at, ...guard)
      : database.prepare(`INSERT INTO news_articles (article_id, event_id, language, current_revision_number, article_status, published_at, created_at, updated_at)
        SELECT ?, ?, 'zh-Hant-TW', 1, 'published', ?, ?, ? WHERE ${gate}`).bind(articleId, eventId, now, now, now, ...guard),
    database.prepare(`INSERT INTO article_revisions (
      article_revision_id, article_id, revision_number, title, summary, body, article_status,
      used_assertion_ids_json, previous_revision_id, provider, model, prompt_version, schema_version,
      generated_at, published_at, public_snapshot_json
    ) SELECT ?, ?, ?, ?, ?, NULL, 'published', ?, ?, ?, ?, ?, ?, ?, ?, ?
      FROM news_articles WHERE article_id = ? AND current_revision_number = ? AND article_status = 'published' AND ${gate}`).bind(
      revisionId, articleId, revisionNumber, proposal.value.title, proposal.value.summary,
      evidenceKey, existing?.current_revision_id ?? null,
      provider.provider, provider.model, ARTICLE_PROMPT_VERSION, ARTICLE_SCHEMA_VERSION, now, now, snapshot,
      articleId, revisionNumber, ...guard,
    ),
    ...proposal.value.used_assertion_ids.map((assertionId) => database.prepare(`INSERT INTO article_evidence (
      article_revision_id, assertion_id, supported_claim
    ) SELECT ?, ?, ? WHERE ${installed}`).bind(revisionId, assertionId, bindings.get(assertionId)!, revisionId)),
    database.prepare(`UPDATE news_events SET last_source_published_at = ?, transfer_status = ?,
      bid_status = ?, agreement_scope = ?, transfer_outcome = ?, event_state = ?, official_basis = ?,
      transfer_fee_json = ?, contract_length = ?, event_proposition = ?,
      primary_source = ?,
      updated_at = ? WHERE event_id = ? AND ${installed}`).bind(
      row.source_published_at, progress, facts.bid_status ?? retained.bid ?? null,
      facts.agreement_scope ?? retained.scope ?? null, facts.transfer_outcome,
      facts.transfer_outcome === "completed" ? "confirmed" : "developing", event.official_basis,
      event.transfer_fee ? JSON.stringify(event.transfer_fee) : null, event.contract_length, event.event_proposition,
      edition.primary_source, now, eventId, revisionId,
    ),
    database.prepare(`UPDATE event_sources SET source_role = 'corroborating'
      WHERE event_id = ? AND source_role = 'pending_revision' AND assertion_id IN
      (SELECT assertion_id FROM source_assertions WHERE observation_id = ?) AND ${installed}`)
      .bind(eventId, row.observation_id, revisionId),
  ];
  writes.push(...statements,
    requireEvidence(database, `EXISTS (SELECT 1 FROM news_articles a JOIN article_revisions r
      ON r.article_id=a.article_id AND r.revision_number=a.current_revision_number
      WHERE r.article_revision_id=? AND a.event_id=? AND a.article_status='published'
      AND (SELECT count(*) FROM article_evidence WHERE article_revision_id=?)=?)`,
      revisionId, eventId, revisionId, ids.length));
  return;
}

async function stageRevision(database: D1Database, row: PendingRevision, proposal: ReturnType<typeof enforceAnalysisInvariants>, claim: Claim) {
  const writes: D1PreparedStatement[] = [];
  const drafts = [];
  // Check all candidates before the first draft, including split keys. Keep
  // disputed input for review under the normal task guards, without linking
  // any of its assertions to an event or modifying an existing publication.
  const bidHold = conflictingRevisionBid(proposal, row.caption_raw ?? "");
  let review = !!bidHold || proposal.decision === "needs_review";
  const events = bidHold ? [] : proposal.event_candidates;
  const keys = events.map(e => buildEventKey(e, row.source_published_at));
  if (new Set(keys).size !== keys.length) throw new AIProviderError("schema_invalid", false);
  const identities = events.map((e, i) => [keys[i],
    e.category === "transfer" ? transferWindowFor(row.source_published_at) : null]).sort();
  const fence = await stageFence(database, row, claim, JSON.stringify(identities));
  const assertions = await planAssertions(database, writes, row, claim.runId,
    bidHold ? { ...proposal, decision: "needs_review" } : proposal);
  for (const event of events) {
    const staged = await stageEvent(database, writes, row, event, assertions, claim.runId, proposal.decision === "needs_review");
    review ||= staged.blocked;
    if (staged.publish) drafts.push({ staged, event });
  }
  await commit(database, [...taskGuards(database, row, claim), ...fence.check,
    ...writes, fence.pin, ...taskGuards(database, row, claim)]);
  return { drafts, review, bidHold };
}

export async function sidecarDraftEvidence(database: D1Database, row: PendingRevision, proposal: ReturnType<typeof enforceAnalysisInvariants>, claim: Claim) {
  if (proposal.decision !== "keep" || !deterministicEligibility({ source: row.source, source_post_timestamp: row.source_published_at, caption: row.caption_raw ?? "" }).eligible) return [];
  const { drafts, bidHold } = await stageRevision(database, row, proposal, claim);
  if (bidHold) return [{ event_key: buildEventKey(bidHold, row.source_published_at), assertions: [] }];
  return Promise.all(drafts.map(async ({ event, staged }) => ({
    event_key: buildEventKey(event, row.source_published_at),
    assertions: (await eventEvidence(database, staged.eventId, event, row.revision_id, staged.selected)).map(a => a.draft),
  })));
}

export async function processRevision(database: D1Database, row: PendingRevision, provider: AIProvider, summary: ProcessingSummary, claim: Claim): Promise<void> {
  const input: RawPostAIInput = { source: row.source, source_post_timestamp: row.source_published_at, caption: row.caption_raw ?? "" };
  const eligibility = deterministicEligibility(input);
  summary.attempted += 1;
  if (unsafeNewsData(input)) {
    await markRun(database, row, claim, "needs_review", { errorClass: "unsafe_input" });
    summary.needsReview += 1;
    return;
  }
  if (!eligibility.eligible) {
    await markRun(database, row, claim, "succeeded", { processed: true });
    summary.rejected += 1;
    return;
  }
  const consumed: AIUsage = { inputTokens: null, outputTokens: null };
  try {
    const beforeSend = () => authorizeModel(database,row,claim);
    await beforeSend();
    const analyzed = await provider.analyzeRawPost(input,beforeSend);
    addUsage(consumed, analyzed.usage);
    const proposal = enforceAnalysisInvariants(input, analyzed.value);
    if (proposal.decision === "reject") {
      await markRun(database, row, claim, "succeeded", { ...analyzed.usage, processed: true });
      summary.rejected += 1;
      return;
    }
    const { drafts, review, bidHold } = await stageRevision(database, row, proposal, claim);
    if (bidHold) throw new PublicationHold(bidHold);
    const editions: D1PreparedStatement[] = [];
    // Stage every affected event before a provider failure can interrupt writing.
    for (const { staged, event } of drafts) {
      await planArticle(database, editions, row, staged.existing, staged.material, staged.eventId, event, staged.selected, provider,
        { consumed, authorize: request => authorizeModel(database,row,claim,request) });
    }
    const status = review || proposal.event_candidates.length === 0 ? "needs_review" : "succeeded";
    await markRun(database, row, claim, status, {
      processed: true, editions,
      ...consumed,
    });
    if (status === "needs_review") summary.needsReview += 1;
    else summary.succeeded += 1;
  } catch (error) {
    if (staleWrite(error)) throw error;
    if (error instanceof AIProviderError) addUsage(consumed, error.usage);
    if (error instanceof BatchInterrupted || (error instanceof AIProviderError && error.retryable)) {
      await markRun(database, row, claim, "retryable", { ...consumed, errorClass: error instanceof AIProviderError ? error.persistedClass() : "batch_interrupted", retryCount: claim.retryCount + 1 });
      summary.retryable += 1;
      return;
    }
    await markRun(database, row, claim, "needs_review", {
      ...consumed, errorClass: error instanceof PublicationHold ? "publication_hold:" + error.field :
        error instanceof AIProviderError ? error.persistedClass() : "pipeline_error",
      retryCount: claim.retryCount,
    });
    summary.needsReview += 1;
  }
}

export type SidecarPreparedTask = PendingRevision & { run_id: string; generation: string; retry_count: number };

export async function prepareSidecarTasks(options: {
  lease: Lease;
  database: D1Database;
  provider: Pick<AIProvider, "provider" | "model">;
  limit?: number;
  protocol?: NewsProtocol;
}): Promise<{ tasks: SidecarPreparedTask[]; rejected: number }> {
  const protocol = options.protocol ?? NEWS_DUAL_PROTOCOL;
  const singleSource = protocol === NEWS_SINGLE_SOURCE_PROTOCOL;
  const limit = Math.max(1, Math.min(options.limit ?? 1, 3));
  await resumeCorrections(options.database, singleSource ? "433" : undefined);
  const tasks: SidecarPreparedTask[] = [];
  let rejected = 0;
  for (const row of await pendingRows(options.database, limit, singleSource)) {
    row.only433 = singleSource;
    const claim = await claimProcessingRun(options.database, row, options.provider, options.lease);
    if (!claim) continue;
    const input: RawPostAIInput = { source: row.source, source_post_timestamp: row.source_published_at, caption: row.caption_raw ?? "" };
    if (unsafeNewsData(input)) {
      await markRun(options.database, row, claim, "needs_review", { errorClass: "unsafe_input" });
      continue;
    }
    if (!deterministicEligibility(input).eligible) {
      await markRun(options.database, row, claim, "succeeded", { processed: true });
      rejected += 1;
      continue;
    }
    tasks.push({ ...row, generation: claim.generation, run_id: claim.runId, retry_count: claim.retryCount });
  }
  return { tasks, rejected };
}

export async function processPendingNews(options: { only433?: boolean; limit?: number; provider?: AIProvider; database?: D1Database } = {}): Promise<ProcessingSummary> {
  const database = options.database ?? await getD1();
  const provider = options.provider ?? new GeminiProvider();
  const limit = Math.max(1, Math.min(options.limit ?? 8, 25));
  const leaseName = "news-pipeline-v1";
  const owner = await acquireLease(database, leaseName);
  const summary: ProcessingSummary = { attempted: 0, succeeded: 0, retryable: 0, needsReview: 0, rejected: 0 };
  if (!owner) return summary;
  const startedAt = new Date().toISOString();
  try {
    const lease = { name: leaseName, owner };
    if (!options.only433) await resumeCorrections(database);
    for (const row of await pendingRows(database, limit, options.only433)) {
      row.only433 = options.only433;
      const claim = await claimProcessingRun(database, row, provider, lease);
      if (!claim) continue;
      try {
        await processRevision(database, row, provider, summary, claim);
      } catch (error) {
        if (!staleWrite(error)) throw error;
        // A successor may already own the run. Never mark it from this attempt.
      }
    }
    const successAt = new Date().toISOString();
    await leasedWrite(database, lease, [database.prepare(`INSERT INTO pipeline_health (
      pipeline_name, last_attempt_at, last_success_at, last_error_class, consecutive_failures,
      pending_backlog, retryable_failures, needs_review_count, updated_at
    ) VALUES ('news-v1', ?, ?, NULL, 0, 0, ?, ?, ?)
    ON CONFLICT(pipeline_name) DO UPDATE SET last_attempt_at = excluded.last_attempt_at,
      last_success_at = excluded.last_success_at, last_error_class = NULL, consecutive_failures = 0,
      retryable_failures = excluded.retryable_failures, needs_review_count = excluded.needs_review_count,
      updated_at = excluded.updated_at`).bind(startedAt, successAt, summary.retryable, summary.needsReview, successAt)]).catch(error => {
      if (!staleWrite(error)) throw error;
    });
    return summary;
  } finally {
    await releaseLease(database, leaseName, owner);
  }
}

export async function mergeNewsEvents(options: {
  sourceEventId: string;
  targetEventId: string;
  reason: string;
  confidence: number;
  processingRunId?: string;
  database?: D1Database;
}): Promise<void> {
  if (options.sourceEventId === options.targetEventId || options.confidence < 0 || options.confidence > 1) throw new Error("invalid_merge");
  const database = options.database ?? await getD1();
  // This standalone maintenance operation is not a task completion API.
  // A reusable processing run ID cannot authorize a pipeline write here.
  if (options.processingRunId !== undefined) throw new Error("run_not_claimed");
  const source = await database.prepare("SELECT * FROM news_events WHERE event_id = ? AND merged_into_event_id IS NULL").bind(options.sourceEventId).first<Record<string, unknown>>();
  const target = await database.prepare("SELECT event_id FROM news_events WHERE event_id = ? AND merged_into_event_id IS NULL").bind(options.targetEventId).first();
  if (!source || !target) throw new Error("event_not_mergeable");
  const now = new Date().toISOString();
  await commit(database, [
    requireSQL(database, `(SELECT count(*) FROM news_events WHERE event_id IN (?,?) AND merged_into_event_id IS NULL)=2`,
      options.sourceEventId, options.targetEventId),
    database.prepare("UPDATE news_events SET merged_into_event_id = ?, updated_at = ? WHERE event_id = ? AND merged_into_event_id IS NULL").bind(options.targetEventId, now, options.sourceEventId),
    database.prepare(`INSERT INTO event_merge_history (
      merge_id, source_event_id, target_event_id, merge_reason, merge_confidence, automated,
      pipeline_version, processing_run_id, prior_state_json, created_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`).bind(
      crypto.randomUUID(), options.sourceEventId, options.targetEventId, options.reason.slice(0, 300),
      options.confidence, NEWS_PIPELINE_VERSION, null, JSON.stringify(source), now,
    ),
  ]);
}

// Discover interrupted withdrawals from durable rows. Do not replay an
// older edition while replacement content is still under analysis.
async function resumeCorrections(db:D1Database, source?: "433") {
  const rows=await db.prepare(`SELECT e.event_id FROM news_articles a JOIN news_events e USING(event_id)
    WHERE a.article_status='superseded' AND ${PUBLIC_EVENT} AND NOT EXISTS (${PENDING_ARTICLE})
      AND EXISTS (SELECT 1 ${evidenceRelations} WHERE es.event_id=e.event_id AND ${eligibleEvidence})
      AND EXISTS (SELECT 1 FROM event_sources old JOIN assertion_status_history h USING(assertion_id)
        JOIN raw_post_observations o ON o.observation_id=h.cause_observation_id
        WHERE old.event_id=e.event_id AND o.kind IN ('withdrawn','unavailable','revoked'))
      AND NOT EXISTS (SELECT 1 FROM event_sources linked JOIN raw_posts p USING(raw_post_id)
        WHERE linked.event_id=e.event_id AND p.processed=0 AND p.unavailable_at IS NULL)
      ${source ? `AND NOT EXISTS (SELECT 1 FROM event_sources foreign_link JOIN raw_posts foreign_post USING(raw_post_id)
        WHERE foreign_link.event_id=e.event_id AND foreign_post.source<>?)` : ""}
    ORDER BY a.updated_at,e.event_id LIMIT 3`).bind(...(source ? [source] : [])).all<{event_id:string}>();
  for (const {event_id} of rows.results ?? []) {
    try { await recheckEdition(db,event_id); }
    catch (error) {
      if (!staleWrite(error) && !(error instanceof SyntaxError) && !(error instanceof AIProviderError)
          && !(error instanceof Error && ["evidence_changed","review_required"].includes(error.message))) throw error;
    }
  }
}

// A correction owns no raw-post run. Pin all event links and the installed
// edition, including the reason and observation that invalidated prior U.
const reviewSQL = `SELECT e.*,a.article_status,a.current_revision_number,r.article_revision_id,
  r.title,r.summary,r.public_snapshot_json,r.used_assertion_ids_json,
  (SELECT json_group_array(json_array(h.history_id,h.cause_observation_id,h.next_status) ORDER BY h.history_id)
    FROM assertion_status_history h JOIN event_sources es USING(assertion_id) WHERE es.event_id=e.event_id) causes,
  ${versions("json_array(json_array(subject.event_key,subject.transfer_window))")} vector,
  ${evidenceState("json_array(json_array(subject.event_key,subject.transfer_window))")} statuses,
  (${PUBLIC_EVENT}) publishable FROM news_events e JOIN news_events subject USING(event_id) JOIN news_articles a USING(event_id)
  JOIN article_revisions r ON r.article_id=a.article_id AND r.revision_number=a.current_revision_number
  WHERE e.event_id=? AND e.merged_into_event_id IS NULL AND NOT EXISTS (${PENDING_ARTICLE})`;

type Review = ExistingEvent & {
  event_key:string; transfer_window:string|null; category:EventCandidateProposal["category"];
  article_status:string; review_state:string; person_text:string|null; competition_text:string|null;
  to_club_text:string|null; title:string; summary:string; public_snapshot_json:string;
  article_revision_id:string; used_assertion_ids_json:string; causes:string; vector:string; statuses:string;
};

export async function reviewTarget(db:D1Database,eventId:string) {
  const row=await db.prepare(reviewSQL).bind(eventId).first<Review>();
  if (!row || JSON.parse(row.vector).length!==1 || !JSON.parse(row.statuses).length) throw new Error("review_required");
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(row)));
  return {row,version:Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("")};
}

type Decision = { authority:Lease; version:string; action:"approve"|"deny"; title?:string; operation:string };

// Internal only. A trusted caller must supply the version actually reviewed.
// Rechecks without an administrator may only reproduce all verified claims.
export async function recheckEdition(db:D1Database,eventId:string,decision?:Decision) {
  const name="news-recheck:"+eventId;
  const owner=await acquireLease(db,name);
  if (!owner) throw new Error("run_not_claimed");
  try {
    const {row:e,version}=await reviewTarget(db,eventId);
    if (decision && (decision.authority.name!=="news-admin" || decision.version!==version ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(decision.operation))) throw new Error("control_denied");
    if (decision && !["approve","deny"].includes(decision.action)) throw new Error("control_denied");
    if (!decision && (!e.publishable || e.article_status!=="superseded")) return false;
    const guards=()=>[leaseGuard(db,{name,owner}),...(decision?[leaseGuard(db,decision.authority)]:[])];
    const writes=[...guards(),requireSQL(db,`EXISTS (SELECT 1 FROM (${reviewSQL}) target WHERE
      target.vector=? AND target.statuses=? AND target.causes=? AND target.public_snapshot_json IS ?
      AND target.title=? AND target.summary=? AND target.used_assertion_ids_json=? AND target.article_revision_id=?)`,
      eventId,e.vector,e.statuses,e.causes,e.public_snapshot_json,e.title,e.summary,e.used_assertion_ids_json,e.article_revision_id)];
    const audit=decision?"decision-"+decision.operation:null;
    // Store a one-way fingerprint of the reviewer grant generation and
    // the reviewed vector, never the credential or the raw-post text.
    const actor=decision?Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
      new TextEncoder().encode(decision.authority.principal?.owner ?? decision.authority.owner))),n=>n.toString(16).padStart(2,"0")).join(""):null;
    const auditReason=(revision:string)=>JSON.stringify({decision:decision?.action,eventId,revision,actor,version});
    if (audit) writes.push(requireSQL(db,"NOT EXISTS (SELECT 1 FROM assertion_status_history WHERE history_id=?)",audit));
    if (decision?.action==="deny") {
      await commit(db,[...writes,db.prepare(`INSERT INTO assertion_status_history
        (history_id,assertion_id,previous_status,next_status,reason,cause_observation_id,created_at)
        SELECT ?,s.assertion_id,s.assertion_status,s.assertion_status,?,s.observation_id,${sqlNow}
        FROM event_sources es JOIN source_assertions s USING(assertion_id) WHERE es.event_id=? ORDER BY s.assertion_id LIMIT 1`)
        .bind(audit,auditReason(e.article_revision_id),eventId),
        requireSQL(db,"EXISTS (SELECT 1 FROM assertion_status_history WHERE history_id=?)",audit),
        db.prepare("UPDATE news_events SET review_state='denied:'||? WHERE event_id=?").bind(audit,eventId),
        db.prepare("UPDATE news_articles SET article_status='superseded' WHERE event_id=?").bind(eventId),...guards()]);
      return true;
    }
    const snapshot=JSON.parse(e.public_snapshot_json);
    if (snapshot?.format_version!==2 || snapshot.event_id!==eventId || snapshot.article_revision_id!==e.article_revision_id ||
        snapshot.article.title!==e.title || snapshot.article.summary!==e.summary || !snapshot.evidence?.length) return false;
    const identity = {category:e.category,players:e.person_text?[e.person_text]:[],clubs:e.to_club_text?[e.to_club_text]:[],
      competitions:e.competition_text?[e.competition_text]:[],to_club:e.to_club_text};
    const needed=[...new Set<string>(snapshot.evidence.map((a:{supported_claim:string})=>a.supported_claim))];
    if (needed.join("")!==e.summary || !needed.includes(e.title)) return false;
    const rows=await db.prepare(`SELECT s.assertion_id,s.subject_text,s.predicate,s.object_text,s.modality,s.evidence_excerpt,s.source,
      ${citationOrigin} origin_json,v.caption_raw ${evidenceRelations}
      WHERE es.event_id=? AND ${eligibleEvidence} ORDER BY es.added_at,s.assertion_id`).bind(eventId)
      .all<AssertionForArticle & {origin_json:string;caption_raw:string}>();
    const available=(rows.results??[]).flatMap(({caption_raw,origin_json,...a})=>{
      const claim=supportedClaim(identity,a,caption_raw);
      if (!claim || !needed.includes(claim.text)) return [];
      return [{origin:JSON.parse(origin_json) as CitationOrigin,facts:claim.facts,bidRound:claim.bidRound,draft:{...a,
        evidence_excerpt:claim.excerpt,supported_claim:claim.text,current_input:true}}];
    });
    const prior=new Set<string>(JSON.parse(e.used_assertion_ids_json));
    const evidence=needed.flatMap(text=>{
      const candidates=available.filter(a=>a.draft.supported_claim===text);
      const retained=candidates.filter(a=>prior.has(a.draft.assertion_id));
      return retained.length?retained:candidates.slice(0,1);
    });
    if (!evidence.length || needed.some(t=>!evidence.some(a=>a.draft.supported_claim===t))) return false;
    const facts=citedFacts(e.category,evidence.map(a=>a.facts));
    if (!facts || facts.transfer_outcome!==e.transfer_outcome) return false;
    const event:EventCandidateProposal={...identity,...facts,from_club:null,subcategory:null,official_basis:null,
      transfer_fee:null,contract_length:null,event_proposition:needed.join(""),assertion_indexes:[]};
    const first=evidence[0];
    const revision=crypto.randomUUID();
    const title=decision?.title ?? e.title;
    if (!needed.includes(title)) throw new Error("unsupported_correction");
    const ids=evidence.map(a=>a.draft.assertion_id);
    if (e.article_status==="published" && title===e.title && ids.length===prior.size && ids.every(id=>prior.has(id))
      && (e.publishable || e.review_state.startsWith("reviewed:"))) return false;
    const approval=audit ?? undefined;
    if (approval) {
      // Only an explicit decision on this exact vector can retire disputes.
      // A live opposing claim must first be independently resolved.
      writes.push(db.prepare(`UPDATE event_sources SET source_role='resolved_review' WHERE event_id=?
        AND source_role IN ('contradicting','needs_review') AND assertion_id IN
        (SELECT assertion_id FROM source_assertions WHERE assertion_status IN ('superseded','retracted','contradicted'))`).bind(eventId));
    }
    const row={revision_id:first.origin.revision_id,observation_id:first.origin.observation_id,
      source_published_at:e.last_source_published_at,caption_raw:null};
    await planArticle(db,writes,row,e,false,eventId,event,[],{
      provider:"local",model:"controlled-recheck",analyzeRawPost:async()=>{throw new Error("invalid_operation");},
      writeArticle:async()=>({value:{title,summary:needed.join(""),used_assertion_ids:ids},usage:{inputTokens:null,outputTokens:null}}),
    },{correction:{revision,approval,evidence}});
    if (approval) writes.push(db.prepare(`INSERT INTO assertion_status_history
      (history_id,assertion_id,previous_status,next_status,reason,cause_observation_id,created_at)
      VALUES (?,?,'active','active',?,?,${sqlNow})`).bind(approval,ids[0],auditReason(revision),first.origin.observation_id),
      db.prepare("UPDATE news_events SET review_state='reviewed:'||? WHERE event_id=?").bind(approval,eventId),
      requireSQL(db,"EXISTS (SELECT 1 FROM assertion_status_history WHERE history_id=?)",approval));
    await commit(db,[...writes,...guards()]);
    return true;
  } finally { await releaseLease(db,name,owner); }
}

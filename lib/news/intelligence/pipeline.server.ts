import "server-only";
import { liveExpiry, sqlNow } from "../observation-sql";
import {
  clearIntelGeminiPause,
  getSharedGeminiQuotaStatus,
  INTEL_PAUSE_LEASE,
  reserveSharedIntelGeminiSlot,
  setIntelGeminiPause,
  type SharedGeminiQuotaStatus,
} from "../gemini-quota.server";
import type { Lease } from "../write-fence.server";
import {
  aggregateNewsIntelligence,
  computeSummarySourceFingerprint,
  enforceConservativeStageLabel,
  evaluatePublicContentQuality,
  normalizeTimelineForCategory,
} from "./engine";
import {
  extractCrossSourceClusterSignature,
  rankTopicsByHotness,
} from "./hotness";
import { NewsProviderRouter } from "./providers";
import {
  DEFAULT_SOURCE_REGISTRY,
  isAllowedSourceUrl,
  isProhibitedSource,
  NewsSourceRegistry,
  normalizeSourceId,
  validateSourceAuthorization,
} from "./registry";
import { normalizeTaiwanEntities } from "./taiwan-terms";
import {
  extractValidAiSummaryFromSnapshot,
  isNewsAiSummarizerEnabled,
  resolveMaxSummariesPerIngest,
  summarizeNewsEventWithGemini,
  validateSummarizerConfig,
  type SummarizerErrorCode,
} from "../summarizer.server";
import type {
  AggregatedNewsEvent,
  AiNewsSummary,
  NewsProviderKind,
  ProviderExecutionContext,
  ProviderFetchRequest,
  RawNewsClaim,
  RawNewsObservation,
  SourceRegistryEntry,
} from "./types";

export const INTEL_ARTICLE_SCHEMA_VERSION = "news-intel-v1";
export { INTEL_PAUSE_LEASE };

type SourceRegistryRow = {
  source_id: string;
  display_name: string;
  display_name_zh: string;
  provider_kind: NewsProviderKind;
  reliability_tier: SourceRegistryEntry["reliabilityTier"];
  authorization_scope: SourceRegistryEntry["authorizationScope"];
  grant_ref: string | null;
  expires_at: string | null;
  enabled: number;
  status: SourceRegistryEntry["status"];
  prohibited: number;
  allowed_domains_json: string;
  is_syndication_risk: number;
  notes_zh: string;
  revoked_at: string | null;
  revoked_reason: string | null;
  updated_at: string;
};

type IntelObservationRow = {
  observation_id: string;
  event_id: string | null;
  event_topic_key: string;
  source_id: string;
  provider_kind: NewsProviderKind;
  canonical_url: string;
  content_hash: string;
  published_at: string;
  observed_at: string;
  headline: string;
  excerpt: string;
  language: RawNewsObservation["language"];
  category: RawNewsObservation["category"];
  players_json: string;
  clubs_json: string;
  competitions_json: string;
  origin_source_id: string | null;
  cited_primary_url: string | null;
  cited_reporter: string | null;
  repost_of_observation_id: string | null;
  origin_unverified: number;
  grant_ref: string | null;
  claim_json: string;
  revision_number: number;
  withdrawn_at: string | null;
  revoked_at: string | null;
};

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToRegistryEntry(row: SourceRegistryRow): SourceRegistryEntry {
  return {
    sourceId: row.source_id,
    displayName: row.display_name,
    displayNameZh: row.display_name_zh,
    providerKind: row.provider_kind,
    reliabilityTier: row.reliability_tier,
    authorizationScope: row.authorization_scope,
    grantRef: row.grant_ref,
    expiresAt: row.expires_at,
    enabled: Boolean(row.enabled) && !Boolean(row.prohibited),
    status: row.prohibited ? "prohibited" : row.status,
    prohibited: Boolean(row.prohibited) || isProhibitedSource(row.source_id),
    allowedDomains: safeJsonParse<string[]>(row.allowed_domains_json, []),
    isSyndicationRisk: Boolean(row.is_syndication_risk),
    notesZh: row.notes_zh,
  };
}

function rowToObservation(row: IntelObservationRow): RawNewsObservation {
  return {
    observationId: row.observation_id,
    sourceId: row.source_id,
    providerKind: row.provider_kind,
    canonicalUrl: row.canonical_url,
    publishedAt: row.published_at,
    observedAt: row.observed_at,
    headline: row.headline,
    excerpt: row.excerpt,
    language: row.language,
    category: row.category,
    eventTopicKey: row.event_topic_key,
    players: safeJsonParse<string[]>(row.players_json, []),
    clubs: safeJsonParse<string[]>(row.clubs_json, []),
    competitions: safeJsonParse<string[]>(row.competitions_json, []),
    originSourceId: row.origin_source_id,
    citedPrimaryUrl: row.cited_primary_url,
    citedReporter: row.cited_reporter,
    repostOfObservationId: row.repost_of_observation_id,
    originUnverified: Boolean(row.origin_unverified),
    grantRef: row.grant_ref,
    revoked: Boolean(row.revoked_at),
    unavailable: Boolean(row.withdrawn_at),
    claim: safeJsonParse<RawNewsClaim>(row.claim_json, {
      stance: "report",
      stage: "rumour",
    }),
  };
}

function normalizeTopicKey(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Ensures all default candidate sources exist in D1 `news_source_registry`.
 * Never overwrites operator-configured grants, revocations, or status rows.
 */
export async function ensureSourceRegistrySeeded(
  db: D1Database,
): Promise<void> {
  const stmts = DEFAULT_SOURCE_REGISTRY.map((entry) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO news_source_registry (
          source_id, display_name, display_name_zh, provider_kind, reliability_tier,
          authorization_scope, grant_ref, expires_at, enabled, status, prohibited,
          allowed_domains_json, is_syndication_risk, notes_zh
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        entry.sourceId,
        entry.displayName,
        entry.displayNameZh,
        entry.providerKind,
        entry.reliabilityTier,
        entry.authorizationScope,
        entry.grantRef,
        entry.expiresAt,
        0, // always disabled by default
        entry.prohibited ? "prohibited" : entry.status,
        entry.prohibited ? 1 : 0,
        JSON.stringify(entry.allowedDomains),
        entry.isSyndicationRisk ? 1 : 0,
        entry.notesZh,
      ),
  );
  await db.batch(stmts);
}

export async function listPersistedSources(
  db: D1Database,
): Promise<Array<SourceRegistryEntry & { revokedAt: string | null; revokedReason: string | null; updatedAt: string }>> {
  await ensureSourceRegistrySeeded(db);
  const res = await db
    .prepare("SELECT * FROM news_source_registry ORDER BY prohibited ASC, source_id ASC")
    .all<SourceRegistryRow>();
  return (res.results ?? []).map((row) => ({
    ...rowToRegistryEntry(row),
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason,
    updatedAt: row.updated_at,
  }));
}

export async function loadSourceRegistryFromD1(
  db: D1Database,
): Promise<NewsSourceRegistry> {
  const rows = await listPersistedSources(db);
  return new NewsSourceRegistry(rows);
}

/**
 * Persists an operator-authorized source grant or candidate registration in D1.
 * Unconditionally refuses Fabrizio Romano / prohibited sources.
 */
export async function upsertSourceRegistryEntry(
  db: D1Database,
  entry: SourceRegistryEntry,
  nowMs: number = Date.now(),
): Promise<SourceRegistryEntry> {
  await ensureSourceRegistrySeeded(db);
  const id = normalizeSourceId(entry.sourceId);
  if (isProhibitedSource(id) || entry.prohibited) {
    throw new Error("source_prohibited");
  }
  const nowIso = new Date(nowMs).toISOString();
  await db
    .prepare(
      `INSERT INTO news_source_registry (
        source_id, display_name, display_name_zh, provider_kind, reliability_tier,
        authorization_scope, grant_ref, expires_at, enabled, status, prohibited,
        allowed_domains_json, is_syndication_risk, notes_zh, revoked_at, revoked_reason, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, NULL, ?)
      ON CONFLICT(source_id) DO UPDATE SET
        display_name = excluded.display_name,
        display_name_zh = excluded.display_name_zh,
        provider_kind = excluded.provider_kind,
        reliability_tier = excluded.reliability_tier,
        authorization_scope = excluded.authorization_scope,
        grant_ref = excluded.grant_ref,
        expires_at = excluded.expires_at,
        enabled = excluded.enabled,
        status = excluded.status,
        allowed_domains_json = excluded.allowed_domains_json,
        is_syndication_risk = excluded.is_syndication_risk,
        notes_zh = excluded.notes_zh,
        revoked_at = CASE WHEN excluded.status = 'active' THEN NULL ELSE news_source_registry.revoked_at END,
        revoked_reason = CASE WHEN excluded.status = 'active' THEN NULL ELSE news_source_registry.revoked_reason END,
        updated_at = excluded.updated_at
      WHERE news_source_registry.prohibited = 0`,
    )
    .bind(
      id,
      entry.displayName,
      entry.displayNameZh,
      entry.providerKind,
      entry.reliabilityTier,
      entry.authorizationScope,
      entry.grantRef,
      entry.expiresAt,
      entry.enabled ? 1 : 0,
      entry.status,
      JSON.stringify(entry.allowedDomains),
      entry.isSyndicationRisk ? 1 : 0,
      entry.notesZh,
      nowIso,
    )
    .run();

  const updated = await db
    .prepare("SELECT * FROM news_source_registry WHERE source_id = ? LIMIT 1")
    .bind(id)
    .first<SourceRegistryRow>();
  if (!updated) throw new Error("source_upsert_failed");
  return rowToRegistryEntry(updated);
}

/**
 * Immediately revokes a source in D1, marks its persisted observations revoked,
 * and recalculates all affected news events & public articles.
 */
export async function revokePersistedSource(
  db: D1Database,
  sourceId: string,
  reasonZh: string,
  nowMs: number = Date.now(),
): Promise<{ revoked: boolean; recalculatedTopics: string[] }> {
  await ensureSourceRegistrySeeded(db);
  const id = normalizeSourceId(sourceId);
  const nowIso = new Date(nowMs).toISOString();

  const existing = await db
    .prepare("SELECT source_id, prohibited FROM news_source_registry WHERE source_id = ? LIMIT 1")
    .bind(id)
    .first<{ source_id: string; prohibited: number }>();
  if (!existing) return { revoked: false, recalculatedTopics: [] };

  const topicsRes = await db
    .prepare("SELECT DISTINCT event_topic_key FROM news_intel_observations WHERE source_id = ?")
    .bind(id)
    .all<{ event_topic_key: string }>();
  const affectedTopics = (topicsRes.results ?? []).map((r) => r.event_topic_key);

  await db.batch([
    db
      .prepare(
        `UPDATE news_source_registry
         SET enabled = 0,
             status = CASE WHEN prohibited = 1 THEN 'prohibited' ELSE 'revoked' END,
             authorization_scope = 'none',
             grant_ref = NULL,
             expires_at = NULL,
             revoked_at = ?,
             revoked_reason = ?,
             updated_at = ?
         WHERE source_id = ?`,
      )
      .bind(nowIso, reasonZh, nowIso, id),
    db
      .prepare(
        `UPDATE news_intel_observations
         SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
         WHERE source_id = ?`,
      )
      .bind(nowIso, nowIso, id),
  ]);

  for (const topic of affectedTopics) {
    await recomputeTopicIntelligence(db, topic, nowMs);
  }
  return { revoked: true, recalculatedTopics: affectedTopics };
}

export type IntelGeminiQuotaStatus = SharedGeminiQuotaStatus;

export async function getIntelGeminiQuotaStatus(
  db: D1Database,
  env?: Record<string, string | undefined>,
  nowMs: number = Date.now(),
): Promise<IntelGeminiQuotaStatus> {
  return getSharedGeminiQuotaStatus(db, env, nowMs);
}

export async function pauseIntelGemini(
  db: D1Database,
  reason: string,
  nowMs: number = Date.now(),
): Promise<void> {
  return setIntelGeminiPause(db, reason, nowMs);
}

export async function resumeIntelGemini(db: D1Database): Promise<boolean> {
  return clearIntelGeminiPause(db);
}

/**
 * Reserves one shared Gemini quota unit in D1 `pipeline_leases` before AI search/synthesis.
 * Shares Pacific-day daily cap, 60s RPM cap, and pause leases with legacy `rel-433`.
 */
export async function reserveIntelGeminiQuota(
  db: D1Database,
  env?: Record<string, string | undefined>,
  nowMs: number = Date.now(),
): Promise<{ ok: true; leaseName: string; remaining: number } | { ok: false; reason: string }> {
  return reserveSharedIntelGeminiSlot(db, env, nowMs);
}

async function computeEventEvidenceHash(
  event: AggregatedNewsEvent,
  activeRows: readonly IntelObservationRow[],
): Promise<string> {
  const canonical = JSON.stringify({
    topic: event.eventTopicKey,
    grade: event.credibility.grade,
    independentSourceCount: event.credibility.independentSourceCount,
    hasContradiction: event.credibility.hasContradiction,
    decision: event.publicationGate.decision,
    observations: activeRows
      .map((r) => ({
        id: r.observation_id,
        rev: r.revision_number,
        hash: r.content_hash,
        source: r.source_id,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  });
  return sha256Hex(canonical);
}

export type TopicSummaryOutcome =
  | "summarized"
  | "skipped_already_summarized"
  | "pending_summary"
  | "failed"
  | "none";

export type RecomputeTopicOptions = {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  retry5xxDelayMs?: number;
  summarizerBudget?: {
    remaining: number;
    quotaHalted: boolean;
  };
};

/**
 * Recalculates an event's multi-source intelligence strictly from live D1
 * observations & live D1 source grants, optionally summarizes eligible events
 * into Taiwan zh-TW via controlled Gemini API, enforces the fail-closed
 * anti-gibberish quality gate, and synchronizes the SINGLE unified
 * `news_events` + `news_event_intelligence` + `news_articles` + `article_revisions`
 * tables (no parallel publishing system!).
 */
export async function recomputeTopicIntelligence(
  db: D1Database,
  rawTopicKey: string,
  nowMs: number = Date.now(),
  options: RecomputeTopicOptions = {},
): Promise<{
  eventId: string | null;
  articleId: string | null;
  event: AggregatedNewsEvent | null;
  articleStatus: "published" | "draft" | "withdrawn" | "none";
  evidenceHash: string | null;
  summaryOutcome: TopicSummaryOutcome;
  summaryErrorCode: SummarizerErrorCode | null;
}> {
  const topicKey = normalizeTopicKey(rawTopicKey);
  const nowIso = new Date(nowMs).toISOString();
  const registry = await loadSourceRegistryFromD1(db);

  const obsRes = await db
    .prepare(
      `SELECT * FROM news_intel_observations
       WHERE event_topic_key = ?
         AND withdrawn_at IS NULL
         AND revoked_at IS NULL
       ORDER BY published_at ASC, observation_id ASC`,
    )
    .bind(topicKey)
    .all<IntelObservationRow>();
  const rows = obsRes.results ?? [];
  const observations = rows.map(rowToObservation);

  const existingIntel = await db
    .prepare(
      `SELECT ei.event_id, ei.evidence_hash, e.review_state, a.article_id,
              a.article_status, a.current_revision_number, a.published_at,
              r.public_snapshot_json
       FROM news_event_intelligence ei
       JOIN news_events e ON e.event_id = ei.event_id
       LEFT JOIN news_articles a ON a.event_id = ei.event_id
       LEFT JOIN article_revisions r
         ON r.article_id = a.article_id
        AND r.revision_number = a.current_revision_number
       WHERE ei.event_topic_key = ? LIMIT 1`,
    )
    .bind(topicKey)
    .first<{
      event_id: string;
      evidence_hash: string;
      review_state: string;
      article_id: string | null;
      article_status: string | null;
      current_revision_number: number | null;
      published_at: string | null;
      public_snapshot_json: string | null;
    }>();

  const { events } = aggregateNewsIntelligence(observations, registry, nowMs);
  const aggregated = events[0] ?? null;

  // No valid/authorized observations remain -> withdraw existing article & mark blocked
  if (!aggregated) {
    if (!existingIntel) {
      return {
        eventId: null,
        articleId: null,
        event: null,
        articleStatus: "none",
        evidenceHash: null,
        summaryOutcome: "none",
        summaryErrorCode: null,
      };
    }
    const emptyHash = await sha256Hex(`empty:${topicKey}:${nowIso}`);
    const stmts = [
      db
        .prepare(
          `UPDATE news_events
           SET review_state = 'needs_review', event_state = 'withdrawn', updated_at = ?
           WHERE event_id = ?`,
        )
        .bind(nowIso, existingIntel.event_id),
      db
        .prepare(
          `UPDATE news_event_intelligence
           SET credibility_grade = 'unverified',
               independent_source_count = 0,
               total_observation_count = 0,
               syndication_collapsed_count = 0,
               has_official_confirmation = 0,
               has_contradiction = 0,
               is_single_source = 1,
               publication_decision = 'blocked',
               independent_clusters_json = '[]',
               contradictions_json = '[]',
               timeline_json = '[]',
               original_sources_json = '[]',
               credibility_json = ?,
               publication_gate_json = ?,
               evidence_hash = ?,
               evaluated_at = ?
           WHERE event_id = ?`,
        )
        .bind(
          JSON.stringify({
            grade: "unverified",
            labelZh: "尚待證實",
            independentSourceCount: 0,
            totalObservationCount: 0,
            syndicationCollapsedCount: 0,
            hasOfficialConfirmation: false,
            hasContradiction: false,
            isSingleSource: true,
            explanationZh: "所有引用來源已撤權、過期或撤回，系統已停止公開。",
            cautionZh: "來源授權已失效或消息已撤回。",
          }),
          JSON.stringify({
            canAutoPublish: false,
            requiresHumanReview: false,
            blocked: true,
            decision: "blocked",
            reasons: ["no_authorized_publishable_source"],
            explanationZh: "所有來源已撤權、過期或撤回，已下架停止公開。",
          }),
          emptyHash,
          nowIso,
          existingIntel.event_id,
        ),
    ];
    if (existingIntel.article_id) {
      stmts.push(
        db
          .prepare(
            `UPDATE news_articles
             SET article_status = 'withdrawn', updated_at = ?
             WHERE article_id = ?`,
          )
          .bind(nowIso, existingIntel.article_id),
      );
    }
    await db.batch(stmts);
    return {
      eventId: existingIntel.event_id,
      articleId: existingIntel.article_id,
      event: null,
      articleStatus: "withdrawn",
      evidenceHash: emptyHash,
      summaryOutcome: "none",
      summaryErrorCode: null,
    };
  }

  const eventId = existingIntel?.event_id ?? crypto.randomUUID();
  const articleId = existingIntel?.article_id ?? crypto.randomUUID();
  const evidenceHash = await computeEventEvidenceHash(aggregated, rows);

  // Check if an operator explicitly approved THIS exact evidenceHash (and no contradiction exists)
  const expectedApprovalState = `reviewed:intel:${evidenceHash}`;
  const expectedDeniedState = `denied:intel:${evidenceHash}`;
  const operatorApprovedExact =
    existingIntel?.review_state === expectedApprovalState &&
    !aggregated.credibility.hasContradiction &&
    !aggregated.publicationGate.blocked;
  const operatorDeniedExact = existingIntel?.review_state === expectedDeniedState;

  // P1-03: Single source of truth — use ONLY engine-verified publishable observations
  // (already filtered for authorization, canAutoPublish, domain allowlist, Romano block,
  // prompt injection rejection, and cited URL checks).
  const publishableInputs = aggregated.publicObservations;
  const sourceFingerprint =
    publishableInputs.length > 0
      ? await computeSummarySourceFingerprint(publishableInputs)
      : "";
  const cachedAiSummary = extractValidAiSummaryFromSnapshot(
    existingIntel?.public_snapshot_json,
    aggregated.credibility.grade,
  );

  let aiSummary: AiNewsSummary | null = null;
  let summaryOutcome: TopicSummaryOutcome = "none";
  let summaryErrorCode: SummarizerErrorCode | null = null;

  if (
    cachedAiSummary &&
    sourceFingerprint &&
    cachedAiSummary.sourceFingerprint === sourceFingerprint
  ) {
    aiSummary = cachedAiSummary;
    summaryOutcome = "skipped_already_summarized";
  } else if (
    publishableInputs.length > 0 &&
    !aggregated.publicationGate.blocked &&
    !aggregated.credibility.hasContradiction &&
    !operatorDeniedExact &&
    (aggregated.publicationGate.canAutoPublish || operatorApprovedExact) &&
    isNewsAiSummarizerEnabled(options.env)
  ) {
    // P1-04: Validate model & API key STRICTLY BEFORE reserving any D1 Gemini quota slot!
    const cfgCheck = validateSummarizerConfig(options.env);
    if (!cfgCheck.ok) {
      if (!cfgCheck.disabled) {
        summaryOutcome = "failed";
        summaryErrorCode = cfgCheck.errorCode;
      } else {
        summaryOutcome = "pending_summary";
      }
    } else {
      const budget = options.summarizerBudget;
      if (budget && budget.quotaHalted) {
        summaryOutcome = "pending_summary";
      } else if (budget && budget.remaining <= 0) {
        // P1-04: Before deferring as expected RPM/per-ingest pending_summary,
        // verify live shared D1 daily quota & pause state so daily exhaustion
        // NEVER produces a false-green run.
        const liveQuota = await getIntelGeminiQuotaStatus(
          db,
          options.env,
          nowMs,
        );
        if (liveQuota.paused || liveQuota.used >= liveQuota.limit) {
          if (!liveQuota.paused) {
            await pauseIntelGemini(db, "model_quota_exhausted", nowMs);
          }
          budget.quotaHalted = true;
          summaryOutcome = "failed";
          summaryErrorCode = "quota_exhausted";
        } else {
          // Confirmed healthy daily quota & not paused -> expected RPM/batch deferral
          summaryOutcome = "pending_summary";
        }
      } else {
        const slot = await reserveIntelGeminiQuota(db, options.env, nowMs);
        if (slot.ok) {
          if (budget) budget.remaining -= 1;
          const sumRes = await summarizeNewsEventWithGemini(
            {
              eventTopicKey: topicKey,
              observations: publishableInputs,
              credibilityGrade: aggregated.credibility.grade,
              existingClubs: aggregated.clubs,
              existingPlayers: aggregated.players,
            },
            {
              env: options.env,
              fetchFn: options.fetchFn,
              nowMs,
              retry5xxDelayMs: options.retry5xxDelayMs,
            },
          );
          if (sumRes.ok) {
            aiSummary = sumRes.summary;
            summaryOutcome = "summarized";
          } else {
            if (sumRes.shouldPauseGemini) {
              await pauseIntelGemini(db, sumRes.errorCode, nowMs);
              if (budget) budget.quotaHalted = true;
            }
            summaryOutcome = "failed";
            summaryErrorCode = sumRes.errorCode;
          }
        } else if (slot.reason === "model_rpm_exhausted") {
          const liveQuota = await getIntelGeminiQuotaStatus(
            db,
            options.env,
            nowMs,
          );
          if (liveQuota.paused || liveQuota.used >= liveQuota.limit) {
            if (!liveQuota.paused) {
              await pauseIntelGemini(db, "model_quota_exhausted", nowMs);
            }
            if (budget) budget.quotaHalted = true;
            summaryOutcome = "failed";
            summaryErrorCode = "quota_exhausted";
          } else {
            // Smooth RPM deferral: per-minute ceiling reached while daily quota & pause are healthy.
            if (budget) budget.remaining = 0;
            summaryOutcome = "pending_summary";
          }
        } else {
          if (
            budget &&
            (slot.reason.startsWith("paused:") ||
              slot.reason === "model_quota_exhausted")
          ) {
            budget.quotaHalted = true;
          }
          summaryOutcome = "failed";
          summaryErrorCode = "quota_exhausted";
        }
      }
    }
  }

  const finalTitle = aiSummary ? aiSummary.titleZh : aggregated.titleZh;
  const finalSummary = aiSummary ? aiSummary.summaryZh : aggregated.summaryZh;
  const finalBodyParagraphs = aiSummary?.bodyParagraphsZh;
  const finalBody = aiSummary ? aiSummary.bodyZh : null;
  const finalCategory = aiSummary ? aiSummary.category : aggregated.category;
  const finalTimeline = normalizeTimelineForCategory(
    aggregated.timeline,
    finalCategory,
    aggregated.originalSources,
    aggregated.publicObservations,
  );
  const finalStageLabelZh = aiSummary
    ? enforceConservativeStageLabel(
        aiSummary.stageLabelZh,
        aggregated.credibility.grade,
        finalCategory,
      )
    : finalTimeline[finalTimeline.length - 1]?.stageLabelZh ??
      aggregated.latestStageLabelZh;
  const finalPlayers = aiSummary
    ? normalizeTaiwanEntities(
        [...aiSummary.involvedPlayersZh, ...aggregated.players],
        "player",
      )
    : aggregated.players;
  const finalClubs = aiSummary
    ? normalizeTaiwanEntities(
        [...aiSummary.involvedClubsZh, ...aggregated.clubs],
        "club",
      )
    : aggregated.clubs;

  const finalQuality = evaluatePublicContentQuality(finalTitle, finalSummary);
  const enrichedEvent: AggregatedNewsEvent = {
    ...aggregated,
    category: finalCategory,
    titleZh: finalTitle,
    summaryZh: finalSummary,
    bulletPointsZh: aiSummary?.bulletPointsZh,
    bodyParagraphsZh: finalBodyParagraphs,
    bodyZh: finalBody,
    stageLabelZh: finalStageLabelZh,
    latestStageLabelZh: finalStageLabelZh,
    timeline: finalTimeline,
    aiSummarized: Boolean(aiSummary),
    qualityGatePassed: finalQuality.ok,
    qualityReasons: finalQuality.reasons,
    players: finalPlayers,
    clubs: finalClubs,
  };

  let nextReviewState: string;
  let nextArticleStatus: "published" | "draft" | "withdrawn";
  if (aggregated.publicationGate.blocked || operatorDeniedExact) {
    nextReviewState = operatorDeniedExact ? expectedDeniedState : "needs_review";
    nextArticleStatus = existingIntel?.article_id ? "withdrawn" : "draft";
  } else if (!finalQuality.ok) {
    // Fail-closed Anti-Gibberish Gate: never publish raw slugs, BBC random IDs,
    // or canned template sentences when AI summary is unavailable or rejected.
    nextReviewState = "pending_ai_summary";
    nextArticleStatus = "draft";
    if (summaryOutcome === "none") {
      summaryOutcome = "pending_summary";
    }
  } else if (aggregated.publicationGate.canAutoPublish) {
    nextReviewState = "auto_approved";
    nextArticleStatus = "published";
  } else if (operatorApprovedExact) {
    nextReviewState = expectedApprovalState;
    nextArticleStatus = "published";
  } else {
    nextReviewState = "needs_review";
    nextArticleStatus = "draft";
  }

  // Idempotency shortcut: already summarized & unchanged evidence/status -> avoid redundant revision churn
  if (
    summaryOutcome === "skipped_already_summarized" &&
    existingIntel?.article_id &&
    existingIntel.evidence_hash === evidenceHash &&
    existingIntel.article_status === nextArticleStatus &&
    existingIntel.review_state === nextReviewState
  ) {
    return {
      eventId,
      articleId,
      event: enrichedEvent,
      articleStatus: nextArticleStatus,
      evidenceHash,
      summaryOutcome,
      summaryErrorCode,
    };
  }

  const primarySource =
    enrichedEvent.independentClusters[0]?.originSourceId ??
    enrichedEvent.originalSources[0]?.sourceId ??
    rows[0].source_id;
  const latestStage = enrichedEvent.latestStage;
  const transferOutcome =
    finalCategory !== "transfer"
      ? null
      : latestStage === "completed" ||
          latestStage === "collapsed" ||
          latestStage === "cancelled" ||
          latestStage === "staying"
        ? latestStage
        : "pending";
  const transferStatus =
    finalCategory !== "transfer"
      ? null
      : latestStage &&
          ["rumour", "interest", "contact", "negotiations", "bid", "agreement", "official"].includes(
            latestStage,
          )
        ? latestStage
        : latestStage === "medical"
          ? "agreement"
          : null;
  const eventState =
    enrichedEvent.credibility.hasOfficialConfirmation || transferOutcome === "completed"
      ? "confirmed"
      : "developing";

  const nextRevisionNumber = (existingIntel?.current_revision_number ?? 0) + 1;
  const articleRevisionId = crypto.randomUUID();
  const publishedAt =
    nextArticleStatus === "published"
      ? existingIntel?.published_at ?? nowIso
      : null;

  const publicSnapshot = JSON.stringify({
    format_version: 2,
    schema_version: INTEL_ARTICLE_SCHEMA_VERSION,
    event_id: eventId,
    event_topic_key: topicKey,
    evidence_hash: evidenceHash,
    players: finalPlayers,
    clubs: finalClubs,
    competitions: enrichedEvent.competitions,
    credibility: enrichedEvent.credibility,
    timeline: enrichedEvent.timeline,
    originalSources: enrichedEvent.originalSources,
    ...(aiSummary ? { aiSummary } : {}),
  });

  const revProvider = aiSummary ? "gemini-news-summarizer" : "multi-source-intel";
  const revModel = aiSummary ? aiSummary.model : "deterministic-engine";
  const revPromptVersion = aiSummary ? "intel-ai-v1" : "intel-v1";

  const batchStmts = [
    db
      .prepare(
        `INSERT INTO news_events (
          event_id, category, event_state, transfer_status, transfer_outcome,
          primary_source, person_text, to_club_text, competition_text,
          event_proposition, event_key, first_source_published_at,
          last_source_published_at, review_state, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(event_id) DO UPDATE SET
          category = excluded.category,
          event_state = excluded.event_state,
          transfer_status = excluded.transfer_status,
          transfer_outcome = excluded.transfer_outcome,
          primary_source = excluded.primary_source,
          person_text = excluded.person_text,
          to_club_text = excluded.to_club_text,
          competition_text = excluded.competition_text,
          event_proposition = excluded.event_proposition,
          first_source_published_at = excluded.first_source_published_at,
          last_source_published_at = excluded.last_source_published_at,
          review_state = excluded.review_state,
          updated_at = excluded.updated_at`,
      )
      .bind(
        eventId,
        finalCategory,
        eventState,
        transferStatus,
        transferOutcome,
        primarySource,
        finalPlayers[0] ?? null,
        finalClubs[0] ?? null,
        enrichedEvent.competitions[0] ?? null,
        finalTitle,
        topicKey,
        enrichedEvent.publishedAt,
        enrichedEvent.updatedAt,
        nextReviewState,
        nowIso,
      ),
    db
      .prepare(
        `UPDATE news_intel_observations SET event_id = ?, updated_at = ?
         WHERE event_topic_key = ?`,
      )
      .bind(eventId, nowIso, topicKey),
    db
      .prepare(
        `INSERT INTO news_event_intelligence (
          event_id, event_topic_key, credibility_grade, independent_source_count,
          total_observation_count, syndication_collapsed_count, has_official_confirmation,
          has_contradiction, is_single_source, publication_decision,
          independent_clusters_json, contradictions_json, timeline_json,
          original_sources_json, credibility_json, publication_gate_json,
          evidence_hash, evaluated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(event_id) DO UPDATE SET
          credibility_grade = excluded.credibility_grade,
          independent_source_count = excluded.independent_source_count,
          total_observation_count = excluded.total_observation_count,
          syndication_collapsed_count = excluded.syndication_collapsed_count,
          has_official_confirmation = excluded.has_official_confirmation,
          has_contradiction = excluded.has_contradiction,
          is_single_source = excluded.is_single_source,
          publication_decision = excluded.publication_decision,
          independent_clusters_json = excluded.independent_clusters_json,
          contradictions_json = excluded.contradictions_json,
          timeline_json = excluded.timeline_json,
          original_sources_json = excluded.original_sources_json,
          credibility_json = excluded.credibility_json,
          publication_gate_json = excluded.publication_gate_json,
          evidence_hash = excluded.evidence_hash,
          evaluated_at = excluded.evaluated_at`,
      )
      .bind(
        eventId,
        topicKey,
        enrichedEvent.credibility.grade,
        enrichedEvent.credibility.independentSourceCount,
        enrichedEvent.credibility.totalObservationCount,
        enrichedEvent.credibility.syndicationCollapsedCount,
        enrichedEvent.credibility.hasOfficialConfirmation ? 1 : 0,
        enrichedEvent.credibility.hasContradiction ? 1 : 0,
        enrichedEvent.credibility.isSingleSource ? 1 : 0,
        enrichedEvent.publicationGate.decision,
        JSON.stringify(enrichedEvent.independentClusters),
        JSON.stringify(enrichedEvent.contradictions),
        JSON.stringify(enrichedEvent.timeline),
        JSON.stringify(enrichedEvent.originalSources),
        JSON.stringify(enrichedEvent.credibility),
        JSON.stringify(enrichedEvent.publicationGate),
        evidenceHash,
        nowIso,
      ),
    db
      .prepare(
        `INSERT INTO news_articles (
          article_id, event_id, current_revision_number, article_status, published_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(article_id) DO UPDATE SET
          current_revision_number = excluded.current_revision_number,
          article_status = excluded.article_status,
          published_at = COALESCE(excluded.published_at, news_articles.published_at),
          updated_at = excluded.updated_at`,
      )
      .bind(
        articleId,
        eventId,
        nextRevisionNumber,
        nextArticleStatus,
        publishedAt,
        nowIso,
      ),
    db
      .prepare(
        `INSERT INTO article_revisions (
          article_revision_id, article_id, revision_number, title, summary, body,
          article_status, used_assertion_ids_json, provider, model, prompt_version,
          schema_version, generated_at, published_at, public_snapshot_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        articleRevisionId,
        articleId,
        nextRevisionNumber,
        finalTitle,
        finalSummary,
        finalBody,
        nextArticleStatus,
        JSON.stringify(rows.map((r) => r.observation_id)),
        revProvider,
        revModel,
        revPromptVersion,
        INTEL_ARTICLE_SCHEMA_VERSION,
        nowIso,
        publishedAt,
        publicSnapshot,
      ),
  ];

  await db.batch(batchStmts);
  return {
    eventId,
    articleId,
    event: enrichedEvent,
    articleStatus: nextArticleStatus,
    evidenceHash,
    summaryOutcome,
    summaryErrorCode,
  };
}

/**
 * Persists validated multi-source observations into D1 and runs full event
 * aggregation, credibility grading, timeline synthesis, and publication gating.
 */
export async function ingestMultiSourceObservations(
  db: D1Database,
  observations: readonly RawNewsObservation[],
  options: {
    nowMs?: number;
    env?: Record<string, string | undefined>;
    fetchFn?: typeof fetch;
    retry5xxDelayMs?: number;
  } = {},
): Promise<{
  persistedObservationIds: string[];
  rejected: Array<{ observationId: string; sourceId: string; reason: string }>;
  recalculated: Array<{
    topicKey: string;
    eventId: string | null;
    articleId: string | null;
    articleStatus: "published" | "draft" | "withdrawn" | "none";
    grade: string | null;
    summaryOutcome: TopicSummaryOutcome;
  }>;
  summarizedCount: number;
  skippedAlreadySummarized: number;
  pendingSummaryCount: number;
  summarizerFailedCount: number;
  summarizerErrorCodes: SummarizerErrorCode[];
  summarizerQuotaHalted: boolean;
}> {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const registry = await loadSourceRegistryFromD1(db);

  const persistedObservationIds: string[] = [];
  const rejected: Array<{ observationId: string; sourceId: string; reason: string }> = [];
  const touchedTopics = new Set<string>();

  type ValidatedIngestItem = {
    obs: RawNewsObservation;
    entry: SourceRegistryEntry;
    baseTopicKey: string;
    clusterSignature: string | null;
  };
  const acceptedItems: ValidatedIngestItem[] = [];

  for (const obs of observations) {
    if (
      isProhibitedSource(obs.sourceId) ||
      isProhibitedSource(obs.canonicalUrl) ||
      isProhibitedSource(obs.headline) ||
      isProhibitedSource(obs.excerpt) ||
      (obs.originSourceId && isProhibitedSource(obs.originSourceId)) ||
      (obs.citedPrimaryUrl && isProhibitedSource(obs.citedPrimaryUrl)) ||
      (obs.citedReporter && isProhibitedSource(obs.citedReporter))
    ) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: "source_prohibited",
      });
      continue;
    }

    const entry = registry.get(obs.sourceId);
    const auth = validateSourceAuthorization(entry, nowMs);
    if (!entry || !auth.allowed) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: auth.reason,
      });
      continue;
    }
    if (obs.grantRef && obs.grantRef !== entry.grantRef) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: "grant_ref_mismatch",
      });
      continue;
    }

    const urlOk =
      entry.providerKind === "ai_search"
        ? obs.canonicalUrl.startsWith("https://") && !isProhibitedSource(obs.canonicalUrl)
        : isAllowedSourceUrl(entry, obs.canonicalUrl);
    if (!urlOk) {
      rejected.push({
        observationId: obs.observationId,
        sourceId: obs.sourceId,
        reason: "disallowed_source_url",
      });
      continue;
    }

    acceptedItems.push({
      obs,
      entry,
      baseTopicKey: normalizeTopicKey(obs.eventTopicKey),
      clusterSignature: auth.canAutoPublish
        ? extractCrossSourceClusterSignature({
            headline: obs.headline,
            excerpt: obs.excerpt,
            publishedAt: obs.publishedAt,
            clubs: obs.clubs,
            players: obs.players,
            sourceId: entry.sourceId,
            prohibited: entry.prohibited,
          })
        : null,
    });
  }

  // P1-03: Shared live D1 source authorization & prohibited-source re-verifier
  // for existing persisted observations used in cross-source clustering and hotness ranking.
  const isAuthorizedPublicPersistedRow = (row: {
    source_id: string;
    canonical_url: string;
    headline: string;
    excerpt: string;
    origin_source_id: string | null;
    cited_primary_url: string | null;
    cited_reporter: string | null;
    grant_ref: string | null;
  }): boolean => {
    if (
      isProhibitedSource(row.source_id) ||
      isProhibitedSource(row.canonical_url) ||
      isProhibitedSource(row.headline) ||
      isProhibitedSource(row.excerpt) ||
      (row.origin_source_id && isProhibitedSource(row.origin_source_id)) ||
      (row.cited_primary_url && isProhibitedSource(row.cited_primary_url)) ||
      (row.cited_reporter && isProhibitedSource(row.cited_reporter))
    ) {
      return false;
    }
    const entry = registry.get(row.source_id);
    const auth = validateSourceAuthorization(entry, nowMs);
    if (!entry || entry.prohibited || !auth.allowed || !auth.canAutoPublish) {
      return false;
    }
    if (row.grant_ref && row.grant_ref !== entry.grantRef) {
      return false;
    }
    return isAllowedSourceUrl(entry, row.canonical_url);
  };

  // Cross-source same-day event aggregation:
  // When >= 2 independent authorized publishable sources report on the same
  // (UTC day, major club, player/manager, mutually exclusive intent),
  // unify them under a shared canonical cluster key.
  const sigSourcesInBatch = new Map<string, Set<string>>();
  const sigTopicKeysInBatch = new Map<string, Set<string>>();
  for (const item of acceptedItems) {
    if (!item.clusterSignature) continue;
    const srcSet = sigSourcesInBatch.get(item.clusterSignature) ?? new Set<string>();
    srcSet.add(item.entry.sourceId);
    sigSourcesInBatch.set(item.clusterSignature, srcSet);
    const tkSet = sigTopicKeysInBatch.get(item.clusterSignature) ?? new Set<string>();
    tkSet.add(item.baseTopicKey);
    sigTopicKeysInBatch.set(item.clusterSignature, tkSet);
  }

  // Also check existing same-day active observations from other live-authorized sources in D1
  const existingSigToTopicKey = new Map<string, { topicKey: string; sourceIds: Set<string> }>();
  const batchSigs = [...sigSourcesInBatch.keys()];
  if (batchSigs.length > 0) {
    const existingRes = await db
      .prepare(
        `SELECT event_topic_key, source_id, canonical_url, headline, excerpt,
                published_at, clubs_json, players_json,
                origin_source_id, cited_primary_url, cited_reporter, grant_ref
         FROM news_intel_observations
         WHERE withdrawn_at IS NULL AND revoked_at IS NULL
         ORDER BY published_at DESC
         LIMIT 200`,
      )
      .all<{
        event_topic_key: string;
        source_id: string;
        canonical_url: string;
        headline: string;
        excerpt: string;
        published_at: string;
        clubs_json: string;
        players_json: string;
        origin_source_id: string | null;
        cited_primary_url: string | null;
        cited_reporter: string | null;
        grant_ref: string | null;
      }>();
    for (const row of existingRes.results ?? []) {
      if (!isAuthorizedPublicPersistedRow(row)) continue;
      const sig = extractCrossSourceClusterSignature({
        headline: row.headline,
        excerpt: row.excerpt,
        publishedAt: row.published_at,
        clubs: safeJsonParse<string[]>(row.clubs_json, []),
        players: safeJsonParse<string[]>(row.players_json, []),
        sourceId: row.source_id,
      });
      if (!sig) continue;
      const rec = existingSigToTopicKey.get(sig);
      if (!rec) {
        existingSigToTopicKey.set(sig, {
          topicKey: row.event_topic_key,
          sourceIds: new Set([row.source_id]),
        });
      } else {
        rec.sourceIds.add(row.source_id);
      }
    }
  }

  for (const item of acceptedItems) {
    const { obs, entry } = item;
    let topicKey = item.baseTopicKey;
    if (item.clusterSignature) {
      const batchSources = sigSourcesInBatch.get(item.clusterSignature);
      const batchTopicKeys = sigTopicKeysInBatch.get(item.clusterSignature);
      const existingRec = existingSigToTopicKey.get(item.clusterSignature);
      const hasOtherBatchSource = (batchSources?.size ?? 0) >= 2;
      const hasDistinctTopicKeysInBatch = (batchTopicKeys?.size ?? 0) >= 2;
      const hasOtherExistingSource =
        existingRec !== undefined &&
        ([...existingRec.sourceIds].some((s) => s !== entry.sourceId));

      if (hasOtherExistingSource && existingRec) {
        topicKey = existingRec.topicKey;
      } else if (hasOtherBatchSource && hasDistinctTopicKeysInBatch) {
        topicKey = normalizeTopicKey(item.clusterSignature);
      }
    }

    const contentHash = await sha256Hex(
      JSON.stringify({
        headline: obs.headline,
        excerpt: obs.excerpt,
        claim: obs.claim,
        canonicalUrl: obs.canonicalUrl,
      }),
    );

    await db
      .prepare(
        `INSERT INTO news_intel_observations (
          observation_id, event_topic_key, source_id, provider_kind, canonical_url,
          content_hash, published_at, observed_at, headline, excerpt, language,
          category, players_json, clubs_json, competitions_json,
          origin_source_id, cited_primary_url, cited_reporter,
          repost_of_observation_id, origin_unverified, grant_ref, claim_json,
          revision_number, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(observation_id) DO UPDATE SET
          event_topic_key = excluded.event_topic_key,
          headline = excluded.headline,
          excerpt = excluded.excerpt,
          content_hash = excluded.content_hash,
          claim_json = excluded.claim_json,
          origin_source_id = excluded.origin_source_id,
          cited_primary_url = excluded.cited_primary_url,
          cited_reporter = excluded.cited_reporter,
          origin_unverified = excluded.origin_unverified,
          revision_number = CASE
            WHEN news_intel_observations.content_hash <> excluded.content_hash
            THEN news_intel_observations.revision_number + 1
            ELSE news_intel_observations.revision_number
          END,
          updated_at = excluded.updated_at
        WHERE news_intel_observations.withdrawn_at IS NULL
          AND news_intel_observations.revoked_at IS NULL`,
      )
      .bind(
        obs.observationId,
        topicKey,
        entry.sourceId,
        entry.providerKind,
        obs.canonicalUrl,
        contentHash,
        obs.publishedAt,
        obs.observedAt,
        obs.headline,
        obs.excerpt,
        obs.language,
        obs.category,
        JSON.stringify(obs.players),
        JSON.stringify(obs.clubs),
        JSON.stringify(obs.competitions),
        obs.originSourceId ?? null,
        obs.citedPrimaryUrl ?? null,
        obs.citedReporter ?? null,
        obs.repostOfObservationId ?? null,
        obs.originUnverified ? 1 : 0,
        entry.grantRef,
        JSON.stringify(obs.claim),
        nowIso,
      )
      .run();

    persistedObservationIds.push(obs.observationId);
    touchedTopics.add(topicKey);
  }

  // Rank touched topics by Taiwan fan hotness score BEFORE consuming limited Gemini RPM slots
  const topicEntriesForRanking: Array<{
    topicKey: string;
    observations: Array<{
      sourceId: string;
      providerKind: NewsProviderKind;
      headline: string;
      excerpt: string;
      publishedAt: string;
      category: RawNewsObservation["category"];
      clubs: string[];
      players: string[];
      competitions: string[];
    }>;
  }> = [];
  for (const topicKey of touchedTopics) {
    const obsRes = await db
      .prepare(
        `SELECT source_id, provider_kind, canonical_url, headline, excerpt, published_at,
                category, clubs_json, players_json, competitions_json,
                origin_source_id, cited_primary_url, cited_reporter, grant_ref
         FROM news_intel_observations
         WHERE event_topic_key = ?
           AND withdrawn_at IS NULL
           AND revoked_at IS NULL`,
      )
      .bind(topicKey)
      .all<{
        source_id: string;
        provider_kind: NewsProviderKind;
        canonical_url: string;
        headline: string;
        excerpt: string;
        published_at: string;
        category: RawNewsObservation["category"];
        clubs_json: string;
        players_json: string;
        competitions_json: string;
        origin_source_id: string | null;
        cited_primary_url: string | null;
        cited_reporter: string | null;
        grant_ref: string | null;
      }>();
    const verifiedRows = (obsRes.results ?? []).filter(isAuthorizedPublicPersistedRow);
    topicEntriesForRanking.push({
      topicKey,
      observations: verifiedRows.map((r) => ({
        sourceId: r.source_id,
        providerKind: r.provider_kind,
        headline: r.headline,
        excerpt: r.excerpt,
        publishedAt: r.published_at,
        category: r.category,
        clubs: safeJsonParse<string[]>(r.clubs_json, []),
        players: safeJsonParse<string[]>(r.players_json, []),
        competitions: safeJsonParse<string[]>(r.competitions_json, []),
      })),
    });
  }

  const rankedTopics = rankTopicsByHotness(topicEntriesForRanking, nowMs).map(
    (item) => item.topicKey,
  );

  // Smooth RPM budget: cap this run's AI summarization budget to min(maxPerIngest, availableRPM)
  // ONLY when daily quota is healthy and Gemini is not paused.
  // If paused or daily quota exhausted, keep budget > 0 so fail-closed path reports quota_exhausted.
  const maxPerIngest = resolveMaxSummariesPerIngest(options.env);
  let effectiveRemaining = maxPerIngest;
  if (isNewsAiSummarizerEnabled(options.env)) {
    const cfgCheck = validateSummarizerConfig(options.env);
    if (cfgCheck.ok) {
      const quotaStatus = await getIntelGeminiQuotaStatus(db, options.env, nowMs);
      if (!quotaStatus.paused && quotaStatus.remaining > 0) {
        const rpmAvailable = Math.max(
          0,
          quotaStatus.rpmLimit - quotaStatus.usedLastMinute,
        );
        effectiveRemaining = Math.min(maxPerIngest, rpmAvailable);
      }
    }
  }

  const summarizerBudget = {
    remaining: effectiveRemaining,
    quotaHalted: false,
  };
  let summarizedCount = 0;
  let skippedAlreadySummarized = 0;
  let pendingSummaryCount = 0;
  let summarizerFailedCount = 0;
  const summarizerErrorCodeSet = new Set<SummarizerErrorCode>();

  const recalculated = [];
  for (const topicKey of rankedTopics) {
    const res = await recomputeTopicIntelligence(db, topicKey, nowMs, {
      env: options.env,
      fetchFn: options.fetchFn,
      retry5xxDelayMs: options.retry5xxDelayMs,
      summarizerBudget,
    });
    if (res.summaryOutcome === "summarized") summarizedCount += 1;
    else if (res.summaryOutcome === "skipped_already_summarized") {
      skippedAlreadySummarized += 1;
    } else if (res.summaryOutcome === "failed") {
      summarizerFailedCount += 1;
      pendingSummaryCount += 1;
      if (res.summaryErrorCode) {
        summarizerErrorCodeSet.add(res.summaryErrorCode);
      }
    } else if (res.summaryOutcome === "pending_summary") {
      pendingSummaryCount += 1;
    }
    recalculated.push({
      topicKey,
      eventId: res.eventId,
      articleId: res.articleId,
      articleStatus: res.articleStatus,
      grade: res.event?.credibility.grade ?? null,
      summaryOutcome: res.summaryOutcome,
    });
  }

  return {
    persistedObservationIds,
    rejected,
    recalculated,
    summarizedCount,
    skippedAlreadySummarized,
    pendingSummaryCount,
    summarizerFailedCount,
    summarizerErrorCodes: [...summarizerErrorCodeSet],
    summarizerQuotaHalted: summarizerBudget.quotaHalted,
  };
}

export type ProviderDiscoveryJob = {
  sourceId: string;
  request: ProviderFetchRequest;
  /** Test-only fields ignored unless `allowMockPayload: true` is passed by an internal test caller. */
  mockPayload?: unknown;
  simulateGemini429?: boolean;
};

/**
 * Full end-to-end discovery -> provider authorization -> shared Gemini quota guard ->
 * real HTTP fetch -> evidence validation -> D1 persistence -> credibility recalculation -> publication gate.
 */
export async function runMultiSourceProviderCycle(
  db: D1Database,
  options: {
    jobs: readonly ProviderDiscoveryJob[];
    env?: Record<string, string | undefined>;
    nowMs?: number;
    fetchFn?: typeof fetch;
    retry5xxDelayMs?: number;
    /** Strictly false in production Worker & scheduled entrypoints. */
    allowMockPayload?: boolean;
  },
): Promise<{
  providerResults: Array<{
    sourceId: string;
    ok: boolean;
    discovered: number;
    httpStatus?: number;
    error?: string;
  }>;
  ingested: Awaited<ReturnType<typeof ingestMultiSourceObservations>>;
  quotaHalted: boolean;
}> {
  const allowMock = options.allowMockPayload === true;
  const nowMs =
    allowMock && typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const registry = await loadSourceRegistryFromD1(db);
  const router = new NewsProviderRouter();
  const collected: RawNewsObservation[] = [];
  const providerResults: Array<{
    sourceId: string;
    ok: boolean;
    discovered: number;
    httpStatus?: number;
    error?: string;
  }> = [];
  let quotaHalted = false;

  for (const job of options.jobs) {
    const entry = registry.get(job.sourceId);
    if (!entry) {
      providerResults.push({
        sourceId: job.sourceId,
        ok: false,
        discovered: 0,
        error: "source_unknown",
      });
      continue;
    }
    const adapter = router.getAdapter(entry.providerKind);
    if (!adapter) {
      providerResults.push({
        sourceId: job.sourceId,
        ok: false,
        discovered: 0,
        error: "adapter_missing",
      });
      continue;
    }

    // Reserve shared Gemini quota atomically in D1 before any AI Search Grounding call
    if (entry.providerKind === "ai_search") {
      const reservation = await reserveIntelGeminiQuota(db, options.env, nowMs);
      if (!reservation.ok) {
        quotaHalted = true;
        providerResults.push({
          sourceId: job.sourceId,
          ok: false,
          discovered: 0,
          error: reservation.reason,
        });
        continue;
      }
      if (allowMock && job.simulateGemini429) {
        await pauseIntelGemini(db, "model_quota_429", nowMs);
        quotaHalted = true;
        providerResults.push({
          sourceId: job.sourceId,
          ok: false,
          discovered: 0,
          error: "model_quota_429",
        });
        continue;
      }
    }

    const ctx: ProviderExecutionContext = {
      nowMs,
      env: options.env,
      allowMockPayload: allowMock,
      mockPayload: allowMock ? job.mockPayload : undefined,
      fetchFn: options.fetchFn,
    };
    const res = await adapter.fetchCandidates(job.request, entry, ctx);
    if (!res.ok) {
      if (entry.providerKind === "ai_search" && res.shouldPauseGemini) {
        await pauseIntelGemini(db, res.error, nowMs);
        quotaHalted = true;
      }
      providerResults.push({
        sourceId: job.sourceId,
        ok: false,
        discovered: 0,
        httpStatus: res.httpStatus,
        error: res.error,
      });
      continue;
    }
    collected.push(...res.observations);
    providerResults.push({
      sourceId: job.sourceId,
      ok: true,
      discovered: res.observations.length,
      httpStatus: res.httpStatus,
    });
  }

  const ingested = await ingestMultiSourceObservations(db, collected, {
    nowMs,
    env: options.env,
    fetchFn: options.fetchFn,
    retry5xxDelayMs: options.retry5xxDelayMs,
  });
  return {
    providerResults,
    ingested,
    quotaHalted: quotaHalted || ingested.summarizerQuotaHalted,
  };
}

/**
 * Production / schedulable multi-source search & feed runner.
 * Strictly enforces server wall-clock time (`Date.now()`), disables mock payloads,
 * honors shared Gemini quota/pause governance, and records `pipeline_health`.
 */
export async function runScheduledNewsIntelCycle(
  db: D1Database,
  options: {
    jobs: ReadonlyArray<{ sourceId: string; request: ProviderFetchRequest }>;
    env?: Record<string, string | undefined>;
    fetchFn?: typeof fetch;
  },
) {
  const sanitizedJobs: ProviderDiscoveryJob[] = options.jobs.map((job) => ({
    sourceId: job.sourceId,
    request: job.request,
  }));
  const result = await runMultiSourceProviderCycle(db, {
    jobs: sanitizedJobs,
    env: options.env,
    fetchFn: options.fetchFn,
    allowMockPayload: false,
  });

  const lastError = result.quotaHalted
    ? "model_quota"
    : result.providerResults.every((r) => !r.ok) && result.providerResults.length > 0
      ? (result.providerResults[0].error ?? "cycle_failed")
      : null;

  await db
    .prepare(
      `INSERT INTO pipeline_health(pipeline_name, last_attempt_at, last_success_at, last_error_class, updated_at)
       VALUES ('news-intel', ${sqlNow}, CASE WHEN ? IS NULL THEN ${sqlNow} END, ?, ${sqlNow})
       ON CONFLICT(pipeline_name) DO UPDATE SET
         last_attempt_at = excluded.last_attempt_at,
         last_success_at = COALESCE(excluded.last_success_at, pipeline_health.last_success_at),
         last_error_class = excluded.last_error_class,
         updated_at = excluded.updated_at`,
    )
    .bind(lastError, lastError)
    .run();

  return result;
}

/**
 * Corrects a persisted observation in place (incrementing revision_number & content_hash)
 * and immediately recalculates credibility, summary, timeline, and publication gate.
 */
export async function correctIntelObservation(
  db: D1Database,
  observationId: string,
  patch: {
    headline?: string;
    excerpt?: string;
    claim?: Partial<RawNewsClaim>;
  },
  nowMs: number = Date.now(),
) {
  const row = await db
    .prepare("SELECT * FROM news_intel_observations WHERE observation_id = ? LIMIT 1")
    .bind(observationId)
    .first<IntelObservationRow>();
  if (!row || row.withdrawn_at || row.revoked_at) {
    throw new Error("control_denied");
  }
  const currentClaim = safeJsonParse<RawNewsClaim>(row.claim_json, {
    stance: "report",
    stage: "rumour",
  });
  const nextHeadline = patch.headline ?? row.headline;
  const nextExcerpt = patch.excerpt ?? row.excerpt;
  const nextClaim: RawNewsClaim = { ...currentClaim, ...(patch.claim ?? {}) };
  const nextHash = await sha256Hex(
    JSON.stringify({
      headline: nextHeadline,
      excerpt: nextExcerpt,
      claim: nextClaim,
      canonicalUrl: row.canonical_url,
    }),
  );
  const nowIso = new Date(nowMs).toISOString();
  await db
    .prepare(
      `UPDATE news_intel_observations
       SET headline = ?, excerpt = ?, claim_json = ?, content_hash = ?,
           revision_number = revision_number + 1, updated_at = ?
       WHERE observation_id = ?`,
    )
    .bind(
      nextHeadline,
      nextExcerpt,
      JSON.stringify(nextClaim),
      nextHash,
      nowIso,
      observationId,
    )
    .run();
  return recomputeTopicIntelligence(db, row.event_topic_key, nowMs);
}

/**
 * Withdraws a single persisted observation and immediately recalculates the event.
 */
export async function withdrawIntelObservation(
  db: D1Database,
  observationId: string,
  nowMs: number = Date.now(),
) {
  const row = await db
    .prepare("SELECT event_topic_key, withdrawn_at FROM news_intel_observations WHERE observation_id = ? LIMIT 1")
    .bind(observationId)
    .first<{ event_topic_key: string; withdrawn_at: string | null }>();
  if (!row || row.withdrawn_at) throw new Error("control_denied");
  const nowIso = new Date(nowMs).toISOString();
  await db
    .prepare(
      "UPDATE news_intel_observations SET withdrawn_at = ?, updated_at = ? WHERE observation_id = ?",
    )
    .bind(nowIso, nowIso, observationId)
    .run();
  return recomputeTopicIntelligence(db, row.event_topic_key, nowMs);
}

/**
 * Operator moderation for multi-source `needs_review` events (approve / deny),
 * strictly bound to active D1 `news-admin` lease and exact `evidence_hash`.
 * Contradictory events (`has_contradiction = 1`) CANNOT be approved directly!
 */
export async function moderateIntelEvent(
  db: D1Database,
  authority: Lease,
  command: {
    action: "approve" | "deny";
    eventId: string;
    evidenceHash: string;
  },
  nowMs: number = Date.now(),
): Promise<boolean> {
  const adminAlive = await db
    .prepare(
      `SELECT 1 FROM pipeline_leases
       WHERE lease_name = 'news-admin' AND owner_token = ? AND ${liveExpiry()}`,
    )
    .bind(authority.owner)
    .first();
  if (!adminAlive) throw new Error("control_denied");

  const intel = await db
    .prepare(
      `SELECT ei.event_id, ei.event_topic_key, ei.evidence_hash, ei.has_contradiction,
              ei.publication_decision, e.review_state
       FROM news_event_intelligence ei
       JOIN news_events e ON e.event_id = ei.event_id
       WHERE ei.event_id = ? LIMIT 1`,
    )
    .bind(command.eventId)
    .first<{
      event_id: string;
      event_topic_key: string;
      evidence_hash: string;
      has_contradiction: number;
      publication_decision: string;
      review_state: string;
    }>();
  if (!intel || intel.evidence_hash !== command.evidenceHash) {
    throw new Error("evidence_changed");
  }
  if (
    command.action === "approve" &&
    (intel.has_contradiction || intel.publication_decision === "blocked")
  ) {
    throw new Error("control_denied");
  }

  const nextState =
    command.action === "approve"
      ? `reviewed:intel:${intel.evidence_hash}`
      : `denied:intel:${intel.evidence_hash}`;
  const nowIso = new Date(nowMs).toISOString();

  await db
    .prepare("UPDATE news_events SET review_state = ?, updated_at = ? WHERE event_id = ?")
    .bind(nextState, nowIso, intel.event_id)
    .run();

  await recomputeTopicIntelligence(db, intel.event_topic_key, nowMs);
  return true;
}

/**
 * Live read-time re-verification for `news-intel-v1` articles.
 * Re-evaluates source grants & expiry directly against D1 `news_source_registry`
 * at `nowMs` so expired or revoked sources IMMEDIATELY downgrade credibility or
 * hide public articles even before any background job runs.
 */
export async function reverifyIntelEventForPublicRead(
  db: D1Database,
  eventId: string,
  reviewState: string,
  nowMs: number = Date.now(),
): Promise<{
  event: AggregatedNewsEvent;
  evidenceHash: string;
  sourceFingerprint: string;
} | null> {
  const [registry, obsRes] = await Promise.all([
    loadSourceRegistryFromD1(db),
    db
      .prepare(
        `SELECT * FROM news_intel_observations
         WHERE event_id = ? AND withdrawn_at IS NULL AND revoked_at IS NULL
         ORDER BY published_at ASC, observation_id ASC`,
      )
      .bind(eventId)
      .all<IntelObservationRow>(),
  ]);
  const rows = obsRes.results ?? [];
  if (rows.length === 0) return null;

  const { events } = aggregateNewsIntelligence(
    rows.map(rowToObservation),
    registry,
    nowMs,
  );
  const aggregated = events[0];
  if (!aggregated) return null;

  if (aggregated.publicationGate.blocked) return null;
  if (aggregated.credibility.hasContradiction) return null;

  const [evidenceHash, sourceFingerprint] = await Promise.all([
    computeEventEvidenceHash(aggregated, rows),
    aggregated.publicObservations.length > 0
      ? computeSummarySourceFingerprint(aggregated.publicObservations)
      : Promise.resolve(""),
  ]);
  if (aggregated.publicationGate.canAutoPublish) {
    return { event: aggregated, evidenceHash, sourceFingerprint };
  }
  // Requires explicit operator approval bound to THIS exact live evidenceHash
  if (reviewState === `reviewed:intel:${evidenceHash}`) {
    return { event: aggregated, evidenceHash, sourceFingerprint };
  }
  return null;
}

export async function listIntelReviewQueue(db: D1Database) {
  const res = await db
    .prepare(
      `SELECT ei.event_id, ei.event_topic_key, ei.credibility_grade,
              ei.independent_source_count, ei.syndication_collapsed_count,
              ei.has_contradiction, ei.publication_decision, ei.evidence_hash,
              ei.evaluated_at, e.event_proposition, e.review_state, e.updated_at
       FROM news_event_intelligence ei
       JOIN news_events e ON e.event_id = ei.event_id
       WHERE e.review_state = 'needs_review' AND e.merged_into_event_id IS NULL
       ORDER BY e.updated_at DESC LIMIT 50`,
    )
    .all<{
      event_id: string;
      event_topic_key: string;
      credibility_grade: string;
      independent_source_count: number;
      syndication_collapsed_count: number;
      has_contradiction: number;
      publication_decision: string;
      evidence_hash: string;
      evaluated_at: string;
      event_proposition: string;
      review_state: string;
      updated_at: string;
    }>();
  return res.results ?? [];
}

export async function inspectIntelEvent(
  db: D1Database,
  eventId: string,
  nowMs: number = Date.now(),
) {
  const row = await db
    .prepare(
      `SELECT ei.*, e.review_state, e.event_proposition
       FROM news_event_intelligence ei
       JOIN news_events e ON e.event_id = ei.event_id
       WHERE ei.event_id = ? LIMIT 1`,
    )
    .bind(eventId)
    .first<{
      event_id: string;
      event_topic_key: string;
      credibility_grade: string;
      independent_source_count: number;
      syndication_collapsed_count: number;
      has_contradiction: number;
      publication_decision: string;
      evidence_hash: string;
      credibility_json: string;
      contradictions_json: string;
      timeline_json: string;
      review_state: string;
      event_proposition: string;
    }>();
  if (!row) throw new Error("control_denied");
  const obsRes = await db
    .prepare(
      `SELECT observation_id, source_id, headline, canonical_url, published_at,
              revision_number, withdrawn_at, revoked_at
       FROM news_intel_observations
       WHERE event_id = ?
       ORDER BY published_at ASC`,
    )
    .bind(eventId)
    .all<{
      observation_id: string;
      source_id: string;
      headline: string;
      canonical_url: string;
      published_at: string;
      revision_number: number;
      withdrawn_at: string | null;
      revoked_at: string | null;
    }>();
  // Live recomputation ensures stale pre-revocation snapshots cannot be approved
  const live = await recomputeTopicIntelligence(db, row.event_topic_key, nowMs);
  return {
    eventId: row.event_id,
    topicKey: row.event_topic_key,
    title: live.event?.titleZh ?? row.event_proposition,
    summary: live.event?.summaryZh ?? "",
    evidenceHash: live.evidenceHash ?? row.evidence_hash,
    credibility: live.event?.credibility ?? safeJsonParse(row.credibility_json, null),
    contradictions: live.event?.contradictions ?? safeJsonParse(row.contradictions_json, []),
    timeline: live.event?.timeline ?? safeJsonParse(row.timeline_json, []),
    canApprove:
      Boolean(live.event) &&
      !live.event?.credibility.hasContradiction &&
      !live.event?.publicationGate.blocked,
    observations: obsRes.results ?? [],
  };
}

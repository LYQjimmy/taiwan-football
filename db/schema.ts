import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const rawPosts = sqliteTable(
  "raw_posts",
  {
    rawPostId: text("raw_post_id").primaryKey(),
    source: text("source").notNull(),
    sourcePostId: text("source_post_id").notNull(),
    captionRaw: text("caption_raw"),
    mediaType: text("media_type").notNull(),
    sourcePermalink: text("source_permalink").notNull(),
    sourcePublishedAt: text("source_published_at").notNull(),
    firstSeenAt: text("first_seen_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    processed: integer("processed", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    contentHash: text("content_hash"),
    currentRevisionId: text("current_revision_id"),
    currentObservationId: text("current_observation_id").references((): AnySQLiteColumn => rawPostObservations.observationId),
    lastFetchId: text("last_fetch_id"),
    unavailableAt: text("unavailable_at"),
  },
  (table) => [
    uniqueIndex("raw_posts_source_source_post_id_unique").on(
      table.source,
      table.sourcePostId,
    ),
    index("raw_posts_source_published_idx").on(
      table.source,
      table.sourcePublishedAt,
    ),
    check(
      "raw_posts_source_check",
      sql`${table.source} IN ('fabriziorom', '433')`,
    ),
  ],
);

export const rawPostRevisions = sqliteTable(
  "raw_post_revisions",
  {
    revisionId: text("revision_id").primaryKey(),
    rawPostId: text("raw_post_id").notNull().references(() => rawPosts.rawPostId),
    revisionNumber: integer("revision_number").notNull(),
    contentHash: text("content_hash").notNull(),
    captionRaw: text("caption_raw"),
    mediaType: text("media_type").notNull(),
    sourcePermalink: text("source_permalink").notNull(),
    sourcePublishedAt: text("source_published_at").notNull(),
    observedAt: text("observed_at").notNull(),
    unavailableAt: text("unavailable_at"),
  },
  (table) => [
    uniqueIndex("raw_post_revisions_post_number_unique").on(
      table.rawPostId,
      table.revisionNumber,
    ),
    uniqueIndex("raw_post_revisions_post_hash_unique").on(
      table.rawPostId,
      table.contentHash,
    ),
    index("raw_post_revisions_post_observed_idx").on(
      table.rawPostId,
      table.observedAt,
    ),
  ],
);

export const rawPostObservations = sqliteTable(
  "raw_post_observations",
  {
    observationId: text("observation_id").primaryKey(),
    rawPostId: text("raw_post_id").notNull().references(() => rawPosts.rawPostId),
    revisionId: text("revision_id").notNull().references(() => rawPostRevisions.revisionId),
    seq: integer("seq").notNull(),
    operationId: text("operation_id").notNull(),
    kind: text("kind").notNull(),
    observedAt: text("observed_at").notNull(),
  },
  (t) => [
    uniqueIndex("observation_post_seq").on(t.rawPostId, t.seq),
    uniqueIndex("observation_post_operation").on(t.rawPostId, t.operationId),
    check("observation_seq_positive", sql`${t.seq} > 0 AND typeof(${t.seq}) = 'integer'`),
    check("observation_kind", sql`${t.kind} IN ('baseline','content','unavailable','withdrawn','revoked','restored')`),
  ],
);

export const processingRuns = sqliteTable(
  "processing_runs",
  {
    runId: text("run_id").primaryKey(),
    rawPostId: text("raw_post_id").notNull().references(() => rawPosts.rawPostId),
    revisionId: text("revision_id").notNull().references(() => rawPostRevisions.revisionId),
    inputObservationId: text("input_observation_id").references(() => rawPostObservations.observationId),
    inputContentHash: text("input_content_hash").notNull(),
    pipelineVersion: text("pipeline_version").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    status: text("status").notNull(),
    retryCount: integer("retry_count").notNull().default(0),
    nextRetryAt: text("next_retry_at"),
    errorClass: text("error_class"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    startedAt: text("started_at"),
    completedAt: text("completed_at"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("processing_runs_revision_pipeline_unique").on(
      table.revisionId,
      table.pipelineVersion,
    ),
    index("processing_runs_retry_idx").on(table.status, table.nextRetryAt),
    check(
      "processing_runs_status_check",
      sql`${table.status} IN ('pending','processing','succeeded','failed','retryable','needs_review')`,
    ),
  ],
);

export const sourceAssertions = sqliteTable(
  "source_assertions",
  {
    assertionId: text("assertion_id").primaryKey(),
    rawPostId: text("raw_post_id").notNull().references(() => rawPosts.rawPostId),
    revisionId: text("revision_id").notNull().references(() => rawPostRevisions.revisionId),
    source: text("source").notNull(),
    observationId: text("observation_id").references(() => rawPostObservations.observationId),
    assertionType: text("assertion_type").notNull(),
    subjectText: text("subject_text").notNull(),
    predicate: text("predicate").notNull(),
    objectText: text("object_text"),
    modality: text("modality").notNull(),
    evidenceExcerpt: text("evidence_excerpt").notNull(),
    confidence: real("confidence").notNull(),
    normalizedJson: text("normalized_json"),
    assertionStatus: text("assertion_status").notNull().default("active"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("assertions_observation_status").on(table.observationId, table.assertionStatus),
    index("source_assertions_revision_idx").on(table.revisionId),
    index("source_assertions_status_idx").on(table.assertionStatus),
    check(
      "source_assertions_status_check",
      sql`${table.assertionStatus} IN ('active','superseded','contradicted','retracted','needs_review')`,
    ),
  ],
);

export const assertionStatusHistory = sqliteTable(
  "assertion_status_history",
  {
    historyId: text("history_id").primaryKey(),
    assertionId: text("assertion_id").notNull().references(() => sourceAssertions.assertionId),
    causeObservationId: text("cause_observation_id").references(() => rawPostObservations.observationId),
    previousStatus: text("previous_status"),
    nextStatus: text("next_status").notNull(),
    reason: text("reason").notNull(),
    processingRunId: text("processing_run_id").references(() => processingRuns.runId),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index("assertion_status_history_assertion_idx").on(table.assertionId)],
);

export const newsEvents = sqliteTable(
  "news_events",
  {
    eventId: text("event_id").primaryKey(),
    category: text("category").notNull(),
    subcategory: text("subcategory"),
    eventState: text("event_state").notNull(),
    transferStatus: text("transfer_status"),
    bidStatus: text("bid_status"),
    transferOutcome: text("transfer_outcome"),
    agreementScope: text("agreement_scope"),
    officialBasis: text("official_basis"),
    transferFeeJson: text("transfer_fee_json"),
    contractLength: text("contract_length"),
    primarySource: text("primary_source").notNull(),
    personText: text("person_text"),
    fromClubText: text("from_club_text"),
    toClubText: text("to_club_text"),
    competitionText: text("competition_text"),
    transferWindow: text("transfer_window"),
    eventProposition: text("event_proposition").notNull(),
    eventKey: text("event_key").notNull(),
    firstSourcePublishedAt: text("first_source_published_at").notNull(),
    lastSourcePublishedAt: text("last_source_published_at").notNull(),
    reviewState: text("review_state").notNull(),
    mergedIntoEventId: text("merged_into_event_id"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("news_events_match_idx").on(
      table.eventKey,
      table.transferWindow,
      table.mergedIntoEventId,
    ),
    check(
      "news_events_category_check",
      sql`${table.category} IN ('transfer','personnel','major_news')`,
    ),
  ],
);

export const eventSources = sqliteTable(
  "event_sources",
  {
    eventId: text("event_id").notNull().references(() => newsEvents.eventId),
    rawPostId: text("raw_post_id").notNull().references(() => rawPosts.rawPostId),
    assertionId: text("assertion_id").notNull().references(() => sourceAssertions.assertionId),
    sourceRole: text("source_role").notNull(),
    mergeConfidence: real("merge_confidence").notNull(),
    addedAt: text("added_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    primaryKey({ columns: [table.eventId, table.assertionId] }),
    index("event_sources_raw_post_idx").on(table.rawPostId),
  ],
);

export const eventMergeHistory = sqliteTable(
  "event_merge_history",
  {
    mergeId: text("merge_id").primaryKey(),
    sourceEventId: text("source_event_id").notNull().references(() => newsEvents.eventId),
    targetEventId: text("target_event_id").notNull().references(() => newsEvents.eventId),
    mergeReason: text("merge_reason").notNull(),
    mergeConfidence: real("merge_confidence").notNull(),
    automated: integer("automated", { mode: "boolean" }).notNull().default(true),
    pipelineVersion: text("pipeline_version").notNull(),
    processingRunId: text("processing_run_id").references(() => processingRuns.runId),
    priorStateJson: text("prior_state_json").notNull(),
    reversedAt: text("reversed_at"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index("event_merge_history_target_idx").on(table.targetEventId)],
);

export const newsArticles = sqliteTable(
  "news_articles",
  {
    articleId: text("article_id").primaryKey(),
    eventId: text("event_id").notNull().references(() => newsEvents.eventId),
    language: text("language").notNull().default("zh-Hant-TW"),
    currentRevisionNumber: integer("current_revision_number").notNull(),
    articleStatus: text("article_status").notNull(),
    publishedAt: text("published_at"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("news_articles_event_unique").on(table.eventId),
    index("news_articles_public_idx").on(table.articleStatus, table.publishedAt),
  ],
);

export const articleRevisions = sqliteTable(
  "article_revisions",
  {
    articleRevisionId: text("article_revision_id").primaryKey(),
    articleId: text("article_id").notNull().references(() => newsArticles.articleId),
    revisionNumber: integer("revision_number").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    body: text("body"),
    articleStatus: text("article_status").notNull(),
    usedAssertionIdsJson: text("used_assertion_ids_json").notNull(),
    previousRevisionId: text("previous_revision_id"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    generatedAt: text("generated_at").notNull(),
    publishedAt: text("published_at"),
    publicSnapshotJson: text("public_snapshot_json"),
  },
  (table) => [
    uniqueIndex("article_revisions_article_number_unique").on(
      table.articleId,
      table.revisionNumber,
    ),
  ],
);

export const articleEvidence = sqliteTable(
  "article_evidence",
  {
    articleRevisionId: text("article_revision_id").notNull().references(() => articleRevisions.articleRevisionId),
    assertionId: text("assertion_id").notNull().references(() => sourceAssertions.assertionId),
    supportedClaim: text("supported_claim").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.articleRevisionId, table.assertionId] }),
  ],
);

export const sourceHealth = sqliteTable("source_health", {
  source: text("source").primaryKey(),
  lastAttemptAt: text("last_attempt_at"),
  lastSuccessAt: text("last_success_at"),
  lastErrorClass: text("last_error_class"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  watermarkPostId: text("watermark_post_id"),
  watermarkPublishedAt: text("watermark_published_at"),
  nextCursor: text("next_cursor"),
  possibleGap: integer("possible_gap", { mode: "boolean" }).notNull().default(false),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pipelineHealth = sqliteTable("pipeline_health", {
  pipelineName: text("pipeline_name").primaryKey(),
  lastAttemptAt: text("last_attempt_at"),
  lastSuccessAt: text("last_success_at"),
  lastErrorClass: text("last_error_class"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  pendingBacklog: integer("pending_backlog").notNull().default(0),
  retryableFailures: integer("retryable_failures").notNull().default(0),
  needsReviewCount: integer("needs_review_count").notNull().default(0),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pipelineLeases = sqliteTable("pipeline_leases", {
  leaseName: text("lease_name").primaryKey(),
  ownerToken: text("owner_token").notNull(),
  expiresAt: text("expires_at").notNull(),
  acquiredAt: text("acquired_at").notNull(),
});

export const competitions = sqliteTable(
  "competitions",
  {
    competitionId: text("competition_id").primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    nameZh: text("name_zh").notNull(),
    category: text("category").notNull(),
    displayOrder: integer("display_order").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    apiFootballId: integer("api_football_id"),
    footballDataCode: text("football_data_code"),
    logoUrl: text("logo_url"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("competitions_slug_unique").on(table.slug),
    uniqueIndex("competitions_api_football_id_unique").on(table.apiFootballId),
    uniqueIndex("competitions_football_data_code_unique").on(table.footballDataCode),
    index("competitions_navigation_idx").on(
      table.enabled,
      table.category,
      table.displayOrder,
    ),
    check(
      "competitions_category_check",
      sql`${table.category} IN ('domestic_league','uefa_club','national_team')`,
    ),
  ],
);

export const teams = sqliteTable(
  "teams",
  {
    teamId: text("team_id").primaryKey(),
    canonicalKey: text("canonical_key").notNull(),
    name: text("name").notNull(),
    nameZh: text("name_zh"),
    logoUrl: text("logo_url"),
    apiFootballId: text("api_football_id"),
    footballDataId: text("football_data_id"),
    translationStatus: text("translation_status").notNull().default("missing"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("teams_canonical_key_unique").on(table.canonicalKey),
    uniqueIndex("teams_api_football_id_unique").on(table.apiFootballId),
    uniqueIndex("teams_football_data_id_unique").on(table.footballDataId),
    index("teams_translation_status_idx").on(table.translationStatus),
    check(
      "teams_translation_status_check",
      sql`${table.translationStatus} IN ('verified','missing')`,
    ),
  ],
);

export const fixtures = sqliteTable(
  "fixtures",
  {
    fixtureId: text("fixture_id").primaryKey(),
    apiFootballFixtureId: text("api_football_fixture_id"),
    footballDataMatchId: text("football_data_match_id"),
    competitionId: text("competition_id").notNull().references(() => competitions.competitionId),
    homeTeamId: text("home_team_id").notNull().references(() => teams.teamId),
    awayTeamId: text("away_team_id").notNull().references(() => teams.teamId),
    kickoffAt: text("kickoff_at").notNull(),
    status: text("status").notNull(),
    round: text("round"),
    primaryProvider: text("primary_provider").notNull(),
    providerUpdatedAt: text("provider_updated_at"),
    lastSyncedAt: text("last_synced_at").notNull(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("fixtures_api_football_id_unique").on(table.apiFootballFixtureId),
    uniqueIndex("fixtures_football_data_id_unique").on(table.footballDataMatchId),
    index("fixtures_competition_status_kickoff_idx").on(
      table.competitionId,
      table.status,
      table.kickoffAt,
    ),
    index("fixtures_home_team_idx").on(table.homeTeamId),
    index("fixtures_away_team_idx").on(table.awayTeamId),
    check(
      "fixtures_status_check",
      sql`${table.status} IN ('scheduled','postponed','cancelled','suspended','in_progress','finished')`,
    ),
    check(
      "fixtures_primary_provider_check",
      sql`${table.primaryProvider} IN ('api_football','football_data')`,
    ),
    check("fixtures_distinct_teams_check", sql`${table.homeTeamId} <> ${table.awayTeamId}`),
  ],
);

export const fixtureSyncRuns = sqliteTable(
  "fixture_sync_runs",
  {
    runId: text("run_id").primaryKey(),
    startedAt: text("started_at").notNull(),
    completedAt: text("completed_at").notNull(),
    status: text("status").notNull(),
    windowFrom: text("window_from").notNull(),
    windowTo: text("window_to").notNull(),
    apiFootballRequests: integer("api_football_requests").notNull().default(0),
    footballDataRequests: integer("football_data_requests").notNull().default(0),
    competitionsSucceeded: integer("competitions_succeeded").notNull().default(0),
    competitionsFailed: integer("competitions_failed").notNull().default(0),
    fixturesReceived: integer("fixtures_received").notNull().default(0),
    errorSummary: text("error_summary"),
    // Governed Ingest whole-payload digest (drizzle/0007_fixture_sync_run_payload_digest.sql).
    // Nullable: historical rows stay NULL and are never a legal replay.
    payloadDigest: text("payload_digest"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("fixture_sync_runs_completed_idx").on(table.completedAt),
    check(
      "fixture_sync_runs_status_check",
      sql`${table.status} IN ('succeeded','partial','failed')`,
    ),
  ],
);

// Per-competition sync state. `last_succeeded_at` is the public
// `last_synced_at`; `last_data_received_at` records the last run that produced
// at least one successful provider result (including legitimate empty data).
// All timestamps are nullable because `NULL` means "never observed"; they are
// never backfilled from run-wide history.
export const competitionSyncState = sqliteTable(
  "competition_sync_state",
  {
    competitionId: text("competition_id")
      .primaryKey()
      .references(() => competitions.competitionId),
    lastAttemptedAt: text("last_attempted_at"),
    lastSucceededAt: text("last_succeeded_at"),
    lastDataReceivedAt: text("last_data_received_at"),
    lastAttemptStatus: text("last_attempt_status"),
    lastErrorSummary: text("last_error_summary"),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    check(
      "competition_sync_state_status_check",
      sql`${table.lastAttemptStatus} IN ('succeeded','partial','failed')`,
    ),
  ],
);

// Daily quota ledger. One row per provider and UTC quota day. The row is
// created by the first claim of the day (bootstrap), never by a read.
export const quotaLedger = sqliteTable(
  "quota_ledger",
  {
    provider: text("provider").notNull(),
    quotaDay: text("quota_day").notNull(),
    enforcement: text("enforcement").notNull(),
    limitTotal: integer("limit_total"),
    used: integer("used").notNull().default(0),
    reserved: integer("reserved").notNull().default(0),
    externalUpper: integer("external_upper").notNull().default(0),
    unusedReturned: integer("unused_returned").notNull().default(0),
    usedSchedule: integer("used_schedule").notNull().default(0),
    usedRetry: integer("used_retry").notNull().default(0),
    usedManual: integer("used_manual").notNull().default(0),
    reservedSchedule: integer("reserved_schedule").notNull().default(0),
    reservedRetry: integer("reserved_retry").notNull().default(0),
    reservedManual: integer("reserved_manual").notNull().default(0),
    providerUsed: integer("provider_used"),
    providerLimitSeen: integer("provider_limit_seen"),
    observedAt: text("observed_at"),
    observationSource: text("observation_source"),
    overcommitted: integer("overcommitted").notNull().default(0),
    counterMismatch: integer("counter_mismatch").notNull().default(0),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.quotaDay] }),
    check(
      "quota_ledger_provider_check",
      sql`${table.provider} IN ('api_football','football_data')`,
    ),
    check(
      "quota_ledger_enforcement_check",
      sql`${table.enforcement} IN ('daily','rate_only')`,
    ),
    check(
      "quota_ledger_observation_source_check",
      sql`${table.observationSource} IS NULL OR ${table.observationSource} IN ('status','header','config','claim')`,
    ),
    check(
      "quota_ledger_non_negative_check",
      sql`${table.used} >= 0 AND ${table.reserved} >= 0
        AND ${table.externalUpper} >= 0 AND ${table.unusedReturned} >= 0
        AND ${table.usedSchedule} >= 0 AND ${table.usedRetry} >= 0
        AND ${table.usedManual} >= 0 AND ${table.reservedSchedule} >= 0
        AND ${table.reservedRetry} >= 0 AND ${table.reservedManual} >= 0`,
    ),
    check(
      "quota_ledger_flags_check",
      sql`${table.overcommitted} IN (0,1) AND ${table.counterMismatch} IN (0,1)`,
    ),
    // An external client or a limit decrease can leave committed usage above
    // the limit. That state must stay representable (and block new claims),
    // instead of raising a constraint error on the observation write.
    check(
      "quota_ledger_committed_check",
      sql`${table.overcommitted} = 1 OR ${table.limitTotal} IS NULL
        OR ${table.used} + ${table.reserved} + ${table.externalUpper} <= ${table.limitTotal}`,
    ),
    check(
      "quota_ledger_daily_limit_check",
      sql`${table.enforcement} = 'rate_only' OR ${table.limitTotal} IS NOT NULL
        OR ${table.used} + ${table.reserved} + ${table.externalUpper} = 0`,
    ),
  ],
);

// One envelope per run instance and phase. `lease_epoch` stores the lease
// fence (pipeline_leases.acquired_at) that created the reservation.
export const quotaReservations = sqliteTable(
  "quota_reservations",
  {
    reservationId: text("reservation_id").primaryKey(),
    provider: text("provider").notNull(),
    quotaDay: text("quota_day").notNull(),
    purpose: text("purpose").notNull(),
    phase: text("phase").notNull(),
    ownerToken: text("owner_token").notNull(),
    leaseEpoch: text("lease_epoch").notNull(),
    requested: integer("requested").notNull(),
    requestDigest: text("request_digest").notNull(),
    planDigest: text("plan_digest"),
    planItems: text("plan_items"),
    settlementDigest: text("settlement_digest"),
    consumed: integer("consumed"),
    providerRemainingAfter: integer("provider_remaining_after"),
    state: text("state").notNull(),
    debited: integer("debited").notNull().default(0),
    ledgerAppliedAt: text("ledger_applied_at"),
    runId: text("run_id"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    expiresAt: text("expires_at").notNull(),
    settledAt: text("settled_at"),
  },
  (table) => [
    uniqueIndex("quota_reservations_owner_phase_idx").on(
      table.ownerToken,
      table.phase,
    ),
    index("quota_reservations_open_idx").on(table.state, table.expiresAt),
    index("quota_reservations_day_idx").on(
      table.provider,
      table.quotaDay,
      table.state,
    ),
    foreignKey({
      columns: [table.provider, table.quotaDay],
      foreignColumns: [quotaLedger.provider, quotaLedger.quotaDay],
      name: "quota_reservations_ledger_fk",
    }),
    check(
      "quota_reservations_purpose_check",
      sql`${table.purpose} IN ('schedule','retry','manual')`,
    ),
    check(
      "quota_reservations_phase_check",
      sql`${table.phase} IN ('catalog','fixtures')`,
    ),
    check("quota_reservations_requested_check", sql`${table.requested} > 0`),
    check(
      "quota_reservations_consumed_check",
      sql`${table.consumed} IS NULL OR (${table.consumed} >= 0 AND ${table.consumed} <= ${table.requested})`,
    ),
    check(
      "quota_reservations_state_check",
      sql`${table.state} IN ('reserved','settled')`,
    ),
    check(
      "quota_reservations_debited_check",
      sql`${table.debited} IN (0,1)`,
    ),
    check(
      "quota_reservations_plan_check",
      sql`${table.phase} = 'catalog'
        OR (${table.planDigest} IS NOT NULL AND ${table.planItems} IS NOT NULL)`,
    ),
    // A reserved envelope carries no settlement data. A settled envelope
    // carries all of it; `ledger_applied_at` is written by the settlement
    // trigger in the same transaction as `state = 'settled'`.
    check(
      "quota_reservations_reserved_shape_check",
      sql`${table.state} = 'settled'
        OR (${table.consumed} IS NULL AND ${table.settledAt} IS NULL
            AND ${table.ledgerAppliedAt} IS NULL AND ${table.runId} IS NULL
            AND ${table.settlementDigest} IS NULL
            AND ${table.providerRemainingAfter} IS NULL)`,
    ),
    check(
      "quota_reservations_settled_shape_check",
      sql`${table.state} = 'reserved'
        OR (${table.consumed} IS NOT NULL AND ${table.settledAt} IS NOT NULL
            AND ${table.runId} IS NOT NULL AND ${table.settlementDigest} IS NOT NULL
            AND ${table.debited} = 1)`,
    ),
  ],
);

// In-transaction assertion primitive (G-01). `db.batch()` rolls back on an
// error, not on a statement that matches zero rows, so a guarded settlement
// appends `INSERT INTO quota_ledger_assertions (id) SELECT 1 WHERE <invalid>`.
// The CHECK rejects the insert only when the complete envelope set is invalid,
// which aborts the whole batch instead of committing a partial settlement.
// The table is intentionally never populated.
export const quotaLedgerAssertions = sqliteTable(
  "quota_ledger_assertions",
  {
    id: integer("id").primaryKey(),
  },
  // `1 = 0` is deliberate: no row can ever satisfy it, so any INSERT that
  // produces a row aborts the enclosing batch. The column exists only because
  // a SQLite table needs one.
  () => [check("quota_ledger_assertions_no_rows_check", sql`1 = 0`)],
);

// Additive multi-source news intelligence persistence (migration 0008).
// Preserves 0000-0007 history and shares news_events / news_articles /
// article_revisions as the single unified public publishing system.
export const newsSourceRegistry = sqliteTable(
  "news_source_registry",
  {
    sourceId: text("source_id").primaryKey(),
    displayName: text("display_name").notNull(),
    displayNameZh: text("display_name_zh").notNull(),
    providerKind: text("provider_kind").notNull(),
    reliabilityTier: text("reliability_tier").notNull(),
    authorizationScope: text("authorization_scope").notNull(),
    grantRef: text("grant_ref"),
    expiresAt: text("expires_at"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    status: text("status").notNull().default("candidate"),
    prohibited: integer("prohibited", { mode: "boolean" }).notNull().default(false),
    allowedDomainsJson: text("allowed_domains_json").notNull().default("[]"),
    isSyndicationRisk: integer("is_syndication_risk", { mode: "boolean" }).notNull().default(false),
    notesZh: text("notes_zh").notNull().default(""),
    revokedAt: text("revoked_at"),
    revokedReason: text("revoked_reason"),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    check(
      "news_source_registry_provider_kind_check",
      sql`${table.providerKind} IN ('official_website','rss','licensed_api','meta','ai_search')`,
    ),
    check(
      "news_source_registry_reliability_check",
      sql`${table.reliabilityTier} IN ('official','tier_1_media','tier_2_media','aggregator','ai_discovery')`,
    ),
    check(
      "news_source_registry_scope_check",
      sql`${table.authorizationScope} IN ('none','metadata_only','summary_with_attribution','full_syndication')`,
    ),
    check(
      "news_source_registry_status_check",
      sql`${table.status} IN ('disabled','candidate','active','suspended','revoked','prohibited')`,
    ),
  ],
);

export const newsIntelObservations = sqliteTable(
  "news_intel_observations",
  {
    observationId: text("observation_id").primaryKey(),
    eventId: text("event_id").references(() => newsEvents.eventId),
    eventTopicKey: text("event_topic_key").notNull(),
    sourceId: text("source_id")
      .notNull()
      .references(() => newsSourceRegistry.sourceId),
    providerKind: text("provider_kind").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    contentHash: text("content_hash").notNull(),
    publishedAt: text("published_at").notNull(),
    observedAt: text("observed_at").notNull(),
    headline: text("headline").notNull(),
    excerpt: text("excerpt").notNull(),
    language: text("language").notNull().default("en"),
    category: text("category").notNull(),
    playersJson: text("players_json").notNull().default("[]"),
    clubsJson: text("clubs_json").notNull().default("[]"),
    competitionsJson: text("competitions_json").notNull().default("[]"),
    originSourceId: text("origin_source_id"),
    citedPrimaryUrl: text("cited_primary_url"),
    citedReporter: text("cited_reporter"),
    repostOfObservationId: text("repost_of_observation_id"),
    originUnverified: integer("origin_unverified", { mode: "boolean" }).notNull().default(false),
    grantRef: text("grant_ref"),
    claimJson: text("claim_json").notNull(),
    revisionNumber: integer("revision_number").notNull().default(1),
    withdrawnAt: text("withdrawn_at"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("news_intel_observations_topic_idx").on(
      table.eventTopicKey,
      table.publishedAt,
    ),
    index("news_intel_observations_source_idx").on(
      table.sourceId,
      table.publishedAt,
    ),
    index("news_intel_observations_event_idx").on(table.eventId),
    check(
      "news_intel_observations_category_check",
      sql`${table.category} IN ('transfer','personnel','major_news')`,
    ),
  ],
);

export const newsEventIntelligence = sqliteTable(
  "news_event_intelligence",
  {
    eventId: text("event_id")
      .primaryKey()
      .references(() => newsEvents.eventId),
    eventTopicKey: text("event_topic_key").notNull(),
    credibilityGrade: text("credibility_grade").notNull(),
    independentSourceCount: integer("independent_source_count").notNull(),
    totalObservationCount: integer("total_observation_count").notNull(),
    syndicationCollapsedCount: integer("syndication_collapsed_count").notNull(),
    hasOfficialConfirmation: integer("has_official_confirmation", { mode: "boolean" })
      .notNull()
      .default(false),
    hasContradiction: integer("has_contradiction", { mode: "boolean" })
      .notNull()
      .default(false),
    isSingleSource: integer("is_single_source", { mode: "boolean" })
      .notNull()
      .default(true),
    publicationDecision: text("publication_decision").notNull(),
    independentClustersJson: text("independent_clusters_json").notNull(),
    contradictionsJson: text("contradictions_json").notNull(),
    timelineJson: text("timeline_json").notNull(),
    originalSourcesJson: text("original_sources_json").notNull(),
    credibilityJson: text("credibility_json").notNull(),
    publicationGateJson: text("publication_gate_json").notNull(),
    evidenceHash: text("evidence_hash").notNull(),
    evaluatedAt: text("evaluated_at").notNull(),
  },
  (table) => [
    uniqueIndex("news_event_intelligence_topic_unique").on(table.eventTopicKey),
    check(
      "news_event_intelligence_grade_check",
      sql`${table.credibilityGrade} IN ('official_confirmed','high_credibility','credible','unverified','disputed')`,
    ),
    check(
      "news_event_intelligence_decision_check",
      sql`${table.publicationDecision} IN ('auto_publish_eligible','human_review_required','blocked')`,
    ),
  ],
);

// Additive editorial guides & broadcast overrides (migration 0009).
// Enables zero-redeploy D1 editorial updates and evidence-checked broadcast overrides
// with graceful degradation back to built-in baseline data when 0009 is not yet applied.
export const editorialGuides = sqliteTable(
  "editorial_guides",
  {
    guideId: text("guide_id").primaryKey(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    subtitle: text("subtitle").notNull(),
    summary: text("summary").notNull(),
    category: text("category").notNull(),
    status: text("status").notNull().default("draft"),
    competitionSlugsJson: text("competition_slugs_json").notNull().default("[]"),
    teamKeysJson: text("team_keys_json").notNull().default("[]"),
    tagsJson: text("tags_json").notNull().default("[]"),
    keyTakeawaysJson: text("key_takeaways_json").notNull().default("[]"),
    markdownBody: text("markdown_body").notNull(),
    readingMinutes: integer("reading_minutes").notNull().default(3),
    publishedAt: text("published_at"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("editorial_guides_slug_unique").on(table.slug),
    index("editorial_guides_public_idx").on(
      table.status,
      table.category,
      table.publishedAt,
    ),
    check(
      "editorial_guides_category_check",
      sql`${table.category} IN ('match_preview', 'late_night_guide', 'column')`,
    ),
    check(
      "editorial_guides_status_check",
      sql`${table.status} IN ('draft', 'published', 'archived')`,
    ),
    check(
      "editorial_guides_published_at_check",
      sql`${table.status} <> 'published' OR ${table.publishedAt} IS NOT NULL`,
    ),
  ],
);

export const broadcastOverrides = sqliteTable(
  "broadcast_overrides",
  {
    overrideId: text("override_id").primaryKey(),
    scopeKind: text("scope_kind").notNull(),
    targetKey: text("target_key").notNull(),
    platformsJson: text("platforms_json").notNull(),
    shortLabelZh: text("short_label_zh").notNull(),
    disclaimerZh: text("disclaimer_zh"),
    season: text("season"),
    rightsHolderZh: text("rights_holder_zh"),
    coverageScopeZh: text("coverage_scope_zh"),
    sourceUrl: text("source_url"),
    verifiedAt: text("verified_at"),
    active: integer("active").notNull().default(1),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("broadcast_overrides_scope_target_unique").on(
      table.scopeKind,
      table.targetKey,
    ),
    index("broadcast_overrides_active_idx").on(table.active, table.scopeKind),
    check(
      "broadcast_overrides_scope_check",
      sql`${table.scopeKind} IN ('competition', 'fixture')`,
    ),
    check(
      "broadcast_overrides_active_check",
      sql`${table.active} IN (0, 1)`,
    ),
  ],
);

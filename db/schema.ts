import { sql } from "drizzle-orm";
import {
  check,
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

export const processingRuns = sqliteTable(
  "processing_runs",
  {
    runId: text("run_id").primaryKey(),
    rawPostId: text("raw_post_id").notNull().references(() => rawPosts.rawPostId),
    revisionId: text("revision_id").notNull().references(() => rawPostRevisions.revisionId),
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

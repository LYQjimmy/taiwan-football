ALTER TABLE raw_posts ADD content_hash text;
--> statement-breakpoint
ALTER TABLE raw_posts ADD current_revision_id text;
--> statement-breakpoint
ALTER TABLE raw_posts ADD unavailable_at text;
--> statement-breakpoint
CREATE INDEX raw_posts_source_published_idx ON raw_posts(source, source_published_at);
--> statement-breakpoint
CREATE TABLE raw_post_revisions (
  revision_id text PRIMARY KEY NOT NULL, raw_post_id text NOT NULL, revision_number integer NOT NULL,
  content_hash text NOT NULL, caption_raw text, media_type text NOT NULL, source_permalink text NOT NULL,
  source_published_at text NOT NULL, observed_at text NOT NULL, unavailable_at text,
  FOREIGN KEY(raw_post_id) REFERENCES raw_posts(raw_post_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX raw_post_revisions_post_number_unique ON raw_post_revisions(raw_post_id, revision_number);
--> statement-breakpoint
CREATE UNIQUE INDEX raw_post_revisions_post_hash_unique ON raw_post_revisions(raw_post_id, content_hash);
--> statement-breakpoint
CREATE INDEX raw_post_revisions_post_observed_idx ON raw_post_revisions(raw_post_id, observed_at);
--> statement-breakpoint
CREATE TABLE processing_runs (
  run_id text PRIMARY KEY NOT NULL, raw_post_id text NOT NULL, revision_id text NOT NULL,
  input_content_hash text NOT NULL, pipeline_version text NOT NULL, provider text NOT NULL, model text NOT NULL,
  prompt_version text NOT NULL, schema_version text NOT NULL, status text NOT NULL,
  retry_count integer DEFAULT 0 NOT NULL, next_retry_at text, error_class text,
  input_tokens integer, output_tokens integer, started_at text, completed_at text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY(raw_post_id) REFERENCES raw_posts(raw_post_id),
  FOREIGN KEY(revision_id) REFERENCES raw_post_revisions(revision_id),
  CHECK(status IN ('pending','processing','succeeded','failed','retryable','needs_review'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX processing_runs_revision_pipeline_unique ON processing_runs(revision_id, pipeline_version);
--> statement-breakpoint
CREATE INDEX processing_runs_retry_idx ON processing_runs(status, next_retry_at);
--> statement-breakpoint
CREATE TABLE source_assertions (
  assertion_id text PRIMARY KEY NOT NULL, raw_post_id text NOT NULL, revision_id text NOT NULL, source text NOT NULL,
  assertion_type text NOT NULL, subject_text text NOT NULL, predicate text NOT NULL, object_text text,
  modality text NOT NULL, evidence_excerpt text NOT NULL, confidence real NOT NULL, normalized_json text,
  assertion_status text DEFAULT 'active' NOT NULL, created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY(raw_post_id) REFERENCES raw_posts(raw_post_id), FOREIGN KEY(revision_id) REFERENCES raw_post_revisions(revision_id),
  CHECK(assertion_status IN ('active','superseded','contradicted','retracted','needs_review'))
);
--> statement-breakpoint
CREATE INDEX source_assertions_revision_idx ON source_assertions(revision_id);
--> statement-breakpoint
CREATE INDEX source_assertions_status_idx ON source_assertions(assertion_status);
--> statement-breakpoint
CREATE TABLE assertion_status_history (
  history_id text PRIMARY KEY NOT NULL, assertion_id text NOT NULL, previous_status text, next_status text NOT NULL,
  reason text NOT NULL, processing_run_id text, created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY(assertion_id) REFERENCES source_assertions(assertion_id), FOREIGN KEY(processing_run_id) REFERENCES processing_runs(run_id)
);
--> statement-breakpoint
CREATE INDEX assertion_status_history_assertion_idx ON assertion_status_history(assertion_id);
--> statement-breakpoint
CREATE TABLE news_events (
  event_id text PRIMARY KEY NOT NULL, category text NOT NULL, subcategory text, event_state text NOT NULL,
  transfer_status text, bid_status text, transfer_outcome text, agreement_scope text, official_basis text,
  transfer_fee_json text, contract_length text, primary_source text NOT NULL, person_text text,
  from_club_text text, to_club_text text, competition_text text, transfer_window text,
  event_proposition text NOT NULL, event_key text NOT NULL, first_source_published_at text NOT NULL,
  last_source_published_at text NOT NULL, review_state text NOT NULL, merged_into_event_id text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CHECK(category IN ('transfer','personnel','major_news'))
);
--> statement-breakpoint
CREATE INDEX news_events_match_idx ON news_events(event_key, transfer_window, merged_into_event_id);
--> statement-breakpoint
CREATE TABLE event_sources (
  event_id text NOT NULL, raw_post_id text NOT NULL, assertion_id text NOT NULL, source_role text NOT NULL,
  merge_confidence real NOT NULL, added_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY(event_id, assertion_id), FOREIGN KEY(event_id) REFERENCES news_events(event_id),
  FOREIGN KEY(raw_post_id) REFERENCES raw_posts(raw_post_id), FOREIGN KEY(assertion_id) REFERENCES source_assertions(assertion_id)
);
--> statement-breakpoint
CREATE INDEX event_sources_raw_post_idx ON event_sources(raw_post_id);
--> statement-breakpoint
CREATE TABLE event_merge_history (
  merge_id text PRIMARY KEY NOT NULL, source_event_id text NOT NULL, target_event_id text NOT NULL,
  merge_reason text NOT NULL, merge_confidence real NOT NULL, automated integer DEFAULT true NOT NULL,
  pipeline_version text NOT NULL, processing_run_id text, prior_state_json text NOT NULL, reversed_at text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, FOREIGN KEY(source_event_id) REFERENCES news_events(event_id),
  FOREIGN KEY(target_event_id) REFERENCES news_events(event_id), FOREIGN KEY(processing_run_id) REFERENCES processing_runs(run_id)
);
--> statement-breakpoint
CREATE INDEX event_merge_history_target_idx ON event_merge_history(target_event_id);
--> statement-breakpoint
CREATE TABLE news_articles (
  article_id text PRIMARY KEY NOT NULL, event_id text NOT NULL, language text DEFAULT 'zh-Hant-TW' NOT NULL,
  current_revision_number integer NOT NULL, article_status text NOT NULL, published_at text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY(event_id) REFERENCES news_events(event_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX news_articles_event_unique ON news_articles(event_id);
--> statement-breakpoint
CREATE INDEX news_articles_public_idx ON news_articles(article_status, published_at);
--> statement-breakpoint
CREATE TABLE article_revisions (
  article_revision_id text PRIMARY KEY NOT NULL, article_id text NOT NULL, revision_number integer NOT NULL,
  title text NOT NULL, summary text NOT NULL, body text, article_status text NOT NULL,
  used_assertion_ids_json text NOT NULL, previous_revision_id text, provider text NOT NULL, model text NOT NULL,
  prompt_version text NOT NULL, schema_version text NOT NULL, generated_at text NOT NULL, published_at text,
  FOREIGN KEY(article_id) REFERENCES news_articles(article_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX article_revisions_article_number_unique ON article_revisions(article_id, revision_number);
--> statement-breakpoint
CREATE TABLE article_evidence (
  article_revision_id text NOT NULL, assertion_id text NOT NULL, supported_claim text NOT NULL,
  PRIMARY KEY(article_revision_id, assertion_id), FOREIGN KEY(article_revision_id) REFERENCES article_revisions(article_revision_id),
  FOREIGN KEY(assertion_id) REFERENCES source_assertions(assertion_id)
);
--> statement-breakpoint
CREATE TABLE source_health (
  source text PRIMARY KEY NOT NULL, last_attempt_at text, last_success_at text, last_error_class text,
  consecutive_failures integer DEFAULT 0 NOT NULL, watermark_post_id text, watermark_published_at text,
  next_cursor text, possible_gap integer DEFAULT false NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE pipeline_health (
  pipeline_name text PRIMARY KEY NOT NULL, last_attempt_at text, last_success_at text, last_error_class text,
  consecutive_failures integer DEFAULT 0 NOT NULL, pending_backlog integer DEFAULT 0 NOT NULL,
  retryable_failures integer DEFAULT 0 NOT NULL, needs_review_count integer DEFAULT 0 NOT NULL,
  updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE pipeline_leases (
  lease_name text PRIMARY KEY NOT NULL, owner_token text NOT NULL, expires_at text NOT NULL, acquired_at text NOT NULL
);

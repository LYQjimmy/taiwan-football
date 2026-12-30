-- v1.3 D1 Extension Draft (NOT APPLIED; keep drizzle/0000-0008 intact until human release approval)
-- Aligns with `lib/editorial/guides.ts` (`EditorialGuide`) and `lib/matches/broadcast.ts` (`BroadcastOverrideEntry`).
-- Apply ONLY via authorized release workflow after v1.3 schema review.

CREATE TABLE IF NOT EXISTS `editorial_guides` (
  `guide_id` text PRIMARY KEY NOT NULL,
  `slug` text NOT NULL,
  `title` text NOT NULL,
  `subtitle` text NOT NULL,
  `summary` text NOT NULL,
  `category` text NOT NULL,
  `status` text DEFAULT 'draft' NOT NULL,
  `competition_slugs_json` text DEFAULT '[]' NOT NULL,
  `team_keys_json` text DEFAULT '[]' NOT NULL,
  `tags_json` text DEFAULT '[]' NOT NULL,
  `key_takeaways_json` text DEFAULT '[]' NOT NULL,
  `markdown_body` text NOT NULL,
  `reading_minutes` integer DEFAULT 3 NOT NULL,
  `published_at` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT `editorial_guides_category_check` CHECK(`category` IN ('match_preview', 'late_night_guide', 'column')),
  CONSTRAINT `editorial_guides_status_check` CHECK(`status` IN ('draft', 'published', 'archived')),
  CONSTRAINT `editorial_guides_published_at_check` CHECK(`status` <> 'published' OR `published_at` IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `editorial_guides_slug_unique` ON `editorial_guides` (`slug`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `editorial_guides_public_idx` ON `editorial_guides` (`status`, `category`, `published_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `broadcast_overrides` (
  `override_id` text PRIMARY KEY NOT NULL,
  `scope_kind` text NOT NULL,
  `target_key` text NOT NULL,
  `platforms_json` text NOT NULL,
  `short_label_zh` text NOT NULL,
  `disclaimer_zh` text,
  `active` integer DEFAULT 1 NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT `broadcast_overrides_scope_check` CHECK(`scope_kind` IN ('competition', 'fixture'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `broadcast_overrides_scope_target_unique` ON `broadcast_overrides` (`scope_kind`, `target_key`);

CREATE TABLE `raw_posts` (
	`raw_post_id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`source_post_id` text NOT NULL,
	`caption_raw` text,
	`media_type` text NOT NULL,
	`source_permalink` text NOT NULL,
	`source_published_at` text NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`processed` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "raw_posts_source_check" CHECK("raw_posts"."source" IN ('fabriziorom', '433'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `raw_posts_source_source_post_id_unique` ON `raw_posts` (`source`,`source_post_id`);
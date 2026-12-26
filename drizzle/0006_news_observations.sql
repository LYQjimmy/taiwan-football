CREATE TABLE `raw_post_observations` (
	`observation_id` text PRIMARY KEY NOT NULL,
	`raw_post_id` text NOT NULL,
	`revision_id` text NOT NULL,
	`seq` integer NOT NULL,
	`operation_id` text NOT NULL,
	`kind` text NOT NULL,
	`observed_at` text NOT NULL,
	FOREIGN KEY (`raw_post_id`) REFERENCES `raw_posts`(`raw_post_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revision_id`) REFERENCES `raw_post_revisions`(`revision_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "observation_seq_positive" CHECK("raw_post_observations"."seq" > 0 AND typeof("raw_post_observations"."seq") = 'integer'),
	CONSTRAINT "observation_kind" CHECK("raw_post_observations"."kind" IN ('baseline','content','unavailable','withdrawn','revoked','restored'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `observation_post_seq` ON `raw_post_observations` (`raw_post_id`,`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `observation_post_operation` ON `raw_post_observations` (`raw_post_id`,`operation_id`);--> statement-breakpoint
ALTER TABLE `assertion_status_history` ADD `cause_observation_id` text REFERENCES raw_post_observations(observation_id);--> statement-breakpoint
ALTER TABLE `processing_runs` ADD `input_observation_id` text REFERENCES raw_post_observations(observation_id);--> statement-breakpoint
ALTER TABLE `raw_posts` ADD `current_observation_id` text REFERENCES raw_post_observations(observation_id);--> statement-breakpoint
ALTER TABLE `raw_posts` ADD `last_fetch_id` text;--> statement-breakpoint
ALTER TABLE `source_assertions` ADD `observation_id` text REFERENCES raw_post_observations(observation_id);--> statement-breakpoint
CREATE INDEX `assertions_observation_status` ON `source_assertions` (`observation_id`,`assertion_status`);
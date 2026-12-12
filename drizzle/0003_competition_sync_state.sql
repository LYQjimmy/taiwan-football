CREATE TABLE `competition_sync_state` (
	`competition_id` text PRIMARY KEY NOT NULL,
	`last_attempted_at` text,
	`last_succeeded_at` text,
	`last_data_received_at` text,
	`last_attempt_status` text,
	`last_error_summary` text,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`competition_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "competition_sync_state_status_check" CHECK("competition_sync_state"."last_attempt_status" IN ('succeeded','partial','failed'))
);

CREATE TABLE `quota_ledger` (
	`provider` text NOT NULL,
	`quota_day` text NOT NULL,
	`enforcement` text NOT NULL,
	`limit_total` integer,
	`used` integer DEFAULT 0 NOT NULL,
	`reserved` integer DEFAULT 0 NOT NULL,
	`external_upper` integer DEFAULT 0 NOT NULL,
	`unused_returned` integer DEFAULT 0 NOT NULL,
	`used_schedule` integer DEFAULT 0 NOT NULL,
	`used_retry` integer DEFAULT 0 NOT NULL,
	`used_manual` integer DEFAULT 0 NOT NULL,
	`reserved_schedule` integer DEFAULT 0 NOT NULL,
	`reserved_retry` integer DEFAULT 0 NOT NULL,
	`reserved_manual` integer DEFAULT 0 NOT NULL,
	`provider_used` integer,
	`provider_limit_seen` integer,
	`observed_at` text,
	`observation_source` text,
	`overcommitted` integer DEFAULT 0 NOT NULL,
	`counter_mismatch` integer DEFAULT 0 NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	PRIMARY KEY(`provider`, `quota_day`),
	CONSTRAINT "quota_ledger_provider_check" CHECK("quota_ledger"."provider" IN ('api_football','football_data')),
	CONSTRAINT "quota_ledger_enforcement_check" CHECK("quota_ledger"."enforcement" IN ('daily','rate_only')),
	CONSTRAINT "quota_ledger_observation_source_check" CHECK("quota_ledger"."observation_source" IS NULL OR "quota_ledger"."observation_source" IN ('status','header','config','claim')),
	CONSTRAINT "quota_ledger_non_negative_check" CHECK("quota_ledger"."used" >= 0 AND "quota_ledger"."reserved" >= 0
        AND "quota_ledger"."external_upper" >= 0 AND "quota_ledger"."unused_returned" >= 0
        AND "quota_ledger"."used_schedule" >= 0 AND "quota_ledger"."used_retry" >= 0
        AND "quota_ledger"."used_manual" >= 0 AND "quota_ledger"."reserved_schedule" >= 0
        AND "quota_ledger"."reserved_retry" >= 0 AND "quota_ledger"."reserved_manual" >= 0),
	CONSTRAINT "quota_ledger_flags_check" CHECK("quota_ledger"."overcommitted" IN (0,1) AND "quota_ledger"."counter_mismatch" IN (0,1)),
	CONSTRAINT "quota_ledger_committed_check" CHECK("quota_ledger"."overcommitted" = 1 OR "quota_ledger"."limit_total" IS NULL
        OR "quota_ledger"."used" + "quota_ledger"."reserved" + "quota_ledger"."external_upper" <= "quota_ledger"."limit_total"),
	CONSTRAINT "quota_ledger_daily_limit_check" CHECK("quota_ledger"."enforcement" = 'rate_only' OR "quota_ledger"."limit_total" IS NOT NULL
        OR "quota_ledger"."used" + "quota_ledger"."reserved" + "quota_ledger"."external_upper" = 0)
);
--> statement-breakpoint
CREATE TABLE `quota_ledger_assertions` (
	`id` integer PRIMARY KEY NOT NULL,
	CONSTRAINT "quota_ledger_assertions_no_rows_check" CHECK(1 = 0)
);
--> statement-breakpoint
CREATE TABLE `quota_reservations` (
	`reservation_id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`quota_day` text NOT NULL,
	`purpose` text NOT NULL,
	`phase` text NOT NULL,
	`owner_token` text NOT NULL,
	`lease_epoch` text NOT NULL,
	`requested` integer NOT NULL,
	`request_digest` text NOT NULL,
	`plan_digest` text,
	`plan_items` text,
	`settlement_digest` text,
	`consumed` integer,
	`provider_remaining_after` integer,
	`state` text NOT NULL,
	`debited` integer DEFAULT 0 NOT NULL,
	`ledger_applied_at` text,
	`run_id` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`expires_at` text NOT NULL,
	`settled_at` text,
	FOREIGN KEY (`provider`,`quota_day`) REFERENCES `quota_ledger`(`provider`,`quota_day`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "quota_reservations_purpose_check" CHECK("quota_reservations"."purpose" IN ('schedule','retry','manual')),
	CONSTRAINT "quota_reservations_phase_check" CHECK("quota_reservations"."phase" IN ('catalog','fixtures')),
	CONSTRAINT "quota_reservations_requested_check" CHECK("quota_reservations"."requested" > 0),
	CONSTRAINT "quota_reservations_consumed_check" CHECK("quota_reservations"."consumed" IS NULL OR ("quota_reservations"."consumed" >= 0 AND "quota_reservations"."consumed" <= "quota_reservations"."requested")),
	CONSTRAINT "quota_reservations_state_check" CHECK("quota_reservations"."state" IN ('reserved','settled')),
	CONSTRAINT "quota_reservations_debited_check" CHECK("quota_reservations"."debited" IN (0,1)),
	CONSTRAINT "quota_reservations_plan_check" CHECK("quota_reservations"."phase" = 'catalog'
        OR ("quota_reservations"."plan_digest" IS NOT NULL AND "quota_reservations"."plan_items" IS NOT NULL)),
	CONSTRAINT "quota_reservations_reserved_shape_check" CHECK("quota_reservations"."state" = 'settled'
        OR ("quota_reservations"."consumed" IS NULL AND "quota_reservations"."settled_at" IS NULL
            AND "quota_reservations"."ledger_applied_at" IS NULL AND "quota_reservations"."run_id" IS NULL
            AND "quota_reservations"."settlement_digest" IS NULL
            AND "quota_reservations"."provider_remaining_after" IS NULL)),
	CONSTRAINT "quota_reservations_settled_shape_check" CHECK("quota_reservations"."state" = 'reserved'
        OR ("quota_reservations"."consumed" IS NOT NULL AND "quota_reservations"."settled_at" IS NOT NULL
            AND "quota_reservations"."run_id" IS NOT NULL AND "quota_reservations"."settlement_digest" IS NOT NULL
            AND "quota_reservations"."debited" = 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quota_reservations_owner_phase_idx` ON `quota_reservations` (`owner_token`,`phase`);--> statement-breakpoint
CREATE INDEX `quota_reservations_open_idx` ON `quota_reservations` (`state`,`expires_at`);--> statement-breakpoint
CREATE INDEX `quota_reservations_day_idx` ON `quota_reservations` (`provider`,`quota_day`,`state`);
--> statement-breakpoint
-- G-01: the reservation transition and its ledger application are one atomic
-- step. A settled row can never exist without `ledger_applied_at`; if the
-- ledger row is missing the whole batch aborts instead of committing a success
-- state that only a post-commit row-count check would notice. Drizzle metadata
-- does not model triggers, so this statement is hand-written and asserted by
-- tests/matches/behavior/quota-ledger.test.mjs.
CREATE TRIGGER `quota_reservations_apply_settlement`
AFTER UPDATE OF `state` ON `quota_reservations`
FOR EACH ROW
WHEN NEW.`state` = 'settled' AND NEW.`ledger_applied_at` IS NULL
BEGIN
	SELECT RAISE(ABORT, 'quota_ledger_missing')
	WHERE NOT EXISTS (
		SELECT 1 FROM `quota_ledger`
		WHERE `provider` = NEW.`provider` AND `quota_day` = NEW.`quota_day`
	);

	UPDATE `quota_ledger`
	SET `used` = `used` + NEW.`consumed`,
		`reserved` = `reserved` - NEW.`requested`,
		`used_schedule` = `used_schedule` + CASE WHEN NEW.`purpose` = 'schedule' THEN NEW.`consumed` ELSE 0 END,
		`used_retry` = `used_retry` + CASE WHEN NEW.`purpose` = 'retry' THEN NEW.`consumed` ELSE 0 END,
		`used_manual` = `used_manual` + CASE WHEN NEW.`purpose` = 'manual' THEN NEW.`consumed` ELSE 0 END,
		`reserved_schedule` = `reserved_schedule` - CASE WHEN NEW.`purpose` = 'schedule' THEN NEW.`requested` ELSE 0 END,
		`reserved_retry` = `reserved_retry` - CASE WHEN NEW.`purpose` = 'retry' THEN NEW.`requested` ELSE 0 END,
		`reserved_manual` = `reserved_manual` - CASE WHEN NEW.`purpose` = 'manual' THEN NEW.`requested` ELSE 0 END,
		`unused_returned` = `unused_returned` + (NEW.`requested` - NEW.`consumed`),
		`updated_at` = NEW.`settled_at`
	WHERE `provider` = NEW.`provider` AND `quota_day` = NEW.`quota_day`;

	UPDATE `quota_reservations`
	SET `ledger_applied_at` = NEW.`settled_at`
	WHERE `reservation_id` = NEW.`reservation_id`
		AND `ledger_applied_at` IS NULL;

	UPDATE `quota_ledger`
	SET `counter_mismatch` = CASE
		WHEN `used_schedule` + `used_retry` + `used_manual` <> `used`
			OR `reserved_schedule` + `reserved_retry` + `reserved_manual` <> `reserved`
		THEN 1 ELSE `counter_mismatch` END
	WHERE `provider` = NEW.`provider` AND `quota_day` = NEW.`quota_day`;
END;

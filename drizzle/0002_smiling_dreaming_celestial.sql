CREATE TABLE `competitions` (
	`competition_id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`name_zh` text NOT NULL,
	`category` text NOT NULL,
	`display_order` integer NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`api_football_id` integer,
	`football_data_code` text,
	`logo_url` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "competitions_category_check" CHECK("competitions"."category" IN ('domestic_league','uefa_club','national_team'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `competitions_slug_unique` ON `competitions` (`slug`);
--> statement-breakpoint
CREATE UNIQUE INDEX `competitions_api_football_id_unique` ON `competitions` (`api_football_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `competitions_football_data_code_unique` ON `competitions` (`football_data_code`);
--> statement-breakpoint
CREATE INDEX `competitions_navigation_idx` ON `competitions` (`enabled`,`category`,`display_order`);
--> statement-breakpoint
CREATE TABLE `teams` (
	`team_id` text PRIMARY KEY NOT NULL,
	`canonical_key` text NOT NULL,
	`name` text NOT NULL,
	`name_zh` text,
	`logo_url` text,
	`api_football_id` text,
	`football_data_id` text,
	`translation_status` text DEFAULT 'missing' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "teams_translation_status_check" CHECK("teams"."translation_status" IN ('verified','missing'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teams_canonical_key_unique` ON `teams` (`canonical_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX `teams_api_football_id_unique` ON `teams` (`api_football_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `teams_football_data_id_unique` ON `teams` (`football_data_id`);
--> statement-breakpoint
CREATE INDEX `teams_translation_status_idx` ON `teams` (`translation_status`);
--> statement-breakpoint
CREATE TABLE `fixtures` (
	`fixture_id` text PRIMARY KEY NOT NULL,
	`api_football_fixture_id` text,
	`football_data_match_id` text,
	`competition_id` text NOT NULL,
	`home_team_id` text NOT NULL,
	`away_team_id` text NOT NULL,
	`kickoff_at` text NOT NULL,
	`status` text NOT NULL,
	`round` text,
	`primary_provider` text NOT NULL,
	`provider_updated_at` text,
	`last_synced_at` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`competition_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`home_team_id`) REFERENCES `teams`(`team_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`away_team_id`) REFERENCES `teams`(`team_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "fixtures_status_check" CHECK("fixtures"."status" IN ('scheduled','postponed','cancelled','suspended','in_progress','finished')),
	CONSTRAINT "fixtures_primary_provider_check" CHECK("fixtures"."primary_provider" IN ('api_football','football_data')),
	CONSTRAINT "fixtures_distinct_teams_check" CHECK("fixtures"."home_team_id" <> "fixtures"."away_team_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fixtures_api_football_id_unique` ON `fixtures` (`api_football_fixture_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `fixtures_football_data_id_unique` ON `fixtures` (`football_data_match_id`);
--> statement-breakpoint
CREATE INDEX `fixtures_competition_status_kickoff_idx` ON `fixtures` (`competition_id`,`status`,`kickoff_at`);
--> statement-breakpoint
CREATE INDEX `fixtures_home_team_idx` ON `fixtures` (`home_team_id`);
--> statement-breakpoint
CREATE INDEX `fixtures_away_team_idx` ON `fixtures` (`away_team_id`);
--> statement-breakpoint
CREATE TABLE `fixture_sync_runs` (
	`run_id` text PRIMARY KEY NOT NULL,
	`started_at` text NOT NULL,
	`completed_at` text NOT NULL,
	`status` text NOT NULL,
	`window_from` text NOT NULL,
	`window_to` text NOT NULL,
	`api_football_requests` integer DEFAULT 0 NOT NULL,
	`football_data_requests` integer DEFAULT 0 NOT NULL,
	`competitions_succeeded` integer DEFAULT 0 NOT NULL,
	`competitions_failed` integer DEFAULT 0 NOT NULL,
	`fixtures_received` integer DEFAULT 0 NOT NULL,
	`error_summary` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "fixture_sync_runs_status_check" CHECK("fixture_sync_runs"."status" IN ('succeeded','partial','failed'))
);
--> statement-breakpoint
CREATE INDEX `fixture_sync_runs_completed_idx` ON `fixture_sync_runs` (`completed_at`);
--> statement-breakpoint
INSERT INTO `competitions` (
  `competition_id`, `slug`, `name`, `name_zh`, `category`, `display_order`,
  `enabled`, `api_football_id`, `football_data_code`, `logo_url`
) VALUES
  ('cmp_premier_league', 'premier-league', 'Premier League', '英格蘭超級聯賽', 'domestic_league', 1, 1, 39, 'PL', 'https://media.api-sports.io/football/leagues/39.png'),
  ('cmp_laliga', 'laliga', 'LaLiga', '西班牙甲級聯賽', 'domestic_league', 2, 1, 140, 'PD', 'https://media.api-sports.io/football/leagues/140.png'),
  ('cmp_bundesliga', 'bundesliga', 'Bundesliga', '德國甲級聯賽', 'domestic_league', 3, 1, 78, 'BL1', 'https://media.api-sports.io/football/leagues/78.png'),
  ('cmp_serie_a', 'serie-a', 'Serie A', '義大利甲級聯賽', 'domestic_league', 4, 1, 135, 'SA', 'https://media.api-sports.io/football/leagues/135.png'),
  ('cmp_ligue_1', 'ligue-1', 'Ligue 1', '法國甲級聯賽', 'domestic_league', 5, 1, 61, 'FL1', 'https://media.api-sports.io/football/leagues/61.png'),
  ('cmp_champions_league', 'champions-league', 'UEFA Champions League', '歐洲冠軍聯賽', 'uefa_club', 6, 1, 2, 'CL', 'https://media.api-sports.io/football/leagues/2.png'),
  ('cmp_europa_league', 'europa-league', 'UEFA Europa League', '歐霸盃', 'uefa_club', 7, 1, 3, NULL, 'https://media.api-sports.io/football/leagues/3.png'),
  ('cmp_conference_league', 'conference-league', 'UEFA Conference League', '歐洲協會聯賽', 'uefa_club', 8, 1, 848, NULL, 'https://media.api-sports.io/football/leagues/848.png'),
  ('cmp_nations_league', 'nations-league', 'UEFA Nations League', '歐洲國家聯賽', 'national_team', 9, 1, 5, NULL, 'https://media.api-sports.io/football/leagues/5.png');
--> statement-breakpoint
PRAGMA optimize;

-- Phase 1A-6c: whole-payload digest for governed Ingest replay.
--
-- Additive migration 0007, applied in official journal order after 0006.
-- Additive and nullable: historical run rows keep `payload_digest = NULL` and
-- are never treated as a legal replay nor backfilled by a later request.
ALTER TABLE `fixture_sync_runs` ADD `payload_digest` text;

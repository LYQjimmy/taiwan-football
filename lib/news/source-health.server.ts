import "server-only";

import { leasedWrite, type Lease } from "./write-fence.server";
import type { InstagramSource } from "../meta-instagram.server";

export type SourceHealthUpdate = {
  source: InstagramSource;
  attemptedAt: string;
  success: boolean;
  errorClass: string | null;
  newestPostId: string | null;
  newestPublishedAt: string | null;
  nextCursor: string | null;
  possibleGap: boolean;
};

export async function updateSourceHealth(database: D1Database, update: SourceHealthUpdate, lease?: Lease): Promise<void> {
  const statement = database.prepare(`INSERT INTO source_health (
    source, last_attempt_at, last_success_at, last_error_class, consecutive_failures,
    watermark_post_id, watermark_published_at, next_cursor, possible_gap, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(source) DO UPDATE SET last_attempt_at = excluded.last_attempt_at,
    last_success_at = CASE WHEN excluded.last_error_class IS NULL THEN excluded.last_success_at ELSE source_health.last_success_at END,
    last_error_class = excluded.last_error_class,
    consecutive_failures = CASE WHEN excluded.last_error_class IS NULL THEN 0 ELSE source_health.consecutive_failures + 1 END,
    watermark_post_id = CASE WHEN excluded.last_error_class IS NULL THEN COALESCE(excluded.watermark_post_id, source_health.watermark_post_id) ELSE source_health.watermark_post_id END,
    watermark_published_at = CASE WHEN excluded.last_error_class IS NULL THEN COALESCE(excluded.watermark_published_at, source_health.watermark_published_at) ELSE source_health.watermark_published_at END,
    next_cursor = CASE WHEN excluded.last_error_class IS NULL THEN excluded.next_cursor ELSE source_health.next_cursor END,
    possible_gap = CASE WHEN excluded.last_error_class IS NULL THEN excluded.possible_gap ELSE 1 END,
    updated_at = excluded.updated_at`).bind(
    update.source, update.attemptedAt, update.success ? update.attemptedAt : null,
    update.success ? null : update.errorClass, update.success ? 0 : 1,
    update.newestPostId, update.newestPublishedAt, update.nextCursor,
    update.success ? (update.possibleGap ? 1 : 0) : 1, update.attemptedAt,
  );
  if (lease) await leasedWrite(database, lease, [statement]);
  else await statement.run();
}

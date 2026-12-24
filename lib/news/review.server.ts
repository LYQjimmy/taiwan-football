import "server-only";
import { liveExpiry, modelInput, observationGrant } from "./observation-sql";
import { changeAvailability, headSQL, type Head } from "./observations.server";
import { reviewTarget, recheckEdition } from "./pipeline.server";
import { NEWS_PIPELINE_VERSION } from "./types";
import { commit, leaseGuard, requireSQL, sqlNow, type Lease } from "./write-fence.server";

// Internal capability only. No session creation, HTTP endpoint or token in the DTO.
async function requireAdmin(db: D1Database, authority: Lease) {
  if (authority?.name !== "news-admin" || !authority.owner || !await db.prepare(
    `SELECT 1 FROM pipeline_leases WHERE lease_name='news-admin' AND owner_token=? AND ${liveExpiry()}`
  ).bind(authority.owner).first()) throw new Error("control_denied");
}

const scopedEvent = `EXISTS (SELECT 1 FROM event_sources x WHERE x.event_id=e.event_id)
  AND NOT EXISTS (SELECT 1 FROM event_sources x LEFT JOIN raw_posts p USING(raw_post_id)
    WHERE x.event_id=e.event_id AND p.source IS NOT '433')`;

export async function reviewQueue(db: D1Database, authority: Lease) {
  await requireAdmin(db, authority);
  const [runs, events] = await db.batch([
    db.prepare(`SELECT pr.run_id, p.source, p.source_post_id, p.current_observation_id, pr.updated_at,
      pr.status, ${observationGrant} AS authorized,
      CASE WHEN pr.error_class LIKE 'schema_invalid%' THEN 'schema_invalid'
           WHEN pr.error_class LIKE 'request_invalid%' THEN 'request_invalid'
           WHEN pr.error_class LIKE 'rate_limit%' THEN 'rate_limit'
           WHEN pr.error_class LIKE 'timeout%' THEN 'timeout'
           WHEN pr.error_class='unsafe_input' THEN 'unsafe_input' ELSE 'unknown' END AS reason
      FROM processing_runs pr JOIN raw_posts p USING(raw_post_id)
      WHERE p.source='433' AND p.current_revision_id=pr.revision_id
        AND p.current_observation_id=pr.input_observation_id AND pr.pipeline_version=?
        AND pr.status IN ('needs_review','retryable')
      ORDER BY pr.updated_at DESC,pr.run_id LIMIT 50`).bind(NEWS_PIPELINE_VERSION),
    db.prepare(`SELECT e.event_id, e.updated_at,
      EXISTS (SELECT 1 FROM event_sources x WHERE x.event_id=e.event_id AND x.source_role='contradicting') AS conflict,
      EXISTS (SELECT 1 FROM news_articles a WHERE a.event_id=e.event_id) AS has_edition
      FROM news_events e WHERE e.review_state='needs_review' AND e.merged_into_event_id IS NULL
      AND ${scopedEvent} ORDER BY e.updated_at DESC,e.event_id LIMIT 50`),
  ]);
  await requireAdmin(db, authority);
  return { runs: runs.results, events: events.results };
}

export async function inspectEdition(db: D1Database, authority: Lease, eventId: string) {
  await requireAdmin(db, authority);
  const {row, version} = await reviewTarget(db, eventId);
  const eligible = await db.prepare(`SELECT 1 FROM news_events e WHERE e.event_id=? AND ${scopedEvent}
    AND EXISTS (SELECT 1 FROM event_sources x JOIN raw_posts p USING(raw_post_id)
      WHERE x.event_id=e.event_id AND p.unavailable_at IS NULL AND ${observationGrant})`).bind(eventId).first();
  if (!eligible) throw new Error("control_denied");
  await requireAdmin(db, authority);
  return { eventId, version, revision: row.article_revision_id };
}

type Command =
  | { action: "approve" | "deny"; eventId: string; version: string }
  | { action: "withdraw"; observationId: string }
  | { action: "requeue"; runId: string; observationId: string; updatedAt: string };

export async function moderate(db: D1Database, authority: Lease, command: Command) {
  await requireAdmin(db, authority);
  const operation = crypto.randomUUID();
  if (command.action === "withdraw") {
    const head = await db.prepare(`${headSQL} WHERE p.source='433' AND p.current_observation_id=?
      AND p.unavailable_at IS NULL`).bind(command.observationId).first<Head>();
    if (!head) throw new Error("control_denied");
    return changeAvailability(db, head, "withdrawn", operation, new Date().toISOString(), authority);
  }
  if (command.action === "requeue") {
    // Only malformed model responses before any assertions were staged.
    // No changing a dispute, bypassing retry backoff, or dispatching a request.
    await commit(db, [
      leaseGuard(db, authority),
      db.prepare(`UPDATE processing_runs SET status='pending',updated_at=${sqlNow},completed_at=NULL
        WHERE run_id=? AND input_observation_id=? AND updated_at=? AND pipeline_version=?
        AND status='needs_review' AND (error_class='schema_invalid' OR error_class GLOB 'schema_invalid:*')
        AND EXISTS (SELECT 1 FROM raw_posts p ${modelInput}
          WHERE p.source='433' AND p.processed=0 AND p.raw_post_id=processing_runs.raw_post_id
            AND r.revision_id=processing_runs.revision_id AND o.observation_id=processing_runs.input_observation_id
            AND r.content_hash=processing_runs.input_content_hash
            AND NOT EXISTS (SELECT 1 FROM source_assertions s WHERE s.observation_id=o.observation_id))`)
        .bind(command.runId, command.observationId, command.updatedAt, NEWS_PIPELINE_VERSION),
      requireSQL(db, "changes()=1"), leaseGuard(db, authority),
    ]);
    return true;
  }
  if (command.action !== "approve" && command.action !== "deny") throw new Error("control_denied");
  const {version} = await inspectEdition(db, authority, command.eventId);
  if (command.version !== version) throw new Error("control_denied");
  return recheckEdition(db, command.eventId, {authority, action:command.action, version, operation});
}

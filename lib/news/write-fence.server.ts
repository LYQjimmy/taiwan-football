import "server-only";
import { NEWS_PIPELINE_VERSION } from "./types";
import type { PendingRevision } from "./pipeline.server";

export type Lease = { name: string; owner: string };
export type Claim = { lease: Lease; generation: string; runId: string; retryCount: number };
import { sqlNow } from "./observation-sql";
export { sqlNow };

// SQLite's NOT NULL constraint turns a failed pre/postcondition into a
// statement error. D1 rolls back the batch, including earlier statements.
// A successful guard inserts zero rows. NULL comparisons fail closed.
export function requireSQL(db: D1Database, condition: string, ...args: D1Value[]) {
  return db.prepare(`INSERT INTO pipeline_leases (lease_name, owner_token, acquired_at, expires_at)
    SELECT NULL, '', '', '' WHERE NOT COALESCE((${condition}), 0)`).bind(...args);
}

// Distinguish an invalid citation from lost ownership. After rollback the
// still-current owner can record review, subject to all structural guards.
export function requireEvidence(db: D1Database, condition: string, ...args: D1Value[]) {
  return db.prepare(`INSERT INTO pipeline_leases (lease_name, owner_token, acquired_at, expires_at)
    SELECT 'invalid-evidence', NULL, '', '' WHERE NOT COALESCE((${condition}), 0)`).bind(...args);
}

export function leaseGuard(db: D1Database, lease: Lease) {
  return requireSQL(db, `EXISTS (SELECT 1 FROM pipeline_leases WHERE lease_name=? AND owner_token=?
    AND expires_at > ${sqlNow})`, lease.name, lease.owner);
}

export function staleWrite(error: unknown) {
  return error instanceof Error && (error.message === "run_not_claimed" ||
    /NOT NULL constraint failed: pipeline_leases\.lease_name/.test(error.message));
}

export class BatchInterrupted extends Error {}

export async function commit(db: D1Database, statements: D1PreparedStatement[]) {
  try {
    const results = await db.batch(statements);
    if (results.some(result => !result.success)) throw new Error("news_batch_failed");
  } catch (error) {
    if (staleWrite(error)) throw new Error("run_not_claimed");
    if (error instanceof Error && /NOT NULL constraint failed: pipeline_leases\.owner_token/.test(error.message))
      throw new Error("evidence_changed");
    // A durable constraint violation needs review. A transport interruption
    // may have happened after commit, so even error handling must be fenced.
    if (error instanceof Error && (("errcode" in error && Number(error.errcode) % 256 === 19) ||
      error.message.includes("SQLITE_CONSTRAINT"))) throw error;
    throw new BatchInterrupted("news_batch_interrupted");
  }
}

export async function leasedWrite(db: D1Database, lease: Lease, statements: D1PreparedStatement[]) {
  await commit(db, [leaseGuard(db, lease), ...statements, leaseGuard(db, lease)]);
}

export function inputGuard(db: D1Database, row: PendingRevision) {
  return requireSQL(db, `EXISTS (SELECT 1 FROM raw_posts p JOIN raw_post_revisions r
    ON r.raw_post_id=p.raw_post_id AND r.revision_id=p.current_revision_id AND p.content_hash=r.content_hash
    JOIN raw_post_observations o ON o.observation_id=p.current_observation_id AND o.raw_post_id=p.raw_post_id
      AND o.revision_id=r.revision_id AND o.kind IN ('baseline','content','restored')
    JOIN pipeline_leases g ON g.lease_name='news-grant:'||p.source AND g.expires_at>${sqlNow} AND EXISTS (SELECT 1 FROM pipeline_leases m
      WHERE m.lease_name='news-model:'||p.source AND m.owner_token=g.owner_token AND m.expires_at>${sqlNow})
      AND g.owner_token=? AND o.observation_id=? AND o.seq=?
    WHERE p.raw_post_id=? AND r.revision_id=? AND r.content_hash=? AND p.source=?
    AND r.caption_raw IS ? AND r.source_published_at=? AND p.unavailable_at IS NULL AND r.unavailable_at IS NULL)`,
    row.grant_id,row.observation_id,row.observation_seq,row.raw_post_id, row.revision_id, row.content_hash, row.source, row.caption_raw, row.source_published_at);
}

// One short-lived child lease per run. Its owner is a server-side JSON
// capability. Only the random generation travels with a task. The parent
// must still own the route, even if its child has time left.
export const liveTask = `EXISTS (SELECT 1 FROM pipeline_leases t JOIN pipeline_leases parent
  ON parent.lease_name=json_extract(t.owner_token,'$.route')
  AND parent.owner_token=json_extract(t.owner_token,'$.owner')
  WHERE t.lease_name='news-task:'||pr.run_id AND t.expires_at > ${sqlNow} AND parent.expires_at > ${sqlNow})`;

export function taskGuards(db: D1Database, row: PendingRevision, claim: Claim) {
  return [leaseGuard(db, claim.lease), inputGuard(db, row),
    requireSQL(db, `EXISTS (SELECT 1 FROM processing_runs pr JOIN pipeline_leases t
      ON t.lease_name='news-task:'||pr.run_id WHERE pr.run_id=? AND pr.raw_post_id=? AND pr.revision_id=?
      AND pr.input_content_hash=? AND pr.pipeline_version=? AND pr.input_observation_id=?
      AND json_extract(t.owner_token,'$.obs')=? AND json_extract(t.owner_token,'$.seq')=?
      AND json_extract(t.owner_token,'$.grant')=? AND pr.status='processing'
      AND json_extract(t.owner_token,'$.route')=? AND json_extract(t.owner_token,'$.owner')=?
      AND json_extract(t.owner_token,'$.generation')=? AND t.expires_at > ${sqlNow})`,
      claim.runId, row.raw_post_id, row.revision_id, row.content_hash, NEWS_PIPELINE_VERSION,
      row.observation_id,row.observation_id,row.observation_seq,row.grant_id,claim.lease.name, claim.lease.owner, claim.generation)];
}

// Deterministic version vector, including missing events, nullable windows,
// links and live evidence. Do not rely on timestamps alone or choose between
// ambiguous active events. Immutable article revision IDs pin U and snapshot.
export function versions(keys: string) {
  return `(SELECT json_group_array(json_array(k.value,e.event_id,e.updated_at,e.review_state,
    e.event_state,e.last_source_published_at,e.transfer_status,e.transfer_outcome,e.agreement_scope,e.bid_status,
    a.article_id,a.current_revision_number,a.article_status,a.updated_at,r.article_revision_id,
    (SELECT json_group_array(json_array(es.assertion_id,es.source_role,
      p.current_revision_id,p.content_hash,p.unavailable_at,v.unavailable_at,p.current_observation_id,s.observation_id,es.raw_post_id,s.revision_id,s.source,
      (SELECT owner_token FROM pipeline_leases WHERE lease_name='news-model:'||p.source AND expires_at>${sqlNow}),
      (SELECT owner_token FROM pipeline_leases WHERE lease_name='news-grant:'||p.source AND expires_at>${sqlNow})) ORDER BY es.assertion_id)
      FROM event_sources es JOIN source_assertions s USING(assertion_id)
      JOIN raw_posts p ON p.raw_post_id=s.raw_post_id JOIN raw_post_revisions v ON v.revision_id=s.revision_id
      WHERE es.event_id=e.event_id)) ORDER BY k.key,e.event_id)
    FROM json_each(${keys}) k LEFT JOIN news_events e ON e.event_key=json_extract(k.value,'$[0]')
      AND e.transfer_window IS json_extract(k.value,'$[1]') AND e.merged_into_event_id IS NULL
    LEFT JOIN news_articles a ON a.event_id=e.event_id
    LEFT JOIN article_revisions r ON r.article_id=a.article_id AND r.revision_number=a.current_revision_number)`;
}

export function evidenceState(keys: string) {
  return `(SELECT json_group_array(json_array(es.event_id,s.assertion_id,s.assertion_status)
    ORDER BY es.event_id,s.assertion_id) FROM json_each(${keys}) k
    JOIN news_events e ON e.event_key=json_extract(k.value,'$[0]')
      AND e.transfer_window IS json_extract(k.value,'$[1]') AND e.merged_into_event_id IS NULL
    JOIN event_sources es ON es.event_id=e.event_id JOIN source_assertions s USING(assertion_id))`;
}

const taskKeys = "json_extract(t.owner_token,'$.keys')";
const taskVersion = "json_extract(t.owner_token,'$.version')";

export function versionGuard(db: D1Database, claim: Claim) {
  return requireSQL(db, `EXISTS (SELECT 1 FROM pipeline_leases t WHERE t.lease_name=?
    AND (${taskKeys} IS NULL OR ${taskVersion}=${versions(taskKeys)}))`, "news-task:" + claim.runId);
}

export function evidenceGuard(db: D1Database, claim: Claim) {
  return requireEvidence(db, `EXISTS (SELECT 1 FROM pipeline_leases t WHERE t.lease_name=?
    AND (${taskKeys} IS NULL OR json_extract(t.owner_token,'$.evidence')=${evidenceState(taskKeys)}))`,
    "news-task:" + claim.runId);
}

export async function stageFence(db: D1Database, row: PendingRevision, claim: Claim, keys: string) {
  const assertions = `(SELECT json_group_array(json_array(assertion_id,assertion_status) ORDER BY assertion_id)
    FROM source_assertions WHERE raw_post_id=?)`;
  const before = await db.prepare(`SELECT ${versions("?")} events, ${evidenceState("?")} evidence, ${assertions} assertions`)
    .bind(keys, keys, row.raw_post_id).first<{ events: string; evidence: string; assertions: string }>();
  if (!before || JSON.parse(before.events).length !== JSON.parse(keys).length) throw new Error("run_not_claimed");
  const name = "news-task:" + claim.runId;
  return {
    check: [
      versionGuard(db, claim), evidenceGuard(db, claim),
      requireEvidence(db, `${evidenceState("?")}=?`, keys, before.evidence),
      requireSQL(db, `${versions("?")}=? AND ${assertions}=? AND EXISTS
        (SELECT 1 FROM pipeline_leases t WHERE t.lease_name=? AND (${taskKeys} IS NULL OR ${taskKeys}=?))`,
        keys, before.events, row.raw_post_id, before.assertions, name, keys),
    ],
    // Record the exact post-stage version inside this transaction. A later
    // sidecar results request cannot take a fresh baseline after a race.
    pin: db.prepare(`UPDATE pipeline_leases SET owner_token=json_set(owner_token,
      '$.keys', ?, '$.version', CAST(${versions("?")} AS TEXT),
      '$.evidence', CAST(${evidenceState("?")} AS TEXT)) WHERE lease_name=?`).bind(keys, keys, keys, name),
  };
}

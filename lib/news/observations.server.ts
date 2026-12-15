import "server-only";
import { INSTAGRAM_SOURCES } from "../meta-instagram.server";
import { commit, requireSQL, type Lease, leaseGuard } from "./write-fence.server";

import { liveExpiry, granted, observationGrant, sqlNow } from "./observation-sql";
export { currentObservation } from "./observation-sql";

export function grantGuard(db: D1Database, source: string) {
  return requireSQL(db, granted("?"), source);
}

export type Head = {
  raw_post_id: string; current_revision_id: string; current_observation_id: string | null;
  seq: number | null; content_hash: string; last_fetch_id: string | null;
  restore_grant: string | null;
  unavailable_at: string | null; kind: string | null; source: string;
};

export const headSQL = `SELECT p.raw_post_id,p.current_revision_id,p.content_hash,p.last_fetch_id,
  p.current_observation_id,p.unavailable_at,p.source,o.seq,o.kind,
  (SELECT owner_token FROM pipeline_leases WHERE lease_name='news-grant:'||p.source
    AND p.unavailable_at IS NOT NULL AND length(owner_token)>0 AND ${liveExpiry()}) restore_grant FROM raw_posts p
  LEFT JOIN raw_post_observations o ON o.observation_id=p.current_observation_id
  AND o.raw_post_id=p.raw_post_id AND o.revision_id=p.current_revision_id`;

export function headGuard(db: D1Database, h: Head) {
  return requireSQL(db, `EXISTS (${headSQL} WHERE p.raw_post_id=? AND p.source=? AND p.current_revision_id=?
    AND p.current_observation_id IS ? AND o.seq IS ? AND p.content_hash=? AND p.last_fetch_id IS ?
    AND p.unavailable_at IS ? AND o.kind IS ?)`, h.raw_post_id, h.source, h.current_revision_id, h.current_observation_id,
    h.seq, h.content_hash, h.last_fetch_id, h.unavailable_at, h.kind);
}

export function observation(db: D1Database, id: string, raw: string, rev: string, seq: number,
  op: string, kind: string, at: string) {
  return db.prepare(`INSERT INTO raw_post_observations
    (observation_id,raw_post_id,revision_id,seq,operation_id,kind,observed_at)
    VALUES (?,?,?,?,?,?,?)`).bind(id, raw, rev, seq, op, kind, at);
}

// Use the existing private lease store. Never expose the owner in a DTO,
// article snapshot, assertion payload, or sidecar response.
export function bindObservation(db: D1Database, id: string, source: string) {
  return db.prepare(`INSERT INTO pipeline_leases (lease_name,owner_token,acquired_at,expires_at)
    SELECT 'news-observation:'||?,owner_token,${sqlNow},expires_at FROM pipeline_leases
    WHERE lease_name='news-grant:'||? AND length(owner_token)>0 AND ${liveExpiry()}`).bind(id,source);
}

// Include pending material not yet in U. Retire only proven material holds.
// Disputes survive even when the disputed assertion itself must be removed.
export function invalidate(db: D1Database, h: Head, cause: string, kind: string, at: string) {
  const post = h.raw_post_id, old = h.current_observation_id;
  const affected = "SELECT assertion_id FROM source_assertions WHERE raw_post_id=? AND observation_id IS ?";
  const next = ["withdrawn","revoked"].includes(kind) ? "retracted" : "superseded";
  return [
    db.prepare("DELETE FROM pipeline_leases WHERE lease_name='news-observation:'||?").bind(old),
    db.prepare(`UPDATE news_events SET review_state='needs_review',updated_at=? WHERE event_id IN
      (SELECT es.event_id FROM event_sources es JOIN source_assertions s USING(assertion_id)
       WHERE s.raw_post_id=? AND s.observation_id IS ? AND
       (es.source_role IN ('contradicting','needs_review') OR s.assertion_status='needs_review'))`).bind(at, post, old),
    db.prepare(`UPDATE news_articles SET article_status='superseded',updated_at=? WHERE article_status='published'
      AND (EXISTS (SELECT 1 FROM article_revisions r JOIN article_evidence ae USING(article_revision_id)
        WHERE r.article_id=news_articles.article_id AND r.revision_number=news_articles.current_revision_number
        AND ae.assertion_id IN (${affected}))
      OR event_id IN (SELECT event_id FROM event_sources WHERE source_role='pending_revision'
        AND assertion_id IN (${affected})))`).bind(at, post, old, post, old),
    db.prepare(`INSERT INTO assertion_status_history
      (history_id,assertion_id,previous_status,next_status,reason,cause_observation_id,created_at)
      SELECT lower(hex(randomblob(16))),assertion_id,assertion_status,?,?,?,? FROM source_assertions
      WHERE raw_post_id=? AND observation_id IS ? AND assertion_status IN ('active','needs_review')`)
      .bind(next, kind, cause, at, post, old),
    db.prepare(`UPDATE event_sources SET source_role='retired_revision'
      WHERE source_role='pending_revision' AND ? IS NOT NULL AND assertion_id IN (${affected} AND assertion_status='active')
      AND raw_post_id=? AND EXISTS (SELECT 1 FROM raw_post_observations old JOIN raw_post_observations successor
        ON successor.raw_post_id=old.raw_post_id AND successor.seq=old.seq+1 WHERE old.observation_id=? AND successor.observation_id=?)
      AND EXISTS (SELECT 1 FROM assertion_status_history h WHERE h.assertion_id=event_sources.assertion_id
        AND h.cause_observation_id=? AND h.next_status=?)`).bind(old,post,old,post,old,cause,cause,next),
    db.prepare(`UPDATE source_assertions SET assertion_status=?,updated_at=? WHERE raw_post_id=?
      AND observation_id IS ? AND assertion_status IN ('active','needs_review')`).bind(next, at, post, old),
    db.prepare(`DELETE FROM pipeline_leases WHERE lease_name IN (SELECT 'news-task:'||run_id FROM processing_runs
      WHERE raw_post_id=? AND input_observation_id IS ?)`).bind(post, old),
    db.prepare(`UPDATE processing_runs SET status='failed',error_class='observation_changed',completed_at=?,updated_at=?
      WHERE raw_post_id=? AND input_observation_id IS ? AND status='processing'`).bind(at, at, post, old),
    requireSQL(db, `NOT EXISTS (SELECT 1 FROM source_assertions WHERE raw_post_id=? AND observation_id IS ?
      AND assertion_status IN ('active','needs_review'))`, post, old),
  ];
}

export function installedHead(db: D1Database, post: string, id: string, seq: number) {
  return requireSQL(db, `EXISTS (${headSQL} JOIN raw_post_revisions v ON v.raw_post_id=p.raw_post_id
    AND v.revision_id=p.current_revision_id AND v.content_hash=p.content_hash
    WHERE p.raw_post_id=? AND p.current_observation_id=? AND o.seq=? AND p.processed=0
      AND (p.unavailable_at IS NOT NULL OR ${observationGrant}))`, post, id, seq);
}

export type Action = "withdrawn" | "unavailable" | "revoked" | "restored";
export async function changeAvailability(db: D1Database, h: Head, kind: Action, operation: string,
  at: string, authority?: Lease) {
  const prior = await db.prepare("SELECT kind,seq FROM raw_post_observations WHERE raw_post_id=? AND operation_id=?")
    .bind(h.raw_post_id,operation).first<{kind:string;seq:number}>();
  if (prior?.kind === kind && h.seq && (prior.seq===h.seq+1 || prior.seq===h.seq)) return false;
  if (prior || !h.seq || !operation || (kind !== "unavailable" && authority?.name !== "news-admin"))
    throw new Error("control_denied");
  if (kind === "restored" && (!h.restore_grant || !h.unavailable_at || !["unavailable","withdrawn","revoked"].includes(h.kind ?? ""))) throw new Error("control_denied");
  const id = crypto.randomUUID();
  const controls = () => [
    ...(authority ? [leaseGuard(db, authority)] : []),
    // Pin the approved head's generation, including across the asynchronous prior lookup.
    ...(kind === "restored" ? [leaseGuard(db, { name: "news-grant:" + h.source, owner: h.restore_grant! })] : []),
    ...(kind === "revoked" ? [requireSQL(db,"NOT EXISTS (SELECT 1 FROM pipeline_leases WHERE lease_name='news-grant:'||?)",h.source)] : []),
  ];
  await commit(db, [
    ...controls(), headGuard(db,h),
    db.prepare("DELETE FROM pipeline_leases WHERE lease_name='news-fetch:'||?").bind(h.source),
    observation(db,id,h.raw_post_id,h.current_revision_id,h.seq+1,operation,kind,at),
    ...invalidate(db,h,id,kind,at),
    ...(kind === "restored" ? [bindObservation(db,id,h.source)] : []),
    db.prepare("UPDATE raw_posts SET current_observation_id=?,unavailable_at=?,processed=0 WHERE raw_post_id=?")
      .bind(id,kind === "restored" ? null : at,h.raw_post_id),
    installedHead(db,h.raw_post_id,id,h.seq+1),
    requireSQL(db,"EXISTS (SELECT 1 FROM raw_posts WHERE raw_post_id=? AND unavailable_at IS ?)",
      h.raw_post_id,kind==="restored"?null:at), ...controls(),
  ]);
  return true;
}

// Revocation is deliberately two-phase. A failure enumerating, invalidating,
// or purging individual posts cannot roll back the source-wide stop.
export async function revokeSource(db:D1Database, source:string, grantId:string, operation:string, admin:Lease) {
  if (admin.name!=="news-admin" || !operation || !grantId) throw new Error("control_denied");
  const key="news-grant:"+source;
  const closed=()=>requireSQL(db,"NOT EXISTS (SELECT 1 FROM pipeline_leases WHERE lease_name=?)",key);
  await commit(db,[leaseGuard(db,admin),
    db.prepare("DELETE FROM pipeline_leases WHERE lease_name=? AND owner_token=?").bind(key,grantId),closed(),
    db.prepare("DELETE FROM pipeline_leases WHERE lease_name IN ('news-access:'||?,'news-model:'||?) AND owner_token=?")
      .bind(source,source,grantId),
    db.prepare("DELETE FROM pipeline_leases WHERE lease_name='news-fetch:'||?").bind(source),
    db.prepare("UPDATE source_health SET next_cursor=NULL,watermark_post_id=NULL,watermark_published_at=NULL,possible_gap=1 WHERE source=?").bind(source),
    db.prepare(`DELETE FROM pipeline_leases WHERE lease_name IN
      (SELECT 'news-observation:'||current_observation_id FROM raw_posts WHERE source=?)`).bind(source),
    db.prepare(`DELETE FROM pipeline_leases WHERE lease_name IN (SELECT 'news-task:'||pr.run_id FROM processing_runs pr
      JOIN raw_posts p USING(raw_post_id) WHERE p.source=?)`).bind(source),
    db.prepare(`UPDATE news_articles SET article_status='superseded' WHERE article_status='published' AND article_id IN
      (SELECT r.article_id FROM article_revisions r JOIN article_evidence ae USING(article_revision_id)
       JOIN source_assertions s USING(assertion_id) WHERE s.source=? AND r.revision_number=news_articles.current_revision_number)`).bind(source),
    leaseGuard(db,admin)]);
  const rows=await db.prepare(headSQL+" WHERE p.source=?").bind(source).all<Head>();
  for (const h of rows.results ?? []) await changeAvailability(db,h,"revoked",operation,new Date().toISOString(),admin);
}

// Offline rollback drill. External traffic must also stay stopped. Keep
// additive columns and immutable revisions for a forward-only recovery.
export async function suspendNews(db:D1Database,admin:Lease) {
  if (admin.name!=="news-admin") throw new Error("control_denied");
  await commit(db,[leaseGuard(db,admin),
    db.prepare(`DELETE FROM pipeline_leases WHERE lease_name LIKE 'news-%' AND lease_name<>'news-admin'`),
    db.prepare(`UPDATE processing_runs SET status='failed',error_class='offline_hold',completed_at=${sqlNow},
      updated_at=${sqlNow} WHERE status='processing'`),
    // A new grant must start at the first page, even after an offline cutover.
    ...INSTAGRAM_SOURCES.flatMap(source => [
      db.prepare(`INSERT INTO source_health (source,possible_gap) VALUES (?,1)
        ON CONFLICT(source) DO UPDATE SET next_cursor=NULL,watermark_post_id=NULL,
          watermark_published_at=NULL,possible_gap=1,updated_at=${sqlNow}`).bind(source),
      requireSQL(db,`EXISTS (SELECT 1 FROM source_health WHERE source=? AND next_cursor IS NULL
        AND watermark_post_id IS NULL AND watermark_published_at IS NULL AND possible_gap=1)`,source),
    ]),
    db.prepare("UPDATE news_articles SET article_status='superseded' WHERE article_status='published'"),
    db.prepare("UPDATE news_events SET review_state='needs_review' WHERE review_state='auto_approved' OR review_state LIKE 'reviewed:%'"),
    requireSQL(db,"NOT EXISTS (SELECT 1 FROM news_articles WHERE article_status='published')"),
    leaseGuard(db,admin)]);
}

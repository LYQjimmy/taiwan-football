import "server-only";

import { commit, leaseGuard, requireSQL, type Lease } from "./news/write-fence.server";
import { getD1 } from "../db";
import type { PublicInstagramPost } from "./meta-instagram.server";

import { bindObservation, changeAvailability, grantGuard, headGuard, headSQL, installedHead, invalidate, observation, type Head } from "./news/observations.server";

export type RawPostUpsertResult = {
  rawPostId: string;
  revisionId: string;
  created: boolean;
  revised: boolean;
};

function normalizeSourcePublishedAt(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) throw new Error("Instagram returned an invalid post timestamp.");
  return date.toISOString();
}

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

export async function buildRawPostContentHash(post: PublicInstagramPost): Promise<string> {
  return sha256(JSON.stringify({
    caption: post.caption ?? null,
    media_type: post.media_type,
    permalink: post.permalink,
    timestamp: normalizeSourcePublishedAt(post.timestamp),
  }));
}

async function stableRawPostId(source: string, sourcePostId: string): Promise<string> {
  return `raw_${(await sha256(`${source}:${sourcePostId}`)).slice(0, 32)}`;
}

export type RawContext = { database: D1Database; lease: Lease; fetchId: string; guards: () => D1PreparedStatement[] };

export async function upsertRawPosts(posts: readonly PublicInstagramPost[], context: RawContext): Promise<RawPostUpsertResult[]> {
  const { database: db, fetchId, lease } = context;
  const results: RawPostUpsertResult[] = [];
  for (const post of posts) {
    if (lease.name !== "news-fetch:" + post.source) throw new Error("lease_invalid");
    const guards = () => [leaseGuard(db, lease), grantGuard(db, post.source), ...context.guards()];
    const h = await db.prepare(headSQL + " WHERE p.source=? AND p.source_post_id=?").bind(post.source, post.id).first<Head>();
    const raw = h?.raw_post_id ?? await stableRawPostId(post.source, post.id);
    const hash = await buildRawPostContentHash(post);
    const now = new Date().toISOString(), published = normalizeSourcePublishedAt(post.timestamp);
    if (h && (!h.seq || !["content","baseline","restored"].includes(h.kind ?? "")))
      throw new Error("run_not_claimed");
    const same = h?.content_hash === hash;
    if (h?.last_fetch_id === fetchId && !same) throw new Error("run_not_claimed");
    const writes = [...guards(), h ? headGuard(db,h) :
      requireSQL(db,"NOT EXISTS (SELECT 1 FROM raw_posts WHERE raw_post_id=?)",raw)];
    if (!h) writes.push(db.prepare(`INSERT INTO raw_posts
      (raw_post_id,source,source_post_id,caption_raw,media_type,source_permalink,source_published_at,
       first_seen_at,last_seen_at,processed,created_at,content_hash)
       VALUES (?,?,?,?,?,?,?,?,?,0,?,?)`).bind(raw,post.source,post.id,post.caption ?? null,post.media_type,
        post.permalink,published,now,now,now,hash));
    if (h) writes.push(requireSQL(db, "EXISTS (SELECT 1 FROM raw_posts WHERE raw_post_id=? AND unavailable_at IS NULL)",raw));
    const prior = await db.prepare("SELECT revision_id FROM raw_post_revisions WHERE raw_post_id=? AND content_hash=?")
      .bind(raw,hash).first<{revision_id:string}>();
    const rev = prior?.revision_id ?? "rev_" + raw.slice(4) + "_" + hash.slice(0,24);
    if (same && rev !== h.current_revision_id) throw new Error("run_not_claimed");
    if (!prior && !same) writes.push(db.prepare(`INSERT INTO raw_post_revisions
      (revision_id,raw_post_id,revision_number,content_hash,caption_raw,media_type,source_permalink,source_published_at,observed_at)
      SELECT ?,?,COALESCE(MAX(revision_number),0)+1,?,?,?,?,?,? FROM raw_post_revisions WHERE raw_post_id=?`)
      .bind(rev,raw,hash,post.caption ?? null,post.media_type,post.permalink,published,now,raw));
    writes.push(requireSQL(db,`EXISTS (SELECT 1 FROM raw_post_revisions WHERE raw_post_id=? AND revision_id=?
      AND content_hash=? AND caption_raw IS ? AND media_type=? AND source_permalink=? AND source_published_at=?
      AND unavailable_at IS NULL)`,raw,rev,hash,post.caption ?? null,post.media_type,post.permalink,published));
    if (same) {
      if (h.last_fetch_id !== fetchId) writes.push(db.prepare(`UPDATE raw_posts SET last_seen_at=MAX(?,last_seen_at),
        last_fetch_id=? WHERE raw_post_id=?`).bind(now,fetchId,raw));
    } else {
      const id = crypto.randomUUID(), seq = (h?.seq ?? 0) + 1;
      writes.push(observation(db,id,raw,rev,seq,fetchId,"content",now),bindObservation(db,id,post.source));
      if (h) writes.push(...invalidate(db,h,id,"content",now));
      writes.push(db.prepare(`UPDATE raw_posts SET caption_raw=?,media_type=?,source_permalink=?,source_published_at=?,
        last_seen_at=MAX(?,last_seen_at),processed=0,content_hash=?,current_revision_id=?,current_observation_id=?,
        last_fetch_id=? WHERE raw_post_id=?`).bind(post.caption ?? null,post.media_type,post.permalink,published,
          now,hash,rev,id,fetchId,raw),installedHead(db,raw,id,seq));
    }
    await commit(db,[...writes,
      requireSQL(db,`EXISTS (SELECT 1 FROM raw_posts p JOIN raw_post_observations o ON p.current_observation_id=o.observation_id
        AND o.raw_post_id=p.raw_post_id AND o.revision_id=p.current_revision_id WHERE p.raw_post_id=? AND p.content_hash=?
        AND p.unavailable_at IS NULL AND p.last_fetch_id=? AND p.current_revision_id=?
        AND (o.operation_id=? OR o.observation_id IS ?))`,raw,hash,fetchId,rev,fetchId,same?h.current_observation_id:null),
      ...guards()]);
    results.push({rawPostId:raw,revisionId:rev,created:!h,revised:Boolean(h && !same)});
  }
  return results;
}

// Offline upgrade only, with both writers drained. Never infer an observation
// for a historical assertion, or reset a head installed by another writer.
export async function initializeObservations(db: D1Database) {
  const rows = await db.prepare(`${headSQL} JOIN raw_post_revisions v ON p.current_revision_id=v.revision_id
    AND p.raw_post_id=v.raw_post_id AND p.content_hash=v.content_hash WHERE p.current_observation_id IS NULL
    AND (v.unavailable_at IS NULL OR p.unavailable_at IS NOT NULL)
    AND p.caption_raw IS v.caption_raw AND p.media_type=v.media_type AND p.source_permalink=v.source_permalink
    AND p.source_published_at=v.source_published_at`).all<Head>();
  let initialized = 0;
  for (const h of rows.results ?? []) {
    const p = await db.prepare(`SELECT source, source_post_id id, caption_raw caption, media_type, source_permalink permalink,
      source_published_at timestamp FROM raw_posts WHERE raw_post_id=?`).bind(h.raw_post_id).first<PublicInstagramPost>();
    if (!p || await buildRawPostContentHash(p) !== h.content_hash) continue;
    const id = crypto.randomUUID(), now = new Date().toISOString();
    await commit(db,[headGuard(db,h),observation(db,id,h.raw_post_id,h.current_revision_id,1,"baseline-v2",
      h.unavailable_at ? "unavailable" : "baseline",now),...invalidate(db,h,id,"baseline",now),
      ...(h.unavailable_at ? [] : [bindObservation(db,id,h.source)]),
      db.prepare("UPDATE raw_posts SET current_observation_id=?,processed=0 WHERE raw_post_id=?").bind(id,h.raw_post_id),
      installedHead(db,h.raw_post_id,id,1)]);
    initialized++;
  }
  return initialized;
}

export async function markRawPostsUnavailable(source: string, sourcePostIds: readonly string[], at = new Date().toISOString()) {
  const db = await getD1();
  let count = 0;
  for (const external of new Set(sourcePostIds)) {
    const h = await db.prepare(headSQL + " WHERE p.source=? AND p.source_post_id=?").bind(source,external).first<Head>();
    if (h && await changeAvailability(db,h,"unavailable","unavailable:"+at,at)) count++;
  }
  return count;
}

// Only a separately approved, isolated dependency closure can be erased.
// Never erase a cross-source event or an unresolved dispute by association.
export async function purgeMetaPlatformPost(source:string,sourcePostId:string,
  request:{database:D1Database; authority:Lease; operation:string; observationId:string; eventIds:string[]}) {
  if (!request || request.authority.name!=="news-admin" || !request.operation || !sourcePostId)
    throw new Error("control_denied");
  const {database:db,authority}=request;
  const h=await db.prepare(headSQL+" WHERE p.source=? AND p.source_post_id=?").bind(source,sourcePostId).first<Head>();
  if (!h) return false;
  const id=h.raw_post_id;
  if (h.kind!=="revoked" || h.current_observation_id!==request.observationId) throw new Error("control_denied");
  const events="SELECT value FROM json_each(?)";
  const scope=JSON.stringify([...new Set(request.eventIds)].sort());
  const chain=`SELECT article_id FROM news_articles WHERE event_id IN (${events})`;
  const closed=()=>requireSQL(db,"NOT EXISTS (SELECT 1 FROM pipeline_leases WHERE lease_name IN ('news-grant:'||?,'news-fetch:'||?))",source,source);
  await commit(db,[leaseGuard(db,authority),closed(),headGuard(db,h),
    requireSQL(db,`EXISTS (SELECT 1 FROM raw_post_observations WHERE observation_id=? AND operation_id=? AND kind='revoked')
      AND (SELECT json_group_array(DISTINCT event_id ORDER BY event_id) FROM event_sources WHERE raw_post_id=?)=?
      AND NOT EXISTS (SELECT 1 FROM event_sources WHERE event_id IN (${events}) AND raw_post_id<>?)
      AND NOT EXISTS (SELECT 1 FROM news_events WHERE event_id IN (${events}) AND
        (review_state<>'auto_approved' OR merged_into_event_id IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM event_merge_history WHERE source_event_id IN (${events}) OR target_event_id IN (${events}))
      AND NOT EXISTS (SELECT 1 FROM article_revisions r JOIN article_evidence ae USING(article_revision_id)
        JOIN source_assertions s USING(assertion_id) WHERE r.article_id IN (${chain}) AND s.raw_post_id<>?)`,
      request.observationId,request.operation,id,scope,scope,id,scope,scope,scope,scope,id),
    db.prepare(`DELETE FROM article_evidence WHERE article_revision_id IN
      (SELECT article_revision_id FROM article_revisions WHERE article_id IN (${chain}))`).bind(scope),
    db.prepare(`DELETE FROM article_revisions WHERE article_id IN (${chain})`).bind(scope),
    db.prepare(`DELETE FROM news_articles WHERE event_id IN (${events})`).bind(scope),
    db.prepare("DELETE FROM event_sources WHERE raw_post_id=?").bind(id),
    db.prepare(`DELETE FROM news_events WHERE event_id IN (${events})`).bind(scope),
    db.prepare(`DELETE FROM assertion_status_history WHERE assertion_id IN
      (SELECT assertion_id FROM source_assertions WHERE raw_post_id=?)`).bind(id),
    db.prepare("DELETE FROM source_assertions WHERE raw_post_id=?").bind(id),
    db.prepare("DELETE FROM processing_runs WHERE raw_post_id=?").bind(id),
    db.prepare("UPDATE raw_posts SET current_observation_id=NULL,current_revision_id=NULL WHERE raw_post_id=?").bind(id),
    db.prepare("DELETE FROM raw_post_observations WHERE raw_post_id=?").bind(id),
    db.prepare("DELETE FROM raw_post_revisions WHERE raw_post_id=?").bind(id),
    db.prepare("DELETE FROM raw_posts WHERE raw_post_id=?").bind(id),
    db.prepare(`UPDATE source_health SET watermark_post_id=NULL,watermark_published_at=NULL,next_cursor=NULL,possible_gap=1
      WHERE source=? AND watermark_post_id=?`).bind(source,sourcePostId),
    requireSQL(db,"NOT EXISTS (SELECT 1 FROM raw_posts WHERE raw_post_id=?)",id),closed(),leaseGuard(db,authority)]);
  return true;
}

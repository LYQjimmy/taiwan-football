import "server-only";

import { commit, leasedWrite, requireSQL, type Lease } from "./news/write-fence.server";
import { getD1 } from "../db";
import type { PublicInstagramPost } from "./meta-instagram.server";

type ExistingRawPost = {
  raw_post_id: string;
  content_hash: string | null;
  current_revision_id: string | null;
  unavailable_at: string | null;
  caption_raw: string | null;
  media_type: string;
  source_permalink: string;
  source_published_at: string;
};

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

export async function upsertRawPosts(
  posts: readonly PublicInstagramPost[],
  context?: { database: D1Database; lease: Lease },
): Promise<RawPostUpsertResult[]> {
  if (posts.length === 0) return [];

  const database = context?.database ?? await getD1();
  const save = (writes: D1PreparedStatement[]) => context
    ? leasedWrite(database, context.lease, writes) : commit(database, writes);
  const observedAt = new Date().toISOString();
  const results: RawPostUpsertResult[] = [];

  for (const post of posts) {
    const existing = await database
      .prepare(`SELECT raw_post_id, content_hash, current_revision_id, unavailable_at, caption_raw, media_type, source_permalink, source_published_at
        FROM raw_posts WHERE source = ? AND source_post_id = ? LIMIT 1`)
      .bind(post.source, post.id)
      .first<ExistingRawPost>();
    const contentHash = await buildRawPostContentHash(post);
    const rawPostId = existing?.raw_post_id ?? await stableRawPostId(post.source, post.id);

    // A withdrawal can change availability without changing the revision or hash.
    const current = existing
      ? requireSQL(database, `EXISTS (SELECT 1 FROM raw_posts WHERE raw_post_id=?
          AND current_revision_id IS ? AND content_hash IS ? AND unavailable_at IS ?)`,
        rawPostId, existing.current_revision_id, existing.content_hash, existing.unavailable_at)
      : requireSQL(database, "NOT EXISTS (SELECT 1 FROM raw_posts WHERE raw_post_id=?)", rawPostId);
    if (existing?.content_hash === contentHash && existing.current_revision_id) {
      const update = database.prepare(`UPDATE raw_posts SET
        last_seen_at = CASE WHEN ? > last_seen_at THEN ? ELSE last_seen_at END,
        unavailable_at = NULL
        WHERE raw_post_id = ?`).bind(observedAt, observedAt, rawPostId);
      await save([current, update]);
      results.push({ rawPostId, revisionId: existing.current_revision_id, created: false, revised: false });
      continue;
    }

    const maxRevision = existing
      ? await database.prepare("SELECT COALESCE(MAX(revision_number), 0) AS value FROM raw_post_revisions WHERE raw_post_id = ?")
        .bind(rawPostId).first<{ value: number }>()
      : null;
    const revisionNumber = (maxRevision?.value ?? 0) + 1;
    const revisionId = `rev_${rawPostId.slice(4)}_${contentHash.slice(0, 24)}`;
    const publishedAt = normalizeSourcePublishedAt(post.timestamp);

    const statements = existing
      ? [
          database.prepare(`INSERT INTO raw_post_revisions (
            revision_id, raw_post_id, revision_number, content_hash, caption_raw, media_type,
            source_permalink, source_published_at, observed_at, unavailable_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`).bind(
            revisionId, rawPostId, revisionNumber, contentHash, post.caption ?? null,
            post.media_type, post.permalink, publishedAt, observedAt,
          ),
          database.prepare(`UPDATE raw_posts SET
            caption_raw = ?, media_type = ?, source_permalink = ?, source_published_at = ?,
            last_seen_at = ?, processed = 0, content_hash = ?, current_revision_id = ?, unavailable_at = NULL
            WHERE raw_post_id = ?`).bind(
            post.caption ?? null, post.media_type, post.permalink, publishedAt,
            observedAt, contentHash, revisionId, rawPostId,
          ),
        ]
      : [
          database.prepare(`INSERT INTO raw_posts (
            raw_post_id, source, source_post_id, caption_raw, media_type, source_permalink,
            source_published_at, first_seen_at, last_seen_at, processed, created_at,
            content_hash, current_revision_id, unavailable_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL)`).bind(
            rawPostId, post.source, post.id, post.caption ?? null, post.media_type,
            post.permalink, publishedAt, observedAt, observedAt, observedAt, contentHash, revisionId,
          ),
          database.prepare(`INSERT INTO raw_post_revisions (
            revision_id, raw_post_id, revision_number, content_hash, caption_raw, media_type,
            source_permalink, source_published_at, observed_at, unavailable_at
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, NULL)`).bind(
            revisionId, rawPostId, contentHash, post.caption ?? null, post.media_type,
            post.permalink, publishedAt, observedAt,
          ),
        ];
    await save([current, ...statements]);
    results.push({ rawPostId, revisionId, created: !existing, revised: Boolean(existing) });
  }
  return results;
}

export async function markRawPostsUnavailable(source: string, sourcePostIds: readonly string[], observedAt = new Date().toISOString()): Promise<number> {
  if (sourcePostIds.length === 0) return 0;
  const database = await getD1();
  const placeholders = sourcePostIds.map(() => "?").join(",");
  const result = await database.prepare(
    `UPDATE raw_posts SET unavailable_at = ?, processed = 0 WHERE source = ? AND source_post_id IN (${placeholders})`,
  ).bind(observedAt, source, ...sourcePostIds).run();
  return Number(result.meta?.changes ?? 0);
}

export async function purgeMetaPlatformPost(source: string, sourcePostId: string): Promise<boolean> {
  if (!['fabriziorom', '433'].includes(source) || !sourcePostId) throw new Error("invalid_platform_post");
  const database = await getD1();
  const row = await database.prepare("SELECT raw_post_id FROM raw_posts WHERE source = ? AND source_post_id = ? LIMIT 1")
    .bind(source, sourcePostId).first<{ raw_post_id: string }>();
  if (!row) return false;
  const id = row.raw_post_id;
  const statements = [
    database.prepare(`DELETE FROM article_evidence WHERE assertion_id IN (
      SELECT assertion_id FROM source_assertions WHERE raw_post_id = ?
    )`).bind(id),
    database.prepare(`UPDATE news_articles SET article_status = 'superseded', updated_at = ? WHERE event_id IN (
      SELECT event_id FROM event_sources WHERE raw_post_id = ?
    )`).bind(new Date().toISOString(), id),
    database.prepare("DELETE FROM event_sources WHERE raw_post_id = ?").bind(id),
    database.prepare(`DELETE FROM assertion_status_history WHERE assertion_id IN (
      SELECT assertion_id FROM source_assertions WHERE raw_post_id = ?
    )`).bind(id),
    database.prepare("DELETE FROM source_assertions WHERE raw_post_id = ?").bind(id),
    database.prepare(`UPDATE event_merge_history SET processing_run_id = NULL WHERE processing_run_id IN (
      SELECT run_id FROM processing_runs WHERE raw_post_id = ?
    )`).bind(id),
    database.prepare(`DELETE FROM pipeline_leases WHERE lease_name IN (
      SELECT 'news-task:' || run_id FROM processing_runs WHERE raw_post_id = ?
    )`).bind(id),
    database.prepare("DELETE FROM processing_runs WHERE raw_post_id = ?").bind(id),
    database.prepare("DELETE FROM raw_post_revisions WHERE raw_post_id = ?").bind(id),
    database.prepare("DELETE FROM raw_posts WHERE raw_post_id = ?").bind(id),
  ];
  const results = await database.batch(statements);
  if (results.some((result) => !result.success)) throw new Error("platform_post_purge_failed");
  return true;
}

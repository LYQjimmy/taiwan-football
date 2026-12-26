import "server-only";
import { liveExpiry } from "./observation-sql";
import { buildRawPostContentHash, upsertRawPosts } from "../raw-posts.server";
import type { InstagramSource, PublicInstagramPost } from "../meta-instagram.server";
import { commit, leaseGuard, requireSQL, sqlNow, type Lease } from "./write-fence.server";
import { sourceHealth } from "./source-health.server";
import { NEWS_DUAL_PROTOCOL, NEWS_SINGLE_SOURCE_PROTOCOL, sourcesForProtocol, type NewsProtocol } from "./single-source";

// The scope is chosen by the server route/protocol, never by received segments.
export const SINGLE_SOURCE_ROUTE = "news-site-fetch-433";
function fetchSources(parent: Lease, protocol: NewsProtocol = NEWS_DUAL_PROTOCOL): readonly InstagramSource[] {
  if (protocol === NEWS_SINGLE_SOURCE_PROTOCOL || parent.name === SINGLE_SOURCE_ROUTE)
    return sourcesForProtocol(NEWS_SINGLE_SOURCE_PROTOCOL);
  return sourcesForProtocol(protocol);
}
type Checkpoint = {
  watermark_post_id: string | null; watermark_published_at: string | null;
  next_cursor: string | null; possible_gap: number;
};
type Receipt = {
  id: string; route: string; parent: string; grant: string; limit: number; start: string;
  protocol?: typeof NEWS_SINGLE_SOURCE_PROTOCOL;
  digest?: string; end?: string; consumed?: boolean;
};
export type Segment = {
  source: InstagramSource; fetch_id: string; success: boolean; error_class: string | null;
  possible_gap: boolean; next_cursor: string | null; watermark_post_id: string | null;
  pages: { cursor: string | null; next: string | null; end: boolean; error: string | null; posts: PublicInstagramPost[] }[];
};

async function hash(value: unknown) {
  const data = new TextEncoder().encode(JSON.stringify(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)), n => n.toString(16).padStart(2,"0")).join("");
}
const pointSQL = "SELECT watermark_post_id, watermark_published_at, next_cursor, possible_gap FROM source_health WHERE source=?";
function checkpoint(db: D1Database, source: string, c: Checkpoint | null) {
  return c ? requireSQL(db,`EXISTS (${pointSQL} AND watermark_post_id IS ? AND watermark_published_at IS ?
    AND next_cursor IS ? AND possible_gap=?)`,source,c.watermark_post_id,c.watermark_published_at,c.next_cursor,c.possible_gap)
    : requireSQL(db,`NOT EXISTS (${pointSQL})`,source);
}
function permissions(db:D1Database, source:string, receipt:Receipt) {
  return ["grant","access"].map(purpose=>leaseGuard(db,{name:"news-"+purpose+":"+source,owner:receipt.grant}));
}
function receiptProtocol(receipt: Receipt): NewsProtocol {
  return receipt.protocol === 3 ? 3 : NEWS_DUAL_PROTOCOL;
}
// Acquire the required locks in the same order before any provider call. Only
// digests of cursor-bearing checkpoints are stored in lease receipts.
export async function beginFetch(db: D1Database, parent: Lease, limit: number, protocol: NewsProtocol = NEWS_DUAL_PROTOCOL) {
  const writes = [leaseGuard(db,parent)];
  const states = [];
  for (const source of fetchSources(parent, protocol)) {
    const name = "news-fetch:"+source;
    const c = await db.prepare(pointSQL).bind(source).first<Checkpoint>();
    const auth = await db.prepare("SELECT owner_token FROM pipeline_leases WHERE lease_name=?")
      .bind("news-grant:"+source).first<{owner_token:string}>();
    if (!auth?.owner_token) throw new Error("lease_invalid");
    const r: Receipt = { id:crypto.randomUUID(),route:parent.name,parent:parent.owner,
      grant:auth.owner_token,limit,start:await hash(c),
      ...(protocol === 3 ? { protocol: 3 as const } : {}) };
    const owner = JSON.stringify(r);
    writes.push(...permissions(db,source,r),checkpoint(db,source,c),
      db.prepare(`INSERT INTO pipeline_leases (lease_name,owner_token,expires_at,acquired_at)
        SELECT ?,?,expires_at,${sqlNow} FROM pipeline_leases WHERE lease_name=? AND owner_token=?
        ON CONFLICT(lease_name) DO UPDATE SET owner_token=excluded.owner_token,expires_at=excluded.expires_at,
        acquired_at=excluded.acquired_at WHERE NOT ${liveExpiry("pipeline_leases")}
        OR NOT EXISTS (SELECT 1 FROM pipeline_leases old WHERE old.lease_name=json_extract(pipeline_leases.owner_token,'$.route')
          AND old.owner_token=json_extract(pipeline_leases.owner_token,'$.parent') AND ${liveExpiry("old")})`)
        .bind(name,owner,parent.name,parent.owner),leaseGuard(db,{name,owner}));
    states.push({source,fetch_id:r.id,next_cursor:c?.next_cursor ?? null,possible_gap:Boolean(c?.possible_gap),
      watermark_post_id:c?.watermark_post_id ?? null,watermark_published_at:c?.watermark_published_at ?? null});
  }
  await commit(db,[...writes,leaseGuard(db,parent)]);
  return states;
}

// Re-read the live source and parent leases before each network dispatch.
// A committed or superseded fetch cannot authorize another page.
export async function authorizePage(db: D1Database, parent: Lease, source: string, fetchId: string,
  protocol: NewsProtocol = NEWS_DUAL_PROTOCOL) {
  const allowed: readonly string[] = fetchSources(parent, protocol);
  if (!allowed.includes(source)) throw new Error("lease_invalid");
  const permitted = await db.prepare(`SELECT 1 FROM pipeline_leases f
    JOIN pipeline_leases route ON route.lease_name=? AND route.owner_token=?
    JOIN pipeline_leases g ON g.lease_name='news-grant:'||? AND g.owner_token=json_extract(f.owner_token,'$.grant')
    JOIN pipeline_leases access ON access.lease_name='news-access:'||? AND access.owner_token=g.owner_token
    WHERE f.lease_name='news-fetch:'||? AND json_extract(f.owner_token,'$.id')=?
      AND COALESCE(json_extract(f.owner_token,'$.protocol'),2)=?
      AND json_extract(f.owner_token,'$.route')=route.lease_name
      AND json_extract(f.owner_token,'$.parent')=route.owner_token
      AND json_extract(f.owner_token,'$.digest') IS NULL
      AND ${liveExpiry("f")} AND ${liveExpiry("route")} AND ${liveExpiry("g")} AND ${liveExpiry("access")}`)
    .bind(parent.name,parent.owner,source,source,source,fetchId,protocol).first();
  if (!permitted) throw new Error("lease_invalid");
}

export function releaseFetch(db: D1Database, parent: Lease, protocol: NewsProtocol = NEWS_DUAL_PROTOCOL) {
  const names = fetchSources(parent, protocol).map(source => "'news-fetch:" + source + "'").join(",");
  return db.prepare(`DELETE FROM pipeline_leases WHERE lease_name IN (${names})
    AND json_extract(owner_token,'$.parent')=? AND json_extract(owner_token,'$.route')=?`).bind(parent.owner,parent.name);
}

async function materialize(db: D1Database, parent: Lease, s: Segment, protocol: NewsProtocol) {
  if (!fetchSources(parent, protocol).includes(s.source)) throw new Error("lease_invalid");
  const name = "news-fetch:"+s.source;
  const row = await db.prepare("SELECT owner_token FROM pipeline_leases WHERE lease_name=?").bind(name).first<{owner_token:string}>();
  if (!row) throw new Error("lease_invalid");
  const r:Receipt = JSON.parse(row.owner_token);
  if (r.id!==s.fetch_id || r.parent!==parent.owner || r.route!==parent.name || r.consumed ||
      receiptProtocol(r)!==protocol) throw new Error("lease_invalid");
  const c = await db.prepare(pointSQL).bind(s.source).first<Checkpoint>();
  if ((r.end ?? r.start)!==await hash(c)) throw new Error("lease_invalid");
  const posts = new Map<string,PublicInstagramPost>(), items = new Map<string,string>();
  const pages = [];
  for (const p of s.pages) {
    const list = [];
    for (const post of p.posts) {
      const h = await buildRawPostContentHash(post);
      if (post.source!==s.source || (items.has(post.id) && items.get(post.id)!==h)) throw new Error(r.digest?"lease_invalid":"schema_invalid");
      list.push([post.id,h]);
      posts.set(post.id,post);
      items.set(post.id,h);
    }
    pages.push([p.cursor,p.next,p.end,p.error,list]);
  }
  const digest = await hash([protocol,r.id,r.parent,r.route,r.limit,r.start,s.source,pages,[...items],
    s.success,s.error_class,s.next_cursor,s.possible_gap,s.watermark_post_id]);
  return {s,name,r,c,digest,owner:row.owner_token,items:[...items],posts:[...posts.values()]};
}
type Unit = Awaited<ReturnType<typeof materialize>>;

function validate({s,c,r,posts}:Unit) {
  if (r.end) return;
  const cursors = new Set<string>();
  let cursor = c?.next_cursor ?? null;
  if (!s.pages.length || s.pages.length>r.limit) throw new Error("schema_invalid");
  for (const [i,p] of s.pages.entries()) {
    if ((p.next && !/^[A-Za-z0-9_-]{1,2000}$/.test(p.next)) || cursor!==p.cursor || (i && !cursor) || (cursor && cursors.has(cursor)) ||
        p.end!==(p.next===null && !p.error) || (p.error && (p.posts.length || p.next || i!==s.pages.length-1)))
      throw new Error("schema_invalid");
    if (cursor) cursors.add(cursor);
    cursor=p.next;
  }
  const error = s.pages.at(-1)!.error;
  const newest = [...posts].sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp))[0];
  if (s.success===!!error || s.error_class!==error || s.next_cursor!==cursor ||
      s.possible_gap!==Boolean(error || cursor) || (cursor && cursors.has(cursor)) ||
      s.watermark_post_id!==(newest?.id ?? null)) throw new Error("schema_invalid");
}

function guards(db:D1Database,parent:Lease,u:Unit) {
  return [leaseGuard(db,parent),leaseGuard(db,u),...permissions(db,u.s.source,u.r),checkpoint(db,u.s.source,u.c)];
}
function advance(db:D1Database,u:Unit,patch:Partial<Receipt>) {
  const old=u.owner;
  Object.assign(u.r,patch);
  u.owner=JSON.stringify(u.r);
  return [db.prepare("UPDATE pipeline_leases SET owner_token=? WHERE lease_name=? AND owner_token=?")
    .bind(u.owner,u.name,old),leaseGuard(db,u)];
}

async function settle(db:D1Database,parent:Lease,u:Unit) {
  if (u.r.end) return;
  const {s,c,posts}=u;
  await upsertRawPosts(posts,{database:db,lease:u,fetchId:s.fetch_id,guards:()=>guards(db,parent,u)});
  const newest=posts.find(p=>p.id===s.watermark_post_id);
  // A resumed tail cannot attest the newest header. Keep the old watermark
  // until a fresh traversal can establish it.
  const promote = !s.possible_gap && !c?.next_cursor && newest &&
    (!c?.watermark_published_at || Date.parse(newest.timestamp)>Date.parse(c.watermark_published_at));
  const next:Checkpoint={
    watermark_post_id:promote ? newest.id : c?.watermark_post_id ?? null,
    watermark_published_at:promote ? new Date(newest.timestamp).toISOString() : c?.watermark_published_at ?? null,
    next_cursor:s.success?s.next_cursor:c?.next_cursor ?? null,possible_gap:Number(s.possible_gap),
  };
  const now=new Date().toISOString();
  await commit(db,[...guards(db,parent,u),
    requireSQL(db,`(SELECT COUNT(*) FROM json_each(?) j JOIN raw_posts p ON p.source=? AND p.source_post_id=json_extract(j.value,'$[0]')
      JOIN raw_post_observations o ON o.observation_id=p.current_observation_id AND o.raw_post_id=p.raw_post_id
        AND o.revision_id=p.current_revision_id AND o.kind IN ('baseline','content','restored')
      JOIN raw_post_revisions v ON v.revision_id=o.revision_id AND v.raw_post_id=p.raw_post_id AND v.content_hash=p.content_hash
      WHERE p.last_fetch_id=? AND p.content_hash=json_extract(j.value,'$[1]') AND p.unavailable_at IS NULL AND v.unavailable_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM raw_post_observations x WHERE x.raw_post_id=p.raw_post_id
          AND x.operation_id=p.last_fetch_id AND x.observation_id<>o.observation_id))=?`,JSON.stringify(u.items),s.source,s.fetch_id,posts.length),
    sourceHealth(db,{source:s.source,success:s.success,attemptedAt:now,errorClass:s.error_class,
      newestPostId:next.watermark_post_id,newestPublishedAt:next.watermark_published_at,nextCursor:next.next_cursor,possibleGap:s.possible_gap}),
    checkpoint(db,s.source,next),...advance(db,u,{end:await hash(next)}),leaseGuard(db,parent),...permissions(db,s.source,u.r)]);
  u.c=next;
}

export async function acceptFetch(db:D1Database,parent:Lease,segments:Segment[], protocol: NewsProtocol = NEWS_DUAL_PROTOCOL) {
  const expected = fetchSources(parent, protocol);
  const units:Unit[]=[];
  for (const source of expected) {
    const s=segments.find(x=>x.source===source);
    if (!s || segments.length!==expected.length) throw new Error("schema_invalid");
    units.push(await materialize(db,parent,s,protocol));
  }
  const digest=await hash(units.map(u=>[u.s.source,u.digest]));
  for (const u of units) {
    if (u.r.digest && u.r.digest!==digest) throw new Error("lease_invalid");
    validate(u);
  }
  await commit(db,units.flatMap(u=>[...guards(db,parent,u),...advance(db,u,{digest})]));
  for (const u of units) await settle(db,parent,u);
  // Spend permission to claim once, including empty cycles. An uncertain
  // response can only be retried under a fresh owner after expiry.
  await commit(db,units.flatMap(u=>[...guards(db,parent,u),...advance(db,u,{consumed:true})]));
  return units.reduce((n,u)=>n+u.posts.length,0);
}

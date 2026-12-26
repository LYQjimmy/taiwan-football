import "server-only";
import { liveExpiry } from "./observation-sql";

import { getD1 } from "../../db";
import { getInstagramSourcePages, type InstagramSource } from "../meta-instagram.server";
import { SINGLE_SOURCE_ROUTE, authorizePage, beginFetch, acceptFetch, releaseFetch, type Segment } from "./fetch.server";
import { processPendingNews } from "./pipeline.server";
import { commit, sqlNow } from "./write-fence.server";
import { singleSourcePolicy } from "./single-source";

export async function runNewsSync(options: { only433?: boolean; maxPages?: number; processLimit?: number; database?:D1Database;
  beforePage?:()=>Promise<void>; fetchPages?:typeof getInstagramSourcePages; provider?:import("./types").AIProvider } = {}) {
  if (singleSourcePolicy(process.env).status !== "disabled") throw new Error("single_source_requires_sidecar_protocol");
  const database = options.database ?? await getD1();
  const only433 = options.only433 === true;
  const parent = {name:only433 ? SINGLE_SOURCE_ROUTE : "news-site-fetch",owner:crypto.randomUUID()};
  const limit=Math.max(1,Math.min(5,options.maxPages ?? 3));
  const totals: Record<InstagramSource, number> = { fabriziorom: 0, "433": 0 };
  const failures:InstagramSource[]=[];
  await database.prepare(`INSERT INTO pipeline_leases (lease_name,owner_token,acquired_at,expires_at)
    VALUES (?,?,${sqlNow},strftime('%Y-%m-%dT%H:%M:%fZ','now','+270 seconds'))
    ON CONFLICT(lease_name) DO UPDATE SET owner_token=excluded.owner_token,acquired_at=excluded.acquired_at,
    expires_at=excluded.expires_at WHERE NOT ${liveExpiry("pipeline_leases")}`).bind(parent.name,parent.owner).run();
  try {
    const states=await beginFetch(database,parent,limit);
    const cursors=Object.fromEntries(states.map(s=>[s.source,s.next_cursor]));
    const result=await (options.fetchPages ?? getInstagramSourcePages)({
      maxPages:limit, cursors, only433,
      beforePage: async source => {
        if (options.beforePage) await options.beforePage();
        await authorizePage(database,parent,source,states.find(s=>s.source===source)!.fetch_id);
      },
    });
    if (only433 && (result.pages.some(p=>p.source!=="433") || result.failures.some(s=>s!=="433")))
      throw new Error("schema_invalid");
    failures.push(...result.failures);
    const segments:Segment[]=states.map(state=>{
      const {source}=state;
      let cursor=state.next_cursor;
      const pages:Segment["pages"]=[];
      for (const page of result.pages.filter(p=>p.source===source)) {
        pages.push({cursor,next:page.nextCursor,end:!page.nextCursor,error:null,posts:page.posts});
        cursor=page.nextCursor;
      }
      const error=failures.includes(source)?"meta_upstream":null;
      if (error) pages.push({cursor,next:null,end:false,error,posts:[]});
      const posts=pages.flatMap(p=>p.posts);
      totals[source]=posts.length;
      return {source,fetch_id:state.fetch_id,pages,success:!error,error_class:error,next_cursor:error?null:cursor,
        possible_gap:Boolean(cursor || error),watermark_post_id:posts.sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp))[0]?.id ?? null};
    });
    await acceptFetch(database,parent,segments);
  } finally {
    await commit(database,[releaseFetch(database,parent),
      database.prepare("DELETE FROM pipeline_leases WHERE lease_name=? AND owner_token=?").bind(parent.name,parent.owner)]);
  }
  if (only433 && failures.length && options.beforePage) throw Error("meta_failure");
  const processing = await processPendingNews({ limit: options.processLimit ?? 8, database, provider:options.provider, only433 });
  return { sourceCounts: totals, failures, processing };
}

import "server-only";
import { AIProviderError, GeminiProvider } from "../ai/gemini.server";
import { liveExpiry, sqlNow } from "./observation-sql";
import {
  geminiPacificDay,
  resolveSharedGeminiDailyLimit,
  SHARED_PAUSE_EXISTS_SQL,
  SHARED_RPM_COUNT_SQL,
} from "./gemini-quota.server";
import { equalToken } from "./sidecar.server";
import { runNewsSync } from "./sync.server";

export type ScheduleEnv = {
  DB:D1Database; MVP_STAGE?:string; REL_NEWS_SYNC?:string; REL_NEWS_UNTIL?:string;
  REL_NEWS_TOKEN?:string; REL_NEWS_GRANT?:string; REL_META_PERMISSION?:string;
  META_PAGE_ACCESS_TOKEN?:string; META_IG_BUSINESS_ACCOUNT_ID?:string; META_GRAPH_API_VERSION?:string;
  GEMINI_API_KEY?:string; REL_GEMINI_FREE?:string; REL_GEMINI_DAY_LIMIT?:string; REL_GEMINI_RPM?:string;
  GEMINI_SEARCH_DAILY_CAP?:string;
};

const response=(status:number)=>new Response(null,{status,headers:{
  "Cache-Control":"private, no-store","X-Robots-Tag":"noindex, nofollow, noarchive",
}});
const day=()=>geminiPacificDay();
const format=/^[a-zA-Z0-9_-]{32,128}$/;
const cap=(value:string|undefined,max:number)=>value && /^[1-9]\d?$/.test(value) && Number(value)<=max ? Number(value):0;
const sharedDayLimit=(env:ScheduleEnv)=>cap(env.REL_GEMINI_DAY_LIMIT,96) ? resolveSharedGeminiDailyLimit({
  REL_GEMINI_DAY_LIMIT:env.REL_GEMINI_DAY_LIMIT,GEMINI_SEARCH_DAILY_CAP:env.GEMINI_SEARCH_DAILY_CAP,
}) : 0;
const enabled=(env:ScheduleEnv)=>{
  const expiry=Date.parse(env.REL_NEWS_UNTIL ?? "");
  return env.MVP_STAGE==="production" && env.REL_NEWS_SYNC==="433" && expiry>Date.now() &&
    new Date(expiry).toISOString()===env.REL_NEWS_UNTIL && format.test(env.REL_NEWS_TOKEN ?? "") &&
    format.test(env.REL_NEWS_GRANT ?? "") && env.REL_NEWS_TOKEN!==env.REL_NEWS_GRANT &&
    env.REL_META_PERMISSION==="business-discovery-433" && env.META_PAGE_ACCESS_TOKEN?.trim() &&
    /^\d+$/.test(env.META_IG_BUSINESS_ACCOUNT_ID ?? "") && /^v\d+\.\d+$/.test(env.META_GRAPH_API_VERSION ?? "") &&
    env.GEMINI_API_KEY?.trim() && env.REL_GEMINI_FREE==="confirmed" &&
    cap(env.REL_GEMINI_DAY_LIMIT,96) && cap(env.REL_GEMINI_RPM,6);
};

const authority=`? > ${sqlNow} AND (SELECT count(*) FROM pipeline_leases
  WHERE lease_name IN ('news-grant:433','news-access:433','news-model:433')
  AND owner_token=? AND ${liveExpiry()})=3 AND NOT ${SHARED_PAUSE_EXISTS_SQL}`;

export async function modelStatus(env:ScheduleEnv) {
  const limit=sharedDayLimit(env);
  const today=day();
  const row=await env.DB.prepare(`SELECT count(*) used,
    ${SHARED_PAUSE_EXISTS_SQL} paused
    FROM pipeline_leases WHERE lease_name GLOB ? OR lease_name GLOB ?`)
    .bind("rel433:call:"+today+":*","news-intel:call:"+today+":*")
    .first<{used:number;paused:number}>();
  return {limit:limit||null,used:row?.used,paused:!!row?.paused,configured:!!enabled(env)};
}

async function cycle(env:ScheduleEnv,slot:string) {
  const {DB:db,REL_NEWS_UNTIL:end,REL_NEWS_GRANT:grant}=env;
  if (!end || !grant) return response(403);
  const admitted=await db.prepare(`SELECT 1 WHERE ${authority}`).bind(end,grant).first();
  if (!admitted) return response(403);
  // Keep the slot even after failure. A delayed adjacent hour cannot overlap.
  const slotName="rel433:slot:"+slot;
  const owner=crypto.randomUUID();
  const claimed=await db.prepare(`INSERT OR IGNORE INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at)
    SELECT ?,?,${sqlNow},strftime('%Y-%m-%dT%H:%M:%fZ','now','+270 seconds') WHERE ${authority}
    AND NOT EXISTS(SELECT 1 FROM pipeline_leases WHERE lease_name GLOB 'rel433:slot:*' AND ${liveExpiry()})
    RETURNING 1`).bind(slotName,owner,end,grant).first();
  if (!claimed) return response(409);
  const current=`${authority} AND EXISTS(SELECT 1 FROM pipeline_leases WHERE lease_name=?
    AND owner_token=? AND ${liveExpiry()})`;
  const args=[end,grant,slotName,owner];
  let stop="";
  async function pause(reason:string) {
    stop=reason;
    await db.prepare(`INSERT OR IGNORE INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at)
      VALUES ('rel433:pause',?,${sqlNow},${sqlNow})`).bind(reason).run();
  }
  const provider=new GeminiProvider({
    async reserve(){
      const today=day();
      // One atomic, non-refundable reservation per actual model dispatch,
      // shared across runs and across all grant generations.
      const ok=await db.prepare(`INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at)
        SELECT ?,?,${sqlNow},strftime('%Y-%m-%dT%H:%M:%fZ','now','+8 days') WHERE ${current}
        AND (SELECT count(*) FROM pipeline_leases WHERE lease_name GLOB ? OR lease_name GLOB ?) < ?
        AND ${SHARED_RPM_COUNT_SQL} < ? RETURNING 1`)
        .bind("rel433:call:"+today+":"+crypto.randomUUID(),slot,...args,"rel433:call:"+today+":*","news-intel:call:"+today+":*",
          sharedDayLimit(env),cap(env.REL_GEMINI_RPM,6)).first();
      if (!ok || day()!==today) {
        stop="model_budget";
        throw new AIProviderError("quota_exhausted",true);
      }
    },
    stop:error=>pause(error.metadata.httpStatus===429?"model_quota":"model_permission"),
  });
  const record=(reason:string|null)=>db.prepare(`INSERT INTO pipeline_health
    (pipeline_name,last_attempt_at,last_success_at,last_error_class,updated_at)
    VALUES ('rel-433',${sqlNow},CASE WHEN ? IS NULL THEN ${sqlNow} END,?,${sqlNow})
    ON CONFLICT(pipeline_name) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,
    last_success_at=coalesce(excluded.last_success_at,last_success_at),
    last_error_class=excluded.last_error_class,updated_at=excluded.updated_at`).bind(reason,reason).run();
  await record("running");
  await db.prepare(`DELETE FROM pipeline_leases WHERE (lease_name GLOB 'rel433:call:*' OR lease_name GLOB 'rel433:slot:*')
    AND acquired_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days')`).run();
  try {
    const {processing}=await runNewsSync({database:db,only433:true,maxPages:1,processLimit:1,provider,
      beforePage:async()=>{
        if (!await db.prepare(`SELECT 1 WHERE ${current}`).bind(...args).first()) throw Error("interrupted");
      },
    });
    await record(stop || (processing.retryable?"model_retry":processing.needsReview?"review_required":null));
    return response(stop || processing.retryable?503:204);
  } catch (error) {
    if (error instanceof Error && error.message==="meta_failure") await pause("meta_failure");
    await record(stop || (error instanceof Error && error.message==="interrupted"?"interrupted":"cycle_failed"));
    return response(503);
  }
}

export async function news433(request:Request,env:ScheduleEnv) {
  const slot=String(Math.floor(Date.now()/3600000)*3600000);
  if (request.url!=="https://news-internal.invalid/api/internal/news-433" || request.method!=="POST" ||
      request.headers.has("transfer-encoding") || Number(request.headers.get("content-length"))!==0 ||
      request.headers.get("x-news-slot")!==slot || !enabled(env) ||
      !await equalToken(request.headers.get("authorization")??"","Bearer "+env.REL_NEWS_TOKEN)) return response(404);
  try { return await cycle(env,slot); } catch { return response(503); }
}

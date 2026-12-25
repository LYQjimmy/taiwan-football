import assert from "node:assert/strict";
import { resolve } from "node:path";
import { localRuntime } from "./miniflare.mjs";

// Drive the packaged scheduled exports inside workerd, including Request
// construction. All egress terminates in local responders.
export async function checkSchedule(entry,compatibilityDate,news) {
  const root=resolve(entry,"..");
  const calls=[];
  const bindings=news ? {
    REL_NEWS_SYNC:"433",REL_NEWS_UNTIL:"2099-01-01T00:00:00.000Z",REL_NEWS_TOKEN:crypto.randomUUID(),
  } : {
    MVP_FREE_PLAN:"hard-stop",MVP_FREE_DAILY_REQUESTS:"80",MVP_INTERVAL_HOURS:"12",
    MATCHES_QUOTA_GOVERNANCE:"enabled",MATCHES_QUOTA_LIMIT:"70",MATCHES_QUOTA_CAP_SCHEDULE:"60",
    MATCHES_QUOTA_CAP_RETRY:"0",MATCHES_QUOTA_CAP_MANUAL:"0",MATCHES_QUOTA_SAFETY_BUFFER:"10",
    MVP_MATCHES_SYNC:"api-football",MVP_MATCHES_GRANT_REF:"synthetic",MVP_MATCHES_GRANT_UNTIL:"2099-01-01T00:00:00.000Z",
    SITES_INTERNAL_BASE_URL:"https://staging.invalid",MATCHES_SIDECAR_TOKEN:crypto.randomUUID(),API_FOOTBALL_KEY:"synthetic"
  };
  const runner=`import worker from "./index.js";
    export default {async fetch(req,env) {
      const pending=[];
      const scheduledTime=${news?"Math.floor(Date.now()/3600000)*3600000":"Date.UTC(2026,0,1,0,17)"};
      const MVP_STAGE=new URL(req.url).pathname.slice(1);
      await worker.scheduled({scheduledTime},{...env,MVP_STAGE},{waitUntil:p=>pending.push(p)});
      await Promise.all(pending);
      return new Response(null,{status:204});
    }}`;
  const mf=localRuntime({compatibilityDate,host:"127.0.0.1",port:0,bindings,modulesRoot:root,
    modules:[{type:"ESModule",path:resolve(root,"runner.js"),contents:runner},{type:"ESModule",path:resolve(entry)}],
    serviceBindings:{NEWS_SITE:req=>{
      calls.push([req.method,req.url,req.headers.get("authorization")==="Bearer "+bindings.REL_NEWS_TOKEN]);
      return new Response(null,{status:204});
    }},
    outboundService:req=>{
      calls.push([req.method,req.url,false]);
      return Response.redirect("https://elsewhere.invalid/",307);
    }});
  try {
    const tick=async stage=>assert.equal((await mf.dispatchFetch("https://smoke.invalid/"+stage)).status,204);
    await tick("staging");
    assert.deepEqual(calls,[]);
    await tick("production");
    assert.deepEqual(calls,news?[["POST","https://news-internal.invalid/api/internal/news-433",true]]:
      [["GET","https://v3.football.api-sports.io/status",false]]);
  } finally {await mf.dispose()}
}

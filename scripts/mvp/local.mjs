import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { localRuntime } from "./miniflare.mjs";
import { build } from "vite";

const {entries} = JSON.parse(await readFile("drizzle/meta/_journal.json","utf8"));
export const migrations = entries.map(e => e.tag);
export async function migrate(db, tags = migrations) {
  for (const tag of tags) {
    const sql = await readFile("drizzle/"+tag+".sql","utf8");
    await db.batch(sql.split("--> statement-breakpoint").map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
  }
}

export const syntheticReads = { MVP_STAGE:"staging", MVP_NEWS_READ:"433", MVP_MATCHES_READ:"enabled" };
export async function site(bindings = syntheticReads, root = "dist", persist = false, fixture = null) {
  const base = resolve(root,"server");
  const config = JSON.parse(await readFile(resolve(base,"wrangler.json"),"utf8"));
  const paths = (await readdir(base,{recursive:true})).filter(p=>p.endsWith(".js") && p!==config.main);
  const blocked = [];
  const worker = {
    modulesRoot:base,
    modules:[config.main,...paths].map(p=>({type:"ESModule",path:resolve(base,p)})),
    compatibilityFlags:config.compatibility_flags, compatibilityDate:config.compatibility_date,
    assets:{directory:resolve(root,"client"),binding:"ASSETS",routerConfig:{has_user_worker:true}},
    d1Databases:["DB"], bindings,
    outboundService:fixture ?? (req=>{blocked.push(new URL(req.url).hostname);return new Response(null,{status:403})})
  };
  const local = {host:"127.0.0.1",port:0,d1Persist:persist};
  const staging = config.main==="stage.js";
  if (staging) assert.equal(config.assets.run_worker_first,true);
  // The loopback proxy exists only inside this Miniflare instance.
  const mf = localRuntime(staging ? {...local,workers:[{
    name:"local-gateway",modules:true,compatibilityDate:config.compatibility_date,
    serviceBindings:{SITE:{name:"staging",entrypoint:"PrivateStaging"}},
    script:"export default { fetch(request,env){ return env.SITE.fetch(request); } }",
    outboundService:worker.outboundService,
  },{...worker,name:"staging"}]} : {...local,...worker});
  try {
    const url = await mf.ready;
    if(staging) {
      const direct = await mf.getWorker("staging");
      assert.equal((await direct.fetch("https://staging.invalid/")).status,404);
    }
    return {url,dispatch:(url,init)=>mf.dispatchFetch(url,init),db:await mf.getD1Database("DB",staging?"staging":undefined),async close(){
      await mf.dispose();
      assert.deepEqual(blocked,[]);
    }};
  } catch (e) {await mf.dispose();throw e}
}

// Exercise the same synthetic lifecycle as tests/news-observation-d1.test.mjs.
// No provider adapter, network call or credential is used to construct the edition.
export async function localService(entry) {
  const result=await build({configFile:false,logLevel:"silent",plugins:[{
    name:"fixture",resolveId(id){if(id==="server-only")return "\0empty"},
    load(id){if(id==="\0empty")return "export {}"}
  }],build:{write:false,target:"es2022",lib:{entry,formats:["es"]},
    rollupOptions:{external:["cloudflare:workers"]}}});
  return import("data:text/javascript;base64,"+Buffer.from(result[0].output.find(f=>f.isEntry).code).toString("base64"));
}

export async function seedNews(db, control=false) {
  const svc=await localService("lib/news/sidecar.server.ts");
  // The legacy protocol requires two mock slots. The second is always empty.
  // The restored control must reuse the original 433 grant.
  const slots=control?["fabriziorom"]:["433","fabriziorom"];
  for(const source of slots) for(const purpose of ["grant","access","model"])
    await db.prepare("INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,'synthetic','now','2099-01-01T00:00:00.000Z')")
      .bind("news-"+purpose+":"+source).run();
  const {lease_token,sources}=await svc.acquireSidecarState(db);
  const base={protocol:2,lease_token};
  const player=control?"Player C":"Player A";
  const id=control?"control":"mock";
  const caption=player+" could join Club B.";
  const {tasks:[task]}=await svc.prepareSidecarCycle({...base,action:"prepare",sources:sources.map(({source,fetch_id})=>({
    source,fetch_id,next_cursor:null,possible_gap:false,success:true,error_class:null,watermark_post_id:source==="433"?id:null,
    pages:[{cursor:null,next:null,end:true,error:null,posts:source==="433"?[{id,caption,
      media_type:"IMAGE",permalink:"https://www.instagram.com/p/"+id+"/",timestamp:"2026-08-01T00:00:00Z"}]:[]}]
  }))},db);
  const {run_id,generation,observation_id,observation_seq,content_hash,revision_id}=task;
  const ref={run_id,generation,observation_id,observation_seq,content_hash,revision_id};
  const analysis=syntheticAnalysis(player,caption);
  const [draft]=await svc.prepareArticleEvidence({...base,action:"evidence",...ref,analysis},db);
  const a=draft.assertions[0],usage={inputTokens:0,outputTokens:0};
  const articles=[{event_key:draft.event_key,title:a.supported_claim,summary:a.supported_claim,used_assertion_ids:[a.assertion_id],usage}];
  const output=await svc.finishSidecarCycle({...base,action:"results",ai_probe:null,
    results:[{...ref,analysis,articles,usage,error:null}]},db);
  assert.equal(output.succeeded,1);
  await db.prepare("DELETE FROM pipeline_leases WHERE lease_name LIKE '%:fabriziorom'").run();
}

export function syntheticAnalysis(player,caption) {
  return {decision:"keep",reason_codes:[],assertions:[{assertion_type:"transfer",
    subject_text:player,predicate:"could_join",object_text:"Club B",modality:"possible",
    evidence_excerpt:caption,confidence:0.9}],event_candidates:[{category:"transfer",subcategory:null,
    players:[player],clubs:["Club B"],competitions:[],from_club:null,to_club:"Club B",
    transfer_status:"rumour",bid_status:"none",transfer_outcome:"pending",agreement_scope:null,
    official_basis:null,transfer_fee:null,contract_length:null,event_proposition:caption,assertion_indexes:[0]}]};
}

export async function seedMatches(db) {
  await db.batch([
    db.prepare("INSERT INTO teams(team_id,canonical_key,name) VALUES ('a','a','合成藍隊'),('b','b','合成紅隊')"),
    db.prepare("INSERT INTO fixtures(fixture_id,competition_id,home_team_id,away_team_id,kickoff_at,status,primary_provider,last_synced_at) VALUES('mock','cmp_premier_league','a','b',?,'scheduled','football_data',?)")
      .bind(new Date(Date.now()+86400000).toISOString(),new Date().toISOString())
  ]);
}
export async function seed(db) {
  await migrate(db);
  await seedMatches(db);
  await seedNews(db);
  assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results,[]);
}

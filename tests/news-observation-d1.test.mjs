// Run after the portable build. Only an isolated local workerd D1.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { localRuntime } from "../scripts/mvp/miniflare.mjs";
import { build } from "vite";

async function services(entry) {
  const result=await build({configFile:false,logLevel:"silent",plugins:[{
    name:"isolated-news",resolveId(id){if(id==="server-only")return "\0empty";},
    load(id){if(id==="\0empty")return "export {}";}
  }],build:{write:false,minify:false,target:"es2022",
    lib:{entry,formats:["es"]},rollupOptions:{external:["cloudflare:workers"]}}});
  return import("data:text/javascript;base64,"+Buffer.from(result[0].output.find(f=>f.isEntry).code).toString("base64"));
}

test("P5-G02 G05 G06 local Miniflare D1 migration, A-B-A, storage and rollback",async t=>{
  const mf=localRuntime({modules:true,script:"export default { fetch(){ return new Response(null) } }",
    d1Databases:["DB"],d1Persist:process.cwd()+"/.test-results/d1-"+crypto.randomUUID(),
    outboundService:()=>{throw Error("unexpected network");}});
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database("DB");
  const {entries}=JSON.parse(await readFile("drizzle/meta/_journal.json","utf8"));
  for(const {tag} of entries) {
    const sql=await readFile("drizzle/"+tag+".sql","utf8");
    await db.batch(sql.split("--> statement-breakpoint").map(x=>x.trim()).filter(Boolean).map(x=>db.prepare(x)));
  }
  for(const source of ["433","fabriziorom"]) for(const purpose of ["grant","access","model"])
    await db.prepare("INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,'mock','now','2099-01-01T00:00:00.000Z')")
      .bind("news-"+purpose+":"+source).run();
  const svc=await services("lib/news/sidecar.server.ts");
  const reader=await services("lib/news/public.server.ts");
  const analysis=baseAnalysis();
  const usage={inputTokens:0,outputTokens:0};
  for(const [index,caption] of ["Player A could join Club B.","Player A could join Club C.","Player A could join Club B."].entries()) {
    const {lease_token,sources}=await svc.acquireSidecarState(db);
    const base={protocol:2,lease_token};
    const page={...base,action:"authorize",stage:"meta",source:"433",fetch_id:sources.find(s=>s.source==="433").fetch_id};
    assert.deepEqual(await svc.authorizeDispatch(page,db),{authorized:true});
    await assert.rejects(svc.authorizeDispatch({...page,fetch_id:"stale"},db));
    const body={...base,action:"prepare",sources:sources.map(({source,fetch_id})=>({
      source,fetch_id,next_cursor:null,possible_gap:false,success:true,error_class:null,watermark_post_id:source==="433"?"a":null,
      pages:[{cursor:null,next:null,end:true,error:null,posts:source==="433"?[{id:"a",caption,
        media_type:"IMAGE",permalink:"https://www.instagram.com/p/a/",timestamp:"2026-08-01T00:00:00Z"}]:[]}],
    }))};
    const {tasks:[task]}=await svc.prepareSidecarCycle(body,db);
    assert.equal(task.observation_seq,index+1);
    await assert.rejects(svc.prepareSidecarCycle(body,db));
    const {run_id,generation,observation_id,observation_seq,content_hash,revision_id}=task;
    const ref={run_id,generation,observation_id,observation_seq,content_hash,revision_id};
    await assert.rejects(svc.authorizeDispatch(page,db));
    const permit={...base,...ref,action:"authorize",stage:"analysis"};
    assert.deepEqual(await svc.authorizeDispatch(permit,db),{authorized:true});
    await assert.rejects(svc.authorizeDispatch({...permit,generation:"expired"},db));
    const articles=[];
    const value=index===1?{decision:"reject",reason_codes:[],assertions:[],event_candidates:[]}:analysis;
    if(index!==1) {
      const [draft]=await svc.prepareArticleEvidence({...base,action:"evidence",...ref,analysis:value},db);
      const a=draft.assertions[0];
      const writer={...permit,stage:"article",event_key:draft.event_key,assertion_ids:[a.assertion_id]};
      assert.deepEqual(await svc.authorizeDispatch(writer,db),{authorized:true});
      await assert.rejects(svc.authorizeDispatch({...writer,assertion_ids:["foreign"]},db));
      articles.push({event_key:draft.event_key,title:a.supported_claim,summary:a.supported_claim,used_assertion_ids:[a.assertion_id],usage});
    }
    const output=await svc.finishSidecarCycle({...base,action:"results",ai_probe:null,
      results:[{...ref,analysis:value,articles,usage,error:null}]},db);
    assert.equal(index===1?output.rejected:output.succeeded,1);
    assert.equal((await db.prepare("SELECT count(*) n FROM news_articles WHERE article_status='published'").first()).n,index===1?0:1);
  }
  for(const [table,n] of [["article_revisions",2],["raw_post_observations",3],["raw_post_revisions",2],["processing_runs",2]])
    assert.equal((await db.prepare("SELECT count(*) n FROM "+table).first()).n,n);
  await assert.rejects(db.batch([db.prepare("UPDATE raw_posts SET processed=0"),
    db.prepare("INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) SELECT NULL,'','',''")]),/NOT NULL/);
  assert.equal((await db.prepare("SELECT processed FROM raw_posts").first()).processed,1);
  assert.equal((await db.prepare("SELECT count(*) n FROM pipeline_leases WHERE lease_name LIKE 'news-observation:%'").first()).n,1);
  const [published]=(await reader.listPublishedNews({},db)).articles;
  assert.ok(published);
  await db.prepare("UPDATE pipeline_leases SET owner_token='B' WHERE lease_name IN ('news-grant:433','news-model:433','news-access:433')").run();
  assert.deepEqual((await reader.listPublishedNews({},db)).articles,[]);
  assert.equal(await reader.getPublishedNewsArticle(published.id,db),null);
  const {lease_token,sources}=await svc.acquireSidecarState(db);
  const prepared=await svc.prepareSidecarCycle({protocol:2,lease_token,action:"prepare",sources:sources.map(({source,fetch_id})=>({
    source,fetch_id,next_cursor:null,possible_gap:false,success:true,error_class:null,watermark_post_id:null,
    pages:[{cursor:null,next:null,end:true,error:null,posts:[]}],
  }))},db);
  assert.equal(prepared.tasks.length,0);
  assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results,[]);
});
function baseAnalysis() {
  const caption="Player A could join Club B.";
  const analysis = { decision: "keep", reason_codes: [], assertions: [{ assertion_type: "transfer",
    subject_text: "Player A", predicate: "could_join", object_text: "Club B", modality: "possible",
    evidence_excerpt: caption, confidence: 0.9 }], event_candidates: [{ category: "transfer", subcategory: null,
    players: ["Player A"], clubs: ["Club B"], competitions: [], from_club: null, to_club: "Club B",
    transfer_status: "rumour", bid_status: "none", transfer_outcome: "pending", agreement_scope: null,
    official_basis: null, transfer_fee: null, contract_length: null, event_proposition: caption, assertion_indexes: [0] }] };
  return analysis;
}


// Independent D1 tests run against one sequential lifecycle with synthetic data.
test("Independent Miniflare checks",async t=>{
 const mf=localRuntime({modules:true,script:"export default {fetch(){return new Response(null)}}",d1Databases:["DB"],
   d1Persist:false,outboundService:()=>{throw Error("external network blocked")}});
 t.after(()=>mf.dispose());
 const db=await mf.getD1Database("DB");
 const row=(q,...p)=>db.prepare(q).bind(...p).first(), write=(q,...p)=>db.prepare(q).bind(...p).run();
 const count=async table=>(await row("SELECT count(*) n FROM "+table)).n;
 const {entries}=JSON.parse(await readFile("drizzle/meta/_journal.json","utf8"));
 async function apply(tag){
   const q=await readFile("drizzle/"+tag+".sql","utf8");
   await db.batch(q.split("--> statement-breakpoint").map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
 }
 const svc=await services("lib/news/sidecar.server.ts"),reader=await services("lib/news/public.server.ts"),
       raw=await services("lib/raw-posts.server.ts"),obs=await services("lib/news/observations.server.ts");
 for(const e of entries.slice(0,6)) await apply(e.tag);
 const schema=async()=>(await db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE tbl_name LIKE 'quota_%' ORDER BY type,name").all()).results;
 const before=await schema();assert.ok(before.length>=3);
 const post={source:"433",id:"test",caption:"Player A could join Club B.",media_type:"IMAGE",permalink:"https://www.instagram.com/p/test/",timestamp:"2026-08-01T00:00:00.000Z"};
 const hash=await raw.buildRawPostContentHash(post);
 await write("INSERT INTO raw_posts(raw_post_id,source,source_post_id,caption_raw,media_type,source_permalink,source_published_at,first_seen_at,last_seen_at,content_hash,current_revision_id,processed) VALUES('p','433','test',?,'IMAGE',?,?,'now','now',?,'r',1)",post.caption,post.permalink,post.timestamp,hash);
 await write("INSERT INTO raw_post_revisions(revision_id,raw_post_id,revision_number,caption_raw,media_type,source_permalink,source_published_at,observed_at,content_hash) VALUES('r','p',1,?,'IMAGE',?,?,'now',?)",post.caption,post.permalink,post.timestamp,hash);
 await write("INSERT INTO raw_posts(raw_post_id,source,source_post_id,media_type,source_permalink,source_published_at,first_seen_at,last_seen_at) VALUES('orphan','fabriziorom','unused','IMAGE','none','now','now','now')");
 for(const [run,pipeline,status] of [["old","news-v1.5","succeeded"],["running","legacy","processing"]])
    await write("INSERT INTO processing_runs(run_id,raw_post_id,revision_id,input_content_hash,pipeline_version,provider,model,prompt_version,schema_version,status,retry_count) VALUES(?,'p','r',?,?,'mock','local','p','s',?,7)",run,hash,pipeline,status);
 await apply(entries[6].tag);
 const admin={name:"news-admin",owner:"synthetic-review"};
 const grant=async (gen,source="433")=>db.batch(["access","grant","model"].map(p=>db.prepare("INSERT OR REPLACE INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day'))").bind("news-"+p+":"+source,gen)));
 const expiry=async (purpose,value)=>write("UPDATE pipeline_leases SET expires_at=? WHERE lease_name=?",value,"news-"+purpose+":433");
 const time=await row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 hour') future, strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour') past,strftime('%Y-%m-%dT%H:%M:%f+08:00','now','+7 hours') offset");
 assert.equal((await row("SELECT julianday(?)=julianday(?) AND julianday(?)<julianday('now') same",time.past,time.offset,time.offset)).same,1);
 console.log("verified equivalent expired timestamps",time.past,time.offset);
 await t.test("0005 populated to 0006, no grant rollback, idempotent init, orphan and run quarantine",async()=>{
   assert.deepEqual(await schema(),before);
   await assert.rejects(raw.initializeObservations(db));
   assert.equal(await count("raw_post_observations"),0);
   assert.equal(await count("processing_runs WHERE status='processing'"),1);
   await grant("generation-A");await grant("other-A","fabriziorom");
   await write("INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES(?,?,'now',?)",admin.name,admin.owner,time.future);
   assert.equal(await raw.initializeObservations(db),1);
   assert.equal(await raw.initializeObservations(db),0);
   assert.equal(await count("raw_posts WHERE raw_post_id='orphan' AND current_observation_id IS NULL"),1);
   assert.equal(await count("processing_runs WHERE status='failed' AND input_observation_id IS NULL"),1);
   assert.equal(await count("raw_posts WHERE processed=1"),0);
   assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results,[]);
 });
 const {lease_token,sources}=await svc.acquireSidecarState(db);
 const base={protocol:2,lease_token};
 const meta={...base,action:"authorize",stage:"meta",source:"433",fetch_id:sources.find(s=>s.source==="433").fetch_id};
 async function permissions(purpose,request){
    const permissions={};
    for(const [k,value] of Object.entries({...time,invalid:"not-a-time"})){
      await expiry(purpose,value);
      permissions[k]=await svc.authorizeDispatch(request,db).then(r=>r.authorized,e=>["lease_invalid","run_not_claimed"].includes(e.message)?false:e.message.slice(0,60));
    }
    await expiry(purpose,time.future);
    console.log("D1 "+purpose,permissions);
    assert.deepEqual(permissions,{future:true,past:false,offset:false,invalid:false});
 }
 await t.test("dispatch access expiry",()=>permissions("access",meta));
 const p={...base,action:"prepare",sources:sources.map(({source,fetch_id})=>({
    source,fetch_id,next_cursor:null,possible_gap:false,success:true,error_class:null,watermark_post_id:null,
    pages:[{cursor:null,next:null,end:true,error:null,posts:[]}]
 }))};
 const {tasks:[task]}=await svc.prepareSidecarCycle(p,db);
 assert.equal(task.run_id,"old");assert.equal(task.observation_seq,1);
 assert.equal((await row("SELECT retry_count FROM processing_runs WHERE run_id='old'")).retry_count,0);
 const {run_id,generation,observation_id,observation_seq,content_hash,revision_id}=task;
 const ref={run_id,generation,observation_id,observation_seq,content_hash,revision_id};
 const permit={...base,action:"authorize",stage:"assertions",...ref};
 await t.test("dispatch model expiry",()=>permissions("model",permit));
 await t.test("parent, task and observation all require a canonical live deadline",async()=>{
   for(const key of ["news-sidecar-sync-v1","news-task:"+run_id,"news-observation:"+observation_id]){
     const {expires_at}=await row("SELECT expires_at FROM pipeline_leases WHERE lease_name=?",key);
     for(const invalid of [time.past,time.offset,"invalid","2099-02-30T00:00:00.000Z","2099-01-01T00:00:00Z"]){
       await write("UPDATE pipeline_leases SET expires_at=? WHERE lease_name=?",invalid,key);
       await assert.rejects(svc.authorizeDispatch(permit,db),/run_not_claimed|lease_invalid/);
     }
     await write("UPDATE pipeline_leases SET expires_at=? WHERE lease_name=?",expires_at,key);
     assert.deepEqual(await svc.authorizeDispatch(permit,db),{authorized:true});
   }
 });
 const analysis=baseAnalysis(),usage={inputTokens:0,outputTokens:0};
 const [draft]=await svc.prepareArticleEvidence({...base,action:"evidence",...ref,analysis},db);
 const a=draft.assertions[0];
 const result={...base,action:"results",ai_probe:null,results:[{...ref,analysis,usage,error:null,articles:[{event_key:draft.event_key,title:a.supported_claim,summary:a.supported_claim,used_assertion_ids:[a.assertion_id],usage}]}]};
 await t.test("late D1 batch failure rolls back entire publication with task intact",async()=>{
   let publish=false,intercepted=false;
   const fault={prepare(query){if(query.includes("INSERT INTO article_revisions")) publish=true;return db.prepare(query)},
    async batch(stmts){
      if(publish&&!intercepted){
        intercepted=true;
        return db.batch([...stmts,db.prepare("INSERT INTO pipeline_leases (lease_name,owner_token,acquired_at,expires_at) SELECT NULL,'','',''")]);
      }
      return db.batch(stmts);
    }};
   await assert.rejects(svc.finishSidecarCycle(result,fault),/run_not_claimed/);
   assert.ok(intercepted);
   for(const name of ["news_articles","article_revisions","article_evidence","raw_posts WHERE processed=1"])assert.equal(await count(name),0,name);
   assert.equal(await count("processing_runs WHERE status='processing'"),1);
   assert.equal(await count("pipeline_leases WHERE lease_name LIKE 'news-task:%'"),1);
   assert.equal((await svc.finishSidecarCycle(result,db)).succeeded,1);
   await assert.rejects(svc.finishSidecarCycle(result,db));
   assert.equal(await count("article_revisions"),1);
 });
 const [published]=(await reader.listPublishedNews({},db)).articles;
 assert.ok(published);
 await t.test("public list and detail same instant, two ISO encodings",async()=>{
   const res={};
   for(const [k,value] of Object.entries({...time,invalid:"not-a-time"})){
     await expiry("grant",value);
     res[k]=[(await reader.listPublishedNews({},db)).articles.length,!!await reader.getPublishedNewsArticle(published.id,db)];
   }
   await expiry("grant",time.future);
   console.log("D1 read",res);
   assert.deepEqual(res,{future:[1,true],past:[0,false],offset:[0,false],invalid:[0,false]});
 });
 const head=()=>row(obs.headSQL+" WHERE p.raw_post_id='p'");
 await obs.changeAvailability(db,await head(),"unavailable","down",new Date().toISOString(),admin);
 await t.test("recovery of unavailable post approved under A cannot bind B in flight",async()=>{
   const old=await head();
   let switched=false;
   const handoff={prepare:q=>db.prepare(q),async batch(stmts){if(!switched){await grant("generation-B");switched=true}return db.batch(stmts)}};
   const res=await obs.changeAvailability(handoff,old,"restored","restore-under-A",new Date().toISOString(),admin).catch(e=>e.message);
   assert.ok(switched);
   const next=await head();
   const bindB=await count("pipeline_leases WHERE lease_name LIKE 'news-observation:%' AND owner_token='generation-B'");
   console.log("D1 restore",{from:old.seq,to:next.seq,kind:next.kind,bindB,res});
   assert.equal(bindB,0);
   assert.equal(res,"run_not_claimed");
   assert.equal(next.seq,old.seq);
   assert.equal(next.current_observation_id,old.current_observation_id);
   assert.equal(next.kind,"unavailable");
   await assert.rejects(obs.changeAvailability(db,old,"restored","stale-approval",new Date().toISOString(),admin),/run_not_claimed/);
   assert.equal(await obs.changeAvailability(db,next,"restored","new-approval",new Date().toISOString(),admin),true);
   assert.equal((await head()).seq,old.seq+1);
   assert.equal(await count("pipeline_leases WHERE lease_name LIKE 'news-observation:%' AND owner_token='generation-B'"),1);
 });
 await t.test("no old revision reappears and no broken FKs",async()=>{
   assert.equal((await reader.listPublishedNews({},db)).articles.length,0);
   assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results,[]);
   assert.deepEqual(await schema(),before);
 });
});

// Run separately after the portable build. Only an isolated local workerd D1.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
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
  const mf=new Miniflare({modules:true,script:"export default { fetch(){ return new Response(null) } }",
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
    await db.prepare("INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,'mock','now','2099')")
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

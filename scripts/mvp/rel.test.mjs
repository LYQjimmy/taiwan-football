import test from "node:test";
import assert from "node:assert/strict";
import {admin,origin,subject,jwt,grantOperator} from "./admin-fixture.mjs";
import {mkdir,mkdtemp} from "node:fs/promises";
import {resolve} from "node:path";
import {site, seed, migrate, localService, syntheticAnalysis} from "./local.mjs";

const check=(response,status)=>{
  assert.equal(response.status,status);
  assert.match(response.headers.get("cache-control")??"",/private, no-store/);
  assert.match(response.headers.get("x-robots-tag")??"",/noindex/);
};
test("Access signature + exact operator + revocable grant protect console, RSC and moderation",async t=>{
  const app=await site(admin);
  t.after(()=>app.close());
  const {db,dispatch}=app;
  await seed(db);
  const proof={"Cf-Access-Jwt-Assertion":jwt()};
  const get=(path,headers=proof,host=origin)=>dispatch(host+path,{headers});
  const post=(fields,from=origin)=>dispatch(origin+"/api/admin",{method:"POST",headers:{
    ...proof,origin:from,"sec-fetch-site":"same-origin","content-type":"application/x-www-form-urlencoded"
  },body:new URLSearchParams(fields).toString(),redirect:"manual"});
  check(await get("/admin"),404);
  const grant="rel-admin:"+subject;
  const marker="private-grant-".repeat(4);
  await db.prepare("INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,?,'now','2099-01-01T00:00:00.000Z')").bind(grant,marker).run();
  check(await get("/admin",{"Cf-Access-Authenticated-User-Email":"admin@example.invalid","x-user-id":subject}),404);
  check(await get("/api/admin",proof,"https://public.invalid"),404);
  for(const token of [jwt()+"abc",jwt({sub:"unknown-admin"}),jwt({aud:["other"]}),jwt({iss:"https://wrong.invalid"}),
    jwt({exp:1}),jwt({type:"service"}),jwt({identity_nonce:null})]) {
    check(await get("/api/admin",{"Cf-Access-Jwt-Assertion":token}),404);
  }
  check(await get("/admin.rsc"),404);
  check(await get("/admin",{...proof,RSC:"1"}),404);
  const home=await get("/admin");
  check(home,200);
  assert.equal(home.headers.get("referrer-policy"),"same-origin");
  const html=await home.text();
  assert.match(html,/API-Football/);
  assert.ok(!html.includes(marker) && !html.includes(subject) && !html.includes(proof["Cf-Access-Jwt-Assertion"]));
  await db.batch([db.prepare("UPDATE news_events SET review_state='needs_review'"),
    db.prepare("UPDATE news_articles SET article_status='superseded'")]);
  const list=await get("/api/admin");
  check(list,200);
  const data=await list.json();
  assert.doesNotMatch(JSON.stringify(data),/owner_token|caption_raw|private-grant|access_token/i);
  const eventId=data.queue.events[0].event_id;
  const detail=await get("/api/admin?event="+encodeURIComponent(eventId));
  check(detail,200);
  const {version,canApprove}=await detail.json();
  assert.equal(canApprove,true);
  const approve={action:"approve",eventId,version};
  check(await post(approve,"https://elsewhere.invalid"),403);
  check(await post(approve,"null"),403);
  check(await post({...approve,version:"stale"}),409);
  check(await post(approve),303);
  check(await post(approve),409);
  const withdrawal={action:"withdraw",observationId:data.posts[0].current_observation_id};
  await db.prepare("DELETE FROM pipeline_leases WHERE lease_name=?").bind(grant).run();
  check(await post(withdrawal),404);
  assert.equal(await db.prepare("SELECT unavailable_at FROM raw_posts").first("unavailable_at"),null);
  assert.equal(await db.prepare("SELECT 1 FROM pipeline_leases WHERE lease_name='news-admin'").first(),null);
  await db.prepare("INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,lower(hex(randomblob(32))),'now','2099-01-01T00:00:00.000Z')").bind(grant).run();
  check(await post(withdrawal),303);
  check(await post({action:"revoke433",issued:"stale"}),409);
  check(await post({action:"revoke433",issued:data.issued}),303);
  assert.equal(await db.prepare("SELECT 1 FROM pipeline_leases WHERE lease_name='news-grant:433'").first(),null);
});

const internal="https://news-internal.invalid/api/internal/news-433";
const schedule={MVP_STAGE:"production",REL_NEWS_SYNC:"433",REL_NEWS_UNTIL:"2099-01-01T00:00:00.000Z",
  REL_NEWS_TOKEN:"fixture-only-".repeat(3)};
const config={...schedule,REL_NEWS_GRANT:"synthetic-grant-".repeat(3),
  REL_META_PERMISSION:"business-discovery-433",META_PAGE_ACCESS_TOKEN:"fake",META_GRAPH_API_VERSION:"v99.0",
  META_IG_BUSINESS_ACCOUNT_ID:"101",GEMINI_API_KEY:"fake",REL_GEMINI_FREE:"confirmed",
  REL_GEMINI_DAY_LIMIT:"4",REL_GEMINI_RPM:"4",MVP_NEWS_READ:"433"};
const slot=()=>Math.floor(Date.now()/3600000)*3600000;
const request=(overrides={})=>({method:"POST",headers:{authorization:"Bearer "+schedule.REL_NEWS_TOKEN,
  "x-news-slot":String(slot()),...overrides}});
async function grants(db) {
  await db.batch(["grant","access","model"].map(p=>db.prepare(
    "INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,?,?,?)")
    .bind("news-"+p+":433",config.REL_NEWS_GRANT,new Date().toISOString(),config.REL_NEWS_UNTIL)));
}
function fixture(calls,failure) {
  const caption="Player A could join Club B.";
  const analysis=syntheticAnalysis("Player A",caption);
  return async req=>{
    const url=new URL(req.url);
    if (url.hostname==="graph.facebook.com") {
      calls.push(url.searchParams.get("fields").split("{")[0]);
      if (failure==="meta") return new Response(null,{status:403});
      return Response.json({business_discovery:{media:{data:[{id:"fixture",caption,media_type:"IMAGE",
        permalink:"https://www.instagram.com/p/fixture/",timestamp:"2026-08-01T00:00:00Z"}]}}});
    }
    if (url.hostname!=="generativelanguage.googleapis.com") {
      calls.push("unexpected");
      return new Response(null,{status:403});
    }
    const body=await req.json();
    const fields=body.generationConfig.responseJsonSchema.properties;
    calls.push(Object.keys(fields)[0]);
    if (failure==="redirect") return Response.redirect("https://elsewhere.invalid/",307);
    if (failure==="quota") return Response.json({error:{code:429}},{status:429});
    let value;
    if (fields.decision) value={decision:"keep",reason_codes:["transfer_report"]};
    else if (fields.assertions) value={assertions:analysis.assertions};
    else if (fields.event_candidates) value={event_candidates:analysis.event_candidates};
    else {
      const [c]=JSON.parse(body.contents[0].parts[0].text).assertions;
      value={title:c.supported_claim,summary:c.supported_claim,used_assertion_ids:[c.assertion_id]};
    }
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify(value)}]}}]});
  };
}
const only="business_discovery.username(433)";
test("433 schedule uses only the binding, cannot bypass grants, consumes a slot once and publishes with four reservations",async t=>{
  const calls=[];
  const app=await site(config,"dist",false,fixture(calls));
  t.after(()=>app.close());
  const {db,dispatch}=app;
  await migrate(db);
  const {default:worker}=await localService("sidecar/src/mvp.ts");
  const status=[];
  const binding={fetch:async req=>{
    assert.equal(req.url,internal);
    const result=await dispatch(req.url,{method:req.method,headers:Object.fromEntries(req.headers)});
    status.push(result.status);
    return result;
  }};
  const tick=(options={})=>worker.scheduled({scheduledTime:slot()},{...schedule,NEWS_SITE:binding,...options});
  await tick({MVP_STAGE:"staging"});
  await tick({REL_NEWS_SYNC:""});
  assert.deepEqual(status,[]);
  check(await dispatch(internal,request()),403);
  await grants(db);
  check(await dispatch(internal,request({authorization:"Bearer incorrect"})),404);
  check(await dispatch(internal,request({"x-news-slot":"0"})),404);
  check(await dispatch(origin+"/api/internal/news-433",request()),404);
  await db.prepare("UPDATE pipeline_leases SET owner_token='replacement' WHERE lease_name='news-access:433'").run();
  check(await dispatch(internal,request()),403);
  assert.deepEqual(calls,[]);
  await db.prepare("UPDATE pipeline_leases SET owner_token=? WHERE lease_name='news-access:433'").bind(config.REL_NEWS_GRANT).run();
  const results=await Promise.allSettled([tick(),tick()]);
  assert.deepEqual(calls,[only,"decision","assertions","event_candidates","title"]);
  assert.deepEqual(status.sort(),[204,409]);
  assert.ok(results.every(r=>r.status==="fulfilled"));
  assert.equal(await db.prepare("SELECT count(*) n FROM pipeline_leases WHERE lease_name GLOB 'rel433:call:*'").first("n"),4);
  const pub=await localService("lib/news/public.server.ts");
  const visible=async()=> (await pub.listPublishedNews({},db)).articles.length;
  assert.equal(await visible(),1);
  await db.prepare("DELETE FROM pipeline_leases WHERE lease_name='news-grant:433'").run();
  assert.equal(await visible(),0);
  check(await dispatch(internal,request()),403);
  assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results,[]);
});

for(const failure of ["meta","quota","redirect","day","shared-day","minute","permission","disabled"]) test("433 fail closed · "+failure,async t=>{
  const calls=[];
  const app=await site({...config,...({
    day:{REL_GEMINI_DAY_LIMIT:"1"}, "shared-day":{GEMINI_SEARCH_DAILY_CAP:"1"}, minute:{REL_GEMINI_RPM:"1"},
    permission:{REL_META_PERMISSION:""},disabled:{REL_NEWS_SYNC:""},
  }[failure])},"dist",false,fixture(calls,failure));
  t.after(()=>app.close());
  const {db,dispatch}=app;
  await migrate(db);
  await grants(db);
  const off=["permission","disabled"].includes(failure);
  check(await dispatch(internal,request()),off?404:failure==="redirect"?204:503);
  assert.deepEqual(calls,off?[]:failure==="meta"?[only]:[only,"decision"]);
  const pause=["quota","meta"].includes(failure);
  if (pause) check(await dispatch(internal,request()),403);
  if (!off) assert.equal(await db.prepare("SELECT last_error_class FROM pipeline_health WHERE pipeline_name='rel-433'").first("last_error_class"),
    failure==="meta"?"meta_failure":failure==="quota"?"model_quota":failure==="redirect"?"review_required":"model_budget");
  assert.equal(await db.prepare("SELECT count(*) n FROM news_articles").first("n"),0);
});

for (const action of ["replace","revoke"]) test("operator grant lost before withdrawal · "+action,async t=>{
  const app=await site(admin);
  t.after(()=>app.close());
  const db=app.db;
  await seed(db);
  const id=await localService("lib/admin/identity.server.ts");
  const {moderate}=await localService("lib/news/review.server.ts");
  const name="rel-admin:"+subject;
  await grantOperator(db);
  const req=new Request(origin+"/admin",{headers:{"Cf-Access-Jwt-Assertion":jwt()}});
  const lease=await id.acquireAdmin(req,{...admin,DB:db});assert.ok(lease);
  assert.equal(await id.stillAdmin(db,lease),true);
  await db.prepare(action==="revoke" ? "DELETE FROM pipeline_leases WHERE lease_name=?" :
      "UPDATE pipeline_leases SET owner_token=lower(hex(randomblob(32))) WHERE lease_name=?").bind(name).run();
  assert.equal(await id.stillAdmin(db,lease),false);
  const observationId=await db.prepare("SELECT current_observation_id FROM raw_posts").first("current_observation_id");
  await assert.rejects(moderate(db,lease,{action:"withdraw",observationId}),/run_not_claimed/);
  assert.equal(await db.prepare("SELECT unavailable_at FROM raw_posts").first("unavailable_at"),null);
  assert.equal(await db.prepare("SELECT count(*) n FROM news_articles WHERE article_status='published'").first("n"),1);
});

test("cold start retains provider pause, reservation and deduplication after manual resume",async()=>{
  await mkdir(".test-results",{recursive:true});
  const root=await mkdtemp(resolve(".test-results","rel-budget-"));
  const calls=[];
  const receipts=async db=>(await db.prepare(
    "SELECT lease_name,acquired_at,expires_at FROM pipeline_leases WHERE lease_name GLOB 'rel433:*' ORDER BY lease_name"
  ).all()).results;
  let recorded;
  let app=await site(config,"dist",root,fixture(calls,"quota"));
  try {
    await migrate(app.db);await grants(app.db);
    check(await app.dispatch(internal,request()),503);
    recorded=await receipts(app.db);
    assert.deepEqual(recorded.map(r=>r.lease_name.split(":")[1]),["call","pause","slot"]);
    assert.deepEqual(calls,[only,"decision"]);
  } finally {await app.close()}
  app=await site(config,"dist",root,fixture(calls));
  try{
    assert.deepEqual(await receipts(app.db),recorded);
    check(await app.dispatch(internal,request()),403);
    const db=app.db;
    await db.prepare("DELETE FROM pipeline_leases WHERE lease_name='rel433:pause'").run();
    check(await app.dispatch(internal,request()),409);
    assert.deepEqual(calls,[only,"decision"]);
    assert.equal(await db.prepare("SELECT count(*) n FROM pipeline_leases WHERE lease_name GLOB 'rel433:call:*'").first("n"),1);
    // Emulate the next UTC slot by ageing only the synthetic prior receipt.
    await db.prepare("UPDATE pipeline_leases SET lease_name='rel433:slot:old',expires_at='2020-01-01T00:00:00.000Z' WHERE lease_name GLOB 'rel433:slot:*'").run();
    check(await app.dispatch(internal,request()),204);
    assert.deepEqual(calls,[only,"decision",only]);
    assert.equal(await db.prepare("SELECT count(*) n FROM pipeline_leases WHERE lease_name GLOB 'rel433:call:*'").first("n"),1);
  }finally{await app.close()}
});

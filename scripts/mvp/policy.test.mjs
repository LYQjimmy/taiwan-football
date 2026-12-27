import assert from "node:assert/strict";
import test from "node:test";
import { build } from "vite";

async function load(entry) {
  const result=await build({configFile:false,logLevel:"silent",build:{
    write:false,lib:{entry,formats:["es"]},target:"es2022"}});
  return import("data:text/javascript;base64,"+Buffer.from(result[0].output.find(f=>f.isEntry).code).toString("base64"));
}
const {withinBudget}=await load("lib/matches/mvp-budget.ts");
const example={
  MVP_FREE_PLAN:"hard-stop",MVP_FREE_DAILY_REQUESTS:"80",MVP_INTERVAL_HOURS:"12",
  MATCHES_QUOTA_GOVERNANCE:"enabled",MATCHES_QUOTA_LIMIT:"70",MATCHES_QUOTA_CAP_SCHEDULE:"60",
  MATCHES_QUOTA_CAP_RETRY:"0",MATCHES_QUOTA_CAP_MANUAL:"0",MATCHES_QUOTA_SAFETY_BUFFER:"10"
};
test("unverified or inconsistent caps cannot use a provider",()=>{
  assert.equal(withinBudget(example),true);
  for(const key of Object.keys(example)) assert.equal(withinBudget({...example,[key]:undefined}),false,key);
  for(const change of [{MVP_INTERVAL_HOURS:"1"},{MVP_FREE_DAILY_REQUESTS:"69"},
    {MATCHES_QUOTA_CAP_SCHEDULE:"61"},{MATCHES_QUOTA_SAFETY_BUFFER:"0"},
    {MATCHES_QUOTA_GOVERNANCE:"disabled"},{MVP_FREE_PLAN:"metered"}])
    assert.equal(withinBudget({...example,...change}),false);
});
test("throttle to 4, 2 or 1 eligible UTC slots without scheduling anything",()=>{
  for(const interval of [6,12,24]){
    const slots=Array.from({length:1440},(_,n)=>n*60000)
      .filter(time=>withinBudget({...example,MVP_INTERVAL_HOURS:String(interval)},time));
    assert.equal(slots.length,24/interval);
  }
});

const {matchGrant,matchGrantProvider,footballDataCrestAllowed,allowedEdition}=await load("lib/mvp-release.ts");
test("source opt-in, expiry, revocation and mixed evidence",()=>{
  const now=Date.UTC(2026,0,1);
  const permit={MVP_STAGE:"production",MVP_MATCHES_SYNC:"api-football",
    MVP_MATCHES_GRANT_REF:"fixture-01",MVP_MATCHES_GRANT_UNTIL:new Date(now+1).toISOString()};
  assert.ok(matchGrant(permit,now));
  assert.ok(matchGrant(permit,now,"api-football"));
  assert.ok(!matchGrant(permit,now,"football-data"));
  assert.equal(matchGrantProvider(permit,now),"api-football");
  assert.ok(!matchGrant(permit,now+1));
  for(const key of Object.keys(permit)) assert.ok(!matchGrant({...permit,[key]:undefined},now));
  assert.ok(!matchGrant({...permit,MVP_STAGE:"staging"},now));

  const fdPermit={...permit,MVP_MATCHES_SYNC:"football-data"};
  assert.ok(matchGrant(fdPermit,now));
  assert.ok(matchGrant(fdPermit,now,"football-data"));
  assert.ok(!matchGrant(fdPermit,now,"api-football"));
  assert.equal(matchGrantProvider(fdPermit,now),"football-data");
  assert.equal(footballDataCrestAllowed(fdPermit,now),false);
  assert.equal(footballDataCrestAllowed({...fdPermit,MVP_MATCHES_CREST_GRANT:"football-data-approved"},now),true);
  assert.equal(footballDataCrestAllowed({...fdPermit,MVP_MATCHES_CREST_GRANT:"football-data-approved"},now+1),false);
  assert.ok(!matchGrant({...permit,MVP_MATCHES_SYNC:"both"},now));
  assert.ok(!matchGrant({...permit,MVP_MATCHES_SYNC:"off"},now));

  const a={source:"433",sources:[{name:"433"}]};
  assert.ok(allowedEdition(a));
  assert.ok(!allowedEdition({...a,source:"fabriziorom"}));
  assert.ok(!allowedEdition({...a,sources:[...a.sources,{name:"fabriziorom"}]}));
});
test("deployed entries cannot schedule a provider with only credentials",async t=>{
  t.mock.method(globalThis,"fetch",async()=>assert.fail("unexpected network"));
  const {default:matches}=await import("../../matches-sidecar/dist/index.js");
  const {default:news}=await load("sidecar/src/mvp.ts");
  for(const worker of [matches,news]) await worker.scheduled({scheduledTime:Date.UTC(2026,0,1,0,17)},
    {...example,API_FOOTBALL_KEY:"synthetic",FOOTBALL_DATA_KEY:"synthetic"},
    {waitUntil(){assert.fail("unexpected cycle")}});
});

for(const denied of ["status","claim"]) test("approved slot stops on denied "+denied+" without fallback",async t=>{
  const {default:worker}=await import("../../matches-sidecar/dist/index.js");
  const calls=[];
  t.mock.method(globalThis,"fetch",async url=>{
    const {pathname}=new URL(url);
    calls.push(pathname);
    if(denied==="claim" && pathname==="/status") return Response.json({errors:[],response:{requests:{current:0,limit_day:80}}});
    return new Response(null,{status:403});
  });
  let pending;
  await worker.scheduled({scheduledTime:Date.UTC(2026,0,1,0,17)},{
    ...example,MVP_STAGE:"production",MVP_MATCHES_SYNC:"api-football",
    MVP_MATCHES_GRANT_REF:"synthetic",MVP_MATCHES_GRANT_UNTIL:new Date(Date.now()+60000).toISOString(),
    SITES_INTERNAL_BASE_URL:"https://staging.invalid",MATCHES_SIDECAR_TOKEN:"synthetic",
    API_FOOTBALL_KEY:"synthetic",FOOTBALL_DATA_KEY:"synthetic"
  },{waitUntil(task){pending=task}});
  assert.equal((await pending).ok,false);
  assert.deepEqual(calls,denied==="status"?["/status"]:["/status","/api/internal/matches-sidecar/quota/claim"]);
});

test("INT02 direct Free plan rejects a mislabelled higher limit before dispatch", async t=>{
  const {default:worker}=await import("../../matches-sidecar/dist/index.js");
  const approved={...example,MVP_STAGE:"production",MVP_MATCHES_SYNC:"api-football",
    MVP_MATCHES_GRANT_REF:"fixture-01",MVP_MATCHES_GRANT_UNTIL:new Date(Date.now()+60000).toISOString(),
    API_FOOTBALL_KEY:"synthetic",MATCHES_SIDECAR_TOKEN:"synthetic".repeat(5),
    SITES_INTERNAL_BASE_URL:"https://test.chatgpt.site"};
  const calls=[];
  t.mock.method(globalThis,"fetch",async url=>{
    calls.push(new URL(url).pathname);
    return new Response(null,{status:429});
  });
  const work=[];
  const invalid={...approved,MVP_FREE_DAILY_REQUESTS:"101",MATCHES_QUOTA_LIMIT:"101",MATCHES_QUOTA_CAP_SCHEDULE:"91"};
  await worker.scheduled({scheduledTime:Date.UTC(2026,0,1,0,17)},invalid,{waitUntil(p){work.push(p)}});
  await Promise.all(work);
  assert.deepEqual(calls,[]);
  assert.equal(work.length,0);
  assert.equal(withinBudget(invalid),false);
  assert.equal(withinBudget({...approved,MVP_FREE_DAILY_REQUESTS:"100"}),true);
});

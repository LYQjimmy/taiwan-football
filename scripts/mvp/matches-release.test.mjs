import assert from "node:assert/strict";
import test from "node:test";
import worker, { runScheduledMatchSync } from "../../matches-sidecar/dist/index.js";
import { COMPETITIONS, getApiFootballFixtureLeagueIds } from "../../lib/matches/catalog.ts";
import { apiFootballFixture, apiFootballFixtures, apiFootballLeagues, apiFootballLeagueEntry,
  apiFootballStatus, installFetchMock } from "../../tests/matches/support/harness.mjs";
import { site, migrate } from "./local.mjs";

// Run the built site with workerd D1. Only the provider is synthetic.
// Forward exactly the two internal routes to the ephemeral loopback port.
const origin = "https://matches.invalid";
const claim = "/api/internal/matches-sidecar/quota/claim";
const ingest = "/api/internal/matches-sidecar/ingest";
const ids = [...new Set(COMPETITIONS.flatMap(getApiFootballFixtureLeagueIds))];
const day = new Date(Date.now()+3*86400000).toISOString().slice(0,10);
const kickoff = day+"T18:30:00.000Z";
const fixture = status => apiFootballFixture({id:891, date:kickoff, status,
  home:{id:221,name:"Synthetic North"},away:{id:222,name:"Synthetic South"}});
const catalog = apiFootballLeagues(ids.map(leagueId=>apiFootballLeagueEntry({leagueId,
  seasons:[leagueId===39 ? {year:Number(day.slice(0,4)),current:true}
    : {year:2000,start:"2000-01-01",end:"2000-12-31"}]})));

async function setup(t, cap="60") {
  const bindings = {
    MVP_STAGE:"production", P0_PUBLIC:"enabled", MVP_RELEASE_MODE:"v1.1-matches",
    MVP_MATCHES_READ:"enabled", MVP_MATCHES_SYNC:"api-football",
    MVP_NEWS_READ:"off", MVP_NEWS_INTEL_INGEST:"off",
    MVP_MATCHES_GRANT_REF:"mock-release", MVP_MATCHES_GRANT_UNTIL:new Date(Date.now()+300000).toISOString(),
    MVP_FREE_PLAN:"hard-stop", MVP_FREE_DAILY_REQUESTS:"80", MVP_INTERVAL_HOURS:"24",
    MATCHES_QUOTA_GOVERNANCE:"enabled", MATCHES_QUOTA_LIMIT:"80", MATCHES_QUOTA_CAP_SCHEDULE:cap,
    MATCHES_QUOTA_CAP_MANUAL:"0", MATCHES_QUOTA_CAP_RETRY:"0", MATCHES_QUOTA_SAFETY_BUFFER:"10",
    MATCHES_SIDECAR_TOKEN:crypto.randomUUID(),
  };
  const app = await site(bindings);
  t.after(()=>app.close());
  await migrate(app.db);
  const env = {...bindings,API_FOOTBALL_KEY:"synthetic",SITES_INTERNAL_BASE_URL:origin};
  const local = (path,init)=>fetch(new URL(path,app.url),{...init,redirect:"error"});
  const transport = globalThis.fetch;
  const forward = (path,init)=>transport(new URL(path,app.url),{...init,redirect:"error"});
  let used=0;
  async function run({scheduled=false,status=200,body=apiFootballFixtures([]),http=200,remaining,limit=80}={}) {
    const unexpected=[];
    const mock=installFetchMock((url,init)=>{
      if(url.origin===origin && [claim,ingest].includes(url.pathname)) return forward(url.pathname,init);
      if(url.origin==="https://v3.football.api-sports.io"){
        if(url.pathname==="/status") return {status,body:status===200?apiFootballStatus({used,limit}):{}};
        used++;
        if(url.pathname==="/leagues") return remaining===undefined ? {body:catalog} :
          Response.json(catalog,{headers:{"x-ratelimit-requests-limit":"80","x-ratelimit-requests-remaining":String(remaining)}});
        if(url.pathname==="/fixtures" && url.searchParams.get("league")==="39" && url.searchParams.get("timezone")==="UTC")
          return Response.json(body,{status:http});
      }
      unexpected.push(url.pathname);
      throw new Error("unplanned request");
    });
    try {
      let result;
      if(scheduled){
        let pending;
        await worker.scheduled({scheduledTime:Date.UTC(2026,0,1,0,17)},
          {...env, FOOTBALL_DATA_KEY:"must-be-ignored"},{waitUntil(task){pending=task}});
        result=await pending;
      } else result=await runScheduledMatchSync(env,new Date(),{requestIntervalMs:0});
      assert.deepEqual(unexpected,[]);
      return {result,paths:mock.calls.map(c=>c.pathname),post:mock.calls.find(c=>c.pathname===ingest)};
    } finally {mock.restore()}
  }
  return {run,db:app.db,forward,read:async()=> (await local("/api/matches?competition=premier-league")).json(),
    html:async()=> (await local("/matches/premier-league")).text()};
}

test("scheduled API-Football alone completes a full sync, including duplicate, replay and Taipei rollover",async t=>{
  const {run,read,html,forward,db}=await setup(t);
  const f=fixture("NS");
  const {result,paths,post}=await run({scheduled:true,body:apiFootballFixtures([f,f])});
  assert.deepEqual(paths,["/status",claim,"/leagues",claim,"/fixtures",ingest]);
  assert.equal(result.sitesStatus,200);
  assert.equal(result.status,"succeeded");
  assert.equal(result.footballDataRequests,0);
  assert.equal((await forward(ingest,{method:"POST",headers:post.headers,body:post.body})).status,200);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM fixture_sync_runs").first("n"),1);
  const page=await read();
  assert.ok(page.last_synced_at);
  assert.equal(page.fixtures.length,1);
  assert.equal(page.fixtures[0].kickoffAt,kickoff);
  const markup=await html();
  const taipei=new Date(Date.parse(kickoff)+8*3600000);
  assert.ok(markup.includes((taipei.getUTCMonth()+1)+"月"+taipei.getUTCDate()+"日"));
  assert.match(markup,/2:30/);
  for(const [code,state,label] of [["PST","postponed","延期"],["CANC","cancelled","取消"]]){
    await run({body:apiFootballFixtures([fixture(code)])});
    assert.deepEqual((await read()).fixtures.map(f=>f.status),[state]);
    assert.ok((await html()).includes(label));
  }
});

test("empty success is distinct from failed or malformed fixtures and stale data stays labelled",async t=>{
  const {run,read,html,db}=await setup(t);
  await run();
  assert.ok((await read()).last_synced_at);
  assert.deepEqual((await read()).fixtures,[]);
  await run({body:apiFootballFixtures([fixture("NS")])});
  const prior=await read();
  assert.equal(prior.fixtures.length,1);
  for(const http of [401,403,429,500]){
    const {result,paths}=await run({http,body:{}});
    assert.equal(result.sitesStatus,200);
    assert.equal(paths.filter(p=>p==="/fixtures").length,1);
    assert.notEqual(result.status,"succeeded");
    assert.deepEqual(await read(),prior);
  }
  for(const body of [apiFootballFixtures([{}]),{...apiFootballFixtures([]),results:1},
    {...apiFootballFixtures([]),paging:{current:1,total:2}}]){
    await run({body});
    assert.deepEqual(await read(),prior);
  }
  await db.prepare("UPDATE competition_sync_state SET last_succeeded_at='2020-01-01T00:00:00.000Z'").run();
  assert.match(await html(),/已超過 24 小時/);
});

test("status 429 stops even with a warm ledger and never falls back",async t=>{
  const {run}=await setup(t);
  await run();
  const {result,paths}=await run({status:429});
  assert.deepEqual(paths,["/status"]);
  assert.equal(result.reason,"quota_rate_limited");
  for(const args of [{status:401},{status:403},{status:500},{limit:1000}]){
    assert.deepEqual((await run(args)).paths,["/status"]);
  }
  const stopped=await run({remaining:0});
  assert.ok(!stopped.paths.includes("/fixtures"));
  assert.equal(stopped.result.sitesStatus,200);
  assert.equal(stopped.paths.at(-1),ingest);
});

test("one schedule unit does not allow fixture fetch or a second catalog",async t=>{
  const {run}=await setup(t,"1");
  assert.deepEqual((await run()).paths,["/status",claim,"/leagues",claim,ingest]);
  assert.deepEqual((await run()).paths,["/status",claim]);
});

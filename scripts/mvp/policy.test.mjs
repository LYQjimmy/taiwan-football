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

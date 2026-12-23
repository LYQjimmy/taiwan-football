import assert from "node:assert/strict";
import { appendFile, cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { migrations, site, seed } from "./local.mjs";
import { smoke } from "./smoke.mjs";

const [action="preflight",target,version] = process.argv.slice(2);
const remote = ["deploy","rollback","migrate"].includes(action);
assert.ok(remote || ["preflight","dry-run","smoke","migrate-local"].includes(action),"unknown command");
const base = JSON.parse(await readFile("config/mvp/staging.json","utf8"));
assert.equal(base.name,"tw-football-mvp-staging");
assert.deepEqual([base.workers_dev,base.preview_urls,base.routes,base.triggers.crons],[false,false,[],[]]);
assert.equal(base.vars.SITES_INTERNAL_BASE_URL,"https://staging.invalid");
assert.equal(base.vars.MVP_STAGE,"staging");
assert.deepEqual(Object.keys(base).sort(),["name","preview_urls","routes","triggers","vars","workers_dev"]);
assert.deepEqual(Object.keys(base.vars).sort(),[
  "MATCHES_QUOTA_CAP_MANUAL","MATCHES_QUOTA_CAP_RETRY","MATCHES_QUOTA_CAP_SCHEDULE",
  "MATCHES_QUOTA_GOVERNANCE","MATCHES_QUOTA_LIMIT","MATCHES_QUOTA_SAFETY_BUFFER",
  "MVP_MATCHES_READ","MVP_NEWS_READ","MVP_STAGE","SITES_INTERNAL_BASE_URL"
]);
for(const bucket of ["SCHEDULE","MANUAL","RETRY"]) assert.equal(base.vars["MATCHES_QUOTA_CAP_"+bucket],"0");
assert.equal(base.vars.MATCHES_QUOTA_GOVERNANCE,"enabled");
assert.equal(base.vars.MATCHES_QUOTA_LIMIT,base.vars.MATCHES_QUOTA_SAFETY_BUFFER);
for (const name of ["sidecar","matches-sidecar"]) {
  const worker=JSON.parse(await readFile(name+"/wrangler.jsonc","utf8"));
  assert.deepEqual(worker.triggers.crons,[]);
  assert.equal(worker.workers_dev,false);
  if(name==="sidecar") assert.equal(worker.main,"src/mvp.ts");
}
assert.deepEqual(migrations.map(tag=>tag.slice(0,4)),["0000","0001","0002","0003","0004","0005","0006","0007"]);
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const placeholder="00000000-0000-4000-8000-000000000000";
const database_id=remote ? process.env.STAGING_D1_ID : placeholder;
const names=["site","matches","news"];
if(remote){
  assert.ok(names.includes(target) && (action!=="migrate" || target==="site"));
  assert.ok(uuid.test(database_id) && database_id!==placeholder);
  assert.match(process.env.STAGING_ACCOUNT_ID ?? "",/^[a-f0-9]{32}$/);
  if(action==="rollback") assert.match(version ?? "",uuid);
  const expected=[action,base.name,target,process.env.STAGING_ACCOUNT_ID,database_id,version??""].join("/");
  assert.equal(process.env.STAGING_APPROVAL===expected,true,"explicit staging approval required");
}
await mkdir(".test-results",{recursive:true});
const dir=await mkdtemp(resolve(".test-results","stage-"));
const json=async(path,data)=>writeFile(resolve(dir,path),JSON.stringify(data,null,2)+"\n");
await cp("dist/server",resolve(dir,"server"),{recursive:true});
await cp("dist/client",resolve(dir,"client"),{recursive:true});
await appendFile(resolve(dir,"client/_headers"),"\n/*\n  X-Robots-Tag: noindex, nofollow, noarchive\n");
await cp("config/mvp/staging-entry.js",resolve(dir,"server/stage.js"));
const built=JSON.parse(await readFile("dist/server/wrangler.json","utf8"));
assert.equal(built.main,"index.js");
await mkdir(resolve(dir,"migrations"));
for(const tag of migrations) await cp("drizzle/"+tag+".sql",resolve(dir,"migrations",tag+".sql"));
const common = { ...base, compatibility_date:built.compatibility_date,
  ...(remote ? {account_id:process.env.STAGING_ACCOUNT_ID} : {}) };
await json("server/wrangler.json",{
  ...common,main:"stage.js",no_bundle:true,rules:built.rules,compatibility_flags:built.compatibility_flags,
  assets:{binding:"ASSETS",directory:"../client"},images:{binding:"IMAGES"},
  d1_databases:[{binding:"DB",database_name:base.name+"-db",database_id,migrations_dir:"../migrations"}]
});
for(const [name,file] of [["matches","matches-sidecar/dist/index.js"],["news","sidecar/src/mvp.ts"]]){
  await mkdir(resolve(dir,name));
  await cp(file,resolve(dir,name,"index.js"));
  await json(name+"/wrangler.json",{...common,name:base.name+"-"+name,main:"index.js",no_bundle:true});
}

function wrangler(name,args){
  const env={...process.env,WRANGLER_SEND_METRICS:"false",WRANGLER_WRITE_LOGS:"false",CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV:"false"};
  for(const key of Object.keys(env)) if(/TOKEN|SECRET|API_KEY|PASSWORD|ACCOUNT_ID|STAGING_|WRANGLER_CONFIG/i.test(key)) delete env[key];
  if(remote){
    assert.ok(process.env.STAGING_CF_TOKEN,"staging-only credential required");
    env.CLOUDFLARE_API_TOKEN=process.env.STAGING_CF_TOKEN;
    env.CLOUDFLARE_ACCOUNT_ID=process.env.STAGING_ACCOUNT_ID;
  }
  const cwd=resolve(dir,name==="site"?"server":name);
  execFileSync(process.execPath,[resolve("node_modules/wrangler/bin/wrangler.js"),...args,"--config","wrangler.json"],
    {cwd,env,stdio:"inherit",windowsHide:true});
}
if(action==="dry-run") for(const name of names) wrangler(name,["deploy","--dry-run"]);
if(action==="smoke"){
  const app=await site(base.vars,dir);
  try {
    await seed(app.db);
    await smoke(app.url);
    for(const path of ["/","/robots.txt","/sitemap.xml","/api/internal/news-sidecar/state"]){
      const r=await fetch(new URL(path,app.url));
      assert.match(r.headers.get("x-robots-tag")??"",/noindex/);
      assert.equal(r.status,path==="/"||path==="/robots.txt"?200:404);
      if(path==="/") assert.match(await r.text(), /<meta [^>]*name="robots"[^>]*content="noindex,/);
      if(path==="/robots.txt") assert.match(await r.text(),/Disallow: \//);
    }
  } finally {await app.close()}
}
if(action==="migrate-local"){
  const local=["DB","--local","--persist-to",resolve(dir,"local-d1")];
  wrangler("site",["d1","migrations","apply",...local]);
  wrangler("site",["d1","execute",...local,"--command","SELECT payload_digest FROM fixture_sync_runs LIMIT 1"]);
  wrangler("site",["d1","migrations","list",...local]);
}
if(action==="migrate") wrangler(target,["d1","migrations","apply","DB","--remote"]);
if(action==="deploy") wrangler(target,["deploy"]);
if(action==="rollback") wrangler(target,["rollback",version]);
console.log(action,"OK",migrations.length,"migrations",names,"cron off",remote?"remote":"local");

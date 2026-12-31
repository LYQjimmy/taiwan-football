import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { cleanEnv,currentRef,digestTree } from "./staging-artifact.mjs";
import { verifyRsc } from "./check-rsc.mjs";
import { migrations,site,seed } from "./local.mjs";

const account="62de04a2ef811663c77861fddfd535b0";
const database="16d5f4a0-bd18-4974-bc47-d91b58d6b3e7";
const origin="https://tw-football-production.taiwanfootball-staging.workers.dev";
const output=resolve(".test-results");
const pointer=resolve(output,"production-build.json");
const readJson=async path=>JSON.parse(await readFile(path,"utf8"));
const writeJson=(path,value)=>writeFile(path,JSON.stringify(value,null,2)+"\n");
const git=(args,env)=>execFileSync("git",args,{env,windowsHide:true,encoding:"utf8"}).trim();
const vars={MVP_STAGE:"production",P0_PUBLIC:"disabled",MVP_MATCHES_READ:"off",MVP_NEWS_READ:"off",MVP_MATCHES_SYNC:"off",MVP_NEWS_INTEL_INGEST:"off"};
const action=process.argv[2]??"build";
assert.ok(["build","verify"].includes(action)&&process.argv.length<=3,"local build/verify only");
const ref=currentRef();

async function smoke(dir,bindings) {
  const app=await site(bindings,dir);
  try {
    // Deliberately seed only the ephemeral Miniflare DB: even approved synthetic
    // records must be inaccessible when the production read flags are off.
    await seed(app.db);
    const check=async(path,status,method="GET")=>{
      const response=await app.dispatch(new URL(path,app.url),{method,redirect:"manual"});
      assert.equal(response.status,status,path);
      return response;
    };
    if(bindings.P0_PUBLIC!=="enabled"){
      await check("/",404);
      return;
    }
    for(const p of ["/","/leagues","/about","/matches","/matches/premier-league","/transfer-news","/search?q=Player","/my-football"]){
      const r=await check(p,200);
      assert.doesNotMatch(await r.text(),/Player A|合成藍隊|合成紅隊/,p);
    }
    const matches=await check("/api/matches?competition=premier-league",503);
    assert.deepEqual((await matches.json()).fixtures,[]);
    const news=await check("/api/news",200);
    assert.deepEqual((await news.json()).articles,[]);
    const search=await check("/api/search?q=Player",200);
    assert.doesNotMatch(await search.text(),/Player A|合成藍隊/);
    const robots=await check("/robots.txt",200);
    assert.match(await robots.text(),new RegExp(origin.replaceAll(".","\\.")+"/sitemap.xml"));
    const sitemap=await check("/sitemap.xml",200);
    assert.ok((await sitemap.text()).includes(origin+"/"),"production canonical origin missing");
    const html=await (await check("/",200)).text();
    const chunk=html.match(/(?:href|src)="(\/_next\/static\/[^"]+\.js)"/);
    assert.ok(chunk,"missing client JS");
    const js=await check(chunk[1],200);
    assert.match(js.headers.get("content-type")??"",/javascript/);
    await check("/favicon.svg",200);
    for(const p of ["/admin","/Admin.rsc","/api/admin","/api/internal/news-intel/ingest","/api/internal/news-433","/_vinext/image","/api%2finternal/news-433","/%61dmin"]){
      await check(p,404);
    }
    await check("/",404,"POST");
  } finally {await app.close()}
}
if(action==="build"){
  await mkdir(output,{recursive:true});
  await writeJson(pointer,null);
  const root=await mkdtemp(resolve(output,"prod-build-"));
  const src=resolve(root,"src"),dir=resolve(root,"package");
  const env={...cleanEnv(),GIT_INDEX_FILE:resolve(root,"snapshot.index")};
  git(["read-tree",ref.commit],env);
  git(["checkout-index","--all","--prefix="+src.replaceAll("\\","/")+"/"],env);
  for(const p of ["dist","node_modules"]) await assert.rejects(lstat(resolve(src,p)),{code:"ENOENT"});
  execFileSync(process.execPath,[resolve("node_modules/vinext/dist/cli.js"),"build"],{
    cwd:src,env:{...cleanEnv(),NEXT_PUBLIC_SITE_URL:origin},windowsHide:true,stdio:"inherit"});
  await verifyRsc(src,resolve(src,"dist"));
  for(const p of ["server","client"]) await cp(resolve(src,"dist",p),resolve(dir,p),{recursive:true});
  const built=await readJson(resolve(dir,"server/wrangler.json"));
  assert.equal(built.main,"index.js");
  assert.equal(built.compatibility_date,"2026-05-15");
  await cp(resolve(src,"config/mvp/production-entry.js"),resolve(dir,"server/production.js"));
  await mkdir(resolve(dir,"migrations"));
  assert.deepEqual(migrations.map(s=>s.slice(0,4)),["0000","0001","0002","0003","0004","0005","0006","0007","0008","0009"]);
  for(const tag of migrations) await cp(resolve(src,"drizzle",tag+".sql"),resolve(dir,"migrations",tag+".sql"));
  const config={
    name:"tw-football-production",account_id:account,main:"production.js",
    compatibility_date:built.compatibility_date,compatibility_flags:built.compatibility_flags,
    no_bundle:true,rules:built.rules,workers_dev:false,preview_urls:false,routes:[],triggers:{crons:[]},
    assets:{binding:"ASSETS",directory:"../client",run_worker_first:true},
    d1_databases:[{binding:"DB",database_name:"tw-football-production-db",database_id:database,migrations_dir:"../migrations"}],
    vars
  };
  await writeJson(resolve(dir,"server/wrangler.json"),config);
  await writeJson(resolve(dir,"server/wrangler.public.json"),{...config,workers_dev:true,vars:{...vars,P0_PUBLIC:"enabled"}});
  await smoke(dir,vars);
  await smoke(dir,{...vars,P0_PUBLIC:"enabled"});
  for(const name of ["wrangler.json","wrangler.public.json"]){
    execFileSync(process.execPath,[resolve("node_modules/wrangler/bin/wrangler.js"),"deploy","--dry-run","--config",name],{
      cwd:resolve(dir,"server"),env:cleanEnv(),stdio:"inherit",windowsHide:true});
  }
  assert.deepEqual(currentRef(),ref);
  const build={...ref,digest:await digestTree(dir),builtAt:Date.now()};
  await writeJson(pointer,{folder:root.slice(output.length+1),build});
}
const selection=await readJson(pointer);
assert.match(selection?.folder??"",/^prod-build-[a-zA-Z0-9]{6}$/);
assert.equal(selection.build.commit,ref.commit);
assert.equal(selection.build.branch,ref.branch);
const dir=resolve(output,selection.folder,"package");
assert.equal(await digestTree(dir),selection.build.digest,"production artifact changed");
console.log("PRODUCTION_P0_LOCAL_PASS",JSON.stringify({...selection,dir,origin}));

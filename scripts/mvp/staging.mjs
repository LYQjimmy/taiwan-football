import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { migrations, site, seed } from "./local.mjs";
import { checkSchedule } from "./sidecar-smoke.mjs";
import { smoke } from "./smoke.mjs";
import { buildPackage, cleanEnv, executionCopy, stagingConfig } from "./staging-artifact.mjs";
import { checkPins, guardedRun, readOnlyClient, workers } from "./staging-guard.mjs";

const [action="preflight",target,version=null,...extra] = process.argv.slice(2);
const remote = ["inspect","deploy","rollback","migrate"].includes(action);
assert.ok(remote || ["build","preflight","dry-run","smoke","migrate-local"].includes(action),"unknown command");
assert.ok(extra.length===0 && (remote || !target),"unexpected arguments");
const config = await stagingConfig();
const {base,pins} = config;

if(remote) {
  assert.ok(!process.env.CI && !process.env.GITHUB_ACTIONS,"remote commands disabled in CI");
  assert.ok(!["STAGING_ACCOUNT_ID","STAGING_D1_ID","STAGING_APPROVAL"].some(k=>k in process.env),
    "legacy identity overrides refused");
  checkPins(pins);
}
if(action==="build") {
  await buildPackage(config);
} else {
  const {dir,root,build,ref,recheck} = await executionCopy();
  function wrangler(name,args,json=false){
    const env=cleanEnv();
    if(remote){
      env.CLOUDFLARE_API_TOKEN=process.env.STAGING_CF_TOKEN;
      env.CLOUDFLARE_ACCOUNT_ID=pins.accountId;
    }
    const cwd=resolve(dir,name==="site"?"server":name);
    const output=execFileSync(process.execPath,[resolve("node_modules/wrangler/bin/wrangler.js"),...args,"--config","wrangler.json"],
      {cwd,env,stdio:json?["ignore","pipe","inherit"]:"inherit",encoding:"utf8",windowsHide:true});
    if(json) return JSON.parse(output);
  }

  if(action==="dry-run") for(const name of Object.keys(workers)) wrangler(name,["deploy","--dry-run"]);
  if(action==="smoke"){
    for (const name of ["news","matches"]) {
      const settings=JSON.parse(await readFile(resolve(dir,name,"wrangler.json"),"utf8"));
      assert.deepEqual(settings.triggers.crons,[]);
      await checkSchedule(resolve(dir,name,"index.js"),settings.compatibility_date,name==="news");
    }
    const app=await site(base.vars,dir);
    try {
      await seed(app.db);
      await smoke(app.url);
      const icon=await fetch(new URL("/favicon.svg",app.url),{redirect:"error"});
      assert.equal(icon.status,200);
      assert.match(icon.headers.get("x-robots-tag")??"",/noindex/);
      assert.match(await icon.text(),/<svg/);
      const html=await (await fetch(app.url,{redirect:"error"})).text();
      const chunk=html.match(/(?:href|src)="(\/_next\/static\/[^"]+\.js)"/);
      assert.ok(chunk,"missing client JS");
      const js=await fetch(new URL(chunk[1],app.url),{redirect:"error"});
      assert.equal(js.status,200);
      assert.match(js.headers.get("content-type")??"",/javascript/);
      assert.match(js.headers.get("cache-control")??"",/no-store/);
      assert.match(js.headers.get("x-robots-tag")??"",/noindex/);
      assert.ok((await js.text()).length);
      for(const path of ["/","/api/admin","/api/internal/news-433","/api/internal/matches-sidecar/quota/claim","/api/internal/matches-sidecar/ingest"]){
        const r=await fetch(new URL(path,app.url),{method:"POST",redirect:"error"});
        assert.equal(r.status,404);
        assert.match(r.headers.get("cache-control")??"",/no-store/);
      }
      for(const path of ["/","/search?q=%E5%90%88%E6%88%90","/api/search?q=Player","/my-football","/admin","/admin.rsc","/api/admin","/api/admin.rsc","/api/internal/news-433","/robots.txt","/sitemap.xml","/api/internal/news-sidecar/state"]){
        const r=await fetch(new URL(path,app.url),{redirect:"error"});
        assert.match(r.headers.get("x-robots-tag")??"",/noindex/);
        assert.match(r.headers.get("cache-control")??"",/no-store/);
        const ok200=["/","/robots.txt","/search?q=%E5%90%88%E6%88%90","/api/search?q=Player","/my-football"].includes(path);
        assert.equal(r.status,ok200?200:404);
        if(ok200 && path!=="/robots.txt") assert.match(r.headers.get("content-security-policy")??"",/img-src 'self'/);
        if(["/","/search?q=%E5%90%88%E6%88%90","/my-football"].includes(path)) assert.match(await r.text(), /<meta [^>]*name="robots"[^>]*content="noindex,/);
        if(path==="/robots.txt") assert.match(await r.text(),/Disallow: \//);
      }
    } finally {await app.close()}
  }
  if(action==="migrate-local"){
    const local=["DB","--local","--persist-to",resolve(root,"local-d1")];
    wrangler("site",["d1","migrations","apply",...local]);
    const query=sql=>{
      const [result]=wrangler("site",["d1","execute",...local,"--command",sql,"--json"],true);
      assert.equal(result.success,true);
      return result.results;
    };
    assert.deepEqual(query("SELECT name FROM d1_migrations ORDER BY id").map(r=>r.name),migrations.map(tag=>tag+".sql"));
    assert.deepEqual(query("SELECT payload_digest FROM fixture_sync_runs LIMIT 1"),[]);
    assert.deepEqual(query("PRAGMA foreign_key_check"),[]);
  }
  if(remote){
    const request={action,target,version};
    const envelope=JSON.parse(await readFile(process.env.STAGING_APPROVAL_FILE,"utf8"));
    const token=process.env.STAGING_READ_TOKEN;
    if(action==="inspect"){
      assert.ok(!process.env.STAGING_CF_TOKEN,"remove execution credential before inspection");
    } else {
      assert.ok(process.env.STAGING_CF_TOKEN && token && token!==process.env.STAGING_CF_TOKEN,
        "separate read and execution credentials required");
    }
    await guardedRun({pins,build,ref,request,envelope},{
      get:readOnlyClient(token),recheck,
      invoke(){
        if(action==="migrate") return wrangler("site",["d1","migrations","apply","DB","--remote"]);
        if(action==="deploy") return wrangler(target,["deploy"]);
        if(action==="rollback") return wrangler(target,["rollback",version]);
        throw new Error("unsupported action");
      },
    });
  }
  console.log(action,"OK",build.commit,build.digest,migrations.length,"migrations","cron off",remote?"remote":"local");
}

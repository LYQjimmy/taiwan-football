import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkBuild, checkPins, databaseName, localId, workers, stagingVars } from "./staging-guard.mjs";
import { verifyRsc } from "./check-rsc.mjs";
import { migrations } from "./local.mjs";

const output = resolve(".test-results");
const pointer = resolve(output,"staging-build.json");
const readJson = async path => JSON.parse(await readFile(path,"utf8"));
const writeJson = (path,data) => writeFile(path,JSON.stringify(data,null,2)+"\n");

// Never inherit deployment credentials, build variables or Wrangler overrides.
export function cleanEnv() {
  const keep = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|USERPROFILE|TMP|TEMP|TMPDIR|LANG|LOCALAPPDATA|APPDATA|CI)$/i;
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key])=>keep.test(key))),
    WRANGLER_SEND_METRICS:"false",WRANGLER_WRITE_LOGS:"false",
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV:"false",CLOUDFLARE_INCLUDE_PROCESS_ENV:"false",
  };
}

const git = (args,env=cleanEnv()) => execFileSync("git",args,{env,windowsHide:true,encoding:"utf8"}).trim();
export function currentRef() {
  assert.equal(git(["rev-parse","--show-prefix"]),"","run from repository root");
  assert.ok(!git(["status","--porcelain","--untracked-files=all"]),"clean checkout required");
  return {commit:git(["rev-parse","HEAD"]),branch:git(["rev-parse","--abbrev-ref","HEAD"])};
}

// Frame every path and file digest. Reject links, special files and added files,
// including hidden Wrangler configuration, before making a private execution copy.
export async function digestTree(root) {
  const files = [];
  async function visit(path) {
    const file = resolve(root,path);
    const stat = await lstat(file);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      for (const name of (await readdir(file)).sort()) await visit(path ? path+"/"+name : name);
    } else {
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1,"invalid artifact entry");
      files.push([path,createHash("sha256").update(await readFile(file)).digest("hex")]);
    }
  }
  await visit("");
  assert.ok(files.length,"empty artifact");
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}

export async function checkPackage(dir,build,ref,now=Date.now()) {
  checkBuild(build,ref,now);
  assert.equal(await digestTree(dir),build.digest,"artifact changed");
}

export async function stagingConfig() {
  const base = await readJson("config/mvp/staging.json");
  assert.deepEqual(base,{
    name:workers.site,workers_dev:false,preview_urls:false,routes:[],triggers:{crons:[]},
    vars:stagingVars,
  });
  for (const name of ["sidecar","matches-sidecar"]) {
    const worker=await readJson(name+"/wrangler.jsonc");
    assert.deepEqual(worker.triggers.crons,[]);
    assert.equal(worker.workers_dev,false);
    if(name==="sidecar") assert.equal(worker.main,"src/mvp.ts");
  }
  assert.deepEqual(migrations.map(tag=>tag.slice(0,4)),["0000","0001","0002","0003","0004","0005","0006","0007","0008","0009"]);
  const pins = await readJson("config/mvp/staging-trust.json");
  if (Object.values(pins).some(value=>value!==null)) checkPins(pins);
  return {base,pins};
}

export async function buildPackage({base,pins}) {
  const ref = currentRef();
  await mkdir(output,{recursive:true});
  // Invalidate any previous selection even when the new build fails.
  await writeJson(pointer,null);
  const root = await mkdtemp(resolve(output,"stage-build-"));
  const src = resolve(root,"src");
  const dir = resolve(root,"package");
  const env = {...cleanEnv(),GIT_INDEX_FILE:resolve(root,"snapshot.index")};
  git(["read-tree",ref.commit],env);
  git(["checkout-index","--all","--prefix="+src.replaceAll("\\","/")+"/"],env);
  for (const path of ["dist","matches-sidecar/dist","node_modules"]) {
    await assert.rejects(lstat(resolve(src,path)),{code:"ENOENT"});
  }
  const run = (bin,...args) => execFileSync(process.execPath,[resolve("node_modules",bin),...args],
    {cwd:src,env:cleanEnv(),windowsHide:true,stdio:"inherit"});
  run("vinext/dist/cli.js","build");
  run("vite/bin/vite.js","build","--config","matches-sidecar/vite.config.ts");
  const copy = (from,to) => cp(resolve(src,from),resolve(dir,to),{recursive:true});
  await copy("dist/server","server");
  await copy("dist/client","client");
  await appendFile(resolve(dir,"client/_headers"),"\n/*\n  X-Robots-Tag: noindex, nofollow, noarchive\n");
  await copy("config/mvp/staging-entry.js","server/stage.js");
  const built=await readJson(resolve(src,"dist/server/wrangler.json"));
  assert.equal(built.main,"index.js");
  assert.equal(built.compatibility_date,"2026-05-15");
  await mkdir(resolve(dir,"migrations"));
  for(const tag of migrations) await copy("drizzle/"+tag+".sql","migrations/"+tag+".sql");
  const common = {...base,compatibility_date:built.compatibility_date,
    ...(pins.accountId ? {account_id:pins.accountId} : {})};
  await writeJson(resolve(dir,"server/wrangler.json"),{
    ...common,main:"stage.js",no_bundle:true,rules:built.rules,compatibility_flags:built.compatibility_flags,
    assets:{binding:"ASSETS",directory:"../client",run_worker_first:true},images:{binding:"IMAGES"},
    d1_databases:[{binding:"DB",database_name:databaseName,database_id:pins.databaseId??localId,migrations_dir:"../migrations"}],
  });
  for (const [name,file] of [["matches","matches-sidecar/dist/index.js"],["news","sidecar/src/mvp.ts"]]) {
    await mkdir(resolve(dir,name));
    if (name==="news") {
      const entry=await readFile(resolve(src,file),"utf8");
      await writeFile(resolve(dir,name,"index.js"),stripTypeScriptTypes(entry));
    } else await copy(file,name+"/index.js");
    await writeJson(resolve(dir,name,"wrangler.json"),{...common,name:workers[name],main:"index.js",no_bundle:true});
  }
  await verifyRsc(src,dir,true);
  assert.deepEqual(currentRef(),ref);
  const build = {...ref,builtAt:Date.now(),digest:await digestTree(dir)};
  await writeJson(pointer,{folder:root.slice(output.length+1),build});
  console.log("Staging artifact",JSON.stringify(build));
}

export async function executionCopy() {
  const selection = await readJson(pointer);
  assert.match(selection?.folder??"",/^stage-build-[a-zA-Z0-9]{6}$/);
  const {folder,build}=selection;
  const source=resolve(output,folder,"package");
  await checkPackage(source,build,currentRef());
  const root=await mkdtemp(resolve(output,"stage-run-"));
  const dir=resolve(root,"package");
  await cp(source,dir,{recursive:true});
  const recheck=async()=>{
    const ref=currentRef();
    await checkPackage(dir,build,ref);
    return {ref,build};
  };
  return {dir,root,recheck,...await recheck()};
}

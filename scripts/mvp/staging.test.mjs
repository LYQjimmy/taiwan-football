import assert from "node:assert/strict";
import test from "node:test";
import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkPackage, digestTree, stagingConfig } from "./staging-artifact.mjs";
import { checkPins, databaseName, guardedRun, readOnlyClient, workers } from "./staging-guard.mjs";

const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const now=Date.UTC(2026,11,23);
const id=n=>"12345678-1234-4000-8000-"+String(n).padStart(12,"0");
const pins={accountId:"a".repeat(32),databaseId:id(1),
  approvalKeySpki:publicKey.export({type:"spki",format:"der"}).toString("base64")};
const ref={commit:"a".repeat(40),branch:"fixture"};
const build={...ref,builtAt:now-60_000,digest:"1".repeat(64)};
const versions={site:id(2),matches:id(3),news:id(4)};

function signed(approval) {
  const payload=JSON.stringify(approval);
  return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString("base64")};
}

function fixture(action="deploy") {
  const request={action,target:"site",version:action==="rollback"?id(5):null};
  const approval=structuredClone({
    repository:"LYQjimmy/taiwan-football",stage:"staging",request,build,versions,
    accountId:pins.accountId,databaseId:pins.databaseId,databaseName,workers,
    issuedAt:now-1000,expiresAt:now+60_000,
    budget:{workersFree:true,d1Free:true,headroomConfirmed:true,noPaidExtras:true,maxAdditionalTwd:0},
  });
  const input=structuredClone({pins,ref,build,request});
  const resources=new Map();
  const root="/accounts/"+pins.accountId;
  resources.set(root,{id:pins.accountId});
  resources.set(root+"/d1/database/"+pins.databaseId,{uuid:pins.databaseId,name:databaseName});
  for(const [role,name] of Object.entries(workers)){
    const path=root+"/workers/scripts/"+name;
    resources.set(path+"/deployments",{deployments:[{
      created_on:new Date(now-300_000).toISOString(),versions:[{percentage:100,version_id:versions[role]}],
    }]});
    resources.set(path+"/subdomain",{enabled:false,previews_enabled:false});
    resources.set(path+"/schedules",{schedules:[]});
    for(const version of [versions[role],id(5)]){
      const bindings=role==="site"?[{type:"d1",name:"DB",id:pins.databaseId},
        {type:"assets",name:"ASSETS"},{type:"images",name:"IMAGES"}]:[];
      bindings.push({type:"plain_text",name:"MVP_STAGE",text:"staging"});
      resources.set(path+"/versions/"+version,{id:version,resources:{bindings}});
    }
  }
  const paths=[];
  let calls=0, time=now;
  const ops={
    get:readOnlyClient("mock",async (url,init)=>{
      assert.equal(init.method,"GET");
      assert.equal(init.redirect,"error");
      assert.equal(new URL(url).origin,"https://api.cloudflare.com");
      const path=new URL(url).pathname.slice("/client/v4".length);
      paths.push(path);
      if (!resources.has(path)) return new Response(null,{status:404});
      return Response.json({success:true,result:resources.get(path)});
    }),
    clock:()=>time, recheck:async()=>({ref,build}), invoke:()=>++calls,
  };
  return {input,approval,ops,paths,resources,root,expire:()=>{time+=61_000},sitePath:root+"/workers/scripts/"+workers.site,
    run:()=>guardedRun({...input,envelope:input.envelope??signed(approval)},ops),calls:()=>calls};
}

test("configured Staging trust root matches the approved isolated account, D1 and Ed25519 public key",async()=>{
  const {pins:config}=await stagingConfig();
  assert.deepEqual(config,{
    "accountId": "62de04a2ef811663c77861fddfd535b0",
    "databaseId": "190bf9d4-128e-4dcb-906d-681833855425",
    "approvalKeySpki": "MCowBQYDK2VwAyEANcVeMyk5D4sDvx1PEl69G2KQoKp9Jyz6J9glG1cS4Kw="
  });
  assert.doesNotThrow(()=>checkPins(config));
  const key=createPublicKey({key:Buffer.from(config.approvalKeySpki,"base64"),type:"spki",format:"der"});
  assert.equal(key.asymmetricKeyType,"ed25519");
  assert.equal(key.export({type:"spki",format:"der"}).toString("base64"),config.approvalKeySpki);
  assert.throws(()=>checkPins({}),/trusted identity/);
  for(const field of ["accountId","databaseId","approvalKeySpki"]){
    assert.throws(()=>checkPins({...config,[field]:null}),/trusted identity/);
  }
  assert.throws(()=>checkPins({...config,databaseId:"00000000-0000-4000-8000-000000000000"}),/trusted identity/);
});

test("signed inspection performs only the 14 GETs and cannot authorize a write",async()=>{
  const f=fixture("inspect");
  await f.run();
  assert.equal(f.paths.length,14);
  assert.equal(f.calls(),0);
  f.input.request.action="deploy";
  await assert.rejects(f.run(),/approval mismatch/);
  assert.equal(f.paths.length,14);
  assert.equal(f.calls(),0);
});

for(const action of ["deploy","migrate","rollback"]) test("mock only: "+action+" checks ownership before callback",async()=>{
  const f=fixture(action);
  assert.equal(await f.run(),1);
  assert.equal(f.paths.length,action==="rollback"?15:14);
});

for(const [name,change] of Object.entries({
  "other approved account": f=>f.approval.accountId="b".repeat(32),
  "other approved D1": f=>f.approval.databaseId=id(20),
  "other Worker": f=>f.approval.workers.matches="production",
  "other commit": f=>f.input.ref.commit="b".repeat(40),
  "other branch with same commit": f=>f.input.ref.branch="another",
  "detached HEAD": f=>f.input.ref.branch=f.input.build.branch=f.approval.build.branch="HEAD",
  "stale build": f=>f.approval.build.builtAt=f.input.build.builtAt=now-3600000,
  "future build": f=>f.approval.build.builtAt=f.input.build.builtAt=now+1,
  "wrong approved digest": f=>f.approval.build.digest="2".repeat(64),
  "mismatched command": f=>f.input.request.action="migrate",
  "expired approval": f=>f.approval.expiresAt=now,
  "unsigned alteration": f=>{
    f.input.envelope=signed(f.approval);
    f.input.envelope.payload+=" ";
  },
  "different signer": f=>f.input.pins.approvalKeySpki=generateKeyPairSync("ed25519").publicKey.export({type:"spki",format:"der"}).toString("base64"),
  "paid Workers": f=>f.approval.budget.workersFree=false,
  "unknown D1 plan": f=>delete f.approval.budget.d1Free,
  "nonzero cost": f=>f.approval.budget.maxAdditionalTwd=1,
  "no free headroom": f=>f.approval.budget.headroomConfirmed=false,
})) test("refuse before lookup: "+name,async()=>{
  const f=fixture();
  change(f);
  await assert.rejects(f.run(),/Staging refused/);
  assert.deepEqual(f.paths,[]);
  assert.equal(f.calls(),0);
});

for(const [name,change] of Object.entries({
  "account outside pin": f=>f.resources.get(f.root).id="b".repeat(32),
  "wrong D1 UUID": f=>f.resources.get(f.root+"/d1/database/"+pins.databaseId).uuid=id(9),
  "wrong D1 name": f=>f.resources.get(f.root+"/d1/database/"+pins.databaseId).name="production",
  "missing Worker": f=>f.resources.delete(f.sitePath+"/deployments"),
  "Worker version drift": f=>f.resources.get(f.sitePath+"/deployments").deployments[0].versions[0].version_id=id(9),
  "split traffic": f=>f.resources.get(f.sitePath+"/deployments").deployments[0].versions[0].percentage=90,
  "foreign binding": f=>f.resources.get(f.sitePath+"/versions/"+versions.site).resources.bindings[0].id=id(9),
  "missing assets": f=>f.resources.get(f.sitePath+"/versions/"+versions.site).resources.bindings.splice(1,1),
  "wrong images": f=>f.resources.get(f.sitePath+"/versions/"+versions.site).resources.bindings[2].name="OTHER",
  "production flag": f=>f.resources.get(f.sitePath+"/versions/"+versions.site).resources.bindings.at(-1).text="production",
  "unexpected plaintext": f=>f.resources.get(f.sitePath+"/versions/"+versions.site).resources.bindings.push({type:"plain_text",name:"API_FOOTBALL_KEY"}),
  "duplicate binding": f=>f.resources.get(f.sitePath+"/versions/"+versions.site).resources.bindings.push({type:"assets",name:"ASSETS"}),
  "wrong rollback version": f=>f.resources.get(f.sitePath+"/versions/"+id(5)).id=id(9),
  "public preview": f=>f.resources.get(f.sitePath+"/subdomain").previews_enabled=true,
  "active Cron": f=>f.resources.get(f.sitePath+"/schedules").schedules.push({}),
  "changed artifact after GET": f=>f.ops.recheck=async()=>({ref,build:{...build,digest:"9".repeat(64)}}),
  "expired during GET": f=>f.ops.recheck=async()=>{f.expire();return {ref,build}},
  "unavailable reader": f=>f.ops.get=async()=>{throw new Error("unavailable")},
})) test("no dispatch: "+name,async()=>{
  const f=fixture("rollback");
  change(f);
  await assert.rejects(f.run(),/Staging refused|unavailable/);
  assert.equal(f.calls(),0);
});

test("packaged server, static assets, both sidecars, migrations and config are covered",async()=>{
  await mkdir(".test-results",{recursive:true});
  const dir=await mkdtemp(resolve(".test-results","guard-test-"));
  const files=["server/index.js","server/wrangler.json","matches/index.js","news/index.js","client/a.css","migrations/file.sql"];
  for(const file of files){
    await mkdir(resolve(dir,file.split("/")[0]),{recursive:true});
    await writeFile(resolve(dir,file),"original");
  }
  const proof={...build,digest:await digestTree(dir)};
  await checkPackage(dir,proof,ref,now);
  for(const file of files){
    await writeFile(resolve(dir,file),"replacement");
    await assert.rejects(checkPackage(dir,proof,ref,now),/artifact changed/);
    await writeFile(resolve(dir,file),"original");
  }
  await writeFile(resolve(dir,"server/.env"),"");
  await assert.rejects(checkPackage(dir,proof,ref,now),/artifact changed/);
});

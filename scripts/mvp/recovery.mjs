import assert from "node:assert/strict";
import { cp, mkdtemp, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { site, migrate, migrations, seed, seedMatches, syntheticReads } from "./local.mjs";
import { smoke } from "./smoke.mjs";

const previous=".test-results/baseline";
const hash=data=>createHash("sha256").update(data).digest("hex");
const buildHash=async root=>hash(await readFile(root+"/server/index.js"));
assert.notEqual(await buildHash(previous),await buildHash("dist"),"supply the previous build");
console.log("entry SHA256",await buildHash(previous),await buildHash("dist"));
const root=await mkdtemp(resolve(".test-results","recovery-"));
async function run(folder,callback,bundle="dist",flags=syntheticReads){
  const app=await site(flags,bundle,resolve(root,folder));
  try {return await callback(app)} finally {await app.close()}
}
async function snapshot(db) {
  assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results,[]);
  const tables=(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all()).results;
  assert.ok(tables.some(t=>t.name==="fixtures") && tables.some(t=>t.name==="article_revisions"));
  const data=await db.batch(tables.map(({name})=>{
    assert.match(name,/^[a-z_0-9]+$/i);
    return db.prepare("SELECT * FROM "+name);
  }));
  return hash(JSON.stringify(tables.map(({name},i)=>[name,data[i].results.map(row=>JSON.stringify(row)).sort()])));
}
await run("upgrade",async({db})=>{
  await migrate(db,migrations.slice(0,6));
  await seedMatches(db);
  await migrate(db,migrations.slice(6));
  assert.equal((await db.prepare("SELECT count(*) n FROM fixtures").first()).n,1);
  assert.ok((await db.prepare("PRAGMA table_info(fixture_sync_runs)").all()).results.some(c=>c.name==="payload_digest"));
  await snapshot(db);
  console.log("0005 -> 0007 populated upgrade passed");
});
const expected=await run("source",async({db})=>{
  await seed(db);
  return snapshot(db);
});
// Local cold copy only. A Worker must never run against the backup itself.
await cp(resolve(root,"source"),resolve(root,"backup"),{recursive:true});
await run("source",async({db})=>{
  assert.equal(await snapshot(db),expected);
  await db.prepare("DELETE FROM fixtures").run();
  assert.notEqual(await snapshot(db),expected);
});
await cp(resolve(root,"backup"),resolve(root,"restored"),{recursive:true});
for(const bundle of ["dist",previous,"dist"]){
  await run("restored",async({db,url})=>{
    assert.equal(await snapshot(db),expected);
    await smoke(url);
    assert.equal(await snapshot(db),expected);
  },bundle);
}
await run("restored",async({db,url})=>{
  assert.equal((await fetch(new URL("/api/matches?competition=premier-league",url))).status,503);
  assert.deepEqual((await (await fetch(new URL("/api/news",url))).json()).articles,[]);
  assert.equal(await snapshot(db),expected);
}, "dist",{});
console.log("cold restore, rollback, forward and emergency pause passed");

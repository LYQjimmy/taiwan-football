import assert from "node:assert/strict";
import { cp, mkdtemp, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { site, migrate, migrations, seed, seedNews, seedMatches, syntheticReads } from "./local.mjs";
import { smoke } from "./smoke.mjs";
import {regressions,verifyRestore} from "./ops/checks.mjs";

const fixtureTimes=async db=>(await db.prepare("SELECT fixture_id,last_synced_at FROM fixtures").all()).results;
let before,withdrawn;
const previous=process.argv[2]==="--int02" ? ".test-results/int02-baseline" : ".test-results/baseline";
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
  before=await fixtureTimes(db);
  // Fail closed after restoring a backup that still contains operator grants.
  await db.prepare("INSERT INTO pipeline_leases (lease_name,owner_token,acquired_at,expires_at) VALUES ('rel-admin:synthetic-operator',lower(hex(randomblob(32))),'now','2099-01-01T00:00:00.000Z')").run();
  withdrawn=await db.prepare("SELECT article_id FROM news_articles").first("article_id");
  return snapshot(db);
});
// Local cold copy only. A Worker must never run against the backup itself.
await cp(resolve(root,"source"),resolve(root,"backup"),{recursive:true});
await run("source",async({db})=>{
  assert.equal(await snapshot(db),expected);
  await db.prepare("UPDATE fixtures SET last_synced_at='2000-01-01T00:00:00.000Z'").run();
  assert.deepEqual(regressions(before,await fixtureTimes(db)),["regression"]);
  await db.prepare("DELETE FROM fixtures").run();
  assert.deepEqual(regressions(before,await fixtureTimes(db)),["missing"]);
  assert.notEqual(await snapshot(db),expected);
});
await cp(resolve(root,"backup"),resolve(root,"restored"),{recursive:true});
for(const bundle of ["dist",previous,"dist"]){
  await run("restored",async({db,url})=>{
    assert.equal(await snapshot(db),expected);
    assert.deepEqual(regressions(before,await fixtureTimes(db)),[]);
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

// Separate synthetic restore. Never mutate the backup or the rollback test copy.
await cp(resolve(root,"backup"),resolve(root,"quarantine"),{recursive:true});
await run("quarantine",async({db,url})=>{
  assert.equal(await snapshot(db),expected);
  const retired=await db.prepare("DELETE FROM pipeline_leases WHERE lease_name GLOB 'rel-admin:*' OR lease_name='news-admin'").run();
  assert.equal(retired.meta.changes,1);
  assert.equal((await fetch(new URL("/admin",url))).status,404);
  await seedNews(db,true);
  const control=await db.prepare("SELECT article_id FROM news_articles WHERE article_id<>?")
    .bind(withdrawn).first("article_id");
  const get=path=>fetch(new URL(path,url),{redirect:"error"});
  async function inspect() {
    const response=await get("/api/news");
    assert.equal(response.status,200);
    const {articles,next_cursor}=await response.json();
    return {visible:articles.map(a=>a.id),complete:next_cursor===null,denied:[withdrawn],control};
  }
  const stale=await inspect();
  assert.throws(()=>verifyRestore(stale),/revoked content visible/);
  // Simulate replaying a post-backup withdrawal of the original observation.
  const removed=await db.prepare(`DELETE FROM pipeline_leases WHERE lease_name IN
    (SELECT 'news-observation:'||current_observation_id FROM raw_posts
     WHERE source='433' AND source_post_id='mock')`).run();
  assert.equal(removed.meta.changes,1);
  verifyRestore(await inspect());
  assert.equal((await get("/api/news/"+withdrawn)).status,404);
  assert.equal((await get("/api/news/"+control)).status,200);
  console.log("restored stale edition detected; withdrawal hidden and control visible");
});

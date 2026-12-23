import {site,seed} from "./local.mjs";
import {readFile,readdir,writeFile} from "node:fs/promises";
import {gzipSync} from "node:zlib";
import assert from "node:assert/strict";

const app=await site();
const {db,url}=app;
const results={node:process.version,resources:{},routes:{}};
try {
  await seed(db);
  await db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5000)
    INSERT INTO fixtures(fixture_id,competition_id,home_team_id,away_team_id,kickoff_at,status,primary_provider,last_synced_at)
    SELECT 'old'||i,'cmp_premier_league','a','b','2020-01-01T00:00:00.000Z','scheduled','api_football','2020-01-01' FROM n`).run();
  // Measure the shipped query, including both team joins, on real local D1.
  const source=await readFile("lib/matches/public.server.ts","utf8");
  const sql=source.split("database.prepare(`")[1].split("`)")[0];
  const now=Date.now(),cutoff=new Date(now-30*86400000).toISOString();
  const args=["premier-league",new Date(now).toISOString(),cutoff,100];
  if(sql.includes("AND f.kickoff_at >= ?\n        AND (")) [args[1],args[2]]=[args[2],args[1]];
  const query=await db.prepare(sql).bind(...args).all();
  assert.deepEqual(query.results.map(r=>r.fixture_id),["mock"]);
  results.rowsRead=query.meta.rows_read;
  results.plan=(await db.prepare("EXPLAIN QUERY PLAN "+sql).bind(...args).all()).results.map(r=>r.detail);
  for(const dir of ["client","server"]){
    const files=await readdir("dist/"+dir,{recursive:true});
    for(const ext of ["js","css"]){
      const data=await Promise.all(files.filter(f=>f.endsWith("."+ext)).map(f=>readFile("dist/"+dir+"/"+f)));
      results.resources[dir+"."+ext]={files:data.length,bytes:data.reduce((n,b)=>n+b.length,0),gzip:data.reduce((n,b)=>n+gzipSync(b).length,0)};
    }
  }
  for(const path of ["/","/matches","/matches/premier-league","/api/matches?competition=premier-league","/transfer-news","/api/news"]){
    const times=[];
    let bytes,cache;
    for(let i=0;i<16;i++){
      const start=performance.now();
      const res=await fetch(new URL(path,url));
      bytes=(await res.arrayBuffer()).byteLength;
      if(i) times.push(+(performance.now()-start).toFixed(2));
      assert.equal(res.status,200);
      cache=res.headers.get("cache-control");
    }
    times.sort((a,b)=>a-b);
    results.routes[path]={bytes,cache,p50ms:times[7],maxMs:times.at(-1)};
  }
  console.log(JSON.stringify(results,null,2));
  await writeFile(".test-results/bench.json",JSON.stringify(results,null,2));
} finally {await app.close()}

import assert from "node:assert/strict";
import { site, seed } from "./local.mjs";

export async function smoke(url) {
  async function check(path,pattern,status=200) {
    const r=await fetch(new URL(path,url),{redirect:"error"});
    const body=await r.text();
    assert.equal(r.status,status,path+" "+body.slice(0,100));
    assert.match(body,pattern,path);
    if (/^\/(transfer-news|api\/news)/.test(path)) assert.match(r.headers.get("cache-control"),/no-store/);
    console.log(r.status,path,Buffer.byteLength(body));
    return body;
  }
  for (const p of ["/","/leagues","/about","/matches","/transfer-news"]) await check(p,/<h1/);
  await check("/matches/premier-league",/合成藍隊/);
  await check("/api/matches?competition=premier-league",/合成紅隊/);
  await check("/api/matches?competition=invalid",/unsupported_competition/,400);
  const {articles:[a]}=JSON.parse(await check("/api/news",/Player A/));
  assert.deepEqual(a.sources.map(s=>s.name),["433"]);
  await check("/transfer-news/"+a.id,/Player A/);
  await check("/api/news/"+a.id,/Player A/);
}

if(import.meta.main){
  const app=await site();
  try {await seed(app.db);await smoke(app.url)} finally {await app.close()}
}

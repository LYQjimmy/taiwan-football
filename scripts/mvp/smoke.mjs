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
  try {
    await seed(app.db);
    await smoke(app.url);
    const read=async path=>{
      const response=await fetch(new URL(path,app.url));
      assert.equal(response.status,200);
      assert.match(response.headers.get("cache-control"),/no-store/);
      return response.text();
    };
    const [article]=(await (await fetch(new URL("/api/news",app.url))).json()).articles;
    const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Taipei"}).format(new Date(article.published_at));
    assert.match(await read("/"),/Player A/);
    assert.match(await read("/transfer-news?q=PLAYER&category=transfer&day="+date),/Player A/);
    for(const filter of ["day=2000-01-01","category=personnel","league=unknown","q=unknown"]){
      assert.match(await read("/transfer-news?"+filter),/沒有符合條件的新聞/);
    }
    await app.db.prepare("DELETE FROM pipeline_leases WHERE lease_name='news-grant:433'").run();
    for (const path of ["/","/transfer-news?q=PLAYER"]) assert.doesNotMatch(await read(path),/Player A/);
    console.log("home, search filters and warm withdrawal passed");
  } finally {await app.close()}
}

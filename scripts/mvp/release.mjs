import assert from "node:assert/strict";
import {site,seed,syntheticReads} from "./local.mjs";

for(const flags of [{},{MVP_STAGE:"staging",MVP_NEWS_READ:"433"},{MVP_STAGE:"staging",MVP_MATCHES_READ:"enabled"},syntheticReads]){
  const marker=crypto.randomUUID();
  const app=await site({...flags,NEWS_SIDECAR_TOKEN:marker,MATCHES_SIDECAR_TOKEN:marker});
  const get=(path,init)=>fetch(new URL(path,app.url),{...init,redirect:"error"});
  try {
    await seed(app.db);
    const {article_id}=await app.db.prepare("SELECT article_id FROM news_articles").first();
    const headers={authorization:"Bearer "+marker,"x-news-protocol":"2"};
    assert.equal((await get("/api/internal/news-sidecar/state",{headers})).status,401);
    assert.equal((await get("/api/internal/matches-sidecar/quota/claim",{headers,method:"POST"})).status,401);
    const matches=await get("/api/matches?competition=premier-league");
    assert.equal(matches.status,flags.MVP_MATCHES_READ?200:503);
    assert.equal((await (await get("/api/news")).json()).articles.length,flags.MVP_NEWS_READ?1:0);
    assert.equal((await get("/api/news/"+article_id)).status,flags.MVP_NEWS_READ?200:404);
    await app.db.prepare("DELETE FROM pipeline_leases WHERE lease_name='news-grant:433'").run();
    assert.equal((await get("/api/news/"+article_id)).status,404);
    assert.doesNotMatch(await (await get("/transfer-news/"+article_id)).text(),/Player A/);
    console.log("pass",flags,"ingest blocked, revoked edition hidden");
  } finally { await app.close() }
}

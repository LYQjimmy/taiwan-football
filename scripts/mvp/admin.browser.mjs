import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {chromium} from "../../.test-results/node_modules/playwright-core/index.mjs";
import {site,seed} from "./local.mjs";
import {admin,origin,jwt,grantOperator} from "./admin-fixture.mjs";

test("Chromium submits same-origin review decisions through the private console",async t=>{
  const app=await site(admin);
  t.after(()=>app.close());
  const {db}=app;
  await seed(db);
  await grantOperator(db);
  const browser=await chromium.launch({headless:true,args:["--disable-background-networking"]});
  t.after(()=>browser.close());
  const token=jwt(),posts=[],errors=[];
  // Route interception alone misses browser-generated Fetch Metadata. Translate
  // only our exact loopback origin, leaving missing/null/foreign values intact.
  const gateway=createServer(async (req,res)=>{
    try {
      if (req.headers.host!==local.host || !["/admin","/api/admin"].includes(req.url.split("?")[0]))
        return res.writeHead(404).end();
      const chunks=[];
      for await (const chunk of req) chunks.push(chunk);
      const headers={...req.headers,"cf-access-jwt-assertion":token};
      delete headers.host;
      if (headers.origin===local.origin) headers.origin=origin;
      const response=await app.dispatch(origin+req.url,{method:req.method,headers,
        body:chunks.length?Buffer.concat(chunks):undefined,redirect:"manual"});
      const fields=Object.fromEntries(response.headers);
      assert.match(fields["cache-control"],/no-store/);
      for (const key of ["content-length","content-encoding","transfer-encoding"]) delete fields[key];
      if (req.method==="POST") posts.push([req.url,response.status,req.headers["sec-fetch-site"],req.headers.origin===local.origin]);
      res.writeHead(response.status,fields).end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      errors.push(error.name);
      res.writeHead(500).end();
    }
  });
  gateway.listen(0,"127.0.0.1");
  await once(gateway,"listening");
  t.after(()=>gateway.close());
  const local=new URL("http://127.0.0.1:"+gateway.address().port);
  for (const [width,button,state,status] of [
    [390,"拒絕此版本",/^denied:/,"superseded"],[1280,"核准此版本",/^reviewed:/,"published"],
  ]) {
    await db.batch([db.prepare("UPDATE news_events SET review_state='needs_review'"),
      db.prepare("UPDATE news_articles SET article_status='superseded'")]);
    const page=await browser.newPage({viewport:{width,height:850},serviceWorkers:"block"});
    page.setDefaultTimeout(15000);
    await page.route("**/*",route=>{
      if (new URL(route.request().url()).origin===local.origin) return route.continue();
      errors.push("external request");
      return route.abort();
    });
    await page.goto(local.origin+"/admin");
    for (const label of ["檢查版本",button]) {
      const target=page.getByText(label,{exact:true});
      await target.waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await target.click();
    }
    await page.getByText("無待審事件").waitFor();
    assert.deepEqual(posts.splice(0),[["/api/admin",303,"same-origin",true]]);
    assert.match(await db.prepare("SELECT review_state FROM news_events").first("review_state"),state);
    assert.equal(await db.prepare("SELECT article_status FROM news_articles").first("article_status"),status);
    await page.close();
    assert.deepEqual(errors,[]);
  }
});

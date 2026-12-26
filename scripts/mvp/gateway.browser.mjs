import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:https";
import {once} from "node:events";
import {execFileSync} from "node:child_process";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium} from "../../.test-results/node_modules/playwright-core/index.mjs";
import {createGateway} from "../../config/mvp/gateway/index.mjs";

test("native HTTPS Chromium form: reproduce null Origin; fixed login succeeds without relaxing CSRF", {timeout:90000}, async()=>{
  const tmp=await mkdtemp(join(tmpdir(),"tf-gateway-browser-"));
  let server,browser;
  const fixture="https://tw-football-mvp-staging-gateway.fixture.workers.dev";
  const token="a".repeat(64);
  const now=Date.now();
  const calls=[],posts=[],errors=[];
  let oldPolicy=false, local;
  const env={
    GW_ENABLED:"enabled",GW_ORIGIN:fixture,GW_LOGIN_TOKEN:token,GW_SESSION_KEY:"b".repeat(64),
    GW_ACTIVE_FROM:new Date(now-60000).toISOString(),GW_ACTIVE_UNTIL:new Date(now+3600000).toISOString(),
    LOGIN_LIMIT:{async limit(){return {success:true};}},
    STAGE_SITE:{async fetch(req){
      calls.push({path:new URL(req.url).pathname,hasCookie:req.headers.has("cookie")});
      return new Response("<!doctype html><title>Staging fixture</title><h1>Authenticated fixture</h1>",{headers:{"Content-Type":"text/html; charset=utf-8"}});
    }},
  };
  const gateway=createGateway(()=>now);
  try {
    const key=join(tmp,"key.pem"),cert=join(tmp,"cert.pem");
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore"});
    server=createServer({key:await readFile(key),cert:await readFile(cert)},async(req,res)=>{
      try {
        if(req.headers.host!==local.host||!req.url.startsWith("/")||req.url.startsWith("//"))return res.writeHead(404).end();
        const chunks=[];let size=0;
        for await(const chunk of req){size+=chunk.length;if(size>1024)return res.writeHead(413).end();chunks.push(chunk);}
        const headers={...req.headers,"cf-connecting-ip":"192.0.2.1"};
        delete headers.host;
        delete headers["content-length"];
        // Translate ONLY the exact loopback origin. Preserve null/missing/foreign.
        if(headers.origin===local.origin)headers.origin=fixture;
        const result=await gateway.fetch(new Request(fixture+req.url,{method:req.method,headers,body:chunks.length?Buffer.concat(chunks):undefined,redirect:"manual"}),env);
        const fields=Object.fromEntries(result.headers);
        if(oldPolicy&&req.method==="GET"&&fields["content-type"]?.includes("text/html"))fields["referrer-policy"]="no-referrer";
        for(const name of ["content-length","content-encoding","transfer-encoding"])delete fields[name];
        if(req.method==="POST")posts.push({origin:req.headers.origin,status:result.status,site:req.headers["sec-fetch-site"]});
        res.writeHead(result.status,fields).end(Buffer.from(await result.arrayBuffer()));
      }catch(error){errors.push(error.name);res.writeHead(500).end();}
    });
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    local=new URL("https://127.0.0.1:"+server.address().port);
    browser=await chromium.launch({headless:true,args:["--disable-background-networking"]});
    // Real browser form submission, not page.request.post or synthesized Origin.
    for(const scenario of [{old:true,width:1280,path:"/",initial:401},{old:false,width:390,path:"/",initial:401},{old:false,width:1280,path:"/__gw/login",initial:200}]){
      oldPolicy=scenario.old;
      const context=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:"block",viewport:{width:scenario.width,height:850}});
      try {
        await context.route("**/*",route=>{
          if(new URL(route.request().url()).origin===local.origin)return route.continue();
          errors.push("external request");return route.abort();
        });
        const page=await context.newPage();
        page.setDefaultTimeout(15000);
        const initial=await page.goto(local.origin+scenario.path);
        assert.equal(initial.status(),scenario.initial);
        assert.equal(initial.headers()["referrer-policy"],scenario.old?"no-referrer":"same-origin");
        await page.getByLabel("測試憑證").fill(token);
        const button=page.getByRole("button",{name:"登入",exact:true});
        if(scenario.old){
          // Chromium may render its own error page for a bodyless 404. The
          // HTTPS server records the real POST even when navigation fails.
          await button.click({noWaitAfter:true});
          for(let i=0;posts.length===0&&i<100;i++)await new Promise(r=>setTimeout(r,50));
        }else{
          const [post]=await Promise.all([
            page.waitForResponse(r=>new URL(r.url()).pathname==="/__gw/login"&&r.request().method()==="POST"),
            button.click(),
          ]);
          assert.equal(post.status(),303);
        }
        assert.deepEqual(posts.splice(0),[{origin:scenario.old?"null":local.origin,status:scenario.old?404:303,site:"same-origin"}]);
        if(scenario.old){
          assert.equal(calls.length,0);
          assert.equal((await context.cookies()).length,0);
        }else{
          await page.getByRole("heading",{name:"Authenticated fixture"}).waitFor();
          assert.equal(new URL(page.url()).pathname,"/");
          const cookie=(await context.cookies()).find(c=>c.name==="__Host-tf_stage");
          assert.ok(cookie);assert.equal(cookie.secure,true);assert.equal(cookie.httpOnly,true);assert.equal(cookie.sameSite,"Strict");
          assert.deepEqual(calls.splice(0),[{path:"/",hasCookie:false}]);
          assert.equal((await context.request.get(local.origin+"/admin",{maxRedirects:0})).status(),404);
          assert.equal(calls.length,0);
        }
      } finally {await context.close();}
    }
    assert.deepEqual(errors,[]);
  } finally {
    if(browser)await browser.close();
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await rm(tmp,{recursive:true,force:true});
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createGateway} from "../../config/mvp/gateway/index.mjs";
const origin="https://tw-football-mvp-staging-gateway.fixture.workers.dev";
const time=Date.UTC(2026,11,26,12);
const token="a".repeat(64), key="b".repeat(64);
const loginPath="/__gw/login";
function fixture(){
  let now=time;const calls=[],limits=[];
  const env={
    GW_ENABLED:"enabled",GW_ORIGIN:origin,GW_LOGIN_TOKEN:token,GW_SESSION_KEY:key,
    GW_ACTIVE_FROM:new Date(time-60000).toISOString(),GW_ACTIVE_UNTIL:new Date(time+3600000).toISOString(),
    LOGIN_LIMIT:{async limit({key}){limits.push(key);return {success:true};}},
    STAGE_SITE:{async fetch(req){calls.push(req);return new Response("staging",{headers:{"Set-Cookie":"upstream=bad","Cache-Control":"public","Content-Security-Policy":"img-src 'self'"}});}},
  };
  const gateway=createGateway(()=>now);
  const request=(path="/",options={})=>gateway.fetch(new Request(origin+path,options),env);
  const login=async (value=token,headers={})=>request(loginPath,{method:"POST",headers:{
    origin,"content-type":"application/x-www-form-urlencoded","cf-connecting-ip":"192.0.2.1",...headers},
    body:new URLSearchParams({token:value})});
  const session=async()=>{const r=await login();assert.equal(r.status,303);return r.headers.get("set-cookie").split(";")[0];};
  return {env,calls,limits,request,login,session,gateway,advance:n=>{now+=n;}};
}
test("checked-in configuration is dark and only binds the staging named entry",async()=>{
  const c=JSON.parse(await readFile(new URL("../../config/mvp/gateway/wrangler.json",import.meta.url)));
  assert.equal(c.name,"tw-football-mvp-staging-gateway");
  assert.equal(c.account_id,"62de04a2ef811663c77861fddfd535b0");
  assert.equal(c.workers_dev,false);assert.equal(c.preview_urls,false);
  assert.deepEqual(c.routes,[]);assert.deepEqual(c.triggers.crons,[]);
  assert.deepEqual(c.vars,{GW_ENABLED:"disabled"});
  assert.deepEqual(c.services,[{binding:"STAGE_SITE",service:"tw-football-mvp-staging",entrypoint:"PrivateStaging"}]);
  assert.deepEqual(c.ratelimits,[{name:"LOGIN_LIMIT",namespace_id:"731009",simple:{limit:8,period:60}}]);
  assert.equal(c.observability.enabled,false);assert.equal(c.d1_databases,undefined);
});
test("anonymous GET and HEAD never reach site",async()=>{
  const f=fixture();
  for(const path of ["/","/matches","/search?q=Arsenal","/_next/static/a.js","/api/search"]){
    const r=await f.request(path);assert.equal(r.status,401);assert.match(r.headers.get("cache-control"),/no-store/);
    assert.doesNotMatch(await r.text(),/staging<|a{64}/);
  }
  assert.equal((await f.request("/",{method:"HEAD"})).status,401);
  assert.equal(f.calls.length,0);
});
test("login uses secure cookie and fixed redirect; token never travels to site",async()=>{
  const f=fixture();const r=await f.login();assert.equal(r.status,303);
  assert.equal(r.headers.get("location"),"/");const c=r.headers.get("set-cookie");
  for(const attr of ["__Host-tf_stage=","Path=/","Secure","HttpOnly","SameSite=Strict","Max-Age=900"])assert.ok(c.includes(attr));
  assert.ok(!c.includes(token));assert.deepEqual(f.limits,["login:ip:192.0.2.1","login:all"]);assert.equal(f.calls.length,0);
});
test("authenticated navigation forwards only safe headers; response not cached or setting cookies",async()=>{
  const f=fixture();const cookie=await f.session();
  const r=await f.request("/search?q=Arsenal",{headers:{cookie,authorization:"Bearer bad","cf-access-jwt-assertion":"fake","x-forwarded-host":"evil","x-http-method-override":"POST",accept:"text/html",rsc:"1"}});
  assert.equal(r.status,200);assert.equal(await r.text(),"staging");assert.equal(f.calls.length,1);
  const req=f.calls[0];assert.equal(req.url,origin+"/search?q=Arsenal");assert.deepEqual([...req.headers.keys()],["accept","rsc"]);
  assert.equal(r.headers.get("set-cookie"),null);assert.equal(r.headers.get("cache-control"),"private, no-store");
  assert.equal(r.headers.get("content-security-policy"),"img-src 'self'");assert.match(r.headers.get("x-robots-tag"),/noindex/);
});
test("forged, duplicate and expired cookies never reach site",async()=>{
  const f=fixture();const cookie=await f.session();
  const fake=cookie.slice(0,-5)+(cookie.endsWith("AAAAA")?"BBBBB":"AAAAA");
  for(const c of [fake,cookie+"; "+cookie,"__Host-tf_stage=garbage"])assert.equal((await f.request("/",{headers:{cookie:c}})).status,401);
  f.advance(900001);assert.equal((await f.request("/",{headers:{cookie}})).status,401);
  assert.equal(f.calls.length,0);
});
test("rotating either secret invalidates existing sessions",async()=>{
  for(const field of ["GW_LOGIN_TOKEN","GW_SESSION_KEY"]){
    const f=fixture();const cookie=await f.session();f.env[field]="c".repeat(64);
    assert.equal((await f.request("/",{headers:{cookie}})).status,401);assert.equal(f.calls.length,0);
  }
});
test("disabled, missing binding, weak key, mismatched origin and expired configurations deny all",async()=>{
  for(const changes of [{GW_ENABLED:"disabled"},{GW_SESSION_KEY:"short"},{GW_SESSION_KEY:token},{LOGIN_LIMIT:undefined},{STAGE_SITE:undefined},{GW_ORIGIN:"https://other.example"},{GW_ACTIVE_UNTIL:new Date(time).toISOString()},{GW_ACTIVE_FROM:new Date(time+1).toISOString()},{GW_ACTIVE_UNTIL:new Date(time+2*86400000).toISOString()}]){
    const f=fixture();Object.assign(f.env,changes);assert.equal((await f.request(loginPath)).status,404);
    assert.equal(f.calls.length,0);
  }
});
test("wrong host and HTTP cannot authenticate",async()=>{
  const f=fixture();
  for(const url of ["https://evil.example/","http://tw-football-mvp-staging-gateway.fixture.workers.dev/"])assert.equal((await f.gateway.fetch(new Request(url),f.env)).status,404);
});
test("CSRF, wrong credential, missing edge IP and rate limit refuse login",async()=>{
  const f=fixture();
  assert.equal((await f.login(token,{origin:"https://evil.example"})).status,404);
  assert.equal((await f.login(token,{"sec-fetch-site":"cross-site"})).status,404);
  assert.equal((await f.login("c".repeat(64))).status,401);
  assert.equal((await f.login(token,{"cf-connecting-ip":""})).status,404);
  f.env.LOGIN_LIMIT.limit=async()=>({success:false});assert.equal((await f.login()).status,429);
  f.env.LOGIN_LIMIT.limit=async()=>{throw Error("unavailable");};assert.equal((await f.login()).status,503);
  assert.equal(f.calls.length,0);
});
test("oversized, duplicate, wrong type and query login credentials are rejected",async()=>{
  const f=fixture();const headers={origin,"content-type":"application/x-www-form-urlencoded","cf-connecting-ip":"192.0.2.1"};
  for(const body of ["token="+token+"&token="+token,"token="+"a".repeat(600),"x="+token]){
    assert.equal((await f.request(loginPath,{method:"POST",headers,body})).status,401);
  }
  assert.equal((await f.login(token,{"content-type":"application/json"})).status,401);
  assert.equal((await f.request(loginPath+"?token="+token)).status,404);
  assert.equal(f.calls.length,0);
});
test("all protected routes and mutations refused even with valid session",async()=>{
  const f=fixture();const cookie=await f.session();
  for(const p of ["/admin","/admin.rsc","/ADMIN","/api/admin","/api/admin.rsc","/api/internal/news-433","/api/%69nternal/x","/api%2Finternal/x","/api%252finternal/x","/api/internal;foo","/_vinext/image","/sitemap.xml","/__gw/other","//admin"]){
    assert.equal((await f.request(p,{headers:{cookie}})).status,404,p);
  }
  for(const method of ["POST","PUT","DELETE","PATCH","OPTIONS"]){
    assert.equal((await f.request("/matches",{method,headers:{cookie}})).status,404);
  }
  assert.equal(f.calls.length,0);
});
test("logout clears cookie and rejects cross-origin POST",async()=>{
  const f=fixture();assert.equal((await f.request("/__gw/logout",{method:"POST",headers:{origin:"https://evil.example"}})).status,404);
  const r=await f.request("/__gw/logout",{method:"POST",headers:{origin}});
  assert.equal(r.status,303);assert.match(r.headers.get("set-cookie"),/Max-Age=0/);assert.equal(r.headers.get("location"),loginPath);
});
test("upstream redirects or failures are not followed or leaked",async()=>{
  const f=fixture();const cookie=await f.session();
  f.env.STAGE_SITE.fetch=async()=>Response.redirect("https://evil.example/");
  assert.equal((await f.request("/",{headers:{cookie}})).status,502);
  f.env.STAGE_SITE.fetch=async()=>{throw Error("secret");};
  const r=await f.request("/",{headers:{cookie}});assert.equal(r.status,503);assert.equal(await r.text(),"");
});
test("session cannot outlive operating window",async()=>{
  const f=fixture();f.env.GW_ACTIVE_UNTIL=new Date(time+60000).toISOString();
  const r=await f.login();assert.match(r.headers.get("set-cookie"),/Max-Age=60/);
  const cookie=r.headers.get("set-cookie").split(";")[0];f.advance(60001);
  assert.equal((await f.request("/",{headers:{cookie}})).status,404);assert.equal(f.calls.length,0);
});

test("credential forms preserve native same-origin POST, never allow null Origin",async()=>{
  const f=fixture();
  for(const path of ["/","/__gw/login","/matches"]){
    const response=await f.request(path);
    assert.equal(response.headers.get("referrer-policy"),"same-origin");
    assert.equal(response.headers.get("content-security-policy"),"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  }
  assert.equal((await f.login(token,{origin:"null"})).status,404);
  assert.equal((await f.request("/__gw/logout",{method:"POST",headers:{origin:"null"}})).status,404);
  assert.deepEqual(f.limits,[]);
  const cookie=await f.session();
  assert.equal((await f.request("/",{headers:{cookie}})).headers.get("referrer-policy"),"no-referrer");
});

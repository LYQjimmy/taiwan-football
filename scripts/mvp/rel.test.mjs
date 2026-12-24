import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync, sign} from "node:crypto";
import {site, seed, migrate, localService} from "./local.mjs";

const origin="https://ops.invalid";
const subject="synthetic-operator";
const issuer="https://fixture.cloudflareaccess.com";
const audience="a".repeat(64);
const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const kid="test-only";
const admin={
  MVP_STAGE:"production",REL_ADMIN_ORIGIN:origin,REL_ADMIN_ISSUER:issuer,REL_ADMIN_AUD:audience,
  REL_ADMIN_SUBJECTS:subject,REL_ADMIN_JWKS:JSON.stringify({keys:[
    {...publicKey.export({format:"jwk"}),kid,alg:"RS256"}]}),
};
function jwt(changes={}) {
  const now=Math.floor(Date.now()/1000);
  const message=[{alg:"RS256",typ:"JWT",kid},{iss:issuer,aud:[audience],sub:subject,type:"app",
    email:"admin@example.invalid",identity_nonce:"test",iat:now,nbf:now,exp:now+600,...changes}]
    .map(x=>Buffer.from(JSON.stringify(x)).toString("base64url")).join(".");
  return message+"."+sign("RSA-SHA256",Buffer.from(message),privateKey).toString("base64url");
}
const check=(response,status)=>{
  assert.equal(response.status,status);
  assert.match(response.headers.get("cache-control")??"",/private, no-store/);
  assert.match(response.headers.get("x-robots-tag")??"",/noindex/);
};
test("Access signature + exact operator + revocable grant protect console, RSC and moderation",async t=>{
  const app=await site(admin);
  t.after(()=>app.close());
  const {db,dispatch}=app;
  await seed(db);
  const proof={"Cf-Access-Jwt-Assertion":jwt()};
  const get=(path,headers=proof,host=origin)=>dispatch(host+path,{headers});
  const post=(fields,from=origin)=>dispatch(origin+"/api/admin",{method:"POST",headers:{
    ...proof,origin:from,"sec-fetch-site":"same-origin","content-type":"application/x-www-form-urlencoded"
  },body:new URLSearchParams(fields).toString(),redirect:"manual"});
  check(await get("/admin"),404);
  const grant="rel-admin:"+subject;
  const marker="private-grant-".repeat(4);
  await db.prepare("INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,?,'now','2099-01-01T00:00:00.000Z')").bind(grant,marker).run();
  check(await get("/admin",{"Cf-Access-Authenticated-User-Email":"admin@example.invalid","x-user-id":subject}),404);
  check(await get("/api/admin",proof,"https://public.invalid"),404);
  for(const token of [jwt()+"abc",jwt({sub:"unknown-admin"}),jwt({aud:["other"]}),jwt({iss:"https://wrong.invalid"}),
    jwt({exp:1}),jwt({type:"service"}),jwt({identity_nonce:null})]) {
    check(await get("/api/admin",{"Cf-Access-Jwt-Assertion":token}),404);
  }
  check(await get("/admin.rsc"),404);
  check(await get("/admin",{...proof,RSC:"1"}),404);
  const home=await get("/admin");
  check(home,200);
  const html=await home.text();
  assert.match(html,/API-Football/);
  assert.ok(!html.includes(marker) && !html.includes(subject) && !html.includes(proof["Cf-Access-Jwt-Assertion"]));
  await db.batch([db.prepare("UPDATE news_events SET review_state='needs_review'"),
    db.prepare("UPDATE news_articles SET article_status='superseded'")]);
  const list=await get("/api/admin");
  check(list,200);
  const data=await list.json();
  assert.doesNotMatch(JSON.stringify(data),/owner_token|caption_raw|private-grant|access_token/i);
  const eventId=data.queue.events[0].event_id;
  const detail=await get("/api/admin?event="+encodeURIComponent(eventId));
  check(detail,200);
  const {version,canApprove}=await detail.json();
  assert.equal(canApprove,true);
  const approve={action:"approve",eventId,version};
  check(await post(approve,"https://elsewhere.invalid"),403);
  check(await post({...approve,version:"stale"}),409);
  check(await post(approve),303);
  check(await post(approve),409);
  const withdrawal={action:"withdraw",observationId:data.posts[0].current_observation_id};
  await db.prepare("DELETE FROM pipeline_leases WHERE lease_name=?").bind(grant).run();
  check(await post(withdrawal),404);
  assert.equal(await db.prepare("SELECT unavailable_at FROM raw_posts").first("unavailable_at"),null);
  assert.equal(await db.prepare("SELECT 1 FROM pipeline_leases WHERE lease_name='news-admin'").first(),null);
});

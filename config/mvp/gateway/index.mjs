// Single-operator, temporary staging gateway. No external fetch or DB access.
const LOGIN = "/__gw/login";
const LOGOUT = "/__gw/logout";
const COOKIE = "__Host-tf_stage";
const TTL = 15 * 60;
const MAX_WINDOW = 24 * 60 * 60 * 1000;
const HEX = /^[a-f0-9]{64}$/;
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", {fatal:true});
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
const unb64 = value => Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")), c=>c.charCodeAt(0));
const security = {
  "Cache-Control":"private, no-store", "X-Robots-Tag":"noindex, nofollow, noarchive",
  "Referrer-Policy":"no-referrer", "X-Content-Type-Options":"nosniff", "X-Frame-Options":"DENY",
  "Content-Security-Policy":"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};
function reply(body, status=404, extra={}) {
  return new Response(body,{status,headers:{...security,...extra}});
}
function configuration(env,now) {
  if (env.GW_ENABLED!=="enabled" || !HEX.test(env.GW_LOGIN_TOKEN??"") ||
      !HEX.test(env.GW_SESSION_KEY??"") || env.GW_LOGIN_TOKEN===env.GW_SESSION_KEY ||
      !env.STAGE_SITE?.fetch || !env.LOGIN_LIMIT?.limit) return null;
  const origin=env.GW_ORIGIN;
  if (typeof origin!=="string" || !/^https:\/\/tw-football-mvp-staging-gateway\.[a-z0-9-]+\.workers\.dev$/.test(origin)) return null;
  const start=Date.parse(env.GW_ACTIVE_FROM), end=Date.parse(env.GW_ACTIVE_UNTIL);
  if (!Number.isFinite(start)||!Number.isFinite(end)||start>now||end<=now||end-start>MAX_WINDOW) return null;
  return {origin,end};
}
async function hmacKey(env) {
  const bytes=await crypto.subtle.digest("SHA-256",enc.encode("tf-stage-gw-v1:"+env.GW_SESSION_KEY+":"+env.GW_LOGIN_TOKEN));
  return crypto.subtle.importKey("raw",bytes,{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
}
async function mac(key,text) {return crypto.subtle.sign("HMAC",key,enc.encode(text));}
async function isCredential(key,provided,expected) {
  if (!HEX.test(provided)) return false;
  return crypto.subtle.verify("HMAC",key,await mac(key,"login:"+expected),enc.encode("login:"+provided));
}
async function session(key,origin,now,end) {
  const iat=Math.floor(now/1000), exp=Math.min(iat+TTL,Math.floor(end/1000));
  const value="v1."+iat+"."+exp+"."+b64(crypto.getRandomValues(new Uint8Array(16)));
  return value+"."+b64(await mac(key,origin+"\n"+value));
}
async function validSession(request,key,origin,now,end) {
  const cookie=request.headers.get("cookie")??"";
  if(cookie.length>8192) return false;
  const matches=cookie.split(";").map(c=>c.trim()).filter(c=>c.startsWith(COOKIE+"="));
  if(matches.length!==1) return false;
  const value=matches[0].slice(COOKIE.length+1);
  const m=/^(v1\.(\d{10})\.(\d{10})\.[A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if(!m) return false;
  const iat=Number(m[2]),exp=Number(m[3]),t=Math.floor(now/1000);
  if(iat>t||exp<=t||exp<=iat||exp-iat>TTL||exp>Math.floor(end/1000)) return false;
  const signature=unb64(m[4]);
  if(b64(signature)!==m[4]) return false;
  return crypto.subtle.verify("HMAC",key,signature,enc.encode(origin+"\n"+m[1]));
}
function cookie(value,age) {
  return COOKIE+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+age;
}
function form(status=401) {
  // no-referrer makes native Chromium POST forms send Origin: null.
  // Allow same-origin referrers only on the credential form; never relax CSRF.
  return reply('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>台灣足球人｜測試登入</title><main><h1>台灣足球人｜測試登入</h1><form method="post" action="'+LOGIN+'"><label>測試憑證 <input type="password" name="token" required autocomplete="off" maxlength="64"></label><button type="submit">登入</button></form></main></html>',status,{"Content-Type":"text/html; charset=utf-8","Referrer-Policy":"same-origin"});
}
async function readToken(request) {
  if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/x-www-form-urlencoded"||!request.body) return null;
  const size=request.headers.get("content-length");
  if(size!==null&&(!/^\d+$/.test(size)||Number(size)>512)) return null;
  const reader=request.body.getReader();const chunks=[];let count=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      count+=value.byteLength;
      if(count>512){await reader.cancel();return null;}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const buf=new Uint8Array(count);let offset=0;
  for(const chunk of chunks){buf.set(chunk,offset);offset+=chunk.byteLength;}
  const params=new URLSearchParams(dec.decode(buf));
  return [...params.keys()].length===1&&params.has("token")?params.get("token"):null;
}
function safePath(path) {
  if (/%(?:2f|5c|25)/i.test(path)) return null;
  const decoded=decodeURIComponent(path);
  if(!decoded.startsWith("/")||decoded.includes("//")||/[\\%\x00-\x20\x7f]/.test(decoded)||decoded.split("/").some(p=>p==="."||p==="..")) return null;
  return decoded;
}
function locked(path) {
  // Also deny RSC and case variants; never grant admin rights via this gateway.
  return /^\/(?:admin|api\/admin|api\/internal|_vinext\/image|__gw)(?:[/.;]|$)/i.test(path)||path.toLowerCase()==="/sitemap.xml";
}
function sameOrigin(request,origin) {
  return request.headers.get("origin")===origin && !["cross-site","none"].includes(request.headers.get("sec-fetch-site"));
}
export function createGateway(clock=Date.now) {
  return {async fetch(request,env) {
    try {
      const now=clock(), config=configuration(env,now);
      if(!config) return reply(null);
      const url=new URL(request.url);
      if(url.origin!==config.origin||url.username||url.password) return reply(null);
      const path=safePath(url.pathname);
      if(!path) return reply(null);
      if(path===LOGIN&&url.pathname===LOGIN) {
        if(url.search) return reply(null);
        if(request.method==="GET") return form(200);
        if(request.method!=="POST"||!sameOrigin(request,config.origin)) return reply(null);
        // One shared counter per edge location and another per Cloudflare-provided IP.
        // Approximate, not a global strict quota. Fail closed on binding error.
        const ip=request.headers.get("cf-connecting-ip");
        if(!ip||ip.length>64||!/^[0-9a-f:.]+$/i.test(ip))return reply(null);
        const limited=await env.LOGIN_LIMIT.limit({key:"login:ip:"+ip});
        if(limited?.success!==true) return reply(null,429,{"Retry-After":"60"});
        const global=await env.LOGIN_LIMIT.limit({key:"login:all"});
        if(global?.success!==true) return reply(null,429,{"Retry-After":"60"});
        const token=await readToken(request);
        const key=await hmacKey(env);
        if(!token||!await isCredential(key,token,env.GW_LOGIN_TOKEN)) return form();
        const value=await session(key,config.origin,now,config.end);
        const age=Math.min(TTL,Math.floor(config.end/1000)-Math.floor(now/1000));
        return reply(null,303,{"Location":"/","Set-Cookie":cookie(value,age)});
      }
      if(path===LOGOUT&&url.pathname===LOGOUT) {
        if(request.method!=="POST"||url.search||!sameOrigin(request,config.origin)) return reply(null);
        return reply(null,303,{"Location":LOGIN,"Set-Cookie":cookie("",0)});
      }
      if(locked(path)||!["GET","HEAD"].includes(request.method)) return reply(null);
      if(!await validSession(request,await hmacKey(env),config.origin,now,config.end))
        return request.method==="HEAD"?reply(null,401):form();
      // Preserve only headers used for read-only HTML/RSC negotiation. Strip all
      // auth, Cookie, host, forwarding, method overrides and Access headers.
      const headers=new Headers();
      for(const name of ["accept","accept-language","rsc","next-router-state-tree","next-router-prefetch","next-router-segment-prefetch"]) {
        const value=request.headers.get(name);
        if(value!==null&&value.length<=8192)headers.set(name,value);
      }
      const upstream=await env.STAGE_SITE.fetch(new Request(url.href,{method:request.method,headers,redirect:"manual"}));
      if(upstream.status>=300&&upstream.status<400) return reply(null,502);
      const out=new Headers(upstream.headers);
      out.delete("set-cookie");out.delete("location");out.delete("refresh");
      for(const [name,value] of Object.entries(security)) {
        if(name!=="Content-Security-Policy"||!out.has(name)) out.set(name,value);
      }
      return new Response(upstream.body,{status:upstream.status,headers:out});
    } catch {return reply(null,503);}
  }};
}
export default createGateway();

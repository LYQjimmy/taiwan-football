import "server-only";
import {acquireAdmin, stillAdmin, type AdminEnv} from "./identity.server";
import {moderate, reviewQueue, inspectEdition} from "../news/review.server";
import {revokeSource} from "../news/observations.server";
import {reviewTarget} from "../news/pipeline.server";
import {liveExpiry, observationGrant} from "../news/observation-sql";
import type {Lease} from "../news/write-fence.server";
import {getQuotaDashboard} from "../matches/quota-dashboard.server";
import {diagnoseSyncRuns} from "../matches/diagnostics.server";
import {modelStatus} from "../news/schedule.server";
import {matchGrant} from "../mvp-release";

const headers = {
  "Cache-Control":"private, no-store",
  "X-Robots-Tag":"noindex, nofollow, noarchive",
  "X-Content-Type-Options":"nosniff",
  // no-referrer makes Chromium send Origin: null on same-origin form POSTs.
  "Referrer-Policy":"same-origin",
  "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const deny = (status=404) => new Response(null,{status,headers});
const escape = (v:unknown) => String(v ?? "未知").replaceAll("&","&amp;").replaceAll("<","&lt;")
  .replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
const stamp = (v:unknown) => typeof v==="string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : "未知";

async function edition(db:D1Database, auth:Lease, id:string) {
  const target = await inspectEdition(db,auth,id);
  const {row,version} = await reviewTarget(db,id);
  if (version !== target.version || row.review_state !== "needs_review") throw Error("control_denied");
  const links = await db.prepare(`SELECT DISTINCT p.source_post_id,p.current_observation_id,
    x.source_role IN ('contradicting','needs_review') AND s.assertion_status NOT IN
    ('retracted','superseded','contradicted') AS disputed
    FROM event_sources x JOIN raw_posts p USING(raw_post_id)
    JOIN source_assertions s ON x.assertion_id=s.assertion_id
    WHERE x.event_id=? AND p.source='433' AND p.unavailable_at IS NULL
    AND s.observation_id=p.current_observation_id AND ${observationGrant}`)
    .bind(id).all<{source_post_id:string;current_observation_id:string;disputed:number}>();
  if (!links.results?.length) throw Error("control_denied");
  const verified = await db.prepare(`SELECT count(*) AS n FROM article_evidence ae
    JOIN source_assertions s USING(assertion_id) JOIN raw_posts p ON p.raw_post_id=s.raw_post_id
    WHERE ae.article_revision_id=? AND p.source='433' AND s.source='433'
    AND p.unavailable_at IS NULL AND s.observation_id=p.current_observation_id AND ${observationGrant}`)
    .bind(target.revision).first<number>("n");
  const readable = !!verified && verified === JSON.parse(row.used_assertion_ids_json).length;
  return {id,version,links:links.results,title:readable?row.title:null,summary:readable?row.summary:null,
    canApprove:readable && !links.results.some(link=>link.disputed)};
}

const advice:Record<string,string> = {
  provider_auth:"檢查來源憑證", provider_permission:"檢查資料權限", quota_rate_limited:"等待限流解除",
  provider_network:"檢查連線",provider_timeout:"檢查服務逾時",provider_5xx:"等待上游恢復",
  quota_provider_exhausted:"等待日額重置",provider_invalid_response:"核對資料格式",
};

async function snapshot(env:AdminEnv, auth:Lease) {
  const db=env.DB;
  const [model,queue,quota,runs,health,posts] = await Promise.all([
    modelStatus(env),
    reviewQueue(db,auth),getQuotaDashboard({database:db}),diagnoseSyncRuns({database:db,limit:1}),
    db.prepare(`SELECT (SELECT acquired_at FROM pipeline_leases WHERE lease_name='news-grant:433') issued,
      (SELECT last_attempt_at FROM source_health WHERE source='433') attempted,
      (SELECT last_success_at FROM source_health WHERE source='433') succeeded,
      (SELECT consecutive_failures FROM source_health WHERE source='433') failures,
      (SELECT last_error_class FROM pipeline_health WHERE pipeline_name='rel-433') last_result,
      (SELECT last_attempt_at FROM pipeline_health WHERE pipeline_name='rel-433') cycle,
      (SELECT count(*) FROM pipeline_leases WHERE lease_name IN
        ('news-grant:433','news-access:433','news-model:433') AND ${liveExpiry()} AND owner_token=
        (SELECT owner_token FROM pipeline_leases WHERE lease_name='news-grant:433')) permissions`).first(),
    db.prepare(`SELECT p.source_post_id,p.current_observation_id,p.source_published_at
      FROM raw_posts p WHERE p.source='433' AND p.unavailable_at IS NULL AND ${observationGrant}
      ORDER BY p.source_published_at DESC LIMIT 50`).all(),
  ]);
  const provider=quota.providers.find(p=>p.provider==="api_football");
  const run=runs.recorded[0];
  const result=String(health?.last_result);
  const stats = {
    "433 排程設定":model.paused?"已暫停，需人工排查":model.configured?"已設定，派送時驗權":"停用或設定不完整",
    "Gemini 日上限（太平洋時間）":model.limit,"已保留請求":model.used,
    "433 授權":health?.permissions===3?"來源、存取、模型授權有效":"未授權或不完整",
    "Meta 最近嘗試":stamp(health?.attempted),"Meta 最近成功":stamp(health?.succeeded),
    "Meta 連續失敗":health?.failures ?? null,
    "433 最近執行":stamp(health?.cycle),
    "433 結果":!health?.cycle?"未知":health.last_result===null?"完成":
      ["meta_failure","model_budget","model_retry","review_required","cycle_failed","interrupted","running","model_quota","model_permission"].includes(result)?result:"未知",
    "比賽同步授權":matchGrant(env)?"已設定有效期限":"停用或過期",
    "API-Football 日額":provider?.limitTotal??null,"已使用":provider?.used??null,
    "預留":provider?.reserved??null,"帳本餘額（未扣安全緩衝）":provider?.availableLedger??null,
    "日界":quota.quotaDay+" · 次日 00:00 UTC",
    "額度警示":!provider || provider.availableLedger===null?"未知":provider.overcommitted ||
      provider.counterMismatch || provider.availableLedger<=0?"停止同步，核對用量":"派送前仍須通過配額檢查",
    "最近賽程同步":stamp(run?.completedAt),"同步結果":run?.status??"未知",
    "故障處理":run?.reason && Object.hasOwn(advice,run.reason)?advice[run.reason]:run?.status==="succeeded"?"無需處理":"未知",
    "未記錄的寫入異常":runs.evidenceOnly.length,
  };
  return {stats,issued:health?.issued,queue,posts:posts.results ?? []};
}

const link = (id:unknown) => "/admin?event="+encodeURIComponent(String(id));
function form(label:string,fields:Record<string,unknown>) {
  return `<form action="/api/admin" method="post">${Object.entries(fields).map(([k,v])=>
    `<input type="hidden" name="${k}" value="${escape(v)}">`).join("")}<button>${label}</button></form>`;
}
function withdraw(id:unknown) {
  return `<details><summary>撤回來源貼文</summary>所有引用這筆觀測的版本都將停止公開。
    ${form("確認撤回",{action:"withdraw",observationId:id})}</details>`;
}
function dashboard({stats,issued,queue,posts}:Awaited<ReturnType<typeof snapshot>>) {
  return `<section>${Object.entries(stats).map(([k,v])=>`<article>${k}<b>${escape(v)}</b></article>`).join("")}</section>
  ${issued?`<details><summary>撤銷 433 整體來源授權</summary>
    <p>停止擷取及模型處理，所有相關文章下架。重新授權需由管理系統外的權責人處理。</p>
    ${form("確認撤銷整個 433 來源",{action:"revoke433",issued})}</details>`:""}
  <h2>待審事件 · 433</h2>${(queue.events ?? []).map(e=>`<article>${escape(stamp(e.updated_at))}
    ${e.conflict?" · 有矛盾紀錄":""} ${e.has_edition?`<a href="${link(e.event_id)}">檢查版本</a>`:"尚無可核准版本"}</article>`).join("")||"無待審事件"}
  <h2>待審與重試工作</h2>${(queue.runs ?? []).map(r=>`<article>433 · ${escape(r.source_post_id)} · ${escape(r.status)} · ${escape(r.reason)}
    ${!r.authorized?"授權失效":r.reason==="schema_invalid" && r.status==="needs_review"?
    form("申請重新排隊",{action:"requeue",runId:r.run_id,observationId:r.current_observation_id,updatedAt:r.updated_at}):""}</article>`).join("")||"無待處理工作"}
  <h2>最近有效來源貼文</h2>${posts.map(p=>`<article>433 · ${escape(p.source_post_id)} · ${stamp(p.source_published_at)}
    ${withdraw(p.current_observation_id)}</article>`).join("")||"無有效貼文"}`;
}
function detail(item:Awaited<ReturnType<typeof edition>>) {
  const {id:eventId,version}=item;
  return `<a href="/admin">← 營運首頁</a><h2>版本審核</h2><article><b>${escape(item.title)}</b>
    <p>${escape(item.summary)}</p>${item.canApprove?form("核准此版本",{action:"approve",eventId,version}):"證據失效或爭議未解，禁止核准。"}
    ${form("拒絕此版本",{action:"deny",eventId,version})}</article>
    <h2>來源追溯</h2>${item.links.map(p=>`<article>433 · ${escape(p.source_post_id)} ${p.disputed?"待釐清":""}
      ${withdraw(p.current_observation_id)}</article>`).join("")}`;
}
function page(content:string) {
  return new Response(`<!doctype html><html lang="zh-Hant-TW"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <title>台灣足球人｜營運管理</title><style>
  body{background:#f5f4ef;color:#13231d;font:16px/1.65 system-ui;margin:3rem auto;padding:0 5%;max-width:1100px}
  h1,h2{line-height:1.3}h2{margin-top:2rem}section{display:grid;gap:.75rem;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr))}
  article{background:white;padding:1rem;border-top:3px solid #23684f;overflow-wrap:anywhere;margin:.25rem 0}
  b{display:block;font-size:1.13rem}a,summary{color:#16583e;cursor:pointer}form{display:inline-block}
  button{cursor:pointer;background:#15583f;color:white;padding:.75rem 1rem;border:0;font:inherit;margin:.5rem}
  </style><main><h1>台灣足球人｜營運管理</h1><p>僅供授權人員使用。時間以 UTC 顯示，各清單最多 50 筆。</p>${content}</main></html>`,
    {headers:{...headers,"Content-Type":"text/html; charset=utf-8"}});
}

async function submit(request:Request,db:D1Database,auth:Lease) {
  if (request.headers.get("origin") !== new URL(request.url).origin ||
      request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("content-type") !== "application/x-www-form-urlencoded" ||
      !/^[1-9]\d{0,3}$/.test(request.headers.get("content-length")??"") ||
      Number(request.headers.get("content-length"))>2048) return deny(403);
  const data=new URLSearchParams(await request.text());
  const field=(name:string)=>{
    const value=data.get(name);
    if (!value || value.length>150 || data.getAll(name).length!==1) throw Error("control_denied");
    return value;
  };
  const action=field("action");
  let done;
  if (action==="revoke433") {
    const grant=await db.prepare("SELECT owner_token FROM pipeline_leases WHERE lease_name='news-grant:433' AND acquired_at=?")
      .bind(field("issued")).first<string>("owner_token");
    if (!grant) return deny(409);
    await revokeSource(db,"433",grant,crypto.randomUUID(),auth);
    done=true;
  } else if (action==="withdraw") done=await moderate(db,auth,{action,observationId:field("observationId")});
  else if (action==="requeue") done=await moderate(db,auth,{action,observationId:field("observationId"),runId:field("runId"),updatedAt:field("updatedAt")});
  else if (action==="approve" || action==="deny") {
    const eventId=field("eventId"),version=field("version");
    const current=await edition(db,auth,eventId);
    if (current.version!==version || (action==="approve" && !current.canApprove)) return deny(409);
    done=await moderate(db,auth,{action,eventId,version});
  } else return deny(400);
  return done?new Response(null,{status:303,headers:{...headers,Location:"/admin"}}):deny(409);
}

export async function adminRequest(request:Request,env:AdminEnv) {
  const url=new URL(request.url);
  if (!["/admin","/api/admin"].includes(url.pathname) || request.headers.has("rsc") ||
      !["GET","POST"].includes(request.method) || (request.method==="POST" && url.pathname!=="/api/admin")) return deny();
  try {
    const auth=await acquireAdmin(request,env);
    if (!auth) return deny();
    try {
      if (request.method==="POST") return await submit(request,env.DB,auth);
      const id=url.searchParams.get("event");
      const entry=id ? await edition(env.DB,auth,id) : null;
      const data=entry ?? await snapshot(env,auth);
      if (!await stillAdmin(env.DB,auth)) return deny();
      if (url.pathname==="/api/admin") return Response.json(data,{headers});
      return page("queue" in data?dashboard(data):detail(data));
    } finally {
      await env.DB.prepare("DELETE FROM pipeline_leases WHERE lease_name='news-admin' AND owner_token=?").bind(auth.owner).run();
    }
  } catch (error) {
    return deny(error instanceof Error && ["control_denied","review_required","run_not_claimed","evidence_changed"].includes(error.message)?409:503);
  }
}

import site from "./index.js";

const deny = () => new Response(null,{status:404,headers:{"Cache-Control":"private, no-store","X-Robots-Tag":"noindex, nofollow, noarchive"}});
const p0Pages = /^\/(?:leagues|matches(?:\/[a-z0-9-]+(?:\/[a-zA-Z0-9_-]+)?)?|transfer-news(?:\/[a-zA-Z0-9_-]+)?|search|my-football|about)(?:\/|\.rsc)?$/;
const p0Api = /^\/api\/(?:matches|news(?:\/[a-zA-Z0-9_-]+)?|search)\/?$/;
const v11Pages = /^\/(?:leagues|matches(?:\/[a-z0-9-]+(?:\/[a-zA-Z0-9_-]+)?)?|search|my-football|about)(?:\/|\.rsc)?$/;
const v11Api = /^\/api\/(?:matches|search)\/?$/;
const guidePages = /^\/guides(?:\/[a-z0-9-]+)?(?:\/|\.rsc)?$/;
const asset = /^\/(?:_next\/static\/|assets\/)[a-zA-Z0-9_./-]+$|^\/images\/news\/[a-z0-9_-]+\.(?:jpg|jpeg|webp|png)$|^\/[a-zA-Z0-9_-]+\.(?:svg|png|ico|webp|jpg|jpeg|avif|woff2?)$|^\/manifest\.webmanifest$/;
const newsAiModelRe = /^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/i;

function grantedMatchProvider(env, now = Date.now()) {
  if (env.MVP_STAGE !== "production" ||
      (env.MVP_MATCHES_SYNC !== "api-football" && env.MVP_MATCHES_SYNC !== "football-data") ||
      !/^[A-Za-z0-9_-]{6,80}$/.test(env.MVP_MATCHES_GRANT_REF ?? "")) return null;
  const end = Date.parse(env.MVP_MATCHES_GRANT_UNTIL ?? "");
  if (!Number.isFinite(end) || end <= now || new Date(end).toISOString() !== env.MVP_MATCHES_GRANT_UNTIL) return null;
  return env.MVP_MATCHES_SYNC;
}

export default {
  async fetch(request,env,ctx) {
    if (env.MVP_STAGE !== "production" || env.P0_PUBLIC !== "enabled") return deny();
    if (
      env.MVP_NEWS_AI_MODEL !== undefined &&
      (typeof env.MVP_NEWS_AI_MODEL !== "string" ||
        env.MVP_NEWS_AI_MODEL.length > 64 ||
        !newsAiModelRe.test(env.MVP_NEWS_AI_MODEL))
    ) {
      return deny();
    }
    const isP0 = (!env.MVP_RELEASE_MODE || env.MVP_RELEASE_MODE === "p0") &&
      env.MVP_MATCHES_READ === "off" && env.MVP_MATCHES_SYNC === "off" &&
      env.MVP_NEWS_READ === "off" && env.MVP_NEWS_INTEL_INGEST === "off" &&
      (env.MVP_NEWS_AI_SUMMARIZER === undefined || env.MVP_NEWS_AI_SUMMARIZER === "off") &&
      (env.MVP_GUIDES_ENABLED === undefined || env.MVP_GUIDES_ENABLED === "off") &&
      (env.MVP_EDITORIAL_ADMIN_INGEST === undefined || env.MVP_EDITORIAL_ADMIN_INGEST === "off");
    const isV11Matches = env.MVP_RELEASE_MODE === "v1.1-matches" &&
      (env.MVP_MATCHES_READ === "enabled" || env.MVP_MATCHES_READ === "off") &&
      (env.MVP_MATCHES_SYNC === "football-data" || env.MVP_MATCHES_SYNC === "api-football" || env.MVP_MATCHES_SYNC === "off") &&
      env.MVP_NEWS_READ === "off" && env.MVP_NEWS_INTEL_INGEST === "off" &&
      (env.MVP_NEWS_AI_SUMMARIZER === undefined || env.MVP_NEWS_AI_SUMMARIZER === "off") &&
      (env.MVP_GUIDES_ENABLED === undefined || env.MVP_GUIDES_ENABLED === "off") &&
      (env.MVP_EDITORIAL_ADMIN_INGEST === undefined || env.MVP_EDITORIAL_ADMIN_INGEST === "off");
    const isV12News = env.MVP_RELEASE_MODE === "v1.2-news" &&
      (env.MVP_MATCHES_READ === "enabled" || env.MVP_MATCHES_READ === "off") &&
      (env.MVP_MATCHES_SYNC === "football-data" || env.MVP_MATCHES_SYNC === "api-football" || env.MVP_MATCHES_SYNC === "off") &&
      (env.MVP_NEWS_READ === "multi-source" || env.MVP_NEWS_READ === "off") &&
      (env.MVP_NEWS_INTEL_INGEST === "enabled" || env.MVP_NEWS_INTEL_INGEST === "off") &&
      (env.MVP_NEWS_AI_SUMMARIZER === undefined || env.MVP_NEWS_AI_SUMMARIZER === "off" || env.MVP_NEWS_AI_SUMMARIZER === "enabled") &&
      (env.MVP_GUIDES_ENABLED === undefined || env.MVP_GUIDES_ENABLED === "off") &&
      (env.MVP_EDITORIAL_ADMIN_INGEST === undefined || env.MVP_EDITORIAL_ADMIN_INGEST === "off");
    const isV13Full = env.MVP_RELEASE_MODE === "v1.3-full" &&
      (env.MVP_MATCHES_READ === "enabled" || env.MVP_MATCHES_READ === "off") &&
      (env.MVP_MATCHES_SYNC === "football-data" || env.MVP_MATCHES_SYNC === "api-football" || env.MVP_MATCHES_SYNC === "off") &&
      (env.MVP_NEWS_READ === "multi-source" || env.MVP_NEWS_READ === "off") &&
      (env.MVP_NEWS_INTEL_INGEST === "enabled" || env.MVP_NEWS_INTEL_INGEST === "off") &&
      (env.MVP_NEWS_AI_SUMMARIZER === undefined || env.MVP_NEWS_AI_SUMMARIZER === "off" || env.MVP_NEWS_AI_SUMMARIZER === "enabled") &&
      (env.MVP_GUIDES_ENABLED === "enabled" || env.MVP_GUIDES_ENABLED === "off") &&
      (env.MVP_EDITORIAL_ADMIN_INGEST === undefined || env.MVP_EDITORIAL_ADMIN_INGEST === "off" || env.MVP_EDITORIAL_ADMIN_INGEST === "enabled");
    if (!isP0 && !isV11Matches && !isV12News && !isV13Full) return deny();

    const {pathname:p} = new URL(request.url);
    // Strict raw-path allowlist: no encoded separators, aliases, internal endpoints,
    // image transformation, server actions, or admin routes.
    if (p.includes("%") || p.includes("//") || p.includes("\\")) return deny();

    if (request.method === "POST") {
      if (isP0) return deny();
      const auth = request.headers.get("authorization") ?? "";
      if (!auth.startsWith("Bearer ")) return deny();
      const provider = grantedMatchProvider(env);
      const allowedMatchInternal =
        provider !== null &&
        (p === "/api/internal/matches-sidecar/ingest" ||
          (provider === "api-football" && p === "/api/internal/matches-sidecar/quota/claim"));
      const allowedIntelInternal =
        (isV12News || isV13Full) &&
        env.MVP_NEWS_INTEL_INGEST === "enabled" &&
        p === "/api/internal/news-intel/ingest";
      const allowedEditorialInternal =
        isV13Full &&
        env.MVP_EDITORIAL_ADMIN_INGEST === "enabled" &&
        (p === "/api/internal/editorial/upsert" ||
          p === "/api/internal/broadcast-overrides/upsert");
      if (!allowedMatchInternal && !allowedIntelInternal && !allowedEditorialInternal) return deny();
      const response = await site.fetch(request,env,ctx);
      const headers = new Headers(response.headers);
      headers.set("X-Content-Type-Options","nosniff");
      headers.set("Referrer-Policy","strict-origin-when-cross-origin");
      headers.set("Cache-Control","private, no-store");
      headers.set("X-Robots-Tag","noindex, nofollow, noarchive");
      return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
    }

    if (!["GET","HEAD"].includes(request.method)) return deny();
    const isAsset = asset.test(p);
    const newsPublicAllowed = isP0 || ((isV12News || isV13Full) && env.MVP_NEWS_READ === "multi-source");
    const guidesPublicAllowed = isV13Full && env.MVP_GUIDES_ENABLED === "enabled";
    const pages = newsPublicAllowed ? p0Pages : v11Pages;
    const api = newsPublicAllowed ? p0Api : v11Api;
    if (!isAsset && !["/","/.rsc","/index.rsc","/robots.txt","/sitemap.xml","/sw.js"].includes(p) &&
        !pages.test(p) && !api.test(p) && !(guidesPublicAllowed && guidePages.test(p))) return deny();
    const response = isAsset ? await env.ASSETS.fetch(request) : await site.fetch(request,env,ctx);
    const headers = new Headers(response.headers);
    headers.set("X-Content-Type-Options","nosniff");
    headers.set("Referrer-Policy","strict-origin-when-cross-origin");
    if (!isAsset) headers.set("Cache-Control","private, no-store");
    if (p === "/sw.js") headers.set("Cache-Control","no-cache");
    if (p === "/manifest.webmanifest") headers.set("Content-Type","application/manifest+json; charset=utf-8");
    if (headers.get("Content-Type")?.includes("text/html")) {
      headers.set("Content-Security-Policy","img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'");
    }
    return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
  }
};

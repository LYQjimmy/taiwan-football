import site from "./index.js";

const deny = () => new Response(null,{status:404,headers:{"Cache-Control":"private, no-store","X-Robots-Tag":"noindex, nofollow, noarchive"}});
const p0Pages = /^\/(?:leagues|matches(?:\/[a-z0-9-]+)?|transfer-news(?:\/[a-zA-Z0-9_-]+)?|search|my-football|about)(?:\/|\.rsc)?$/;
const p0Api = /^\/api\/(?:matches|news(?:\/[a-zA-Z0-9_-]+)?|search)\/?$/;
const v11Pages = /^\/(?:leagues|matches(?:\/[a-z0-9-]+)?|search|my-football|about)(?:\/|\.rsc)?$/;
const v11Api = /^\/api\/(?:matches|search)\/?$/;
const asset = /^\/(?:_next\/static\/|assets\/)[a-zA-Z0-9_./-]+$|^\/[a-zA-Z0-9_-]+\.(?:svg|png|ico|webp|jpg|jpeg|avif|woff2?)$|^\/(?:manifest\.webmanifest|sw\.js)$/;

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
    if (env.MVP_STAGE !== "production" || env.P0_PUBLIC !== "enabled" ||
        env.MVP_NEWS_READ !== "off" || env.MVP_NEWS_INTEL_INGEST !== "off") return deny();
    const isP0 = (!env.MVP_RELEASE_MODE || env.MVP_RELEASE_MODE === "p0") &&
      env.MVP_MATCHES_READ === "off" && env.MVP_MATCHES_SYNC === "off";
    const isV11Matches = env.MVP_RELEASE_MODE === "v1.1-matches" &&
      (env.MVP_MATCHES_READ === "enabled" || env.MVP_MATCHES_READ === "off") &&
      (env.MVP_MATCHES_SYNC === "football-data" || env.MVP_MATCHES_SYNC === "api-football" || env.MVP_MATCHES_SYNC === "off");
    if (!isP0 && !isV11Matches) return deny();

    const {pathname:p} = new URL(request.url);
    // Strict raw-path allowlist: no encoded separators, aliases, internal endpoints,
    // image transformation, server actions, or admin routes.
    if (p.includes("%") || p.includes("//") || p.includes("\\")) return deny();

    if (request.method === "POST") {
      if (!isV11Matches) return deny();
      const provider = grantedMatchProvider(env);
      const auth = request.headers.get("authorization") ?? "";
      const allowedInternal =
        p === "/api/internal/matches-sidecar/ingest" ||
        (provider === "api-football" && p === "/api/internal/matches-sidecar/quota/claim");
      if (!provider || !auth.startsWith("Bearer ") || !allowedInternal) return deny();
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
    const pages = isV11Matches ? v11Pages : p0Pages;
    const api = isV11Matches ? v11Api : p0Api;
    if (!isAsset && !["/","/.rsc","/index.rsc","/robots.txt","/sitemap.xml"].includes(p) &&
        !pages.test(p) && !api.test(p)) return deny();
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

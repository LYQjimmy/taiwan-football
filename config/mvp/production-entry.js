import site from "./index.js";

const deny = () => new Response(null,{status:404,headers:{"Cache-Control":"private, no-store","X-Robots-Tag":"noindex, nofollow, noarchive"}});
const pages = /^\/(?:leagues|matches(?:\/[a-z0-9-]+)?|transfer-news(?:\/[a-zA-Z0-9_-]+)?|search|my-football|about)(?:\/|\.rsc)?$/;
const api = /^\/api\/(?:matches|news(?:\/[a-zA-Z0-9_-]+)?|search)\/?$/;
const asset = /^\/(?:_next\/static\/|assets\/)[a-zA-Z0-9_./-]+$|^\/[a-zA-Z0-9_-]+\.(?:svg|png|ico|webp|jpg|jpeg|avif|woff2?)$/;

export default {
  async fetch(request,env,ctx) {
    if (env.MVP_STAGE !== "production" || env.P0_PUBLIC !== "enabled" ||
        env.MVP_MATCHES_READ !== "off" || env.MVP_NEWS_READ !== "off" ||
        env.MVP_MATCHES_SYNC !== "off" || env.MVP_NEWS_INTEL_INGEST !== "off" ||
        !["GET","HEAD"].includes(request.method)) return deny();
    const {pathname:p} = new URL(request.url);
    // Strict raw-path allowlist: no encoded separators, aliases, internal endpoints,
    // image transformation, server actions, or admin routes.
    if (p.includes("%") || p.includes("//") || p.includes("\\")) return deny();
    const isAsset = asset.test(p);
    if (!isAsset && !["/","/.rsc","/index.rsc","/robots.txt","/sitemap.xml"].includes(p) &&
        !pages.test(p) && !api.test(p)) return deny();
    const response = isAsset ? await env.ASSETS.fetch(request) : await site.fetch(request,env,ctx);
    const headers = new Headers(response.headers);
    headers.set("X-Content-Type-Options","nosniff");
    headers.set("Referrer-Policy","strict-origin-when-cross-origin");
    if (!isAsset) headers.set("Cache-Control","private, no-store");
    if (headers.get("Content-Type")?.includes("text/html")) {
      headers.set("Content-Security-Policy","img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'");
    }
    return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
  }
};

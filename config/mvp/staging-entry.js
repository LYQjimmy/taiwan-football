import site from "./index.js";

import { WorkerEntrypoint } from "cloudflare:workers";

const headers = {"X-Robots-Tag":"noindex, nofollow, noarchive","Cache-Control":"private, no-store"};
const deny = () => new Response(null,{status:404,headers});
const newsAiModelRe = /^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/i;

// The ordinary entry stays dark even on route drift. Bind the named entry
// only to an authenticated gateway in the dedicated staging account.
export default { fetch: deny };

export class PrivateStaging extends WorkerEntrypoint {
  async fetch(request) {
    if (this.env.MVP_STAGE !== "staging" || !["GET","HEAD"].includes(request.method)) return deny();
    if (
      this.env.MVP_NEWS_AI_MODEL !== undefined &&
      (typeof this.env.MVP_NEWS_AI_MODEL !== "string" ||
        this.env.MVP_NEWS_AI_MODEL.length > 64 ||
        !newsAiModelRe.test(this.env.MVP_NEWS_AI_MODEL))
    ) {
      return deny();
    }
    const { pathname } = new URL(request.url);
    if (pathname.includes("%") || pathname.includes("//") || pathname.includes("\\")) return deny();
    if (pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n",{headers});
    if (pathname === "/sitemap.xml" || pathname.startsWith("/api/internal") ||
        pathname.startsWith("/_vinext/image")) return deny();
    const asset = pathname.startsWith("/_next/static/") || pathname.startsWith("/assets/") || /^\/images\/news\/[a-z0-9_-]+\.(?:jpg|jpeg|webp|png)$/.test(pathname) || /^\/[\w-]+\.(?:svg|png)$/.test(pathname);
    const response = asset ? await this.env.ASSETS.fetch(request)
      : await site.fetch(request,this.env,this.ctx);
    const result = new Response(response.body,response);
    for (const [key,value] of Object.entries(headers)) result.headers.set(key,value);
    result.headers.set("Content-Security-Policy","img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'");
    if (!result.headers.get("content-type")?.includes("text/html")) return result;
    return new HTMLRewriter().on('meta[name="robots"], meta[name="googlebot"]', {
      element(tag) { tag.setAttribute("content","noindex, nofollow, noarchive"); }
    }).transform(result);
  }
}

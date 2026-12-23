import site from "./index.js";

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const headers = {"X-Robots-Tag":"noindex, nofollow, noarchive","Cache-Control":"private, no-store"};
    if (pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n",{headers});
    if (pathname === "/sitemap.xml" || pathname.startsWith("/api/internal/"))
      return new Response(null,{status:404,headers});
    const response = await site.fetch(request,env,ctx);
    const result = new Response(response.body,response);
    for (const [key,value] of Object.entries(headers)) result.headers.set(key,value);
    result.headers.set("Content-Security-Policy","img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'");
    if (!result.headers.get("content-type")?.includes("text/html")) return result;
    return new HTMLRewriter().on('meta[name="robots"], meta[name="googlebot"]', {
      element(tag) { tag.setAttribute("content","noindex, nofollow, noarchive"); }
    }).transform(result);
  }
};

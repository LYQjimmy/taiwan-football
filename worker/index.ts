/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";

import { adminRequest } from "../lib/admin/console.server";
import type { AdminEnv } from "../lib/admin/identity.server";

import { news433, type ScheduleEnv } from "../lib/news/schedule.server";

interface Env extends AdminEnv, ScheduleEnv {
  ASSETS: Fetcher;
  DB: D1Database;
  GEMINI_API_KEY?: string;
  META_PAGE_ACCESS_TOKEN?: string;
  META_IG_BUSINESS_ACCOUNT_ID?: string;
  META_GRAPH_API_VERSION?: string;
  NEWS_SIDECAR_TOKEN?: string;
  MATCHES_SIDECAR_TOKEN?: string;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (/^\/(?:api\/)?admin(?:[./]|$)/i.test(url.pathname)) return adminRequest(request,env);

    if (url.pathname === "/api/internal/news-433") return news433(request,env);

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
    }

    const response = await handler.fetch(request, env, ctx);
    // Include framework-generated not-found pages and RSC responses.
    if (url.pathname === "/" || url.pathname === "/index.rsc" || url.pathname === "/.rsc" ||
        /^\/(?:matches|transfer-news|search|my-football|api\/news|api\/search)(?:\/|\.rsc$|$)/.test(url.pathname)) {
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "private, no-store");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    return response;
  },
};

export default worker;

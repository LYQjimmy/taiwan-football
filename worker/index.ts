/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";

import { adminRequest } from "../lib/admin/console.server";
import type { AdminEnv } from "../lib/admin/identity.server";

import { news433, type ScheduleEnv } from "../lib/news/schedule.server";
import {
  runMultiSourceProviderCycle,
  type ProviderDiscoveryJob,
} from "../lib/news/intelligence/pipeline.server";

interface Env extends AdminEnv, ScheduleEnv {
  ASSETS: Fetcher;
  DB: D1Database;
  GEMINI_API_KEY?: string;
  META_PAGE_ACCESS_TOKEN?: string;
  META_IG_BUSINESS_ACCOUNT_ID?: string;
  META_GRAPH_API_VERSION?: string;
  NEWS_SIDECAR_TOKEN?: string;
  MATCHES_SIDECAR_TOKEN?: string;
  MVP_NEWS_INTEL_INGEST?: string;
  GEMINI_SEARCH_GROUNDING_ENABLED?: string;
  GEMINI_SEARCH_PRICING_CONFIRMED?: string;
  GEMINI_SEARCH_QUOTA_CONFIRMED?: string;
  GEMINI_SEARCH_TERMS_CONFIRMED?: string;
  GEMINI_SEARCH_MODEL?: string;
  GEMINI_SEARCH_DAILY_CAP?: string;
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

function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (/^\/(?:api\/)?admin(?:[./]|$)/i.test(url.pathname)) return adminRequest(request,env);

    if (url.pathname === "/api/internal/news-433") return news433(request,env);

    if (url.pathname === "/api/internal/news-intel/ingest") {
      const privHeaders = {
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow, noarchive",
      };
      const expectedToken = env.NEWS_SIDECAR_TOKEN ?? "";
      const providedAuth = request.headers.get("authorization") ?? "";
      const providedToken = providedAuth.startsWith("Bearer ")
        ? providedAuth.slice(7)
        : "";
      if (
        request.method !== "POST" ||
        env.MVP_NEWS_INTEL_INGEST !== "enabled" ||
        expectedToken.length < 16 ||
        !timingSafeEqualString(providedToken, expectedToken)
      ) {
        return new Response(null, { status: 404, headers: privHeaders });
      }
      try {
        const payload = (await request.json()) as {
          jobs?: ProviderDiscoveryJob[];
          nowMs?: number;
        };
        if (!Array.isArray(payload?.jobs) || payload.jobs.length > 20) {
          return Response.json(
            { ok: false, error: "invalid_jobs_payload" },
            { status: 400, headers: privHeaders },
          );
        }
        const result = await runMultiSourceProviderCycle(env.DB, {
          jobs: payload.jobs,
          env: env as unknown as Record<string, string | undefined>,
          nowMs: typeof payload.nowMs === "number" ? payload.nowMs : Date.now(),
        });
        return Response.json(
          {
            ok: true,
            providerResults: result.providerResults,
            persistedCount: result.ingested.persistedObservationIds.length,
            rejectedCount: result.ingested.rejected.length,
            rejectedReasons: result.ingested.rejected.map((r) => r.reason),
            recalculated: result.ingested.recalculated,
            quotaHalted: result.quotaHalted,
          },
          { status: 200, headers: privHeaders },
        );
      } catch {
        return Response.json(
          { ok: false, error: "intel_ingest_failed" },
          { status: 500, headers: privHeaders },
        );
      }
    }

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

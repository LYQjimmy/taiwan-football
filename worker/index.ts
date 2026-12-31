/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";

import { adminRequest } from "../lib/admin/console.server";
import type { AdminEnv } from "../lib/admin/identity.server";

import { news433, type ScheduleEnv } from "../lib/news/schedule.server";
import { runScheduledNewsIntelCycle } from "../lib/news/intelligence/pipeline.server";
import { getPublishedNewsArticleWithIntelligence } from "../lib/news/public.server";
import type { ProviderFetchRequest } from "../lib/news/intelligence/types";
import { resolveDeployedReadsFromEnv, type DeployedReadsEnv } from "../db";
import {
  getPublishedGuideBySlugServer,
  upsertEditorialGuideInD1,
  validateEditorialUpsertPayload,
} from "../lib/editorial/guides.server";
import {
  upsertBroadcastOverrideInD1,
  validateBroadcastOverrideUpsertPayload,
} from "../lib/matches/broadcast.server";
import { getCompetitionBySlug } from "../lib/matches/catalog";
import { getPublicFixtureDetail } from "../lib/matches/public.server";
import { serveServiceWorkerResponse } from "../lib/pwa/service-worker";

interface Env extends AdminEnv, ScheduleEnv {
  ASSETS: Fetcher;
  DB: D1Database;
  GEMINI_API_KEY?: string;
  META_PAGE_ACCESS_TOKEN?: string;
  META_IG_BUSINESS_ACCOUNT_ID?: string;
  META_GRAPH_API_VERSION?: string;
  NEWS_SIDECAR_TOKEN?: string;
  MATCHES_SIDECAR_TOKEN?: string;
  EDITORIAL_ADMIN_TOKEN?: string;
  MVP_NEWS_INTEL_INGEST?: string;
  MVP_NEWS_AI_SUMMARIZER?: string;
  MVP_NEWS_AI_MODEL?: string;
  MVP_NEWS_AI_MAX_PER_INGEST?: string;
  MVP_EDITORIAL_ADMIN_INGEST?: string;
  MVP_RELEASE_MODE?: string;
  MVP_GUIDES_ENABLED?: string;
  P0_PUBLIC?: string;
  MVP_MATCHES_READ?: string;
  MVP_MATCHES_SYNC?: string;
  MVP_NEWS_READ?: string;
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

const MAX_INTERNAL_UPSERT_BODY_BYTES = 65_536;

async function readBoundedJsonBody(
  request: Request,
  maxBytes: number,
): Promise<
  | { ok: true; payload: unknown }
  | { ok: false; status: 400 | 413; error: string }
> {
  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const parsedLen = Number(rawContentLength);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return { ok: false, status: 413, error: "payload_too_large" };
    }
  }

  let text = "";
  if (request.body && typeof request.body.getReader === "function") {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            return { ok: false, status: 413, error: "payload_too_large" };
          }
          chunks.push(value);
        }
      }
    } catch {
      return { ok: false, status: 400, error: "invalid_json" };
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    text = new TextDecoder().decode(merged);
  } else {
    try {
      const buf = await request.arrayBuffer();
      if (buf.byteLength > maxBytes) {
        return { ok: false, status: 413, error: "payload_too_large" };
      }
      text = new TextDecoder().decode(buf);
    } catch {
      return { ok: false, status: 400, error: "invalid_json" };
    }
  }

  try {
    return { ok: true, payload: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
}

const FORBIDDEN_PROD_KEYS = new Set([
  "mockPayload",
  "simulateGemini429",
  "nowMs",
  "fakeNow",
  "overrideTime",
  "allowMockPayload",
]);

function containsForbiddenTestField(value: unknown, depth = 0): boolean {
  if (depth > 6 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsForbiddenTestField(item, depth + 1));
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PROD_KEYS.has(k)) return true;
    if (containsForbiddenTestField(v, depth + 1)) return true;
  }
  return false;
}

function sanitizeProductionJob(
  raw: unknown,
): { sourceId: string; request: ProviderFetchRequest } | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.sourceId !== "string" || !obj.sourceId.trim()) return null;
  const reqRaw = obj.request;
  if (!reqRaw || typeof reqRaw !== "object") return null;
  const r = reqRaw as Record<string, unknown>;
  const request: ProviderFetchRequest = {
    sourceId: typeof r.sourceId === "string" ? r.sourceId : obj.sourceId,
    query: typeof r.query === "string" ? r.query.slice(0, 200) : undefined,
    feedUrl: typeof r.feedUrl === "string" ? r.feedUrl.slice(0, 512) : undefined,
    pageUrls: Array.isArray(r.pageUrls)
      ? r.pageUrls
          .filter((u): u is string => typeof u === "string")
          .slice(0, 10)
      : undefined,
    eventTopicKey:
      typeof r.eventTopicKey === "string"
        ? r.eventTopicKey.slice(0, 120)
        : undefined,
    category:
      r.category === "transfer" ||
      r.category === "personnel" ||
      r.category === "major_news"
        ? r.category
        : undefined,
    players: Array.isArray(r.players)
      ? r.players.filter((x): x is string => typeof x === "string").slice(0, 10)
      : undefined,
    clubs: Array.isArray(r.clubs)
      ? r.clubs.filter((x): x is string => typeof x === "string").slice(0, 10)
      : undefined,
    competitions: Array.isArray(r.competitions)
      ? r.competitions
          .filter((x): x is string => typeof x === "string")
          .slice(0, 10)
      : undefined,
    sinceIso: typeof r.sinceIso === "string" ? r.sinceIso.slice(0, 40) : undefined,
    limit:
      typeof r.limit === "number" && Number.isInteger(r.limit)
        ? Math.max(1, Math.min(r.limit, 20))
        : undefined,
  };
  return { sourceId: obj.sourceId.trim(), request };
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
        const payload = (await request.json()) as Record<string, unknown>;
        if (containsForbiddenTestField(payload)) {
          return Response.json(
            { ok: false, error: "test_overrides_forbidden_in_production" },
            { status: 400, headers: privHeaders },
          );
        }
        if (!Array.isArray(payload?.jobs) || payload.jobs.length > 20) {
          return Response.json(
            { ok: false, error: "invalid_jobs_payload" },
            { status: 400, headers: privHeaders },
          );
        }
        const jobs = payload.jobs
          .map(sanitizeProductionJob)
          .filter(
            (j): j is { sourceId: string; request: ProviderFetchRequest } =>
              j !== null,
          );
        if (jobs.length !== payload.jobs.length) {
          return Response.json(
            { ok: false, error: "invalid_jobs_payload" },
            { status: 400, headers: privHeaders },
          );
        }
        // Production entry strictly uses server time (`Date.now()`) and real HTTP adapters.
        const result = await runScheduledNewsIntelCycle(env.DB, {
          jobs,
          env: env as unknown as Record<string, string | undefined>,
        });
        return Response.json(
          {
            ok: true,
            providerResults: result.providerResults,
            persistedCount: result.ingested.persistedObservationIds.length,
            rejectedCount: result.ingested.rejected.length,
            rejectedReasons: result.ingested.rejected.map((r) => r.reason),
            recalculated: result.ingested.recalculated,
            summarizedCount: result.ingested.summarizedCount,
            skippedAlreadySummarized: result.ingested.skippedAlreadySummarized,
            pendingSummaryCount: result.ingested.pendingSummaryCount,
            summarizerFailedCount: result.ingested.summarizerFailedCount,
            summarizerErrorCodes: result.ingested.summarizerErrorCodes,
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

    if (
      url.pathname === "/api/internal/editorial/upsert" ||
      url.pathname === "/api/internal/broadcast-overrides/upsert"
    ) {
      const privHeaders = {
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow, noarchive",
      };
      const expectedToken = env.EDITORIAL_ADMIN_TOKEN ?? "";
      const providedAuth = request.headers.get("authorization") ?? "";
      const providedToken = providedAuth.startsWith("Bearer ")
        ? providedAuth.slice(7)
        : "";
      // P1-03: Strictly validate complete fail-closed stage/mode/flag matrix via resolveDeployedReadsFromEnv
      const reads = resolveDeployedReadsFromEnv(env as DeployedReadsEnv);
      const modePermitted =
        !reads.isFailClosed &&
        (reads.stage === "staging" ||
          (reads.stage === "production" && reads.releaseMode === "v1.3-full"));
      if (
        request.method !== "POST" ||
        !modePermitted ||
        env.MVP_EDITORIAL_ADMIN_INGEST !== "enabled" ||
        expectedToken.length < 16 ||
        !timingSafeEqualString(providedToken, expectedToken)
      ) {
        return new Response(null, { status: 404, headers: privHeaders });
      }
      // P2-02: Enforce 64 KB bounded body read before JSON parsing
      const bodyResult = await readBoundedJsonBody(
        request,
        MAX_INTERNAL_UPSERT_BODY_BYTES,
      );
      if (!bodyResult.ok) {
        return Response.json(
          { ok: false, error: bodyResult.error },
          { status: bodyResult.status, headers: privHeaders },
        );
      }
      const payload = bodyResult.payload;
      if (containsForbiddenTestField(payload)) {
        return Response.json(
          { ok: false, error: "test_overrides_forbidden_in_production" },
          { status: 400, headers: privHeaders },
        );
      }

      if (url.pathname === "/api/internal/editorial/upsert") {
        const validated = validateEditorialUpsertPayload(payload);
        if (!validated.ok) {
          return Response.json(
            { ok: false, error: validated.error },
            { status: 400, headers: privHeaders },
          );
        }
        if (!env.DB) {
          return Response.json(
            { ok: false, error: "db_binding_missing" },
            { status: 500, headers: privHeaders },
          );
        }
        try {
          const saved = await upsertEditorialGuideInD1(env.DB, validated.data);
          return Response.json(
            { ok: true, ...saved },
            { status: 200, headers: privHeaders },
          );
        } catch {
          return Response.json(
            { ok: false, error: "editorial_upsert_failed" },
            { status: 500, headers: privHeaders },
          );
        }
      }

      const validated = validateBroadcastOverrideUpsertPayload(payload);
      if (!validated.ok) {
        return Response.json(
          { ok: false, error: validated.error },
          { status: 400, headers: privHeaders },
        );
      }
      if (!env.DB) {
        return Response.json(
          { ok: false, error: "db_binding_missing" },
          { status: 500, headers: privHeaders },
        );
      }
      try {
        const saved = await upsertBroadcastOverrideInD1(env.DB, validated.data);
        return Response.json(
          { ok: true, ...saved },
          { status: 200, headers: privHeaders },
        );
      } catch {
        return Response.json(
          { ok: false, error: "broadcast_override_upsert_failed" },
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

    if (url.pathname === "/sw.js" && (request.method === "GET" || request.method === "HEAD")) {
      return serveServiceWorkerResponse(request.method);
    }

    const guideSlugMatch = url.pathname.match(/^\/guides\/([^/]+?)(?:\.rsc)?\/?$/);
    if (guideSlugMatch) {
      const reads = resolveDeployedReadsFromEnv(env as DeployedReadsEnv);
      const guide = await getPublishedGuideBySlugServer(guideSlugMatch[1], {
        readsOverride: reads,
        db: env.DB,
      });
      if (!guide) {
        return new Response(null, {
          status: 404,
          headers: {
            "Cache-Control": "private, no-store",
            "X-Robots-Tag": "noindex, nofollow, noarchive",
          },
        });
      }
    }

    const newsDetailMatch = url.pathname.match(
      /^\/transfer-news\/([^/]+?)(?:\.rsc)?\/?$/,
    );
    if (newsDetailMatch) {
      const article = await getPublishedNewsArticleWithIntelligence(
        newsDetailMatch[1],
        env.DB,
      ).catch(() => null);
      if (!article) {
        return new Response(null, {
          status: 404,
          headers: {
            "Cache-Control": "private, no-store",
            "X-Robots-Tag": "noindex, nofollow, noarchive",
          },
        });
      }
    }

    const matchDetailMatch = url.pathname.match(
      /^\/matches\/([a-z0-9-]+)\/([^/]+?)(?:\.rsc)?\/?$/,
    );
    if (matchDetailMatch) {
      const [, compSlug, fixtureId] = matchDetailMatch;
      const competition = getCompetitionBySlug(compSlug);
      const reads = resolveDeployedReadsFromEnv(env as DeployedReadsEnv);
      const detail = competition
        ? await getPublicFixtureDetail(competition.slug, fixtureId, {
            readsOverride: reads,
            db: env.DB,
          })
        : null;
      if (!detail) {
        return new Response(null, {
          status: 404,
          headers: {
            "Cache-Control": "private, no-store",
            "X-Robots-Tag": "noindex, nofollow, noarchive",
          },
        });
      }
    }

    const response = await handler.fetch(request, env, ctx);
    // Include framework-generated not-found pages and RSC responses.
    if (url.pathname === "/" || url.pathname === "/index.rsc" || url.pathname === "/.rsc" ||
        /^\/(?:matches|transfer-news|search|my-football|guides|api\/news|api\/search)(?:\/|\.rsc$|$)/.test(url.pathname)) {
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "private, no-store");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    return response;
  },
};

export default worker;

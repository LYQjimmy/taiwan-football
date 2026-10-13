import "server-only";

import { listPublishedNews, type NewsQuery } from "../../../lib/news/public.server";

export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "public, max-age=30, s-maxage=120, stale-while-revalidate=300",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const category = params.get("category");
  const source = params.get("source");
  const limitRaw = params.get("limit");
  const cursor = params.get("cursor");
  if (category && !["transfer", "personnel", "major_news"].includes(category)) return invalid();
  if (source && !["fabriziorom", "433"].includes(source)) return invalid();
  if (limitRaw && (!/^\d+$/.test(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > 24)) return invalid();
  try {
    const query: NewsQuery = {
      category: category as NewsQuery["category"],
      source: source as NewsQuery["source"],
      limit: limitRaw ? Number(limitRaw) : undefined,
      cursor,
    };
    return Response.json(await listPublishedNews(query), { status: 200, headers: HEADERS });
  } catch (error) {
    if (error instanceof Error && error.message === "invalid_cursor") return invalid();
    return Response.json({ error: { code: "NEWS_UNAVAILABLE", message: "新聞資料暫時無法讀取。" } }, { status: 503, headers: HEADERS });
  }
}

function invalid() {
  return Response.json({ error: { code: "INVALID_QUERY", message: "查詢參數無效。" } }, { status: 400, headers: { ...HEADERS, "Cache-Control": "private, no-store" } });
}

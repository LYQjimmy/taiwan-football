import "server-only";

import { getPublishedNewsArticle } from "../../../../lib/news/public.server";

export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "public, max-age=30, s-maxage=120, stale-while-revalidate=300",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  try {
    const article = await getPublishedNewsArticle(id);
    if (!article) return Response.json({ error: { code: "NOT_FOUND", message: "找不到這篇新聞。" } }, { status: 404, headers: HEADERS });
    return Response.json({ article }, { status: 200, headers: HEADERS });
  } catch {
    return Response.json({ error: { code: "NEWS_UNAVAILABLE", message: "新聞資料暫時無法讀取。" } }, { status: 503, headers: { ...HEADERS, "Cache-Control": "private, no-store" } });
  }
}

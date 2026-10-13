import "server-only";

import { getD1 } from "../../../db";

export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "public, max-age=30, s-maxage=120",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export async function GET() {
  try {
    const database = await getD1();
    const sources = await database.prepare(`SELECT source, last_success_at, last_error_class,
      consecutive_failures, possible_gap FROM source_health WHERE source IN ('fabriziorom','433') ORDER BY source`).all<{
        source: string; last_success_at: string | null; last_error_class: string | null;
        consecutive_failures: number; possible_gap: number;
      }>();
    return Response.json({
      status: "ok",
      role: "internal-source-health",
      sources: (sources.results ?? []).map((row) => ({
        source: row.source,
        available: Boolean(row.last_success_at) && row.consecutive_failures === 0,
        last_success_at: row.last_success_at,
        possible_gap: Boolean(row.possible_gap),
      })),
    }, { status: 200, headers: HEADERS });
  } catch {
    return Response.json({
      status: "unavailable",
      role: "internal-source-health",
      sources: [],
    }, { status: 503, headers: { ...HEADERS, "Cache-Control": "private, no-store" } });
  }
}

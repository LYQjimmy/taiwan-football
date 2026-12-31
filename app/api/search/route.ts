import "server-only";

import {
  runSiteSearch,
  sanitizeSearchQuery,
  sanitizeSearchType,
} from "../../../lib/search.server";
import { isValidBroadcastFilterParam } from "../../../lib/search-utils";

export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const VALID_TYPES = new Set([
  "all",
  "competitions",
  "teams",
  "fixtures",
  "news",
  "guides",
]);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const rawQuery = params.get("q") ?? "";
  const rawType = params.get("type") ?? "all";
  const rawBroadcast = params.get("broadcast") ?? "";

  if (rawQuery.length > 120) {
    return Response.json(
      { error: { code: "QUERY_TOO_LONG", message: "搜尋關鍵字長度超過上限。" } },
      { status: 400, headers: HEADERS },
    );
  }
  if (rawType && !VALID_TYPES.has(rawType)) {
    return Response.json(
      { error: { code: "INVALID_TYPE", message: "搜尋分類參數無效。" } },
      { status: 400, headers: HEADERS },
    );
  }
  if (rawBroadcast && !isValidBroadcastFilterParam(rawBroadcast)) {
    return Response.json(
      { error: { code: "INVALID_BROADCAST", message: "轉播平台篩選參數無效。" } },
      { status: 400, headers: HEADERS },
    );
  }

  const result = await runSiteSearch(
    sanitizeSearchQuery(rawQuery),
    sanitizeSearchType(rawType),
    rawBroadcast,
  );
  return Response.json(result, { status: 200, headers: HEADERS });
}

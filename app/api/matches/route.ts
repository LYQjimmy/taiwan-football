import { COMPETITIONS, getCompetitionBySlug } from "../../../lib/matches/catalog";
import { listUpcomingFixtures } from "../../../lib/matches/public.server";

export const dynamic = "force-dynamic";

const headers = {
  "cache-control": "public, max-age=300, s-maxage=900, stale-while-revalidate=3600",
  "content-type": "application/json; charset=utf-8",
};

// An outage must never be cached: a CDN or browser that stores the 503 would
// keep serving it long after the database recovers.
const unavailableHeaders = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
};

export async function GET(request: Request) {
  const url = new URL(request.url);
  const slug = url.searchParams.get("competition")?.trim();
  if (!slug) {
    return Response.json(
      {
        competitions: COMPETITIONS.map((competition) => ({
          id: competition.id,
          slug: competition.slug,
          short_name: competition.shortName,
          name: competition.name,
          name_zh: competition.nameZh,
          category: competition.category,
        })),
      },
      { headers },
    );
  }

  const competition = getCompetitionBySlug(slug);
  if (!competition) {
    return Response.json(
      { error: "unsupported_competition" },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
  const result = await listUpcomingFixtures(competition.slug);
  const noCache =
    result.noStore ||
    result.unavailable ||
    result.readState !== "ready" ||
    result.providers.includes("football_data");
  return Response.json(
    {
      competition: {
        id: competition.id,
        slug: competition.slug,
        short_name: competition.shortName,
        name: competition.name,
        name_zh: competition.nameZh,
      },
      fixtures: result.fixtures,
      last_synced_at: result.lastSyncedAt,
      last_data_received_at: result.lastDataReceivedAt,
      attribution: result.attribution,
      read_state: result.readState,
      unavailable: result.unavailable,
    },
    { status: result.unavailable ? 503 : 200, headers: noCache ? unavailableHeaders : headers },
  );
}


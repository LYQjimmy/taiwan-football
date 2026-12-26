import "server-only";

import { COMPETITIONS, type Competition } from "./matches/catalog";
import { listAllUpcomingFixtures, listSyncedTeams } from "./matches/public.server";
import type { PublicOverviewFixture, PublicTeamSummary } from "./matches/types";
import { listPublishedNews, type PublicNewsArticle } from "./news/public.server";
import {
  searchCompetitions,
  searchFixtures,
  searchNewsArticles,
  searchTeams,
  type SearchResultType,
} from "./search-utils";

export type SiteSearchScope = {
  competitionsTotal: number;
  fixturesScanned: number;
  teamsScanned: number;
  newsScanned: number;
  matchesUnavailable: boolean;
  newsUnavailable: boolean;
};

export type SiteSearchResponse = {
  query: string;
  type: SearchResultType;
  competitions: Competition[];
  teams: PublicTeamSummary[];
  fixtures: PublicOverviewFixture[];
  news: PublicNewsArticle[];
  counts: {
    competitions: number;
    teams: number;
    fixtures: number;
    news: number;
    total: number;
  };
  visibleCount: number;
  scope: SiteSearchScope;
};

export function sanitizeSearchQuery(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  return raw.trim().slice(0, 80);
}

export function sanitizeSearchType(raw: string | null | undefined): SearchResultType {
  if (
    raw === "competitions" ||
    raw === "teams" ||
    raw === "fixtures" ||
    raw === "news"
  ) {
    return raw;
  }
  return "all";
}

export async function runSiteSearch(
  rawQuery: string,
  rawType: string = "all",
): Promise<SiteSearchResponse> {
  const query = sanitizeSearchQuery(rawQuery);
  const type = sanitizeSearchType(rawType);

  const [fixturesResult, newsResult] = await Promise.all([
    listAllUpcomingFixtures(200),
    listPublishedNews({ limit: 24 })
      .then((data) => ({ articles: data.articles, unavailable: false }))
      .catch(() => ({ articles: [] as PublicNewsArticle[], unavailable: true })),
  ]);

  const syncedTeamsResult = fixturesResult.unavailable
    ? { teams: [] as PublicTeamSummary[], unavailable: true }
    : await listSyncedTeams(fixturesResult.fixtures, 250);

  const scope: SiteSearchScope = {
    competitionsTotal: COMPETITIONS.length,
    fixturesScanned: fixturesResult.fixtures.length,
    teamsScanned: syncedTeamsResult.teams.length,
    newsScanned: newsResult.articles.length,
    matchesUnavailable: fixturesResult.unavailable,
    newsUnavailable: newsResult.unavailable,
  };

  if (!query) {
    return {
      query,
      type,
      competitions: [],
      teams: [],
      fixtures: [],
      news: [],
      counts: { competitions: 0, teams: 0, fixtures: 0, news: 0, total: 0 },
      visibleCount: 0,
      scope,
    };
  }

  const competitions = searchCompetitions(query);
  const teams = searchTeams(query, syncedTeamsResult.teams);
  const fixtures = searchFixtures(query, fixturesResult.fixtures);
  const news = searchNewsArticles(query, newsResult.articles);

  const visibleCompetitions =
    type === "all" || type === "competitions" ? competitions : [];
  const visibleTeams = type === "all" || type === "teams" ? teams : [];
  const visibleFixtures = type === "all" || type === "fixtures" ? fixtures : [];
  const visibleNews = type === "all" || type === "news" ? news : [];

  return {
    query,
    type,
    competitions: visibleCompetitions,
    teams: visibleTeams,
    fixtures: visibleFixtures,
    news: visibleNews,
    counts: {
      competitions: competitions.length,
      teams: teams.length,
      fixtures: fixtures.length,
      news: news.length,
      total:
        competitions.length +
        teams.length +
        fixtures.length +
        news.length,
    },
    visibleCount:
      visibleCompetitions.length +
      visibleTeams.length +
      visibleFixtures.length +
      visibleNews.length,
    scope,
  };
}

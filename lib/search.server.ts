import "server-only";

import { COMPETITIONS, type Competition } from "./matches/catalog";
import { listAllUpcomingFixtures, listSyncedTeams } from "./matches/public.server";
import type {
  MatchReadState,
  PublicOverviewFixture,
  PublicTeamSummary,
} from "./matches/types";
import {
  listPublishedNewsWithIntelligence,
  type PublicNewsArticle,
} from "./news/public.server";
import type { ArticleIntelligenceSummary } from "./news/intelligence/presentation";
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
  matchesReadState: MatchReadState;
  matchesAttribution: string | null;
  matchesLastUpdatedAt: string | null;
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
  newsIntelligence: Record<string, ArticleIntelligenceSummary>;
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
    listPublishedNewsWithIntelligence({ limit: 24 })
      .then((data) => ({
        articles: data.articles,
        intelligenceByArticleId: data.intelligenceByArticleId,
        unavailable: false,
      }))
      .catch(() => ({
        articles: [] as PublicNewsArticle[],
        intelligenceByArticleId: {} as Record<string, ArticleIntelligenceSummary>,
        unavailable: true,
      })),
  ]);

  const syncedTeamsResult =
    fixturesResult.unavailable || fixturesResult.readState === "disabled"
      ? { teams: [] as PublicTeamSummary[], unavailable: fixturesResult.unavailable }
      : await listSyncedTeams(fixturesResult.fixtures, 250);

  const scope: SiteSearchScope = {
    competitionsTotal: COMPETITIONS.length,
    fixturesScanned: fixturesResult.fixtures.length,
    teamsScanned: syncedTeamsResult.teams.length,
    newsScanned: newsResult.articles.length,
    matchesReadState: fixturesResult.readState,
    matchesAttribution: fixturesResult.attribution,
    matchesLastUpdatedAt:
      fixturesResult.lastDataReceivedAt ?? fixturesResult.lastSyncedAt,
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
      newsIntelligence: {},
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
  const visibleNewsIntelligence: Record<string, ArticleIntelligenceSummary> = {};
  for (const item of visibleNews) {
    if (newsResult.intelligenceByArticleId[item.id]) {
      visibleNewsIntelligence[item.id] = newsResult.intelligenceByArticleId[item.id];
    }
  }

  return {
    query,
    type,
    competitions: visibleCompetitions,
    teams: visibleTeams,
    fixtures: visibleFixtures,
    news: visibleNews,
    newsIntelligence: visibleNewsIntelligence,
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

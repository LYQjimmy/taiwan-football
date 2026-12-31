import "server-only";

import { deployedReads } from "../db";
import type { EditorialGuide } from "./editorial/guides";
import { listPublishedGuidesServer } from "./editorial/guides.server";
import {
  toSerializableBroadcastOverrides,
  type BroadcastOverrideTable,
} from "./matches/broadcast";
import { loadBroadcastOverridesFromD1 } from "./matches/broadcast.server";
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
  filterFixturesByBroadcastPlatform,
  sanitizeBroadcastFilter,
  searchCompetitions,
  searchEditorialGuides,
  searchFixtures,
  searchNewsArticles,
  searchTeams,
  type BroadcastPlatformFilter,
  type SearchResultType,
} from "./search-utils";

export type SiteSearchScope = {
  competitionsTotal: number;
  fixturesScanned: number;
  teamsScanned: number;
  newsScanned: number;
  guidesScanned: number;
  guidesEnabled: boolean;
  matchesReadState: MatchReadState;
  matchesAttribution: string | null;
  matchesLastUpdatedAt: string | null;
  matchesUnavailable: boolean;
  newsUnavailable: boolean;
};

export type SiteSearchResponse = {
  query: string;
  type: SearchResultType;
  broadcast: BroadcastPlatformFilter;
  broadcastOverrides: BroadcastOverrideTable;
  competitions: Competition[];
  teams: PublicTeamSummary[];
  fixtures: PublicOverviewFixture[];
  news: PublicNewsArticle[];
  newsIntelligence: Record<string, ArticleIntelligenceSummary>;
  guides: EditorialGuide[];
  counts: {
    competitions: number;
    teams: number;
    fixtures: number;
    news: number;
    guides: number;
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
    raw === "news" ||
    raw === "guides"
  ) {
    return raw;
  }
  return "all";
}

export async function runSiteSearch(
  rawQuery: string,
  rawType: string = "all",
  rawBroadcast: string = "all",
): Promise<SiteSearchResponse> {
  const query = sanitizeSearchQuery(rawQuery);
  const type = sanitizeSearchType(rawType);
  const broadcast = sanitizeBroadcastFilter(rawBroadcast);

  const reads = await deployedReads();
  const guidesEnabled = !reads.isFailClosed && reads.guides;

  const [fixturesResult, newsResult, broadcastLoad, publishedGuides] =
    await Promise.all([
      listAllUpcomingFixtures(500),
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
      loadBroadcastOverridesFromD1({ readsOverride: reads }),
      // Strictly skip D1 guide query when guides flag is off or fail-closed
      guidesEnabled
        ? listPublishedGuidesServer({ readsOverride: reads })
        : Promise.resolve([] as EditorialGuide[]),
    ]);
  const broadcastOverrides =
    toSerializableBroadcastOverrides(broadcastLoad.overrides) ?? {};

  const syncedTeamsResult =
    fixturesResult.unavailable || fixturesResult.readState === "disabled"
      ? { teams: [] as PublicTeamSummary[], unavailable: fixturesResult.unavailable }
      : await listSyncedTeams(fixturesResult.fixtures, 300);

  const scope: SiteSearchScope = {
    competitionsTotal: COMPETITIONS.length,
    fixturesScanned: fixturesResult.fixtures.length,
    teamsScanned: syncedTeamsResult.teams.length,
    newsScanned: newsResult.articles.length,
    guidesScanned: publishedGuides.length,
    guidesEnabled,
    matchesReadState: fixturesResult.readState,
    matchesAttribution: fixturesResult.attribution,
    matchesLastUpdatedAt:
      fixturesResult.lastDataReceivedAt ?? fixturesResult.lastSyncedAt,
    matchesUnavailable: fixturesResult.unavailable,
    newsUnavailable: newsResult.unavailable,
  };

  if (!query && broadcast === "all") {
    return {
      query,
      type,
      broadcast,
      broadcastOverrides,
      competitions: [],
      teams: [],
      fixtures: [],
      news: [],
      newsIntelligence: {},
      guides: [],
      counts: {
        competitions: 0,
        teams: 0,
        fixtures: 0,
        news: 0,
        guides: 0,
        total: 0,
      },
      visibleCount: 0,
      scope,
    };
  }

  const competitions = query ? searchCompetitions(query) : [];
  const teams = query ? searchTeams(query, syncedTeamsResult.teams) : [];
  const baseFixtures = query
    ? searchFixtures(query, fixturesResult.fixtures)
    : fixturesResult.fixtures.slice(0, 60);
  const fixtures = filterFixturesByBroadcastPlatform(
    baseFixtures,
    broadcast,
    broadcastOverrides,
  ).slice(0, 30);
  const news = query ? searchNewsArticles(query, newsResult.articles) : [];
  const guides =
    guidesEnabled && query
      ? searchEditorialGuides(query, publishedGuides)
      : [];

  const visibleCompetitions =
    type === "all" || type === "competitions" ? competitions : [];
  const visibleTeams = type === "all" || type === "teams" ? teams : [];
  const visibleFixtures = type === "all" || type === "fixtures" ? fixtures : [];
  const visibleNews = type === "all" || type === "news" ? news : [];
  const visibleGuides =
    guidesEnabled && (type === "all" || type === "guides") ? guides : [];
  const visibleNewsIntelligence: Record<string, ArticleIntelligenceSummary> = {};
  for (const item of visibleNews) {
    if (newsResult.intelligenceByArticleId[item.id]) {
      visibleNewsIntelligence[item.id] = newsResult.intelligenceByArticleId[item.id];
    }
  }

  return {
    query,
    type,
    broadcast,
    broadcastOverrides,
    competitions: visibleCompetitions,
    teams: visibleTeams,
    fixtures: visibleFixtures,
    news: visibleNews,
    newsIntelligence: visibleNewsIntelligence,
    guides: visibleGuides,
    counts: {
      competitions: competitions.length,
      teams: teams.length,
      fixtures: fixtures.length,
      news: news.length,
      guides: guides.length,
      total:
        competitions.length +
        teams.length +
        fixtures.length +
        news.length +
        guides.length,
    },
    visibleCount:
      visibleCompetitions.length +
      visibleTeams.length +
      visibleFixtures.length +
      visibleNews.length +
      visibleGuides.length,
    scope,
  };
}

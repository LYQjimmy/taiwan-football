import type { Metadata } from "next";
import Link from "next/link";
import { isPublicNewsNavEnabled } from "../../db";
import {
  COMPETITION_CATEGORIES,
  COMPETITIONS,
  getCompetitionBySlug,
} from "../../lib/matches/catalog";
import {
  isValidDateKey,
  taipeiDateKey,
} from "../../lib/matches/normalize";
import { evaluateMatchFreshness } from "../../lib/matches/freshness";
import { toSerializableBroadcastOverrides } from "../../lib/matches/broadcast";
import { loadBroadcastOverridesFromD1 } from "../../lib/matches/broadcast.server";
import { listAllUpcomingFixtures } from "../../lib/matches/public.server";
import { displayTeamName } from "../../lib/matches/team-names";
import {
  listPublishedNewsWithIntelligence,
  type PublicNewsArticle,
} from "../../lib/news/public.server";
import type { ArticleIntelligenceSummary } from "../../lib/news/intelligence/presentation";
import {
  absoluteUrl,
  buildSportsEventListJsonLd,
  defaultOgImage,
  getRobotsMetadata,
  SITE_NAME,
} from "../../lib/seo";
import JsonLd from "../JsonLd";
import { CompetitionBadge } from "../components/CompetitionBadge";
import { FavoriteCompetitionButton } from "../components/FavoriteButtons";
import {
  MatchCentreBoard,
  type ScheduleViewMode,
} from "../components/MatchCentreBoard";
import SiteNav from "../SiteNav";

export const dynamic = "force-dynamic";

const matchesUrl = absoluteUrl("/matches");
const description = "瀏覽五大聯賽、歐洲俱樂部賽事與國家隊賽事的跨聯賽未來賽程與台灣開賽時間。";

export const metadata: Metadata = {
  title: "比賽中心",
  description,
  alternates: { canonical: matchesUrl },
  robots: getRobotsMetadata(),
  openGraph: {
    type: "website",
    locale: "zh_TW",
    url: matchesUrl,
    siteName: SITE_NAME,
    title: `比賽中心｜${SITE_NAME}`,
    description,
    images: [defaultOgImage(`比賽中心｜${SITE_NAME}`)],
  },
  twitter: {
    card: "summary_large_image",
    title: `比賽中心｜${SITE_NAME}`,
    description,
    images: [absoluteUrl("/og.png")],
  },
};

type SearchParams = Record<string, string | string[] | undefined>;

function readParam(params: SearchParams, key: string): string {
  const value = params[key];
  return typeof value === "string" ? value.trim().slice(0, 80) : "";
}

export default async function MatchesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const todayKey = taipeiDateKey(new Date());
  const rawView = readParam(params, "view");
  const rawDate = readParam(params, "date");
  const rawCompetition = readParam(params, "competition");
  const rawTeam = readParam(params, "team").toLowerCase();

  const validCompetition = getCompetitionBySlug(rawCompetition)?.slug ?? "";
  const validDate = isValidDateKey(rawDate) ? rawDate : todayKey;

  const [result, newsNavEnabled, broadcastLoad] = await Promise.all([
    listAllUpcomingFixtures(500),
    isPublicNewsNavEnabled(),
    loadBroadcastOverridesFromD1(),
  ]);
  const broadcastOverrides = toSerializableBroadcastOverrides(
    broadcastLoad.overrides,
  );
  let publishedNews: PublicNewsArticle[] = [];
  let newsIntelligence: Record<string, ArticleIntelligenceSummary> = {};
  if (newsNavEnabled) {
    try {
      const loaded = await listPublishedNewsWithIntelligence({ limit: 18 });
      publishedNews = loaded.articles;
      newsIntelligence = loaded.intelligenceByArticleId;
    } catch {
      publishedNews = [];
    }
  }
  const freshness = evaluateMatchFreshness(
    result.lastSyncedAt,
    result.lastDataReceivedAt,
    Date.now(),
  );
  const hasTodayFixtures = result.fixtures.some(
    (fixture) => taipeiDateKey(fixture.kickoffAt) === todayKey,
  );

  let initialView: ScheduleViewMode = hasTodayFixtures ? "today" : "upcoming";
  if (rawView === "today" || rawView === "week" || rawView === "upcoming" || rawView === "date") {
    initialView = rawView;
  } else if (isValidDateKey(rawDate)) {
    initialView = rawDate === todayKey ? "today" : "date";
  } else if (rawTeam || validCompetition) {
    initialView = "upcoming";
  }

  const sportsEventsJsonLd =
    !result.unavailable && result.readState === "ready" && result.fixtures.length > 0
      ? buildSportsEventListJsonLd(
          result.fixtures.map((fixture) => ({
            id: fixture.id,
            kickoffAt: fixture.kickoffAt,
            status: fixture.status,
            homeTeamName: displayTeamName(fixture.homeTeam),
            awayTeamName: displayTeamName(fixture.awayTeam),
            competitionNameZh: fixture.competition.nameZh,
            competitionShortName: fixture.competition.shortName,
            competitionSlug: fixture.competition.slug,
          })),
          "/matches",
          "跨聯賽未來足球賽程",
          20,
        )
      : null;

  return (
    <>
      {sportsEventsJsonLd ? <JsonLd data={sportsEventsJsonLd} /> : null}
      <main>
      <SiteNav active="matches" />
      <header className="hero hero--matches">
        <div className="hero__inner">
          <p className="eyebrow">FOOTBALL 101 · MATCH CENTRE</p>
          <h1>比賽中心</h1>
          <p className="matches-hero__intro">
            跨聯賽查看今日與未來賽程，所有開賽時間統一換算為台灣時間，並支援收藏與單場行事曆匯出。
          </p>
          <div className="hero-actions">
            <a className="hero-btn hero-btn--primary" href="#cross-league-schedule">
              跨聯賽賽程總覽
            </a>
            <a className="hero-btn hero-btn--ghost" href="#competition-directory">
              依賽事瀏覽（13 項）
            </a>
            <Link className="hero-btn hero-btn--ghost" href="/my-football">
              My Football
            </Link>
          </div>
          <div className="hero__rule" aria-hidden="true">
            <span />
          </div>
        </div>
      </header>

      <div className="matches-shell">
        <MatchCentreBoard
          fixtures={result.fixtures}
          unavailable={result.unavailable}
          readState={result.readState}
          attribution={result.attribution}
          todayKey={todayKey}
          lastSyncedAt={result.lastSyncedAt}
          lastDataReceivedAt={result.lastDataReceivedAt}
          freshness={freshness}
          initialView={initialView}
          initialDate={validDate}
          initialCompetition={validCompetition}
          initialTeam={rawTeam}
          relatedNews={publishedNews}
          relatedNewsIntel={newsIntelligence}
          newsNavEnabled={newsNavEnabled}
          broadcastOverrides={broadcastOverrides}
        />

        <div id="competition-directory" className="competition-directory">
          {COMPETITION_CATEGORIES.map((category, categoryIndex) => (
            <section className="competition-section" key={category.id}>
              <div className="competition-section__heading">
                <span>{String(categoryIndex + 1).padStart(2, "0")}</span>
                <h2>{category.label}</h2>
              </div>
              <div className="competition-grid">
                {COMPETITIONS.filter(
                  (competition) => competition.category === category.id,
                ).map((competition) => (
                  <div className="competition-card-wrap" key={competition.id}>
                    <Link
                      className="competition-card"
                      href={`/matches/${competition.slug}`}
                    >
                      <span className="competition-card__logo competition-card__logo--badge">
                        <CompetitionBadge
                          slug={competition.slug}
                          fallbackCode={competition.footballDataCode}
                          size={72}
                        />
                      </span>
                      <span className="competition-card__copy">
                        <strong>{competition.shortName}</strong>
                        <small>{competition.name}</small>
                      </span>
                      <span className="competition-card__arrow" aria-hidden="true">
                        ↗
                      </span>
                    </Link>
                    <div className="competition-card__fav">
                      <FavoriteCompetitionButton
                        slug={competition.slug}
                        label={competition.shortName}
                        compact
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </main>
    </>
  );
}

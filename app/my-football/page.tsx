import type { Metadata } from "next";
import { toSerializableBroadcastOverrides } from "../../lib/matches/broadcast";
import { loadBroadcastOverridesFromD1 } from "../../lib/matches/broadcast.server";
import { taipeiDateKey } from "../../lib/matches/normalize";
import {
  listAllUpcomingFixtures,
  listSyncedTeams,
} from "../../lib/matches/public.server";
import type { PublicTeamSummary } from "../../lib/matches/types";
import {
  listPublishedNewsWithIntelligence,
  type PublicNewsArticle,
} from "../../lib/news/public.server";
import type { ArticleIntelligenceSummary } from "../../lib/news/intelligence/presentation";
import { absoluteUrl, SITE_NAME } from "../../lib/seo";
import { MyFootballClient } from "../components/MyFootballClient";
import SiteNav from "../SiteNav";

export const dynamic = "force-dynamic";

const myFootballUrl = absoluteUrl("/my-football");

export const metadata: Metadata = {
  title: "My Football",
  description: "免登入帳號，使用瀏覽器本機收藏追蹤你的足球聯賽與球隊近期台灣時間賽程。",
  alternates: { canonical: myFootballUrl },
  robots: {
    index: false,
    follow: true,
    nocache: true,
  },
  openGraph: {
    type: "website",
    locale: "zh_TW",
    url: myFootballUrl,
    siteName: SITE_NAME,
    title: `My Football｜${SITE_NAME}`,
  },
};

export default async function MyFootballPage() {
  const [fixturesResult, newsResult, broadcastLoad] = await Promise.all([
    listAllUpcomingFixtures(500),
    listPublishedNewsWithIntelligence({ limit: 18 })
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
    loadBroadcastOverridesFromD1(),
  ]);
  const broadcastOverrides = toSerializableBroadcastOverrides(
    broadcastLoad.overrides,
  );

  const syncedTeamsResult =
    fixturesResult.unavailable || fixturesResult.readState === "disabled"
      ? { teams: [] as PublicTeamSummary[], unavailable: fixturesResult.unavailable }
      : await listSyncedTeams(fixturesResult.fixtures, 300);

  const todayKey = taipeiDateKey(new Date());

  return (
    <main>
      <SiteNav active="my-football" />
      <header className="hero hero--my-football">
        <div className="hero__inner">
          <p className="eyebrow">MY FOOTBALL · LOCAL PREFERENCES</p>
          <h1>My Football</h1>
          <p className="matches-hero__intro">
            集中查看你收藏的球隊與聯賽近期賽事（台灣時間），並可單場匯出至行事曆。所有設定只儲存在本機瀏覽器。
          </p>
          <div className="hero__rule" aria-hidden="true">
            <span />
          </div>
        </div>
      </header>

      <MyFootballClient
        fixtures={fixturesResult.fixtures}
        syncedTeams={syncedTeamsResult.teams}
        news={newsResult.articles}
        newsIntelligence={newsResult.intelligenceByArticleId}
        todayKey={todayKey}
        matchesUnavailable={fixturesResult.unavailable}
        matchesReadState={fixturesResult.readState}
        matchesAttribution={fixturesResult.attribution}
        matchesLastUpdatedAt={
          fixturesResult.lastDataReceivedAt ?? fixturesResult.lastSyncedAt
        }
        newsUnavailable={newsResult.unavailable}
        broadcastOverrides={broadcastOverrides}
      />
    </main>
  );
}

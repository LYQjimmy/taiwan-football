import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isPublicNewsNavEnabled } from "../../../db";
import {
  classifyTaipeiViewingSlot,
  resolveTaiwanBroadcast,
  type BroadcastOverrideTable,
} from "../../../lib/matches/broadcast";
import { loadBroadcastOverridesFromD1 } from "../../../lib/matches/broadcast.server";
import { COMPETITIONS, getCompetitionBySlug } from "../../../lib/matches/catalog";
import {
  formatTaipeiDateHeading,
  formatTaipeiKickoff,
  isValidDateKey,
  shiftTaipeiDateKey,
  taipeiDateKey,
} from "../../../lib/matches/normalize";
import { listUpcomingFixtures } from "../../../lib/matches/public.server";
import { displayTeamName } from "../../../lib/matches/team-names";
import type { PublicFixture } from "../../../lib/matches/types";
import {
  listPublishedNewsWithIntelligence,
  type PublicNewsArticle,
} from "../../../lib/news/public.server";
import type { ArticleIntelligenceSummary } from "../../../lib/news/intelligence/presentation";
import { normalizeSearchText } from "../../../lib/search-utils";
import {
  absoluteUrl,
  buildSportsEventListJsonLd,
  defaultOgImage,
  getRobotsMetadata,
  SITE_NAME,
} from "../../../lib/seo";
import JsonLd from "../../JsonLd";
import { CalendarExportButton } from "../../components/CalendarExportButton";
import {
  FavoriteCompetitionButton,
  FavoriteTeamButton,
} from "../../components/FavoriteButtons";
import { RelatedNewsSlot } from "../../components/RelatedNewsSlot";
import { TeamBadge } from "../../components/TeamBadge";
import SiteNav from "../../SiteNav";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;
type PageProps = {
  params: Promise<{ competition: string }>;
  searchParams: Promise<SearchParams>;
};

const statusLabels: Partial<Record<PublicFixture["status"], string>> = {
  postponed: "延期",
  cancelled: "取消",
  suspended: "暫停",
};

export function generateStaticParams() {
  return COMPETITIONS.map((competition) => ({ competition: competition.slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { competition: slug } = await params;
  const competition = getCompetitionBySlug(slug);
  if (!competition) return {};
  const title = `${competition.shortName}比賽`;
  const broadcastLoad = await loadBroadcastOverridesFromD1();
  const broadcast = resolveTaiwanBroadcast(
    { competitionSlug: competition.slug },
    broadcastLoad.status === "read_error"
      ? { ...broadcastLoad.overrides, unavailable: true }
      : broadcastLoad.overrides,
  );
  const description =
    broadcastLoad.status === "read_error" ||
    broadcast.verifiedLevel === "temporarily_unavailable"
      ? `查看${competition.nameZh}即將進行的比賽日期與台灣開賽時間（台灣轉播資訊暫時無法確認，請以官方賽前節目表為準）。`
      : `查看${competition.nameZh}即將進行的比賽日期、台灣開賽時間與轉播參考（${broadcast.shortLabelZh}）。`;
  const url = absoluteUrl(`/matches/${competition.slug}`);
  return {
    title,
    description,
    alternates: { canonical: url },
    robots: getRobotsMetadata(),
    openGraph: {
      type: "website",
      locale: "zh_TW",
      url,
      siteName: SITE_NAME,
      title: `${title}｜${SITE_NAME}`,
      description,
      images: [defaultOgImage(`${title}｜${SITE_NAME}`)],
    },
    twitter: {
      card: "summary_large_image",
      title: `${title}｜${SITE_NAME}`,
      description,
      images: [absoluteUrl("/og.png")],
    },
  };
}

function Team({ team }: { team: PublicFixture["homeTeam"] }) {
  const displayName = displayTeamName(team);
  return (
    <div className="match-team">
      <TeamBadge
        name={team.name}
        nameZh={team.nameZh}
        logoUrl={team.logoUrl}
        size={38}
      />
      <span className="match-team__name">
        <strong>{displayName}</strong>
      </span>
      <FavoriteTeamButton
        name={team.name}
        nameZh={displayName !== team.name ? displayName : team.nameZh}
        compact
      />
    </div>
  );
}

function MatchCard({
  fixture,
  competition,
  broadcastOverrides,
}: {
  fixture: PublicFixture;
  competition: { slug: string; shortName: string; nameZh: string };
  broadcastOverrides?: BroadcastOverrideTable;
}) {
  const kickoff = formatTaipeiKickoff(fixture.kickoffAt);
  const status = statusLabels[fixture.status];
  const homeDisplay = displayTeamName(fixture.homeTeam);
  const awayDisplay = displayTeamName(fixture.awayTeam);
  const broadcast = resolveTaiwanBroadcast(
    {
      competitionSlug: competition.slug,
      fixtureId: fixture.id,
    },
    broadcastOverrides,
  );
  const viewingSlot = classifyTaipeiViewingSlot(fixture.kickoffAt);
  return (
    <article className="match-card">
      <div className="match-card__body">
        <div className="match-card__teams">
          <Team team={fixture.homeTeam} />
          <Team team={fixture.awayTeam} />
        </div>
        <div className="match-card__viewing" aria-label="台灣轉播與觀賽時段參考">
          <span
            className="match-broadcast-pill"
            title={`${broadcast.fullLabelZh}（${broadcast.disclaimerZh}）`}
          >
            轉播：{broadcast.shortLabelZh}
          </span>
          <span
            className={`match-slot-pill match-slot-pill--${viewingSlot.kind}`}
            title={viewingSlot.hintZh}
          >
            {viewingSlot.labelZh}
          </span>
        </div>
      </div>
      <div className="match-card__schedule">
        <time dateTime={fixture.kickoffAt}>{kickoff.date}</time>
        {status ? <strong className="match-status">{status}</strong> : <strong>{kickoff.time}</strong>}
        <CalendarExportButton
          compact
          fixture={{
            id: fixture.id,
            kickoffAt: fixture.kickoffAt,
            status: fixture.status,
            round: fixture.round,
            competitionNameZh: competition.nameZh,
            competitionShortName: competition.shortName,
            competitionSlug: competition.slug,
            homeTeamName: homeDisplay,
            awayTeamName: awayDisplay,
            broadcastNote: `${broadcast.fullLabelZh}（${broadcast.disclaimerZh}）`,
          }}
        />
        <Link
          className="match-detail-link"
          href={`/matches/${competition.slug}/${fixture.id}`}
        >
          詳情 →
        </Link>
      </div>
    </article>
  );
}

function formatTaipeiSync(value: string) {
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export default async function CompetitionMatchesPage({
  params,
  searchParams,
}: PageProps) {
  const { competition: slug } = await params;
  const query = await searchParams;
  const competition = getCompetitionBySlug(slug);
  if (!competition) notFound();

  const [result, newsNavEnabled, broadcastLoad] = await Promise.all([
    listUpcomingFixtures(competition.slug),
    isPublicNewsNavEnabled(),
    loadBroadcastOverridesFromD1(),
  ]);
  const broadcastOverrides = broadcastLoad.overrides;
  let relatedNews: PublicNewsArticle[] = [];
  let relatedNewsIntel: Record<string, ArticleIntelligenceSummary> = {};
  if (newsNavEnabled) {
    try {
      const loadedNews = await listPublishedNewsWithIntelligence({ limit: 12 });
      const compTokens = [
        competition.shortName,
        competition.name,
        competition.nameZh,
        competition.slug,
      ]
        .map(normalizeSearchText)
        .filter((token) => token.length >= 2);
      const fixtureTeamTokens = [
        ...new Set(
          result.fixtures.flatMap((f) => [
            normalizeSearchText(f.homeTeam.name),
            normalizeSearchText(displayTeamName(f.homeTeam)),
            normalizeSearchText(f.awayTeam.name),
            normalizeSearchText(displayTeamName(f.awayTeam)),
          ]),
        ),
      ].filter((token) => token.length >= 2);
      const matchTokens = [...compTokens, ...fixtureTeamTokens];
      relatedNews = loadedNews.articles.filter((article) => {
        const hay = normalizeSearchText(
          [
            article.title,
            article.summary,
            ...article.competitions,
            ...article.clubs,
            ...article.players,
          ].join(" "),
        );
        return matchTokens.some((token) => hay.includes(token));
      });
      relatedNewsIntel = loadedNews.intelligenceByArticleId;
    } catch {
      relatedNews = [];
    }
  }
  const todayKey = taipeiDateKey(new Date());
  const weekEndKey = shiftTaipeiDateKey(todayKey, 6);
  const rawRange = typeof query.range === "string" ? query.range.trim() : "";
  const rawDate = typeof query.date === "string" ? query.date.trim() : "";
  const selectedDate = isValidDateKey(rawDate) ? rawDate : "";
  const activeRange = selectedDate
    ? "date"
    : rawRange === "today" || rawRange === "week"
      ? rawRange
      : "all";

  const filteredFixtures = result.fixtures.filter((fixture) => {
    const dayKey = taipeiDateKey(fixture.kickoffAt);
    if (activeRange === "today") return dayKey === todayKey;
    if (activeRange === "week") return dayKey >= todayKey && dayKey <= weekEndKey;
    if (activeRange === "date" && selectedDate) return dayKey === selectedDate;
    return true;
  });

  const hasActiveDateFilter = activeRange !== "all";
  const stale = result.lastSyncedAt !== null &&
    Date.now() - Date.parse(result.lastSyncedAt) > 24 * 60 * 60 * 1000;
  const lastSynced = result.lastSyncedAt
    ? formatTaipeiSync(result.lastSyncedAt)
    : null;
  const lastDataReceived = result.lastDataReceivedAt
    ? formatTaipeiSync(result.lastDataReceivedAt)
    : null;
  const emptyTitle =
    result.readState === "disabled"
      ? "賽程功能尚未啟用"
      : result.unavailable
        ? "賽程資料暫時無法載入"
        : result.readState === "error"
          ? "賽程同步失敗或資料異常"
          : hasActiveDateFilter && result.fixtures.length > 0
            ? activeRange === "today"
              ? `今日（${formatTaipeiDateHeading(todayKey)}）沒有${competition.shortName}賽事`
              : activeRange === "date" && selectedDate
                ? `${formatTaipeiDateHeading(selectedDate)} 沒有${competition.shortName}賽事`
                : `未來 7 天內沒有${competition.shortName}賽事`
            : result.lastSyncedAt === null
              ? "尚未同步"
              : "目前尚未有未來賽程";
  const emptyBody =
    result.readState === "disabled"
      ? "目前為賽制指南模式，動態賽程同步尚未開放；你仍可瀏覽賽事導讀與其他靜態內容。"
      : result.unavailable
        ? "既有網站其他內容仍可正常使用，請稍後再試。"
        : result.readState === "error"
          ? "最近一次賽程同步未成功，目前暫無可顯示場次；既有網站其他內容仍可正常使用，請稍後再試。"
          : hasActiveDateFilter && result.fixtures.length > 0
            ? `目前共收錄 ${result.fixtures.length} 場未來賽程，請切換為全部未來賽程查看。`
            : result.lastSyncedAt === null
              ? "此賽事尚未完成首次完整同步，請先查看主辦單位的公告。"
              : "上次同步未取得未來場次，請以主辦單位公布的賽程為準。";

  const compBroadcast = resolveTaiwanBroadcast(
    { competitionSlug: competition.slug },
    broadcastOverrides,
  );
  const sportsEventsJsonLd =
    !result.unavailable && result.readState === "ready" && filteredFixtures.length > 0
      ? buildSportsEventListJsonLd(
          filteredFixtures.map((fixture) => ({
            id: fixture.id,
            kickoffAt: fixture.kickoffAt,
            status: fixture.status,
            homeTeamName: displayTeamName(fixture.homeTeam),
            awayTeamName: displayTeamName(fixture.awayTeam),
            competitionNameZh: competition.nameZh,
            competitionShortName: competition.shortName,
            competitionSlug: competition.slug,
          })),
          `/matches/${competition.slug}`,
          `${competition.nameZh}近期賽程`,
        )
      : null;

  return (
    <>
      {sportsEventsJsonLd ? <JsonLd data={sportsEventsJsonLd} /> : null}
      <main>
      <SiteNav active="matches" />
      <header className="hero hero--match-list">
        <div className="hero__inner">
          <p className="eyebrow">MATCH CENTRE · {competition.name.toUpperCase()}</p>
          <h1>{competition.shortName}比賽</h1>
          <p className="matches-hero__intro">{competition.nameZh}未來賽程，時間已換算為台灣時間。賽程非即時更新。</p>
          <p className="matches-broadcast-banner">
            台灣合法轉播參考：<strong>{compBroadcast.fullLabelZh}</strong>（{compBroadcast.disclaimerZh}）
          </p>
          <div className="hero-actions">
            <FavoriteCompetitionButton
              slug={competition.slug}
              label={competition.shortName}
            />
            <Link className="hero-btn hero-btn--ghost" href="/matches">
              跨聯賽總覽
            </Link>
          </div>
          <div className="hero__rule" aria-hidden="true"><span /></div>
        </div>
      </header>

      <div className="match-list-shell">
        <nav className="competition-tabs" aria-label="選擇賽事">
          <Link href="/matches">全部賽事</Link>
          {COMPETITIONS.map((item) => (
            <Link
              aria-current={item.slug === competition.slug ? "page" : undefined}
              className={item.slug === competition.slug ? "is-active" : undefined}
              href={`/matches/${item.slug}`}
              key={item.id}
            >
              {item.shortName}
            </Link>
          ))}
        </nav>

        <div className="match-list-heading">
          <div>
            <p className="eyebrow eyebrow--dark">UPCOMING FIXTURES</p>
            <h2>即將進行</h2>
          </div>
          {result.unavailable || result.readState === "disabled" ? null : (
            <div className="match-list-meta">
              <p>{lastSynced ? `完整同步：${lastSynced}` : "完整同步：尚未同步"}</p>
              {lastDataReceived ? <p>資料更新：{lastDataReceived}</p> : null}
              {result.attribution ? <p className="match-attribution">{result.attribution}</p> : null}
              {stale ? <p>距上次完整同步已超過 24 小時，請以主辦單位公告為準。</p> : null}
              {!lastSynced && result.fixtures.length > 0 ? <p>僅有部分資料，賽程可能不完整。</p> : null}
            </div>
          )}
        </div>

        {!result.unavailable && result.fixtures.length > 0 ? (
          <div className="comp-date-bar" aria-label="篩選比賽日期">
            <div className="comp-date-bar__links">
              <Link
                className={activeRange === "all" ? "is-active" : undefined}
                href={`/matches/${competition.slug}`}
              >
                全部未來 ({result.fixtures.length})
              </Link>
              <Link
                className={activeRange === "today" ? "is-active" : undefined}
                href={`/matches/${competition.slug}?range=today`}
              >
                今日賽事
              </Link>
              <Link
                className={activeRange === "week" ? "is-active" : undefined}
                href={`/matches/${competition.slug}?range=week`}
              >
                未來 7 天
              </Link>
            </div>
            <form className="comp-date-bar__form" action={`/matches/${competition.slug}`} method="get">
              <label>
                <span className="sr-only">指定日期</span>
                <input type="date" name="date" defaultValue={selectedDate || todayKey} />
              </label>
              <button type="submit">查詢日期</button>
              {hasActiveDateFilter ? (
                <Link className="comp-date-bar__clear" href={`/matches/${competition.slug}`}>
                  清除
                </Link>
              ) : null}
            </form>
          </div>
        ) : null}

        {filteredFixtures.length ? (
          <div className="match-grid">
            {filteredFixtures.map((fixture) => (
              <MatchCard
                fixture={fixture}
                competition={{
                  slug: competition.slug,
                  shortName: competition.shortName,
                  nameZh: competition.nameZh,
                }}
                broadcastOverrides={broadcastOverrides}
                key={fixture.id}
              />
            ))}
          </div>
        ) : (
          <div className="match-empty">
            <strong>{emptyTitle}</strong>
            <p>{emptyBody}</p>
            {hasActiveDateFilter && result.fixtures.length > 0 ? (
              <div className="empty-actions">
                <Link className="btn-primary" href={`/matches/${competition.slug}`}>
                  顯示全部未來賽程
                </Link>
              </div>
            ) : null}
          </div>
        )}

        <RelatedNewsSlot
          heading={`${competition.shortName}相關轉會與動態`}
          articles={relatedNews}
          intelligenceByArticleId={relatedNewsIntel}
          newsEnabled={newsNavEnabled}
          maxItems={3}
        />
      </div>
    </main>
    </>
  );
}

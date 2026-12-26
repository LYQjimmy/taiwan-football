import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { COMPETITIONS, getCompetitionBySlug } from "../../../lib/matches/catalog";
import { formatTaipeiKickoff } from "../../../lib/matches/normalize";
import { listUpcomingFixtures } from "../../../lib/matches/public.server";
import type { PublicFixture } from "../../../lib/matches/types";
import { absoluteUrl, getRobotsMetadata, SITE_NAME } from "../../../lib/seo";
import SiteNav from "../../SiteNav";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ competition: string }> };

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
  const description = `查看${competition.nameZh}即將進行的比賽日期、星期與台灣開賽時間。`;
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
      images: [],
    },
    twitter: {
      card: "summary",
      title: `${title}｜${SITE_NAME}`,
      description,
      images: [],
    },
  };
}

function Team({ team }: {
  team: PublicFixture["homeTeam"];
}) {
  const displayName = team.nameZh ?? team.name;
  return (
    <div className="match-team">
      <span className="match-team__logo">
        <span aria-hidden="true">{Array.from(displayName)[0]}</span>
      </span>
      <span className="match-team__name">
        <strong>{displayName}</strong>
      </span>
    </div>
  );
}

function MatchCard({ fixture }: { fixture: PublicFixture }) {
  const kickoff = formatTaipeiKickoff(fixture.kickoffAt);
  const status = statusLabels[fixture.status];
  return (
    <article className="match-card">
      <div className="match-card__teams">
        <Team team={fixture.homeTeam} />
        <Team team={fixture.awayTeam} />
      </div>
      <div className="match-card__schedule">
        <time dateTime={fixture.kickoffAt}>{kickoff.date}</time>
        {status ? <strong className="match-status">{status}</strong> : <strong>{kickoff.time}</strong>}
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

export default async function CompetitionMatchesPage({ params }: PageProps) {
  const { competition: slug } = await params;
  const competition = getCompetitionBySlug(slug);
  if (!competition) notFound();
  const result = await listUpcomingFixtures(competition.slug);
  const stale = result.lastSyncedAt !== null &&
    Date.now() - Date.parse(result.lastSyncedAt) > 24 * 60 * 60 * 1000;
  const lastSynced = result.lastSyncedAt
    ? formatTaipeiSync(result.lastSyncedAt)
    : null;
  const lastDataReceived = result.lastDataReceivedAt
    ? formatTaipeiSync(result.lastDataReceivedAt)
    : null;
  const emptyTitle = result.unavailable
    ? "賽程資料暫時無法載入"
    : result.lastSyncedAt === null
      ? "尚未同步"
      : "目前尚未有未來賽程";
  const emptyBody = result.unavailable
    ? "既有網站其他內容仍可正常使用，請稍後再試。"
    : result.lastSyncedAt === null
      ? "此賽事尚未完成首次完整同步，請先查看主辦單位的公告。"
      : "上次同步未取得未來場次，請以主辦單位公布的賽程為準。";

  return (
    <main>
      <SiteNav active="matches" />
      <header className="hero hero--match-list">
        <div className="hero__inner">
          <p className="eyebrow">MATCH CENTRE · {competition.name.toUpperCase()}</p>
          <h1>{competition.shortName}比賽</h1>
          <p className="matches-hero__intro">{competition.nameZh}未來賽程，時間已換算為台灣時間。賽程非即時更新。</p>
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
          {result.unavailable ? null : (
            <div className="match-list-meta">
              <p>{lastSynced ? `完整同步：${lastSynced}` : "完整同步：尚未同步"}</p>
              {lastDataReceived ? <p>資料更新：{lastDataReceived}</p> : null}
              {stale ? <p>距上次完整同步已超過 24 小時，請以主辦單位公告為準。</p> : null}
              {!lastSynced && result.fixtures.length > 0 ? <p>僅有部分資料，賽程可能不完整。</p> : null}
            </div>
          )}
        </div>

        {result.fixtures.length ? (
          <div className="match-grid">
            {result.fixtures.map((fixture) => <MatchCard fixture={fixture} key={fixture.id} />)}
          </div>
        ) : (
          <div className="match-empty">
            <strong>{emptyTitle}</strong>
            <p>{emptyBody}</p>
          </div>
        )}
      </div>
    </main>
  );
}

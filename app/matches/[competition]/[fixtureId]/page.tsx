import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { deployedReads } from "../../../../db";
import {
  EDITORIAL_CATEGORY_LABELS_ZH,
} from "../../../../lib/editorial/guides";
import { listPublishedGuidesServer } from "../../../../lib/editorial/guides.server";
import {
  classifyTaipeiViewingSlot,
  resolveTaiwanBroadcast,
} from "../../../../lib/matches/broadcast";
import { loadBroadcastOverridesFromD1 } from "../../../../lib/matches/broadcast.server";
import { getCompetitionBySlug } from "../../../../lib/matches/catalog";
import {
  FIXTURE_STATUS_LABELS,
  formatTaipeiDateTime,
  formatTaipeiKickoff,
} from "../../../../lib/matches/normalize";
import { getPublicFixtureDetail } from "../../../../lib/matches/public.server";
import { displayTeamName } from "../../../../lib/matches/team-names";
import type { PublicOverviewFixture } from "../../../../lib/matches/types";
import {
  absoluteUrl,
  buildSingleSportsEventJsonLd,
  defaultOgImage,
  getRobotsMetadata,
  SITE_NAME,
} from "../../../../lib/seo";
import JsonLd from "../../../JsonLd";
import { CalendarExportButton } from "../../../components/CalendarExportButton";
import { CompetitionBadge } from "../../../components/CompetitionBadge";
import {
  FavoriteCompetitionButton,
  FavoriteTeamButton,
} from "../../../components/FavoriteButtons";
import { MatchShareButton } from "../../../components/MatchShareButton";
import { TeamBadge } from "../../../components/TeamBadge";
import SiteNav from "../../../SiteNav";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ competition: string; fixtureId: string }>;
};

function formatKickoffCountdown(
  kickoffAt: string,
  status: PublicOverviewFixture["status"],
  nowMs: number = Date.now(),
): { labelZh: string; tone: "upcoming" | "soon" | "disrupted" | "past" } {
  const disruptionLabel = FIXTURE_STATUS_LABELS[status];
  if (disruptionLabel) {
    return { labelZh: `賽事狀態：${disruptionLabel}`, tone: "disrupted" };
  }
  const targetMs = Date.parse(kickoffAt);
  if (!Number.isFinite(targetMs)) {
    return { labelZh: "開賽時間待主辦單位確認", tone: "upcoming" };
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return { labelZh: "已進入或超過預定開賽時間", tone: "past" };
  }
  const totalMinutes = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days >= 1) {
    return {
      labelZh: `距離開賽還有 ${days} 天 ${hours} 小時`,
      tone: "upcoming",
    };
  }
  if (hours >= 1) {
    return {
      labelZh: `距離開賽還有 ${hours} 小時 ${minutes} 分`,
      tone: "soon",
    };
  }
  return {
    labelZh: `即將開踢（約 ${Math.max(1, minutes)} 分鐘後）`,
    tone: "soon",
  };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { competition: slug, fixtureId } = await params;
  const competition = getCompetitionBySlug(slug);
  if (!competition) {
    return { title: "賽事不存在", robots: getRobotsMetadata(false) };
  }
  const detail = await getPublicFixtureDetail(competition.slug, fixtureId);
  if (!detail) {
    return { title: "賽事不存在", robots: getRobotsMetadata(false) };
  }

  const { fixture } = detail;
  const homeDisplay = displayTeamName(fixture.homeTeam);
  const awayDisplay = displayTeamName(fixture.awayTeam);
  const kickoff = formatTaipeiKickoff(fixture.kickoffAt);
  const broadcastLoad = await loadBroadcastOverridesFromD1();
  const broadcast = resolveTaiwanBroadcast(
    { competitionSlug: competition.slug, fixtureId: fixture.id },
    broadcastLoad.overrides,
  );
  const title = `${homeDisplay} vs ${awayDisplay}｜${competition.shortName}`;
  const description = `${competition.nameZh}：${homeDisplay} 對 ${awayDisplay}，台灣時間 ${kickoff.date} ${kickoff.time} 開踢，台灣合法轉播參考：${broadcast.shortLabelZh}。`;
  const url = absoluteUrl(`/matches/${competition.slug}/${fixture.id}`);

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

function TeamUpcomingColumn({
  teamName,
  fixtures,
}: {
  teamName: string;
  fixtures: PublicOverviewFixture[];
}) {
  return (
    <section className="detail-upcoming-col" aria-label={`${teamName}接下來賽程`}>
      <h3>{teamName} 接下來賽程</h3>
      {fixtures.length === 0 ? (
        <p className="detail-upcoming-empty">目前 D1 尚未收錄其他未來排定場次。</p>
      ) : (
        <ul className="detail-upcoming-list">
          {fixtures.map((item) => {
            const kickoff = formatTaipeiKickoff(item.kickoffAt);
            const home = displayTeamName(item.homeTeam);
            const away = displayTeamName(item.awayTeam);
            const slot = classifyTaipeiViewingSlot(item.kickoffAt);
            return (
              <li key={item.id}>
                <Link
                  className="detail-upcoming-item"
                  href={`/matches/${item.competition.slug}/${item.id}`}
                >
                  <span className="detail-upcoming-item__meta">
                    <span className="match-comp-pill">{item.competition.shortName}</span>
                    <time dateTime={item.kickoffAt}>
                      {kickoff.date} {kickoff.time}
                    </time>
                    <span className={`match-slot-pill match-slot-pill--${slot.kind}`}>
                      {slot.labelZh}
                    </span>
                  </span>
                  <strong>
                    {home} vs {away}
                  </strong>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default async function SingleMatchDetailPage({ params }: Props) {
  const { competition: slug, fixtureId } = await params;
  const competition = getCompetitionBySlug(slug);
  if (!competition) notFound();

  const [detail, reads, broadcastLoad] = await Promise.all([
    getPublicFixtureDetail(competition.slug, fixtureId),
    deployedReads(),
    loadBroadcastOverridesFromD1(),
  ]);
  const broadcastOverrides = broadcastLoad.overrides;

  if (!detail) notFound();

  const { fixture, homeUpcoming, awayUpcoming } = detail;
  const homeDisplay = displayTeamName(fixture.homeTeam);
  const awayDisplay = displayTeamName(fixture.awayTeam);
  const kickoff = formatTaipeiKickoff(fixture.kickoffAt);
  const viewingSlot = classifyTaipeiViewingSlot(fixture.kickoffAt);
  const statusLabel = FIXTURE_STATUS_LABELS[fixture.status] ?? null;
  const countdown = formatKickoffCountdown(fixture.kickoffAt, fixture.status);
  const broadcast = resolveTaiwanBroadcast(
    { competitionSlug: competition.slug, fixtureId: fixture.id },
    broadcastOverrides,
  );
  const guidesEnabled = !reads.isFailClosed && reads.guides;
  const relatedGuides = guidesEnabled
    ? (
        await listPublishedGuidesServer({
          competitionSlug: competition.slug,
          readsOverride: reads,
        })
      ).slice(0, 3)
    : [];

  const matchPath = `/matches/${competition.slug}/${fixture.id}`;
  const jsonLd = buildSingleSportsEventJsonLd({
    id: fixture.id,
    kickoffAt: fixture.kickoffAt,
    status: fixture.status,
    homeTeamName: homeDisplay,
    awayTeamName: awayDisplay,
    competitionNameZh: competition.nameZh,
    competitionShortName: competition.shortName,
    competitionSlug: competition.slug,
    pagePath: matchPath,
  });

  return (
    <>
      <JsonLd data={jsonLd} />
      <main>
        <SiteNav active="matches" />
        <header className="hero hero--match-detail">
          <div className="hero__inner">
            <div className="match-detail-crumb">
              <Link href="/matches">比賽中心</Link>
              <span aria-hidden="true">/</span>
              <Link href={`/matches/${competition.slug}`}>
                {competition.shortName}
              </Link>
            </div>
            <div className="match-detail-comp">
              <CompetitionBadge
                slug={competition.slug}
                fallbackCode={competition.footballDataCode}
                size={44}
              />
              <div>
                <p className="eyebrow">
                  {competition.nameZh}
                  {fixture.round ? ` · ${fixture.round}` : ""}
                </p>
                <h1>
                  {homeDisplay} vs {awayDisplay}
                </h1>
              </div>
            </div>
            <div className="match-detail-kickoff">
              <time dateTime={fixture.kickoffAt}>
                台灣時間（Asia/Taipei）：<strong>{kickoff.date} {kickoff.time}</strong>
              </time>
              <span
                className={`match-slot-pill match-slot-pill--${viewingSlot.kind}`}
                title={viewingSlot.hintZh}
              >
                {viewingSlot.labelZh}
              </span>
              <span
                className={`match-countdown-pill match-countdown-pill--${countdown.tone}`}
              >
                {countdown.labelZh}
              </span>
            </div>
            <div className="hero__rule" aria-hidden="true">
              <span />
            </div>
          </div>
        </header>

        <div className="match-detail-shell">
          <section className="match-detail-board" aria-label="對戰雙方與行事曆工具">
            <div className="match-detail-versus">
              <div className="match-detail-side">
                <span className="match-detail-role">主隊 HOME</span>
                <TeamBadge
                  name={fixture.homeTeam.name}
                  nameZh={fixture.homeTeam.nameZh}
                  logoUrl={fixture.homeTeam.logoUrl}
                  size={64}
                />
                <h2>{homeDisplay}</h2>
                {homeDisplay !== fixture.homeTeam.name ? (
                  <small>{fixture.homeTeam.name}</small>
                ) : null}
                <FavoriteTeamButton
                  name={fixture.homeTeam.name}
                  nameZh={
                    homeDisplay !== fixture.homeTeam.name
                      ? homeDisplay
                      : fixture.homeTeam.nameZh
                  }
                />
              </div>

              <div className="match-detail-center">
                <span className="match-detail-vs">VS</span>
                <time dateTime={fixture.kickoffAt}>{kickoff.date}</time>
                <strong>{statusLabel ?? kickoff.time}</strong>
                <p>{viewingSlot.hintZh}</p>
              </div>

              <div className="match-detail-side">
                <span className="match-detail-role">客隊 AWAY</span>
                <TeamBadge
                  name={fixture.awayTeam.name}
                  nameZh={fixture.awayTeam.nameZh}
                  logoUrl={fixture.awayTeam.logoUrl}
                  size={64}
                />
                <h2>{awayDisplay}</h2>
                {awayDisplay !== fixture.awayTeam.name ? (
                  <small>{fixture.awayTeam.name}</small>
                ) : null}
                <FavoriteTeamButton
                  name={fixture.awayTeam.name}
                  nameZh={
                    awayDisplay !== fixture.awayTeam.name
                      ? awayDisplay
                      : fixture.awayTeam.nameZh
                  }
                />
              </div>
            </div>

            <div className="match-detail-actions">
              <CalendarExportButton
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
              <MatchShareButton
                competitionShortName={competition.shortName}
                homeTeamName={homeDisplay}
                awayTeamName={awayDisplay}
                kickoffDateZh={kickoff.date}
                kickoffTimeZh={kickoff.time}
                viewingSlotLabelZh={viewingSlot.labelZh}
                broadcastLabelZh={broadcast.fullLabelZh}
                matchPath={matchPath}
                statusLabelZh={statusLabel}
              />
              <FavoriteCompetitionButton
                slug={competition.slug}
                label={competition.shortName}
              />
            </div>
          </section>

          <section className="match-detail-broadcast" aria-labelledby="broadcast-heading">
            <p className="eyebrow eyebrow--dark">TAIWAN LEGAL BROADCAST · {broadcast.season}</p>
            <h2 id="broadcast-heading">台灣合法轉播平台與查證來源</h2>
            <dl className="match-broadcast-dl">
              <div>
                <dt>參考平台</dt>
                <dd>
                  <strong>{broadcast.fullLabelZh}</strong>
                </dd>
              </div>
              <div>
                <dt>授權單位</dt>
                <dd>{broadcast.rightsHolderZh}</dd>
              </div>
              <div>
                <dt>播映範圍</dt>
                <dd>{broadcast.coverageScopeZh}</dd>
              </div>
              <div>
                <dt>查證狀態</dt>
                <dd>
                  {broadcast.verifiedLevel === "primary_rights"
                    ? `官方轉播公告查證（${broadcast.verifiedAt}）`
                    : broadcast.verifiedLevel === "unverified_override"
                      ? "自訂覆寫（待查證）"
                      : broadcast.verifiedLevel === "temporarily_unavailable"
                        ? "轉播資訊暫時無法確認，請以官方節目表為準"
                        : "依當屆台灣官方轉播公告為準"}
                  {broadcast.sourceUrl ? (
                    <>
                      {" · "}
                      <a
                        href={broadcast.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        查看查證來源公告 ↗
                      </a>
                    </>
                  ) : null}
                </dd>
              </div>
            </dl>
            <p className="match-broadcast-disclaimer">{broadcast.disclaimerZh}</p>
            {detail.lastDataReceivedAt || detail.lastSyncedAt || detail.attribution ? (
              <p className="match-attribution">
                {detail.lastDataReceivedAt ?? detail.lastSyncedAt
                  ? `賽程資料更新：${formatTaipeiDateTime(
                      (detail.lastDataReceivedAt ?? detail.lastSyncedAt)!,
                    )}（台灣時間）`
                  : null}
                {(detail.lastDataReceivedAt ?? detail.lastSyncedAt) && detail.attribution
                  ? " · "
                  : null}
                {detail.attribution}
              </p>
            ) : null}
          </section>

          <section className="match-detail-upcoming" aria-label="雙方接下來賽程預覽">
            <TeamUpcomingColumn teamName={homeDisplay} fixtures={homeUpcoming} />
            <TeamUpcomingColumn teamName={awayDisplay} fixtures={awayUpcoming} />
          </section>

          {guidesEnabled && relatedGuides.length > 0 ? (
            <section className="match-detail-guides" aria-labelledby="match-guides-heading">
              <div className="match-list-heading">
                <div>
                  <p className="eyebrow eyebrow--dark">VIEWING GUIDES</p>
                  <h2 id="match-guides-heading">相關台灣看球指南</h2>
                </div>
                <Link className="digest-link" href="/guides">
                  全部看球指南 →
                </Link>
              </div>
              <div className="guides-grid">
                {relatedGuides.map((guide) => (
                  <article className="guide-card" key={guide.slug}>
                    <div className="guide-card__meta">
                      <span className="guide-category-pill">
                        {EDITORIAL_CATEGORY_LABELS_ZH[guide.category]}
                      </span>
                      <small>約 {guide.readingMinutes} 分鐘閱讀</small>
                    </div>
                    <h3>
                      <Link href={`/guides/${guide.slug}`}>{guide.title}</Link>
                    </h3>
                    <p>{guide.summary}</p>
                    <Link className="digest-link" href={`/guides/${guide.slug}`}>
                      閱讀指南 →
                    </Link>
                  </article>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </main>
    </>
  );
}

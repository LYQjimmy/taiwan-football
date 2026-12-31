"use client";

import Link from "next/link";
import {
  classifyTaipeiViewingSlot,
  resolveTaiwanBroadcast,
  type BroadcastOverrideTable,
} from "../../lib/matches/broadcast";
import {
  FIXTURE_STATUS_LABELS,
  formatTaipeiKickoff,
} from "../../lib/matches/normalize";
import type { PublicOverviewFixture } from "../../lib/matches/types";
import { displayTeamName } from "../../lib/matches/team-names";
import { CalendarExportButton } from "./CalendarExportButton";
import { FavoriteTeamButton } from "./FavoriteButtons";
import { TeamBadge } from "./TeamBadge";

type OverviewMatchCardProps = {
  fixture: PublicOverviewFixture;
  showCompetition?: boolean;
  highlightBadge?: string | null;
  broadcastOverrides?: BroadcastOverrideTable;
};

export function OverviewMatchCard({
  fixture,
  showCompetition = true,
  highlightBadge = null,
  broadcastOverrides,
}: OverviewMatchCardProps) {
  const kickoff = formatTaipeiKickoff(fixture.kickoffAt);
  const status = FIXTURE_STATUS_LABELS[fixture.status];
  const homeDisplay = displayTeamName(fixture.homeTeam);
  const awayDisplay = displayTeamName(fixture.awayTeam);
  const broadcast = resolveTaiwanBroadcast(
    {
      competitionSlug: fixture.competition.slug,
      fixtureId: fixture.id,
    },
    broadcastOverrides,
  );
  const viewingSlot = classifyTaipeiViewingSlot(fixture.kickoffAt);

  return (
    <article className="match-card match-card--enhanced">
      <div className="match-card__body">
        {showCompetition || highlightBadge ? (
          <div className="match-card__top">
            {showCompetition ? (
              <Link
                className="match-comp-pill"
                href={`/matches/${fixture.competition.slug}`}
              >
                {fixture.competition.shortName}
              </Link>
            ) : null}
            {highlightBadge ? (
              <span className="match-reason-pill">{highlightBadge}</span>
            ) : null}
          </div>
        ) : null}
        <div className="match-card__teams">
          <div className="match-team">
            <TeamBadge
              name={fixture.homeTeam.name}
              nameZh={fixture.homeTeam.nameZh}
              logoUrl={fixture.homeTeam.logoUrl}
              size={38}
            />
            <span className="match-team__name">
              <strong>{homeDisplay}</strong>
            </span>
            <FavoriteTeamButton
              name={fixture.homeTeam.name}
              nameZh={homeDisplay !== fixture.homeTeam.name ? homeDisplay : fixture.homeTeam.nameZh}
              compact
            />
          </div>
          <div className="match-team">
            <TeamBadge
              name={fixture.awayTeam.name}
              nameZh={fixture.awayTeam.nameZh}
              logoUrl={fixture.awayTeam.logoUrl}
              size={38}
            />
            <span className="match-team__name">
              <strong>{awayDisplay}</strong>
            </span>
            <FavoriteTeamButton
              name={fixture.awayTeam.name}
              nameZh={awayDisplay !== fixture.awayTeam.name ? awayDisplay : fixture.awayTeam.nameZh}
              compact
            />
          </div>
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
        {status ? (
          <strong className="match-status">{status}</strong>
        ) : (
          <strong>{kickoff.time}</strong>
        )}
        <CalendarExportButton
          compact
          fixture={{
            id: fixture.id,
            kickoffAt: fixture.kickoffAt,
            status: fixture.status,
            round: fixture.round,
            competitionNameZh: fixture.competition.nameZh,
            competitionShortName: fixture.competition.shortName,
            competitionSlug: fixture.competition.slug,
            homeTeamName: homeDisplay,
            awayTeamName: awayDisplay,
            broadcastNote: `${broadcast.fullLabelZh}（${broadcast.disclaimerZh}）`,
          }}
        />
        <Link
          className="match-detail-link"
          href={`/matches/${fixture.competition.slug}/${fixture.id}`}
        >
          詳情 →
        </Link>
      </div>
    </article>
  );
}

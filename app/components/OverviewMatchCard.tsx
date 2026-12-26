"use client";

import Link from "next/link";
import {
  FIXTURE_STATUS_LABELS,
  formatTaipeiKickoff,
} from "../../lib/matches/normalize";
import type { PublicOverviewFixture } from "../../lib/matches/types";
import { CalendarExportButton } from "./CalendarExportButton";
import { FavoriteTeamButton } from "./FavoriteButtons";

type OverviewMatchCardProps = {
  fixture: PublicOverviewFixture;
  showCompetition?: boolean;
  highlightBadge?: string | null;
};

export function OverviewMatchCard({
  fixture,
  showCompetition = true,
  highlightBadge = null,
}: OverviewMatchCardProps) {
  const kickoff = formatTaipeiKickoff(fixture.kickoffAt);
  const status = FIXTURE_STATUS_LABELS[fixture.status];
  const homeDisplay = fixture.homeTeam.nameZh ?? fixture.homeTeam.name;
  const awayDisplay = fixture.awayTeam.nameZh ?? fixture.awayTeam.name;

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
            <span className="match-team__logo">
              <span aria-hidden="true">{Array.from(homeDisplay)[0]}</span>
            </span>
            <span className="match-team__name">
              <strong>{homeDisplay}</strong>
            </span>
            <FavoriteTeamButton
              name={fixture.homeTeam.name}
              nameZh={fixture.homeTeam.nameZh}
              compact
            />
          </div>
          <div className="match-team">
            <span className="match-team__logo">
              <span aria-hidden="true">{Array.from(awayDisplay)[0]}</span>
            </span>
            <span className="match-team__name">
              <strong>{awayDisplay}</strong>
            </span>
            <FavoriteTeamButton
              name={fixture.awayTeam.name}
              nameZh={fixture.awayTeam.nameZh}
              compact
            />
          </div>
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
          }}
        />
      </div>
    </article>
  );
}

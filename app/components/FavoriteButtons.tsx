"use client";

import { canonicalTeamKey } from "../../lib/matches/normalize";
import { useFavorites } from "./useFavorites";

type CompetitionFavoriteProps = {
  slug: string;
  label: string;
  compact?: boolean;
};

export function FavoriteCompetitionButton({
  slug,
  label,
  compact = false,
}: CompetitionFavoriteProps) {
  const { favorites, toggleCompetition } = useFavorites();
  const isSaved = favorites.competitions.includes(slug);

  return (
    <button
      type="button"
      className={`fav-btn${compact ? " fav-btn--compact" : ""}${isSaved ? " is-saved" : ""}`}
      aria-pressed={isSaved}
      aria-label={isSaved ? `取消收藏${label}` : `收藏${label}`}
      title={isSaved ? `已收藏${label}（點擊取消）` : `收藏${label}至 My Football`}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleCompetition(slug);
      }}
    >
      <span aria-hidden="true">{isSaved ? "★" : "☆"}</span>
      {!compact ? <span>{isSaved ? "已收藏" : "收藏聯賽"}</span> : null}
    </button>
  );
}

type TeamFavoriteProps = {
  teamKey?: string;
  name: string;
  nameZh: string | null;
  compact?: boolean;
};

export function FavoriteTeamButton({
  teamKey,
  name,
  nameZh,
  compact = true,
}: TeamFavoriteProps) {
  const { favorites, toggleTeam } = useFavorites();
  const resolvedKey = teamKey || canonicalTeamKey(name);
  const displayName = nameZh ?? name;
  const isSaved = favorites.teams.some((item) => item.key === resolvedKey);

  return (
    <button
      type="button"
      className={`fav-btn fav-btn--team${compact ? " fav-btn--compact" : ""}${isSaved ? " is-saved" : ""}`}
      aria-pressed={isSaved}
      aria-label={isSaved ? `取消收藏${displayName}` : `收藏${displayName}`}
      title={
        isSaved
          ? `已收藏${displayName}（點擊取消）`
          : `收藏${displayName}至 My Football`
      }
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleTeam({ key: resolvedKey, name, nameZh });
      }}
    >
      <span aria-hidden="true">{isSaved ? "★" : "☆"}</span>
      {!compact ? <span>{isSaved ? "已收藏" : "收藏球隊"}</span> : null}
    </button>
  );
}

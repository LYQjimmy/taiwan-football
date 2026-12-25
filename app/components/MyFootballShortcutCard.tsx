"use client";

import Link from "next/link";
import { COMPETITIONS } from "../../lib/matches/catalog";
import { useFavorites } from "./useFavorites";

export function MyFootballShortcutCard() {
  const { favorites, totalCount } = useFavorites();
  const savedCompNames = favorites.competitions
    .map((slug) => COMPETITIONS.find((c) => c.slug === slug)?.shortName)
    .filter((name): name is string => Boolean(name));
  const savedTeamNames = favorites.teams.map((t) => t.nameZh ?? t.name);

  return (
    <aside className="my-football-card" aria-label="My Football 個人追蹤">
      <div className="my-football-card__head">
        <p className="eyebrow eyebrow--dark">MY FOOTBALL · LOCAL</p>
        <h3>我的足球追蹤</h3>
      </div>
      {totalCount === 0 ? (
        <p className="my-football-card__desc">
          免登入帳號，直接收藏你關注的聯賽與球隊（儲存於本機瀏覽器），快速集中查看近期台灣時間賽程。
        </p>
      ) : (
        <div className="my-football-card__summary">
          <p>
            已收藏 <strong>{favorites.competitions.length}</strong> 項聯賽、
            <strong>{favorites.teams.length}</strong> 支球隊
          </p>
          <div className="my-football-card__tags">
            {savedCompNames.slice(0, 4).map((name) => (
              <span key={`c-${name}`}>{name}</span>
            ))}
            {savedTeamNames.slice(0, 4).map((name) => (
              <span key={`t-${name}`}>{name}</span>
            ))}
            {totalCount > 8 ? <span>+{totalCount - 8}</span> : null}
          </div>
        </div>
      )}
      <Link className="digest-link" href="/my-football">
        {totalCount > 0 ? "前往 My Football 查看專屬賽程 →" : "開始設定 My Football →"}
      </Link>
    </aside>
  );
}

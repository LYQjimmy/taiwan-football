"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  FAVORITES_IMPORT_MAX_BYTES,
  exportFavoritesBackupJson,
  fixtureMatchReasons,
  readAndValidateFavoritesBackupFile,
} from "../../lib/favorites";
import {
  classifyTaipeiViewingSlot,
  resolveTaiwanBroadcast,
  type BroadcastOverrideTable,
} from "../../lib/matches/broadcast";
import {
  COMPETITION_CATEGORIES,
  COMPETITIONS,
} from "../../lib/matches/catalog";
import {
  canonicalTeamKey,
  formatTaipeiDateHeading,
  formatTaipeiDateTime,
  shiftTaipeiDateKey,
  taipeiDateKey,
} from "../../lib/matches/normalize";
import {
  buildMergedFavoritesIcs,
  buildMergedFavoritesIcsFilename,
  type IcsFixtureInput,
} from "../../lib/matches/ics";
import { KNOWN_TEAMS, displayTeamName } from "../../lib/matches/team-names";
import type {
  MatchReadState,
  PublicOverviewFixture,
  PublicTeamSummary,
} from "../../lib/matches/types";
import type { PublicNewsArticle } from "../../lib/news/public.server";
import {
  assessPublishedArticleIntelligence,
  type ArticleIntelligenceSummary,
} from "../../lib/news/intelligence/presentation";
import { normalizeSearchText } from "../../lib/search-utils";
import { OverviewMatchCard } from "./OverviewMatchCard";
import { TeamBadge } from "./TeamBadge";
import { TeamCalendarExportButton } from "./TeamCalendarExportButton";
import { useFavorites } from "./useFavorites";

type MyFootballClientProps = {
  fixtures: PublicOverviewFixture[];
  syncedTeams: PublicTeamSummary[];
  news: PublicNewsArticle[];
  newsIntelligence?: Record<string, ArticleIntelligenceSummary>;
  todayKey: string;
  matchesUnavailable: boolean;
  matchesReadState?: MatchReadState;
  matchesAttribution?: string | null;
  matchesLastUpdatedAt?: string | null;
  newsUnavailable: boolean;
  broadcastOverrides?: BroadcastOverrideTable;
};

type MyScheduleRange = "all" | "today" | "week";
type ViewingSlotFilter = "all" | "friendly" | "late";

export function MyFootballClient({
  fixtures,
  syncedTeams,
  news,
  newsIntelligence,
  todayKey,
  matchesUnavailable,
  matchesReadState,
  matchesAttribution = null,
  matchesLastUpdatedAt = null,
  newsUnavailable,
  broadcastOverrides,
}: MyFootballClientProps) {
  const effectiveMatchesState: MatchReadState =
    matchesReadState ?? (matchesUnavailable ? "error" : "ready");
  const {
    favorites,
    toggleCompetition,
    toggleTeam,
    clearAll,
    replaceFavorites,
    totalCount,
  } = useFavorites();
  const [range, setRange] = useState<MyScheduleRange>("all");
  const [slotFilter, setSlotFilter] = useState<ViewingSlotFilter>("all");
  const [exportTeamKey, setExportTeamKey] = useState("");
  const [teamFilter, setTeamFilter] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [mergedExportDoneCount, setMergedExportDoneCount] = useState<number | null>(null);
  const [backupMessage, setBackupMessage] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const tomorrowKey = useMemo(() => shiftTaipeiDateKey(todayKey, 1), [todayKey]);
  const weekEndKey = useMemo(() => shiftTaipeiDateKey(todayKey, 6), [todayKey]);

  const savedCompSet = useMemo(
    () => new Set(favorites.competitions),
    [favorites.competitions],
  );
  const savedTeamKeySet = useMemo(
    () => new Set(favorites.teams.map((t) => t.key)),
    [favorites.teams],
  );

  const matchedFixtures = useMemo(() => {
    if (totalCount === 0) return [];
    const list: Array<{
      fixture: PublicOverviewFixture;
      reasonLabel: string;
    }> = [];
    for (const fixture of fixtures) {
      const reasons = fixtureMatchReasons(fixture, favorites);
      if (!reasons.matchedCompetition && reasons.matchedTeams.length === 0) {
        continue;
      }
      const reasonLabel =
        reasons.matchedTeams.length > 0
          ? `收藏球隊：${reasons.matchedTeams.join("、")}`
          : `收藏聯賽：${fixture.competition.shortName}`;
      list.push({ fixture, reasonLabel });
    }
    return list;
  }, [fixtures, favorites, totalCount]);

  const rangeFilteredFixtures = useMemo(() => {
    return matchedFixtures.filter(({ fixture }) => {
      const dayKey = taipeiDateKey(fixture.kickoffAt);
      if (range === "today") return dayKey === todayKey;
      if (range === "week") return dayKey >= todayKey && dayKey <= weekEndKey;
      return true;
    });
  }, [matchedFixtures, range, todayKey, weekEndKey]);

  const slotCounts = useMemo(() => {
    let friendly = 0;
    let late = 0;
    for (const { fixture } of rangeFilteredFixtures) {
      const slot = classifyTaipeiViewingSlot(fixture.kickoffAt);
      if (slot.kind === "prime" || slot.kind === "daytime") {
        friendly += 1;
      } else {
        late += 1;
      }
    }
    return { all: rangeFilteredFixtures.length, friendly, late };
  }, [rangeFilteredFixtures]);

  const visibleFixtures = useMemo(() => {
    if (slotFilter === "all") return rangeFilteredFixtures;
    return rangeFilteredFixtures.filter(({ fixture }) => {
      const slot = classifyTaipeiViewingSlot(fixture.kickoffAt);
      if (slotFilter === "friendly") {
        return slot.kind === "prime" || slot.kind === "daytime";
      }
      return slot.kind === "late_night" || slot.kind === "overnight";
    });
  }, [rangeFilteredFixtures, slotFilter]);

  const mergedFavoritesIcsFixtures = useMemo<IcsFixtureInput[]>(() => {
    return visibleFixtures.map(({ fixture }) => {
      const broadcast = resolveTaiwanBroadcast(
        { competitionSlug: fixture.competition.slug, fixtureId: fixture.id },
        broadcastOverrides,
      );
      return {
        id: fixture.id,
        kickoffAt: fixture.kickoffAt,
        status: fixture.status,
        round: fixture.round,
        competitionNameZh: fixture.competition.nameZh,
        competitionShortName: fixture.competition.shortName,
        competitionSlug: fixture.competition.slug,
        homeTeamName: displayTeamName(fixture.homeTeam),
        awayTeamName: displayTeamName(fixture.awayTeam),
        broadcastNote: `${broadcast.fullLabelZh}（${broadcast.disclaimerZh}）`,
      };
    });
  }, [visibleFixtures, broadcastOverrides]);

  function handleExportMergedFavoritesIcs() {
    if (mergedFavoritesIcsFixtures.length === 0) return;
    const origin =
      typeof window !== "undefined" ? window.location.origin : undefined;
    const label =
      range === "week"
        ? "我的本週看球行程表"
        : range === "today"
          ? "我的今日收藏賽程"
          : "我的收藏賽程";
    const ics = buildMergedFavoritesIcs({
      fixtures: mergedFavoritesIcsFixtures,
      label,
      siteUrl: origin,
    });
    const filename = buildMergedFavoritesIcsFilename({
      todayKey,
      rangeSlug: range === "all" && slotFilter === "all" ? "all" : `${range}-${slotFilter}`,
    });
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMergedExportDoneCount(mergedFavoritesIcsFixtures.length);
    window.setTimeout(() => setMergedExportDoneCount(null), 2600);
  }

  function handleExportBackupJson() {
    const json = exportFavoritesBackupJson(favorites);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `my-football-favorites-backup-${todayKey.replace(/-/g, "")}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setBackupMessage({
      kind: "ok",
      text: `已匯出備份檔（${favorites.competitions.length} 項聯賽、${favorites.teams.length} 支球隊）。`,
    });
  }

  async function handleImportBackupFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    // P2-01: Pre-check file.size before calling file.text() to avoid loading huge files into memory
    if (file.size > FAVORITES_IMPORT_MAX_BYTES) {
      setBackupMessage({
        kind: "error",
        text: `備份檔大小超過上限（最多 ${FAVORITES_IMPORT_MAX_BYTES} bytes）。`,
      });
      return;
    }
    try {
      const parsed = await readAndValidateFavoritesBackupFile(file);
      if (!parsed.ok) {
        setBackupMessage({ kind: "error", text: parsed.error });
        return;
      }
      replaceFavorites(parsed.state);
      setBackupMessage({
        kind: "ok",
        text: `匯入成功：已還原 ${parsed.state.competitions.length} 項聯賽與 ${parsed.state.teams.length} 支球隊。`,
      });
    } catch {
      setBackupMessage({ kind: "error", text: "讀取備份檔失敗，請重新選擇檔案。" });
    }
  }

  const groupedByDate = useMemo(() => {
    const groups: Array<{
      dateKey: string;
      items: Array<{ fixture: PublicOverviewFixture; reasonLabel: string }>;
    }> = [];
    const map = new Map<string, number>();
    for (const item of visibleFixtures) {
      const key = taipeiDateKey(item.fixture.kickoffAt);
      const idx = map.get(key);
      if (idx === undefined) {
        map.set(key, groups.length);
        groups.push({ dateKey: key, items: [item] });
      } else {
        groups[idx].items.push(item);
      }
    }
    return groups;
  }, [visibleFixtures]);

  const relatedNews = useMemo(() => {
    if (totalCount === 0 || news.length === 0) return [];
    const keywords: string[] = [];
    for (const slug of favorites.competitions) {
      const comp = COMPETITIONS.find((c) => c.slug === slug);
      if (comp) {
        keywords.push(
          normalizeSearchText(comp.shortName),
          normalizeSearchText(comp.name),
          normalizeSearchText(comp.nameZh),
        );
      }
    }
    for (const team of favorites.teams) {
      keywords.push(normalizeSearchText(team.name));
      if (team.nameZh) keywords.push(normalizeSearchText(team.nameZh));
      const known = KNOWN_TEAMS.find((k) => k.canonicalKey === team.key);
      if (known) {
        for (const alias of known.aliases) {
          keywords.push(normalizeSearchText(alias));
        }
      }
    }
    const cleanKeywords = [...new Set(keywords)].filter((k) => k.length >= 2);
    if (cleanKeywords.length === 0) return [];

    return news
      .filter((article) => {
        const hay = normalizeSearchText(
          [
            article.title,
            article.summary,
            ...article.clubs,
            ...article.players,
            ...article.competitions,
          ].join(" "),
        );
        return cleanKeywords.some((kw) => hay.includes(kw));
      })
      .slice(0, 6);
  }, [favorites, news, totalCount]);

  const selectableTeams = useMemo(() => {
    const map = new Map<
      string,
      { key: string; name: string; nameZh: string | null; aliases: readonly string[] }
    >();
    for (const known of KNOWN_TEAMS) {
      map.set(known.canonicalKey, {
        key: known.canonicalKey,
        name: known.name,
        nameZh: known.nameZh,
        aliases: known.aliases,
      });
    }
    for (const team of syncedTeams) {
      if (!map.has(team.canonicalKey)) {
        map.set(team.canonicalKey, {
          key: team.canonicalKey,
          name: team.name,
          nameZh: team.nameZh,
          aliases: [],
        });
      }
    }
    for (const fav of favorites.teams) {
      if (!map.has(fav.key)) {
        map.set(fav.key, {
          key: fav.key,
          name: fav.name,
          nameZh: fav.nameZh,
          aliases: [],
        });
      }
    }

    const q = normalizeSearchText(teamFilter);
    const list = [...map.values()];
    if (!q) return list.slice(0, 36);
    return list
      .filter((team) => {
        const bag = normalizeSearchText(
          [team.key, team.name, team.nameZh ?? "", ...team.aliases].join(" "),
        );
        return bag.includes(q);
      })
      .slice(0, 36);
  }, [syncedTeams, favorites.teams, teamFilter]);

  const todayMatchedCount = useMemo(
    () =>
      matchedFixtures.filter(
        ({ fixture }) => taipeiDateKey(fixture.kickoffAt) === todayKey,
      ).length,
    [matchedFixtures, todayKey],
  );

  const selectedExportTeam = useMemo(() => {
    if (favorites.teams.length === 0) return null;
    return (
      favorites.teams.find((t) => t.key === exportTeamKey) ?? favorites.teams[0]
    );
  }, [favorites.teams, exportTeamKey]);

  const selectedExportTeamIcsFixtures = useMemo<IcsFixtureInput[]>(() => {
    if (!selectedExportTeam) return [];
    return fixtures
      .filter(
        (fixture) =>
          canonicalTeamKey(fixture.homeTeam.name) === selectedExportTeam.key ||
          canonicalTeamKey(fixture.awayTeam.name) === selectedExportTeam.key,
      )
      .map((fixture) => ({
        id: fixture.id,
        kickoffAt: fixture.kickoffAt,
        status: fixture.status,
        round: fixture.round,
        competitionNameZh: fixture.competition.nameZh,
        competitionShortName: fixture.competition.shortName,
        competitionSlug: fixture.competition.slug,
        homeTeamName: displayTeamName(fixture.homeTeam),
        awayTeamName: displayTeamName(fixture.awayTeam),
      }));
  }, [fixtures, selectedExportTeam]);

  return (
    <div className="my-football-shell">
      <section className="my-football-stats" aria-label="個人收藏摘要">
        <div className="stat-box">
          <span>收藏聯賽</span>
          <strong>{favorites.competitions.length}</strong>
        </div>
        <div className="stat-box">
          <span>收藏球隊</span>
          <strong>{favorites.teams.length}</strong>
        </div>
        <div className="stat-box">
          <span>近期相關賽事</span>
          <strong>
            {matchesUnavailable || effectiveMatchesState !== "ready"
              ? "—"
              : matchedFixtures.length}
          </strong>
        </div>
        <div className="stat-box stat-box--note">
          <span>資料儲存方式</span>
          <p>
            僅保存在此瀏覽器的 LocalStorage，不需帳號登入，也不會傳送至伺服器。
          </p>
          <div className="favorites-backup-controls" aria-label="收藏清單 JSON 備份與還原">
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={handleExportBackupJson}
            >
              匯出收藏 JSON
            </button>
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => fileInputRef.current?.click()}
            >
              匯入收藏 JSON
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              aria-label="選擇收藏 JSON 備份檔"
              onChange={handleImportBackupFile}
            />
          </div>
          {backupMessage ? (
            <p
              className={`backup-status backup-status--${backupMessage.kind}`}
              role={backupMessage.kind === "error" ? "alert" : "status"}
            >
              {backupMessage.text}
            </p>
          ) : null}
          {totalCount > 0 ? (
            confirmClear ? (
              <div className="clear-confirm">
                <button
                  type="button"
                  className="btn-danger"
                  onClick={() => {
                    clearAll();
                    setConfirmClear(false);
                  }}
                >
                  確定清空全部
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setConfirmClear(false)}
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="text-link-btn"
                onClick={() => setConfirmClear(true)}
              >
                清除全部收藏
              </button>
            )
          ) : null}
        </div>
      </section>

      <section className="my-section" aria-labelledby="my-fixtures-heading">
        <div className="match-list-heading">
          <div>
            <p className="eyebrow eyebrow--dark">PERSONAL FIXTURES</p>
            <h2 id="my-fixtures-heading">收藏球隊與聯賽的近期賽事</h2>
            {effectiveMatchesState === "ready" &&
            !matchesUnavailable &&
            fixtures.length > 0 &&
            (matchesLastUpdatedAt || matchesAttribution) ? (
              <p className="match-attribution">
                {matchesLastUpdatedAt
                  ? `最後更新：${formatTaipeiDateTime(matchesLastUpdatedAt)}（台灣時間）`
                  : null}
                {matchesLastUpdatedAt && matchesAttribution ? " · " : null}
                {matchesAttribution}
              </p>
            ) : null}
          </div>
          {totalCount > 0 && !matchesUnavailable && effectiveMatchesState === "ready" ? (
            <div className="schedule-tabs" role="tablist" aria-label="篩選我的賽事時間">
              <button
                type="button"
                role="tab"
                aria-selected={range === "all"}
                className={range === "all" ? "is-active" : undefined}
                onClick={() => setRange("all")}
              >
                全部 <span>{matchedFixtures.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={range === "today"}
                className={range === "today" ? "is-active" : undefined}
                onClick={() => setRange("today")}
              >
                今日 <span>{todayMatchedCount}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={range === "week"}
                className={range === "week" ? "is-active" : undefined}
                onClick={() => setRange("week")}
              >
                本週看球行程表
              </button>
            </div>
          ) : null}
        </div>

        {totalCount > 0 && !matchesUnavailable && effectiveMatchesState === "ready" ? (
          <div className="my-viewing-toolbar" aria-label="台灣觀賽時段篩選與收藏賽程匯出">
            <div className="slot-filter-pills" role="group" aria-label="依台灣看球時段快速篩選">
              <button
                type="button"
                className={`slot-filter-pill${slotFilter === "all" ? " is-active" : ""}`}
                aria-pressed={slotFilter === "all"}
                onClick={() => setSlotFilter("all")}
              >
                全部時段 ({slotCounts.all})
              </button>
              <button
                type="button"
                className={`slot-filter-pill${slotFilter === "friendly" ? " is-active" : ""}`}
                aria-pressed={slotFilter === "friendly"}
                onClick={() => setSlotFilter("friendly")}
              >
                免熬夜／黃金場 ({slotCounts.friendly})
              </button>
              <button
                type="button"
                className={`slot-filter-pill${slotFilter === "late" ? " is-active" : ""}`}
                aria-pressed={slotFilter === "late"}
                onClick={() => setSlotFilter("late")}
              >
                深夜／凌晨熬夜場 ({slotCounts.late})
              </button>
            </div>
            <button
              type="button"
              className={`ics-btn${mergedExportDoneCount !== null ? " is-done" : ""}`}
              disabled={mergedFavoritesIcsFixtures.length === 0}
              onClick={handleExportMergedFavoritesIcs}
            >
              <span aria-hidden="true">{mergedExportDoneCount !== null ? "✓" : "📅"}</span>
              <span>
                {mergedExportDoneCount !== null
                  ? `已匯出 ${mergedExportDoneCount} 場收藏賽程`
                  : `匯出我的收藏賽程 .ics（${mergedFavoritesIcsFixtures.length} 場）`}
              </span>
            </button>
          </div>
        ) : null}

        {selectedExportTeam &&
        !matchesUnavailable &&
        effectiveMatchesState === "ready" &&
        fixtures.length > 0 ? (
          <div className="my-team-export-bar" aria-label="單一球隊整季或區間行事曆匯出">
            <div className="my-team-export-bar__picker">
              <strong>單一球隊賽程 .ics 匯出</strong>
              <label>
                <span className="sr-only">選擇要匯出的收藏球隊</span>
                <select
                  value={selectedExportTeam.key}
                  onChange={(event) => setExportTeamKey(event.target.value)}
                >
                  {favorites.teams.map((team) => (
                    <option key={team.key} value={team.key}>
                      {displayTeamName({
                        name: team.name,
                        nameZh: team.nameZh,
                        canonicalKey: team.key,
                      })}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <TeamCalendarExportButton
              teamName={displayTeamName({
                name: selectedExportTeam.name,
                nameZh: selectedExportTeam.nameZh,
                canonicalKey: selectedExportTeam.key,
              })}
              teamKey={selectedExportTeam.key}
              fixtures={selectedExportTeamIcsFixtures}
              todayKey={todayKey}
            />
          </div>
        ) : null}

        {totalCount === 0 ? (
          <div className="match-empty">
            <strong>尚未收藏任何球隊或聯賽</strong>
            <p>
              從下方挑選你想追蹤的聯賽與球隊，或在比賽中心與搜尋結果點擊星號，即可在此集中查看台灣時間近期賽程。
            </p>
            <div className="empty-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  toggleCompetition("premier-league");
                  toggleCompetition("laliga");
                  toggleCompetition("champions-league");
                }}
              >
                一鍵先收藏英超、西甲、歐冠
              </button>
              <Link className="btn-secondary" href="/matches">
                前往比賽中心探索
              </Link>
            </div>
          </div>
        ) : effectiveMatchesState === "disabled" ? (
          <div className="match-empty">
            <strong>賽程功能尚未啟用</strong>
            <p>
              目前為賽制指南模式，動態賽程同步尚未開放；你的收藏偏好仍安全保存於瀏覽器本機，待動態賽程啟用後即可在此顯示。
            </p>
          </div>
        ) : matchesUnavailable || effectiveMatchesState === "error" ? (
          <div className="match-empty" role="alert">
            <strong>
              {matchesUnavailable
                ? "賽程資料暫時無法載入"
                : "賽程同步失敗或資料異常"}
            </strong>
            <p>
              你的收藏偏好仍安全保存於瀏覽器本機，待賽程服務恢復後重新整理即可顯示。
            </p>
          </div>
        ) : visibleFixtures.length === 0 ? (
          <div className="match-empty">
            <strong>
              {range === "today"
                ? `今日（${formatTaipeiDateHeading(todayKey)}）沒有收藏項目的賽事`
                : range === "week"
                  ? "未來 7 天內沒有收藏項目的賽事"
                  : "目前收藏的球隊與聯賽尚無已同步的未來賽程"}
            </strong>
            <p>
              {range !== "all" && matchedFixtures.length > 0
                ? `你的收藏共有 ${matchedFixtures.length} 場未來賽程，請切換至「全部」查看。`
                : "可以多收藏其他關注的聯賽，或前往比賽中心查看全部 13 項賽事。"}
            </p>
            <div className="empty-actions">
              {range !== "all" && matchedFixtures.length > 0 ? (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setRange("all")}
                >
                  顯示全部收藏賽程
                </button>
              ) : null}
              <Link className="btn-secondary" href="/matches">
                前往完整比賽中心
              </Link>
            </div>
          </div>
        ) : (
          <div className="schedule-groups">
            {groupedByDate.map((group) => {
              const rel =
                group.dateKey === todayKey
                  ? "今日"
                  : group.dateKey === tomorrowKey
                    ? "明日"
                    : null;
              return (
                <div className="schedule-day-group" key={group.dateKey}>
                  <div className="schedule-day-group__header">
                    <h3>
                      {formatTaipeiDateHeading(group.dateKey)}
                      {rel ? <span className="day-badge">{rel}</span> : null}
                    </h3>
                    <small>{group.items.length} 場 · 台灣時間</small>
                  </div>
                  <div className="match-grid">
                    {group.items.map(({ fixture, reasonLabel }) => (
                      <OverviewMatchCard
                        key={fixture.id}
                        fixture={fixture}
                        highlightBadge={reasonLabel}
                        broadcastOverrides={broadcastOverrides}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {totalCount > 0 && !newsUnavailable && relatedNews.length > 0 ? (
        <section className="my-section" aria-labelledby="my-news-heading">
          <div className="match-list-heading">
            <div>
              <p className="eyebrow eyebrow--dark">RELATED NEWS</p>
              <h2 id="my-news-heading">與你收藏相關的新聞</h2>
            </div>
            <Link className="digest-link" href="/transfer-news">
              瀏覽全部新聞 →
            </Link>
          </div>
          <div className="news-grid">
            {relatedNews.map((article) => {
              const intel =
                newsIntelligence?.[article.id] ??
                assessPublishedArticleIntelligence(article);
              return (
                <article className="news-card" key={article.id}>
                  <div className="news-card__meta">
                    <span>
                      {article.category === "transfer"
                        ? "轉會"
                        : article.category === "personnel"
                          ? "人事"
                          : "重大新聞"}
                    </span>
                    <span
                      className={`credibility-badge credibility-badge--${intel.grade}`}
                    >
                      {intel.gradeLabelZh}
                    </span>
                    <time dateTime={article.published_at}>
                      {formatTaipeiDateTime(article.published_at)}
                    </time>
                  </div>
                  <h3>
                    <Link href={`/transfer-news/${article.id}`}>
                      {article.title}
                    </Link>
                  </h3>
                  <p>{article.summary}</p>
                  <div className="news-card__footer">
                    <span>
                      來源：
                      {article.sources.map((s) => s.name).join("、") ||
                        article.source}
                      （{intel.sourceCountBadgeZh}）
                    </span>
                    <Link href={`/transfer-news/${article.id}`}>閱讀詳情 →</Link>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="my-section" aria-labelledby="manage-competitions-heading">
        <div className="match-list-heading">
          <div>
            <p className="eyebrow eyebrow--dark">MANAGE LEAGUES</p>
            <h2 id="manage-competitions-heading">收藏聯賽與盃賽</h2>
          </div>
        </div>
        <div className="manage-groups">
          {COMPETITION_CATEGORIES.map((category) => (
            <div className="manage-group" key={category.id}>
              <h3>{category.label}</h3>
              <div className="picker-chip-grid">
                {COMPETITIONS.filter((c) => c.category === category.id).map(
                  (competition) => {
                    const saved = savedCompSet.has(competition.slug);
                    return (
                      <button
                        key={competition.id}
                        type="button"
                        className={`picker-chip${saved ? " is-saved" : ""}`}
                        aria-pressed={saved}
                        onClick={() => toggleCompetition(competition.slug)}
                      >
                        <span aria-hidden="true">{saved ? "★" : "☆"}</span>
                        <span>{competition.shortName}</span>
                      </button>
                    );
                  },
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="my-section" aria-labelledby="manage-teams-heading">
        <div className="match-list-heading">
          <div>
            <p className="eyebrow eyebrow--dark">MANAGE TEAMS</p>
            <h2 id="manage-teams-heading">收藏球隊</h2>
          </div>
          <label className="team-picker-search">
            <span className="sr-only">篩選球隊名稱（中英文皆可）</span>
            <input
              type="search"
              value={teamFilter}
              onChange={(event) => setTeamFilter(event.target.value)}
              placeholder="篩選球隊（如 巴塞隆納、Arsenal、拜仁）"
            />
          </label>
        </div>

        {favorites.teams.length > 0 ? (
          <div className="saved-teams-strip">
            <p>已收藏球隊（點擊可取消）：</p>
            <div className="picker-chip-grid">
              {favorites.teams.map((team) => (
                <button
                  key={team.key}
                  type="button"
                  className="picker-chip is-saved"
                  aria-pressed="true"
                  onClick={() => toggleTeam(team)}
                >
                  <TeamBadge
                    name={team.name}
                    nameZh={team.nameZh}
                    canonicalKey={team.key}
                    size={22}
                    className="team-badge--chip"
                  />
                  <span>{displayTeamName({ name: team.name, nameZh: team.nameZh, canonicalKey: team.key })}</span>
                  <span aria-hidden="true">★</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="picker-chip-grid">
          {selectableTeams.map((team) => {
            const saved = savedTeamKeySet.has(team.key);
            const label = displayTeamName({ name: team.name, nameZh: team.nameZh, canonicalKey: team.key });
            return (
              <button
                key={team.key}
                type="button"
                className={`picker-chip${saved ? " is-saved" : ""}`}
                aria-pressed={saved}
                onClick={() =>
                  toggleTeam({
                    key: team.key,
                    name: team.name,
                    nameZh: label !== team.name ? label : team.nameZh,
                  })
                }
              >
                <TeamBadge
                  name={team.name}
                  nameZh={team.nameZh}
                  canonicalKey={team.key}
                  size={22}
                  className="team-badge--chip"
                />
                <span>{label}</span>
                {label !== team.name ? <small>{team.name}</small> : null}
                <span aria-hidden="true">{saved ? "★" : "☆"}</span>
              </button>
            );
          })}
          {selectableTeams.length === 0 ? (
            <p className="picker-empty-hint">
              找不到符合「{teamFilter}」的球隊，請嘗試英文隊名或到{" "}
              <Link href="/search">全站搜尋</Link> 查找。
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}

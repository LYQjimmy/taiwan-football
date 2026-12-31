"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  COMPETITION_CATEGORIES,
  COMPETITIONS,
  type CompetitionCategory,
} from "../../lib/matches/catalog";
import {
  canonicalTeamKey,
  formatTaipeiDateHeading,
  formatTaipeiDateTime,
  isValidDateKey,
  shiftTaipeiDateKey,
  taipeiDateKey,
} from "../../lib/matches/normalize";
import { KNOWN_TEAMS, controlledChineseTeamName, displayTeamName } from "../../lib/matches/team-names";
import type {
  MatchReadState,
  PublicOverviewFixture,
} from "../../lib/matches/types";
import type { MatchFreshnessAssessment } from "../../lib/matches/freshness";
import type { BroadcastOverrideTable } from "../../lib/matches/broadcast";
import type { IcsFixtureInput } from "../../lib/matches/ics";
import type { PublicNewsArticle } from "../../lib/news/public.server";
import type { ArticleIntelligenceSummary } from "../../lib/news/intelligence/presentation";
import { normalizeTaiwanClubName } from "../../lib/news/intelligence/taiwan-terms";
import { normalizeSearchText } from "../../lib/search-utils";
import { OverviewMatchCard } from "./OverviewMatchCard";
import { RelatedNewsSlot } from "./RelatedNewsSlot";
import { TeamCalendarExportButton } from "./TeamCalendarExportButton";

export type ScheduleViewMode = "today" | "week" | "upcoming" | "date";

type MatchCentreBoardProps = {
  fixtures: PublicOverviewFixture[];
  unavailable: boolean;
  readState?: MatchReadState;
  attribution?: string | null;
  todayKey: string;
  lastSyncedAt: string | null;
  lastDataReceivedAt: string | null;
  freshness?: MatchFreshnessAssessment;
  initialView: ScheduleViewMode;
  initialDate: string;
  initialCompetition: string;
  initialTeam: string;
  relatedNews?: PublicNewsArticle[];
  relatedNewsIntel?: Record<string, ArticleIntelligenceSummary>;
  newsNavEnabled?: boolean;
  broadcastOverrides?: BroadcastOverrideTable;
};

export function MatchCentreBoard({
  fixtures,
  unavailable,
  readState,
  attribution = null,
  todayKey,
  lastSyncedAt,
  lastDataReceivedAt,
  freshness,
  initialView,
  initialDate,
  initialCompetition,
  initialTeam,
  relatedNews = [],
  relatedNewsIntel = {},
  newsNavEnabled = false,
  broadcastOverrides,
}: MatchCentreBoardProps) {
  const effectiveReadState: MatchReadState =
    readState ?? (unavailable ? "error" : "ready");
  const [view, setView] = useState<ScheduleViewMode>(initialView);
  const [selectedDate, setSelectedDate] = useState<string>(
    isValidDateKey(initialDate) ? initialDate : todayKey,
  );
  const [selectedCategory, setSelectedCategory] = useState<CompetitionCategory | "all">("all");
  const [selectedCompetition, setSelectedCompetition] = useState<string>(initialCompetition);
  const [selectedTeam, setSelectedTeam] = useState<string>(initialTeam);

  const tomorrowKey = useMemo(() => shiftTaipeiDateKey(todayKey, 1), [todayKey]);
  const weekEndKey = useMemo(() => shiftTaipeiDateKey(todayKey, 6), [todayKey]);

  const baseFiltered = useMemo(() => {
    return fixtures.filter((fixture) => {
      if (selectedCompetition && fixture.competition.slug !== selectedCompetition) {
        return false;
      }
      if (!selectedCompetition && selectedCategory !== "all") {
        if (fixture.competition.category !== selectedCategory) return false;
      }
      if (selectedTeam) {
        const homeKey = canonicalTeamKey(fixture.homeTeam.name);
        const awayKey = canonicalTeamKey(fixture.awayTeam.name);
        if (homeKey !== selectedTeam && awayKey !== selectedTeam) return false;
      }
      return true;
    });
  }, [fixtures, selectedCategory, selectedCompetition, selectedTeam]);

  const dateCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const fixture of baseFiltered) {
      const key = taipeiDateKey(fixture.kickoffAt);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [baseFiltered]);

  const todayCount = dateCounts.get(todayKey) ?? 0;
  const weekCount = useMemo(() => {
    let count = 0;
    for (const fixture of baseFiltered) {
      const key = taipeiDateKey(fixture.kickoffAt);
      if (key >= todayKey && key <= weekEndKey) count += 1;
    }
    return count;
  }, [baseFiltered, todayKey, weekEndKey]);

  const nextScheduledDate = useMemo(() => {
    const futureDates = [...dateCounts.keys()]
      .filter((key) => key >= todayKey)
      .sort();
    return futureDates[0] ?? null;
  }, [dateCounts, todayKey]);

  const quickDates = useMemo(() => {
    const base = [0, 1, 2, 3, 4].map((offset) => shiftTaipeiDateKey(todayKey, offset));
    const extras = [...dateCounts.keys()]
      .filter((key) => key >= todayKey && !base.includes(key))
      .sort()
      .slice(0, 2);
    return [...new Set([...base, ...extras])].sort().slice(0, 6);
  }, [todayKey, dateCounts]);

  const visibleFixtures = useMemo(() => {
    return baseFiltered.filter((fixture) => {
      const key = taipeiDateKey(fixture.kickoffAt);
      if (view === "today") return key === todayKey;
      if (view === "week") return key >= todayKey && key <= weekEndKey;
      if (view === "date") return key === selectedDate;
      return true;
    });
  }, [baseFiltered, view, todayKey, weekEndKey, selectedDate]);

  const groupedByDate = useMemo(() => {
    const groups: Array<{ dateKey: string; fixtures: PublicOverviewFixture[] }> = [];
    const indexMap = new Map<string, number>();
    for (const fixture of visibleFixtures) {
      const key = taipeiDateKey(fixture.kickoffAt);
      const existingIndex = indexMap.get(key);
      if (existingIndex === undefined) {
        indexMap.set(key, groups.length);
        groups.push({ dateKey: key, fixtures: [fixture] });
      } else {
        groups[existingIndex].fixtures.push(fixture);
      }
    }
    return groups;
  }, [visibleFixtures]);

  const activeTeamLabel = useMemo(() => {
    if (!selectedTeam) return null;
    for (const fixture of fixtures) {
      if (canonicalTeamKey(fixture.homeTeam.name) === selectedTeam) {
        return displayTeamName(fixture.homeTeam);
      }
      if (canonicalTeamKey(fixture.awayTeam.name) === selectedTeam) {
        return displayTeamName(fixture.awayTeam);
      }
    }
    return controlledChineseTeamName(selectedTeam) ?? selectedTeam;
  }, [fixtures, selectedTeam]);

  const activeTeamIcsFixtures = useMemo<IcsFixtureInput[]>(() => {
    if (!selectedTeam) return [];
    return baseFiltered.map((fixture) => ({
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
  }, [baseFiltered, selectedTeam]);

  const matchedRelatedNews = useMemo(() => {
    if (!newsNavEnabled || relatedNews.length === 0) return [];
    if (!selectedTeam && !selectedCompetition) return [];
    const tokens: string[] = [];
    if (selectedTeam) {
      tokens.push(normalizeSearchText(selectedTeam));
      if (activeTeamLabel) {
        tokens.push(normalizeSearchText(activeTeamLabel));
        tokens.push(normalizeSearchText(normalizeTaiwanClubName(activeTeamLabel)));
      }
      const known = KNOWN_TEAMS.find((t) => t.canonicalKey === selectedTeam);
      if (known) {
        tokens.push(
          normalizeSearchText(known.name),
          normalizeSearchText(known.nameZh),
          ...known.aliases.map(normalizeSearchText),
        );
      }
    }
    if (selectedCompetition) {
      const comp = COMPETITIONS.find((c) => c.slug === selectedCompetition);
      if (comp) {
        tokens.push(
          normalizeSearchText(comp.shortName),
          normalizeSearchText(comp.name),
          normalizeSearchText(comp.nameZh),
        );
      }
    }
    const cleanTokens = [...new Set(tokens)].filter((t) => t.length >= 2);
    if (cleanTokens.length === 0) return [];
    return relatedNews.filter((article) => {
      const hay = normalizeSearchText(
        [
          article.title,
          article.summary,
          ...article.clubs,
          ...article.players,
          ...article.competitions,
        ].join(" "),
      );
      return cleanTokens.some((tok) => hay.includes(tok));
    });
  }, [
    newsNavEnabled,
    relatedNews,
    selectedTeam,
    selectedCompetition,
    activeTeamLabel,
  ]);

  function selectDate(nextKey: string) {
    if (!isValidDateKey(nextKey)) return;
    setSelectedDate(nextKey);
    setView(nextKey === todayKey ? "today" : "date");
  }

  function stepDate(delta: number) {
    const anchor = view === "date" ? selectedDate : todayKey;
    selectDate(shiftTaipeiDateKey(anchor, delta));
  }

  function resetFilters() {
    setSelectedCategory("all");
    setSelectedCompetition("");
    setSelectedTeam("");
    setView("upcoming");
  }

  return (
    <section
      id="cross-league-schedule"
      className="schedule-board"
      aria-labelledby="cross-league-heading"
    >
      <div className="match-list-heading">
        <div>
          <p className="eyebrow eyebrow--dark">CROSS-LEAGUE SCHEDULE</p>
          <h2 id="cross-league-heading">跨聯賽賽程總覽</h2>
        </div>
        {!unavailable && effectiveReadState !== "disabled" ? (
          <div className="match-list-meta">
            <p>
              {lastSyncedAt
                ? `最近完整同步：${formatTaipeiDateTime(lastSyncedAt)}`
                : "完整同步：尚未同步"}
            </p>
            {lastDataReceivedAt ? (
              <p>最新資料更新：{formatTaipeiDateTime(lastDataReceivedAt)}</p>
            ) : null}
            <p>所有開賽時間統一換算為台灣時間（UTC+8）</p>
            {attribution ? (
              <p className="match-attribution">{attribution}</p>
            ) : null}
            {freshness?.hintZh && effectiveReadState === "ready" ? (
              <p className="freshness-hint" role="note">
                {freshness.hintZh}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="schedule-controls" role="region" aria-label="賽程篩選與日期導航">
        <div className="schedule-tabs" role="tablist" aria-label="時間範圍">
          <button
            type="button"
            role="tab"
            aria-selected={view === "today"}
            className={view === "today" ? "is-active" : undefined}
            onClick={() => {
              setSelectedDate(todayKey);
              setView("today");
            }}
          >
            今日賽事 <span>{todayCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "week"}
            className={view === "week" ? "is-active" : undefined}
            onClick={() => setView("week")}
          >
            未來 7 天 <span>{weekCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "upcoming"}
            className={view === "upcoming" ? "is-active" : undefined}
            onClick={() => setView("upcoming")}
          >
            全部未來賽程 <span>{baseFiltered.length}</span>
          </button>
        </div>

        <div className="date-nav" aria-label="台灣日期導航">
          <button
            type="button"
            className="date-nav__step"
            onClick={() => stepDate(-1)}
            aria-label="前一天"
          >
            ←
          </button>
          <div className="date-nav__pills">
            {quickDates.map((dateKey) => {
              const count = dateCounts.get(dateKey) ?? 0;
              const isSelected =
                (view === "today" && dateKey === todayKey) ||
                (view === "date" && dateKey === selectedDate);
              const tag =
                dateKey === todayKey
                  ? "今日"
                  : dateKey === tomorrowKey
                    ? "明日"
                    : formatTaipeiDateHeading(dateKey);
              return (
                <button
                  key={dateKey}
                  type="button"
                  className={`date-pill${isSelected ? " is-active" : ""}${count > 0 ? " has-matches" : ""}`}
                  onClick={() => selectDate(dateKey)}
                  aria-pressed={isSelected}
                >
                  <span>{tag}</span>
                  <small>{count} 場</small>
                </button>
              );
            })}
          </div>
          <label className="date-nav__picker">
            <span className="sr-only">指定台灣日期</span>
            <input
              type="date"
              value={selectedDate}
              onChange={(event) => {
                if (event.target.value) selectDate(event.target.value);
              }}
              aria-label="指定台灣日期"
            />
          </label>
          <button
            type="button"
            className="date-nav__step"
            onClick={() => stepDate(1)}
            aria-label="後一天"
          >
            →
          </button>
        </div>

        <div className="league-filter-bar" aria-label="賽事分類與聯賽篩選">
          <div className="league-filter-bar__row">
            <button
              type="button"
              className={!selectedCompetition && selectedCategory === "all" ? "is-active" : undefined}
              onClick={() => {
                setSelectedCategory("all");
                setSelectedCompetition("");
              }}
            >
              全部聯賽
            </button>
            {COMPETITION_CATEGORIES.map((category) => (
              <button
                key={category.id}
                type="button"
                className={
                  !selectedCompetition && selectedCategory === category.id
                    ? "is-active"
                    : undefined
                }
                onClick={() => {
                  setSelectedCategory(category.id);
                  setSelectedCompetition("");
                }}
              >
                {category.label}
              </button>
            ))}
          </div>
          <div className="league-filter-bar__row league-filter-bar__scroll">
            {COMPETITIONS.filter(
              (c) => selectedCategory === "all" || c.category === selectedCategory,
            ).map((competition) => (
              <button
                key={competition.id}
                type="button"
                className={selectedCompetition === competition.slug ? "is-active" : undefined}
                onClick={() =>
                  setSelectedCompetition((prev) =>
                    prev === competition.slug ? "" : competition.slug,
                  )
                }
              >
                {competition.shortName}
              </button>
            ))}
          </div>
        </div>

        {activeTeamLabel ? (
          <div className="active-filter-banner" role="status">
            <span>
              目前篩選球隊：<strong>{activeTeamLabel}</strong>
            </span>
            <div className="active-filter-banner__actions">
              {activeTeamIcsFixtures.length > 0 ? (
                <TeamCalendarExportButton
                  teamName={activeTeamLabel}
                  teamKey={selectedTeam}
                  fixtures={activeTeamIcsFixtures}
                  todayKey={todayKey}
                  compact
                />
              ) : null}
              <button type="button" onClick={() => setSelectedTeam("")}>
                清除球隊篩選
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {effectiveReadState === "disabled" ? (
        <div className="match-empty">
          <strong>賽程功能尚未啟用</strong>
          <p>
            目前為賽制指南模式，動態賽程同步尚未開放；你仍可瀏覽下方 13 項賽事專頁與使用 My Football 本機收藏。
          </p>
          <div className="empty-actions">
            <Link className="btn-secondary" href="/my-football">
              前往 My Football 管理收藏
            </Link>
            <a className="btn-secondary" href="#competition-directory">
              瀏覽全部 13 項賽事
            </a>
          </div>
        </div>
      ) : unavailable || effectiveReadState === "error" ? (
        <div className="match-empty" role="alert">
          <strong>
            {unavailable ? "賽程資料暫時無法載入" : "賽程同步失敗或資料異常"}
          </strong>
          <p>
            {unavailable
              ? "目前無法讀取賽程資料庫，既有網站其他導覽與聯賽目錄仍可正常瀏覽，請稍後再試。"
              : "最近一次賽程同步未成功，目前暫無可顯示場次；既有入坑指南、全站搜尋與 My Football 收藏仍可正常使用，請稍後再試。"}
          </p>
        </div>
      ) : fixtures.length === 0 ? (
        <div className="match-empty">
          <strong>
            {lastSyncedAt !== null
              ? "此區間目前沒有排定賽事"
              : "目前尚無已同步的未來賽程"}
          </strong>
          <p>
            {lastSyncedAt !== null
              ? "已完成最新賽程同步，目前查無未來排定場次；你仍可先收藏想追蹤的聯賽，或瀏覽下方 13 項賽事專頁。"
              : "賽程尚未完成同步或目前休賽中；你仍可先收藏想追蹤的聯賽，或瀏覽下方 13 項賽事專頁。"}
          </p>
          <div className="empty-actions">
            <Link className="btn-secondary" href="/my-football">
              前往 My Football 管理收藏
            </Link>
            <a className="btn-secondary" href="#competition-directory">
              瀏覽全部 13 項賽事
            </a>
          </div>
        </div>
      ) : visibleFixtures.length === 0 ? (
        <div className="match-empty">
          <strong>
            {view === "today"
              ? `今日（${formatTaipeiDateHeading(todayKey)}）尚無符合條件的賽事`
              : view === "date"
                ? `${formatTaipeiDateHeading(selectedDate)} 尚無符合條件的賽事`
                : "目前篩選條件下沒有即將進行的賽事"}
          </strong>
          <p>
            {nextScheduledDate && (view === "today" || view === "date")
              ? `最近的排定賽事在 ${formatTaipeiDateHeading(nextScheduledDate)}，可切換至該日或查看全部未來賽程。`
              : "可以切換日期、清除聯賽或球隊篩選以查看其他賽程。"}
          </p>
          <div className="empty-actions">
            {nextScheduledDate && (view === "today" || view === "date") ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => selectDate(nextScheduledDate)}
              >
                跳至 {formatTaipeiDateHeading(nextScheduledDate)}
              </button>
            ) : null}
            <button type="button" className="btn-secondary" onClick={resetFilters}>
              查看全部未來賽程（{fixtures.length} 場）
            </button>
          </div>
        </div>
      ) : (
        <div className="schedule-groups">
          {groupedByDate.map((group) => {
            const label = formatTaipeiDateHeading(group.dateKey);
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
                    {label}
                    {rel ? <span className="day-badge">{rel}</span> : null}
                  </h3>
                  <small>{group.fixtures.length} 場賽事 · 台灣時間</small>
                </div>
                <div className="match-grid">
                  {group.fixtures.map((fixture) => (
                    <OverviewMatchCard
                      key={fixture.id}
                      fixture={fixture}
                      broadcastOverrides={broadcastOverrides}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {newsNavEnabled && matchedRelatedNews.length > 0 ? (
        <RelatedNewsSlot
          heading={
            activeTeamLabel
              ? `${activeTeamLabel}相關轉會與動態`
              : `${COMPETITIONS.find((c) => c.slug === selectedCompetition)?.shortName ?? "賽事"}相關轉會與動態`
          }
          articles={matchedRelatedNews}
          intelligenceByArticleId={relatedNewsIntel}
          newsEnabled={newsNavEnabled}
          maxItems={3}
        />
      ) : null}
    </section>
  );
}

"use client";

import { useMemo, useState } from "react";
import {
  buildTeamScheduleIcs,
  buildTeamScheduleIcsFilename,
  filterFixturesByTaipeiRange,
  type IcsFixtureInput,
} from "../../lib/matches/ics";
import { shiftTaipeiDateKey } from "../../lib/matches/normalize";

export type TeamExportRangePreset = "season" | "30d" | "7d";

type TeamCalendarExportButtonProps = {
  teamName: string;
  teamKey?: string;
  fixtures: readonly IcsFixtureInput[];
  todayKey: string;
  compact?: boolean;
};

const RANGE_LABELS: Record<TeamExportRangePreset, string> = {
  season: "整季已同步賽程",
  "30d": "未來 30 天",
  "7d": "未來 7 天",
};

export function TeamCalendarExportButton({
  teamName,
  teamKey,
  fixtures,
  todayKey,
  compact = false,
}: TeamCalendarExportButtonProps) {
  const [preset, setPreset] = useState<TeamExportRangePreset>("season");
  const [downloadedCount, setDownloadedCount] = useState<number | null>(null);

  const bounds = useMemo(() => {
    if (preset === "7d") {
      return { fromDateKey: todayKey, toDateKey: shiftTaipeiDateKey(todayKey, 6) };
    }
    if (preset === "30d") {
      return { fromDateKey: todayKey, toDateKey: shiftTaipeiDateKey(todayKey, 29) };
    }
    return { fromDateKey: null, toDateKey: null };
  }, [preset, todayKey]);

  const matchedFixtures = useMemo(
    () =>
      filterFixturesByTaipeiRange(
        fixtures,
        bounds.fromDateKey,
        bounds.toDateKey,
      ),
    [fixtures, bounds],
  );

  function handleExport() {
    if (matchedFixtures.length === 0) return;
    const origin =
      typeof window !== "undefined" ? window.location.origin : undefined;
    const ics = buildTeamScheduleIcs({
      teamName,
      teamKey,
      fixtures: matchedFixtures,
      rangeLabel: RANGE_LABELS[preset],
      fromDateKey: bounds.fromDateKey,
      toDateKey: bounds.toDateKey,
      siteUrl: origin,
    });
    const filename = buildTeamScheduleIcsFilename({
      teamName,
      teamKey,
      fromDateKey: bounds.fromDateKey,
      toDateKey: bounds.toDateKey,
      rangeSlug: preset,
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
    setDownloadedCount(matchedFixtures.length);
    window.setTimeout(() => setDownloadedCount(null), 2600);
  }

  return (
    <div
      className={`team-ics-export${compact ? " team-ics-export--compact" : ""}`}
      role="group"
      aria-label={`匯出 ${teamName} 球隊賽程 .ics`}
    >
      <label className="team-ics-export__range">
        <span className="sr-only">匯出區間</span>
        <select
          value={preset}
          onChange={(event) =>
            setPreset(event.target.value as TeamExportRangePreset)
          }
          aria-label={`${teamName} 賽程匯出區間`}
        >
          <option value="season">整季賽程</option>
          <option value="30d">未來 30 天</option>
          <option value="7d">未來 7 天</option>
        </select>
      </label>
      <button
        type="button"
        className={`ics-btn${compact ? " ics-btn--compact" : ""}${downloadedCount !== null ? " is-done" : ""}`}
        onClick={handleExport}
        disabled={matchedFixtures.length === 0}
        aria-label={`匯出 ${teamName}${RANGE_LABELS[preset]}（${matchedFixtures.length} 場，.ics 格式）`}
        title={
          matchedFixtures.length > 0
            ? `匯出 ${teamName} ${RANGE_LABELS[preset]}共 ${matchedFixtures.length} 場至行事曆（台灣時間 Asia/Taipei，含延期與取消標示）`
            : "此區間目前無已同步賽程可匯出"
        }
      >
        <span aria-hidden="true">{downloadedCount !== null ? "✓" : "📅"}</span>
        <span>
          {downloadedCount !== null
            ? `已匯出 ${downloadedCount} 場`
            : compact
              ? `匯出 .ics (${matchedFixtures.length})`
              : `匯出 ${teamName} 賽程 .ics（${matchedFixtures.length} 場）`}
        </span>
      </button>
    </div>
  );
}

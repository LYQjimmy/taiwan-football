"use client";

import { useState } from "react";
import {
  buildFixtureIcs,
  buildFixtureIcsFilename,
  type IcsFixtureInput,
} from "../../lib/matches/ics";

type CalendarExportButtonProps = {
  fixture: IcsFixtureInput;
  compact?: boolean;
};

export function CalendarExportButton({
  fixture,
  compact = false,
}: CalendarExportButtonProps) {
  const [downloaded, setDownloaded] = useState(false);

  const baseLabel =
    fixture.status === "cancelled"
      ? "匯出取消通知"
      : fixture.status === "postponed"
        ? "匯出延期提醒"
        : "加入行事曆";

  function handleDownload() {
    const origin =
      typeof window !== "undefined" ? window.location.origin : undefined;
    const ics = buildFixtureIcs({ ...fixture, siteUrl: origin });
    const filename = buildFixtureIcsFilename(fixture);
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setDownloaded(true);
    window.setTimeout(() => setDownloaded(false), 2200);
  }

  return (
    <button
      type="button"
      className={`ics-btn${compact ? " ics-btn--compact" : ""}${downloaded ? " is-done" : ""}`}
      onClick={handleDownload}
      aria-label={`${baseLabel}（${fixture.homeTeamName} 對 ${fixture.awayTeamName}，.ics 格式）`}
      title={
        fixture.status === "cancelled"
          ? "下載取消狀態 .ics 行事曆通知（可更新原行程）"
          : fixture.status === "postponed"
            ? "下載延期標註 .ics 行事曆檔"
            : "匯出單場賽事至行事曆（台灣時間 .ics）"
      }
    >
      <span aria-hidden="true">{downloaded ? "✓" : "＋"}</span>
      <span>{downloaded ? "已下載 .ics" : compact ? "行事曆" : `${baseLabel} .ics`}</span>
    </button>
  );
}

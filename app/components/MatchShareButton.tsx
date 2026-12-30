"use client";

import { useState } from "react";

type MatchShareButtonProps = {
  competitionShortName: string;
  homeTeamName: string;
  awayTeamName: string;
  kickoffDateZh: string;
  kickoffTimeZh: string;
  viewingSlotLabelZh: string;
  broadcastLabelZh: string;
  matchPath: string;
  statusLabelZh?: string | null;
};

export function buildMatchShareText(
  props: MatchShareButtonProps,
  origin?: string,
): string {
  const fullUrl = origin
    ? `${origin.replace(/\/+$/, "")}${props.matchPath}`
    : props.matchPath;
  const statusTag = props.statusLabelZh ? `[${props.statusLabelZh}] ` : "";
  return [
    `⚽ ${statusTag}${props.competitionShortName}｜${props.homeTeamName} vs ${props.awayTeamName}`,
    `🕒 台灣時間：${props.kickoffDateZh} ${props.kickoffTimeZh}（${props.viewingSlotLabelZh}）`,
    `📺 台灣轉播：${props.broadcastLabelZh}`,
    `🔗 賽事詳情與行事曆：${fullUrl}`,
    "#台灣足球人 #FOOTBALL101",
  ].join("\n");
}

export function MatchShareButton(props: MatchShareButtonProps) {
  const [copied, setCopied] = useState(false);
  const [fallbackText, setFallbackText] = useState<string | null>(null);

  async function handleCopy() {
    const origin =
      typeof window !== "undefined" ? window.location.origin : undefined;
    const text = buildMatchShareText(props, origin);
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setFallbackText(null);
        window.setTimeout(() => setCopied(false), 2400);
        return;
      }
    } catch {
      // Fallback to selectable textarea below when clipboard permission is unavailable
    }
    setFallbackText(text);
  }

  return (
    <div className="match-share-box">
      <button
        type="button"
        className={`btn-secondary match-share-btn${copied ? " is-done" : ""}`}
        onClick={handleCopy}
        aria-label={`複製 ${props.homeTeamName} 對 ${props.awayTeamName} 分享文案`}
      >
        <span aria-hidden="true">{copied ? "✓" : "📋"}</span>
        <span>{copied ? "已複製分享文案（可貼 LINE／Threads）" : "複製球迷分享文案"}</span>
      </button>
      {fallbackText ? (
        <textarea
          className="match-share-fallback"
          readOnly
          rows={5}
          value={fallbackText}
          aria-label="手動複製分享文案"
          onFocus={(e) => e.currentTarget.select()}
        />
      ) : null}
    </div>
  );
}

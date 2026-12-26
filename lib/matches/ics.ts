import { formatTaipeiKickoff, taipeiDateKey } from "./normalize";
import type { FixtureStatus } from "./types";

export type IcsFixtureInput = {
  id: string;
  kickoffAt: string;
  status: FixtureStatus;
  round?: string | null;
  competitionNameZh: string;
  competitionShortName: string;
  competitionSlug: string;
  homeTeamName: string;
  awayTeamName: string;
  siteUrl?: string;
};

const DEFAULT_MATCH_DURATION_MS = 2 * 60 * 60 * 1_000;
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1_000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Formats an instant as local Asia/Taipei wall-clock time (UTC+8, no DST)
 * in RFC 5545 `YYYYMMDDTHHMMSS` form.
 */
export function formatIcsTaipeiLocal(isoOrDate: string | Date): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  const shifted = new Date(date.getTime() + TAIPEI_OFFSET_MS);
  return (
    `${shifted.getUTCFullYear()}` +
    `${pad2(shifted.getUTCMonth() + 1)}` +
    `${pad2(shifted.getUTCDate())}T` +
    `${pad2(shifted.getUTCHours())}` +
    `${pad2(shifted.getUTCMinutes())}` +
    `${pad2(shifted.getUTCSeconds())}`
  );
}

/**
 * Formats an instant in UTC `YYYYMMDDTHHMMSSZ` form for DTSTAMP.
 */
export function formatIcsUtc(isoOrDate: string | Date): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  return (
    `${date.getUTCFullYear()}` +
    `${pad2(date.getUTCMonth() + 1)}` +
    `${pad2(date.getUTCDate())}T` +
    `${pad2(date.getUTCHours())}` +
    `${pad2(date.getUTCMinutes())}` +
    `${pad2(date.getUTCSeconds())}Z`
  );
}

/**
 * RFC 5545 section 3.3.11 TEXT escaping.
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

/**
 * RFC 5545 section 3.1 line folding at 75 UTF-8 octets using CRLF + SPACE.
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  const maxBytes = 75;
  if (encoder.encode(line).length <= maxBytes) return line;

  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;

  for (const char of line) {
    const charBytes = encoder.encode(char).length;
    const limit = chunks.length === 0 ? maxBytes : maxBytes - 1;
    if (currentBytes + charBytes > limit && current.length > 0) {
      chunks.push(current);
      current = char;
      currentBytes = charBytes;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }
  if (current.length > 0) chunks.push(current);

  return chunks.join("\r\n ");
}

function icsStatusForFixture(status: FixtureStatus): {
  icsStatus: "CONFIRMED" | "TENTATIVE" | "CANCELLED";
  titlePrefix: string;
  statusNote: string;
  transp: "OPAQUE" | "TRANSPARENT";
} {
  if (status === "postponed") {
    return {
      icsStatus: "TENTATIVE",
      titlePrefix: "[延期] ",
      statusNote:
        "賽事狀態：延期（原訂開賽時間僅供參考，實際補賽時間請以主辦單位最新公告為準；本檔為單場匯出，重新匯入無法保證自動更新既有行事曆行程，請手動確認調整）。",
      transp: "TRANSPARENT",
    };
  }
  if (status === "cancelled") {
    return {
      icsStatus: "CANCELLED",
      titlePrefix: "[取消] ",
      statusNote:
        "賽事狀態：已取消（本檔僅供記錄取消狀態，重新匯入無法保證自動刪除或更新已匯入的既有行程，請於您的行事曆中手動移除原行程）。",
      transp: "TRANSPARENT",
    };
  }
  if (status === "suspended") {
    return {
      icsStatus: "TENTATIVE",
      titlePrefix: "[暫停] ",
      statusNote:
        "賽事狀態：暫停（實際恢復或補賽時間請以主辦單位最新公告為準；本檔為單場匯出，重新匯入無法保證自動更新既有行事曆行程，請手動確認）。",
      transp: "TRANSPARENT",
    };
  }
  return {
    icsStatus: "CONFIRMED",
    titlePrefix: "",
    statusNote:
      "賽事狀態：預計開賽（時間已換算為台灣時間 Asia/Taipei，賽程以主辦單位公告為準；若後續改期、延期或取消，重新匯入無法保證自動更新既有行程）。",
    transp: "OPAQUE",
  };
}

export function buildFixtureIcsFilename(fixture: Pick<
  IcsFixtureInput,
  "competitionSlug" | "homeTeamName" | "awayTeamName" | "kickoffAt" | "status"
>): string {
  const datePart = taipeiDateKey(fixture.kickoffAt).replace(/-/g, "");
  const slugify = (text: string) =>
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 28);
  const statusSuffix =
    fixture.status === "postponed"
      ? "-postponed"
      : fixture.status === "cancelled"
        ? "-cancelled"
        : fixture.status === "suspended"
          ? "-suspended"
          : "";
  const home = slugify(fixture.homeTeamName) || "home";
  const away = slugify(fixture.awayTeamName) || "away";
  return `${fixture.competitionSlug}-${datePart}-${home}-vs-${away}${statusSuffix}.ics`;
}

/**
 * Generates a standalone RFC 5545 single-fixture ICS payload pinned to
 * Asia/Taipei (UTC+8).
 *
 * Intentionally omits `SEQUENCE` because the fixture schema does not store a
 * monotonic event-revision counter (only sync batch timestamps). Re-importing
 * a postponed, rescheduled, or cancelled file therefore cannot guarantee
 * automatic updates to an already-imported calendar entry.
 */
export function buildFixtureIcs(
  fixture: IcsFixtureInput,
  now: Date = new Date(),
): string {
  const start = new Date(fixture.kickoffAt);
  if (Number.isNaN(start.getTime())) {
    throw new Error("invalid_fixture_kickoff");
  }
  const end = new Date(start.getTime() + DEFAULT_MATCH_DURATION_MS);
  const kickoff = formatTaipeiKickoff(fixture.kickoffAt);
  const state = icsStatusForFixture(fixture.status);

  const summary = `${state.titlePrefix}${fixture.homeTeamName} vs ${fixture.awayTeamName}（${fixture.competitionShortName}）`;
  const detailLines = [
    `賽事：${fixture.competitionNameZh}（${fixture.competitionShortName}）`,
    fixture.round ? `輪次：${fixture.round}` : null,
    `對戰：${fixture.homeTeamName} vs ${fixture.awayTeamName}`,
    `台灣時間：${kickoff.date} ${kickoff.time} (UTC+8)`,
    state.statusNote,
    fixture.siteUrl
      ? `更多賽程：${fixture.siteUrl.replace(/\/+$/, "")}/matches/${fixture.competitionSlug}`
      : null,
  ].filter((line): line is string => Boolean(line));

  const safeUid = `fixture-${fixture.id.replace(/[^a-zA-Z0-9._-]/g, "_")}@footballman.tw`;
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Taiwan Football//FOOTBALL 101 Match Centre//ZH-TW",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-TIMEZONE:Asia/Taipei",
    "BEGIN:VTIMEZONE",
    "TZID:Asia/Taipei",
    "X-LIC-LOCATION:Asia/Taipei",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:+0800",
    "TZOFFSETTO:+0800",
    "TZNAME:CST",
    "DTSTART:19700101T000000",
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    `UID:${safeUid}`,
    `DTSTAMP:${formatIcsUtc(now)}`,
    `DTSTART;TZID=Asia/Taipei:${formatIcsTaipeiLocal(start)}`,
    `DTEND;TZID=Asia/Taipei:${formatIcsTaipeiLocal(end)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(detailLines.join("\n"))}`,
    `STATUS:${state.icsStatus}`,
    `TRANSP:${state.transp}`,
    `CATEGORIES:${escapeIcsText(fixture.competitionShortName)},足球賽事`,
    ...(fixture.siteUrl
      ? [`URL:${fixture.siteUrl.replace(/\/+$/, "")}/matches/${fixture.competitionSlug}`]
      : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];

  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

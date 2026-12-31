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
  broadcastNote?: string | null;
};

export type TeamScheduleIcsInput = {
  teamName: string;
  teamKey?: string;
  fixtures: readonly IcsFixtureInput[];
  rangeLabel?: string;
  fromDateKey?: string | null;
  toDateKey?: string | null;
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

function buildVeventLines(
  fixture: IcsFixtureInput,
  dtStamp: string,
  siteUrl?: string,
  isBatch = false,
): string[] {
  const start = new Date(fixture.kickoffAt);
  if (Number.isNaN(start.getTime())) {
    throw new Error("invalid_fixture_kickoff");
  }
  const end = new Date(start.getTime() + DEFAULT_MATCH_DURATION_MS);
  const kickoff = formatTaipeiKickoff(fixture.kickoffAt);
  const state = icsStatusForFixture(fixture.status);
  const effectiveSiteUrl = fixture.siteUrl ?? siteUrl;

  const summary = `${state.titlePrefix}${fixture.homeTeamName} vs ${fixture.awayTeamName}（${fixture.competitionShortName}）`;
  const detailLines = [
    `賽事：${fixture.competitionNameZh}（${fixture.competitionShortName}）`,
    fixture.round ? `輪次：${fixture.round}` : null,
    `對戰：${fixture.homeTeamName} vs ${fixture.awayTeamName}`,
    `台灣時間：${kickoff.date} ${kickoff.time} (UTC+8)`,
    fixture.broadcastNote ? `台灣轉播參考：${fixture.broadcastNote}` : null,
    isBatch
      ? `${state.statusNote}（本檔為球隊批次賽程匯出）`
      : state.statusNote,
    effectiveSiteUrl
      ? `更多賽程：${effectiveSiteUrl.replace(/\/+$/, "")}/matches/${fixture.competitionSlug}`
      : null,
  ].filter((line): line is string => Boolean(line));

  const safeUid = `fixture-${fixture.id.replace(/[^a-zA-Z0-9._-]/g, "_")}@footballman.tw`;
  return [
    "BEGIN:VEVENT",
    `UID:${safeUid}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;TZID=Asia/Taipei:${formatIcsTaipeiLocal(start)}`,
    `DTEND;TZID=Asia/Taipei:${formatIcsTaipeiLocal(end)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(detailLines.join("\n"))}`,
    `STATUS:${state.icsStatus}`,
    `TRANSP:${state.transp}`,
    `CATEGORIES:${escapeIcsText(fixture.competitionShortName)},足球賽事`,
    ...(effectiveSiteUrl
      ? [`URL:${effectiveSiteUrl.replace(/\/+$/, "")}/matches/${fixture.competitionSlug}`]
      : []),
    "END:VEVENT",
  ];
}

const VTIMEZONE_TAIPEI_LINES: readonly string[] = [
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
];

/**
 * Filters fixtures by inclusive Asia/Taipei date-key bounds (`YYYY-MM-DD`),
 * deduplicates by `id`, and sorts chronologically by `kickoffAt`.
 */
export function filterFixturesByTaipeiRange<T extends Pick<IcsFixtureInput, "id" | "kickoffAt">>(
  fixtures: readonly T[],
  fromDateKey?: string | null,
  toDateKey?: string | null,
): T[] {
  const from = fromDateKey?.trim() || null;
  const to = toDateKey?.trim() || null;
  const byId = new Map<string, T>();
  for (const fixture of fixtures) {
    const start = new Date(fixture.kickoffAt);
    if (Number.isNaN(start.getTime())) continue;
    const dayKey = taipeiDateKey(fixture.kickoffAt);
    if (from && dayKey < from) continue;
    if (to && dayKey > to) continue;
    if (!byId.has(fixture.id)) {
      byId.set(fixture.id, fixture);
    }
  }
  return [...byId.values()].sort(
    (a, b) => Date.parse(a.kickoffAt) - Date.parse(b.kickoffAt) || a.id.localeCompare(b.id),
  );
}

export function buildTeamScheduleIcsFilename(options: {
  teamName: string;
  teamKey?: string;
  fromDateKey?: string | null;
  toDateKey?: string | null;
  rangeSlug?: string | null;
}): string {
  const slugify = (text: string) =>
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32);
  const teamPart = slugify(options.teamKey || options.teamName) || "team";
  const fromPart = options.fromDateKey?.replace(/-/g, "");
  const toPart = options.toDateKey?.replace(/-/g, "");
  const rangePart =
    fromPart && toPart
      ? `${fromPart}-${toPart}`
      : fromPart
        ? `from-${fromPart}`
        : toPart
          ? `until-${toPart}`
          : slugify(options.rangeSlug || "") || "season";
  return `team-${teamPart}-${rangePart}.ics`;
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
  const dtStamp = formatIcsUtc(now);
  const eventLines = buildVeventLines(fixture, dtStamp, fixture.siteUrl, false);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Taiwan Football//FOOTBALL 101 Match Centre//ZH-TW",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-TIMEZONE:Asia/Taipei",
    ...VTIMEZONE_TAIPEI_LINES,
    ...eventLines,
    "END:VCALENDAR",
  ];

  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

/**
 * Generates a multi-event RFC 5545 ICS calendar for a single team's season or
 * Taipei date-range schedule. Preserves Asia/Taipei cross-day times, postponed/
 * cancelled/suspended markers, stable per-fixture UIDs, and omits `SEQUENCE`.
 */
export function buildTeamScheduleIcs(
  input: TeamScheduleIcsInput,
  now: Date = new Date(),
): string {
  const selected = filterFixturesByTaipeiRange(
    input.fixtures,
    input.fromDateKey,
    input.toDateKey,
  );
  if (selected.length === 0) {
    throw new Error("empty_team_schedule");
  }
  const dtStamp = formatIcsUtc(now);
  const rangeLabel =
    input.rangeLabel?.trim() ||
    (input.fromDateKey && input.toDateKey
      ? `${input.fromDateKey} 至 ${input.toDateKey}`
      : "整季已同步賽程");
  const calName = `${input.teamName}賽程（${rangeLabel}）｜FOOTBALL 101`;
  const calDesc = `台灣足球人 FOOTBALL 101 匯出：${input.teamName} ${rangeLabel}（共 ${selected.length} 場，台灣時間 Asia/Taipei）。若後續賽程異動，重新匯入無法保證自動更新既有行事曆行程。`;

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Taiwan Football//FOOTBALL 101 Match Centre//ZH-TW",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    `X-WR-CALDESC:${escapeIcsText(calDesc)}`,
    "X-WR-TIMEZONE:Asia/Taipei",
    ...VTIMEZONE_TAIPEI_LINES,
    ...selected.flatMap((fixture) =>
      buildVeventLines(fixture, dtStamp, input.siteUrl, true),
    ),
    "END:VCALENDAR",
  ];

  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

export type MergedFavoritesIcsInput = {
  fixtures: readonly IcsFixtureInput[];
  label?: string;
  fromDateKey?: string | null;
  toDateKey?: string | null;
  siteUrl?: string;
};

export function buildMergedFavoritesIcsFilename(options?: {
  todayKey?: string;
  rangeSlug?: string | null;
}): string {
  const datePart = options?.todayKey?.replace(/-/g, "") || "all";
  const suffix = options?.rangeSlug ? `-${options.rangeSlug.replace(/[^a-z0-9-]+/gi, "")}` : "";
  return `my-football-favorites-${datePart}${suffix}.ics`;
}

/**
 * Merges and deduplicates all user-favorited team & league upcoming fixtures
 * into one RFC 5545 `.ics` calendar pinned to Asia/Taipei with Taiwan broadcast notes.
 */
export function buildMergedFavoritesIcs(
  input: MergedFavoritesIcsInput,
  now: Date = new Date(),
): string {
  const selected = filterFixturesByTaipeiRange(
    input.fixtures,
    input.fromDateKey,
    input.toDateKey,
  );
  if (selected.length === 0) {
    throw new Error("empty_favorites_schedule");
  }
  const dtStamp = formatIcsUtc(now);
  const label = input.label?.trim() || "我的收藏賽程";
  const calName = `${label}｜FOOTBALL 101`;
  const calDesc = `台灣足球人 FOOTBALL 101 匯出：${label}（合併去重共 ${selected.length} 場，台灣時間 Asia/Taipei，含轉播平台參考）。若後續賽程異動，重新匯入無法保證自動更新既有行事曆行程。`;

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Taiwan Football//FOOTBALL 101 Match Centre//ZH-TW",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    `X-WR-CALDESC:${escapeIcsText(calDesc)}`,
    "X-WR-TIMEZONE:Asia/Taipei",
    ...VTIMEZONE_TAIPEI_LINES,
    ...selected.flatMap((fixture) =>
      buildVeventLines(fixture, dtStamp, input.siteUrl, true),
    ),
    "END:VCALENDAR",
  ];

  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

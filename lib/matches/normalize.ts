import { COMPETITIONS, getCompetitionBySlug } from "./catalog";
import type {
  CompetitionSyncResult,
  FixtureStatus,
  MatchSyncPayload,
  NormalizedFixture,
  NormalizedTeam,
} from "./types";

const TEAM_ALIASES: Readonly<Record<string, string>> = {
  "internazionale milano": "inter milan",
  "inter": "inter milan",
  "ac milan": "milan",
  "paris sg": "paris saint germain",
  "psg": "paris saint germain",
  "bayern munchen": "bayern munich",
  "atletico de madrid": "atletico madrid",
  "athletic club": "athletic bilbao",
  "athletic": "athletic bilbao",
  "olympique de marseille": "marseille",
  "olympique lyonnais": "lyon",
  "as monaco": "monaco",
  "sporting cp": "sporting lisbon",
  "sporting club de portugal": "sporting lisbon",
  "psv eindhoven": "psv",
};

const ALLOWED_LOGO_HOSTS = new Set([
  "media.api-sports.io",
  "media-1.api-sports.io",
  "media-2.api-sports.io",
  "media-3.api-sports.io",
  "media-4.api-sports.io",
  "crests.football-data.org",
]);

const STATUS_VALUES = new Set<FixtureStatus>([
  "scheduled",
  "postponed",
  "cancelled",
  "suspended",
  "in_progress",
  "finished",
]);

export function canonicalTeamKey(name: string) {
  let key = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/^(fc|afc|cf|ac|ssc|rcd|rc|rb)\s+/, "")
    .replace(/\s+(fc|afc|cf|ac|ssc|calcio)$/g, "")
    .replace(/\s+/g, " ");

  key = TEAM_ALIASES[key] ?? key;
  return key;
}

export function mapApiFootballStatus(status: string): FixtureStatus {
  if (status === "PST") return "postponed";
  if (status === "CANC" || status === "ABD") return "cancelled";
  if (status === "SUSP" || status === "INT") return "suspended";
  if (["1H", "HT", "2H", "ET", "BT", "P", "LIVE"].includes(status)) {
    return "in_progress";
  }
  if (["FT", "AET", "PEN", "AWD", "WO"].includes(status)) {
    return "finished";
  }
  return "scheduled";
}

export function mapFootballDataStatus(status: string): FixtureStatus {
  if (status === "POSTPONED") return "postponed";
  if (status === "CANCELLED" || status === "AWARDED") return "cancelled";
  if (status === "SUSPENDED") return "suspended";
  if (["IN_PLAY", "PAUSED", "LIVE"].includes(status)) return "in_progress";
  if (status === "FINISHED") return "finished";
  return "scheduled";
}

export function apiFootballSeason(now: Date) {
  return now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
}

export function syncWindow(now: Date, days = 42) {
  const start = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ));
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + days);
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
  };
}

export function formatTaipeiKickoff(value: string) {
  const date = new Date(value);
  const dateParts = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  }).formatToParts(date);
  const month = dateParts.find((part) => part.type === "month")?.value ?? "";
  const day = dateParts.find((part) => part.type === "day")?.value ?? "";
  const weekday = dateParts.find((part) => part.type === "weekday")?.value ?? "";
  const time = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);

  return { date: `${month}月${day}日 ${weekday}`, time };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validIso(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

function cleanText(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  return cleaned && cleaned.length <= max ? cleaned : null;
}

function cleanLogoUrl(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.length > 500) return null;

  try {
    const url = new URL(value);
    return url.protocol === "https:" && ALLOWED_LOGO_HOSTS.has(url.hostname)
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function parseTeam(value: unknown): NormalizedTeam | null {
  if (!isRecord(value)) return null;
  const providerId = cleanText(value.providerId, 80);
  const name = cleanText(value.name, 200);
  if (!providerId || !name) return null;
  return { providerId, name, logoUrl: cleanLogoUrl(value.logoUrl) };
}

function parseFixture(
  value: unknown,
  expectedCompetitionId: string,
  expectedProvider: "api_football" | "football_data",
): NormalizedFixture | null {
  if (!isRecord(value)) return null;
  const providerFixtureId = cleanText(value.providerFixtureId, 80);
  const round = value.round == null ? null : cleanText(value.round, 160);
  const homeTeam = parseTeam(value.homeTeam);
  const awayTeam = parseTeam(value.awayTeam);
  if (
    value.provider !== expectedProvider ||
    value.competitionId !== expectedCompetitionId ||
    !providerFixtureId ||
    !validIso(value.kickoffAt) ||
    typeof value.status !== "string" ||
    !STATUS_VALUES.has(value.status as FixtureStatus) ||
    !homeTeam ||
    !awayTeam ||
    homeTeam.providerId === awayTeam.providerId
  ) {
    return null;
  }

  return {
    provider: expectedProvider,
    providerFixtureId,
    competitionId: expectedCompetitionId,
    kickoffAt: new Date(value.kickoffAt).toISOString(),
    status: value.status as FixtureStatus,
    round,
    homeTeam,
    awayTeam,
  };
}

function parseResult(value: unknown): CompetitionSyncResult | null {
  if (!isRecord(value)) return null;
  if (value.provider !== "api_football" && value.provider !== "football_data") {
    return null;
  }
  const competition = COMPETITIONS.find((item) => item.id === value.competitionId);
  if (!competition || typeof value.supported !== "boolean" || typeof value.success !== "boolean") {
    return null;
  }
  if (value.provider === "football_data" && !competition.footballDataCode && value.supported) {
    return null;
  }
  if (!Array.isArray(value.fixtures) || value.fixtures.length > 1_500) return null;
  const fixtures = value.fixtures.map((fixture) =>
    parseFixture(fixture, competition.id, value.provider as "api_football" | "football_data"),
  );
  if (fixtures.some((fixture) => fixture == null)) return null;

  return {
    competitionId: competition.id,
    provider: value.provider,
    supported: value.supported,
    success: value.success,
    fixtures: fixtures as NormalizedFixture[],
    errorClass: cleanText(value.errorClass, 80) ?? undefined,
  };
}

export function parseMatchSyncPayload(value: unknown): MatchSyncPayload {
  if (!isRecord(value) || !validIso(value.startedAt) || !validIso(value.completedAt)) {
    throw new Error("invalid_sync_payload");
  }
  if (
    typeof value.windowFrom !== "string" ||
    typeof value.windowTo !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.windowFrom) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.windowTo) ||
    !isRecord(value.requestCounts) ||
    !Number.isInteger(value.requestCounts.apiFootball) ||
    !Number.isInteger(value.requestCounts.footballData) ||
    !Array.isArray(value.results) ||
    value.results.length > 50
  ) {
    throw new Error("invalid_sync_payload");
  }
  const results = value.results.map(parseResult);
  if (results.some((result) => result == null)) {
    throw new Error("invalid_sync_payload");
  }

  return {
    startedAt: new Date(value.startedAt).toISOString(),
    completedAt: new Date(value.completedAt).toISOString(),
    windowFrom: value.windowFrom,
    windowTo: value.windowTo,
    requestCounts: {
      apiFootball: value.requestCounts.apiFootball as number,
      footballData: value.requestCounts.footballData as number,
    },
    results: results as CompetitionSyncResult[],
  };
}

export function competitionSlugIsSupported(slug: string) {
  return Boolean(getCompetitionBySlug(slug));
}


import { COMPETITIONS, getCompetitionBySlug } from "./catalog";
import {
  isQuotaRunId,
  parseQuotaSettlementEnvelope,
} from "./quota-contract";
import type {
  CompetitionSyncResult,
  FixtureProvider,
  FixtureStatus,
  MatchSyncPayload,
  NormalizedFixture,
  NormalizedTeam,
} from "./types";

// Bounded payload contract. A two-season catalog currently produces at most
// 38 API-Football results (19 league IDs x 2 seasons) + 13 football-data
// results = 51. The limit is deliberately larger so catalog growth is not a
// breaking change, while still rejecting unbounded arrays. The ingest route's
// 2 MB body cap remains the primary size guard.
export const MAX_MATCH_SYNC_RESULTS = 200;
export const MAX_MATCH_SYNC_FIXTURES_PER_RESULT = 1_500;

const TEAM_ALIASES: Readonly<Record<string, string>> = {
  // Premier League / English
  "brighton and hove albion": "brighton",
  "wolverhampton wanderers": "wolves",
  "tottenham": "tottenham hotspur",
  "manchester utd": "manchester united",
  "man united": "manchester united",
  "man city": "manchester city",
  "nottingham": "nottingham forest",
  "west ham": "west ham united",
  "newcastle": "newcastle united",
  "leeds": "leeds united",
  "sheffield utd": "sheffield united",
  "west brom": "west bromwich albion",
  "qpr": "queens park rangers",
  // LaLiga / Spanish
  "atletico de madrid": "atletico madrid",
  "athletic club": "athletic bilbao",
  "athletic": "athletic bilbao",
  "betis": "real betis",
  "real betis balompie": "real betis",
  "deportivo alaves": "alaves",
  "celta de vigo": "celta vigo",
  "real club celta de vigo": "celta vigo",
  "espanyol barcelona": "espanyol",
  "espanyol de barcelona": "espanyol",
  "rayo vallecano de madrid": "rayo vallecano",
  "real sociedad de futbol": "real sociedad",
  "real valladolid": "valladolid",
  "real oviedo": "oviedo",
  "real racing": "racing santander",
  "racing de santander": "racing santander",
  "real racing club de santander": "racing santander",
  "racing club de santander": "racing santander",
  "malaga": "malaga",
  "levante ud": "levante",
  "real sporting de gijon": "sporting gijon",
  "sporting de gijon": "sporting gijon",
  "deportivo de la coruna": "deportivo la coruna",
  "deportivo la coruna": "deportivo la coruna",
  // Serie A / Italian
  "internazionale milano": "inter milan",
  "internazionale": "inter milan",
  "inter": "inter milan",
  "ac milan": "milan",
  "como 1907": "como",
  "bologna 1909": "bologna",
  "bologna fc 1909": "bologna",
  "hellas verona": "verona",
  "parma calcio 1913": "parma",
  "parma calcio": "parma",
  "pisa sporting": "pisa",
  "monza 1912": "monza",
  "us salernitana 1919": "salernitana",
  "salernitana 1919": "salernitana",
  // Bundesliga / German
  "bayern munchen": "bayern munich",
  "bayer 04 leverkusen": "bayer leverkusen",
  "bayer": "bayer leverkusen",
  "borussia monchengladbach": "monchengladbach",
  "m gladbach": "monchengladbach",
  "mgladbach": "monchengladbach",
  "mainz 05": "mainz",
  "1 fsv mainz 05": "mainz",
  "heidenheim 1846": "heidenheim",
  "bochum 1848": "bochum",
  "st pauli 1910": "st pauli",
  "pauli": "st pauli",
  "darmstadt 98": "darmstadt",
  "paderborn 07": "paderborn",
  "hannover 96": "hannover",
  "hoffenheim 1899": "hoffenheim",
  "schalke 04": "schalke",
  "hertha bsc": "hertha berlin",
  "hsv": "hamburger sv",
  "hamburger": "hamburger sv",
  "fortuna dusseldorf": "fortuna dusseldorf",
  "dusseldorf": "fortuna dusseldorf",
  "fc koln": "koln",
  "cologne": "koln",
  "rb leipzig": "rb leipzig",
  "leipzig": "rb leipzig",
  "rasenballsport leipzig": "rb leipzig",
  // Ligue 1 / French
  "paris sg": "paris saint germain",
  "psg": "paris saint germain",
  "olympique de marseille": "marseille",
  "olympique lyonnais": "lyon",
  "as monaco": "monaco",
  "lille osc": "lille",
  "losc lille": "lille",
  "stade brestois 29": "brest",
  "stade brestois": "brest",
  "stade rennais": "rennes",
  "stade rennais fc 1901": "rennes",
  "stade de reims": "reims",
  "strasbourg alsace": "strasbourg",
  "angers sco": "angers",
  "aj auxerre": "auxerre",
  "montpellier hsc": "montpellier",
  "clermont foot 63": "clermont foot",
  "troyes ac": "troyes",
  "es troyes ac": "troyes",
  "es troyes": "troyes",
  "racing club de lens": "lens",
  "rc lens": "lens",
  "le mans": "le mans",
  "sv 07 elversberg": "elversberg",
  "07 elversberg": "elversberg",
  "pae aek": "aek athens",
  "aek athens": "aek athens",
  "aek": "aek athens",
  "sabah fk": "sabah",
  "viking fk": "viking",
  "girondins de bordeaux": "bordeaux",
  "st etienne": "saint etienne",
  // Other UCL regulars
  "sporting cp": "sporting lisbon",
  "sporting clube de portugal": "sporting lisbon",
  "sporting club de portugal": "sporting lisbon",
  "sporting clube de braga": "braga",
  "vitoria de guimaraes": "vitoria guimaraes",
  "ajax amsterdam": "ajax",
  "psv eindhoven": "psv",
  "feyenoord rotterdam": "feyenoord",
  "az": "az alkmaar",
  "twente enschede": "twente",
  "club brugge kv": "club brugge",
  "royale union saint gilloise": "union saint gilloise",
  "union sg": "union saint gilloise",
  "saint gilloise": "union saint gilloise",
  "royal antwerp": "antwerp",
  "red bull salzburg": "salzburg",
  "rapid wien": "rapid vienna",
  "sk rapid": "rapid vienna",
  "lask linz": "lask",
  "basel 1893": "basel",
  "crvena zvezda": "red star belgrade",
  "red star": "red star belgrade",
  "olympiakos": "olympiacos",
  "olympiakos piraeus": "olympiacos",
  "olympiacos piraeus": "olympiacos",
  "paok salonika": "paok",
  "paok thessaloniki": "paok",
  "sparta praha": "sparta prague",
  "slavia praha": "slavia prague",
  "plzen": "viktoria plzen",
  "bodo": "bodo glimt",
  "kobenhavn": "copenhagen",
  "fck": "copenhagen",
  "ferencvarosi": "ferencvaros",
  "istanbul basaksehir": "basaksehir",
  "malmo": "malmo ff",
  "shakhtar": "shakhtar donetsk",
  "legia warszawa": "legia warsaw",
  "slovan": "slovan bratislava",
  "qarabag agdam": "qarabag",
  "kairat almaty": "kairat",
  "apoel": "apoel nicosia",
  "steaua bucuresti": "fcsb",
  "ludogorets razgrad": "ludogorets",
};

// Generic club markers only. Youth ("U21", "II"), reserve ("B") and women's
// ("Women", "Femenino") markers are intentionally NOT stripped: those are
// different teams and must keep different canonical keys.
const CLUB_PREFIX_TOKENS = [
  "real racing club de",
  "racing club de",
  "1 fc",
  "1 fsv",
  "tsg 1899",
  "sv 07",
  "olympique de",
  "deportivo de",
  "club",
  "afc",
  "ssc",
  "rcd",
  "acf",
  "losc",
  "ogc",
  "rsc",
  "krc",
  "gnk",
  "hnk",
  "vfb",
  "vfl",
  "tsg",
  "fsv",
  "sv",
  "sc",
  "sk",
  "sl",
  "fk",
  "aj",
  "ss",
  "us",
  "uc",
  "ud",
  "cd",
  "ca",
  "sd",
  "as",
  "ac",
  "rc",
  "rb",
  "fc",
  "cf",
  "es",
  "kv",
  "bsc",
  "pae",
  "bfk",
  "bk",
  "tc",
];
const CLUB_SUFFIX_TOKENS = [
  "1913",
  "1910",
  "1909",
  "1907",
  "1904",
  "1901",
  "1899",
  "1848",
  "1846",
  "calcio",
  "afc",
  "ssc",
  "cfc",
  "sco",
  "hsc",
  "osc",
  "bsc",
  "bc",
  "ac",
  "fc",
  "cf",
  "ud",
  "sc",
  "sv",
  "sk",
  "fk",
  "jk",
  "kv",
  "tc",
  "sfp",
  "29",
  "04",
  "05",
  "07",
  "98",
  "96",
  "63",
];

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

const PROTECTED_CANONICAL_NAMES = new Set([
  "paris fc",
  "rb leipzig",
  "bayer 04 leverkusen",
  "club brugge",
  "deportivo la coruna",
]);

function stripTrailingFoundingYear(key: string) {
  // Only strip trailing 4-digit founding years (1860-2099) when a real club
  // name remains before it. Leading-year names like "1860 munich" are untouched.
  const stripped = key.replace(/\s+(?:18[6-9]\d|19\d{2}|20\d{2})$/, "");
  return stripped.length >= 2 ? stripped : key;
}

function stripClubAffixes(key: string) {
  if (PROTECTED_CANONICAL_NAMES.has(key)) {
    return key;
  }
  let next = key;
  if (next === "club brugge kv") return "club brugge";
  if (next === "deportivo de la coruna") return "deportivo la coruna";

  // Strip trailing founding year first so "Bologna FC 1909" / "Stade Rennais FC 1901"
  // expose the trailing "fc" marker for clean stripping below.
  next = stripTrailingFoundingYear(next);
  if (PROTECTED_CANONICAL_NAMES.has(next)) {
    return next;
  }

  for (let pass = 0; pass < 2; pass += 1) {
    let changed = false;
    for (const token of CLUB_PREFIX_TOKENS) {
      if (next.length > token.length + 1 && next.startsWith(`${token} `)) {
        const candidate = next.slice(token.length + 1);
        if (PROTECTED_CANONICAL_NAMES.has(candidate)) {
          return candidate;
        }
        next = candidate;
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }

  for (let pass = 0; pass < 2; pass += 1) {
    let changed = false;
    for (const token of CLUB_SUFFIX_TOKENS) {
      if (next.length > token.length + 1 && next.endsWith(` ${token}`)) {
        const candidate = next.slice(0, -(token.length + 1));
        if (PROTECTED_CANONICAL_NAMES.has(candidate)) {
          return candidate;
        }
        next = candidate;
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }

  return stripTrailingFoundingYear(next);
}

// Stable, non-cryptographic hash used only when a name has no letters or
// digits left (for example "---"). The canonical key must never be empty.
function nameHash(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function canonicalTeamKey(name: string) {
  const normalized = name
    .normalize("NFKD")
    // Fold accents only after a Latin base letter, so "München" and "Munchen"
    // agree while marks that carry meaning in other scripts survive:
    // Japanese か + ゙ = が, Greek tonos/diaeresis, Arabic harakat, ...
    .replace(/(?<=\p{Script=Latin})\p{M}+/gu, "")
    .toLowerCase()
    // Fold Latin letters that do not decompose under NFKD (ø, ł, ß, đ, æ, œ).
    .replace(/ø/g, "o")
    .replace(/ł/g, "l")
    .replace(/ß/g, "ss")
    .replace(/đ/g, "d")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe")
    .replace(/&/g, " and ")
    // Keep combining marks in the key. Dropping them here would turn が back
    // into か even though the mark was deliberately preserved above.
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .normalize("NFC")
    // Drop marks that are not attached to a letter or digit (for example a
    // stray accent in malformed input) so they cannot start a key.
    .replace(/(?<![\p{L}\p{N}])\p{M}+/gu, "")
    .trim()
    .replace(/\s+/g, " ");

  if (!normalized) return `unnamed-${nameHash(name)}`;

  if (TEAM_ALIASES[normalized]) return TEAM_ALIASES[normalized];
  const stripped = stripClubAffixes(normalized);
  const key = stripped || normalized;
  return TEAM_ALIASES[key] ?? key;
}

// Provider-scoped disambiguator for two different clubs that share a display
// name. It is used when the same provider reports a different ID for a name
// that is already bound to another team, and when several same-name teams
// exist across providers so a name-only match would be arbitrary.
export function scopedTeamKey(
  baseKey: string,
  provider: FixtureProvider,
  providerId: string,
) {
  return `${baseKey}#${provider}:${providerId}`;
}

// Canonical key without the provider scope, used to find every team that
// shares a display name. canonicalTeamKey strips "#", so a scoped key always
// has exactly one scope separator.
export function baseTeamKey(canonicalKey: string) {
  const separator = canonicalKey.indexOf("#");
  return separator === -1 ? canonicalKey : canonicalKey.slice(0, separator);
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

export function taipeiDateKey(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

export function shiftTaipeiDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return shifted.toISOString().slice(0, 10);
}

const ZH_WEEKDAYS = ["週日", "週一", "週二", "週三", "週四", "週五", "週六"] as const;

export function formatTaipeiDateHeading(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const weekday = ZH_WEEKDAYS[probe.getUTCDay()] ?? "";
  return `${m}月${d}日 ${weekday}`;
}

export function formatTaipeiDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const taipei = new Date(date.getTime() + 8 * 60 * 60 * 1_000);
  const year = taipei.getUTCFullYear();
  const month = taipei.getUTCMonth() + 1;
  const day = taipei.getUTCDate();
  const hours = String(taipei.getUTCHours()).padStart(2, "0");
  const minutes = String(taipei.getUTCMinutes()).padStart(2, "0");
  return `${year}/${month}/${day} ${hours}:${minutes}`;
}

export const FIXTURE_STATUS_LABELS: Readonly<Partial<Record<FixtureStatus, string>>> = {
  postponed: "延期",
  cancelled: "取消",
  suspended: "暫停",
};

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
  if (
    !Array.isArray(value.fixtures) ||
    value.fixtures.length > MAX_MATCH_SYNC_FIXTURES_PER_RESULT
  ) {
    return null;
  }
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
    value.results.length > MAX_MATCH_SYNC_RESULTS
  ) {
    throw new Error("invalid_sync_payload");
  }
  const results = value.results.map(parseResult);
  if (results.some((result) => result == null)) {
    throw new Error("invalid_sync_payload");
  }

  let runId: string | undefined;
  if (value.runId !== undefined) {
    if (!isQuotaRunId(value.runId)) throw new Error("invalid_sync_payload");
    runId = value.runId;
  }

  let quota: MatchSyncPayload["quota"];
  if (value.quota !== undefined) {
    // Mode A has exactly two phases (catalog + fixtures). More than two
    // envelopes is not a shape Ingest can settle in one run.
    if (!Array.isArray(value.quota) || value.quota.length > 2) {
      throw new Error("invalid_sync_payload");
    }
    const reservationIds = new Set<string>();
    const parsed = value.quota.map((entry) => {
      const envelope = parseQuotaSettlementEnvelope(entry);
      if (!envelope || reservationIds.has(envelope.reservationId)) {
        throw new Error("invalid_sync_payload");
      }
      reservationIds.add(envelope.reservationId);
      return envelope;
    });
    quota = parsed;
  }

  let tags: string[] | undefined;
  if (value.tags !== undefined) {
    if (
      !Array.isArray(value.tags) ||
      value.tags.length > 16 ||
      value.tags.some(
        (tag) => typeof tag !== "string" || !/^[a-z0-9_:-]{1,80}$/.test(tag),
      )
    ) {
      throw new Error("invalid_sync_payload");
    }
    tags = value.tags as string[];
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
    ...(runId !== undefined ? { runId } : {}),
    ...(quota !== undefined ? { quota } : {}),
    ...(tags !== undefined ? { tags } : {}),
  };
}

export function competitionSlugIsSupported(slug: string) {
  return Boolean(getCompetitionBySlug(slug));
}


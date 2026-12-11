import {
  COMPETITIONS,
  getApiFootballFixtureLeagueIds,
} from "../../lib/matches/catalog";
import {
  mapApiFootballStatus,
  mapFootballDataStatus,
  syncWindow,
} from "../../lib/matches/normalize";
import type {
  CompetitionSyncResult,
  FixtureProvider,
  MatchSyncPayload,
  NormalizedFixture,
  NormalizedTeam,
} from "../../lib/matches/types";

interface Env {
  API_FOOTBALL_KEY?: string;
  FOOTBALL_DATA_KEY?: string;
  MATCHES_SIDECAR_TOKEN?: string;
  SITES_INTERNAL_BASE_URL: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

type ScheduledController = { scheduledTime: number; cron: string };

type JsonResponse = { response: Response; body: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanString(value: unknown, max = 300) {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  return cleaned && cleaned.length <= max ? cleaned : null;
}

function cleanProviderId(value: unknown) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const cleaned = String(value).trim();
  return /^[A-Za-z0-9_-]{1,80}$/.test(cleaned) ? cleaned : null;
}

function safeErrorClass(response: Response) {
  if (response.status === 401 || response.status === 403) return "provider_auth";
  if (response.status === 429) return "provider_quota";
  if (response.status >= 500) return "provider_5xx";
  if (response.status >= 400) return "provider_4xx";
  return "provider_invalid_response";
}

/**
 * API-Football reports failures as HTTP 200 with a non-empty `errors` object
 * (or array). Only the HTTP status is not enough: an invalid key, an exhausted
 * quota, a plan restriction and an unknown league all arrive this way. The
 * class decides whether the whole catalogue is unusable or just one request.
 */
type ProviderErrorDetails = { keys: string[]; message: string };

/**
 * Any non-empty `errors` value is an application failure, even when its shape
 * is not one of the documented ones. Only a missing value, an empty object, an
 * empty array or blank text mean "no provider error".
 */
function hasProviderErrors(errors: unknown): boolean {
  if (errors == null) return false;
  if (typeof errors === "string") return errors.trim().length > 0;
  if (Array.isArray(errors)) return errors.length > 0;
  if (isRecord(errors)) return Object.keys(errors).length > 0;
  return true;
}

function providerErrorDetails(errors: unknown): ProviderErrorDetails {
  const keys: string[] = [];
  const messages: string[] = [];

  if (Array.isArray(errors)) {
    for (const entry of errors) {
      if (typeof entry === "string") {
        messages.push(entry);
      } else if (isRecord(entry)) {
        for (const [key, value] of Object.entries(entry)) {
          keys.push(key.toLowerCase());
          if (typeof value === "string") messages.push(value);
        }
      }
    }
  } else if (isRecord(errors)) {
    for (const [key, value] of Object.entries(errors)) {
      keys.push(key.toLowerCase());
      if (typeof value === "string") messages.push(value);
    }
  } else if (typeof errors === "string") {
    messages.push(errors);
  }

  return { keys, message: messages.join(" ").trim().toLowerCase() };
}

function providerApplicationErrorClass(errors: unknown): string | null {
  if (!hasProviderErrors(errors)) return null;
  const { keys, message } = providerErrorDetails(errors);

  if (
    keys.includes("token") ||
    keys.includes("key") ||
    /api[ -]?key|invalid key|authenticat|unauthori[sz]ed/.test(message)
  ) {
    return "provider_auth";
  }
  if (
    keys.includes("requests") ||
    keys.includes("rate") ||
    keys.includes("quota") ||
    /rate limit|quota|request limit|too many requests/.test(message)
  ) {
    return "provider_quota";
  }
  if (
    keys.some((key) => ["access", "plan", "subscription", "account"].includes(key)) ||
    /subscri|not available (in|on) your plan|permission|upgrade/.test(message)
  ) {
    return "provider_permission";
  }
  if (
    keys.some((key) =>
      [
        "league",
        "season",
        "fixture",
        "team",
        "player",
        "id",
        "country",
        "venue",
        "date",
        "timezone",
        "status",
        "search",
        "parameter",
      ].includes(key),
    ) ||
    /not found|does not exist|invalid (league|season|fixture|team)|no result|required/.test(message)
  ) {
    return "provider_competition_not_found";
  }
  return "provider_application_error";
}

/**
 * One order for both endpoints: explicit HTTP failures first, then a body that
 * is not even an object, then provider application errors. A provider error is
 * still detected when the normal `response` array is missing, so a bad key is
 * never reported as an invalid response or as success.
 */
function providerFailureClass(response: Response, body: unknown): string | null {
  if (!response.ok) return safeErrorClass(response);
  if (!isRecord(body)) return "provider_invalid_response";
  return providerApplicationErrorClass(body.errors);
}

async function fetchJson(
  url: URL,
  headers: HeadersInit,
  timeoutMs = 20_000,
): Promise<JsonResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers,
      signal: controller.signal,
      redirect: "error",
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { response, body };
  } finally {
    clearTimeout(timeout);
  }
}

function parseApiFootballTeam(value: unknown): NormalizedTeam | null {
  if (!isRecord(value)) return null;
  const providerId = cleanProviderId(value.id);
  const name = cleanString(value.name, 200);
  if (!providerId || !name) return null;
  return {
    providerId,
    name,
    logoUrl: cleanString(value.logo, 500),
  };
}

function parseApiFootballFixture(
  value: unknown,
  competitionId: string,
  expectedLeagueId: number,
): NormalizedFixture | null {
  if (!isRecord(value) || !isRecord(value.fixture) || !isRecord(value.league) || !isRecord(value.teams)) {
    return null;
  }
  if (Number(value.league.id) !== expectedLeagueId) return null;
  const fixtureId = cleanProviderId(value.fixture.id);
  const date = cleanString(value.fixture.date, 60);
  const status = isRecord(value.fixture.status)
    ? cleanString(value.fixture.status.short, 20)
    : null;
  const homeTeam = parseApiFootballTeam(value.teams.home);
  const awayTeam = parseApiFootballTeam(value.teams.away);
  if (!fixtureId || !date || Number.isNaN(Date.parse(date)) || !status || !homeTeam || !awayTeam) {
    return null;
  }
  return {
    provider: "api_football",
    providerFixtureId: fixtureId,
    competitionId,
    kickoffAt: new Date(date).toISOString(),
    status: mapApiFootballStatus(status),
    round: cleanString(value.league.round, 160),
    homeTeam,
    awayTeam,
  };
}

function parseFootballDataTeam(value: unknown): NormalizedTeam | null {
  if (!isRecord(value)) return null;
  const providerId = cleanProviderId(value.id);
  // Prefer the full name ("FC Bayern München"), which lines up with
  // API-Football after normalisation. shortName ("Bayern") is only a fallback:
  // using it first forks the team and every fixture it appears in.
  const name = cleanString(value.name, 200) ?? cleanString(value.shortName, 200);
  if (!providerId || !name) return null;
  return {
    providerId,
    name,
    logoUrl: cleanString(value.crest, 500),
  };
}

function parseFootballDataFixture(
  value: unknown,
  competitionId: string,
): NormalizedFixture | null {
  if (!isRecord(value)) return null;
  const fixtureId = cleanProviderId(value.id);
  const date = cleanString(value.utcDate, 60);
  const status = cleanString(value.status, 40);
  const homeTeam = parseFootballDataTeam(value.homeTeam);
  const awayTeam = parseFootballDataTeam(value.awayTeam);
  if (!fixtureId || !date || Number.isNaN(Date.parse(date)) || !status || !homeTeam || !awayTeam) {
    return null;
  }
  // Keep both parts: stage alone ("REGULAR_SEASON") loses the matchday and
  // makes round identity weaker when merging with API-Football's
  // "Regular Season - 4".
  const stage = cleanString(value.stage, 100);
  const matchday = typeof value.matchday === "number" ? value.matchday : null;
  const round = stage && matchday !== null
    ? `${stage} - ${matchday}`
    : stage ?? (matchday !== null ? `Matchday ${matchday}` : null);
  return {
    provider: "football_data",
    providerFixtureId: fixtureId,
    competitionId,
    kickoffAt: new Date(date).toISOString(),
    status: mapFootballDataStatus(status),
    round,
    homeTeam,
    awayTeam,
  };
}

function failure(
  competitionId: string,
  provider: FixtureProvider,
  errorClass: string,
  supported = true,
): CompetitionSyncResult {
  return {
    competitionId,
    provider,
    supported,
    success: false,
    fixtures: [],
    errorClass,
  };
}

const API_FOOTBALL_REQUEST_INTERVAL_MS = 7_000;

function apiFootballSeasonsForWindow(value: unknown, from: string, to: string) {
  if (!isRecord(value) || !Array.isArray(value.seasons)) return [];
  // A 42-day window can overlap the end of one season and the start of the
  // next (typically around 1 July). Request every overlapping year, not just
  // the current/latest one. Duplicate catalog entries for the same year collapse
  // into one request; `current` entries are requested first so the freshest
  // season is still fetched if a later request exceeds the provider quota.
  const candidates = new Map<number, boolean>();
  for (const season of value.seasons) {
    if (!isRecord(season) || !Number.isInteger(season.year)) continue;
    const year = season.year as number;
    const start = cleanString(season.start, 20);
    const end = cleanString(season.end, 20);
    const overlapsWindow = start && end
      ? start.slice(0, 10) <= to && end.slice(0, 10) >= from
      : season.current === true;
    if (!overlapsWindow) continue;
    candidates.set(year, candidates.get(year) === true || season.current === true);
  }
  return [...candidates.entries()]
    .sort(([leftYear, leftCurrent], [rightYear, rightCurrent]) =>
      Number(rightCurrent) - Number(leftCurrent) || rightYear - leftYear,
    )
    .map(([year]) => year);
}

function pause(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

async function apiFootballResults(
  env: Env,
  from: string,
  to: string,
  requestIntervalMs: number,
) {
  const key = env.API_FOOTBALL_KEY?.trim();
  if (!key) {
    return {
      requests: 0,
      results: COMPETITIONS.map((competition) =>
        failure(competition.id, "api_football", "missing_secret"),
      ),
    };
  }
  const headers = { "x-apisports-key": key, accept: "application/json" };
  let catalogEntries: Map<number, unknown>;
  try {
    const catalogUrl = new URL("https://v3.football.api-sports.io/leagues");
    const catalog = await fetchJson(catalogUrl, headers);
    const catalogFailure = providerFailureClass(catalog.response, catalog.body);
    if (catalogFailure) {
      return {
        requests: 1,
        results: COMPETITIONS.map((competition) =>
          failure(competition.id, "api_football", catalogFailure),
        ),
      };
    }
    if (!isRecord(catalog.body) || !Array.isArray(catalog.body.response)) {
      return {
        requests: 1,
        results: COMPETITIONS.map((competition) =>
          failure(competition.id, "api_football", "provider_invalid_response"),
        ),
      };
    }
    catalogEntries = new Map(catalog.body.response.flatMap((entry) =>
      isRecord(entry) && isRecord(entry.league) && typeof entry.league.id === "number"
        ? [[entry.league.id, entry] as const]
        : [],
    ));
  } catch (error) {
    const errorClass = error instanceof DOMException && error.name === "AbortError"
      ? "provider_timeout"
      : "provider_network";
    return {
      requests: 1,
      results: COMPETITIONS.map((competition) =>
        failure(competition.id, "api_football", errorClass),
      ),
    };
  }

  const results: CompetitionSyncResult[] = [];
  type FixtureTask = {
    leagueId: number;
    season: number;
    competitionIds: string[];
  };
  const taskByKey = new Map<string, FixtureTask>();

  for (const competition of COMPETITIONS) {
    for (const leagueId of getApiFootballFixtureLeagueIds(competition)) {
      const entry = catalogEntries.get(leagueId);
      if (!entry) {
        results.push(failure(
          competition.id,
          "api_football",
          "provider_competition_missing",
        ));
        continue;
      }
      const seasons = apiFootballSeasonsForWindow(entry, from, to);
      if (seasons.length === 0) {
        results.push({
          competitionId: competition.id,
          provider: "api_football",
          supported: true,
          success: true,
          fixtures: [],
        });
        continue;
      }
      for (const season of seasons) {
        // One request per league/season even when the catalog repeats a season
        // or two competitions list the same league. Results are attributed to
        // every competition that references the task.
        const key = `${leagueId}:${season}`;
        const existing = taskByKey.get(key);
        if (existing) {
          if (!existing.competitionIds.includes(competition.id)) {
            existing.competitionIds.push(competition.id);
          }
        } else {
          taskByKey.set(key, {
            leagueId,
            season,
            competitionIds: [competition.id],
          });
        }
      }
    }
  }
  const tasks = [...taskByKey.values()];

  for (let index = 0; index < tasks.length; index += 1) {
    if (index > 0) await pause(requestIntervalMs);
    const task = tasks[index];
    try {
      const url = new URL("https://v3.football.api-sports.io/fixtures");
      url.searchParams.set("league", String(task.leagueId));
      url.searchParams.set("season", String(task.season));
      url.searchParams.set("from", from);
      url.searchParams.set("to", to);
      url.searchParams.set("timezone", "UTC");
      const result = await fetchJson(url, headers);
      const responseFailure = providerFailureClass(result.response, result.body);
      if (responseFailure) {
        for (const competitionId of task.competitionIds) {
          results.push(failure(
            competitionId,
            "api_football",
            responseFailure,
          ));
        }
        continue;
      }
      if (!isRecord(result.body) || !Array.isArray(result.body.response)) {
        for (const competitionId of task.competitionIds) {
          results.push(failure(
            competitionId,
            "api_football",
            "provider_invalid_response",
          ));
        }
        continue;
      }
      const parsedFixtures = result.body.response.flatMap((fixture) => {
        const parsed = parseApiFootballFixture(
          fixture,
          task.competitionIds[0],
          task.leagueId,
        );
        return parsed ? [parsed] : [];
      });
      for (const competitionId of task.competitionIds) {
        results.push({
          competitionId,
          provider: "api_football" as const,
          supported: true,
          success: true,
          fixtures: parsedFixtures.map((fixture) => ({
            ...fixture,
            competitionId,
          })),
        });
      }
    } catch (error) {
      for (const competitionId of task.competitionIds) {
        results.push(failure(
          competitionId,
          "api_football",
          error instanceof DOMException && error.name === "AbortError"
            ? "provider_timeout"
            : "provider_network",
        ));
      }
    }
  }

  return { requests: 1 + tasks.length, results };
}

async function footballDataResults(env: Env, from: string, to: string) {
  const key = env.FOOTBALL_DATA_KEY?.trim();
  const unsupported = COMPETITIONS.filter((competition) => !competition.footballDataCode)
    .map((competition) => ({
      competitionId: competition.id,
      provider: "football_data" as const,
      supported: false,
      success: true,
      fixtures: [],
    }));
  const supported = COMPETITIONS.filter((competition) => competition.footballDataCode);
  if (!key) {
    return {
      requests: 0,
      results: [
        ...supported.map((competition) =>
          failure(competition.id, "football_data", "missing_secret"),
        ),
        ...unsupported,
      ],
    };
  }
  const headers = { "X-Auth-Token": key, accept: "application/json" };
  const results = await Promise.all(supported.map(async (competition) => {
    try {
      const url = new URL(
        `https://api.football-data.org/v4/competitions/${competition.footballDataCode}/matches`,
      );
      url.searchParams.set("dateFrom", from);
      url.searchParams.set("dateTo", to);
      const result = await fetchJson(url, headers);
      if (!result.response.ok || !isRecord(result.body) || !Array.isArray(result.body.matches)) {
        return failure(competition.id, "football_data", safeErrorClass(result.response));
      }
      const fixtures = result.body.matches.flatMap((fixture) => {
        const parsed = parseFootballDataFixture(fixture, competition.id);
        return parsed ? [parsed] : [];
      });
      return {
        competitionId: competition.id,
        provider: "football_data" as const,
        supported: true,
        success: true,
        fixtures,
      };
    } catch (error) {
      return failure(
        competition.id,
        "football_data",
        error instanceof DOMException && error.name === "AbortError"
          ? "provider_timeout"
          : "provider_network",
      );
    }
  }));
  return { requests: supported.length, results: [...results, ...unsupported] };
}

async function postToSites(env: Env, payload: MatchSyncPayload) {
  const token = env.MATCHES_SIDECAR_TOKEN?.trim();
  if (!token) throw new Error("missing_internal_secret");
  const base = new URL(env.SITES_INTERNAL_BASE_URL);
  if (base.protocol !== "https:") throw new Error("invalid_internal_url");
  const url = new URL("/api/internal/matches-sidecar/ingest", base);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`sites_http_${response.status}`);
    return { ok: true, status: response.status };
  } finally {
    clearTimeout(timeout);
  }
}

type RunOptions = {
  /**
   * Delay between API-Football fixture requests. The scheduled worker always
   * uses the production interval; offline tests pass 0 so a multi-league run
   * does not spend minutes waiting between mocked requests.
   */
  requestIntervalMs?: number;
};

function unsuccessfulRun(reason: string, from: string, to: string) {
  return {
    ok: false,
    reason,
    windowFrom: from,
    windowTo: to,
    apiFootballRequests: 0,
    footballDataRequests: 0,
    sitesStatus: null,
  };
}

export async function runScheduledMatchSync(
  env: Env,
  now = new Date(),
  options: RunOptions = {},
) {
  const startedAt = new Date().toISOString();
  const { from, to } = syncWindow(now, 42);

  // Preflight every configuration needed to deliver a run before touching a
  // provider. A missing internal token or a non-HTTPS ingest URL used to fail
  // only after all provider requests had already been spent.
  const internalToken = env.MATCHES_SIDECAR_TOKEN?.trim();
  if (!internalToken) {
    return unsuccessfulRun("missing_internal_secret", from, to);
  }
  try {
    const ingestBase = new URL(env.SITES_INTERNAL_BASE_URL);
    if (ingestBase.protocol !== "https:") {
      return unsuccessfulRun("invalid_internal_url", from, to);
    }
  } catch {
    return unsuccessfulRun("invalid_internal_url", from, to);
  }

  const hasApiFootballKey = Boolean(env.API_FOOTBALL_KEY?.trim());
  const hasFootballDataKey = Boolean(env.FOOTBALL_DATA_KEY?.trim());
  // Without any provider credential there is nothing legitimate to fetch or
  // ingest. Stop before the first request instead of writing an all-failed run
  // four times a day; a single missing provider is still a usable run.
  if (!hasApiFootballKey && !hasFootballDataKey) {
    return unsuccessfulRun("missing_provider_credentials", from, to);
  }
  const requestIntervalMs =
    options.requestIntervalMs ?? API_FOOTBALL_REQUEST_INTERVAL_MS;
  const [apiFootball, footballData] = await Promise.all([
    apiFootballResults(env, from, to, requestIntervalMs),
    footballDataResults(env, from, to),
  ]);
  const payload: MatchSyncPayload = {
    startedAt,
    completedAt: new Date().toISOString(),
    windowFrom: from,
    windowTo: to,
    requestCounts: {
      apiFootball: apiFootball.requests,
      footballData: footballData.requests,
    },
    results: [...apiFootball.results, ...footballData.results],
  };
  const sites = await postToSites(env, payload);
  return {
    ok: true,
    windowFrom: from,
    windowTo: to,
    apiFootballRequests: apiFootball.requests,
    footballDataRequests: footballData.requests,
    sitesStatus: sites.status,
  };
}

const worker = {
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ) {
    ctx.waitUntil(runScheduledMatchSync(env));
  },
};

export default worker;

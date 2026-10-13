import { COMPETITIONS } from "../../lib/matches/catalog";
import {
  apiFootballSeason,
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
  const name = cleanString(value.shortName, 200) ?? cleanString(value.name, 200);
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
  const round = cleanString(value.stage, 100) ??
    (typeof value.matchday === "number" ? `Matchday ${value.matchday}` : null);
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

async function apiFootballResults(
  env: Env,
  season: number,
  from: string,
  to: string,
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
  let supportedLeagueIds: Set<number>;
  try {
    const catalogUrl = new URL("https://v3.football.api-sports.io/leagues");
    catalogUrl.searchParams.set("season", String(season));
    const catalog = await fetchJson(catalogUrl, headers);
    if (!catalog.response.ok || !isRecord(catalog.body) || !Array.isArray(catalog.body.response)) {
      return {
        requests: 1,
        results: COMPETITIONS.map((competition) =>
          failure(competition.id, "api_football", safeErrorClass(catalog.response)),
        ),
      };
    }
    supportedLeagueIds = new Set(
      catalog.body.response.flatMap((entry) =>
        isRecord(entry) && isRecord(entry.league) && typeof entry.league.id === "number"
          ? [entry.league.id]
          : [],
      ),
    );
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

  const results = await Promise.all(COMPETITIONS.map(async (competition) => {
    if (!supportedLeagueIds.has(competition.apiFootballId)) {
      return failure(competition.id, "api_football", "season_not_available");
    }
    try {
      const url = new URL("https://v3.football.api-sports.io/fixtures");
      url.searchParams.set("league", String(competition.apiFootballId));
      url.searchParams.set("season", String(season));
      url.searchParams.set("from", from);
      url.searchParams.set("to", to);
      url.searchParams.set("timezone", "UTC");
      const result = await fetchJson(url, headers);
      if (!result.response.ok || !isRecord(result.body) || !Array.isArray(result.body.response)) {
        return failure(competition.id, "api_football", safeErrorClass(result.response));
      }
      const hasProviderErrors = Array.isArray(result.body.errors)
        ? result.body.errors.length > 0
        : isRecord(result.body.errors) && Object.keys(result.body.errors).length > 0;
      if (hasProviderErrors) {
        return failure(competition.id, "api_football", "provider_application_error");
      }
      const fixtures = result.body.response.flatMap((fixture) => {
        const parsed = parseApiFootballFixture(
          fixture,
          competition.id,
          competition.apiFootballId,
        );
        return parsed ? [parsed] : [];
      });
      return {
        competitionId: competition.id,
        provider: "api_football" as const,
        supported: true,
        success: true,
        fixtures,
      };
    } catch (error) {
      return failure(
        competition.id,
        "api_football",
        error instanceof DOMException && error.name === "AbortError"
          ? "provider_timeout"
          : "provider_network",
      );
    }
  }));

  return { requests: 1 + COMPETITIONS.length, results };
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

export async function runScheduledMatchSync(env: Env, now = new Date()) {
  const startedAt = new Date().toISOString();
  const { from, to } = syncWindow(now, 42);
  const season = apiFootballSeason(now);
  const [apiFootball, footballData] = await Promise.all([
    apiFootballResults(env, season, from, to),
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
    season,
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

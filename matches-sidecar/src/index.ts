import { matchGrant, type MatchRelease } from "../../lib/mvp-release";
import { withinBudget, type BudgetEnv } from "../../lib/matches/mvp-budget";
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
import {
  derivePlanDigest,
} from "../../lib/matches/quota-contract";
import type {
  QuotaPhase,
  QuotaPlanItem,
  QuotaPurpose,
  QuotaSettlementEnvelopeShape,
} from "../../lib/matches/quota-contract";
import {
  CATALOG_CACHE_KEY,
  createRuntimeCatalogCacheStore,
  readCatalogCache,
  writeCatalogCache,
} from "../../lib/matches/catalog-cache";
import type {
  CatalogCacheStatus,
  CatalogCacheStore,
} from "../../lib/matches/catalog-cache";

type QuotaObservation = {
  used: number;
  limit: number | null;
  observedAt: string;
  source: "status" | "header" | "config";
};

interface Env extends BudgetEnv, MatchRelease {
  API_FOOTBALL_KEY?: string;
  FOOTBALL_DATA_KEY?: string;
  /**
   * Optional comma-separated football-data competition allowlist (code, slug,
   * or competition id, e.g. "PL" or "premier-league") for single-league sync.
   * When omitted, all catalog competitions with a `footballDataCode` are queried.
   */
  FOOTBALL_DATA_COMPETITIONS?: string;
  MATCHES_SIDECAR_TOKEN?: string;
  SITES_INTERNAL_BASE_URL: string;
  /**
   * Deployment switch for Phase 1A-6b-2. Default off keeps the exact baseline
   * request/payload contract. The Sites Worker has its own flag and refuses a
   * claim while its side is off, so a half-enabled deployment fails closed
   * before the first billable provider call.
   */
  MATCHES_QUOTA_GOVERNANCE?: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

type ScheduledController = { scheduledTime: number; cron: string };

type JsonResponse = { response: Response; body: unknown; readFailure?: "provider_timeout" | "provider_network" };

// Keep the Response even on stream failure so quota headers and HTTP hard
// stops still apply. A syntax error is a completed, malformed JSON payload.
async function readJson(response: Response): Promise<JsonResponse> {
  try {
    return { response, body: await response.json() };
  } catch (error) {
    if (!response.ok || error instanceof SyntaxError) return { response, body: null };
    const timedOut = error instanceof Error && error.name === "AbortError";
    return { response, body: null, readFailure: timedOut ? "provider_timeout" : "provider_network" };
  }
}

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
function providerFailureClass({ response, body, readFailure }: JsonResponse): string | null {
  if (readFailure) return readFailure;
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
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) throw new Error("redirect_denied");
    return await readJson(response);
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
const FOOTBALL_DATA_REQUEST_INTERVAL_MS = 1_200;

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
    const catalogFailure = providerFailureClass(catalog);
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
      const responseFailure = providerFailureClass(result);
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

async function footballDataResults(env: Env, from: string, to: string) {  const key = env.FOOTBALL_DATA_KEY?.trim();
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
        return failure(competition.id, "football_data", result.readFailure ?? safeErrorClass(result.response));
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

/* -------------------------------------------------------------------------- */
/* Phase 1A-6b-2 governed pipeline (Mode A only)                              */
/* -------------------------------------------------------------------------- */

const GOVERNANCE_FLAG = "MATCHES_QUOTA_GOVERNANCE";
const CLAIM_PATH = "/api/internal/matches-sidecar/quota/claim";
const INGEST_PATH = "/api/internal/matches-sidecar/ingest";
const MAX_SUBREQUESTS = 50;
/**
 * Minimum tail reserved after each step. Tails only cover calls that must
 * still happen for the settlement to be deliverable; the optional football-data
 * audit and `/status` probe are not reserved (they are skipped when the budget
 * cannot hold them). Worst-case full run stays at 49 calls (§11.1).
 */
const STATUS_TAIL = 4; // claim A + /leagues + claim B + ingest
const CLAIM_A_TAIL = 3; // /leagues + claim B + ingest
const CATALOG_TAIL = 2; // claim B + ingest
const GOVERNED_TIMEOUT_MS = 20_000;
const DAILY_LIMIT_HEADER = "x-ratelimit-requests-limit";
const DAILY_REMAINING_HEADER = "x-ratelimit-requests-remaining";
const MINUTE_LIMIT_HEADER = "x-ratelimit-limit";
const MINUTE_REMAINING_HEADER = "x-ratelimit-remaining";

type GovernedClock = () => Date;
type GovernedSleep = (milliseconds: number) => Promise<void>;

/**
 * A controlled stop: the run did not start the refused call, so its unit is
 * not counted as consumed. Only `GovernedStop` means "nothing was sent"; a
 * plain rejection from `fetch()` is a network failure and still counts.
 */
class GovernedStop extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "GovernedStop";
    this.code = code;
  }
}

type GovernedContext = {
  env: Env;
  clock: GovernedClock;
  sleep: GovernedSleep;
  purpose: QuotaPurpose;
  quotaDay: string;
  ownerToken: string;
  runId: string;
  budget: { used: number; limit: number };
  leaseExpiresAt: number | null;
  observation: QuotaObservation | null;
  lastSentObservationAt: string | null;
  providerRemaining: number | null;
  nextRequestAt: number;
  minuteCooldownUntil: number;
  providerRequests: number;
  footballDataRequests: number;
  tags: Set<string>;
  /** 1A-6c catalog cache outcome and provider requests saved this run. */
  catalogCache: CatalogCacheStatus;
  catalogRequestsSaved: number;
};

type GovernedPlanTask = {
  leagueId: number;
  season: number;
  competitionIds: string[];
};

type GovernedClaim =
  | {
      granted: true;
      reservationId: string;
      leaseEpoch: string;
      leaseExpiresAt: string;
      replayed: boolean;
    }
  | { granted: false; reason: string };

function isGovernanceEnabled(env: Env) {
  return env[GOVERNANCE_FLAG]?.trim().toLowerCase() === "enabled";
}

function readInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function utcDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

function isValidDay(value: string | null): value is string {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function apiFootballHeaders(env: Env) {
  return {
    "x-apisports-key": env.API_FOOTBALL_KEY?.trim() ?? "",
    accept: "application/json",
  };
}

function footballDataHeaders(env: Env) {
  return {
    "X-Auth-Token": env.FOOTBALL_DATA_KEY?.trim() ?? "",
    accept: "application/json",
  };
}

function assertCanFetch(
  ctx: GovernedContext,
  options: { tail?: number; crossDay?: boolean; timeoutMs?: number } = {},
) {
  const tail = options.tail ?? 0;
  const timeoutMs = options.timeoutMs ?? GOVERNED_TIMEOUT_MS;
  if (ctx.budget.used + 1 + tail > ctx.budget.limit) {
    throw new GovernedStop("subrequest_budget_exhausted");
  }
  if (
    ctx.leaseExpiresAt !== null &&
    ctx.clock().getTime() + timeoutMs >= ctx.leaseExpiresAt
  ) {
    throw new GovernedStop("lease_expired");
  }
  if (!options.crossDay && utcDay(ctx.clock()) !== ctx.quotaDay) {
    throw new GovernedStop("quota_day_boundary");
  }
}

/**
 * The single outbound wrapper for every governed call. Budget and the live
 * lease deadline are checked before the request (G-03/G-06); a refused call
 * never reaches the network and is never counted as a provider request.
 */
async function governedRequest(
  ctx: GovernedContext,
  url: URL,
  init: RequestInit,
  options: { tail?: number; crossDay?: boolean; timeoutMs?: number } = {},
): Promise<JsonResponse> {
  assertCanFetch(ctx, options);
  if (ctx.env.MVP_STAGE) {
    const requiredProvider =
      url.origin === "https://v3.football.api-sports.io"
        ? "api-football"
        : url.origin === "https://api.football-data.org"
          ? "football-data"
          : undefined;
    if (!matchGrant(ctx.env, ctx.clock().getTime(), requiredProvider)) {
      throw new GovernedStop("source_grant_expired");
    }
  }
  // A newer daily header can exhaust the buffer after claim B. Keep the
  // settlement path open, but never spend another provider unit.
  if (ctx.env.MVP_STAGE && url.origin === "https://v3.football.api-sports.io" &&
      ctx.providerRemaining !== null &&
      ctx.providerRemaining <= Number(ctx.env.MATCHES_QUOTA_SAFETY_BUFFER)) {
    throw new GovernedStop("quota_provider_exhausted");
  }
  const timeoutMs = options.timeoutMs ?? GOVERNED_TIMEOUT_MS;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  ctx.budget.used += 1;
  try {
    const response = await fetch(url, {
      ...init,
      headers: init.headers,
      signal: controller.signal,
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) throw new Error("redirect_denied");
    return await readJson(response);
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForPacing(ctx: GovernedContext, intervalMs: number) {
  const now = ctx.clock().getTime();
  const wait = Math.max(
    0,
    ctx.nextRequestAt - now,
    ctx.minuteCooldownUntil - now,
  );
  if (wait > 0) await ctx.sleep(wait);
  ctx.nextRequestAt = ctx.clock().getTime() + intervalMs;
}

function applyObservation(ctx: GovernedContext, observation: QuotaObservation) {
  if (observation.observedAt.slice(0, 10) !== ctx.quotaDay) {
    // G-04: a sample attributed to another UTC day is not a transient error.
    throw new GovernedStop("day_mismatch");
  }
  if (ctx.env.MVP_STAGE && observation.limit !== Number(ctx.env.MVP_FREE_DAILY_REQUESTS)) {
    throw new GovernedStop("observation_invalid");
  }
  if (ctx.observation && observation.used < ctx.observation.used) {
    // A newer same-day counter regression is anomalous, not a network failure.
    throw new GovernedStop("quota_counter_mismatch");
  }
  if (
    ctx.observation &&
    observation.observedAt < ctx.observation.observedAt
  ) {
    return;
  }
  ctx.observation = observation;
  if (observation.limit !== null) {
    ctx.providerRemaining = Math.max(0, observation.limit - observation.used);
  }
}

function observeDailyHeaders(
  ctx: GovernedContext,
  headers: Headers,
  observedAt: string,
) {
  const remainingRaw = headers.get(DAILY_REMAINING_HEADER);
  const limitRaw = headers.get(DAILY_LIMIT_HEADER);
  // Missing headers are explicitly not an error (§7.5 rule 7). One present
  // header cannot be converted, so it is also treated as absent.
  if (remainingRaw === null || limitRaw === null) return;
  const remaining = readInteger(remainingRaw);
  const limit = readInteger(limitRaw);
  if (
    remaining === null ||
    limit === null ||
    limit <= 0 ||
    remaining < 0 ||
    remaining > limit
  ) {
    // Contradictory or unparsable quota headers are an invalid observation,
    // never a network failure that proceeds on the ledger (G-04).
    throw new GovernedStop("observation_invalid");
  }
  applyObservation(ctx, {
    used: limit - remaining,
    limit,
    observedAt,
    source: "header",
  });
}

function observeMinuteHeaders(ctx: GovernedContext, headers: Headers) {
  const remainingRaw = headers.get(MINUTE_REMAINING_HEADER);
  const limitRaw = headers.get(MINUTE_LIMIT_HEADER);
  if (remainingRaw === null || limitRaw === null) return;
  const remaining = readInteger(remainingRaw);
  const limit = readInteger(limitRaw);
  if (
    remaining === null ||
    limit === null ||
    limit <= 0 ||
    remaining < 0 ||
    remaining > limit
  ) {
    throw new GovernedStop("observation_invalid");
  }
  if (remaining <= 2) {
    // Do not spend the last two units of the minute window (§7.6).
    const now = ctx.clock().getTime();
    ctx.minuteCooldownUntil = Math.ceil(now / 60_000) * 60_000 + 250;
  }
}

function parseStatusObservation(body: unknown, observedAt: string): QuotaObservation {
  const response = isRecord(body) ? body.response : null;
  const requests = isRecord(response) ? response.requests : null;
  const used = isRecord(requests) ? readInteger(requests.current) : null;
  const limit = isRecord(requests) ? readInteger(requests.limit_day) : null;
  // §7.5 rule 6: a response that cannot yield both a used count and a positive
  // limit is a contradictory observation, not "unreachable". Never invent an
  // observation from it.
  if (used === null || used < 0 || limit === null || limit <= 0 || used > limit) {
    throw new GovernedStop("observation_invalid");
  }
  return { used, limit, observedAt, source: "status" };
}

function observationForClaim(ctx: GovernedContext) {
  if (!ctx.observation) return undefined;
  if (
    ctx.lastSentObservationAt !== null &&
    ctx.observation.observedAt <= ctx.lastSentObservationAt
  ) {
    return undefined;
  }
  return { ...ctx.observation };
}

function governedUrl(env: Env, path: string) {
  return new URL(path, new URL(env.SITES_INTERNAL_BASE_URL));
}

async function postClaim(
  ctx: GovernedContext,
  body: Record<string, unknown>,
  tail: number,
): Promise<GovernedClaim> {
  const token = ctx.env.MATCHES_SIDECAR_TOKEN?.trim();
  if (!token) throw new GovernedStop("missing_internal_secret");
  let result: JsonResponse;
  try {
    result = await governedRequest(
      ctx,
      governedUrl(ctx.env, CLAIM_PATH),
      {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(body),
      },
      { tail },
    );
  } catch (error) {
    if (error instanceof GovernedStop) throw error;
    return { granted: false, reason: "quota_store_unavailable" };
  }

  const parsed = result.body;
  if (!result.response.ok) {
    if (result.response.status === 401) {
      throw new GovernedStop("missing_internal_secret");
    }
    // A denial and a store failure both fail closed. The body carries the
    // ledger's reason (e.g. `quota_rate_limited` with HTTP 429); never turn a
    // 429 into `quota_store_unavailable` and never proceed.
    const reason = isRecord(parsed) && typeof parsed.reason === "string"
      ? parsed.reason
      : isRecord(parsed) && typeof parsed.error === "string"
        ? parsed.error
        : "quota_store_unavailable";
    return { granted: false, reason };
  }
  if (!isRecord(parsed) || parsed.granted !== true) {
    return {
      granted: false,
      reason: isRecord(parsed) && typeof parsed.reason === "string"
        ? parsed.reason
        : "quota_denied",
    };
  }
  if (
    typeof parsed.reservationId !== "string" ||
    typeof parsed.leaseExpiresAt !== "string" ||
    Number.isNaN(Date.parse(parsed.leaseExpiresAt))
  ) {
    throw new GovernedStop("quota_store_unavailable");
  }
  return {
    granted: true,
    reservationId: parsed.reservationId,
    leaseEpoch: typeof parsed.leaseEpoch === "string" ? parsed.leaseEpoch : "",
    leaseExpiresAt: parsed.leaseExpiresAt,
    replayed: parsed.replayed === true,
  };
}

async function postIngest(
  ctx: GovernedContext,
  payload: MatchSyncPayload,
): Promise<{ ok: true; status: number } | { ok: false; reason: string; status: number }> {
  const token = ctx.env.MATCHES_SIDECAR_TOKEN?.trim();
  if (!token) return { ok: false, reason: "missing_internal_secret", status: 0 };
  try {
    const result = await governedRequest(
      ctx,
      governedUrl(ctx.env, INGEST_PATH),
      {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(payload),
      },
      // Settlement deliberately keeps its own reservation day even when the
      // wall clock crossed midnight (G-06 is a claim rule, §7.7).
      { tail: 0, crossDay: true },
    );
    if (!result.response.ok) {
      const body = result.body;
      const reason = isRecord(body) && typeof body.error === "string"
        ? body.error
        : `sites_http_${result.response.status}`;
      return { ok: false, reason, status: result.response.status };
    }
    return { ok: true, status: result.response.status };
  } catch (error) {
    if (error instanceof GovernedStop) {
      return { ok: false, reason: error.code, status: 0 };
    }
    return { ok: false, reason: "sites_network", status: 0 };
  }
}

function apiFootballResult(
  competitionId: string,
  success: boolean,
  fixtures: NormalizedFixture[],
  errorClass?: string,
): CompetitionSyncResult {
  return {
    competitionId,
    provider: "api_football",
    supported: true,
    success,
    fixtures,
    ...(errorClass ? { errorClass } : {}),
  };
}

function unsupportedFootballDataResults(): CompetitionSyncResult[] {
  return COMPETITIONS.filter((competition) => !competition.footballDataCode).map(
    (competition) => ({
      competitionId: competition.id,
      provider: "football_data" as const,
      supported: false,
      success: true,
      fixtures: [],
    }),
  );
}

function pushTaskResults(
  results: CompetitionSyncResult[],
  task: GovernedPlanTask,
  success: boolean,
  fixtures: NormalizedFixture[],
  errorClass?: string,
) {
  for (const competitionId of task.competitionIds) {
    results.push(apiFootballResult(
      competitionId,
      success,
      fixtures.map((fixture) => ({ ...fixture, competitionId })),
      errorClass,
    ));
  }
}

function requiredFixtureUpperBound() {
  const leagueIds = new Set<number>();
  for (const competition of COMPETITIONS) {
    for (const leagueId of getApiFootballFixtureLeagueIds(competition)) {
      leagueIds.add(leagueId);
    }
  }
  // Two overlapping seasons is the documented worst case (§9.5). The exact
  // plan is re-checked after the catalog, so this is only a preflight bound.
  return leagueIds.size * 2;
}

function seasonRange(season: Record<string, unknown>) {
  const start = typeof season.start === "string" && season.start.length
    ? season.start.slice(0, 10)
    : null;
  const end = typeof season.end === "string" && season.end.length
    ? season.end.slice(0, 10)
    : null;
  if (start === null && end === null) return { undated: true } as const;
  if (!isValidDay(start) || !isValidDay(end) || start > end) {
    return { malformed: true } as const;
  }
  return { start, end } as const;
}

/**
 * R-05/§10: fix the plan from the catalog before any fixture unit is claimed.
 * A malformed catalog (missing league entry, unparsable season) is
 * `catalog_incomplete` and stops the run; a valid but disjoint season is a
 * legal empty success. Zero-overlap items are never required items.
 */
function buildGovernedPlan(
  entries: Map<number, Record<string, unknown>>,
  from: string,
  to: string,
): { plan: GovernedPlanTask[]; incomplete: boolean } {
  const tasks = new Map<string, GovernedPlanTask>();

  for (const competition of COMPETITIONS) {
    for (const leagueId of getApiFootballFixtureLeagueIds(competition)) {
      const entry = entries.get(leagueId);
      if (!entry || !Array.isArray(entry.seasons) || entry.seasons.length === 0) {
        return { plan: [], incomplete: true };
      }
      const candidates: Array<{ season: number; current: boolean }> = [];
      for (const raw of entry.seasons) {
        if (!isRecord(raw) || !Number.isInteger(raw.year) || (raw.year as number) <= 0) {
          return { plan: [], incomplete: true };
        }
        const range = seasonRange(raw);
        if ("malformed" in range) return { plan: [], incomplete: true };
        if ("undated" in range) {
          // An undated `current` season cannot be proved disjoint, so it is
          // requested; an undated historical entry without `current` is not a
          // required season (baseline 1A-5 behaviour).
          if (raw.current === true) {
            candidates.push({ season: raw.year as number, current: true });
          }
          continue;
        }
        if (range.start <= to && range.end >= from) {
          candidates.push({
            season: raw.year as number,
            current: raw.current === true,
          });
        }
      }

      candidates.sort(
        (left, right) =>
          Number(right.current) - Number(left.current) ||
          right.season - left.season,
      );
      for (const candidate of candidates) {
        const key = `${leagueId}:${candidate.season}`;
        const existing = tasks.get(key);
        if (existing) {
          if (!existing.competitionIds.includes(competition.id)) {
            existing.competitionIds.push(competition.id);
          }
        } else {
          tasks.set(key, {
            leagueId,
            season: candidate.season,
            competitionIds: [competition.id],
          });
        }
      }
    }
  }

  return { plan: [...tasks.values()], incomplete: false };
}

function summaryStatus(results: CompetitionSyncResult[]) {
  const byCompetition = new Map<string, CompetitionSyncResult[]>();
  for (const result of results) {
    if (!result.supported) continue;
    byCompetition.set(result.competitionId, [
      ...(byCompetition.get(result.competitionId) ?? []),
      result,
    ]);
  }
  let succeeded = 0;
  let partial = 0;
  for (const competition of COMPETITIONS) {
    const supported = byCompetition.get(competition.id) ?? [];
    if (supported.length === 0) continue;
    if (supported.every((result) => result.success)) {
      succeeded += 1;
    } else if (supported.some((result) => result.success)) {
      partial += 1;
    }
  }
  if (succeeded === COMPETITIONS.length) return "succeeded" as const;
  return succeeded + partial > 0 ? "partial" as const : "failed" as const;
}

function governedRunResult(
  ctx: GovernedContext,
  from: string,
  to: string,
  posted: { ok: true; status: number } | { ok: false; reason: string; status: number },
  status: "succeeded" | "partial" | "failed",
  reason?: string,
) {
  // Ingest has the final word on the guarded settlement tail: if it refused
  // the evidence, the run is failed and the Ingest reason wins over the
  // provider-side `reason`. That provider reason is already in `ctx.tags`, so
  // nothing is lost. This does **not** mean nothing was written: fixture
  // chunks before the tail are outside the guarded batch and may already be
  // committed when the payload was large enough to need more than one chunk.
  // A successful Ingest keeps the provider summary as is: a fetch that failed
  // still reports `status: "failed"` with its reason while `ok: true` records
  // that the evidence itself was accepted (D-A).
  const accepted = posted.ok;
  const finalReason = accepted ? reason : posted.reason;
  return {
    ok: accepted,
    ...(finalReason ? { reason: finalReason } : {}),
    status: accepted ? status : "failed",
    windowFrom: from,
    windowTo: to,
    apiFootballRequests: ctx.providerRequests,
    footballDataRequests: ctx.footballDataRequests,
    sitesStatus: posted.status,
    runId: ctx.runId,
    tags: [...ctx.tags],
    catalogCache: ctx.catalogCache,
    catalogRequestsSaved: ctx.catalogRequestsSaved,
  };
}

function resolveFootballDataCompetitions(
  env: Env,
  explicit?: readonly string[],
) {
  const allSupported = COMPETITIONS.filter((competition) => competition.footballDataCode);
  const rawTokens = explicit !== undefined
    ? [...explicit]
    : env.FOOTBALL_DATA_COMPETITIONS !== undefined
      ? env.FOOTBALL_DATA_COMPETITIONS.split(",")
      : null;
  if (rawTokens === null) {
    return { ok: true as const, selected: allSupported };
  }
  const normalized = rawTokens
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  if (normalized.length === 0) {
    return { ok: false as const, selected: [] as typeof allSupported };
  }
  const matched = new Map<string, (typeof allSupported)[number]>();
  for (const token of normalized) {
    const competition = allSupported.find(
      (item) =>
        item.footballDataCode?.toLowerCase() === token ||
        item.slug.toLowerCase() === token ||
        item.id.toLowerCase() === token,
    );
    if (!competition) {
      return { ok: false as const, selected: [] as typeof allSupported };
    }
    matched.set(competition.id, competition);
  }
  return { ok: true as const, selected: [...matched.values()] };
}

function footballDataAvailableRequests(headers: Headers): number | null {
  return (
    readInteger(headers.get("x-requests-available-minute")) ??
    readInteger(headers.get("x-requestsavailable"))
  );
}

async function governedFootballData(
  ctx: GovernedContext,
  from: string,
  to: string,
  selectedCompetitions?: readonly (typeof COMPETITIONS)[number][],
  requestIntervalMs = FOOTBALL_DATA_REQUEST_INTERVAL_MS,
  hasMoreAfter = false,
): Promise<{ results: CompetitionSyncResult[]; stop: string | null }> {
  const supported = selectedCompetitions
    ? selectedCompetitions.filter((competition) => competition.footballDataCode)
    : COMPETITIONS.filter((competition) => competition.footballDataCode);
  const selectedIds = new Set(supported.map((competition) => competition.id));
  const unsupported = COMPETITIONS.filter((competition) => !selectedIds.has(competition.id)).map(
    (competition) => ({
      competitionId: competition.id,
      provider: "football_data" as const,
      supported: false,
      success: true,
      fixtures: [],
    }),
  );
  const key = ctx.env.FOOTBALL_DATA_KEY?.trim();
  if (!key) {
    return {
      results: [
        ...supported.map((competition) =>
          failure(competition.id, "football_data", "missing_secret"),
        ),
        ...unsupported,
      ],
      stop: null,
    };
  }

  let stop: string | null = null;
  const results: CompetitionSyncResult[] = [];
  for (let index = 0; index < supported.length; index += 1) {
    const competition = supported[index];
    if (stop) {
      results.push(failure(competition.id, "football_data", stop));
      continue;
    }
    if (index > 0) {
      await waitForPacing(ctx, requestIntervalMs);
    }
    try {
      const url = new URL(
        `https://api.football-data.org/v4/competitions/${competition.footballDataCode}/matches`,
      );
      url.searchParams.set("dateFrom", from);
      url.searchParams.set("dateTo", to);
      const result = await governedRequest(ctx, url, {
        headers: footballDataHeaders(ctx.env),
      }, { tail: 1 });
      ctx.footballDataRequests += 1;
      ctx.nextRequestAt = Math.max(
        ctx.nextRequestAt,
        ctx.clock().getTime() + requestIntervalMs,
      );

      const available = footballDataAvailableRequests(result.response.headers);
      const reset = readInteger(result.response.headers.get("x-requestcounter-reset"));
      if (available !== null && available <= 2) {
        const waitMs = reset !== null && reset > 0 ? reset * 1_000 + 250 : 60_250;
        ctx.minuteCooldownUntil = Math.max(
          ctx.minuteCooldownUntil,
          ctx.clock().getTime() + waitMs,
        );
      }

      if (!result.response.ok) {
        const code = result.response.status === 429
          ? "quota_rate_limited"
          : safeErrorClass(result.response);
        if (code === "quota_rate_limited" || code === "provider_auth") {
          stop = code;
        }
        results.push(failure(competition.id, "football_data", code));
        continue;
      }
      if (!isRecord(result.body) || !Array.isArray(result.body.matches)) {
        results.push(failure(competition.id, "football_data", result.readFailure ?? "provider_invalid_response"));
        continue;
      }
      const fixtures = result.body.matches.flatMap((fixture) => {
        const parsed = parseFootballDataFixture(fixture, competition.id);
        return parsed ? [parsed] : [];
      });
      results.push({
        competitionId: competition.id,
        provider: "football_data" as const,
        supported: true,
        success: true,
        fixtures,
      });
      if (available !== null && available <= 0 && (index + 1 < supported.length || hasMoreAfter)) {
        stop = "quota_rate_limited";
      }
    } catch (error) {
      if (error instanceof GovernedStop) {
        stop = error.code;
        results.push(failure(competition.id, "football_data", error.code));
        continue;
      }
      ctx.footballDataRequests += 1;
      results.push(failure(
        competition.id,
        "football_data",
        error instanceof DOMException && error.name === "AbortError"
          ? "provider_timeout"
          : "provider_network",
      ));
    }
  }

  return { results: [...results, ...unsupported], stop };
}

function governedEnvelopes(
  ctx: GovernedContext,
  claimA: Extract<GovernedClaim, { granted: true }> | null,
  claimB: Extract<GovernedClaim, { granted: true }> | null,
  plan: GovernedPlanTask[],
  planDigest: string | null,
  catalogAttempted: boolean,
  fixturesAttempted: number,
): QuotaSettlementEnvelopeShape[] {
  const envelopes: QuotaSettlementEnvelopeShape[] = [];
  if (claimA) {
    envelopes.push({
      reservationId: claimA.reservationId,
      ownerToken: ctx.ownerToken,
      quotaDay: ctx.quotaDay,
      consumed: catalogAttempted ? 1 : 0,
      providerRemainingAfter: ctx.providerRemaining,
    });
  }
  if (claimB && planDigest) {
    envelopes.push({
      reservationId: claimB.reservationId,
      ownerToken: ctx.ownerToken,
      quotaDay: ctx.quotaDay,
      consumed: fixturesAttempted,
      planDigest,
      reportedItems: plan
        .slice(0, fixturesAttempted)
        .map(({ leagueId, season }) => ({ leagueId, season })),
      providerRemainingAfter: ctx.providerRemaining,
    });
  }
  return envelopes;
}

/**
 * The optional, quota-free `/status` probe. Only an unreachable or non-2xx
 * response is degraded; a contradictory body is `observation_invalid`, and an
 * auth/plan/application quota error is never downgraded to a network failure
 * (§7.5, G-04).
 */
async function tryStatusObservation(ctx: GovernedContext) {
  const result = await governedRequest(
    ctx,
    new URL("https://v3.football.api-sports.io/status"),
    { headers: apiFootballHeaders(ctx.env) },
    { tail: STATUS_TAIL },
  );
  if (result.response.status === 429) throw new GovernedStop("quota_rate_limited");
  const applicationError = isRecord(result.body)
    ? providerApplicationErrorClass(result.body.errors)
    : null;
  if (
    applicationError === "provider_auth" ||
    applicationError === "provider_permission"
  ) {
    throw new GovernedStop(applicationError);
  }
  if (result.response.status === 401 || result.response.status === 403) {
    throw new GovernedStop("provider_auth");
  }
  if (applicationError === "provider_quota" || applicationError === "provider_5xx") {
    throw new GovernedStop("quota_unknown");
  }
  if (!result.response.ok) {
    if (ctx.env.MVP_STAGE) throw new GovernedStop("quota_unknown");
    ctx.tags.add("quota_observation_degraded");
    return;
  }
  const observation = parseStatusObservation(result.body, ctx.clock().toISOString());
  applyObservation(ctx, observation);
  if (ctx.providerRemaining === 0) throw new GovernedStop("quota_provider_exhausted");
}

async function runGovernedMatchSync(
  env: Env,
  runNow: Date,
  options: RunOptions,
) {
  const startedAt = runNow.toISOString();
  const { from, to } = syncWindow(runNow, 42);
  const clock: GovernedClock = options.clock ?? (() => new Date());
  const sleep: GovernedSleep = options.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const requestIntervalMs =
    options.requestIntervalMs ?? API_FOOTBALL_REQUEST_INTERVAL_MS;
  const purpose: QuotaPurpose = options.purpose ?? "schedule";

  if (!env.MATCHES_SIDECAR_TOKEN?.trim()) {
    return unsuccessfulRun("missing_internal_secret", from, to);
  }
  try {
    const base = new URL(env.SITES_INTERNAL_BASE_URL);
    if (base.protocol !== "https:") return unsuccessfulRun("invalid_internal_url", from, to);
  } catch {
    return unsuccessfulRun("invalid_internal_url", from, to);
  }
  const hasApiFootballKey = Boolean(env.API_FOOTBALL_KEY?.trim());
  const hasFootballDataKey = Boolean(env.FOOTBALL_DATA_KEY?.trim());
  if (env.MVP_STAGE === "production" && env.MVP_MATCHES_SYNC === "football-data") {
    if (!matchGrant(env, clock().getTime(), "football-data")) {
      return unsuccessfulRun("source_grant_expired", from, to);
    }
    if (!hasFootballDataKey) {
      return unsuccessfulRun("missing_provider_credentials", from, to);
    }
    return runGovernedFootballDataOnly(env, runNow, clock, sleep, options, from, to);
  }
  if (!hasApiFootballKey && !hasFootballDataKey) {
    return unsuccessfulRun("missing_provider_credentials", from, to);
  }
  if (!hasApiFootballKey) {
    return runGovernedFootballDataOnly(env, runNow, clock, sleep, options, from, to);
  }

  const quotaDay = utcDay(clock());
  const ownerToken = `owner_${crypto.randomUUID().replace(/-/g, "")}`;
  const runId = `run_${crypto.randomUUID().replace(/-/g, "")}`;
  const limit = options.subrequestLimit ?? MAX_SUBREQUESTS;
  const fdUpper = COMPETITIONS.filter((competition) => competition.footballDataCode).length;

  const catalogCacheStore: CatalogCacheStore | null =
    options.catalogCache !== undefined
      ? options.catalogCache
      : createRuntimeCatalogCacheStore();

  const ctx: GovernedContext = {
    env,
    clock,
    sleep,
    purpose,
    quotaDay,
    ownerToken,
    runId,
    budget: { used: 0, limit },
    leaseExpiresAt: null,
    observation: null,
    lastSentObservationAt: null,
    providerRemaining: null,
    nextRequestAt: 0,
    minuteCooldownUntil: 0,
    providerRequests: 0,
    footballDataRequests: 0,
    tags: new Set<string>(),
    catalogCache: catalogCacheStore ? "miss" : "disabled",
    catalogRequestsSaved: 0,
  };

  // Optional `/status`: quota-free, but it is still an HTTP subrequest. Skip it
  // when it would not leave room for the minimum run; the Ledger then decides
  // from an existing same-day row (Q-36/Q-37).
  if (ctx.budget.used + 1 + STATUS_TAIL <= limit) {
    try {
      await tryStatusObservation(ctx);
    } catch (error) {
      if (error instanceof GovernedStop) {
        ctx.tags.add(error.code);
        return unsuccessfulRun(error.code, from, to, { tags: [...ctx.tags] });
      }
      if (env.MVP_STAGE) return unsuccessfulRun("quota_unknown", from, to);
      ctx.tags.add("quota_observation_degraded");
    }
  } else {
    ctx.tags.add("quota_observation_degraded");
  }

  // Claim A: exactly one unit, acquiring the lease inside the claim batch.
  const observationA = observationForClaim(ctx);
  let claimA: GovernedClaim;
  try {
    claimA = await postClaim(ctx, {
      provider: "api_football",
      mode: "A",
      purpose,
      phase: "catalog",
      ownerToken,
      quotaDay,
      requested: 1,
      ...(observationA ? { observation: observationA } : {}),
    }, CLAIM_A_TAIL);
  } catch (error) {
    if (error instanceof GovernedStop) {
      return unsuccessfulRun(error.code, from, to, { tags: [...ctx.tags] });
    }
    throw error;
  }
  if (!claimA.granted) {
    return unsuccessfulRun(claimA.reason, from, to, { tags: [...ctx.tags] });
  }
  if (observationA) ctx.lastSentObservationAt = observationA.observedAt;
  ctx.leaseExpiresAt = Date.parse(claimA.leaseExpiresAt);

  let catalogAttempted = false;
  let catalogBody: unknown = null;
  let catalogFailure: string | null = null;
  let catalogFromCache = false;
  try {
    // 1A-6c daily catalog cache. A hit still keeps the governed claim A and
    // lease (claim B requires the open catalog envelope of this run), but no
    // `/leagues` request is sent, so the envelope settles with consumed = 0 and
    // the intentionally debited unit is returned as unused_returned. A read or
    // integrity failure is just a miss: the ordinary billable path runs and a
    // failed fetch is never replaced by stale cache data.
    if (catalogCacheStore) {
      const cached = await readCatalogCache(catalogCacheStore, clock());
      if (cached.status === "hit") {
        catalogFromCache = true;
        catalogBody = cached.body;
        ctx.catalogCache = "hit";
        ctx.catalogRequestsSaved = 1;
      } else {
        ctx.catalogCache = cached.status === "invalid" ? "invalid" : "miss";
        if (cached.status === "invalid") {
          // Best-effort eviction of a tampered/expired entry; the refetch
          // below decides the outcome, never the invalid entry.
          try {
            await catalogCacheStore.remove(CATALOG_CACHE_KEY);
          } catch {
            // Cache API is best-effort.
          }
        }
      }
    }
    if (!catalogFromCache) {
      // The catalog is the first billable provider request; pace it against any
      // prior request in this process and make the next fixture wait its turn.
      await waitForPacing(ctx, requestIntervalMs);
      const result = await governedRequest(
        ctx,
        new URL("https://v3.football.api-sports.io/leagues"),
        { headers: apiFootballHeaders(env) },
        { tail: CATALOG_TAIL },
      );
      catalogAttempted = true;
      catalogBody = result.body;
      ctx.providerRequests += 1;
      const observedAt = clock().toISOString();
      observeDailyHeaders(ctx, result.response.headers, observedAt);
      observeMinuteHeaders(ctx, result.response.headers);

      const failureClass = providerFailureClass(result);
      if (failureClass) {
        catalogFailure = failureClass === "provider_quota"
          ? result.response.status === 429
            ? "quota_rate_limited"
            : "quota_provider_exhausted"
          : failureClass === "provider_auth" || failureClass === "provider_permission"
            ? failureClass
            : "catalog_unavailable";
      } else if (!isRecord(result.body) || !Array.isArray(result.body.response)) {
        catalogFailure = "catalog_unavailable";
      }
    }
  } catch (error) {
    if (error instanceof GovernedStop) {
      // The catalog call was refused before it was sent: settle A with
      // consumed = 0 (unused_returned) and stop.
      const envelopes = governedEnvelopes(
        ctx,
        claimA,
        null,
        [],
        null,
        catalogAttempted,
        0,
      );
      const results = [
        ...COMPETITIONS.map((competition) =>
          apiFootballResult(competition.id, false, [], error.code),
        ),
        ...unsupportedFootballDataResults(),
      ];
      ctx.tags.add(error.code);
      const posted = await postIngest(ctx, {
        startedAt,
        completedAt: clock().toISOString(),
        windowFrom: from,
        windowTo: to,
        requestCounts: {
          apiFootball: ctx.providerRequests,
          footballData: ctx.footballDataRequests,
        },
        results,
        runId,
        quota: envelopes,
        tags: [...ctx.tags],
      });
      return governedRunResult(ctx, from, to, posted, "failed", error.code);
    }
    catalogAttempted = true;
    ctx.providerRequests += 1;
    catalogFailure = error instanceof DOMException && error.name === "AbortError"
      ? "catalog_unavailable"
      : "catalog_unavailable";
  }

  if (catalogFailure || !isRecord(catalogBody) || !Array.isArray(catalogBody.response)) {
    const reason = catalogFailure ?? "catalog_unavailable";
    ctx.tags.add(reason);
    const results = [
      ...COMPETITIONS.map((competition) =>
        apiFootballResult(competition.id, false, [], reason),
      ),
      ...unsupportedFootballDataResults(),
      ...COMPETITIONS
        .filter((competition) => competition.footballDataCode)
        .map((competition) => failure(competition.id, "football_data", "not_attempted")),
    ];
    const envelopes = governedEnvelopes(ctx, claimA, null, [], null, catalogAttempted, 0);
    const posted = await postIngest(ctx, {
      startedAt,
      completedAt: clock().toISOString(),
      windowFrom: from,
      windowTo: to,
      requestCounts: {
        apiFootball: ctx.providerRequests,
        footballData: ctx.footballDataRequests,
      },
      results,
      runId,
      quota: envelopes,
      tags: [...ctx.tags],
    });
    return governedRunResult(ctx, from, to, posted, "failed", reason);
  }

  const entries = new Map<number, Record<string, unknown>>();
  for (const raw of catalogBody.response) {
    if (
      isRecord(raw) &&
      isRecord(raw.league) &&
      typeof raw.league.id === "number"
    ) {
      entries.set(raw.league.id, raw);
    }
  }
  const { plan, incomplete } = buildGovernedPlan(entries, from, to);

  // Only a complete catalog is cached; a failure or `catalog_incomplete`
  // response is never written. The write is best-effort and never fails a run.
  if (!incomplete && catalogCacheStore && !catalogFromCache) {
    await writeCatalogCache(catalogCacheStore, catalogBody, clock());
  }

  if (incomplete) {
    const reason = "catalog_incomplete";
    ctx.tags.add(reason);
    const results = [
      ...COMPETITIONS.map((competition) =>
        apiFootballResult(competition.id, false, [], reason),
      ),
      ...unsupportedFootballDataResults(),
      ...COMPETITIONS
        .filter((competition) => competition.footballDataCode)
        .map((competition) => failure(competition.id, "football_data", "not_attempted")),
    ];
    const envelopes = governedEnvelopes(ctx, claimA, null, [], null, true, 0);
    const posted = await postIngest(ctx, {
      startedAt,
      completedAt: clock().toISOString(),
      windowFrom: from,
      windowTo: to,
      requestCounts: {
        apiFootball: ctx.providerRequests,
        footballData: ctx.footballDataRequests,
      },
      results,
      runId,
      quota: envelopes,
      tags: [...ctx.tags],
    });
    return governedRunResult(ctx, from, to, posted, "failed", reason);
  }

  // Every competition with no required item is a legal empty success; it must
  // not become `partial` just because the window has no fixtures (§10).
  const competitionHasTask = new Set(
    plan.flatMap((task) => task.competitionIds),
  );
  const emptySuccessResults = COMPETITIONS
    .filter((competition) => !competitionHasTask.has(competition.id))
    .map((competition) =>
      apiFootballResult(competition.id, true, [], "no_required_seasons"),
    );

  const planItems: QuotaPlanItem[] = plan.map(({ leagueId, season }) => ({
    leagueId,
    season,
  }));
  const planDigest = plan.length > 0
    ? await derivePlanDigest("api_football", quotaDay, planItems)
    : null;

  const results: CompetitionSyncResult[] = [...emptySuccessResults];
  let fixturesAttempted = 0;
  let stop: string | null = null;
  let claimB: GovernedClaim | null = null;

  if (plan.length === 0) {
    ctx.tags.add("no_required_seasons");
  } else {
    // Re-check with the exact plan before claim B. The optional football-data
    // audit is not reserved; if it does not fit later it is skipped, but every
    // required fixture plus the settlement POST must fit.
    if (ctx.budget.used + 1 + plan.length + 1 > limit) {
      stop = "subrequest_budget_exhausted";
    } else {
      const observationB = observationForClaim(ctx);
      try {
        claimB = await postClaim(ctx, {
          provider: "api_football",
          mode: "A",
          purpose,
          phase: "fixtures",
          ownerToken,
          quotaDay,
          requested: plan.length,
          planDigest,
          planItems,
          ...(observationB ? { observation: observationB } : {}),
        }, plan.length + 1);
      } catch (error) {
        if (error instanceof GovernedStop) {
          stop = error.code;
        } else {
          throw error;
        }
      }
      if (claimB && !claimB.granted) {
        const reason = claimB.reason;
        claimB = null;
        if (
          reason === "lease_expired" ||
          reason === "lease_lost" ||
          reason === "sync_in_progress" ||
          reason === "quota_store_unavailable"
        ) {
          // The lease is gone; settlement would only fail. Nothing more can be
          // applied and the catalog reservation stays reserved (§7.4).
          ctx.tags.add(reason);
          return unsuccessfulRun(reason, from, to, {
            tags: [...ctx.tags],
            apiFootballRequests: ctx.providerRequests,
          });
        }
        stop = reason;
      } else if (claimB?.granted) {
        if (observationB) ctx.lastSentObservationAt = observationB.observedAt;
        ctx.leaseExpiresAt = Date.parse(claimB.leaseExpiresAt);
      }
    }
  }

  if (plan.length > 0 && stop === null && claimB?.granted) {
    for (let index = 0; index < plan.length; index += 1) {
      const task = plan[index];
      // Pace before every fixture request, including the first after /leagues.
      await waitForPacing(ctx, requestIntervalMs);
      const url = new URL("https://v3.football.api-sports.io/fixtures");
      url.searchParams.set("league", String(task.leagueId));
      url.searchParams.set("season", String(task.season));
      url.searchParams.set("from", from);
      url.searchParams.set("to", to);
      url.searchParams.set("timezone", "UTC");

      let attempted = false;
      try {
        const result = await governedRequest(
          ctx,
          url,
          { headers: apiFootballHeaders(env) },
          { tail: (plan.length - index - 1) + 1 },
        );
        attempted = true;
        fixturesAttempted += 1;
        ctx.providerRequests += 1;
        const observedAt = clock().toISOString();
        observeDailyHeaders(ctx, result.response.headers, observedAt);
        observeMinuteHeaders(ctx, result.response.headers);

        const failureClass = providerFailureClass(result);
        if (failureClass) {
          const code = failureClass === "provider_quota"
            ? result.response.status === 429
              ? "quota_rate_limited"
              : "quota_provider_exhausted"
            : failureClass;
          pushTaskResults(results, task, false, [], code);
          if (
            code === "quota_rate_limited" ||
            code === "quota_provider_exhausted" ||
            code === "provider_auth" ||
            code === "provider_permission"
          ) {
            stop = code;
            for (const remaining of plan.slice(index + 1)) {
              pushTaskResults(results, remaining, false, [], code);
            }
            break;
          }
          continue;
        }
        if (!isRecord(result.body) || !Array.isArray(result.body.response)) {
          pushTaskResults(results, task, false, [], "provider_invalid_response");
          continue;
        }
        const fixtures = result.body.response.flatMap((fixture) => {
          const parsed = parseApiFootballFixture(
            fixture,
            task.competitionIds[0],
            task.leagueId,
          );
          return parsed ? [parsed] : [];
        });
        // A truncated or malformed page must not refresh the full-sync time.
        const { paging, response, results: count } = result.body;
        if (fixtures.length !== response.length ||
            (count !== undefined && count !== response.length) ||
            (paging !== undefined && (!isRecord(paging) || paging.current !== 1 || paging.total !== 1))) {
          pushTaskResults(results, task, false, [], "provider_invalid_response");
          continue;
        }
        pushTaskResults(results, task, true, fixtures);
      } catch (error) {
        if (error instanceof GovernedStop) {
          stop = error.code;
          // The refused call was not sent, so it is not a consumed unit.
          for (const remaining of plan.slice(index)) {
            pushTaskResults(results, remaining, false, [], error.code);
          }
          break;
        }
        attempted = true;
        fixturesAttempted += 1;
        ctx.providerRequests += 1;
        pushTaskResults(
          results,
          task,
          false,
          [],
          error instanceof DOMException && error.name === "AbortError"
            ? "provider_timeout"
            : "provider_network",
        );
      }
      void attempted;
    }
  } else if (plan.length > 0 && stop !== null) {
    // Claim B denied or refused before any fixture call: every planned item is
    // reported with the reason, and no fixture HTTP request was sent.
    for (const task of plan) {
      pushTaskResults(results, task, false, [], stop);
    }
  }

  if (stop !== null) ctx.tags.add(stop);

  // Football-data is audit-only: no claim, no daily counter. It is skipped
  // after a 429/auth/quota stop (§11.1) and when the budget cannot hold the
  // whole parallel batch plus the ingest POST.
  // The approved MVP has one source. An intentionally disabled audit
  // provider must not turn six successful competitions into partial runs.
  const includeAudit = env.MVP_STAGE !== "production";
  if (includeAudit && stop === null) {
    if (ctx.budget.used + fdUpper + 1 <= limit) {
      await waitForPacing(ctx, 0);
      const fdInterval = options.footballDataRequestIntervalMs ?? options.requestIntervalMs ?? FOOTBALL_DATA_REQUEST_INTERVAL_MS;
      const footballData = await governedFootballData(ctx, from, to, undefined, fdInterval);
      results.push(...footballData.results);
      if (footballData.stop) {
        stop = footballData.stop;
        ctx.tags.add(footballData.stop);
      }
    } else {
      // The audit-only batch is optional. Do not start six calls that would
      // leave no room for the settlement POST; record the guard in the run tags.
      ctx.tags.add("subrequest_budget_exhausted");
    }
  } else if (includeAudit) {
    results.push(
      ...COMPETITIONS
        .filter((competition) => competition.footballDataCode)
        .map((competition) => failure(competition.id, "football_data", "not_attempted")),
      ...unsupportedFootballDataResults(),
    );
  }

  const envelopes = governedEnvelopes(
    ctx,
    claimA,
    claimB?.granted ? claimB : null,
    plan,
    planDigest,
    catalogAttempted,
    fixturesAttempted,
  );
  const status = summaryStatus(results);
  const posted = await postIngest(ctx, {
    startedAt,
    completedAt: clock().toISOString(),
    windowFrom: from,
    windowTo: to,
    requestCounts: {
      apiFootball: ctx.providerRequests,
      footballData: ctx.footballDataRequests,
    },
    results,
    runId,
    quota: envelopes,
    tags: [...ctx.tags],
  });
  return governedRunResult(ctx, from, to, posted, status, stop ?? undefined);
}

export async function runGovernedFootballDataOnly(
  env: Env,
  runNow: Date,
  clock: GovernedClock,
  sleep: GovernedSleep,
  options: RunOptions,
  from: string,
  to: string,
) {
  if (env.MVP_STAGE && !matchGrant(env, clock().getTime(), "football-data")) {
    return unsuccessfulRun("source_grant_expired", from, to, { tags: ["football_data_only"] });
  }
  const scope = resolveFootballDataCompetitions(env, options.footballDataCompetitions);
  if (!scope.ok) {
    return unsuccessfulRun("invalid_competition_scope", from, to, { tags: ["football_data_only"] });
  }
  const startedAt = runNow.toISOString();
  const limit = options.subrequestLimit ?? MAX_SUBREQUESTS;
  const fdUpper = scope.selected.length;
  const fdIntervalMs =
    options.footballDataRequestIntervalMs ??
    options.requestIntervalMs ??
    FOOTBALL_DATA_REQUEST_INTERVAL_MS;

  const ctx: GovernedContext = {
    env,
    clock,
    sleep,
    purpose: options.purpose ?? "schedule",
    quotaDay: utcDay(clock()),
    ownerToken: "",
    runId: `run_${crypto.randomUUID().replace(/-/g, "")}`,
    budget: { used: 0, limit },
    leaseExpiresAt: null,
    observation: null,
    lastSentObservationAt: null,
    providerRemaining: null,
    nextRequestAt: 0,
    minuteCooldownUntil: 0,
    providerRequests: 0,
    footballDataRequests: 0,
    tags: new Set<string>(["football_data_only"]),
    catalogCache: "disabled",
    catalogRequestsSaved: 0,
  };

  // Single-league runs (TF-11A) and non-production baseline runs (Q-45/Q-47)
  // keep the single combined POST contract while still respecting pacing.
  const usePerLeagueIngest =
    fdUpper > 1 && (options.perCompetitionIngest ?? env.MVP_STAGE === "production");
  if (!usePerLeagueIngest) {
    if (ctx.budget.used + fdUpper + 1 > limit) {
      return unsuccessfulRun("subrequest_budget_exhausted", from, to, { tags: [] });
    }
    await waitForPacing(ctx, 0);
    const footballData = await governedFootballData(ctx, from, to, scope.selected, fdIntervalMs);
    if (footballData.stop) ctx.tags.add(footballData.stop);
    const selectedIds = new Set(scope.selected.map((item) => item.id));
    const selectedResults = footballData.results.filter((item) => selectedIds.has(item.competitionId));
    const fetchSucceeded = selectedResults.filter((item) => item.success).length;
    const status = summaryStatus(footballData.results);
    const posted = await postIngest(ctx, {
      startedAt,
      completedAt: clock().toISOString(),
      windowFrom: from,
      windowTo: to,
      requestCounts: {
        apiFootball: 0,
        footballData: ctx.footballDataRequests,
      },
      results: footballData.results,
      runId: ctx.runId,
      tags: [...ctx.tags],
    });
    const competitionsSucceeded = posted.ok ? fetchSucceeded : 0;
    const competitionsFailed = fdUpper - competitionsSucceeded;
    const baseResult = governedRunResult(
      ctx,
      from,
      to,
      posted,
      status,
      footballData.stop ?? undefined,
    );
    if (env.MVP_STAGE === "production") {
      const fetchErrorReason =
        footballData.stop ??
        selectedResults.find((item) => !item.success)?.errorClass;
      const allSucceeded =
        posted.ok &&
        posted.status === 200 &&
        competitionsFailed === 0 &&
        competitionsSucceeded === fdUpper &&
        competitionsSucceeded > 0;
      const finalStatus =
        competitionsSucceeded === 0
          ? "failed"
          : baseResult.status;
      return {
        ...baseResult,
        ok: allSucceeded,
        status: finalStatus,
        ...(allSucceeded || baseResult.reason || !fetchErrorReason
          ? {}
          : { reason: fetchErrorReason }),
        competitionsRequested: fdUpper,
        competitionsSucceeded,
        competitionsFailed,
      };
    }
    return {
      ...baseResult,
      competitionsRequested: fdUpper,
      competitionsSucceeded,
      competitionsFailed,
    };
  }

  // Multi-league run (e.g. PL,PD,SA,BL1,FL1,CL): throttle sequentially between
  // leagues and ingest each competition independently so a single Worker call
  // never hits CPU/payload/D1 batch limits and one failure cannot block others.
  if (ctx.budget.used + fdUpper * 2 > limit) {
    return unsuccessfulRun("subrequest_budget_exhausted", from, to, { tags: ["football_data_only"] });
  }

  const perCompetition: Array<{
    code: string | null;
    slug: string;
    runId: string;
    fetchOk: boolean;
    fixturesCount: number;
    sitesStatus: number;
    ok: boolean;
    reason?: string;
  }> = [];
  let stop: string | null = null;
  let lastSitesStatus = 200;
  let lastErrorReason: string | undefined;
  let competitionsSucceeded = 0;
  let competitionsFailed = 0;

  for (let index = 0; index < scope.selected.length; index += 1) {
    const competition = scope.selected[index];
    if (index > 0 && !stop) {
      await waitForPacing(ctx, fdIntervalMs);
    }
    const compStartedAt = clock().toISOString();
    const compRunId = `run_${crypto.randomUUID().replace(/-/g, "")}`;
    const beforeRequests = ctx.footballDataRequests;

    let compResults: CompetitionSyncResult[];
    let compStop: string | null = null;
    if (stop) {
      compResults = [
        failure(competition.id, "football_data", stop),
        ...COMPETITIONS.filter((item) => item.id !== competition.id).map((item) => ({
          competitionId: item.id,
          provider: "football_data" as const,
          supported: false,
          success: true,
          fixtures: [],
        })),
      ];
    } else {
      const fetched = await governedFootballData(
        ctx,
        from,
        to,
        [competition],
        fdIntervalMs,
        index + 1 < scope.selected.length,
      );
      compResults = fetched.results;
      compStop = fetched.stop;
      if (compStop) {
        stop = compStop;
        ctx.tags.add(compStop);
      }
    }

    const ownResult = compResults.find((item) => item.competitionId === competition.id);
    const fetchOk = Boolean(ownResult?.success);
    const fixturesCount = ownResult?.fixtures.length ?? 0;
    const compTags = [...ctx.tags, ...(compStop ? [compStop] : [])];
    const uniqueCompTags = [...new Set(compTags)];

    const posted = await postIngest(ctx, {
      startedAt: compStartedAt,
      completedAt: clock().toISOString(),
      windowFrom: from,
      windowTo: to,
      requestCounts: {
        apiFootball: 0,
        footballData: ctx.footballDataRequests - beforeRequests,
      },
      results: compResults,
      runId: compRunId,
      tags: uniqueCompTags,
    });

    if (posted.ok && fetchOk) {
      competitionsSucceeded += 1;
    } else {
      competitionsFailed += 1;
      if (!posted.ok) {
        lastSitesStatus = posted.status || lastSitesStatus;
        lastErrorReason = posted.reason;
      } else if (ownResult?.errorClass) {
        lastErrorReason = ownResult.errorClass;
      }
    }
    perCompetition.push({
      code: competition.footballDataCode,
      slug: competition.slug,
      runId: compRunId,
      fetchOk,
      fixturesCount,
      sitesStatus: posted.status,
      ok: posted.ok && fetchOk,
      ...(posted.ok ? (ownResult?.errorClass ? { reason: ownResult.errorClass } : {}) : { reason: posted.reason }),
    });
  }

  const allIngestsOk = perCompetition.every((item) => item.sitesStatus === 200);
  const allSucceeded =
    allIngestsOk &&
    competitionsFailed === 0 &&
    competitionsSucceeded === fdUpper &&
    competitionsSucceeded > 0;
  const aggregateStatus: "succeeded" | "partial" | "failed" =
    allSucceeded
      ? "succeeded"
      : competitionsSucceeded > 0
        ? "partial"
        : "failed";
  const finalReason = !allIngestsOk
    ? lastErrorReason
    : stop ?? (competitionsFailed > 0 ? lastErrorReason : undefined);

  return {
    ok: allSucceeded,
    ...(finalReason ? { reason: finalReason } : {}),
    status: aggregateStatus,
    windowFrom: from,
    windowTo: to,
    apiFootballRequests: 0,
    footballDataRequests: ctx.footballDataRequests,
    sitesStatus: allIngestsOk ? 200 : lastSitesStatus,
    competitionsRequested: fdUpper,
    competitionsSucceeded,
    competitionsFailed,
    perCompetition,
    runId: ctx.runId,
    tags: [...ctx.tags],
    catalogCache: ctx.catalogCache,
    catalogRequestsSaved: ctx.catalogRequestsSaved,
  };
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
      redirect: "manual",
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
  /** Trusted live clock. Tests inject a fake clock; production reads the wall. */
  clock?: () => Date;
  /** Pacing seam. Tests can observe/advance without real waits. */
  sleep?: (milliseconds: number) => Promise<void>;
  /** Purpose bucket for claims. The cron path is always `schedule`. */
  purpose?: QuotaPurpose;
  /** Test seam for the subrequest ceiling; production is fixed at 50. */
  subrequestLimit?: number;
  /**
   * 1A-6c catalog cache adapter. `undefined` uses the runtime Cache API
   * (`caches.default`) when present; `null` explicitly disables the cache;
   * tests inject a deterministic in-memory store.
   */
  catalogCache?: CatalogCacheStore | null;
  /** Optional single/subset competition allowlist for football-data runs. */
  footballDataCompetitions?: readonly string[];
  /** Optional delay between football-data.org requests (default 1200ms). */
  footballDataRequestIntervalMs?: number;
  /** Split multi-league football-data runs into one ingest POST per competition (default: true in production). */
  perCompetitionIngest?: boolean;
};

function unsuccessfulRun(
  reason: string,
  from: string,
  to: string,
  extras: {
    tags?: string[];
    apiFootballRequests?: number;
    footballDataRequests?: number;
  } = {},
) {
  return {
    ok: false,
    reason,
    windowFrom: from,
    windowTo: to,
    apiFootballRequests: extras.apiFootballRequests ?? 0,
    footballDataRequests: extras.footballDataRequests ?? 0,
    sitesStatus: null,
    ...(extras.tags ? { tags: extras.tags } : {}),
  };
}

export async function runScheduledMatchSync(
  env: Env,
  now = new Date(),
  options: RunOptions = {},
) {
  // Governance is deployed off by default. When the sidecar flag is on, the
  // Phase 1A-6b-2 pipeline claims before every billable provider call; the
  // baseline contract below stays byte-for-byte unchanged otherwise.
  if (isGovernanceEnabled(env)) {
    return runGovernedMatchSync(env, now, options);
  }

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
    if (!matchGrant(env, Date.now(), "api-football") || !Number.isFinite(_controller.scheduledTime) ||
        !withinBudget(env, _controller.scheduledTime) || !env.API_FOOTBALL_KEY?.trim()) return;
    // This provider has no D1 daily reservation protocol. Never fall back to it.
    ctx.waitUntil(runScheduledMatchSync({ ...env, FOOTBALL_DATA_KEY: undefined }));
  },
};

export default worker;

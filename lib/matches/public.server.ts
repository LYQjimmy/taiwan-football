import "server-only";

import { deployedReads, getD1, type DeployedReads } from "../../db";
import { COMPETITIONS, type CompetitionCategory } from "./catalog";
import { baseTeamKey, canonicalTeamKey } from "./normalize";
import { controlledChineseTeamName } from "./team-names";
import {
  FOOTBALL_DATA_ATTRIBUTION,
  type FixtureProvider,
  type MatchReadState,
  type PublicFixture,
  type PublicOverviewFixture,
  type PublicTeamSummary,
} from "./types";

type PublicFixtureRow = {
  fixture_id: string;
  kickoff_at: string;
  status: PublicFixture["status"];
  round: string | null;
  primary_provider: FixtureProvider;
  home_team_id: string;
  home_canonical_key: string;
  home_name: string;
  home_name_zh: string | null;
  home_logo_url: string | null;
  away_team_id: string;
  away_canonical_key: string;
  away_name: string;
  away_name_zh: string | null;
  away_logo_url: string | null;
};

/**
 * Enriches team display names with the latest controlled Traditional Chinese
 * dictionary at read time so older English-only D1 rows display zh-TW right
 * away without a data migration. Provider-scoped duplicate keys ("#") keep
 * their stored value to preserve R-02 disambiguation safety.
 */
function resolveReadTimeNameZh(
  name: string,
  storedNameZh: string | null,
  canonicalKey: string,
): string | null {
  if (canonicalKey.includes("#")) return storedNameZh;
  const fromName = controlledChineseTeamName(canonicalTeamKey(name));
  if (fromName) return fromName;
  if (storedNameZh) return storedNameZh;
  return controlledChineseTeamName(canonicalKey);
}

export type UpcomingFixtureResult = {
  fixtures: PublicFixture[];
  lastSyncedAt: string | null;
  lastDataReceivedAt: string | null;
  providers: FixtureProvider[];
  attribution: string | null;
  readState: MatchReadState;
  noStore: boolean;
  unavailable: boolean;
};

function isFootballDataCrestUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "crests.football-data.org" || host.endsWith(".football-data.org");
  } catch {
    return false;
  }
}

function projectPublicTeamLogoUrl(
  logoUrl: string | null,
  primaryProvider: FixtureProvider,
  crestAllowed: boolean,
): string | null {
  if (!logoUrl) return null;
  if (!crestAllowed && (primaryProvider === "football_data" || isFootballDataCrestUrl(logoUrl))) {
    return null;
  }
  return logoUrl;
}

function revocationLeaseName(provider: FixtureProvider): string {
  return provider === "football_data"
    ? "matches-grant-revoked:football-data"
    : "matches-grant-revoked:api-football";
}

async function isProviderRevokedInD1(
  database: D1Database,
  provider: FixtureProvider,
  nowIso: string,
): Promise<boolean> {
  const row = await database.prepare(`
    SELECT 1 AS revoked
    FROM pipeline_leases
    WHERE lease_name = ?
      AND (expires_at IS NULL OR expires_at > ?)
    LIMIT 1
  `).bind(revocationLeaseName(provider), nowIso).first<{ revoked: number }>();
  return row != null;
}

async function isProductionProviderStillAuthorized(
  database: D1Database,
  provider: FixtureProvider,
): Promise<boolean> {
  const freshReads = await deployedReads();
  if (
    freshReads.isFailClosed ||
    !freshReads.matches ||
    !freshReads.allowedMatchProviders.includes(provider)
  ) {
    return false;
  }
  return !(await isProviderRevokedInD1(database, provider, new Date().toISOString()));
}

function disabledUpcomingResult(unavailable: boolean): UpcomingFixtureResult {
  return {
    fixtures: [],
    lastSyncedAt: null,
    lastDataReceivedAt: null,
    providers: [],
    attribution: null,
    readState: "disabled",
    noStore: true,
    unavailable,
  };
}

export async function listUpcomingFixtures(
  competitionSlug: string,
  limit = 100,
): Promise<UpcomingFixtureResult> {
  try {
    const reads = await deployedReads();
    if (reads.isFailClosed || !reads.matches) {
      return disabledUpcomingResult(true);
    }
    if (reads.allowedMatchProviders.length === 0) {
      return disabledUpcomingResult(false);
    }
    const database = await getD1();
    const now = new Date();
    const nowIso = now.toISOString();
    const singleProvider =
      reads && reads.allowedMatchProviders.length === 1
        ? reads.allowedMatchProviders[0]
        : null;
    const enforceProductionRevocation =
      reads?.stage === "production" && singleProvider !== null;
    if (enforceProductionRevocation) {
      if (await isProviderRevokedInD1(database, singleProvider, nowIso)) {
        return disabledUpcomingResult(false);
      }
    }
    const disruptionCutoff = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1_000,
    ).toISOString();
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
    const providerClause = singleProvider ? "AND f.primary_provider = ?" : "";
    const revocationClause = enforceProductionRevocation
      ? `AND NOT EXISTS (
          SELECT 1 FROM pipeline_leases
          WHERE lease_name = ? AND (expires_at IS NULL OR expires_at > ?)
        )`
      : "";
    const fixtureBindings: Array<string | number> = [
      competitionSlug,
      // Shared lower bound lets the existing composite index skip old rows.
      disruptionCutoff,
      nowIso,
    ];
    if (singleProvider) fixtureBindings.push(singleProvider);
    if (enforceProductionRevocation) {
      fixtureBindings.push(revocationLeaseName(singleProvider), nowIso);
    }
    fixtureBindings.push(safeLimit);

    const rows = (await database.prepare(`
      SELECT
        f.fixture_id, f.kickoff_at, f.status, f.round, f.primary_provider,
        home.team_id AS home_team_id, home.canonical_key AS home_canonical_key,
        home.name AS home_name, home.name_zh AS home_name_zh, home.logo_url AS home_logo_url,
        away.team_id AS away_team_id, away.canonical_key AS away_canonical_key,
        away.name AS away_name, away.name_zh AS away_name_zh, away.logo_url AS away_logo_url
      FROM fixtures AS f
      JOIN competitions AS c ON c.competition_id = f.competition_id
      JOIN teams AS home ON home.team_id = f.home_team_id
      JOIN teams AS away ON away.team_id = f.away_team_id
      WHERE c.slug = ?
        AND c.enabled = 1
        AND f.status IN ('scheduled','postponed','cancelled','suspended')
        AND f.kickoff_at >= ?
        AND (
          f.kickoff_at >= ?
          OR f.status IN ('postponed','cancelled','suspended')
        )
        ${providerClause}
        ${revocationClause}
      ORDER BY f.kickoff_at ASC, f.fixture_id ASC
      LIMIT ?
    `).bind(...fixtureBindings).all<PublicFixtureRow>()).results ?? [];
    // Per-competition state lives in `competition_sync_state`. `lastSyncedAt`
    // is the last *full* success (including legitimate empty data), while
    // `lastDataReceivedAt` may be newer after a partial run. Neither borrows
    // another competition's timestamp, and the internal attempt status/error
    // summary never leaves the database.
    const syncState = await database.prepare(`
      SELECT state.last_succeeded_at AS last_succeeded_at,
        state.last_data_received_at AS last_data_received_at,
        state.last_attempt_status AS last_attempt_status
      FROM competitions AS c
      LEFT JOIN competition_sync_state AS state
        ON state.competition_id = c.competition_id
      WHERE c.slug = ?
      LIMIT 1
    `).bind(competitionSlug).first<{
      last_succeeded_at: string | null;
      last_data_received_at: string | null;
      last_attempt_status: string | null;
    }>();

    // Post-read Clause 9.1 re-verification closes any race window between
    // fixture query and response assembly.
    if (
      enforceProductionRevocation &&
      !(await isProductionProviderStillAuthorized(database, singleProvider))
    ) {
      return disabledUpcomingResult(false);
    }

    const crestAllowed = reads ? reads.footballDataCrestAllowed : false;
    const providers = [...new Set(rows.map((row) => row.primary_provider))].sort() as FixtureProvider[];
    const attribution = providers.includes("football_data")
      ? FOOTBALL_DATA_ATTRIBUTION
      : null;
    const readState: MatchReadState =
      rows.length === 0 &&
      !syncState?.last_succeeded_at &&
      syncState?.last_attempt_status === "failed"
        ? "error"
        : "ready";
    const noStore =
      readState !== "ready" ||
      singleProvider === "football_data" ||
      providers.includes("football_data");

    return {
      fixtures: rows.map((row) => ({
        id: row.fixture_id,
        kickoffAt: row.kickoff_at,
        status: row.status,
        round: row.round,
        homeTeam: {
          id: row.home_team_id,
          name: row.home_name,
          nameZh: resolveReadTimeNameZh(row.home_name, row.home_name_zh, row.home_canonical_key),
          logoUrl: projectPublicTeamLogoUrl(row.home_logo_url, row.primary_provider, crestAllowed),
        },
        awayTeam: {
          id: row.away_team_id,
          name: row.away_name,
          nameZh: resolveReadTimeNameZh(row.away_name, row.away_name_zh, row.away_canonical_key),
          logoUrl: projectPublicTeamLogoUrl(row.away_logo_url, row.primary_provider, crestAllowed),
        },
      })),
      lastSyncedAt: syncState?.last_succeeded_at ?? null,
      lastDataReceivedAt: syncState?.last_data_received_at ?? null,
      providers,
      attribution,
      readState,
      noStore,
      unavailable: false,
    };
  } catch {
    return {
      fixtures: [],
      lastSyncedAt: null,
      lastDataReceivedAt: null,
      providers: [],
      attribution: null,
      readState: "error",
      noStore: true,
      unavailable: true,
    };
  }
}

type OverviewFixtureRow = PublicFixtureRow & {
  competition_id: string;
  competition_slug: string;
  competition_name: string;
  competition_name_zh: string;
  competition_category: CompetitionCategory;
};

export type AllUpcomingFixturesResult = {
  fixtures: PublicOverviewFixture[];
  lastSyncedAt: string | null;
  lastDataReceivedAt: string | null;
  syncedCompetitionCount: number;
  providers: FixtureProvider[];
  attribution: string | null;
  readState: MatchReadState;
  noStore: boolean;
  unavailable: boolean;
};

const COMPETITION_BY_SLUG = new Map(
  COMPETITIONS.map((competition) => [competition.slug, competition]),
);

function disabledOverviewResult(unavailable: boolean): AllUpcomingFixturesResult {
  return {
    fixtures: [],
    lastSyncedAt: null,
    lastDataReceivedAt: null,
    syncedCompetitionCount: 0,
    providers: [],
    attribution: null,
    readState: "disabled",
    noStore: true,
    unavailable,
  };
}

export async function listAllUpcomingFixtures(
  limit = 200,
): Promise<AllUpcomingFixturesResult> {
  try {
    const reads = await deployedReads();
    if (reads.isFailClosed || !reads.matches) {
      return disabledOverviewResult(true);
    }
    if (reads.allowedMatchProviders.length === 0) {
      return disabledOverviewResult(false);
    }
    const database = await getD1();
    const now = new Date();
    const nowIso = now.toISOString();
    const singleProvider =
      reads && reads.allowedMatchProviders.length === 1
        ? reads.allowedMatchProviders[0]
        : null;
    const enforceProductionRevocation =
      reads?.stage === "production" && singleProvider !== null;
    if (enforceProductionRevocation) {
      if (await isProviderRevokedInD1(database, singleProvider, nowIso)) {
        return disabledOverviewResult(false);
      }
    }
    const disruptionCutoff = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1_000,
    ).toISOString();
    const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
    const providerClause = singleProvider ? "AND f.primary_provider = ?" : "";
    const revocationClause = enforceProductionRevocation
      ? `AND NOT EXISTS (
          SELECT 1 FROM pipeline_leases
          WHERE lease_name = ? AND (expires_at IS NULL OR expires_at > ?)
        )`
      : "";
    const overviewBindings: Array<string | number> = [disruptionCutoff, nowIso];
    if (singleProvider) overviewBindings.push(singleProvider);
    if (enforceProductionRevocation) {
      overviewBindings.push(revocationLeaseName(singleProvider), nowIso);
    }
    overviewBindings.push(safeLimit);

    const rows = (await database.prepare(`
      SELECT
        f.fixture_id, f.kickoff_at, f.status, f.round, f.primary_provider,
        c.competition_id AS competition_id,
        c.slug AS competition_slug,
        c.name AS competition_name,
        c.name_zh AS competition_name_zh,
        c.category AS competition_category,
        home.team_id AS home_team_id, home.canonical_key AS home_canonical_key,
        home.name AS home_name, home.name_zh AS home_name_zh, home.logo_url AS home_logo_url,
        away.team_id AS away_team_id, away.canonical_key AS away_canonical_key,
        away.name AS away_name, away.name_zh AS away_name_zh, away.logo_url AS away_logo_url
      FROM fixtures AS f
      JOIN competitions AS c ON c.competition_id = f.competition_id
      JOIN teams AS home ON home.team_id = f.home_team_id
      JOIN teams AS away ON away.team_id = f.away_team_id
      WHERE c.enabled = 1
        AND f.status IN ('scheduled','postponed','cancelled','suspended')
        AND f.kickoff_at >= ?
        AND (
          f.kickoff_at >= ?
          OR f.status IN ('postponed','cancelled','suspended')
        )
        ${providerClause}
        ${revocationClause}
      ORDER BY f.kickoff_at ASC, c.display_order ASC, f.fixture_id ASC
      LIMIT ?
    `).bind(...overviewBindings).all<OverviewFixtureRow>()).results ?? [];

    const syncSummary = await database.prepare(`
      SELECT
        MAX(state.last_succeeded_at) AS last_succeeded_at,
        MAX(state.last_data_received_at) AS last_data_received_at,
        COUNT(state.last_succeeded_at) AS synced_count,
        SUM(CASE WHEN state.last_attempt_status = 'failed' THEN 1 ELSE 0 END) AS failed_count
      FROM competitions AS c
      LEFT JOIN competition_sync_state AS state
        ON state.competition_id = c.competition_id
      WHERE c.enabled = 1
    `).first<{
      last_succeeded_at: string | null;
      last_data_received_at: string | null;
      synced_count: number | null;
      failed_count: number | null;
    }>();

    if (
      enforceProductionRevocation &&
      !(await isProductionProviderStillAuthorized(database, singleProvider))
    ) {
      return disabledOverviewResult(false);
    }

    const crestAllowed = reads ? reads.footballDataCrestAllowed : false;
    const providers = [...new Set(rows.map((row) => row.primary_provider))].sort() as FixtureProvider[];
    const attribution = providers.includes("football_data")
      ? FOOTBALL_DATA_ATTRIBUTION
      : null;
    const readState: MatchReadState =
      rows.length === 0 &&
      !syncSummary?.last_succeeded_at &&
      Number(syncSummary?.failed_count ?? 0) > 0
        ? "error"
        : "ready";
    const noStore =
      readState !== "ready" ||
      singleProvider === "football_data" ||
      providers.includes("football_data");

    const fixtures: PublicOverviewFixture[] = rows.map((row) => {
      const catalogComp = COMPETITION_BY_SLUG.get(row.competition_slug);
      return {
        id: row.fixture_id,
        kickoffAt: row.kickoff_at,
        status: row.status,
        round: row.round,
        competition: {
          id: row.competition_id,
          slug: row.competition_slug,
          shortName: catalogComp?.shortName ?? row.competition_name_zh,
          name: catalogComp?.name ?? row.competition_name,
          nameZh: catalogComp?.nameZh ?? row.competition_name_zh,
          category: catalogComp?.category ?? row.competition_category,
        },
        homeTeam: {
          id: row.home_team_id,
          name: row.home_name,
          nameZh: resolveReadTimeNameZh(row.home_name, row.home_name_zh, row.home_canonical_key),
          logoUrl: projectPublicTeamLogoUrl(row.home_logo_url, row.primary_provider, crestAllowed),
        },
        awayTeam: {
          id: row.away_team_id,
          name: row.away_name,
          nameZh: resolveReadTimeNameZh(row.away_name, row.away_name_zh, row.away_canonical_key),
          logoUrl: projectPublicTeamLogoUrl(row.away_logo_url, row.primary_provider, crestAllowed),
        },
      };
    });

    return {
      fixtures,
      lastSyncedAt: syncSummary?.last_succeeded_at ?? null,
      lastDataReceivedAt: syncSummary?.last_data_received_at ?? null,
      syncedCompetitionCount: Number(syncSummary?.synced_count ?? 0),
      providers,
      attribution,
      readState,
      noStore,
      unavailable: false,
    };
  } catch {
    return {
      fixtures: [],
      lastSyncedAt: null,
      lastDataReceivedAt: null,
      syncedCompetitionCount: 0,
      providers: [],
      attribution: null,
      readState: "error",
      noStore: true,
      unavailable: true,
    };
  }
}

export async function listSyncedTeams(
  upcomingFixtures?: readonly PublicOverviewFixture[],
  limit = 250,
): Promise<{ teams: PublicTeamSummary[]; readState: MatchReadState; unavailable: boolean }> {
  try {
    const reads = await deployedReads();
    if (reads.isFailClosed || !reads.matches) {
      return { teams: [], readState: "disabled", unavailable: true };
    }
    if (reads.allowedMatchProviders.length === 0) {
      return { teams: [], readState: "disabled", unavailable: false };
    }
    const database = await getD1();
    const nowIso = new Date().toISOString();
    const singleProvider =
      reads && reads.allowedMatchProviders.length === 1
        ? reads.allowedMatchProviders[0]
        : null;
    const enforceProductionRevocation =
      reads?.stage === "production" && singleProvider !== null;
    if (enforceProductionRevocation) {
      if (await isProviderRevokedInD1(database, singleProvider, nowIso)) {
        return { teams: [], readState: "disabled", unavailable: false };
      }
    }
    const safeLimit = Math.max(1, Math.min(400, Math.trunc(limit)));
    const conditions: string[] = [];
    const teamBindings: Array<string | number> = [];
    if (singleProvider === "football_data") {
      conditions.push("football_data_id IS NOT NULL");
    } else if (singleProvider === "api_football") {
      conditions.push("api_football_id IS NOT NULL");
    }
    if (enforceProductionRevocation) {
      conditions.push(
        "NOT EXISTS (SELECT 1 FROM pipeline_leases WHERE lease_name = ? AND (expires_at IS NULL OR expires_at > ?))",
      );
      teamBindings.push(revocationLeaseName(singleProvider), nowIso);
    }
    teamBindings.push(safeLimit);
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = (await database.prepare(`
      SELECT team_id, canonical_key, name, name_zh
      FROM teams
      ${whereClause}
      ORDER BY CASE WHEN name_zh IS NOT NULL THEN 0 ELSE 1 END, name ASC
      LIMIT ?
    `).bind(...teamBindings).all<{
      team_id: string;
      canonical_key: string;
      name: string;
      name_zh: string | null;
    }>()).results ?? [];

    if (
      enforceProductionRevocation &&
      !(await isProductionProviderStillAuthorized(database, singleProvider))
    ) {
      return { teams: [], readState: "disabled", unavailable: false };
    }

    const fixtureStats = new Map<string, { count: number; slugs: Set<string> }>();
    if (upcomingFixtures) {
      for (const fixture of upcomingFixtures) {
        for (const team of [fixture.homeTeam, fixture.awayTeam]) {
          const entry = fixtureStats.get(team.id) ?? { count: 0, slugs: new Set<string>() };
          entry.count += 1;
          entry.slugs.add(fixture.competition.slug);
          fixtureStats.set(team.id, entry);
        }
      }
    }

    const byBaseKey = new Map<string, PublicTeamSummary>();
    for (const row of rows) {
      const key = baseTeamKey(row.canonical_key);
      const resolvedNameZh = resolveReadTimeNameZh(row.name, row.name_zh, row.canonical_key);
      const stats = fixtureStats.get(row.team_id);
      const existing = byBaseKey.get(key);
      if (!existing) {
        byBaseKey.set(key, {
          id: row.team_id,
          canonicalKey: key,
          name: row.name,
          nameZh: resolvedNameZh,
          upcomingCount: stats?.count ?? 0,
          competitionSlugs: stats ? [...stats.slugs] : [],
          source: "database",
        });
      } else {
        existing.upcomingCount += stats?.count ?? 0;
        if (stats) {
          for (const slug of stats.slugs) {
            if (!existing.competitionSlugs.includes(slug)) {
              existing.competitionSlugs.push(slug);
            }
          }
        }
        if (!existing.nameZh && resolvedNameZh) existing.nameZh = resolvedNameZh;
      }
    }

    return { teams: [...byBaseKey.values()], readState: "ready", unavailable: false };
  } catch {
    return { teams: [], readState: "error", unavailable: true };
  }
}

export type PublicFixtureDetailResult = {
  fixture: PublicOverviewFixture;
  homeUpcoming: PublicOverviewFixture[];
  awayUpcoming: PublicOverviewFixture[];
  lastSyncedAt: string | null;
  lastDataReceivedAt: string | null;
  attribution: string | null;
  noStore: true;
};

const VALID_FIXTURE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function mapOverviewRow(
  row: OverviewFixtureRow,
  crestAllowed: boolean,
): PublicOverviewFixture {
  const catalogComp = COMPETITION_BY_SLUG.get(row.competition_slug);
  return {
    id: row.fixture_id,
    kickoffAt: row.kickoff_at,
    status: row.status,
    round: row.round,
    competition: {
      id: row.competition_id,
      slug: row.competition_slug,
      shortName: catalogComp?.shortName ?? row.competition_name_zh,
      name: catalogComp?.name ?? row.competition_name,
      nameZh: catalogComp?.nameZh ?? row.competition_name_zh,
      category: catalogComp?.category ?? row.competition_category,
    },
    homeTeam: {
      id: row.home_team_id,
      name: row.home_name,
      nameZh: resolveReadTimeNameZh(
        row.home_name,
        row.home_name_zh,
        row.home_canonical_key,
      ),
      logoUrl: projectPublicTeamLogoUrl(
        row.home_logo_url,
        row.primary_provider,
        crestAllowed,
      ),
    },
    awayTeam: {
      id: row.away_team_id,
      name: row.away_name,
      nameZh: resolveReadTimeNameZh(
        row.away_name,
        row.away_name_zh,
        row.away_canonical_key,
      ),
      logoUrl: projectPublicTeamLogoUrl(
        row.away_logo_url,
        row.primary_provider,
        crestAllowed,
      ),
    },
  };
}

/**
 * Loads a single match fixture detail plus up to 3 upcoming fixtures for each
 * participating team strictly from existing D1 tables (zero external APIs).
 * Enforces MVP_MATCHES_READ fail-closed, Clause 9.1 revocation (pre/SQL/post),
 * and Clause 9.2 football-data crest masking. Returns `null` when unavailable,
 * disabled, revoked, or not found (caller renders hard 404).
 */
export async function getPublicFixtureDetail(
  competitionSlug: string,
  fixtureId: string,
  options?: { readsOverride?: DeployedReads; db?: D1Database },
): Promise<PublicFixtureDetailResult | null> {
  if (!VALID_FIXTURE_ID_RE.test(fixtureId)) return null;
  try {
    const reads = options?.readsOverride ?? (await deployedReads());
    if (
      reads.isFailClosed ||
      !reads.matches ||
      reads.allowedMatchProviders.length === 0
    ) {
      return null;
    }

    const database = options?.db ?? (await getD1());
    const now = new Date();
    const nowIso = now.toISOString();
    const singleProvider =
      reads.allowedMatchProviders.length === 1
        ? reads.allowedMatchProviders[0]
        : null;
    const enforceProductionRevocation =
      reads.stage === "production" && singleProvider !== null;
    if (enforceProductionRevocation) {
      if (await isProviderRevokedInD1(database, singleProvider, nowIso)) {
        return null;
      }
    }

    const providerClause = singleProvider ? "AND f.primary_provider = ?" : "";
    const revocationClause = enforceProductionRevocation
      ? `AND NOT EXISTS (
          SELECT 1 FROM pipeline_leases
          WHERE lease_name = ? AND (expires_at IS NULL OR expires_at > ?)
        )`
      : "";

    const detailBindings: Array<string | number> = [competitionSlug, fixtureId];
    if (singleProvider) detailBindings.push(singleProvider);
    if (enforceProductionRevocation) {
      detailBindings.push(revocationLeaseName(singleProvider), nowIso);
    }

    const row = await database
      .prepare(`
        SELECT
          f.fixture_id, f.kickoff_at, f.status, f.round, f.primary_provider,
          c.competition_id AS competition_id,
          c.slug AS competition_slug,
          c.name AS competition_name,
          c.name_zh AS competition_name_zh,
          c.category AS competition_category,
          home.team_id AS home_team_id, home.canonical_key AS home_canonical_key,
          home.name AS home_name, home.name_zh AS home_name_zh, home.logo_url AS home_logo_url,
          away.team_id AS away_team_id, away.canonical_key AS away_canonical_key,
          away.name AS away_name, away.name_zh AS away_name_zh, away.logo_url AS away_logo_url
        FROM fixtures AS f
        JOIN competitions AS c ON c.competition_id = f.competition_id
        JOIN teams AS home ON home.team_id = f.home_team_id
        JOIN teams AS away ON away.team_id = f.away_team_id
        WHERE c.slug = ?
          AND c.enabled = 1
          AND f.fixture_id = ?
          ${providerClause}
          ${revocationClause}
        LIMIT 1
      `)
      .bind(...detailBindings)
      .first<OverviewFixtureRow>();

    if (!row) return null;

    const queryTeamUpcoming = async (teamId: string): Promise<OverviewFixtureRow[]> => {
      const bindings: Array<string | number> = [
        teamId,
        teamId,
        fixtureId,
        nowIso,
      ];
      if (singleProvider) bindings.push(singleProvider);
      if (enforceProductionRevocation) {
        bindings.push(revocationLeaseName(singleProvider), nowIso);
      }
      bindings.push(3);
      return (
        (
          await database
            .prepare(`
              SELECT
                f.fixture_id, f.kickoff_at, f.status, f.round, f.primary_provider,
                c.competition_id AS competition_id,
                c.slug AS competition_slug,
                c.name AS competition_name,
                c.name_zh AS competition_name_zh,
                c.category AS competition_category,
                home.team_id AS home_team_id, home.canonical_key AS home_canonical_key,
                home.name AS home_name, home.name_zh AS home_name_zh, home.logo_url AS home_logo_url,
                away.team_id AS away_team_id, away.canonical_key AS away_canonical_key,
                away.name AS away_name, away.name_zh AS away_name_zh, away.logo_url AS away_logo_url
              FROM fixtures AS f
              JOIN competitions AS c ON c.competition_id = f.competition_id
              JOIN teams AS home ON home.team_id = f.home_team_id
              JOIN teams AS away ON away.team_id = f.away_team_id
              WHERE c.enabled = 1
                AND (f.home_team_id = ? OR f.away_team_id = ?)
                AND f.fixture_id <> ?
                AND f.status IN ('scheduled','postponed','cancelled','suspended')
                AND f.kickoff_at >= ?
                ${providerClause}
                ${revocationClause}
              ORDER BY f.kickoff_at ASC, f.fixture_id ASC
              LIMIT ?
            `)
            .bind(...bindings)
            .all<OverviewFixtureRow>()
        ).results ?? []
      );
    };

    const [homeRows, awayRows, syncState] = await Promise.all([
      queryTeamUpcoming(row.home_team_id),
      queryTeamUpcoming(row.away_team_id),
      database
        .prepare(`
          SELECT state.last_succeeded_at AS last_succeeded_at,
                 state.last_data_received_at AS last_data_received_at
          FROM competitions AS c
          LEFT JOIN competition_sync_state AS state
            ON state.competition_id = c.competition_id
          WHERE c.slug = ?
          LIMIT 1
        `)
        .bind(competitionSlug)
        .first<{
          last_succeeded_at: string | null;
          last_data_received_at: string | null;
        }>(),
    ]);

    // Post-read Clause 9.1 re-verification
    if (
      enforceProductionRevocation &&
      !(await isProductionProviderStillAuthorized(database, singleProvider))
    ) {
      return null;
    }

    const crestAllowed = reads.footballDataCrestAllowed;
    const allProviders = new Set<FixtureProvider>([
      row.primary_provider,
      ...homeRows.map((r) => r.primary_provider),
      ...awayRows.map((r) => r.primary_provider),
    ]);
    const attribution = allProviders.has("football_data")
      ? FOOTBALL_DATA_ATTRIBUTION
      : null;

    return {
      fixture: mapOverviewRow(row, crestAllowed),
      homeUpcoming: homeRows.map((r) => mapOverviewRow(r, crestAllowed)),
      awayUpcoming: awayRows.map((r) => mapOverviewRow(r, crestAllowed)),
      lastSyncedAt: syncState?.last_succeeded_at ?? null,
      lastDataReceivedAt: syncState?.last_data_received_at ?? null,
      attribution,
      noStore: true,
    };
  } catch {
    return null;
  }
}


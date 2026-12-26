import "server-only";

import { deployedReads, getD1 } from "../../db";
import { COMPETITIONS, type CompetitionCategory } from "./catalog";
import { baseTeamKey } from "./normalize";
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
  home_name: string;
  home_name_zh: string | null;
  home_logo_url: string | null;
  away_team_id: string;
  away_name: string;
  away_name_zh: string | null;
  away_logo_url: string | null;
};

export type UpcomingFixtureResult = {
  fixtures: PublicFixture[];
  lastSyncedAt: string | null;
  lastDataReceivedAt: string | null;
  providers: FixtureProvider[];
  attribution: string | null;
  readState: MatchReadState;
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

async function isProviderRevokedInD1(
  database: D1Database,
  provider: FixtureProvider,
  nowIso: string,
): Promise<boolean> {
  const leaseName =
    provider === "football_data"
      ? "matches-grant-revoked:football-data"
      : "matches-grant-revoked:api-football";
  const row = await database.prepare(`
    SELECT 1 AS revoked
    FROM pipeline_leases
    WHERE lease_name = ?
      AND (expires_at IS NULL OR expires_at > ?)
    LIMIT 1
  `).bind(leaseName, nowIso).first<{ revoked: number }>();
  return row != null;
}

export async function listUpcomingFixtures(
  competitionSlug: string,
  limit = 100,
): Promise<UpcomingFixtureResult> {
  try {
    const reads = await deployedReads();
    if (reads && !reads.matches) {
      return {
        fixtures: [],
        lastSyncedAt: null,
        lastDataReceivedAt: null,
        providers: [],
        attribution: null,
        readState: "disabled",
        unavailable: true,
      };
    }
    if (reads && reads.allowedMatchProviders.length === 0) {
      return {
        fixtures: [],
        lastSyncedAt: null,
        lastDataReceivedAt: null,
        providers: [],
        attribution: null,
        readState: "disabled",
        unavailable: false,
      };
    }
    const database = await getD1();
    const now = new Date();
    const nowIso = now.toISOString();
    const singleProvider =
      reads && reads.allowedMatchProviders.length === 1
        ? reads.allowedMatchProviders[0]
        : null;
    if (reads?.stage === "production" && singleProvider) {
      if (await isProviderRevokedInD1(database, singleProvider, nowIso)) {
        return {
          fixtures: [],
          lastSyncedAt: null,
          lastDataReceivedAt: null,
          providers: [],
          attribution: null,
          readState: "disabled",
          unavailable: false,
        };
      }
    }
    const disruptionCutoff = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1_000,
    ).toISOString();
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
    const providerClause = singleProvider ? "AND f.primary_provider = ?" : "";
    const fixtureBindings: Array<string | number> = [
      competitionSlug,
      // Shared lower bound lets the existing composite index skip old rows.
      disruptionCutoff,
      nowIso,
    ];
    if (singleProvider) fixtureBindings.push(singleProvider);
    fixtureBindings.push(safeLimit);

    const rows = (await database.prepare(`
      SELECT
        f.fixture_id, f.kickoff_at, f.status, f.round, f.primary_provider,
        home.team_id AS home_team_id, home.name AS home_name,
        home.name_zh AS home_name_zh, home.logo_url AS home_logo_url,
        away.team_id AS away_team_id, away.name AS away_name,
        away.name_zh AS away_name_zh, away.logo_url AS away_logo_url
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

    return {
      fixtures: rows.map((row) => ({
        id: row.fixture_id,
        kickoffAt: row.kickoff_at,
        status: row.status,
        round: row.round,
        homeTeam: {
          id: row.home_team_id,
          name: row.home_name,
          nameZh: row.home_name_zh,
          logoUrl: projectPublicTeamLogoUrl(row.home_logo_url, row.primary_provider, crestAllowed),
        },
        awayTeam: {
          id: row.away_team_id,
          name: row.away_name,
          nameZh: row.away_name_zh,
          logoUrl: projectPublicTeamLogoUrl(row.away_logo_url, row.primary_provider, crestAllowed),
        },
      })),
      lastSyncedAt: syncState?.last_succeeded_at ?? null,
      lastDataReceivedAt: syncState?.last_data_received_at ?? null,
      providers,
      attribution,
      readState,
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
  unavailable: boolean;
};

const COMPETITION_BY_SLUG = new Map(
  COMPETITIONS.map((competition) => [competition.slug, competition]),
);

export async function listAllUpcomingFixtures(
  limit = 200,
): Promise<AllUpcomingFixturesResult> {
  try {
    const reads = await deployedReads();
    if (reads && !reads.matches) {
      return {
        fixtures: [],
        lastSyncedAt: null,
        lastDataReceivedAt: null,
        syncedCompetitionCount: 0,
        providers: [],
        attribution: null,
        readState: "disabled",
        unavailable: true,
      };
    }
    if (reads && reads.allowedMatchProviders.length === 0) {
      return {
        fixtures: [],
        lastSyncedAt: null,
        lastDataReceivedAt: null,
        syncedCompetitionCount: 0,
        providers: [],
        attribution: null,
        readState: "disabled",
        unavailable: false,
      };
    }
    const database = await getD1();
    const now = new Date();
    const nowIso = now.toISOString();
    const singleProvider =
      reads && reads.allowedMatchProviders.length === 1
        ? reads.allowedMatchProviders[0]
        : null;
    if (reads?.stage === "production" && singleProvider) {
      if (await isProviderRevokedInD1(database, singleProvider, nowIso)) {
        return {
          fixtures: [],
          lastSyncedAt: null,
          lastDataReceivedAt: null,
          syncedCompetitionCount: 0,
          providers: [],
          attribution: null,
          readState: "disabled",
          unavailable: false,
        };
      }
    }
    const disruptionCutoff = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1_000,
    ).toISOString();
    const safeLimit = Math.max(1, Math.min(300, Math.trunc(limit)));
    const providerClause = singleProvider ? "AND f.primary_provider = ?" : "";
    const overviewBindings: Array<string | number> = [disruptionCutoff, nowIso];
    if (singleProvider) overviewBindings.push(singleProvider);
    overviewBindings.push(safeLimit);

    const rows = (await database.prepare(`
      SELECT
        f.fixture_id, f.kickoff_at, f.status, f.round, f.primary_provider,
        c.competition_id AS competition_id,
        c.slug AS competition_slug,
        c.name AS competition_name,
        c.name_zh AS competition_name_zh,
        c.category AS competition_category,
        home.team_id AS home_team_id, home.name AS home_name,
        home.name_zh AS home_name_zh, home.logo_url AS home_logo_url,
        away.team_id AS away_team_id, away.name AS away_name,
        away.name_zh AS away_name_zh, away.logo_url AS away_logo_url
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
          nameZh: row.home_name_zh,
          logoUrl: projectPublicTeamLogoUrl(row.home_logo_url, row.primary_provider, crestAllowed),
        },
        awayTeam: {
          id: row.away_team_id,
          name: row.away_name,
          nameZh: row.away_name_zh,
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
    if (reads && !reads.matches) {
      return { teams: [], readState: "disabled", unavailable: true };
    }
    if (reads && reads.allowedMatchProviders.length === 0) {
      return { teams: [], readState: "disabled", unavailable: false };
    }
    const database = await getD1();
    const singleProvider =
      reads && reads.allowedMatchProviders.length === 1
        ? reads.allowedMatchProviders[0]
        : null;
    if (reads?.stage === "production" && singleProvider) {
      if (await isProviderRevokedInD1(database, singleProvider, new Date().toISOString())) {
        return { teams: [], readState: "disabled", unavailable: false };
      }
    }
    const safeLimit = Math.max(1, Math.min(400, Math.trunc(limit)));
    const whereProvider =
      singleProvider === "football_data"
        ? "WHERE football_data_id IS NOT NULL"
        : singleProvider === "api_football"
          ? "WHERE api_football_id IS NOT NULL"
          : "";
    const rows = (await database.prepare(`
      SELECT team_id, canonical_key, name, name_zh
      FROM teams
      ${whereProvider}
      ORDER BY CASE WHEN name_zh IS NOT NULL THEN 0 ELSE 1 END, name ASC
      LIMIT ?
    `).bind(safeLimit).all<{
      team_id: string;
      canonical_key: string;
      name: string;
      name_zh: string | null;
    }>()).results ?? [];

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
      const stats = fixtureStats.get(row.team_id);
      const existing = byBaseKey.get(key);
      if (!existing) {
        byBaseKey.set(key, {
          id: row.team_id,
          canonicalKey: key,
          name: row.name,
          nameZh: row.name_zh,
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
        if (!existing.nameZh && row.name_zh) existing.nameZh = row.name_zh;
      }
    }

    return { teams: [...byBaseKey.values()], readState: "ready", unavailable: false };
  } catch {
    return { teams: [], readState: "error", unavailable: true };
  }
}


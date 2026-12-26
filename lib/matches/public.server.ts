import "server-only";

import { deployedReads, getD1 } from "../../db";
import { COMPETITIONS, type CompetitionCategory } from "./catalog";
import { baseTeamKey } from "./normalize";
import type {
  PublicFixture,
  PublicOverviewFixture,
  PublicTeamSummary,
} from "./types";

type PublicFixtureRow = {
  fixture_id: string;
  kickoff_at: string;
  status: PublicFixture["status"];
  round: string | null;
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
  unavailable: boolean;
};

export async function listUpcomingFixtures(
  competitionSlug: string,
  limit = 100,
): Promise<UpcomingFixtureResult> {
  try {
    const reads = await deployedReads();
    if (reads && !reads.matches) throw new Error("matches_disabled");
    const database = await getD1();
    const now = new Date();
    const disruptionCutoff = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1_000,
    ).toISOString();
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = (await database.prepare(`
      SELECT
        f.fixture_id, f.kickoff_at, f.status, f.round,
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
      ORDER BY f.kickoff_at ASC, f.fixture_id ASC
      LIMIT ?
    `).bind(
      competitionSlug,
      // Shared lower bound lets the existing composite index skip old rows.
      disruptionCutoff,
      now.toISOString(),
      safeLimit,
    ).all<PublicFixtureRow>()).results ?? [];
    // Per-competition state lives in `competition_sync_state`. `lastSyncedAt`
    // is the last *full* success (including legitimate empty data), while
    // `lastDataReceivedAt` may be newer after a partial run. Neither borrows
    // another competition's timestamp, and the internal attempt status/error
    // summary never leaves the database.
    const syncState = await database.prepare(`
      SELECT state.last_succeeded_at AS last_succeeded_at,
        state.last_data_received_at AS last_data_received_at
      FROM competitions AS c
      LEFT JOIN competition_sync_state AS state
        ON state.competition_id = c.competition_id
      WHERE c.slug = ?
      LIMIT 1
    `).bind(competitionSlug).first<{
      last_succeeded_at: string | null;
      last_data_received_at: string | null;
    }>();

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
          logoUrl: row.home_logo_url,
        },
        awayTeam: {
          id: row.away_team_id,
          name: row.away_name,
          nameZh: row.away_name_zh,
          logoUrl: row.away_logo_url,
        },
      })),
      lastSyncedAt: syncState?.last_succeeded_at ?? null,
      lastDataReceivedAt: syncState?.last_data_received_at ?? null,
      unavailable: false,
    };
  } catch {
    return {
      fixtures: [],
      lastSyncedAt: null,
      lastDataReceivedAt: null,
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
    if (reads && !reads.matches) throw new Error("matches_disabled");
    const database = await getD1();
    const now = new Date();
    const disruptionCutoff = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1_000,
    ).toISOString();
    const safeLimit = Math.max(1, Math.min(300, Math.trunc(limit)));

    const rows = (await database.prepare(`
      SELECT
        f.fixture_id, f.kickoff_at, f.status, f.round,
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
      ORDER BY f.kickoff_at ASC, c.display_order ASC, f.fixture_id ASC
      LIMIT ?
    `).bind(
      disruptionCutoff,
      now.toISOString(),
      safeLimit,
    ).all<OverviewFixtureRow>()).results ?? [];

    const syncSummary = await database.prepare(`
      SELECT
        MAX(state.last_succeeded_at) AS last_succeeded_at,
        MAX(state.last_data_received_at) AS last_data_received_at,
        COUNT(state.last_succeeded_at) AS synced_count
      FROM competitions AS c
      LEFT JOIN competition_sync_state AS state
        ON state.competition_id = c.competition_id
      WHERE c.enabled = 1
    `).first<{
      last_succeeded_at: string | null;
      last_data_received_at: string | null;
      synced_count: number | null;
    }>();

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
          logoUrl: row.home_logo_url,
        },
        awayTeam: {
          id: row.away_team_id,
          name: row.away_name,
          nameZh: row.away_name_zh,
          logoUrl: row.away_logo_url,
        },
      };
    });

    return {
      fixtures,
      lastSyncedAt: syncSummary?.last_succeeded_at ?? null,
      lastDataReceivedAt: syncSummary?.last_data_received_at ?? null,
      syncedCompetitionCount: Number(syncSummary?.synced_count ?? 0),
      unavailable: false,
    };
  } catch {
    return {
      fixtures: [],
      lastSyncedAt: null,
      lastDataReceivedAt: null,
      syncedCompetitionCount: 0,
      unavailable: true,
    };
  }
}

export async function listSyncedTeams(
  upcomingFixtures?: readonly PublicOverviewFixture[],
  limit = 250,
): Promise<{ teams: PublicTeamSummary[]; unavailable: boolean }> {
  try {
    const reads = await deployedReads();
    if (reads && !reads.matches) throw new Error("matches_disabled");
    const database = await getD1();
    const safeLimit = Math.max(1, Math.min(400, Math.trunc(limit)));
    const rows = (await database.prepare(`
      SELECT team_id, canonical_key, name, name_zh
      FROM teams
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

    return { teams: [...byBaseKey.values()], unavailable: false };
  } catch {
    return { teams: [], unavailable: true };
  }
}


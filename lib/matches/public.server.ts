import "server-only";

import { getD1 } from "../../db";
import type { PublicFixture } from "./types";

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
  unavailable: boolean;
};

export async function listUpcomingFixtures(
  competitionSlug: string,
  limit = 100,
): Promise<UpcomingFixtureResult> {
  try {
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
        AND (
          f.kickoff_at >= ?
          OR (f.status IN ('postponed','cancelled','suspended') AND f.kickoff_at >= ?)
        )
      ORDER BY f.kickoff_at ASC, f.fixture_id ASC
      LIMIT ?
    `).bind(
      competitionSlug,
      now.toISOString(),
      disruptionCutoff,
      safeLimit,
    ).all<PublicFixtureRow>()).results ?? [];
    // Per-competition last sync needs storage the current schema does not have;
    // see docs/phase0/matches-per-competition-sync-proposal.md. Until that
    // migration lands this is the latest run-wide success, which can be newer
    // than this competition's own data, so D-08 remains open. Deriving it from
    // `fixtures.last_synced_at` would be wrong: legitimate empty data has no
    // fixture row, and a partial success would still move it.
    const lastSync = await database.prepare(`
      SELECT completed_at
      FROM fixture_sync_runs
      WHERE competitions_succeeded > 0
      ORDER BY completed_at DESC
      LIMIT 1
    `).first<{ completed_at: string }>();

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
      lastSyncedAt: lastSync?.completed_at ?? null,
      unavailable: false,
    };
  } catch {
    return { fixtures: [], lastSyncedAt: null, unavailable: true };
  }
}


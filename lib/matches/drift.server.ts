import "server-only";

import { getD1 } from "../../db";

/**
 * Phase 1A-6c — fixture drift detection.
 *
 * A guarded tail failure commits fixture chunks but never the run row, the
 * per-competition sync state or the settlement. The only reliable signal is a
 * fixture row whose `last_synced_at` is newer than the competition's last
 * `last_data_received_at` (or a competition with no state row at all).
 *
 * This module intentionally never uses `last_succeeded_at`: a legitimate
 * `partial` sync advances data and `last_data_received_at` while
 * `last_succeeded_at` stays at the previous full success (runbook §2.1). Using
 * `> last_succeeded_at` would misclassify every normal partial sync as a
 * partial write. Compare against `last_data_received_at` only.
 *
 * Read-only: SELECT queries only, no schema change and no backfill.
 */

export type FixtureDriftKind = "partial_write" | "partial_write_no_state";

export type FixtureDrift = {
  competitionId: string;
  newestFixtureAt: string;
  lastAttemptedAt: string | null;
  lastAttemptStatus: string | null;
  lastDataReceivedAt: string | null;
  lastSucceededAt: string | null;
  kind: FixtureDriftKind;
};

/**
 * The canonical drift query (runbook §2.2). `HAVING newest_fixture >
 * COALESCE(s.last_data_received_at, '')` is the whole rule: a missing state row
 * compares against '' so any fixture counts, and a normal partial sync has
 * newest_fixture <= last_data_received_at and is excluded.
 */
export const FIXTURE_DRIFT_SQL = `
  SELECT f.competition_id AS competitionId,
         MAX(f.last_synced_at) AS newestFixtureAt,
         s.last_attempted_at AS lastAttemptedAt,
         s.last_attempt_status AS lastAttemptStatus,
         s.last_data_received_at AS lastDataReceivedAt,
         s.last_succeeded_at AS lastSucceededAt
  FROM fixtures f
  LEFT JOIN competition_sync_state s
         ON s.competition_id = f.competition_id
  GROUP BY f.competition_id
  HAVING MAX(f.last_synced_at) > COALESCE(s.last_data_received_at, '')
  ORDER BY newestFixtureAt DESC, f.competition_id ASC
`;

type DriftRow = {
  competitionId: string;
  newestFixtureAt: string | null;
  lastAttemptedAt: string | null;
  lastAttemptStatus: string | null;
  lastDataReceivedAt: string | null;
  lastSucceededAt: string | null;
};

export function classifyFixtureDrift(row: DriftRow): FixtureDrift | null {
  if (!row.competitionId || !row.newestFixtureAt) return null;
  if (
    row.lastDataReceivedAt !== null &&
    row.newestFixtureAt <= row.lastDataReceivedAt
  ) {
    return null;
  }
  return {
    competitionId: row.competitionId,
    newestFixtureAt: row.newestFixtureAt,
    lastAttemptedAt: row.lastAttemptedAt,
    lastAttemptStatus: row.lastAttemptStatus,
    lastDataReceivedAt: row.lastDataReceivedAt,
    lastSucceededAt: row.lastSucceededAt,
    kind:
      row.lastDataReceivedAt === null
        ? "partial_write_no_state"
        : "partial_write",
  };
}

export async function detectFixtureDrift(options: {
  database?: D1Database;
} = {}): Promise<FixtureDrift[]> {
  const database = options.database ?? (await getD1());
  const rows =
    (await database.prepare(FIXTURE_DRIFT_SQL).all<DriftRow>()).results ?? [];
  const drift: FixtureDrift[] = [];
  for (const row of rows) {
    const classified = classifyFixtureDrift(row);
    if (classified) drift.push(classified);
  }
  return drift;
}

/**
 * Normal partial syncs (fixtures advanced with `last_data_received_at` while
 * `last_succeeded_at` lags). Used by diagnostics/runbook checks to prove that
 * a fixture timestamp newer than the last full success is not drift.
 */
export const NORMAL_PARTIAL_SQL = `
  SELECT f.competition_id AS competitionId,
         MAX(f.last_synced_at) AS newestFixtureAt,
         s.last_attempt_status AS lastAttemptStatus,
         s.last_data_received_at AS lastDataReceivedAt,
         s.last_succeeded_at AS lastSucceededAt
  FROM fixtures f
  JOIN competition_sync_state s
    ON s.competition_id = f.competition_id
  GROUP BY f.competition_id
  HAVING MAX(f.last_synced_at) <= s.last_data_received_at
     AND (s.last_succeeded_at IS NULL
          OR s.last_succeeded_at < s.last_data_received_at)
  ORDER BY f.competition_id ASC
`;

export type NormalPartialSync = {
  competitionId: string;
  newestFixtureAt: string;
  lastAttemptStatus: string | null;
  lastDataReceivedAt: string;
  lastSucceededAt: string | null;
};

export async function listNormalPartialSyncs(options: {
  database?: D1Database;
} = {}): Promise<NormalPartialSync[]> {
  const database = options.database ?? (await getD1());
  return (
    (await database.prepare(NORMAL_PARTIAL_SQL).all<NormalPartialSync>()).results ?? []
  );
}

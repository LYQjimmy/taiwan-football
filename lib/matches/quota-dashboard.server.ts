import "server-only";

import { getD1 } from "../../db";
import { QUOTA_LEASE_NAME } from "./quota.server";

/**
 * Phase 1A-6c — read-only quota dashboard snapshot.
 *
 * This module only runs SELECT queries. It cannot modify the ledger, release
 * a reservation, refund a unit, delete a row or write an audit note: what an
 * operator sees is exactly what the ledger and reservations already store.
 * Open reservations remain open until a legitimate settlement or the end of
 * their quota day (design §7.4 / runbook §5); they are surfaced as holds/
 * abandoned quota, never repaired here.
 */

export type QuotaDashboardProvider = {
  provider: string;
  quotaDay: string;
  enforcement: string;
  limitTotal: number | null;
  used: number;
  reserved: number;
  externalUpper: number;
  unusedReturned: number;
  committed: number;
  availableLedger: number | null;
  utilization: number | null;
  usedByPurpose: { schedule: number; retry: number; manual: number };
  reservedByPurpose: { schedule: number; retry: number; manual: number };
  providerUsed: number | null;
  providerLimitSeen: number | null;
  overcommitted: boolean;
  counterMismatch: boolean;
  observedAt: string | null;
  observationSource: string | null;
  updatedAt: string;
  openReservations: number;
  openRequested: number;
};

export type QuotaDashboardOpenReservation = {
  reservationId: string;
  provider: string;
  quotaDay: string;
  purpose: string;
  phase: string;
  requested: number;
  debited: boolean;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
};

export type QuotaDashboardAbandonedHold = {
  provider: string;
  quotaDay: string;
  reserved: number;
  openReservations: number;
  expiredOpenReservations: number;
  openRequested: number;
};

export type QuotaDashboard = {
  generatedAt: string;
  quotaDay: string;
  readonly: true;
  liveLease: { active: boolean; expiresAt: string | null };
  providers: QuotaDashboardProvider[];
  openReservations: QuotaDashboardOpenReservation[];
  abandonedHolds: QuotaDashboardAbandonedHold[];
};

type LedgerRow = {
  provider: string;
  quota_day: string;
  enforcement: string;
  limit_total: number | null;
  used: number;
  reserved: number;
  external_upper: number;
  unused_returned: number;
  used_schedule: number;
  used_retry: number;
  used_manual: number;
  reserved_schedule: number;
  reserved_retry: number;
  reserved_manual: number;
  provider_used: number | null;
  provider_limit_seen: number | null;
  observed_at: string | null;
  observation_source: string | null;
  overcommitted: number;
  counter_mismatch: number;
  updated_at: string;
};

type OpenReservationRow = {
  reservation_id: string;
  provider: string;
  quota_day: string;
  purpose: string;
  phase: string;
  requested: number;
  debited: number;
  created_at: string;
  expires_at: string;
};

export const QUOTA_DASHBOARD_LEDGER_SQL = `
  SELECT provider, quota_day, enforcement, limit_total, used, reserved,
         external_upper, unused_returned,
         used_schedule, used_retry, used_manual,
         reserved_schedule, reserved_retry, reserved_manual,
         provider_used, provider_limit_seen, observed_at, observation_source,
         overcommitted, counter_mismatch, updated_at
  FROM quota_ledger
  WHERE quota_day = ?
  ORDER BY provider ASC
`;

export const QUOTA_DASHBOARD_OPEN_RESERVATIONS_SQL = `
  SELECT reservation_id, provider, quota_day, purpose, phase, requested,
         debited, created_at, expires_at
  FROM quota_reservations
  WHERE state = 'reserved' AND quota_day = ?
  ORDER BY created_at ASC, reservation_id ASC
`;

export const QUOTA_DASHBOARD_LEASE_SQL = `
  SELECT expires_at
  FROM pipeline_leases
  WHERE lease_name = ? AND expires_at > ?
  LIMIT 1
`;

export async function getQuotaDashboard(options: {
  database?: D1Database;
  now?: Date;
  quotaDay?: string;
} = {}): Promise<QuotaDashboard> {
  const database = options.database ?? (await getD1());
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const quotaDay = options.quotaDay ?? nowIso.slice(0, 10);

  const ledgerRows =
    (await database
      .prepare(QUOTA_DASHBOARD_LEDGER_SQL)
      .bind(quotaDay)
      .all<LedgerRow>()).results ?? [];
  const reservationRows =
    (await database
      .prepare(QUOTA_DASHBOARD_OPEN_RESERVATIONS_SQL)
      .bind(quotaDay)
      .all<OpenReservationRow>()).results ?? [];
  const liveLease = await database
    .prepare(QUOTA_DASHBOARD_LEASE_SQL)
    .bind(QUOTA_LEASE_NAME, nowIso)
    .first<{ expires_at: string }>();

  const openByProvider = new Map<
    string,
    { count: number; requested: number; expired: number }
  >();
  const openReservations: QuotaDashboardOpenReservation[] = reservationRows.map(
    (row) => {
      const expiresMs = Date.parse(row.expires_at);
      const expired = Number.isNaN(expiresMs) ? true : expiresMs <= now.getTime();
      const bucket = openByProvider.get(row.provider) ?? {
        count: 0,
        requested: 0,
        expired: 0,
      };
      bucket.count += 1;
      bucket.requested += row.requested;
      if (expired) bucket.expired += 1;
      openByProvider.set(row.provider, bucket);
      return {
        reservationId: row.reservation_id,
        provider: row.provider,
        quotaDay: row.quota_day,
        purpose: row.purpose,
        phase: row.phase,
        requested: row.requested,
        debited: row.debited === 1,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        expired,
      };
    },
  );

  const providers: QuotaDashboardProvider[] = ledgerRows.map((row) => {
    const committed = row.used + row.reserved + row.external_upper;
    const open = openByProvider.get(row.provider) ?? {
      count: 0,
      requested: 0,
      expired: 0,
    };
    return {
      provider: row.provider,
      quotaDay: row.quota_day,
      enforcement: row.enforcement,
      limitTotal: row.limit_total,
      used: row.used,
      reserved: row.reserved,
      externalUpper: row.external_upper,
      unusedReturned: row.unused_returned,
      committed,
      availableLedger:
        row.limit_total === null
          ? null
          : row.limit_total - row.used - row.reserved - row.external_upper,
      utilization:
        row.limit_total && row.limit_total > 0
          ? committed / row.limit_total
          : null,
      usedByPurpose: {
        schedule: row.used_schedule,
        retry: row.used_retry,
        manual: row.used_manual,
      },
      reservedByPurpose: {
        schedule: row.reserved_schedule,
        retry: row.reserved_retry,
        manual: row.reserved_manual,
      },
      providerUsed: row.provider_used,
      providerLimitSeen: row.provider_limit_seen,
      overcommitted: row.overcommitted === 1,
      counterMismatch: row.counter_mismatch === 1,
      observedAt: row.observed_at,
      observationSource: row.observation_source,
      updatedAt: row.updated_at,
      openReservations: open.count,
      openRequested: open.requested,
    };
  });

  const abandonedHolds: QuotaDashboardAbandonedHold[] = providers
    .filter((provider) => provider.reserved > 0)
    .map((provider) => {
      const open = openByProvider.get(provider.provider) ?? {
        count: 0,
        requested: 0,
        expired: 0,
      };
      return {
        provider: provider.provider,
        quotaDay: provider.quotaDay,
        reserved: provider.reserved,
        openReservations: open.count,
        expiredOpenReservations: open.expired,
        openRequested: open.requested,
      };
    });

  return {
    generatedAt: nowIso,
    quotaDay,
    readonly: true,
    liveLease: liveLease
      ? { active: true, expiresAt: liveLease.expires_at }
      : { active: false, expiresAt: null },
    providers,
    openReservations,
    abandonedHolds,
  };
}

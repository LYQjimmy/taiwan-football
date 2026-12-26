// Phase 1A-6c — read-only quota dashboard.
//
// The dashboard must show the conservative committed total, the open holds and
// the abandoned-hold amount while issuing SELECT statements only. It never
// writes the ledger, refunds a reservation or releases a lease: reserved rows
// remain reserved and the ledger is byte-for-byte unchanged after a read.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  LEDGER_MIGRATIONS,
  startHarness,
  withDatabase,
} from "../support/harness.mjs";

let harness;
let quotaDashboard;

before(async () => {
  harness = await startHarness(["quotaDashboard"]);
  quotaDashboard = harness.modules.quotaDashboard;
});

after(async () => {
  await harness?.close();
});

const NOW = new Date("2026-08-17T12:00:00.000Z");

function seedLedger(sqlite, {
  provider,
  quotaDay,
  enforcement = "daily",
  limitTotal = 100,
  used = 0,
  reserved = 0,
  externalUpper = 0,
  unusedReturned = 0,
  usedSchedule = 0,
  usedRetry = 0,
  usedManual = 0,
  reservedSchedule = 0,
  reservedRetry = 0,
  reservedManual = 0,
  providerUsed = null,
  providerLimitSeen = null,
  overcommitted = 0,
  counterMismatch = 0,
}) {
  sqlite.prepare(`
    INSERT INTO quota_ledger (
      provider, quota_day, enforcement, limit_total, used, reserved,
      external_upper, unused_returned,
      used_schedule, used_retry, used_manual,
      reserved_schedule, reserved_retry, reserved_manual,
      provider_used, provider_limit_seen, observed_at, observation_source,
      overcommitted, counter_mismatch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    provider,
    quotaDay,
    enforcement,
    limitTotal,
    used,
    reserved,
    externalUpper,
    unusedReturned,
    usedSchedule,
    usedRetry,
    usedManual,
    reservedSchedule,
    reservedRetry,
    reservedManual,
    providerUsed,
    providerLimitSeen,
    providerUsed === null ? null : `${quotaDay}T11:00:00.000Z`,
    providerUsed === null ? null : "status",
    overcommitted,
    counterMismatch,
  );
}

function seedReservation(sqlite, {
  reservationId,
  provider = "api_football",
  quotaDay = "2026-08-17",
  purpose = "schedule",
  phase = "catalog",
  requested = 1,
  state = "reserved",
  debited = 1,
  createdAt,
  expiresAt,
  consumed = null,
  settledAt = null,
  runId = null,
  settlementDigest = null,
  ledgerAppliedAt = null,
  planDigest = null,
  planItems = null,
}) {
  sqlite.prepare(`
    INSERT INTO quota_reservations (
      reservation_id, provider, quota_day, purpose, phase, owner_token,
      lease_epoch, requested, request_digest, plan_digest, plan_items,
      settlement_digest, consumed, provider_remaining_after, state, debited,
      ledger_applied_at, run_id, created_at, expires_at, settled_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    reservationId,
    provider,
    quotaDay,
    purpose,
    phase,
    `owner-${reservationId}`,
    `epoch-${reservationId}`,
    requested,
    "digest-secret",
    planDigest,
    planItems,
    settlementDigest,
    consumed,
    state,
    debited,
    ledgerAppliedAt,
    runId,
    createdAt,
    expiresAt,
    settledAt,
  );
}

function seedStandardDay(sqlite) {
  seedLedger(sqlite, {
    provider: "api_football",
    quotaDay: "2026-08-17",
    limitTotal: 100,
    used: 20,
    reserved: 5,
    externalUpper: 2,
    unusedReturned: 4,
    usedSchedule: 15,
    usedRetry: 3,
    usedManual: 2,
    reservedSchedule: 4,
    reservedRetry: 1,
    reservedManual: 0,
    providerUsed: 27,
    providerLimitSeen: 100,
  });
  seedLedger(sqlite, {
    provider: "football_data",
    quotaDay: "2026-08-17",
    enforcement: "rate_only",
    limitTotal: null,
    used: 6,
  });
  seedLedger(sqlite, {
    provider: "api_football",
    quotaDay: "2026-08-16",
    limitTotal: 100,
    reserved: 9,
  });
  // Two open holds on the current day (one already past its lease expiry),
  // one settled row on the current day, and one open hold on the old day.
  seedReservation(sqlite, {
    reservationId: "qr_open_expired",
    requested: 1,
    createdAt: "2026-08-17T10:50:00.000Z",
    expiresAt: "2026-08-17T11:20:00.000Z",
  });
  seedReservation(sqlite, {
    reservationId: "qr_open_active",
    requested: 2,
    createdAt: "2026-08-17T11:00:00.000Z",
    expiresAt: "2026-08-17T12:20:00.000Z",
  });
  seedReservation(sqlite, {
    reservationId: "qr_settled",
    requested: 1,
    state: "settled",
    consumed: 1,
    createdAt: "2026-08-17T10:55:00.000Z",
    expiresAt: "2026-08-17T11:15:00.000Z",
    settledAt: "2026-08-17T11:05:00.000Z",
    runId: "run_settled_01",
    settlementDigest: "settlement-digest-secret",
    ledgerAppliedAt: "2026-08-17T11:05:00.000Z",
  });
  seedReservation(sqlite, {
    reservationId: "qr_old_day",
    quotaDay: "2026-08-16",
    requested: 9,
    createdAt: "2026-08-16T10:00:00.000Z",
    expiresAt: "2026-08-16T10:20:00.000Z",
  });
}

function tableSnapshot(sqlite) {
  const tables = [
    "quota_ledger",
    "quota_reservations",
    "pipeline_leases",
    "fixture_sync_runs",
  ];
  return Object.fromEntries(
    tables.map((table) => [
      table,
      sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all(),
    ]),
  );
}

test("DASH-01: dashboard reports conservative totals and open holds using SELECTs only", async () => {
  await withDatabase(async (database) => {
    const sqlite = database.sqlite;
    seedStandardDay(sqlite);

    const before = tableSnapshot(sqlite);
    const executed = [];
    const originalPrepare = database.d1.prepare;
    database.d1.prepare = (sql) => {
      executed.push(sql);
      return originalPrepare.call(database.d1, sql);
    };
    let snapshot;
    try {
      snapshot = await quotaDashboard.getQuotaDashboard({
        database: database.d1,
        now: NOW,
      });
    } finally {
      database.d1.prepare = originalPrepare;
    }

    assert.ok(executed.length >= 3, "ledger, reservations and lease are queried");
    assert.ok(
      executed.every((sql) => sql.trimStart().toUpperCase().startsWith("SELECT")),
      "the dashboard must issue SELECT statements only",
    );
    assert.deepEqual(
      tableSnapshot(sqlite),
      before,
      "reading the dashboard must not change or refund anything",
    );

    assert.equal(snapshot.generatedAt, "2026-08-17T12:00:00.000Z");
    assert.equal(snapshot.quotaDay, "2026-08-17");
    assert.equal(snapshot.readonly, true);
    assert.deepEqual(snapshot.liveLease, { active: false, expiresAt: null });

    assert.deepEqual(
      snapshot.providers.map((provider) => provider.provider),
      ["api_football", "football_data"],
    );
    const api = snapshot.providers[0];
    assert.deepEqual(
      {
        enforcement: api.enforcement,
        limitTotal: api.limitTotal,
        used: api.used,
        reserved: api.reserved,
        externalUpper: api.externalUpper,
        unusedReturned: api.unusedReturned,
        committed: api.committed,
        availableLedger: api.availableLedger,
        utilization: api.utilization,
        usedByPurpose: api.usedByPurpose,
        reservedByPurpose: api.reservedByPurpose,
        providerUsed: api.providerUsed,
        providerLimitSeen: api.providerLimitSeen,
        observedAt: api.observedAt,
        observationSource: api.observationSource,
        overcommitted: api.overcommitted,
        counterMismatch: api.counterMismatch,
        openReservations: api.openReservations,
        openRequested: api.openRequested,
      },
      {
        enforcement: "daily",
        limitTotal: 100,
        used: 20,
        reserved: 5,
        externalUpper: 2,
        unusedReturned: 4,
        committed: 27,
        availableLedger: 73,
        utilization: 0.27,
        usedByPurpose: { schedule: 15, retry: 3, manual: 2 },
        reservedByPurpose: { schedule: 4, retry: 1, manual: 0 },
        providerUsed: 27,
        providerLimitSeen: 100,
        observedAt: "2026-08-17T11:00:00.000Z",
        observationSource: "status",
        overcommitted: false,
        counterMismatch: false,
        openReservations: 2,
        openRequested: 3,
      },
    );
    const footballData = snapshot.providers[1];
    assert.equal(footballData.enforcement, "rate_only");
    assert.equal(footballData.limitTotal, null);
    assert.equal(footballData.availableLedger, null);
    assert.equal(footballData.utilization, null);
    assert.equal(footballData.committed, 6);
    assert.equal(footballData.openReservations, 0);

    assert.deepEqual(
      snapshot.openReservations.map((row) => ({
        reservationId: row.reservationId,
        requested: row.requested,
        debited: row.debited,
        expired: row.expired,
      })),
      [
        { reservationId: "qr_open_expired", requested: 1, debited: true, expired: true },
        { reservationId: "qr_open_active", requested: 2, debited: true, expired: false },
      ],
    );
    assert.deepEqual(snapshot.abandonedHolds, [
      {
        provider: "api_football",
        quotaDay: "2026-08-17",
        reserved: 5,
        openReservations: 2,
        expiredOpenReservations: 1,
        openRequested: 3,
      },
    ]);

    const serialized = JSON.stringify(snapshot);
    for (const secret of [
      "owner-qr_open_expired",
      "epoch-qr_open_expired",
      "digest-secret",
      "settlement-digest-secret",
    ]) {
      assert.equal(serialized.includes(secret), false, `must not expose ${secret}`);
    }
  }, LEDGER_MIGRATIONS);
});

test("DASH-02: a live lease is reported without clearing reserved holds, and expiry is read-only", async () => {
  await withDatabase(async (database) => {
    const sqlite = database.sqlite;
    seedStandardDay(sqlite);
    sqlite.prepare(`
      INSERT INTO pipeline_leases (lease_name, owner_token, expires_at, acquired_at)
      VALUES ('matches-sidecar-sync', 'owner-live-secret',
              '2026-08-17T12:20:00.000Z', '2026-08-17T12:00:00.000Z')
    `).run();

    const before = tableSnapshot(sqlite);
    const active = await quotaDashboard.getQuotaDashboard({
      database: database.d1,
      now: new Date("2026-08-17T12:10:00.000Z"),
    });
    assert.deepEqual(active.liveLease, {
      active: true,
      expiresAt: "2026-08-17T12:20:00.000Z",
    });
    // Even with a live lease the abandoned-style hold view stays visible as
    // stored; nothing is released or modified.
    assert.equal(active.abandonedHolds.length, 1);
    assert.equal(active.abandonedHolds[0].reserved, 5);
    assert.equal(JSON.stringify(active).includes("owner-live-secret"), false);
    assert.deepEqual(tableSnapshot(sqlite), before, "a live lease read changes nothing");

    // Past expiry: the lease is reported inactive; rows still untouched.
    const expired = await quotaDashboard.getQuotaDashboard({
      database: database.d1,
      now: new Date("2026-08-17T12:30:00.000Z"),
    });
    assert.deepEqual(expired.liveLease, { active: false, expiresAt: null });
    assert.equal(expired.abandonedHolds.length, 1);
    assert.equal(expired.providers[0].reserved, 5);
    assert.deepEqual(tableSnapshot(sqlite), before, "lease expiry is not a refund");

    // The selected quota day controls which ledger/open reservations are read.
    const oldDay = await quotaDashboard.getQuotaDashboard({
      database: database.d1,
      now: NOW,
      quotaDay: "2026-08-16",
    });
    assert.deepEqual(oldDay.providers.map((provider) => [provider.provider, provider.reserved]), [
      ["api_football", 9],
    ]);
    assert.deepEqual(oldDay.openReservations.map((row) => row.reservationId), [
      "qr_old_day",
    ]);
    assert.equal(oldDay.openReservations[0].expired, true);
  }, LEDGER_MIGRATIONS);
});

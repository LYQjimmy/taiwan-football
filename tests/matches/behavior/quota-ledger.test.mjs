// Phase 1A-6b-1 — quota ledger core (Mode A only).
//
// These checks exercise `lib/matches/quota.server.ts` against an isolated
// `node:sqlite` database with an explicit fake clock. They do not call any
// provider; the ledger never does. Cases that structurally require the
// sidecar/ingest pipeline (pacing, subrequest guard, plan construction,
// run/competition reporting) are asserted in quota-pipeline.test.mjs; the
// matrix at the bottom of this file confirms every Q case now has a test.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, before } from "node:test";
import {
  BASELINE_LEDGER_MIGRATIONS,
  LEDGER_MIGRATIONS,
  MIGRATIONS,
  ROOT,
  countRows,
  startHarness,
  withDatabase,
} from "../support/harness.mjs";

let harness;
let quota;

before(async () => {
  harness = await startHarness(["quota"]);
  quota = harness.modules.quota;
});

after(async () => {
  await harness?.close();
});

const DAY = "2026-09-20";
const NEXT_DAY = "2026-09-21";

function at(time) {
  return `2026-09-20T${time}:00.000Z`;
}

function nextDayAt(time) {
  return `2026-09-21T${time}:00.000Z`;
}

function policy(overrides = {}) {
  return quota.resolveQuotaPolicy({
    provider: "api_football",
    limitTotal: 100,
    caps: { schedule: 100, retry: 0, manual: 0 },
    ...overrides,
  });
}

function statusObservation(used, limit = 100, observedAt = at("00:00")) {
  return { used, limit, observedAt, source: "status" };
}

async function claim(database, overrides = {}) {
  return quota.claimQuota({
    provider: "api_football",
    purpose: "schedule",
    phase: "catalog",
    ownerToken: "owner-a",
    quotaDay: DAY,
    requested: 1,
    policy: policy(),
    now: at("00:01"),
    database: database.d1,
    ...overrides,
  });
}

function planOf(count) {
  return Array.from({ length: count }, (_, index) => ({
    leagueId: index + 1,
    season: 2026,
  }));
}

// One run spends its catalog call (phase A) plus its fixture plan (phase B), so
// every fixtures claim carries one extra reserved unit.
const CATALOG_UNITS = 1;

/**
 * Phase A: exactly one unit for the `/leagues` call. R-02 refuses a fixtures
 * claim that has no open catalog envelope for the same owner, epoch, day and
 * purpose, so a fixtures claim always starts here.
 */
async function catalogClaim(database, overrides = {}) {
  return claim(database, { ...overrides, phase: "catalog", requested: 1 });
}

async function fixturesClaim(database, overrides = {}) {
  const count = overrides.count ?? 3;
  const items = overrides.planItems ?? planOf(count);
  const quotaDay = overrides.quotaDay ?? DAY;
  const planDigest = await quota.derivePlanDigest("api_football", quotaDay, items);
  const {
    count: _ignored,
    planItems: _planItems,
    planDigest: _planDigest,
    reservationId,
    ...rest
  } = overrides;
  // Phase A uses the same owner, purpose, day, policy and clock, so an earlier
  // explicit catalog claim is replayed rather than debited twice. An explicit
  // `reservationId` belongs to phase B only: it is the id under test.
  await catalogClaim(database, rest);
  const fixtures = await claim(database, {
    phase: "fixtures",
    ownerToken: "owner-a",
    quotaDay,
    ...rest,
    ...(reservationId === undefined ? {} : { reservationId }),
    requested: items.length,
    planItems: items,
    planDigest,
  });
  return fixtures;
}

async function settle(database, envelopes, overrides = {}) {
  database.d1.clock = () => new Date(overrides.now ?? at("00:05"));
  return quota.settleQuota({
    runId: "run-1",
    payloadDigest: "digest-1",
    envelopes,
    database: database.d1,
    now: at("00:05"),
    ...overrides,
  });
}

function envelope(grant, extra = {}) {
  return {
    reservationId: grant.reservationId,
    ownerToken: grant.ownerToken,
    quotaDay: grant.quotaDay,
    consumed: 1,
    ...extra,
  };
}

function ledger(database, quotaDay = DAY) {
  return database.sqlite
    .prepare("SELECT * FROM quota_ledger WHERE provider = ? AND quota_day = ?")
    .get("api_football", quotaDay);
}

function reservation(database, reservationId) {
  return database.sqlite
    .prepare("SELECT * FROM quota_reservations WHERE reservation_id = ?")
    .get(reservationId);
}

function lease(database) {
  return database.sqlite
    .prepare("SELECT * FROM pipeline_leases WHERE lease_name = ?")
    .get(quota.QUOTA_LEASE_NAME);
}

async function observe(database, observation, quotaDay = DAY) {
  return quota.recordQuotaObservation({
    provider: "api_football",
    quotaDay,
    observation,
    policy: policy(),
    database: database.d1,
    now: observation.observedAt,
  });
}

async function fixturesEnvelope(grant, items, consumed, extra = {}) {
  return {
    reservationId: grant.reservationId,
    ownerToken: grant.ownerToken,
    quotaDay: grant.quotaDay,
    consumed,
    planDigest: await quota.derivePlanDigest("api_football", grant.quotaDay, items),
    reportedItems: items.slice(0, consumed),
    ...extra,
  };
}

/* -------------------------------------------------------------------------- */
/* Claim, idempotency, ownership (Q-01..Q-12)                                 */
/* -------------------------------------------------------------------------- */

test("Q-01: claim 20 with exactly 20 left after the catalog unit is granted", () =>
  withDatabase(async (database) => {
    // 21 available: 1 unit for phase A (the catalog call) + exactly 20 for B.
    await observe(database, statusObservation(79));

    const result = await fixturesClaim(database, { count: 20 });

    assert.equal(result.granted, true);
    assert.equal(result.created, true);
    assert.equal(result.replayed, false);
    assert.equal(ledger(database).reserved, 20 + CATALOG_UNITS);
    assert.equal(ledger(database).used, 0);
  }, LEDGER_MIGRATIONS));

test("Q-02: claim 21 with 20 left after the catalog unit is denied and debits nothing", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(79));

    const result = await fixturesClaim(database, { count: 21 });

    assert.equal(result.granted, false);
    assert.equal(result.reason, "quota_denied");
    // The catalog unit stays reserved; the refused fixtures envelope is never
    // persisted and never debited.
    assert.equal(ledger(database).reserved, CATALOG_UNITS);
    assert.equal(ledger(database).used, 0);
    assert.equal(countRows(database.sqlite, "quota_reservations"), 1);
    assert.equal(reservation(database, result.reservationId), undefined);
  }, LEDGER_MIGRATIONS));

test("Q-03: two claims of 20 against 30 available grant exactly one", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(70));

    const first = await fixturesClaim(database, { count: 20, ownerToken: "owner-a" });
    // B cannot even reach phase A while A holds the lease; it waits for the
    // lease to lapse (00:21) and then competes for the same 30 units.
    const second = await fixturesClaim(database, {
      count: 20,
      ownerToken: "owner-b",
      now: at("00:30"),
    });

    assert.deepEqual(
      [first.granted, second.granted].sort(),
      [false, true],
    );
    assert.equal(second.reason, "quota_denied");
    // A holds 21 units (catalog + fixtures); B's catalog unit is open too.
    assert.equal(ledger(database).reserved, 20 + 2 * CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-04: replaying the same claim grants once and debits once", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(89));

    const first = await fixturesClaim(database, { count: 10 });
    const replay = await fixturesClaim(database, { count: 10 });

    assert.equal(first.granted, true);
    assert.equal(first.created, true);
    assert.equal(replay.granted, true);
    assert.equal(replay.replayed, true);
    assert.equal(replay.reservationId, first.reservationId);
    assert.equal(ledger(database).reserved, 10 + CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-05: same id with a different requested is a conflict and debits nothing", () =>
  withDatabase(async (database) => {
    const first = await fixturesClaim(database, { count: 5 });
    const conflict = await fixturesClaim(database, {
      count: 6,
      reservationId: first.reservationId,
    });

    assert.equal(conflict.granted, false);
    assert.equal(conflict.reason, "reservation_conflict");
    assert.equal(conflict.status, 409);
    assert.equal(ledger(database).reserved, 5 + CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-06: same id with a different purpose is a conflict, and a wrong day is a boundary stop", () =>
  withDatabase(async (database) => {
    const first = await fixturesClaim(database, { count: 5 });

    // One run has one purpose and one envelope per phase, so a second run's
    // fixtures envelope cannot reuse this id under another purpose.
    const wrongPurpose = await claim(database, {
      phase: "fixtures",
      purpose: "retry",
      policy: policy({ caps: { schedule: 0, retry: 100, manual: 0 } }),
      requested: 5,
      planItems: planOf(5),
      planDigest: await quota.derivePlanDigest("api_football", DAY, planOf(5)),
      reservationId: first.reservationId,
    });
    assert.equal(wrongPurpose.granted, false);
    assert.equal(wrongPurpose.status, 409);
    assert.equal(wrongPurpose.reason, "reservation_conflict");

    // R-01: a claim may only mint a reservation for the current UTC day, so a
    // past/future day never reaches the id comparison. The day-mismatch case
    // for an existing reservation is covered at settlement (Q-17).
    const wrongDay = await fixturesClaim(database, {
      count: 5,
      quotaDay: NEXT_DAY,
      reservationId: first.reservationId,
    });
    assert.equal(wrongDay.granted, false);
    assert.equal(wrongDay.reason, "quota_day_boundary");
    assert.equal(wrongDay.status, 200);

    // A different provider is rejected earlier by the fail-closed policy
    // check rather than being allowed to reach the reservation row.
    const wrongProvider = await claim(database, {
      provider: "football_data",
      requested: 5,
      reservationId: first.reservationId,
      policy: quota.resolveQuotaPolicy({ provider: "football_data" }),
    });
    assert.equal(wrongProvider.granted, false);
    assert.equal(wrongProvider.reason, "quota_not_applicable");

    assert.equal(ledger(database).reserved, 5 + CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-07: same id with a different owner is a conflict and cannot settle", () =>
  withDatabase(async (database) => {
    const first = await fixturesClaim(database, { count: 5 });
    const conflict = await fixturesClaim(database, {
      count: 5,
      ownerToken: "owner-b",
      reservationId: first.reservationId,
    });

    assert.equal(conflict.granted, false);
    assert.equal(conflict.reason, "reservation_conflict");
    assert.equal(ledger(database).reserved, 5 + CATALOG_UNITS);

    const wrongOwner = await settle(database, [
      { reservationId: first.reservationId, ownerToken: "owner-b", quotaDay: DAY, consumed: 5 },
    ]);
    assert.equal(wrongOwner.ok, false);
    assert.equal(wrongOwner.code, "lease_lost");
    assert.equal(reservation(database, first.reservationId).state, "reserved");
  }, LEDGER_MIGRATIONS));

test("Q-08: retry after a lost response returns the original grant", () =>
  withDatabase(async (database) => {
    const first = await fixturesClaim(database, { count: 5 });
    const retry = await fixturesClaim(database, { count: 5 });

    assert.equal(retry.granted, true);
    assert.equal(retry.replayed, true);
    assert.equal(retry.leaseEpoch, first.leaseEpoch);
    assert.equal(ledger(database).reserved, 5 + CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-09: a new id is a separate envelope, not a second debit of the same one", () =>
  withDatabase(async (database) => {
    const first = await fixturesClaim(database, { count: 5 });
    assert.equal(first.granted, true);

    // The design's caller rule is "never mint a new id on retry". If a caller
    // ignores it and keeps the same owner, the unique (owner, phase) envelope
    // is refused rather than debited twice.
    const sameOwner = await fixturesClaim(database, { count: 5, reservationId: "qr_manual_retry" });
    assert.equal(sameOwner.granted, false);
    assert.equal(sameOwner.reason, "reservation_conflict");
    assert.equal(ledger(database).reserved, 5 + CATALOG_UNITS);

    // A genuinely separate run instance gets its own owner token after the
    // lost run's lease has lapsed, and its new id is granted while budget
    // allows. The old envelope stays reserved (R-08).
    const separateRun = await fixturesClaim(database, {
      count: 5,
      ownerToken: "owner-c",
      reservationId: "qr_manual_retry",
      now: at("00:30"),
    });
    assert.equal(separateRun.granted, true);
    assert.equal(ledger(database).reserved, 10 + 2 * CATALOG_UNITS);
    assert.equal(reservation(database, first.reservationId).state, "reserved");
  }, LEDGER_MIGRATIONS));

test("Q-10: a denied claim is re-evaluated after budget frees up", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(95, 100, at("00:00")));
    const denied = await fixturesClaim(database, { count: 10 });
    assert.equal(denied.reason, "quota_denied");

    // The budget must free up through a legitimate change: a higher limit on a
    // newer observation. A same-day counter regression is refused (R-04).
    await observe(database, statusObservation(95, 150, at("00:02")));
    const granted = await fixturesClaim(database, { count: 10 });
    assert.equal(granted.granted, true);
  }, LEDGER_MIGRATIONS));

test("Q-11: a claim while another owner holds the lease is sync_in_progress", () =>
  withDatabase(async (database) => {
    const first = await claim(database, { ownerToken: "owner-a" });
    assert.equal(first.granted, true);

    const blocked = await claim(database, { ownerToken: "owner-b" });
    assert.equal(blocked.granted, false);
    assert.equal(blocked.reason, "sync_in_progress");
    assert.equal(ledger(database).reserved, 1);
  }, LEDGER_MIGRATIONS));

test("Q-12: a denied catalog claim releases the lease it took", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(100));

    const denied = await claim(database);

    assert.equal(denied.reason, "quota_denied");
    assert.equal(lease(database), undefined);
    assert.equal(ledger(database).reserved, 0);
  }, LEDGER_MIGRATIONS));

test("Q-12/R-07: a denied fixtures claim keeps the lease for claim A", () =>
  withDatabase(async (database) => {
    const capPolicy = policy({ caps: { schedule: 1, retry: 0, manual: 0 } });
    await claim(database, { policy: capPolicy });

    const denied = await fixturesClaim(database, { count: 2, policy: capPolicy });

    assert.equal(denied.reason, "cap_exceeded");
    assert.notEqual(lease(database), undefined);
  }, LEDGER_MIGRATIONS));

/* -------------------------------------------------------------------------- */
/* Settlement and the no-release rule (Q-13..Q-23)                            */
/* -------------------------------------------------------------------------- */

test("Q-13: settling with consumed < requested returns the unused units", () =>
  withDatabase(async (database) => {
    const items = planOf(3);
    const grant = await fixturesClaim(database, { count: 3 });
    assert.equal(grant.granted, true);

    const result = await settle(database, [
      await fixturesEnvelope(grant, items, 1),
    ]);

    assert.equal(result.ok, true);
    const row = ledger(database);
    assert.equal(row.used, 1);
    // Only the fixtures envelope is settled here; the catalog unit stays open.
    assert.equal(row.reserved, CATALOG_UNITS);
    assert.equal(row.unused_returned, 2);
  }, LEDGER_MIGRATIONS));

test("Q-14: settling twice with the same payload under a live lease is a no-op", () =>
  withDatabase(async (database) => {
    const catalog = await claim(database);
    const items = planOf(2);
    const fixtures = await fixturesClaim(database, { count: 2 });
    assert.equal(catalog.granted, true);
    assert.equal(fixtures.granted, true);

    const payload = { payloadDigest: "digest-catalog" };
    const first = await settle(database, [envelope(catalog)], payload);
    const second = await settle(database, [envelope(catalog)], payload);

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(second.results[0].replayed, true);
    assert.equal(ledger(database).used, 1);
  }, LEDGER_MIGRATIONS));

test("Q-15: settling with consumed > requested applies nothing", () =>
  withDatabase(async (database) => {
    const items = planOf(2);
    const grant = await fixturesClaim(database, { count: 2 });

    const result = await settle(database, [
      await fixturesEnvelope(grant, items, 3),
    ]);

    assert.equal(result.ok, false);
    assert.equal(result.code, "consumed_mismatch");
    assert.equal(ledger(database).used, 0);
    assert.equal(ledger(database).reserved, 2 + CATALOG_UNITS);
    assert.equal(reservation(database, grant.reservationId).state, "reserved");
  }, LEDGER_MIGRATIONS));

test("Q-16: a different owner token cannot settle", () =>
  withDatabase(async (database) => {
    const grant = await fixturesClaim(database, { count: 2 });
    const result = await settle(database, [
      { ...(await fixturesEnvelope(grant, planOf(2), 2)), ownerToken: "owner-b" },
    ]);

    assert.equal(result.ok, false);
    assert.equal(result.code, "lease_lost");
    assert.equal(ledger(database).reserved, 2 + CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-17: a payload day that differs from the reservation day is rejected", () =>
  withDatabase(async (database) => {
    const grant = await fixturesClaim(database, { count: 2 });
    const entry = await fixturesEnvelope(grant, planOf(2), 2);

    const result = await settle(database, [
      { ...entry, quotaDay: NEXT_DAY },
    ]);

    assert.equal(result.ok, false);
    assert.equal(result.code, "day_mismatch");
    assert.equal(ledger(database).used, 0);
    assert.equal(ledger(database).reserved, 2 + CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-18: a settlement that never arrives stays reserved on its own day", () =>
  withDatabase(async (database) => {
    const grant = await fixturesClaim(database, { count: 3 });
    assert.equal(grant.granted, true);

    await observe(database, statusObservation(3, 100, nextDayAt("00:01")), NEXT_DAY);

    assert.equal(ledger(database).reserved, 3 + CATALOG_UNITS);
    assert.equal(ledger(database).used, 0);
    const next = ledger(database, NEXT_DAY);
    assert.equal(next.reserved, 0);
    assert.equal(next.used, 0);
  }, LEDGER_MIGRATIONS));

test("Q-19: lease expiry never releases reserved units (R-08)", () =>
  withDatabase(async (database) => {
    await fixturesClaim(database, { count: 5 });
    await observe(database, statusObservation(0, 100, at("00:30")));

    assert.equal(ledger(database).reserved, 5 + CATALOG_UNITS);
    assert.equal(ledger(database).used, 0);
  }, LEDGER_MIGRATIONS));

test("Q-20: an interrupted owner's envelope is unsettleable after takeover", () =>
  withDatabase(async (database) => {
    const old = await fixturesClaim(database, { count: 5, ownerToken: "owner-a" });
    const replacement = await fixturesClaim(database, {
      count: 5,
      ownerToken: "owner-b",
      now: at("00:30"),
    });
    assert.equal(old.granted, true);
    assert.equal(replacement.granted, true);

    const late = await settle(
      database,
      [await fixturesEnvelope(old, planOf(5), 5)],
      { now: at("00:31") },
    );

    assert.equal(late.ok, false);
    assert.equal(late.code, "lease_lost");
    const row = reservation(database, old.reservationId);
    assert.equal(row.state, "reserved");
    assert.equal(row.lease_epoch, old.leaseEpoch);
    assert.equal(ledger(database).reserved, 10 + 2 * CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-21: midnight does not transfer an open reservation to the next day", () =>
  withDatabase(async (database) => {
    await fixturesClaim(database, { count: 4 });
    await observe(database, statusObservation(0, 100, nextDayAt("00:00")), NEXT_DAY);

    assert.equal(ledger(database).reserved, 4 + CATALOG_UNITS);
    const next = ledger(database, NEXT_DAY);
    assert.equal(next.reserved, 0);
    assert.equal(next.used, 0);
  }, LEDGER_MIGRATIONS));

test("Q-22: reconciliation is idempotent and never credits reserved units", () =>
  withDatabase(async (database) => {
    await claim(database);

    const first = await observe(database, statusObservation(10, 100, at("00:02")));
    const repeat = await observe(database, statusObservation(10, 100, at("00:02")));
    const newer = await observe(database, statusObservation(11, 100, at("00:03")));

    assert.equal(first.applied, true);
    assert.equal(repeat.applied, false);
    assert.equal(newer.applied, true);
    assert.equal(ledger(database).reserved, 1);
    assert.equal(ledger(database).used, 0);
    assert.equal(ledger(database).external_upper, 11);
  }, LEDGER_MIGRATIONS));

test("Q-23: purpose counters reconcile after settlement", () =>
  withDatabase(async (database) => {
    // Run A: schedule. Settled under its own live lease.
    const catalog = await claim(database);
    const catalogSettled = await settle(database, [envelope(catalog)]);
    assert.equal(catalogSettled.ok, true);

    // Run B: retry. A different owner token (a new run instance) takes the
    // lease over after A released it, and settles its own pair.
    const retryPolicy = policy({
      limitTotal: 200,
      caps: { schedule: 100, retry: 100, manual: 0 },
    });
    const retryItems = planOf(2);
    const retryCatalog = await claim(database, {
      purpose: "retry",
      policy: retryPolicy,
      ownerToken: "owner-b",
      now: at("00:30"),
    });
    assert.equal(retryCatalog.granted, true);
    const retry = await fixturesClaim(database, {
      count: 2,
      purpose: "retry",
      policy: retryPolicy,
      ownerToken: "owner-b",
      now: at("00:30"),
    });
    assert.equal(retry.granted, true);

    const result = await settle(
      database,
      [envelope(retryCatalog), await fixturesEnvelope(retry, retryItems, 2)],
      { runId: "run-2", payloadDigest: "digest-2", now: at("00:35") },
    );

    assert.equal(result.ok, true);
    const row = ledger(database);
    assert.equal(row.used, 4);
    assert.equal(row.used_schedule, 1);
    assert.equal(row.used_retry, 3);
    assert.equal(row.used_manual, 0);
    assert.equal(row.reserved, 0);
    assert.equal(row.reserved_schedule, 0);
    assert.equal(row.reserved_retry, 0);
    assert.equal(row.reserved_manual, 0);
    assert.equal(
      row.used_schedule + row.used_retry + row.used_manual,
      row.used,
    );
    assert.equal(
      row.reserved_schedule + row.reserved_retry + row.reserved_manual,
      row.reserved,
    );
    assert.equal(row.counter_mismatch, 0);
  }, LEDGER_MIGRATIONS));

/* -------------------------------------------------------------------------- */
/* Reconciliation and limit changes (Q-24..Q-34)                              */
/* -------------------------------------------------------------------------- */

test("Q-24/Q-55: /status requests.current is used, not remaining", () =>
  withDatabase(async (database) => {
    const observation = quota.observationFromStatus(
      { requests: { current: 12, limit_day: 100 } },
      at("00:01"),
    );
    assert.equal(observation.used, 12);
    assert.equal(observation.limit, 100);

    await observe(database, observation);
    const view = await quota.readQuotaLedger({
      provider: "api_football",
      quotaDay: DAY,
      database: database.d1,
    });

    assert.equal(view.providerUsed, 12);
    assert.equal(view.providerLimitSeen, 100);
    assert.equal(view.providerRemaining, 88);
    assert.equal(view.available, 88);
    assert.equal(ledger(database).used, 0);
  }, LEDGER_MIGRATIONS));

test("Q-25/Q-56: daily headers are remaining, so used is limit - remaining", () =>
  withDatabase(async (database) => {
    const observation = quota.observationFromDailyHeaders(
      {
        "x-ratelimit-requests-remaining": "40",
        "x-ratelimit-requests-limit": "100",
      },
      at("00:01"),
    );
    assert.equal(observation.used, 60);
    assert.equal(observation.limit, 100);

    await observe(database, observation);
    assert.equal(ledger(database).provider_used, 60);
    assert.equal(ledger(database).external_upper, 60);
  }, LEDGER_MIGRATIONS));

test("Q-26: a provider surplus becomes external_upper and blocks claims", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(100));

    const denied = await claim(database);
    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "quota_denied");
    assert.equal(ledger(database).external_upper, 100);
    assert.equal(ledger(database).reserved, 0);
  }, LEDGER_MIGRATIONS));

test("Q-27: a provider count below our used never rewinds used", () =>
  withDatabase(async (database) => {
    const items = planOf(5);
    const grant = await fixturesClaim(database, { count: 5 });
    await settle(database, [await fixturesEnvelope(grant, items, 5)]);
    assert.equal(ledger(database).used, 5);

    await observe(database, statusObservation(3, 100, at("00:10")));

    assert.equal(ledger(database).used, 5);
    assert.equal(ledger(database).external_upper, 0);
  }, LEDGER_MIGRATIONS));

test("Q-28: the effective availability is the minimum of ledger and provider", () => {
  const view = quota.toQuotaLedgerView({
    provider: "api_football",
    quota_day: DAY,
    enforcement: "daily",
    limit_total: 100,
    used: 0,
    reserved: 0,
    external_upper: 75,
    unused_returned: 0,
    used_schedule: 0,
    used_retry: 0,
    used_manual: 0,
    reserved_schedule: 0,
    reserved_retry: 0,
    reserved_manual: 0,
    provider_used: 90,
    provider_limit_seen: 100,
    observed_at: at("00:01"),
    observation_source: "status",
    overcommitted: 0,
    counter_mismatch: 0,
    updated_at: at("00:01"),
  });

  assert.equal(view.availableLedger, 25);
  assert.equal(view.availableProvider, 10);
  assert.equal(view.available, 10);
});

test("Q-29: a limit drop overcommits but never cancels a live reservation", () =>
  withDatabase(async (database) => {
    const live = await fixturesClaim(database, { count: 60 });
    assert.equal(ledger(database).reserved, 60 + CATALOG_UNITS);

    await observe(database, statusObservation(60, 80, at("00:02")));
    assert.equal(ledger(database).limit_total, 80);
    assert.equal(ledger(database).overcommitted, 1);
    assert.equal(ledger(database).reserved, 60 + CATALOG_UNITS);

    // A different run (its own owner token, after A's lease lapsed) cannot
    // claim while the day is overcommitted.
    const denied = await claim(database, {
      ownerToken: "owner-b",
      now: at("00:30"),
    });
    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "limit_reduced");
    assert.equal(reservation(database, live.reservationId).state, "reserved");
    assert.equal(ledger(database).reserved, 60 + CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-30: a limit rise re-opens capacity without rewriting history", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(90));
    const first = await claim(database);
    assert.equal(first.granted, true);

    await observe(database, statusObservation(90, 150, at("00:02")));
    assert.equal(ledger(database).overcommitted, 0);

    const second = await fixturesClaim(database, { count: 10 });
    assert.equal(second.granted, true);
    assert.equal(ledger(database).used, 0);
  }, LEDGER_MIGRATIONS));

test("Q-31: a UTC day rollover starts a clean row and leaves the old day", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(50));
    await fixturesClaim(database, { count: 5 });
    await observe(database, statusObservation(1, 100, nextDayAt("00:01")), NEXT_DAY);

    assert.equal(ledger(database).reserved, 5 + CATALOG_UNITS);
    assert.equal(ledger(database).external_upper, 50);
    const next = ledger(database, NEXT_DAY);
    assert.equal(next.reserved, 0);
    assert.equal(next.external_upper, 1);
  }, LEDGER_MIGRATIONS));

test("Q-32/Q-72: a stale observation changes no field, including overcommitted", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(40, 100, at("00:01")));
    await fixturesClaim(database, { count: 30 });
    // A newer sample with a lower limit overcommits the day; it is a valid
    // observation because the provider count itself did not regress.
    await observe(database, statusObservation(70, 90, at("00:05")));
    assert.equal(ledger(database).overcommitted, 1);

    const stale = await observe(database, statusObservation(10, 100, at("00:02")));

    assert.equal(stale.applied, false);
    const row = ledger(database);
    assert.equal(row.limit_total, 90);
    assert.equal(row.provider_used, 70);
    assert.equal(row.external_upper, 70);
    assert.equal(row.overcommitted, 1);
  }, LEDGER_MIGRATIONS));

test("Q-33: an observation attributed to another UTC day is rejected", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(2, 100, nextDayAt("00:01")), NEXT_DAY);

    // A sample taken on the 21st cannot be booked against the 20th: a wrong-day
    // attribution would let a fresh counter re-open yesterday's capacity.
    await assert.rejects(
      () => observe(database, statusObservation(20, 100, nextDayAt("00:02")), DAY),
      (error) => error.code === "day_mismatch",
    );

    assert.equal(ledger(database), undefined);
    assert.equal(ledger(database, NEXT_DAY).external_upper, 2);

    const granted = await claim(database, { quotaDay: NEXT_DAY, now: nextDayAt("00:03") });
    assert.equal(granted.granted, true);
  }, LEDGER_MIGRATIONS));

test("Q-34: counter_mismatch blocks claims", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(0));
    database.sqlite
      .prepare("UPDATE quota_ledger SET counter_mismatch = 1 WHERE provider = ? AND quota_day = ?")
      .run("api_football", DAY);

    const denied = await claim(database);
    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "quota_counter_mismatch");
    assert.equal(countRows(database.sqlite, "quota_reservations"), 0);
  }, LEDGER_MIGRATIONS));

/* -------------------------------------------------------------------------- */
/* Ordering, bootstrap, budget (Q-35, Q-40, Q-41, Q-46, Q-51..Q-54)           */
/* -------------------------------------------------------------------------- */

test("Q-35: the first claim of the day creates the ledger row and grants", () =>
  withDatabase(async (database) => {
    assert.equal(ledger(database), undefined);

    const result = await claim(database);

    assert.equal(result.granted, true);
    const row = ledger(database);
    assert.equal(row.limit_total, 100);
    assert.equal(row.used, 0);
    assert.equal(row.reserved, 1);
    assert.equal(row.observation_source, "config");
  }, LEDGER_MIGRATIONS));

test("Q-40: Mode B is rejected as not implemented", () =>
  withDatabase(async (database) => {
    const denied = await claim(database, { mode: "B" });

    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "mode_not_implemented");
    assert.equal(ledger(database), undefined);
  }, LEDGER_MIGRATIONS));

test("Q-41: the full plan is recorded before claim B and never rewritten", () =>
  withDatabase(async (database) => {
    const items = planOf(3);
    const grant = await fixturesClaim(database, { count: 3 });
    const expectedDigest = await quota.derivePlanDigest("api_football", DAY, items);

    const stored = reservation(database, grant.reservationId);
    assert.equal(stored.plan_digest, expectedDigest);
    assert.equal(stored.plan_items, quota.canonicalPlanItems(items));
    assert.equal(stored.requested, items.length);

    await settle(database, [await fixturesEnvelope(grant, items, 1)]);

    const after = reservation(database, grant.reservationId);
    assert.equal(after.plan_digest, expectedDigest);
    assert.equal(after.plan_items, quota.canonicalPlanItems(items));
  }, LEDGER_MIGRATIONS));

test("Q-46: a daily provider without a known limit is quota_unknown", () =>
  withDatabase(async (database) => {
    const denied = await claim(database, {
      policy: quota.resolveQuotaPolicy({
        provider: "api_football",
        limitTotal: null,
        caps: { schedule: 100, retry: 0, manual: 0 },
      }),
    });

    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "quota_unknown");
    assert.equal(countRows(database.sqlite, "quota_reservations"), 0);
  }, LEDGER_MIGRATIONS));

test("Q-51: two envelopes settle in one call, once each", () =>
  withDatabase(async (database) => {
    const catalog = await claim(database);
    const items = planOf(3);
    const fixtures = await fixturesClaim(database, { count: 3 });

    const result = await settle(database, [
      envelope(catalog),
      await fixturesEnvelope(fixtures, items, 3),
    ]);

    assert.equal(result.ok, true);
    assert.equal(result.results.length, 2);
    assert.equal(ledger(database).used, 4);
    assert.equal(ledger(database).reserved, 0);
  }, LEDGER_MIGRATIONS));

test("Q-52: replaying claim B after settlement is reservation_closed", () =>
  withDatabase(async (database) => {
    const catalog = await claim(database);
    await settle(database, [envelope(catalog)]);

    const replayed = await claim(database);

    assert.equal(replayed.granted, false);
    assert.equal(replayed.reason, "reservation_closed");
    assert.equal(replayed.status, 409);
    assert.equal(ledger(database).used, 1);
    assert.equal(ledger(database).reserved, 0);
  }, LEDGER_MIGRATIONS));

test("Q-53: the same owner cannot open a second fixtures envelope", () =>
  withDatabase(async (database) => {
    const first = await fixturesClaim(database, { count: 2 });
    assert.equal(first.granted, true);

    const second = await fixturesClaim(database, { count: 3 });

    assert.equal(second.granted, false);
    assert.equal(second.status, 409);
    assert.equal(ledger(database).reserved, 2 + CATALOG_UNITS);
    assert.equal(countRows(database.sqlite, "quota_reservations"), 2);
  }, LEDGER_MIGRATIONS));

test("Q-54: a retry without an explicit id derives the same reservation", () =>
  withDatabase(async (database) => {
    const first = await fixturesClaim(database, { count: 2 });
    const retry = await fixturesClaim(database, { count: 2 });

    assert.equal(retry.granted, true);
    assert.equal(retry.replayed, true);
    assert.equal(retry.reservationId, first.reservationId);
    assert.equal(ledger(database).reserved, 2 + CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

/* -------------------------------------------------------------------------- */
/* Lease fencing, plan mapping, caps and guarantees (Q-57..Q-74)              */
/* -------------------------------------------------------------------------- */

test("Q-57: an old owner cannot re-acquire its own expired lease", () =>
  withDatabase(async (database) => {
    const old = await claim(database, { ownerToken: "owner-a" });
    const replacement = await claim(database, {
      ownerToken: "owner-b",
      now: at("00:30"),
    });
    assert.equal(old.granted, true);
    assert.equal(replacement.granted, true);

    const retry = await claim(database, {
      ownerToken: "owner-a",
      now: at("00:31"),
    });

    assert.equal(retry.granted, false);
    assert.ok(["lease_expired", "sync_in_progress"].includes(retry.reason));
    assert.equal(reservation(database, old.reservationId).lease_epoch, old.leaseEpoch);
    assert.equal(ledger(database).reserved, 2);
  }, LEDGER_MIGRATIONS));

test("Q-58: an old owner cannot settle after a takeover", () =>
  withDatabase(async (database) => {
    const old = await claim(database, { ownerToken: "owner-a" });
    await claim(database, { ownerToken: "owner-b", now: at("00:30") });

    const late = await settle(database, [envelope(old)], { now: at("00:31") });

    assert.equal(late.ok, false);
    assert.equal(late.code, "lease_lost");
    assert.equal(reservation(database, old.reservationId).state, "reserved");
    assert.equal(ledger(database).used, 0);
  }, LEDGER_MIGRATIONS));

test("Q-59: a denied claim B keeps the lease and A still settles", () =>
  withDatabase(async (database) => {
    const capPolicy = policy({ caps: { schedule: 1, retry: 0, manual: 0 } });
    const catalog = await claim(database, { policy: capPolicy });
    assert.equal(catalog.granted, true);

    const denied = await fixturesClaim(database, { count: 2, policy: capPolicy });
    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "cap_exceeded");
    assert.notEqual(lease(database), undefined);
    assert.equal(countRows(database.sqlite, "quota_reservations"), 1);

    const settled = await settle(database, [envelope(catalog)]);
    assert.equal(settled.ok, true);
    assert.equal(ledger(database).used, 1);
    assert.equal(ledger(database).reserved, 0);
  }, LEDGER_MIGRATIONS));

test("Q-60: a replay under the same live epoch applies no counter twice", () =>
  withDatabase(async (database) => {
    const catalog = await claim(database);
    const fixtures = await fixturesClaim(database, { count: 2 });
    assert.equal(fixtures.granted, true);

    const first = await settle(database, [envelope(catalog)]);
    const appliedAt = reservation(database, catalog.reservationId).ledger_applied_at;
    const second = await settle(database, [envelope(catalog)]);

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(second.results[0].replayed, true);
    assert.equal(
      reservation(database, catalog.reservationId).ledger_applied_at,
      appliedAt,
    );
    assert.equal(ledger(database).used, 1);
  }, LEDGER_MIGRATIONS));

test("Q-61: a replay after the lease expired is lease_lost and applies nothing", () =>
  withDatabase(async (database) => {
    const items = planOf(2);
    const grant = await fixturesClaim(database, { count: 2 });
    const entry = await fixturesEnvelope(grant, items, 2);
    const first = await settle(database, [entry]);
    assert.equal(first.ok, true);
    const appliedAt = reservation(database, grant.reservationId).ledger_applied_at;

    const replay = await settle(database, [entry], { now: at("00:30") });

    assert.equal(replay.ok, false);
    assert.equal(replay.code, "lease_lost");
    const row = reservation(database, grant.reservationId);
    assert.equal(row.state, "settled");
    assert.equal(row.consumed, 2);
    assert.equal(row.ledger_applied_at, appliedAt);
    assert.equal(ledger(database).used, 2);
  }, LEDGER_MIGRATIONS));

test("Q-62: an item outside the stored plan is plan_mismatch", () =>
  withDatabase(async (database) => {
    const items = planOf(3);
    const grant = await fixturesClaim(database, { count: 3 });
    const entry = await fixturesEnvelope(grant, items, 2);
    entry.reportedItems = [items[0], { leagueId: 999, season: 2026 }];

    const result = await settle(database, [entry]);

    assert.equal(result.ok, false);
    assert.equal(result.code, "plan_mismatch");
    assert.equal(ledger(database).used, 0);
    assert.equal(ledger(database).reserved, 3 + CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("Q-63: a non-prefix subset is plan_mismatch", () =>
  withDatabase(async (database) => {
    const items = planOf(3);
    const grant = await fixturesClaim(database, { count: 3 });
    const entry = await fixturesEnvelope(grant, items, 2);
    entry.reportedItems = [items[0], items[2]];

    const result = await settle(database, [entry]);

    assert.equal(result.ok, false);
    assert.equal(result.code, "plan_mismatch");
    assert.equal(reservation(database, grant.reservationId).state, "reserved");
  }, LEDGER_MIGRATIONS));

test("Q-64: consumed must equal the number of reported items", () =>
  withDatabase(async (database) => {
    const items = planOf(3);
    const grant = await fixturesClaim(database, { count: 3 });
    const entry = await fixturesEnvelope(grant, items, 1);
    entry.consumed = 2;

    const result = await settle(database, [entry]);

    assert.equal(result.ok, false);
    assert.equal(result.code, "consumed_mismatch");
    assert.equal(ledger(database).used, 0);
  }, LEDGER_MIGRATIONS));

test("Q-68: caps are per purpose and never borrow from each other", () =>
  withDatabase(async (database) => {
    const capPolicy = policy({ caps: { schedule: 10, retry: 0, manual: 1 } });
    const manual = await claim(database, { purpose: "manual", policy: capPolicy });
    assert.equal(manual.granted, true);
    await settle(database, [envelope(manual)]);

    const denied = await claim(database, {
      ownerToken: "owner-b",
      purpose: "manual",
      policy: capPolicy,
      now: at("00:10"),
    });
    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "cap_exceeded");

    const scheduled = await claim(database, {
      ownerToken: "owner-c",
      purpose: "schedule",
      policy: capPolicy,
      now: at("00:11"),
    });
    assert.equal(scheduled.granted, true);
    assert.equal(ledger(database).used_manual, 1);
    assert.equal(ledger(database).used_schedule, 0);
    assert.equal(ledger(database).reserved_schedule, 1);
  }, LEDGER_MIGRATIONS));

test("Q-69: caps plus buffer above the limit fail preflight", () => {
  assert.throws(
    () =>
      quota.resolveQuotaPolicy({
        provider: "api_football",
        limitTotal: 100,
        caps: { schedule: 60, retry: 20, manual: 20 },
        safetyBuffer: 10,
      }),
    (error) => error.code === "cap_invalid",
  );

  const tight = { ...policy(), safetyBuffer: 10 };
  assert.equal(quota.quotaPolicyFitsLimit(tight), false);
});

test("Q-70/Q-71: capacity follows the newest valid observation only", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(50));
    const denied = await fixturesClaim(database, { count: 60 });
    assert.equal(denied.reason, "quota_denied");

    // The older sample is superseded by a newer, higher limit; the provider
    // count itself never rewinds.
    await observe(database, statusObservation(50, 200, at("00:03")));
    const granted = await fixturesClaim(database, { count: 60 });
    assert.equal(granted.granted, true);
    assert.equal(ledger(database).external_upper, 50);
  }, LEDGER_MIGRATIONS));

test("Q-73: expiry never refunds and the next day still starts clean", () =>
  withDatabase(async (database) => {
    await fixturesClaim(database, { count: 5 });
    await observe(database, statusObservation(0, 100, at("00:30")));
    assert.equal(ledger(database).reserved, 5 + CATALOG_UNITS);

    await observe(database, statusObservation(0, 100, nextDayAt("00:01")), NEXT_DAY);
    assert.equal(ledger(database, NEXT_DAY).reserved, 0);
    assert.equal(ledger(database, NEXT_DAY).used, 0);
  }, LEDGER_MIGRATIONS));

test("Q-74: a settlement for day D is accepted after midnight while the lease lives", () =>
  withDatabase(async (database) => {
    const grant = await claim(database, {
      now: "2026-09-20T23:50:00.000Z",
    });
    assert.equal(grant.granted, true);
    await observe(database, statusObservation(1, 100, nextDayAt("00:05")), NEXT_DAY);

    const result = await settle(database, [envelope(grant)], {
      now: nextDayAt("00:05"),
    });

    assert.equal(result.ok, true);
    assert.equal(ledger(database).used, 1);
    assert.equal(ledger(database).reserved, 0);
    const next = ledger(database, NEXT_DAY);
    assert.equal(next.used, 0);
    assert.equal(next.reserved, 0);
    assert.equal(next.external_upper, 1);
  }, LEDGER_MIGRATIONS));

/* -------------------------------------------------------------------------- */
/* Provider split                                                             */
/* -------------------------------------------------------------------------- */

test("football_data is rate_only and never claims a unit", () =>
  withDatabase(async (database) => {
    const denied = await claim(database, {
      provider: "football_data",
      policy: quota.resolveQuotaPolicy({ provider: "football_data" }),
    });

    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "quota_not_applicable");
    assert.equal(countRows(database.sqlite, "quota_reservations"), 0);
    assert.equal(countRows(database.sqlite, "quota_ledger"), 0);
  }, LEDGER_MIGRATIONS));

/* -------------------------------------------------------------------------- */
/* G-01..G-03                                                                 */
/* -------------------------------------------------------------------------- */

test("G-01: an invalid settlement never installs a success state", () =>
  withDatabase(async (database) => {
    const grant = await claim(database);

    // Simulate a ledger row that disappeared underneath a reservation. The
    // settlement trigger must abort the batch, not leave `settled` committed.
    database.sqlite.exec("PRAGMA foreign_keys = OFF");
    database.sqlite
      .prepare("DELETE FROM quota_ledger WHERE provider = ? AND quota_day = ?")
      .run("api_football", DAY);
    database.sqlite.exec("PRAGMA foreign_keys = ON");

    const result = await settle(database, [envelope(grant)]);

    assert.equal(result.ok, false);
    assert.equal(result.code, "quota_store_unavailable");
    const row = reservation(database, grant.reservationId);
    assert.equal(row.state, "reserved");
    assert.equal(row.ledger_applied_at, null);
    assert.equal(ledger(database), undefined);
  }, LEDGER_MIGRATIONS));

test("G-01: a zero-row guarded transition is reported, never counted as spent", () =>
  withDatabase(async (database) => {
    const old = await claim(database, { ownerToken: "owner-a" });
    await claim(database, { ownerToken: "owner-b", now: at("00:30") });

    const result = await settle(database, [envelope(old)], { now: at("00:31") });

    assert.equal(result.ok, false);
    assert.notEqual(result.status, 200);
    assert.equal(ledger(database).used, 0);
    assert.equal(ledger(database).reserved, 2);
    assert.equal(reservation(database, old.reservationId).state, "reserved");
  }, LEDGER_MIGRATIONS));

test("G-02: runId + payload digest is the settlement idempotency key", () =>
  withDatabase(async (database) => {
    const catalog = await claim(database);
    const fixtures = await fixturesClaim(database, { count: 2 });
    assert.equal(fixtures.granted, true);

    const first = await settle(database, [envelope(catalog)], {
      runId: "run-1",
      payloadDigest: "digest-a",
    });
    assert.equal(first.ok, true);

    const replay = await settle(database, [envelope(catalog)], {
      runId: "run-1",
      payloadDigest: "digest-a",
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.results[0].replayed, true);

    // Same run, changed payload.
    const changed = await settle(database, [envelope(catalog)], {
      runId: "run-1",
      payloadDigest: "digest-b",
    });
    assert.equal(changed.ok, false);
    assert.equal(changed.code, "run_conflict");

    // Same payload, different run: a second run may not adopt another run's
    // envelope just because the payload happens to look identical.
    const otherRun = await settle(database, [envelope(catalog)], {
      runId: "run-2",
      payloadDigest: "digest-a",
    });
    assert.equal(otherRun.ok, false);
    assert.equal(otherRun.code, "run_conflict");

    assert.equal(ledger(database).used, 1);
    assert.equal(reservation(database, catalog.reservationId).run_id, "run-1");
  }, LEDGER_MIGRATIONS));

test("G-03: an expired lease blocks further consumption and refunds nothing", () =>
  withDatabase(async (database) => {
    const grant = await claim(database, { ownerToken: "owner-a" });

    const lateClaim = await claim(database, {
      ownerToken: "owner-a",
      now: at("00:30"),
    });
    const lateSettle = await settle(database, [envelope(grant)], {
      now: at("00:30"),
    });

    assert.equal(lateClaim.granted, false);
    assert.ok(["lease_expired", "sync_in_progress"].includes(lateClaim.reason));
    assert.equal(lateSettle.ok, false);
    assert.equal(ledger(database).reserved, 1);
    assert.equal(ledger(database).used, 0);
  }, LEDGER_MIGRATIONS));

/* -------------------------------------------------------------------------- */
/* R-01..R-04 (review round)                                                  */
/* -------------------------------------------------------------------------- */

test("R-01: a claim for a past or future UTC day is refused", () =>
  withDatabase(async (database) => {
    const future = await fixturesClaim(database, {
      count: 2,
      quotaDay: NEXT_DAY,
    });
    assert.equal(future.granted, false);
    assert.equal(future.reason, "quota_day_boundary");
    assert.equal(future.status, 200);
    assert.equal(ledger(database), undefined);
    assert.equal(ledger(database, NEXT_DAY), undefined);
    assert.equal(countRows(database.sqlite, "quota_reservations"), 0);

    const past = await claim(database, {
      quotaDay: "2026-09-19",
      now: at("00:01"),
    });
    assert.equal(past.granted, false);
    assert.equal(past.reason, "quota_day_boundary");
    assert.equal(countRows(database.sqlite, "quota_reservations"), 0);
  }, LEDGER_MIGRATIONS));

test("R-01: a run crossing midnight claims on the new day and settles the old one", () =>
  withDatabase(async (database) => {
    // Claimed at 23:59 on the 20th, still live when the clock rolls over.
    const old = await claim(database, { now: "2026-09-20T23:59:00.000Z" });
    assert.equal(old.granted, true);
    assert.equal(old.quotaDay, DAY);

    // A claim after midnight must not mint another day-20 reservation.
    const stale = await claim(database, { now: nextDayAt("00:00") });
    assert.equal(stale.granted, false);
    assert.equal(stale.reason, "quota_day_boundary");
    assert.equal(countRows(database.sqlite, "quota_reservations"), 1);

    // Settling the day-20 envelope after midnight stays legal: the quota day is
    // the reservation's own day, not the settlement's day. This also releases
    // the lease because no open envelope of owner-a remains.
    const settled = await settle(database, [envelope(old)], {
      now: nextDayAt("00:05"),
    });
    assert.equal(settled.ok, true);
    assert.equal(lease(database), undefined);

    const day20 = ledger(database);
    assert.equal(day20.used, 1);
    assert.equal(day20.reserved, 0);

    // The next run instance claims on the new day and gets a new epoch.
    const fresh = await claim(database, {
      ownerToken: "owner-d",
      quotaDay: NEXT_DAY,
      now: nextDayAt("00:20"),
    });
    assert.equal(fresh.granted, true);
    assert.notEqual(fresh.leaseEpoch, old.leaseEpoch);

    const day21 = ledger(database, NEXT_DAY);
    assert.equal(day21.used, 0);
    assert.equal(day21.reserved, CATALOG_UNITS);
  }, LEDGER_MIGRATIONS));

test("R-02: a fixtures claim requires the open catalog envelope of the same run", () =>
  withDatabase(async (database) => {
    const items = planOf(2);
    const direct = await claim(database, {
      phase: "fixtures",
      requested: 2,
      planItems: items,
      planDigest: await quota.derivePlanDigest("api_football", DAY, items),
    });
    assert.equal(direct.granted, false);
    assert.equal(direct.reason, "phase_mismatch");
    assert.equal(direct.status, 409);
    assert.equal(countRows(database.sqlite, "quota_reservations"), 0);

    // A catalog envelope for another purpose is not a substitute: the run's
    // phase B must match phase A on owner, epoch, day and purpose.
    const catalog = await claim(database);
    assert.equal(catalog.granted, true);
    const otherPurpose = await claim(database, {
      phase: "fixtures",
      purpose: "retry",
      policy: policy({ limitTotal: 200, caps: { schedule: 100, retry: 100, manual: 0 } }),
      requested: 2,
      planItems: items,
      planDigest: await quota.derivePlanDigest("api_football", DAY, items),
    });
    assert.equal(otherPurpose.granted, false);
    assert.equal(otherPurpose.reason, "phase_mismatch");
    assert.equal(ledger(database).reserved, CATALOG_UNITS);
    assert.equal(countRows(database.sqlite, "quota_reservations"), 1);
  }, LEDGER_MIGRATIONS));

test("R-02: A expires, B takes over, B expires, A still cannot claim another phase", () =>
  withDatabase(async (database) => {
    const aCatalog = await claim(database, { ownerToken: "owner-a" });
    assert.equal(aCatalog.granted, true);

    // A's lease expires at 00:21. B takes over and runs its own two phases.
    const bCatalog = await catalogClaim(database, {
      ownerToken: "owner-b",
      now: at("00:30"),
    });
    assert.equal(bCatalog.granted, true);
    assert.notEqual(bCatalog.leaseEpoch, aCatalog.leaseEpoch);
    const bFixtures = await fixturesClaim(database, {
      count: 2,
      ownerToken: "owner-b",
      now: at("00:30"),
    });
    assert.equal(bFixtures.granted, true);

    // B's lease expires at 00:50. A comes back at 01:00 and tries to open its
    // second phase. Taking the lease again must not restore its spending right.
    const aFixtures = await fixturesClaim(database, {
      count: 2,
      ownerToken: "owner-a",
      now: at("01:00"),
    });
    assert.equal(aFixtures.granted, false);
    assert.equal(aFixtures.reason, "lease_lost");
    assert.equal(aFixtures.status, 409);
    assert.equal(reservation(database, aFixtures.reservationId), undefined);

    // A stale owner does not keep a lease it can no longer spend from either.
    assert.equal(lease(database), undefined);

    // The old envelope keeps its original epoch and stays unsettleable.
    const aRow = reservation(database, aCatalog.reservationId);
    assert.equal(aRow.state, "reserved");
    assert.equal(aRow.lease_epoch, aCatalog.leaseEpoch);
    const aSettle = await settle(database, [envelope(aCatalog)], {
      now: at("01:00"),
    });
    assert.equal(aSettle.ok, false);
    assert.equal(aSettle.code, "lease_lost");

    // A fresh run instance is not wedged by A's loss.
    const cCatalog = await claim(database, {
      ownerToken: "owner-c",
      now: at("01:01"),
    });
    assert.equal(cCatalog.granted, true);
    assert.equal(ledger(database).reserved, 1 + 2 * CATALOG_UNITS + 2);
  }, LEDGER_MIGRATIONS));

test("R-03: the settlement idempotency key is runId + digest + live epoch", () =>
  withDatabase(async (database) => {
    const catalog = await claim(database);
    const fixtures = await fixturesClaim(database, { count: 2 });
    const items = planOf(2);
    const fixturesEntry = await fixturesEnvelope(fixtures, items, 2);
    const pass = { runId: "run-1", payloadDigest: "digest-a" };

    // The fixtures envelope stays open, so the lease survives this settlement.
    const first = await settle(database, [envelope(catalog)], pass);
    assert.equal(first.ok, true);
    assert.equal(ledger(database).used, 1);

    // Same key under the same live epoch: a lost response is replayed, not
    // re-applied.
    const replay = await settle(database, [envelope(catalog)], pass);
    assert.equal(replay.ok, true);
    assert.equal(replay.results[0].replayed, true);
    assert.equal(ledger(database).used, 1);

    // Changed envelope, same run: refused.
    const changed = await settle(
      database,
      [envelope(catalog, { consumed: 0 })],
      pass,
    );
    assert.equal(changed.ok, false);
    assert.equal(changed.code, "consumed_mismatch");

    // Same digest, different run: refused. Reusing another run's envelope is
    // not a replay even when the payload looks identical.
    const otherRun = await settle(database, [envelope(catalog)], {
      runId: "run-2",
      payloadDigest: "digest-a",
    });
    assert.equal(otherRun.ok, false);
    assert.equal(otherRun.code, "run_conflict");

    // The whole set applies once: the settled catalog replayed, the open
    // fixtures envelope applied.
    const full = await settle(
      database,
      [envelope(catalog), fixturesEntry],
      pass,
    );
    assert.equal(full.ok, true);
    assert.deepEqual(
      full.results.map((row) => row.replayed),
      [true, false],
    );
    assert.equal(ledger(database).used, 3);
    assert.equal(ledger(database).reserved, 0);

    // Once the lease is released, the same key is no longer a success: the
    // Ledger answers the reservation state. Replaying an Ingest *response* is
    // a 1A-6b-2 concern, not a Ledger replay.
    const afterRelease = await settle(database, [envelope(catalog)], pass);
    assert.equal(afterRelease.ok, false);
    assert.equal(afterRelease.code, "lease_lost");
    assert.equal(ledger(database).used, 3);
  }, LEDGER_MIGRATIONS));

test("R-03: a takeover between the pre-flight read and the batch applies nothing", () =>
  withDatabase(async (database) => {
    const catalog = await claim(database);
    const fixtures = await fixturesClaim(database, { count: 2 });
    const items = planOf(2);
    const payload = [envelope(catalog), await fixturesEnvelope(fixtures, items, 2)];
    const before = ledger(database);
    assert.equal(before.reserved, 2 + CATALOG_UNITS);

    // The pre-flight read has already passed. Before the batch opens, another
    // instance takes the lease over, so only one transition would match.
    database.d1.beforeBatch = () => {
      database.sqlite
        .prepare("UPDATE quota_reservations SET lease_epoch = ? WHERE reservation_id = ?")
        .run("epoch-taken-over", fixtures.reservationId);
    };

    const result = await settle(database, payload);

    assert.equal(result.ok, false);
    assert.equal(result.code, "lease_lost");
    // The batch is atomic: the catalog transition was rolled back with the
    // stale fixtures transition, so no unit was spent or released.
    const after = ledger(database);
    assert.equal(after.used, 0);
    assert.equal(after.reserved, before.reserved);
    const catalogRow = reservation(database, catalog.reservationId);
    assert.equal(catalogRow.state, "reserved");
    assert.equal(catalogRow.ledger_applied_at, null);
    assert.equal(catalogRow.consumed, null);
    const fixturesRow = reservation(database, fixtures.reservationId);
    assert.equal(fixturesRow.state, "reserved");
    assert.equal(fixturesRow.ledger_applied_at, null);
  }, LEDGER_MIGRATIONS));

test("R-04: contradictory daily headers are unusable instead of clamped", () => {
  assert.equal(
    quota.observationFromDailyHeaders(
      {
        "x-ratelimit-requests-remaining": "120",
        "x-ratelimit-requests-limit": "100",
      },
      at("00:01"),
    ),
    null,
  );
  assert.equal(
    quota.observationFromDailyHeaders(
      { "x-ratelimit-requests-remaining": "0", "x-ratelimit-requests-limit": "100" },
      at("00:01"),
    ).used,
    100,
  );
});

test("R-04: an observation whose used exceeds its limit is rejected", () =>
  withDatabase(async (database) => {
    assert.throws(
      () => quota.observationFromStatus({ requests: { current: 120, limit_day: 100 } }, at("00:01")),
      (error) => error.code === "observation_invalid",
    );

    await assert.rejects(
      () =>
        observe(database, {
          used: 120,
          limit: 100,
          observedAt: at("00:01"),
          source: "status",
        }),
      (error) => error.code === "observation_invalid",
    );
    assert.equal(ledger(database), undefined);
  }, LEDGER_MIGRATIONS));

test("R-04: a newer same-day counter regression is refused and re-opens nothing", () =>
  withDatabase(async (database) => {
    await observe(database, statusObservation(100));
    assert.equal(ledger(database).external_upper, 100);

    // A newer sample with a lower provider count would look like free capacity.
    await assert.rejects(
      () => observe(database, statusObservation(50, 100, at("00:10"))),
      (error) => error.code === "observation_invalid",
    );

    const row = ledger(database);
    assert.equal(row.provider_used, 100);
    assert.equal(row.external_upper, 100);
    assert.equal(row.observed_at, at("00:00"));

    const denied = await claim(database);
    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "quota_denied");
    assert.equal(ledger(database).reserved, 0);
  }, LEDGER_MIGRATIONS));

test("R-04: a limit decrease overcommits, a limit increase legitimately re-opens", () =>
  withDatabase(async (database) => {
    await fixturesClaim(database, { count: 60 });
    await observe(database, statusObservation(60, 80, at("00:02")));
    assert.equal(ledger(database).overcommitted, 1);
    assert.equal(ledger(database).reserved, 60 + CATALOG_UNITS);

    // Squeezing the counter lower would hide the overcommit; it is refused.
    await assert.rejects(
      () => observe(database, statusObservation(0, 80, at("00:04"))),
      (error) => error.code === "observation_invalid",
    );
    assert.equal(ledger(database).overcommitted, 1);

    // A genuine rise is accepted and clears the overcommit flag.
    await observe(database, statusObservation(60, 200, at("00:06")));
    assert.equal(ledger(database).overcommitted, 0);
    const granted = await claim(database, {
      ownerToken: "owner-b",
      now: at("00:30"),
    });
    assert.equal(granted.granted, true);
  }, LEDGER_MIGRATIONS));

/* -------------------------------------------------------------------------- */
/* R-05 / R-06 (second review round)                                          */
/* -------------------------------------------------------------------------- */

test("R-05: an unpaired fixtures claim cannot keep a lease", () =>
  withDatabase(async (database) => {
    const items = planOf(2);
    const orphan = await claim(database, {
      phase: "fixtures",
      requested: 2,
      planItems: items,
      planDigest: await quota.derivePlanDigest("api_football", DAY, items),
    });
    assert.equal(orphan.granted, false);
    assert.equal(orphan.reason, "phase_mismatch");
    assert.equal(countRows(database.sqlite, "quota_reservations"), 0);

    // There is no catalog envelope to settle, so the refused claim must not
    // leave a lease that blocks every other owner for the TTL.
    assert.equal(lease(database), undefined);

    const other = await claim(database, { ownerToken: "owner-b", now: at("00:02") });
    assert.equal(other.granted, true);
  }, LEDGER_MIGRATIONS));

test("R-05: a denied claim B keeps the lease while the catalog envelope is open", () =>
  withDatabase(async (database) => {
    const capPolicy = policy({ caps: { schedule: 1, retry: 0, manual: 0 } });
    const catalog = await claim(database, { policy: capPolicy });
    assert.equal(catalog.granted, true);

    const denied = await fixturesClaim(database, { count: 2, policy: capPolicy });
    assert.equal(denied.granted, false);
    assert.equal(denied.reason, "cap_exceeded");
    assert.notEqual(lease(database), undefined);

    // Another owner stays fenced out while claim A still has to settle.
    const blocked = await claim(database, { ownerToken: "owner-b", now: at("00:02") });
    assert.equal(blocked.granted, false);
    assert.equal(blocked.reason, "sync_in_progress");

    const settled = await settle(database, [envelope(catalog)]);
    assert.equal(settled.ok, true);
    assert.equal(lease(database), undefined);
  }, LEDGER_MIGRATIONS));

test("R-06: a settled replay must reproduce the recorded plan and envelope", () =>
  withDatabase(async (database) => {
    const catalog = await claim(database);
    assert.equal(catalog.granted, true);
    const items = planOf(3);
    const fixtures = await fixturesClaim(database, { count: 3 });
    assert.equal(fixtures.granted, true);

    const settled = await fixturesEnvelope(fixtures, items, 2, {
      providerRemainingAfter: 50,
    });
    const pass = { runId: "run-1", payloadDigest: "digest-1" };
    const first = await settle(database, [settled], pass);
    assert.equal(first.ok, true);
    assert.equal(ledger(database).used, 2);
    // The catalog envelope is still open, so the lease stays live for replays.
    assert.notEqual(lease(database), undefined);
    const stored = reservation(database, fixtures.reservationId);
    assert.equal(stored.settlement_digest, "digest-1");
    assert.equal(stored.provider_remaining_after, 50);

    const exact = await settle(database, [settled], pass);
    assert.equal(exact.ok, true);
    assert.equal(exact.results[0].replayed, true);

    // Same runId + digest + consumed, but another plan. A caller-supplied
    // digest is an idempotency key, not proof that the payload is unchanged.
    const changedPlan = await settle(
      database,
      [{
        ...settled,
        planDigest: await quota.derivePlanDigest("api_football", DAY, [
          { leagueId: 9, season: 2026 },
          { leagueId: 8, season: 2026 },
        ]),
      }],
      pass,
    );
    assert.equal(changedPlan.ok, false);
    assert.equal(changedPlan.code, "plan_mismatch");

    // Same key and digest, but the reported items are not the settled prefix.
    const changedItems = await settle(
      database,
      [{ ...settled, reportedItems: [items[0], { leagueId: 999, season: 2026 }] }],
      pass,
    );
    assert.equal(changedItems.ok, false);
    assert.equal(changedItems.code, "plan_mismatch");

    // Same key and digest, but the recorded provider remainder changed.
    const changedRemaining = await settle(
      database,
      [{ ...settled, providerRemainingAfter: 51 }],
      pass,
    );
    assert.equal(changedRemaining.ok, false);
    assert.equal(changedRemaining.code, "run_conflict");

    // Nothing was re-applied by the refused replays.
    assert.equal(ledger(database).used, 2);
    assert.equal(ledger(database).reserved, CATALOG_UNITS);
    const after = reservation(database, fixtures.reservationId);
    assert.equal(after.state, "settled");
    assert.equal(after.consumed, 2);
    assert.equal(after.provider_remaining_after, 50);
  }, LEDGER_MIGRATIONS));

test("R-06: a settled catalog replay must not smuggle in a plan", () =>
  withDatabase(async (database) => {
    const catalog = await claim(database);
    await fixturesClaim(database, { count: 2 });

    const pass = { runId: "run-1", payloadDigest: "digest-1" };
    const first = await settle(database, [envelope(catalog)], pass);
    assert.equal(first.ok, true);
    assert.notEqual(lease(database), undefined);

    const withPlan = await settle(
      database,
      [{
        ...envelope(catalog),
        planDigest: await quota.derivePlanDigest("api_football", DAY, planOf(2)),
        reportedItems: planOf(2),
      }],
      pass,
    );
    assert.equal(withPlan.ok, false);
    assert.equal(withPlan.code, "plan_mismatch");
    assert.equal(ledger(database).used, 1);
  }, LEDGER_MIGRATIONS));

/* -------------------------------------------------------------------------- */
/* Migration 0005 (additive) and the acceptance matrix                        */
/* -------------------------------------------------------------------------- */

async function applyMigration(sqlite, file) {
  const sql = await readFile(path.join(ROOT, file), "utf8");
  for (const raw of sql.split("--> statement-breakpoint")) {
    const statement = raw.trim();
    if (statement) sqlite.exec(statement);
  }
}

test("migration 0005 creates the ledger tables, indexes, assertion guard and settlement trigger", () =>
  withDatabase(async (database) => {
    const objects = database.sqlite
      .prepare("SELECT name, type FROM sqlite_master WHERE name LIKE 'quota%' ORDER BY type, name")
      .all();
    assert.deepEqual(
      objects.map((object) => object.name).sort(),
      [
        "quota_ledger",
        "quota_ledger_assertions",
        "quota_reservations",
        "quota_reservations_apply_settlement",
        "quota_reservations_day_idx",
        "quota_reservations_open_idx",
        "quota_reservations_owner_phase_idx",
      ].sort(),
    );

    // The assertion table must reject every row: `INSERT … SELECT` only
    // produces a row when a guard fails, and the CHECK turns that into an
    // abort of the whole batch.
    assert.throws(
      () => database.sqlite.exec("INSERT INTO quota_ledger_assertions (id) VALUES (1)"),
      /quota_ledger_assertions/,
    );
    assert.equal(database.sqlite.prepare("SELECT COUNT(*) AS count FROM quota_ledger_assertions").get().count, 0);

    const foreignKeys = database.sqlite
      .prepare("PRAGMA foreign_key_list(quota_reservations)")
      .all();
    assert.equal(foreignKeys.length, 2);
    assert.deepEqual(
      foreignKeys.map((key) => `${key.table}:${key.from}`).sort(),
      ["quota_ledger:provider", "quota_ledger:quota_day"],
    );

    assert.equal(countRows(database.sqlite, "quota_ledger"), 0);
    assert.equal(countRows(database.sqlite, "quota_reservations"), 0);
  }, LEDGER_MIGRATIONS));

test("migration metadata and the settlement trigger stay in step", async () => {
  const journal = JSON.parse(
    await readFile(path.join(ROOT, "drizzle/meta/_journal.json"), "utf8"),
  );
  // 0000-0005 is the historical ledger baseline. The official journal then
  // adds 0006 news observations, 0007 payload digest, 0008 news intelligence,
  // and 0009 editorial guides & broadcast overrides.
  assert.deepEqual(journal.entries.map(entry => entry.idx), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(journal.entries.slice(0, 6).map(entry => `drizzle/${entry.tag}.sql`), BASELINE_LEDGER_MIGRATIONS);
  assert.equal(journal.entries[6].tag, "0006_news_observations");
  assert.equal(journal.entries[7].tag, "0007_fixture_sync_run_payload_digest");
  assert.equal(journal.entries[8].tag, "0008_news_intelligence");
  assert.equal(journal.entries.at(-1).tag, "0009_editorial_and_broadcast_overrides");
  assert.equal(journal.entries[5].idx, 5);
  assert.equal(journal.entries[5].tag, "0005_match_quota_ledger");

  let snapshot = JSON.parse(
    await readFile(path.join(ROOT, "drizzle/meta/0005_snapshot.json"), "utf8"),
  );
  const baselineLedgerTables = [
    "quota_ledger",
    "quota_reservations",
    "quota_ledger_assertions",
  ];
  for (const entry of journal.entries.slice(6)) {
    const file = String(entry.idx).padStart(4, "0") + "_snapshot.json";
    const next = JSON.parse(await readFile(path.join(ROOT, "drizzle/meta", file), "utf8"));
    assert.equal(next.prevId, snapshot.id);
    for (const table of baselineLedgerTables) {
      assert.deepEqual(next.tables[table], snapshot.tables[table], file + " changed " + table);
    }
    snapshot = next;
  }
  // Drizzle metadata models tables, not triggers, so the trigger only lives in
  // the migration file. Both ledger tables and the assertion guard must be in
  // every later snapshot, otherwise `drizzle-kit generate` would emit a later
  // migration that recreates the table and silently drops the trigger with it.
  for (const table of ["quota_ledger", "quota_reservations", "quota_ledger_assertions"]) {
    assert.ok(snapshot.tables[table], `${table} is missing from the 0005 snapshot`);
  }
  assert.equal(
    snapshot.tables.quota_ledger_assertions.checkConstraints
      .quota_ledger_assertions_no_rows_check.value,
    "1 = 0",
  );

  const migration = await readFile(
    path.join(ROOT, "drizzle/0005_match_quota_ledger.sql"),
    "utf8",
  );
  const triggers = migration.match(/CREATE TRIGGER\s+`([^`]+)`/g) ?? [];
  assert.deepEqual(triggers, ["CREATE TRIGGER `quota_reservations_apply_settlement`"]);
  assert.match(migration, /AFTER UPDATE OF `state` ON `quota_reservations`/);
  assert.match(migration, /RAISE\(ABORT, 'quota_ledger_missing'\)/);
});

test("an 0000-0004 database upgrades to 0005 without changing its data", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  try {
    for (const file of MIGRATIONS) await applyMigration(sqlite, file);
    await applyMigration(sqlite, "drizzle/0004_news_public_snapshot.sql");

    sqlite
      .prepare("INSERT INTO teams (team_id, canonical_key, name) VALUES (?, ?, ?)")
      .run("team_home", "team home", "Home");
    sqlite
      .prepare("INSERT INTO teams (team_id, canonical_key, name) VALUES (?, ?, ?)")
      .run("team_away", "team away", "Away");
    sqlite.prepare(`
      INSERT INTO fixtures (
        fixture_id, competition_id, home_team_id, away_team_id, kickoff_at,
        status, primary_provider, last_synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "fixture_legacy",
      "cmp_laliga",
      "team_home",
      "team_away",
      "2026-09-10T18:00:00.000Z",
      "scheduled",
      "api_football",
      "2026-08-17T00:01:00.000Z",
    );
    sqlite
      .prepare("INSERT INTO competition_sync_state (competition_id) VALUES (?)")
      .run("cmp_laliga");

    await applyMigration(sqlite, "drizzle/0005_match_quota_ledger.sql");

    assert.deepEqual(
      {
        ...sqlite
          .prepare("SELECT fixture_id, kickoff_at, status FROM fixtures WHERE fixture_id = ?")
          .get("fixture_legacy"),
      },
      {
        fixture_id: "fixture_legacy",
        kickoff_at: "2026-09-10T18:00:00.000Z",
        status: "scheduled",
      },
    );
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM teams").get().count, 2);
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM competition_sync_state").get().count,
      1,
    );
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM quota_ledger").get().count, 0);
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) AS count FROM quota_reservations").get().count,
      0,
    );
    assert.equal(
      sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = ?",
        )
        .get("quota_reservations_apply_settlement").name,
      "quota_reservations_apply_settlement",
    );
  } finally {
    sqlite.close();
  }
});

// Q cases that structurally require the 1A-6b-2 sidecar/ingest integration.
// They are asserted in tests/matches/behavior/quota-pipeline.test.mjs instead
// of this ledger-only suite; the matrix check below confirms each one has a
// corresponding integration test.
const INTEGRATION_CASES = [
  "Q-36", "Q-37", "Q-38", "Q-39", "Q-42", "Q-43", "Q-44", "Q-45",
  "Q-47", "Q-48", "Q-49", "Q-50", "Q-65", "Q-66", "Q-67",
];
const DEFERRED = new Map();

test("acceptance matrix: every Q case is Pass or Deferred", async () => {
  const all = Array.from(
    { length: 74 },
    (_, index) => `Q-${String(index + 1).padStart(2, "0")}`,
  );
  assert.equal(all.length, 74);

  for (const [id, reason] of DEFERRED) {
    assert.ok(all.includes(id), `${id} is not a real case`);
    assert.ok(reason.length > 0, `${id} needs a Deferred reason`);
  }

  const pass = all.filter((id) => !DEFERRED.has(id));
  assert.equal(pass.length, 74);
  assert.equal(DEFERRED.size, 0);
  assert.equal(pass.length + DEFERRED.size, 74);

  const pipeline = await readFile(
    path.join(ROOT, "tests/matches/behavior/quota-pipeline.test.mjs"),
    "utf8",
  );
  const ledger = await readFile(
    path.join(ROOT, "tests/matches/behavior/quota-ledger.test.mjs"),
    "utf8",
  );
  const integration = new Set(INTEGRATION_CASES);
  for (const id of all) {
    const title = new RegExp(`^test\\(["\`][^\\n]*\\b${id}\\b`, "m");
    if (integration.has(id)) {
      assert.match(
        pipeline,
        title,
        `${id} needs an integration test in quota-pipeline.test.mjs`,
      );
    } else {
      assert.match(
        ledger,
        title,
        `${id} is neither Deferred nor covered by a test in quota-ledger.test.mjs`,
      );
    }
  }
  for (const id of INTEGRATION_CASES) {
    assert.ok(all.includes(id), `${id} is not a real case`);
  }
});

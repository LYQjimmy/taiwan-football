// Phase 1A-6c — pure alert rules (runbook §6).
//
// Each test plays an observation timeline with fake timestamps: judgement
// (threshold, severity, evidence), deduplication (no repeat notifications while
// active; repeated runId ignored; escalation re-notifies), and recovery
// (one `resolved` notification, recurrence fires again).
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { startHarness } from "../support/harness.mjs";

let harness;
let alerts;

before(async () => {
  harness = await startHarness(["alertRules"]);
  alerts = harness.modules.alertRules;
});

after(async () => {
  await harness?.close();
});

const INTERVAL = 6 * 60 * 60 * 1_000;

function runObservation(overrides = {}) {
  return {
    runId: "run_001",
    ok: false,
    status: "failed",
    reason: "provider_5xx",
    sitesStatus: 200,
    windowFrom: "2026-08-17",
    windowTo: "2026-09-28",
    apiFootballRequests: 27,
    footballDataRequests: 14,
    ...overrides,
  };
}

function ledgerObservation(overrides = {}) {
  return {
    provider: "api_football",
    quotaDay: "2026-08-17",
    limitTotal: 100,
    used: 10,
    reserved: 0,
    externalUpper: 0,
    ...overrides,
  };
}

function snapshot(observedAt, overrides = {}) {
  return {
    observedAt,
    quotaDay: "2026-08-17",
    liveLease: false,
    ...overrides,
  };
}

test("ALERT-01: run failures fire immediately with safe evidence and severities", () => {
  let state = alerts.createAlertRulesState();
  const ledger = [
    ledgerObservation({ provider: "api_football", used: 20, reserved: 5 }),
    ledgerObservation({
      provider: "football_data",
      limitTotal: null,
      used: 6,
      reserved: 1,
      externalUpper: 2,
    }),
  ];

  const high = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T10:00:00.000Z", {
      runs: [
        runObservation({
          runId: "run_lease_01",
          reason: "lease_lost",
          status: "failed",
        }),
      ],
      ledger,
    }),
  );
  assert.equal(high.notifications.length, 1);
  const [fired] = high.notifications;
  assert.equal(fired.type, "fired");
  assert.equal(fired.code, "run_failed");
  assert.equal(fired.severity, "high");
  assert.deepEqual(fired.evidence, {
    runId: "run_lease_01",
    reason: "lease_lost",
    status: "failed",
    sitesStatus: 200,
    windowFrom: "2026-08-17",
    windowTo: "2026-09-28",
    apiFootballRequests: 27,
    footballDataRequests: 14,
    ledger: [
      {
        provider: "api_football",
        quotaDay: "2026-08-17",
        used: 20,
        reserved: 5,
      },
      {
        provider: "football_data",
        quotaDay: "2026-08-17",
        used: 6,
        reserved: 1,
      },
    ],
    group: "lease_conflict",
    consecutive: 1,
  });
  state = high.state;

  // A quota rejection is medium severity and fires once on its own key.
  const quota = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T10:05:00.000Z", {
      runs: [
        runObservation({
          runId: "run_quota_01",
          reason: "quota_denied",
          status: "failed",
        }),
      ],
      ledger,
    }),
  );
  assert.equal(quota.notifications.length, 1);
  assert.equal(quota.notifications[0].code, "run_failed");
  assert.equal(quota.notifications[0].severity, "medium");
  assert.equal(quota.notifications[0].evidence.group, "quota");
  state = quota.state;

  // An unknown/malicious reason and malformed fields are sanitized, not echoed.
  const sanitized = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T10:10:00.000Z", {
      runs: [
        runObservation({
          runId: "run_bad_token!",
          reason: "secret sk-live-ABC on 10.0.0.5",
          status: "weird_status",
          sitesStatus: "500",
          windowFrom: "not-a-date",
          windowTo: "x".repeat(100),
          apiFootballRequests: Number.NaN,
          footballDataRequests: 9.5,
        }),
      ],
      ledger,
    }),
  );
  assert.equal(sanitized.notifications.length, 1);
  assert.equal(sanitized.notifications[0].code, "run_failed");
  assert.equal(sanitized.notifications[0].evidence.runId, null);
  assert.equal(sanitized.notifications[0].evidence.reason, "unknown");
  assert.equal(sanitized.notifications[0].evidence.status, null);
  assert.equal(sanitized.notifications[0].evidence.sitesStatus, null);
  assert.equal(sanitized.notifications[0].evidence.windowFrom, null);
  assert.equal(sanitized.notifications[0].evidence.windowTo, null);
  assert.equal(sanitized.notifications[0].evidence.apiFootballRequests, null);
  assert.equal(sanitized.notifications[0].evidence.footballDataRequests, null);
  const serialized = JSON.stringify(sanitized.notifications);
  assert.equal(serialized.includes("sk-live-ABC"), false);
  assert.equal(serialized.includes("10.0.0.5"), false);
  assert.equal(serialized.includes("weird_status"), false);
});

test("ALERT-02: sites/ingest failures need 2 consecutive runs, dedupe and recover", () => {
  let state = alerts.createAlertRulesState();
  let result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T00:00:00.000Z", {
      runs: [runObservation({ runId: "run_1", reason: "sites_http_502" })],
    }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // Replaying the same runId is ignored entirely.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T00:05:00.000Z", {
      runs: [runObservation({ runId: "run_1", reason: "sites_http_502" })],
    }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // Second consecutive failure fires once, high severity.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T06:00:00.000Z", {
      runs: [runObservation({ runId: "run_2", reason: "ingest_failed" })],
    }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].type, "fired");
  assert.equal(result.notifications[0].code, "run_failed");
  assert.equal(result.notifications[0].severity, "high");
  assert.equal(result.notifications[0].evidence.reason, "ingest_failed");
  assert.equal(result.notifications[0].evidence.consecutive, 2);
  state = result.state;

  // Third failure updates the active alert without a second notification.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T12:00:00.000Z", {
      runs: [runObservation({ runId: "run_3", reason: "sites_network" })],
    }),
  );
  assert.deepEqual(
    result.notifications.filter((n) => n.code === "run_failed"),
    [],
    "third failure updates the active run_failed alert without a second notification",
  );
  assert.equal(result.state.active["run_failed:sites_ingest"].count, 2);
  assert.equal(result.state.active["run_failed:sites_ingest"].lastSeenAt, "2026-08-17T12:00:00.000Z");
  state = result.state;

  // A succeeded run resolves the alert exactly once.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T18:00:00.000Z", {
      runs: [runObservation({ runId: "run_4", ok: true, status: "succeeded", reason: null })],
    }),
  );
  const resolvedRun = result.notifications.filter(
    (n) => n.type === "resolved" && n.code === "run_failed",
  );
  assert.equal(resolvedRun.length, 1);
  assert.equal(resolvedRun[0].reason, "run_accepted");
  state = result.state;
  assert.deepEqual(result.state.active, {});

  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T18:05:00.000Z", {
      runs: [runObservation({ runId: "run_5", ok: true, status: "succeeded", reason: null })],
    }),
  );
  assert.deepEqual(result.notifications, [], "recovery is not repeated");
  state = result.state;

  // Recurrence after recovery needs a fresh 2-run chain and fires again.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T00:00:00.000Z", {
      quotaDay: "2026-08-18",
      runs: [runObservation({ runId: "run_6", reason: "sites_http_503" })],
    }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T06:00:00.000Z", {
      quotaDay: "2026-08-18",
      runs: [runObservation({ runId: "run_7", reason: "sites_network" })],
    }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].type, "fired");
  assert.equal(result.notifications[0].code, "run_failed");

  // A different failure class breaks the sites/ingest chain.
  state = result.state;
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T12:00:00.000Z", {
      quotaDay: "2026-08-18",
      runs: [runObservation({ runId: "run_8", reason: "provider_auth" })],
    }),
  );
  assert.equal(result.state.runFailureStreaks.sites_ingest, 0);
});

test("ALERT-03: degraded status requires 3 consecutive failed/partial summaries", () => {
  let state = alerts.createAlertRulesState();
  const failed = (runId, t) =>
    alerts.evaluateAlertRules(
      state,
      snapshot(t, {
        runs: [runObservation({ runId, reason: "provider_5xx" })],
      }),
    );

  let result = failed("run_1", "2026-08-17T00:00:00.000Z");
  state = result.state;
  assert.equal(
    result.notifications.filter((n) => n.code === "run_status_degraded").length,
    0,
  );
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T06:00:00.000Z", {
      runs: [
        runObservation({
          runId: "run_2",
          status: "partial",
          ok: true,
          reason: null,
        }),
      ],
    }),
  );
  state = result.state;
  assert.equal(
    result.notifications.filter((n) => n.code === "run_status_degraded").length,
    0,
  );
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T12:00:00.000Z", {
      runs: [
        runObservation({
          runId: "run_3",
          ok: false,
          status: "failed",
          reason: "provider_5xx",
        }),
      ],
    }),
  );
  const degraded = result.notifications.find(
    (n) => n.code === "run_status_degraded",
  );
  assert.ok(degraded, "third consecutive degraded status fires");
  assert.equal(degraded.severity, "medium");
  assert.equal(degraded.evidence.consecutive, 3);
  state = result.state;

  // Mutation: second alert is deduped while active.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T18:00:00.000Z", {
      runs: [
        runObservation({
          runId: "run_4",
          ok: true,
          status: "partial",
          reason: null,
        }),
      ],
    }),
  );
  state = result.state;
  assert.equal(
    result.notifications.filter((n) => n.code === "run_status_degraded").length,
    0,
  );

  // Recovery: succeeded resets the chain and resolves.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T00:00:00.000Z", {
      runs: [
        runObservation({
          runId: "run_5",
          ok: true,
          status: "succeeded",
          reason: null,
        }),
      ],
    }),
  );
  state = result.state;
  assert.equal(result.state.degradedStatusStreak, 0);
  assert.equal(
    result.notifications.some(
      (n) => n.type === "resolved" && n.code === "run_status_degraded",
    ),
    true,
  );

  // Two new degraded runs alone do not re-fire.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T06:00:00.000Z", {
      runs: [
        runObservation({ runId: "run_6", ok: true, status: "partial", reason: null }),
      ],
    }),
  );
  state = result.state;
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T12:00:00.000Z", {
      runs: [runObservation({ runId: "run_7", ok: false, status: "failed" })],
    }),
  );
  assert.equal(
    result.notifications.filter((n) => n.code === "run_status_degraded").length,
    0,
  );
});

test("ALERT-04: reserved without a live lease alerts only after one full interval", () => {
  let state = alerts.createAlertRulesState();
  const ledger = [ledgerObservation({ used: 10, reserved: 5, openReservations: 3 })];

  let result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T00:00:00.000Z", { ledger, liveLease: false }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // Half an interval later: still no alert.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T03:00:00.000Z", { ledger, liveLease: false }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // One full schedule interval later: fires medium once.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T06:00:00.000Z", { ledger, liveLease: false }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].code, "reserved_without_lease");
  assert.equal(result.notifications[0].severity, "medium");
  assert.equal(result.notifications[0].evidence.provider, "api_football");
  assert.equal(result.notifications[0].evidence.reserved, 5);
  assert.equal(result.notifications[0].evidence.openReservations, 3);
  assert.equal(result.notifications[0].evidence.noLiveLease, true);
  state = result.state;

  // Repeated observations stay silent while active.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T07:00:00.000Z", { ledger, liveLease: false }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // A live lease with the same hold is not an alert condition and resolves.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T08:00:00.000Z", { ledger, liveLease: true }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].type, "resolved");
  assert.equal(result.notifications[0].code, "reserved_without_lease");
  assert.equal(result.notifications[0].reason, "condition_cleared");
  state = result.state;

  // After the lease disappears the sustain timer starts over; not immediate.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T09:00:00.000Z", { ledger, liveLease: false }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T15:00:00.000Z", { ledger, liveLease: false }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].type, "fired");
  state = result.state;

  // Ledger reserved returning to 0 recovers.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T16:00:00.000Z", {
      ledger: [ledgerObservation({ used: 10, reserved: 0 })],
      liveLease: false,
    }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].type, "resolved");

  // A different quota day's hold never trips the current-day rule.
  result = alerts.evaluateAlertRules(
    alerts.createAlertRulesState(),
    snapshot("2026-08-17T16:00:00.000Z", {
      ledger: [ledgerObservation({ quotaDay: "2026-08-16", reserved: 9 })],
      liveLease: false,
    }),
  );
  assert.deepEqual(result.notifications, []);
});

test("ALERT-05: usage above 80% and ledger integrity flags fire and recover", () => {
  let state = alerts.createAlertRulesState();
  // Exactly 80% is not "超過 80%".
  let result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T06:00:00.000Z", {
      ledger: [ledgerObservation({ used: 70, reserved: 8, externalUpper: 2, limitTotal: 100 })],
    }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // 81% across used + reserved + external_upper fires once; repeated eval dedupes.
  const highLedger = [
    ledgerObservation({ used: 70, reserved: 9, externalUpper: 2, limitTotal: 100 }),
  ];
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T07:00:00.000Z", { ledger: highLedger }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].code, "quota_usage_high");
  assert.equal(result.notifications[0].severity, "medium");
  assert.equal(result.notifications[0].evidence.committed, 81);
  assert.equal(result.notifications[0].evidence.ratio, 0.81);
  state = result.state;

  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T08:00:00.000Z", { ledger: highLedger }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // A rate-only provider with no limit is never usage-alerted.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T08:30:00.000Z", {
      ledger: [
        ledgerObservation({ used: 70, reserved: 9, externalUpper: 2, limitTotal: 100 }),
        ledgerObservation({
          provider: "football_data",
          limitTotal: null,
          used: 500,
        }),
      ],
    }),
  );
  assert.deepEqual(result.notifications, []);

  // Dropping back to <=80% resolves once.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T09:00:00.000Z", {
      ledger: [ledgerObservation({ used: 60, reserved: 5, externalUpper: 0 })],
    }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].type, "resolved");
  assert.equal(result.notifications[0].code, "quota_usage_high");
  state = result.state;

  // overcommitted / counter_mismatch are high and deduped per provider.
  const integrityLedger = [
    ledgerObservation({ used: 90, reserved: 20, overcommitted: true }),
    ledgerObservation({
      provider: "football_data",
      limitTotal: null,
      used: 6,
      counterMismatch: true,
    }),
  ];
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T10:00:00.000Z", { ledger: integrityLedger }),
  );
  const integrity = result.notifications.filter(
    (n) => n.code === "ledger_integrity",
  );
  assert.equal(integrity.length, 2);
  assert.equal(integrity.every((n) => n.severity === "high"), true);
  assert.equal(integrity[0].evidence.overcommitted, true);
  assert.equal(integrity[1].evidence.counterMismatch, true);
  state = result.state;

  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T11:00:00.000Z", { ledger: integrityLedger }),
  );
  assert.deepEqual(result.notifications, [], "integrity alerts are deduped");
  state = result.state;

  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T12:00:00.000Z", {
      ledger: [ledgerObservation({ used: 10, reserved: 0, externalUpper: 0 })],
    }),
  );
  const resolved = result.notifications.filter(
    (n) => n.type === "resolved" && n.code === "ledger_integrity",
  );
  assert.equal(resolved.length, 2);
});

test("ALERT-06: drift uses data-received semantics, ignores normal partial, and recovers", () => {
  let state = alerts.createAlertRulesState();
  // Normal partial: fixtures ahead of last_succeeded_at (not modelled) but
  // equal to last_data_received_at -> never alert, even when very old.
  let result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T20:00:00.000Z", {
      drift: [
        {
          competitionId: "cmp_normal_partial",
          newestFixtureAt: "2026-08-17T10:00:00.000Z",
          lastDataReceivedAt: "2026-08-17T10:00:00.000Z",
        },
      ],
    }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // Real drift within grace (one schedule interval + 1h grace) does not alert.
  const drift = {
    competitionId: "cmp_drift",
    newestFixtureAt: "2026-08-17T10:00:00.000Z",
    lastDataReceivedAt: "2026-08-17T09:00:00.000Z",
  };
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T16:30:00.000Z", { drift: [drift] }),
  );
  assert.deepEqual(result.notifications, [], "within interval + grace");
  state = result.state;

  // Past interval + grace fires medium once with evidence.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T17:00:00.001Z", { drift: [drift] }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].code, "fixture_drift");
  assert.equal(result.notifications[0].severity, "medium");
  assert.equal(result.notifications[0].evidence.competitionId, "cmp_drift");
  assert.equal(result.notifications[0].evidence.newestFixtureAt, "2026-08-17T10:00:00.000Z");
  assert.equal(result.notifications[0].evidence.lastDataReceivedAt, "2026-08-17T09:00:00.000Z");
  assert.equal(result.notifications[0].evidence.thresholdMs, INTERVAL + 60 * 60 * 1_000);
  state = result.state;

  // Repeated observation dedupes.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T18:00:00.000Z", { drift: [drift] }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // No state row (lastDataReceivedAt null) is drift as well.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T19:00:00.000Z", {
      drift: [
        drift,
        {
          competitionId: "cmp_no_state",
          newestFixtureAt: "2026-08-17T08:00:00.000Z",
          lastDataReceivedAt: null,
        },
      ],
    }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].evidence.competitionId, "cmp_no_state");
  assert.equal(result.notifications[0].evidence.lastDataReceivedAt, null);
  state = result.state;

  // A catch-up sync (received now, newest fixture older) clears both.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T20:00:00.000Z", { drift: [] }),
  );
  const resolved = result.notifications.filter(
    (n) => n.type === "resolved" && n.code === "fixture_drift",
  );
  assert.equal(resolved.length, 2);
  assert.equal(resolved.every((n) => n.reason === "drift_cleared"), true);
  state = result.state;

  // A healed item (received timestamp caught up) does not keep the alert.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T21:00:00.000Z", {
      drift: [
        {
          competitionId: "cmp_drift",
          newestFixtureAt: "2026-08-17T10:00:00.000Z",
          lastDataReceivedAt: "2026-08-17T20:00:00.000Z",
        },
      ],
    }),
  );
  assert.deepEqual(result.notifications, []);
});

test("ALERT-07: public lastSyncedAt staleness needs 2 consecutive observations and recovers", () => {
  let state = alerts.createAlertRulesState();
  const stalePublic = [
    { competitionId: "cmp_premier_league", lastSyncedAt: "2026-08-17T00:00:00.000Z" },
  ];

  // Fresh (age <= 12h): no alert, even over many observations.
  let result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T10:00:00.000Z", {
      publicSync: [
        { competitionId: "cmp_premier_league", lastSyncedAt: "2026-08-17T00:00:00.000Z" },
      ],
    }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // First stale observation (13h) records the streak, no alert yet.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T13:00:00.000Z", { publicSync: stalePublic }),
  );
  assert.deepEqual(result.notifications, []);
  assert.equal(result.state.publicStale.cmp_premier_league.consecutive, 1);
  state = result.state;

  // Same-observation double evaluation is not a second consecutive schedule.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T13:00:00.000Z", { publicSync: stalePublic }),
  );
  assert.deepEqual(result.notifications, []);
  assert.equal(result.state.publicStale.cmp_premier_league.consecutive, 1);
  state = result.state;

  // Second consecutive scheduled observation fires medium once.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T19:00:00.000Z", { publicSync: stalePublic }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].code, "public_last_synced_stale");
  assert.equal(result.notifications[0].severity, "medium");
  assert.equal(result.notifications[0].evidence.competitionId, "cmp_premier_league");
  assert.equal(result.notifications[0].evidence.consecutive, 2);
  state = result.state;

  // Still stale on the next schedule: deduped.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T01:00:00.000Z", {
      quotaDay: "2026-08-18",
      publicSync: stalePublic,
    }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // A fresh lastSyncedAt resolves and resets the consecutive counter.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T07:00:00.000Z", {
      quotaDay: "2026-08-18",
      publicSync: [
        {
          competitionId: "cmp_premier_league",
          lastSyncedAt: "2026-08-18T06:00:00.000Z",
        },
      ],
    }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].type, "resolved");
  assert.equal(result.notifications[0].reason, "synced_or_fresh");
  assert.equal(result.state.publicStale.cmp_premier_league.consecutive, 0);
  state = result.state;

  // One stale observation after recovery is not enough to re-fire.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T13:00:00.000Z", {
      quotaDay: "2026-08-18",
      publicSync: stalePublic,
    }),
  );
  assert.deepEqual(result.notifications, []);
  assert.equal(result.state.publicStale.cmp_premier_league.consecutive, 1);
});

test("ALERT-08: missing lastSyncedAt uses sustained observation and repeated state is stable", () => {
  let state = alerts.createAlertRulesState();
  const nullPublic = [{ competitionId: "cmp_new", lastSyncedAt: null }];
  let result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T00:00:00.000Z", { publicSync: nullPublic }),
  );
  assert.deepEqual(result.notifications, []);
  state = result.state;

  // Before 12h elapsed the observation is not stale at all.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T06:00:00.000Z", { publicSync: nullPublic }),
  );
  assert.deepEqual(result.notifications, []);
  assert.equal(result.state.publicStale.cmp_new.consecutive, 0);
  state = result.state;

  // First stale observation (18h) starts the consecutive count, no alert yet.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-17T18:00:00.000Z", { publicSync: nullPublic }),
  );
  assert.deepEqual(result.notifications, []);
  assert.equal(result.state.publicStale.cmp_new.consecutive, 1);
  state = result.state;

  // Second consecutive stale schedule fires medium with a null timestamp.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T00:00:00.000Z", {
      quotaDay: "2026-08-18",
      publicSync: nullPublic,
    }),
  );
  const fired = result.notifications.find(
    (n) => n.code === "public_last_synced_stale",
  );
  assert.ok(fired, "null lastSyncedAt sustained past 12h on 2nd stale schedule fires");
  assert.equal(fired.evidence.lastSyncedAt, null);
  state = result.state;

  // A competition disappearing from the snapshot is not left alerting forever.
  result = alerts.evaluateAlertRules(
    state,
    snapshot("2026-08-18T06:00:00.000Z", {
      quotaDay: "2026-08-18",
      publicSync: [],
    }),
  );
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].type, "resolved");
  assert.equal(result.notifications[0].code, "public_last_synced_stale");

  // Invalid observedAt is rejected rather than silently accepted.
  assert.throws(
    () => alerts.evaluateAlertRules(undefined, snapshot("not-a-timestamp")),
    TypeError,
  );
});

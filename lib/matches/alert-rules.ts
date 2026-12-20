/**
 * Phase 1A-6c — pure quota/run alert rules.
 *
 * The rules mirror runbook §6 (alert conditions) and are deliberately pure:
 * `evaluateAlertRules(previousState, snapshot)` returns the next state plus
 * deduplicated notifications. No database, clock or network access lives here;
 * callers feed one observation snapshot per evaluation.
 *
 * Three properties are first-class:
 *
 *   * **Judgement** — each rule maps its evidence to a condition and severity
 *     (single-run failures, two consecutive Sites/ingest failures, three
 *     consecutive degraded run statuses, excess usage, ledger integrity flags,
 *     a sustained reservation hold without a live lease, guarded-tail drift,
 *     and a public `lastSyncedAt` that stopped advancing).
 *   * **Deduplication** — an active alert is delivered once when it activates.
 *     Re-observing the same failure updates its count/evidence but does not
 *     send another notification (and replaying the same `runId` is ignored).
 *   * **Recovery** — each rule names its recovery condition (next accepted run,
 *     a succeeded run, a cleared ledger flag/ratio/day rollover, a healed
 *     competition, a fresh `lastSyncedAt`). Clearing an active alert emits a
 *     single `resolved` notification; a recurrence after resolution is a new
 *     activation and is delivered again.
 *
 * Evidence is sanitized to safe tokens/numbers/dates only. Reasons that do not
 * look like an internal code become `"unknown"`; raw provider messages, tags
 * and secrets are never copied into an alert.
 */

export type AlertSeverity = "high" | "medium";

export type AlertCode =
  | "run_failed"
  | "run_status_degraded"
  | "reserved_without_lease"
  | "quota_usage_high"
  | "ledger_integrity"
  | "fixture_drift"
  | "public_last_synced_stale";

export type AlertThresholds = {
  /** One scheduled run interval (default 6 h; the cron cadence). */
  scheduleIntervalMs: number;
  /** Extra grace before guarded-tail drift alerts. */
  driftGraceMs: number;
  /** Public `lastSyncedAt` must be older than this. */
  publicStaleMs: number;
  /** Ledger committed ratio that triggers the usage warning. */
  quotaWarnRatio: number;
  /** Consecutive failed/partial run summaries before the status alert. */
  degradedRunConsecutive: number;
  /** Consecutive Sites/ingest transport failures before the high alert. */
  sitesIngestConsecutive: number;
  /** Consecutive stale observations before the public staleness alert. */
  publicStaleConsecutive: number;
};

export const DEFAULT_ALERT_THRESHOLDS: AlertThresholds = {
  scheduleIntervalMs: 6 * 60 * 60 * 1_000,
  driftGraceMs: 60 * 60 * 1_000,
  publicStaleMs: 12 * 60 * 60 * 1_000,
  quotaWarnRatio: 0.8,
  degradedRunConsecutive: 3,
  sitesIngestConsecutive: 2,
  publicStaleConsecutive: 2,
};

export type AlertRunObservation = {
  runId: string;
  ok: boolean;
  status?: "succeeded" | "partial" | "failed" | string | null;
  reason?: string | null;
  sitesStatus?: number | null;
  windowFrom?: string | null;
  windowTo?: string | null;
  apiFootballRequests?: number | null;
  footballDataRequests?: number | null;
};

export type AlertLedgerObservation = {
  provider: string;
  quotaDay: string;
  limitTotal: number | null;
  used: number;
  reserved: number;
  externalUpper: number;
  overcommitted?: boolean;
  counterMismatch?: boolean;
  openReservations?: number | null;
};

export type AlertDriftObservation = {
  competitionId: string;
  newestFixtureAt: string;
  lastDataReceivedAt: string | null;
};

export type AlertPublicSyncObservation = {
  competitionId: string;
  lastSyncedAt: string | null;
};

export type AlertSnapshot = {
  observedAt: string;
  quotaDay: string;
  runs?: readonly AlertRunObservation[];
  ledger?: readonly AlertLedgerObservation[];
  liveLease: boolean;
  drift?: readonly AlertDriftObservation[];
  publicSync?: readonly AlertPublicSyncObservation[];
};

export type AlertEvidence = Record<string, unknown>;

export type ActiveAlert = {
  key: string;
  code: AlertCode;
  severity: AlertSeverity;
  firstSeenAt: string;
  lastSeenAt: string;
  count: number;
  evidence: AlertEvidence;
};

export type AlertRulesState = {
  version: 1;
  active: Record<string, ActiveAlert>;
  runFailureStreaks: Record<string, number>;
  degradedStatusStreak: number;
  sustainedSince: Record<string, string>;
  publicStale: Record<
    string,
    { consecutive: number; lastObservedAt: string | null }
  >;
  seenRunIds: string[];
  lastObservedAt: string | null;
};

export type AlertNotification =
  | {
      type: "fired";
      key: string;
      code: AlertCode;
      severity: AlertSeverity;
      at: string;
      evidence: AlertEvidence;
    }
  | {
      type: "resolved";
      key: string;
      code: AlertCode;
      severity: AlertSeverity;
      at: string;
      reason: string;
    };

export function createAlertRulesState(): AlertRulesState {
  return {
    version: 1,
    active: {},
    runFailureStreaks: {},
    degradedStatusStreak: 0,
    sustainedSince: {},
    publicStale: {},
    seenRunIds: [],
    lastObservedAt: null,
  };
}

const MAX_SEEN_RUN_IDS = 200;

const LEASE_CONFLICT_REASONS = new Set([
  "lease_lost",
  "lease_expired",
  "run_conflict",
  "sync_in_progress",
]);
const QUOTA_REASONS = new Set([
  "quota_denied",
  "quota_unknown",
  "cap_exceeded",
]);
const SITES_INGEST_REASONS = new Set([
  "sites_network",
  "ingest_failed",
]);

type RunFailureGroup = "lease_conflict" | "quota" | "sites_ingest" | "other";

function classifyRunFailure(reason: string | null): RunFailureGroup {
  if (reason && LEASE_CONFLICT_REASONS.has(reason)) return "lease_conflict";
  if (reason && QUOTA_REASONS.has(reason)) return "quota";
  if (
    reason &&
    (SITES_INGEST_REASONS.has(reason) || /^sites_http_\d+$/.test(reason))
  ) {
    return "sites_ingest";
  }
  return "other";
}

function safeReason(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return "unknown";
  const token = value.trim();
  return /^[a-z0-9_]{1,64}$/.test(token) ? token : "unknown";
}

function safeToken(value: unknown, max = 80): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim();
  return token.length > 0 &&
    token.length <= max &&
    /^[A-Za-z0-9_.:-]+$/.test(token)
    ? token
    : null;
}

function safeDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim();
  return token.length > 0 &&
    token.length <= 40 &&
    !Number.isNaN(Date.parse(token))
    ? token
    : null;
}

function safeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function safeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function cloneState(state: AlertRulesState): AlertRulesState {
  return JSON.parse(JSON.stringify(state)) as AlertRulesState;
}

/** Sanitize a run observation to the fields an alert may carry. */
export function buildRunAlertEvidence(
  run: AlertRunObservation,
  ledgerSummary: AlertEvidence[],
): AlertEvidence {
  const status =
    run.status === "succeeded" ||
    run.status === "partial" ||
    run.status === "failed"
      ? run.status
      : null;
  return {
    runId: safeToken(run.runId),
    reason: safeReason(run.reason),
    status,
    sitesStatus: safeInt(run.sitesStatus),
    windowFrom: safeDate(run.windowFrom),
    windowTo: safeDate(run.windowTo),
    apiFootballRequests: safeInt(run.apiFootballRequests),
    footballDataRequests: safeInt(run.footballDataRequests),
    ledger: ledgerSummary,
  };
}

function currentDayLedgerEvidence(input: AlertSnapshot): AlertEvidence[] {
  return (input.ledger ?? [])
    .filter((entry) => entry.quotaDay === input.quotaDay)
    .slice(0, 4)
    .map((entry) => ({
      provider: safeToken(entry.provider) ?? "unknown",
      quotaDay: safeToken(entry.quotaDay),
      used: safeNumber(entry.used) ?? 0,
      reserved: safeNumber(entry.reserved) ?? 0,
    }));
}

export function evaluateAlertRules(
  previous: AlertRulesState | undefined,
  snapshot: AlertSnapshot,
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): { state: AlertRulesState; notifications: AlertNotification[] } {
  const observedAt = snapshot.observedAt;
  const nowMs = Date.parse(observedAt);
  if (Number.isNaN(nowMs)) {
    throw new TypeError("observedAt must be a valid timestamp");
  }
  const next = previous ? cloneState(previous) : createAlertRulesState();
  const notifications: AlertNotification[] = [];
  const ledgerSummary = currentDayLedgerEvidence(snapshot);

  const activate = (
    key: string,
    code: AlertCode,
    severity: AlertSeverity,
    evidence: AlertEvidence,
  ) => {
    const existing = next.active[key];
    if (!existing) {
      next.active[key] = {
        key,
        code,
        severity,
        firstSeenAt: observedAt,
        lastSeenAt: observedAt,
        count: 1,
        evidence,
      };
      notifications.push({
        type: "fired",
        key,
        code,
        severity,
        at: observedAt,
        evidence,
      });
      return;
    }
    existing.lastSeenAt = observedAt;
    existing.evidence = evidence;
    existing.count += 1;
    const escalated =
      existing.severity === "medium" && severity === "high";
    if (escalated) {
      existing.severity = severity;
      notifications.push({
        type: "fired",
        key,
        code,
        severity,
        at: observedAt,
        evidence,
      });
    }
  };

  const resolveMatching = (
    predicate: (alert: ActiveAlert) => boolean,
    reason: string,
  ) => {
    for (const [key, alert] of Object.entries(next.active)) {
      if (!predicate(alert)) continue;
      delete next.active[key];
      notifications.push({
        type: "resolved",
        key,
        code: alert.code,
        severity: alert.severity,
        at: observedAt,
        reason,
      });
    }
  };

  /* ---------------------------------------------------------------------- */
  /* Run summary rules                                                       */
  /* ---------------------------------------------------------------------- */

  const seenRuns = new Set(next.seenRunIds);
  for (const run of snapshot.runs ?? []) {
    const token = safeToken(run.runId);
    if (token && seenRuns.has(token)) continue;
    if (token) {
      seenRuns.add(token);
      next.seenRunIds.push(token);
      if (next.seenRunIds.length > MAX_SEEN_RUN_IDS) {
        next.seenRunIds = next.seenRunIds.slice(-MAX_SEEN_RUN_IDS);
      }
    }

    const evidence = buildRunAlertEvidence(run, ledgerSummary);
    const status = evidence.status;
    const ok = run.ok === true;

    if (!ok) {
      const reason = safeReason(run.reason);
      const group = classifyRunFailure(reason);
      // A different failure class or a success breaks the consecutive chain.
      for (const key of Object.keys(next.runFailureStreaks)) {
        if (key !== group) next.runFailureStreaks[key] = 0;
      }
      const streak = (next.runFailureStreaks[group] ?? 0) + 1;
      next.runFailureStreaks[group] = streak;

      const severity: AlertSeverity =
        group === "quota" ? "medium" : "high";
      const required =
        group === "sites_ingest" ? thresholds.sitesIngestConsecutive : 1;
      if (streak >= required) {
        activate(`run_failed:${group}`, "run_failed", severity, {
          ...evidence,
          group,
          consecutive: streak,
        });
      }
    } else {
      // Recovery: an accepted Ingest run clears every single-run failure alert.
      resolveMatching((alert) => alert.code === "run_failed", "run_accepted");
      for (const key of Object.keys(next.runFailureStreaks)) {
        next.runFailureStreaks[key] = 0;
      }
    }

    if (status === "failed" || status === "partial") {
      next.degradedStatusStreak += 1;
      if (next.degradedStatusStreak >= thresholds.degradedRunConsecutive) {
        activate("run_status_degraded", "run_status_degraded", "medium", {
          ...evidence,
          consecutive: next.degradedStatusStreak,
        });
      }
    } else {
      next.degradedStatusStreak = 0;
      resolveMatching(
        (alert) => alert.code === "run_status_degraded",
        "run_success",
      );
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Ledger / reservation rules (current UTC quota day only)                 */
  /* ---------------------------------------------------------------------- */

  const reservedKeys = new Set<string>();
  for (const entry of snapshot.ledger ?? []) {
    if (entry.quotaDay !== snapshot.quotaDay) continue;
    const provider = safeToken(entry.provider) ?? "unknown";
    const key = `reserved_without_lease:${provider}:${snapshot.quotaDay}`;
    if (!(entry.reserved > 0 && !snapshot.liveLease)) {
      delete next.sustainedSince[key];
      continue;
    }
    reservedKeys.add(key);
    const since = next.sustainedSince[key] ?? observedAt;
    next.sustainedSince[key] = since;
    const sustainedMs = nowMs - Date.parse(since);
    if (sustainedMs >= thresholds.scheduleIntervalMs) {
      activate(key, "reserved_without_lease", "medium", {
        provider,
        quotaDay: snapshot.quotaDay,
        used: safeNumber(entry.used) ?? 0,
        reserved: safeNumber(entry.reserved) ?? 0,
        openReservations: safeNumber(entry.openReservations) ?? null,
        noLiveLease: true,
        sustainedMs,
      });
    }
  }
  for (const key of Object.keys(next.sustainedSince)) {
    if (
      key.startsWith("reserved_without_lease:") &&
      !reservedKeys.has(key)
    ) {
      delete next.sustainedSince[key];
    }
  }
  resolveMatching(
    (alert) =>
      alert.code === "reserved_without_lease" && !reservedKeys.has(alert.key),
    "condition_cleared",
  );

  const highUsageKeys = new Set<string>();
  for (const entry of snapshot.ledger ?? []) {
    if (entry.quotaDay !== snapshot.quotaDay) continue;
    const provider = safeToken(entry.provider) ?? "unknown";
    const limit = entry.limitTotal;
    const committed = entry.used + entry.reserved + entry.externalUpper;
    if (
      typeof limit !== "number" ||
      limit <= 0 ||
      committed / limit <= thresholds.quotaWarnRatio
    ) {
      continue;
    }
    const key = `quota_usage_high:${provider}:${snapshot.quotaDay}`;
    highUsageKeys.add(key);
    activate(key, "quota_usage_high", "medium", {
      provider,
      quotaDay: snapshot.quotaDay,
      limitTotal: limit,
      used: entry.used,
      reserved: entry.reserved,
      externalUpper: entry.externalUpper,
      committed,
      ratio: Math.round((committed / limit) * 10_000) / 10_000,
    });
  }
  resolveMatching(
    (alert) =>
      alert.code === "quota_usage_high" && !highUsageKeys.has(alert.key),
    "condition_cleared",
  );

  const integrityKeys = new Set<string>();
  for (const entry of snapshot.ledger ?? []) {
    if (entry.quotaDay !== snapshot.quotaDay) continue;
    const overcommitted = entry.overcommitted === true;
    const counterMismatch = entry.counterMismatch === true;
    if (!overcommitted && !counterMismatch) continue;
    const provider = safeToken(entry.provider) ?? "unknown";
    const key = `ledger_integrity:${provider}:${snapshot.quotaDay}`;
    integrityKeys.add(key);
    activate(key, "ledger_integrity", "high", {
      provider,
      quotaDay: snapshot.quotaDay,
      overcommitted,
      counterMismatch,
      limitTotal: safeNumber(entry.limitTotal),
      used: safeNumber(entry.used) ?? 0,
      reserved: safeNumber(entry.reserved) ?? 0,
      externalUpper: safeNumber(entry.externalUpper) ?? 0,
    });
  }
  resolveMatching(
    (alert) =>
      alert.code === "ledger_integrity" && !integrityKeys.has(alert.key),
    "condition_cleared",
  );

  /* ---------------------------------------------------------------------- */
  /* Fixture drift (never derived from last_succeeded_at)                    */
  /* ---------------------------------------------------------------------- */

  const driftKeys = new Set<string>();
  const driftThresholdMs =
    thresholds.scheduleIntervalMs + thresholds.driftGraceMs;
  for (const item of snapshot.drift ?? []) {
    const competitionId = safeToken(item.competitionId);
    const newest = safeDate(item.newestFixtureAt);
    if (!competitionId || !newest) continue;
    const newestMs = Date.parse(newest);
    const receivedMs =
      item.lastDataReceivedAt === null || item.lastDataReceivedAt === undefined
        ? null
        : Date.parse(item.lastDataReceivedAt);
    // A normal partial sync has newest <= last_data_received_at (even while
    // last_succeeded_at lags) and is explicitly not drift.
    const isDrift =
      receivedMs === null || Number.isNaN(receivedMs)
        ? true
        : newestMs > receivedMs;
    if (!isDrift) continue;
    const ageMs = nowMs - newestMs;
    if (ageMs <= driftThresholdMs) continue;
    const key = `fixture_drift:${competitionId}`;
    driftKeys.add(key);
    activate(key, "fixture_drift", "medium", {
      competitionId,
      newestFixtureAt: newest,
      lastDataReceivedAt:
        receivedMs === null || Number.isNaN(receivedMs)
          ? null
          : safeDate(item.lastDataReceivedAt),
      driftAgeMs: ageMs,
      thresholdMs: driftThresholdMs,
    });
  }
  resolveMatching(
    (alert) => alert.code === "fixture_drift" && !driftKeys.has(alert.key),
    "drift_cleared",
  );

  /* ---------------------------------------------------------------------- */
  /* Public lastSyncedAt staleness                                           */
  /* ---------------------------------------------------------------------- */

  const publicKeys = new Set<string>();
  const seenCompetitions = new Set<string>();
  for (const item of snapshot.publicSync ?? []) {
    const competitionId = safeToken(item.competitionId);
    if (!competitionId) continue;
    seenCompetitions.add(competitionId);
    const tracker = next.publicStale[competitionId] ?? {
      consecutive: 0,
      lastObservedAt: null,
    };
    const lastSyncedAt = safeDate(item.lastSyncedAt);
    let ageMs: number | null = null;
    let stale = false;
    const sinceKey = `public_stale_since:${competitionId}`;
    if (lastSyncedAt) {
      delete next.sustainedSince[sinceKey];
      ageMs = nowMs - Date.parse(lastSyncedAt);
      stale = ageMs > thresholds.publicStaleMs;
    } else {
      const since = next.sustainedSince[sinceKey] ?? observedAt;
      next.sustainedSince[sinceKey] = since;
      ageMs = nowMs - Date.parse(since);
      stale = ageMs > thresholds.publicStaleMs;
    }
    if (stale) {
      if (tracker.lastObservedAt !== observedAt) {
        tracker.consecutive += 1;
        tracker.lastObservedAt = observedAt;
      }
    } else {
      tracker.consecutive = 0;
      tracker.lastObservedAt = observedAt;
    }
    next.publicStale[competitionId] = tracker;
    if (stale && tracker.consecutive >= thresholds.publicStaleConsecutive) {
      const key = `public_stale:${competitionId}`;
      publicKeys.add(key);
      activate(key, "public_last_synced_stale", "medium", {
        competitionId,
        lastSyncedAt,
        ageMs,
        consecutive: tracker.consecutive,
      });
    }
  }
  for (const competitionId of Object.keys(next.publicStale)) {
    if (!seenCompetitions.has(competitionId)) {
      delete next.publicStale[competitionId];
      delete next.sustainedSince[`public_stale_since:${competitionId}`];
    }
  }
  resolveMatching(
    (alert) =>
      alert.code === "public_last_synced_stale" && !publicKeys.has(alert.key),
    "synced_or_fresh",
  );

  next.lastObservedAt = observedAt;
  return { state: next, notifications };
}

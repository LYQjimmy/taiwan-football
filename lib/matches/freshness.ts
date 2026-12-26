/**
 * Pure match-data freshness evaluation shared across public pages and the
 * private operations console. Deterministic (takes explicit `nowMs`) so SSR
 * and client hydration never diverge.
 */

export type MatchFreshnessState =
  | "fresh"
  | "aging"
  | "stale"
  | "partial_only"
  | "never_synced";

export type MatchFreshnessAssessment = {
  state: MatchFreshnessState;
  staleOver24h: boolean;
  ageHours: number | null;
  labelZh: string;
  hintZh: string | null;
};

const HOUR_MS = 60 * 60 * 1_000;
const AGING_THRESHOLD_MS = 12 * HOUR_MS;
const STALE_THRESHOLD_MS = 24 * HOUR_MS;

export function evaluateMatchFreshness(
  lastSyncedAt: string | null,
  lastDataReceivedAt: string | null,
  nowMs: number,
): MatchFreshnessAssessment {
  if (!lastSyncedAt) {
    if (lastDataReceivedAt && Number.isFinite(Date.parse(lastDataReceivedAt))) {
      const ageMs = Math.max(0, nowMs - Date.parse(lastDataReceivedAt));
      return {
        state: "partial_only",
        staleOver24h: ageMs > STALE_THRESHOLD_MS,
        ageHours: Math.floor(ageMs / HOUR_MS),
        labelZh: "僅部分更新",
        hintZh: "尚未完成完整同步，目前僅顯示部分資料，賽程可能不完整，請以主辦單位公告為準。",
      };
    }
    return {
      state: "never_synced",
      staleOver24h: false,
      ageHours: null,
      labelZh: "尚未同步",
      hintZh: "尚未完成首次完整同步，請以主辦單位公告為準。",
    };
  }

  const syncedMs = Date.parse(lastSyncedAt);
  if (!Number.isFinite(syncedMs)) {
    return {
      state: "never_synced",
      staleOver24h: false,
      ageHours: null,
      labelZh: "時間格式異常",
      hintZh: "同步時間無法判讀，請以主辦單位公告為準。",
    };
  }

  const ageMs = Math.max(0, nowMs - syncedMs);
  const ageHours = Math.floor(ageMs / HOUR_MS);

  if (ageMs > STALE_THRESHOLD_MS) {
    return {
      state: "stale",
      staleOver24h: true,
      ageHours,
      labelZh: "超過 24 小時未完整同步",
      hintZh: "距上次完整同步已超過 24 小時，請以主辦單位公告為準。",
    };
  }

  if (ageMs > AGING_THRESHOLD_MS) {
    return {
      state: "aging",
      staleOver24h: false,
      ageHours,
      labelZh: "超過 12 小時未更新",
      hintZh: null,
    };
  }

  return {
    state: "fresh",
    staleOver24h: false,
    ageHours,
    labelZh: "正常",
    hintZh: null,
  };
}

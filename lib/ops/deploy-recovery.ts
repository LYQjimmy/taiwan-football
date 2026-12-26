/**
 * AG-02 Deployment Preflight & Failure/Rollback Decision Engine.
 *
 * Pure, deterministic helpers with zero network calls and zero secret output.
 * Enforces fail-closed stops for migration failures, partial deployments,
 * version drift, and route/cron/binding isolation breaches.
 */

export type WorkerRole = "site" | "matches" | "news";

export type DeploymentTargetOutcome = {
  role: WorkerRole;
  attempted: boolean;
  succeeded: boolean;
  previousVersionId: string | null;
  expectedVersionId: string | null;
  observedVersionId: string | null;
  previousVersionSafe: boolean;
  errorCode?: string | null;
};

export type DeploymentRecoveryInput = {
  migrationAttempted: boolean;
  migrationSucceeded: boolean;
  targets: readonly DeploymentTargetOutcome[];
  isolationDriftDetected?: boolean;
  driftReasons?: readonly string[];
};

export type RollbackStep = {
  order: number;
  role: WorkerRole;
  targetVersionId: string;
  command: string;
};

export type DeploymentRecoveryDecision = {
  verdict:
    | "PROCEED_TO_ACCEPTANCE"
    | "STOP_MIGRATION_FAILED"
    | "STOP_AND_ROLLBACK"
    | "HOLD_AND_ISOLATE";
  safeToContinue: boolean;
  forbidDownwardMigration: boolean;
  reasons: string[];
  rollbackSteps: RollbackStep[];
  manualActions: string[];
};

const UUID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX40_RE = /^[a-f0-9]{40}$/;
const HEX32_RE = /^[a-f0-9]{32}$/;
const LOCAL_PLACEHOLDER_DB = "00000000-0000-4000-8000-000000000000";

// Always roll back sidecars before the main site so scheduled/ingest callers
// never hit an older site contract while rolling back.
const ROLLBACK_ORDER: readonly WorkerRole[] = ["news", "matches", "site"];

export function evaluateDeploymentRecovery(
  input: DeploymentRecoveryInput,
): DeploymentRecoveryDecision {
  const reasons: string[] = [];
  const manualActions: string[] = [];

  if (input.isolationDriftDetected) {
    reasons.push(
      ...(input.driftReasons?.length
        ? input.driftReasons
        : ["isolation_drift_detected"]),
    );
    manualActions.push(
      "立即停用所有公開路由與 Cron，核對 Worker bindings、subdomain 與 Secrets，隔離後再評估回退。",
    );
  }

  if (input.migrationAttempted && !input.migrationSucceeded) {
    reasons.push("migration_failed");
    const changedTargets = input.targets.filter(
      (t) =>
        t.attempted &&
        t.succeeded &&
        t.observedVersionId &&
        t.observedVersionId !== t.previousVersionId,
    );
    if (changedTargets.length > 0) {
      reasons.push("workers_changed_despite_migration_failure");
    }
    return {
      verdict: "STOP_MIGRATION_FAILED",
      safeToContinue: false,
      forbidDownwardMigration: true,
      reasons,
      rollbackSteps: [],
      manualActions: [
        "停止後續所有 Worker 部署；禁止執行降版 SQL 或覆寫既有 migration。",
        "先對照 d1_migrations 紀錄、外鍵檢查（PRAGMA foreign_key_check）與事前備份還原點，釐清失敗 SQL 後再另案核准處理。",
      ],
    };
  }

  const byRole = new Map<WorkerRole, DeploymentTargetOutcome>();
  for (const target of input.targets) {
    byRole.set(target.role, target);
  }

  const failedTargets = input.targets.filter((t) => t.attempted && !t.succeeded);
  const succeededTargets = input.targets.filter((t) => t.attempted && t.succeeded);
  const versionMismatches = input.targets.filter(
    (t) =>
      t.succeeded &&
      t.expectedVersionId !== null &&
      t.observedVersionId !== t.expectedVersionId,
  );

  for (const failed of failedTargets) {
    reasons.push(
      `deploy_failed:${failed.role}${failed.errorCode ? `:${failed.errorCode}` : ""}`,
    );
  }
  for (const mismatch of versionMismatches) {
    reasons.push(`version_mismatch:${mismatch.role}`);
  }

  const isPartialDeploy =
    failedTargets.length > 0 && succeededTargets.length > 0;
  if (isPartialDeploy) {
    reasons.push("partial_deployment");
  }

  if (reasons.length === 0) {
    return {
      verdict: "PROCEED_TO_ACCEPTANCE",
      safeToContinue: true,
      forbidDownwardMigration: true,
      reasons: [],
      rollbackSteps: [],
      manualActions: [
        "已確認所有目標版本一致且無隔離漂移，可執行唯讀驗收檢查。",
      ],
    };
  }

  // Determine which targets actually moved away from their previous version
  // and need rollback.
  const needsRollback: DeploymentTargetOutcome[] = [];
  for (const role of ROLLBACK_ORDER) {
    const entry = byRole.get(role);
    if (!entry) continue;
    const moved =
      entry.observedVersionId !== null &&
      entry.observedVersionId !== entry.previousVersionId;
    if (moved || (entry.attempted && entry.succeeded && (isPartialDeploy || versionMismatches.length > 0 || input.isolationDriftDetected))) {
      needsRollback.push(entry);
    }
  }

  const unsafeToRollback = needsRollback.filter(
    (entry) =>
      !entry.previousVersionSafe ||
      !entry.previousVersionId ||
      !UUID_RE.test(entry.previousVersionId),
  );

  if (needsRollback.length === 0 || unsafeToRollback.length > 0) {
    if (unsafeToRollback.length > 0) {
      reasons.push(
        ...unsafeToRollback.map((e) => `no_safe_previous_version:${e.role}`),
      );
    }
    return {
      verdict: "HOLD_AND_ISOLATE",
      safeToContinue: false,
      forbidDownwardMigration: true,
      reasons,
      rollbackSteps: [],
      manualActions: [
        ...manualActions,
        "缺乏經驗證的安全前版或目標狀態不明：維持隔離與停機狀態，禁止自動回退或覆寫資料庫。",
        "依 docs/mvp/recovery.md 凍結寫入、確認空排程與無公開路由，待人工盤點版本與 D1 後另案核准修復。",
      ],
    };
  }

  const rollbackSteps: RollbackStep[] = needsRollback.map((entry, idx) => ({
    order: idx + 1,
    role: entry.role,
    targetVersionId: entry.previousVersionId!,
    command: `node scripts/mvp/staging.mjs rollback ${entry.role} ${entry.previousVersionId}`,
  }));

  return {
    verdict: "STOP_AND_ROLLBACK",
    safeToContinue: false,
    forbidDownwardMigration: true,
    reasons,
    rollbackSteps,
    manualActions: [
      ...manualActions,
      "依序由 sidecar 至主站（news → matches → site）執行核准回退，不修改 D1 schema。",
      "回退後重新讀取三個 Worker 版本、bindings、subdomain 與 schedules，並重跑唯讀驗收。",
    ],
  };
}

export type PreDeployCheckInput = {
  accountId: string | null;
  databaseId: string | null;
  approvalKeySpki: string | null;
  commit: string | null;
  branch: string | null;
  artifactDigest: string | null;
  builtAtMs: number | null;
  nowMs: number;
  maxAdditionalTwd: number;
  workersFree: boolean;
  d1Free: boolean;
  headroomConfirmed: boolean;
  cronsEmpty: boolean;
  publicRoutesEmpty: boolean;
  separateReadWriteTokens: boolean;
  ciEnvironment: boolean;
};

export type PreDeployCheckItem = {
  id: string;
  ok: boolean;
  detail: string;
};

export function validatePreDeployChecklist(input: PreDeployCheckInput): {
  ready: boolean;
  checks: PreDeployCheckItem[];
} {
  const checks: PreDeployCheckItem[] = [
    {
      id: "not_in_ci",
      ok: !input.ciEnvironment,
      detail: input.ciEnvironment
        ? "CI 環境禁止執行遠端部署"
        : "非 CI 互動授權環境",
    },
    {
      id: "trusted_account_pin",
      ok: typeof input.accountId === "string" && HEX32_RE.test(input.accountId),
      detail:
        typeof input.accountId === "string" && HEX32_RE.test(input.accountId)
          ? "已固定 32 位元十六進位專用帳戶 ID"
          : "尚未固定受信任的 Staging 帳戶 ID",
    },
    {
      id: "trusted_d1_pin",
      ok:
        typeof input.databaseId === "string" &&
        UUID_RE.test(input.databaseId) &&
        input.databaseId !== LOCAL_PLACEHOLDER_DB,
      detail:
        typeof input.databaseId === "string" &&
        UUID_RE.test(input.databaseId) &&
        input.databaseId !== LOCAL_PLACEHOLDER_DB
          ? "已固定專用 Staging D1 UUID"
          : "尚未固定專用 Staging D1 UUID（禁止使用本機佔位 ID）",
    },
    {
      id: "approval_trust_root",
      ok:
        typeof input.approvalKeySpki === "string" &&
        input.approvalKeySpki.trim().length > 0,
      detail: input.approvalKeySpki
        ? "已固定 Ed25519 簽核信任根公鑰"
        : "尚未固定簽核公鑰（config/mvp/staging-trust.json）",
    },
    {
      id: "clean_git_ref",
      ok:
        typeof input.commit === "string" &&
        HEX40_RE.test(input.commit) &&
        typeof input.branch === "string" &&
        input.branch.length > 0 &&
        input.branch !== "HEAD",
      detail:
        input.commit && input.branch && input.branch !== "HEAD"
          ? `來源分支 ${input.branch} @ ${input.commit.slice(0, 12)}`
          : "缺少合法 Git SHA 或處於 detached HEAD",
    },
    {
      id: "artifact_digest_and_age",
      ok:
        typeof input.artifactDigest === "string" &&
        HEX64_RE.test(input.artifactDigest) &&
        typeof input.builtAtMs === "number" &&
        Number.isSafeInteger(input.builtAtMs) &&
        input.builtAtMs <= input.nowMs &&
        input.nowMs - input.builtAtMs < 60 * 60_000,
      detail:
        input.artifactDigest && input.builtAtMs !== null
          ? "產物 SHA-256 摘要有效且於 60 分鐘時效內"
          : "產物摘要缺失或已超過 60 分鐘時效",
    },
    {
      id: "zero_cost_budget",
      ok:
        input.maxAdditionalTwd === 0 &&
        input.workersFree &&
        input.d1Free &&
        input.headroomConfirmed,
      detail:
        input.maxAdditionalTwd === 0 &&
        input.workersFree &&
        input.d1Free &&
        input.headroomConfirmed
          ? "已確認 Free 方案餘裕且額外費用上限 NT$0"
          : "尚未完成免費方案與 NT$0 費用上限確認",
    },
    {
      id: "isolation_crons_and_routes",
      ok: input.cronsEmpty && input.publicRoutesEmpty,
      detail:
        input.cronsEmpty && input.publicRoutesEmpty
          ? "Cron 為空且無公開路由"
          : "偵測到非空 Cron 或公開路由，違反隔離規範",
    },
    {
      id: "separate_credentials",
      ok: input.separateReadWriteTokens,
      detail: input.separateReadWriteTokens
        ? "唯讀查核與部署執行憑證已分離"
        : "缺少分離的唯讀／執行憑證",
    },
  ];

  return {
    ready: checks.every((item) => item.ok),
    checks,
  };
}

/**
 * AG-05.7 Formal Production Launch Readiness Evaluator.
 *
 * Explicitly separates:
 * - `LOCAL_VERIFIED`: Proven by local build, tests, RSC audit, or Miniflare D1.
 * - `REMOTE_VERIFIED`: Proven ONLY by an authorized remote acceptance artifact.
 * - `PENDING_APPROVAL`: External account, terms, secret, migration, or human sign-off still needed.
 * - `BLOCKED`: Hard technical or governance blocker preventing launch.
 *
 * Local mocks NEVER satisfy remote or production launch gates.
 */

export type ReadinessStatus =
  | "LOCAL_VERIFIED"
  | "REMOTE_VERIFIED"
  | "PENDING_APPROVAL"
  | "BLOCKED";

export type LaunchCheckItem = {
  id: string;
  domain: "A_MATCHES" | "B_NEWS_433" | "C_ADMIN" | "D_PLATFORM" | "E_STAGING" | "F_PRODUCTION";
  title: string;
  localStatus: "PASS" | "FAIL" | "NOT_APPLICABLE";
  remoteStatus: "PASS" | "FAIL" | "NOT_RUN";
  approvalStatus: "APPROVED" | "PENDING_APPROVAL" | "NOT_REQUIRED";
  verdict: ReadinessStatus;
  detail: string;
};

export type LaunchReadinessInput = {
  localCiPassed: boolean;
  typecheckPassed: boolean;
  rscVerified: boolean;
  auditZeroHigh: boolean;
  stagingLocalSmokePassed: boolean;
  recoveryDrillPassed: boolean;
  stagingTrustRootConfigured: boolean;
  cronsEmptyInRepo: boolean;
  remoteStagingAcceptance?: {
    environment: "remote-authorized" | "local-mock";
    profile: "staging" | "production";
    ok: boolean;
    checkedAt: string;
  } | null;
  remoteProductionAcceptance?: {
    environment: "remote-authorized" | "local-mock";
    profile: "staging" | "production";
    ok: boolean;
    checkedAt: string;
  } | null;
  humanApprovals?: {
    matchesDirectFree?: boolean;
    news433AndGeminiFree?: boolean;
    adminAccessOperators?: boolean;
    stagingDeploy?: boolean;
    productionDeploy?: boolean;
  };
};

export type LaunchReadinessReport = {
  generatedAt: string;
  readyForRemoteStaging: boolean;
  readyForProductionLaunch: boolean;
  summary: {
    localVerified: number;
    remoteVerified: number;
    pendingApproval: number;
    blocked: number;
  };
  items: LaunchCheckItem[];
  blockers: string[];
};

export function evaluateLaunchReadiness(
  input: LaunchReadinessInput,
  nowIso: string = new Date().toISOString(),
): LaunchReadinessReport {
  const approvals = input.humanApprovals ?? {};
  const remoteStagingOk =
    input.remoteStagingAcceptance?.environment === "remote-authorized" &&
    input.remoteStagingAcceptance.profile === "staging" &&
    input.remoteStagingAcceptance.ok === true;
  const remoteProdOk =
    input.remoteProductionAcceptance?.environment === "remote-authorized" &&
    input.remoteProductionAcceptance.profile === "production" &&
    input.remoteProductionAcceptance.ok === true;

  const localCoreOk =
    input.localCiPassed &&
    input.typecheckPassed &&
    input.rscVerified &&
    input.auditZeroHigh;

  const items: LaunchCheckItem[] = [
    {
      id: "core_build_ci_security",
      domain: "D_PLATFORM",
      title: "本機建置、型別、RSC 19.3.1、依賴稽核與完整回歸測試",
      localStatus: localCoreOk ? "PASS" : "FAIL",
      remoteStatus: "NOT_RUN",
      approvalStatus: "NOT_REQUIRED",
      verdict: localCoreOk ? "LOCAL_VERIFIED" : "BLOCKED",
      detail: localCoreOk
        ? "所有本機建置、Typecheck、RSC 驗證、npm audit 與回歸測試均通過（不代表正式環境已驗證）。"
        : "至少一項本機 CI／建置／型別／安全檢查尚未通過。",
    },
    {
      id: "crons_disabled_by_default",
      domain: "D_PLATFORM",
      title: "預設空排程（Cron）與零新增費用上限 NT$0",
      localStatus: input.cronsEmptyInRepo ? "PASS" : "FAIL",
      remoteStatus: remoteStagingOk ? "PASS" : "NOT_RUN",
      approvalStatus: "NOT_REQUIRED",
      verdict: !input.cronsEmptyInRepo
        ? "BLOCKED"
        : remoteStagingOk
          ? "REMOTE_VERIFIED"
          : "LOCAL_VERIFIED",
      detail: input.cronsEmptyInRepo
        ? "Repository 內所有 Worker Cron 保持空陣列，額外服務費用上限 NT$0。"
        : "偵測到非空 Cron 設定，違反預設停用規範。",
    },
    {
      id: "staging_local_sandbox_and_recovery",
      domain: "E_STAGING",
      title: "本機隔離 Staging 預檢、Dry-Run、合成 Smoke 與備份還原演練",
      localStatus:
        input.stagingLocalSmokePassed && input.recoveryDrillPassed
          ? "PASS"
          : "FAIL",
      remoteStatus: "NOT_RUN",
      approvalStatus: "NOT_REQUIRED",
      verdict:
        input.stagingLocalSmokePassed && input.recoveryDrillPassed
          ? "LOCAL_VERIFIED"
          : "BLOCKED",
      detail:
        input.stagingLocalSmokePassed && input.recoveryDrillPassed
          ? "本機 Staging 建置／預檢／遷移／dry-run／smoke 與冷備份還原撤權演練皆通過。"
          : "本機 Staging 演練或冷備份復原演練尚未通過。",
    },
    {
      id: "staging_trust_root_and_remote_deploy",
      domain: "E_STAGING",
      title: "遠端隔離 Staging 帳戶、D1 UUID、Ed25519 簽核信任根與遠端驗收",
      localStatus: "NOT_APPLICABLE",
      remoteStatus: remoteStagingOk ? "PASS" : "NOT_RUN",
      approvalStatus: approvals.stagingDeploy ? "APPROVED" : "PENDING_APPROVAL",
      verdict: !input.stagingTrustRootConfigured
        ? "BLOCKED"
        : remoteStagingOk && approvals.stagingDeploy
          ? "REMOTE_VERIFIED"
          : "PENDING_APPROVAL",
      detail: !input.stagingTrustRootConfigured
        ? "config/mvp/staging-trust.json 尚未固定專用 Staging 帳戶、D1 UUID 與 Ed25519 簽核公鑰（安全預設拒絕）。"
        : remoteStagingOk
          ? "已完成授權遠端隔離 Staging 唯讀驗收。"
          : "待人工核准並執行遠端隔離 Staging 部署與唯讀驗收。",
    },
    {
      id: "matches_direct_free_contract",
      domain: "A_MATCHES",
      title: "API-Football 官方直申 Free 方案條款、共用額度與憑證核准",
      localStatus: localCoreOk ? "PASS" : "FAIL",
      remoteStatus: "NOT_RUN",
      approvalStatus: approvals.matchesDirectFree
        ? "APPROVED"
        : "PENDING_APPROVAL",
      verdict: !localCoreOk
        ? "BLOCKED"
        : approvals.matchesDirectFree
          ? "LOCAL_VERIFIED"
          : "PENDING_APPROVAL",
      detail: approvals.matchesDirectFree
        ? "已核准官方直申 Free 條款與額度；尚未於遠端同步實測。"
        : "待帳戶持有人確認直申 Free 100/日硬停、展示權、可用賽季並設定受控 Secrets（RapidAPI 與未核准備援維持停用）。",
    },
    {
      id: "news_433_gemini_rights",
      domain: "B_NEWS_433",
      title: "多來源足球新聞情報授權、Gemini Search Grounding 條款與候選來源核准",
      localStatus: localCoreOk ? "PASS" : "FAIL",
      remoteStatus: "NOT_RUN",
      approvalStatus: approvals.news433AndGeminiFree
        ? "APPROVED"
        : "PENDING_APPROVAL",
      verdict: !localCoreOk
        ? "BLOCKED"
        : approvals.news433AndGeminiFree
          ? "LOCAL_VERIFIED"
          : "PENDING_APPROVAL",
      detail: approvals.news433AndGeminiFree
        ? "已核准多來源新聞授權與 Gemini 費率／額度／條款；維持 Fabrizio Romano 永久禁止。"
        : "待逐一核准官方網站／RSS／授權 API／433 候選來源之內容授權，以及 Gemini Google Search Grounding 費率、額度與使用條款（所有新增供應商預設停用，Romano 維持禁止）。",
    },
    {
      id: "admin_access_operators",
      domain: "C_ADMIN",
      title: "Cloudflare Access 專用網域、JWKS 釘選、具名操作員與 D1 管理授權",
      localStatus: localCoreOk ? "PASS" : "FAIL",
      remoteStatus: "NOT_RUN",
      approvalStatus: approvals.adminAccessOperators
        ? "APPROVED"
        : "PENDING_APPROVAL",
      verdict: !localCoreOk
        ? "BLOCKED"
        : approvals.adminAccessOperators
          ? "LOCAL_VERIFIED"
          : "PENDING_APPROVAL",
      detail: approvals.adminAccessOperators
        ? "已核准 Access 應用與操作員名單；待遠端私有入口驗證。"
        : "待於 Cloudflare Zero Trust 設定專用網域、MFA、REL_ADMIN_JWKS 與 D1 rel-admin:<sub> 租約。",
    },
    {
      id: "production_release_and_remote_smoke",
      domain: "F_PRODUCTION",
      title: "正式環境（原 Sites 專案）合併、遠端遷移、分區開讀與遠端驗收",
      localStatus: "NOT_APPLICABLE",
      remoteStatus: remoteProdOk ? "PASS" : "NOT_RUN",
      approvalStatus: approvals.productionDeploy
        ? "APPROVED"
        : "PENDING_APPROVAL",
      verdict:
        remoteProdOk && approvals.productionDeploy
          ? "REMOTE_VERIFIED"
          : "PENDING_APPROVAL",
      detail: remoteProdOk
        ? "已完成授權正式環境唯讀驗收。"
        : "須先完成 PR 人工審查與遠端 Staging 驗收，再逐項核准正式發布、遠端 D1 遷移與分區開讀。",
    },
  ];

  const summary = {
    localVerified: items.filter((i) => i.verdict === "LOCAL_VERIFIED").length,
    remoteVerified: items.filter((i) => i.verdict === "REMOTE_VERIFIED").length,
    pendingApproval: items.filter((i) => i.verdict === "PENDING_APPROVAL")
      .length,
    blocked: items.filter((i) => i.verdict === "BLOCKED").length,
  };

  const blockers = items
    .filter((i) => i.verdict === "BLOCKED" || i.verdict === "PENDING_APPROVAL")
    .map((i) => `[${i.verdict}] ${i.id}: ${i.detail}`);

  const readyForRemoteStaging =
    localCoreOk &&
    input.cronsEmptyInRepo &&
    input.stagingLocalSmokePassed &&
    input.recoveryDrillPassed &&
    input.stagingTrustRootConfigured &&
    approvals.stagingDeploy === true;

  const readyForProductionLaunch =
    readyForRemoteStaging &&
    remoteStagingOk &&
    approvals.matchesDirectFree === true &&
    approvals.adminAccessOperators === true &&
    approvals.productionDeploy === true;

  return {
    generatedAt: nowIso,
    readyForRemoteStaging,
    readyForProductionLaunch,
    summary,
    items,
    blockers,
  };
}

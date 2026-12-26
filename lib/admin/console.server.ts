import "server-only";
import { acquireAdmin, stillAdmin, type AdminEnv } from "./identity.server";
import { moderate, reviewQueue, inspectEdition } from "../news/review.server";
import { revokeSource } from "../news/observations.server";
import { reviewTarget } from "../news/pipeline.server";
import { liveExpiry, observationGrant, sqlNow } from "../news/observation-sql";
import type { Lease } from "../news/write-fence.server";
import { COMPETITIONS } from "../matches/catalog";
import { getQuotaDashboard } from "../matches/quota-dashboard.server";
import { detectFixtureDrift } from "../matches/drift.server";
import { diagnoseSyncRuns } from "../matches/diagnostics.server";
import { evaluateMatchFreshness } from "../matches/freshness";
import { formatTaipeiDateTime } from "../matches/normalize";
import { modelStatus } from "../news/schedule.server";
import {
  AUTHORIZATION_SCOPE_LABELS_ZH,
  DEFAULT_SOURCE_REGISTRY,
  PROVIDER_KIND_LABELS_ZH,
  RELIABILITY_TIER_LABELS_ZH,
} from "../news/intelligence/registry";
import { CREDIBILITY_GRADE_LABELS_ZH } from "../news/intelligence/engine";
import {
  getIntelGeminiQuotaStatus,
  inspectIntelEvent,
  listIntelReviewQueue,
  listPersistedSources,
  moderateIntelEvent,
  pauseIntelGemini,
  resumeIntelGemini,
  revokePersistedSource,
  withdrawIntelObservation,
} from "../news/intelligence/pipeline.server";
import { validateGeminiSearchGroundingConfig } from "../news/intelligence/providers";
import { matchGrant } from "../mvp-release";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  // no-referrer makes Chromium send Origin: null on same-origin form POSTs.
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const deny = (status = 404) => new Response(null, { status, headers });
const escape = (v: unknown) =>
  String(v ?? "未知")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const stamp = (v: unknown) =>
  typeof v === "string" && Number.isFinite(Date.parse(v))
    ? new Date(v).toISOString()
    : "未知";
const stampDual = (v: unknown) =>
  typeof v === "string" && Number.isFinite(Date.parse(v))
    ? `${new Date(v).toISOString().replace("T", " ").slice(0, 19)} UTC（台灣 ${formatTaipeiDateTime(v)}）`
    : "未知";

const SAFE_PAUSE_REASONS = new Set([
  "meta_failure",
  "model_quota",
  "model_permission",
  "model_budget",
  "manual_pause",
]);

function safePauseReason(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const base = raw.split(":")[0];
  return SAFE_PAUSE_REASONS.has(base) ? base : "operator_or_system_pause";
}

type AdminAlert = {
  severity: "high" | "medium";
  code: string;
  title: string;
  action: string;
};

type AuditRecord = {
  at: string;
  category: "moderation" | "observation" | "schedule";
  action: string;
  target: string;
};

async function edition(db: D1Database, auth: Lease, id: string) {
  const target = await inspectEdition(db, auth, id);
  const { row, version } = await reviewTarget(db, id);
  if (version !== target.version || row.review_state !== "needs_review") {
    throw Error("control_denied");
  }
  const links = await db
    .prepare(
      `SELECT DISTINCT p.source_post_id,p.current_observation_id,
    x.source_role IN ('contradicting','needs_review') AND s.assertion_status NOT IN
    ('retracted','superseded','contradicted') AS disputed
    FROM event_sources x JOIN raw_posts p USING(raw_post_id)
    JOIN source_assertions s ON x.assertion_id=s.assertion_id
    WHERE x.event_id=? AND p.source='433' AND p.unavailable_at IS NULL
    AND s.observation_id=p.current_observation_id AND ${observationGrant}`,
    )
    .bind(id)
    .all<{
      source_post_id: string;
      current_observation_id: string;
      disputed: number;
    }>();
  if (!links.results?.length) throw Error("control_denied");
  const verified = await db
    .prepare(
      `SELECT count(*) AS n FROM article_evidence ae
    JOIN source_assertions s USING(assertion_id) JOIN raw_posts p ON p.raw_post_id=s.raw_post_id
    WHERE ae.article_revision_id=? AND p.source='433' AND s.source='433'
    AND p.unavailable_at IS NULL AND s.observation_id=p.current_observation_id AND ${observationGrant}`,
    )
    .bind(target.revision)
    .first<number>("n");
  const readable =
    !!verified && verified === JSON.parse(row.used_assertion_ids_json).length;
  return {
    id,
    version,
    links: links.results,
    title: readable ? row.title : null,
    summary: readable ? row.summary : null,
    canApprove: readable && !links.results.some((link) => link.disputed),
  };
}

const advice: Record<string, string> = {
  provider_auth: "檢查來源憑證",
  provider_permission: "檢查資料權限",
  quota_rate_limited: "等待限流解除",
  provider_network: "檢查連線",
  provider_timeout: "檢查服務逾時",
  provider_5xx: "等待上游恢復",
  quota_provider_exhausted: "等待日額重置",
  provider_invalid_response: "核對資料格式",
};

async function snapshot(env: AdminEnv, auth: Lease) {
  const db = env.DB;
  const nowMs = Date.now();
  const [
    model,
    queue,
    quota,
    runs,
    driftRecords,
    health,
    posts,
    compStates,
    pauseRow,
    rpmRow,
    modAudit,
    obsAudit,
  ] = await Promise.all([
    modelStatus(env),
    reviewQueue(db, auth),
    getQuotaDashboard({ database: db }),
    diagnoseSyncRuns({ database: db, limit: 10 }),
    detectFixtureDrift({ database: db }),
    db
      .prepare(
        `SELECT (SELECT acquired_at FROM pipeline_leases WHERE lease_name='news-grant:433') issued,
      (SELECT last_attempt_at FROM source_health WHERE source='433') attempted,
      (SELECT last_success_at FROM source_health WHERE source='433') succeeded,
      (SELECT consecutive_failures FROM source_health WHERE source='433') failures,
      (SELECT last_error_class FROM pipeline_health WHERE pipeline_name='rel-433') last_result,
      (SELECT last_attempt_at FROM pipeline_health WHERE pipeline_name='rel-433') cycle,
      (SELECT count(*) FROM pipeline_leases WHERE lease_name IN
        ('news-grant:433','news-access:433','news-model:433') AND ${liveExpiry()} AND owner_token=
        (SELECT owner_token FROM pipeline_leases WHERE lease_name='news-grant:433')) permissions`,
      )
      .first(),
    db
      .prepare(
        `SELECT p.source_post_id,p.current_observation_id,p.source_published_at
      FROM raw_posts p WHERE p.source='433' AND p.unavailable_at IS NULL AND ${observationGrant}
      ORDER BY p.source_published_at DESC LIMIT 50`,
      )
      .all(),
    db
      .prepare(
        `SELECT competition_id, last_succeeded_at, last_data_received_at, last_attempt_status
        FROM competition_sync_state`,
      )
      .all<{
        competition_id: string;
        last_succeeded_at: string | null;
        last_data_received_at: string | null;
        last_attempt_status: string | null;
      }>(),
    db
      .prepare(
        "SELECT owner_token AS reason, acquired_at FROM pipeline_leases WHERE lease_name='rel433:pause' LIMIT 1",
      )
      .first<{ reason: string; acquired_at: string }>(),
    db
      .prepare(
        `SELECT count(*) AS n FROM pipeline_leases
        WHERE (lease_name GLOB 'rel433:call:*' OR lease_name GLOB 'news-intel:call:*')
          AND acquired_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-60 seconds')`,
      )
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT event_id, review_state, updated_at FROM news_events
        WHERE review_state GLOB 'reviewed:*' OR review_state GLOB 'denied:*'
        ORDER BY updated_at DESC LIMIT 15`,
      )
      .all<{ event_id: string; review_state: string; updated_at: string }>(),
    db
      .prepare(
        `SELECT o.kind, o.observed_at, p.source_post_id
        FROM raw_post_observations o JOIN raw_posts p USING(raw_post_id)
        WHERE o.kind IN ('withdrawn','revoked','restored')
        ORDER BY o.observed_at DESC LIMIT 15`,
      )
      .all<{ kind: string; observed_at: string; source_post_id: string }>(),
  ]);

  const provider = quota.providers.find((p) => p.provider === "api_football");
  const run = runs.recorded[0];
  const result = String(health?.last_result);
  const pauseReason = pauseRow ? safePauseReason(pauseRow.reason) : null;
  const geminiRemaining =
    typeof model.limit === "number" && typeof model.used === "number"
      ? Math.max(0, model.limit - model.used)
      : null;

  const stateByComp = new Map(
    (compStates.results ?? []).map((row) => [row.competition_id, row]),
  );
  const competitions = COMPETITIONS.map((comp) => {
    const row = stateByComp.get(comp.id);
    const f = evaluateMatchFreshness(
      row?.last_succeeded_at ?? null,
      row?.last_data_received_at ?? null,
      nowMs,
    );
    return {
      competitionId: comp.id,
      slug: comp.slug,
      shortName: comp.shortName,
      lastSyncedAt: row?.last_succeeded_at ?? null,
      lastDataReceivedAt: row?.last_data_received_at ?? null,
      attemptStatus: row?.last_attempt_status ?? "never",
      freshness: f.state,
      freshnessLabel: f.labelZh,
      staleOver24h: f.staleOver24h,
    };
  });

  const syncHistory = runs.recorded.slice(0, 10).map((item) => ({
    completedAt: item.completedAt,
    status: item.status,
    reason: item.reason ?? null,
    advice:
      item.reason && Object.hasOwn(advice, item.reason)
        ? advice[item.reason]
        : item.status === "succeeded"
          ? "無需處理"
          : "人工檢視",
    apiFootballRequests: item.requestCounts?.apiFootball ?? 0,
    fixturesReceived: item.fixturesReceived ?? 0,
  }));

  const alerts: AdminAlert[] = [];
  if (model.paused) {
    alerts.push({
      severity: "high",
      code: "news_433_paused",
      title: `433 新聞排程已暫停（原因：${pauseReason ?? "未知"}）`,
      action: "確認 Meta／Gemini 故障或授權解除後，再由權責人執行恢復。",
    });
  }
  if (model.configured && health?.permissions !== 3) {
    alerts.push({
      severity: "high",
      code: "news_433_grants_incomplete",
      title: "433 排程已設定但 D1 三項授權租約不完整或已過期",
      action: "核對 news-grant:433、news-access:433、news-model:433 狀態。",
    });
  }
  if (
    provider &&
    (provider.overcommitted ||
      provider.counterMismatch ||
      (provider.availableLedger !== null && provider.availableLedger <= 0))
  ) {
    alerts.push({
      severity: "high",
      code: "matches_quota_risk",
      title: "API-Football 配額帳本異常或日額耗盡",
      action: "停止比賽同步，核對當日帳本用量與外部共用消耗，待次日 00:00 UTC 重置。",
    });
  }
  if (driftRecords.length > 0) {
    alerts.push({
      severity: "medium",
      code: "matches_fixture_drift",
      title: `偵測到 ${driftRecords.length} 項賽事存在寫入漂移（部分寫入未完成結算）`,
      action: "檢查最近比賽同步紀錄與 D1 狀態，避免將部分寫入誤判為完整同步。",
    });
  }
  if (runs.evidenceOnly.length > 0) {
    alerts.push({
      severity: "medium",
      code: "matches_evidence_only",
      title: `發現 ${runs.evidenceOnly.length} 筆未記錄完整執行的同步異常`,
      action: "核對 matches-sidecar 與 D1 同步歷史。",
    });
  }
  const staleCompetitions = competitions.filter((c) => c.staleOver24h);
  if (staleCompetitions.length > 0) {
    alerts.push({
      severity: "medium",
      code: "matches_stale_over_24h",
      title: `${staleCompetitions.length} 項賽事超過 24 小時未完整同步`,
      action: "檢查 API-Football 同步授權、免費日額與最近同步狀態。",
    });
  }
  const disputedCount = (queue.events ?? []).filter((e) => e.conflict).length;
  if (disputedCount > 0) {
    alerts.push({
      severity: "medium",
      code: "news_disputed_events",
      title: `${disputedCount} 件待審新聞存在來源矛盾，系統已封鎖直接核准`,
      action: "逐案檢視來源貼文，必要時拒絕版本或撤回問題來源觀測。",
    });
  }

  const healthLevel: "healthy" | "degraded" | "halted" = alerts.some(
    (a) => a.severity === "high",
  )
    ? "halted"
    : alerts.length > 0
      ? "degraded"
      : "healthy";

  const auditLog: AuditRecord[] = [
    ...(pauseRow
      ? [
          {
            at: pauseRow.acquired_at,
            category: "schedule" as const,
            action: `排程暫停（${pauseReason ?? "pause"}）`,
            target: "rel433:pause",
          },
        ]
      : []),
    ...(modAudit.results ?? []).map((row) => ({
      at: row.updated_at,
      category: "moderation" as const,
      action: row.review_state.startsWith("reviewed:") ? "核准發布" : "拒絕版本",
      target: row.event_id.slice(0, 16),
    })),
    ...(obsAudit.results ?? []).map((row) => ({
      at: row.observed_at,
      category: "observation" as const,
      action:
        row.kind === "withdrawn"
          ? "撤回來源貼文"
          : row.kind === "revoked"
            ? "撤銷來源授權"
            : "恢復來源觀測",
      target: `433/${row.source_post_id}`,
    })),
  ]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 25);

  const stats = {
    "營運健康狀態":
      healthLevel === "healthy"
        ? "正常"
        : healthLevel === "degraded"
          ? `注意（${alerts.length} 項警告）`
          : `停機警示（${alerts.length} 項異常）`,
    "433 排程設定": model.paused
      ? `已暫停（${pauseReason ?? "需人工排查"}）`
      : model.configured
        ? "已設定，派送時驗權"
        : "停用或設定不完整",
    "Gemini 日上限（太平洋時間）": model.limit,
    "已保留請求": model.used,
    "Gemini 當日剩餘": geminiRemaining,
    "Gemini 近 60 秒預扣": rpmRow?.n ?? 0,
    "433 授權":
      health?.permissions === 3 ? "來源、存取、模型授權有效" : "未授權或不完整",
    "Meta 最近嘗試": stamp(health?.attempted),
    "Meta 最近成功": stamp(health?.succeeded),
    "Meta 連續失敗": health?.failures ?? null,
    "433 最近執行": stamp(health?.cycle),
    "433 結果": !health?.cycle
      ? "未知"
      : health.last_result === null
        ? "完成"
        : [
              "meta_failure",
              "model_budget",
              "model_retry",
              "review_required",
              "cycle_failed",
              "interrupted",
              "running",
              "model_quota",
              "model_permission",
            ].includes(result)
          ? result
          : "未知",
    "比賽同步授權": matchGrant(env) ? "已設定有效期限" : "停用或過期",
    "API-Football 日額": provider?.limitTotal ?? null,
    "已使用": provider?.used ?? null,
    "預留": provider?.reserved ?? null,
    "帳本餘額（未扣安全緩衝）": provider?.availableLedger ?? null,
    "日界": quota.quotaDay + " · 次日 00:00 UTC",
    "額度警示":
      !provider || provider.availableLedger === null
        ? "未知"
        : provider.overcommitted ||
            provider.counterMismatch ||
            provider.availableLedger <= 0
          ? "停止同步，核對用量"
          : "派送前仍須通過配額檢查",
    "最近賽程同步": stamp(run?.completedAt),
    "同步結果": run?.status ?? "未知",
    "故障處理":
      run?.reason && Object.hasOwn(advice, run.reason)
        ? advice[run.reason]
        : run?.status === "succeeded"
          ? "無需處理"
          : "未知",
    "未記錄的寫入異常": runs.evidenceOnly.length,
    "賽事寫入漂移數": driftRecords.length,
  };

  const searchGrounding = validateGeminiSearchGroundingConfig(
    env as unknown as Record<string, string | undefined>,
  );
  const [persistedSources, intelQueue, intelGeminiQuota] = await Promise.all([
    listPersistedSources(db).catch(() =>
      DEFAULT_SOURCE_REGISTRY.map((entry) => ({
        ...entry,
        revokedAt: null,
        revokedReason: null,
        updatedAt: "",
      })),
    ),
    listIntelReviewQueue(db).catch(() => []),
    getIntelGeminiQuotaStatus(
      db,
      env as unknown as Record<string, string | undefined>,
      nowMs,
    ).catch(() => null),
  ]);
  const sourceRegistry = persistedSources.map((entry) => ({
    sourceId: entry.sourceId,
    displayName: entry.displayName,
    displayNameZh: entry.displayNameZh,
    providerKind: entry.providerKind,
    providerKindLabelZh: PROVIDER_KIND_LABELS_ZH[entry.providerKind],
    reliabilityTier: entry.reliabilityTier,
    reliabilityLabelZh: RELIABILITY_TIER_LABELS_ZH[entry.reliabilityTier],
    authorizationScope: entry.authorizationScope,
    authorizationLabelZh: AUTHORIZATION_SCOPE_LABELS_ZH[entry.authorizationScope],
    enabled: entry.enabled,
    status: entry.status,
    prohibited: entry.prohibited,
    expiresAt: entry.expiresAt,
    revokedAt: entry.revokedAt,
    notesZh: entry.notesZh,
  }));

  if (intelGeminiQuota?.paused) {
    alerts.push({
      severity: "high",
      code: "news_intel_gemini_paused",
      title: `多來源 AI 搜尋／摘要排程已安全停機（${intelGeminiQuota.pauseReason ?? "配額耗盡"}）`,
      action: "確認 Gemini 免費額度重置與授權狀態後，再人工解除停機。",
    });
  }

  return {
    stats,
    health: { level: alerts.some((a) => a.severity === "high") ? "halted" : alerts.length > 0 ? "degraded" : "healthy", alerts },
    geminiQuota: {
      dayLimit: model.limit,
      usedToday: model.used ?? 0,
      remainingToday: geminiRemaining,
      usedLastMinute: rpmRow?.n ?? 0,
      paused: model.paused,
      pauseReason,
      grantsValid: health?.permissions === 3,
    },
    intelGeminiQuota,
    sourceRegistry,
    intelQueue,
    searchGrounding: {
      ok: searchGrounding.ok,
      mode: searchGrounding.mode,
      dailyCap: searchGrounding.dailyCap,
      missingRequirements: searchGrounding.missingRequirements,
    },
    competitions,
    syncHistory,
    auditLog,
    issued: health?.issued,
    queue,
    posts: posts.results ?? [],
  };
}

const link = (id: unknown) => "/admin?event=" + encodeURIComponent(String(id));
function form(label: string, fields: Record<string, unknown>, danger = false) {
  return `<form action="/api/admin" method="post">${Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`)
    .join("")}<button${danger ? ' class="btn-danger"' : ""}>${label}</button></form>`;
}
function withdraw(id: unknown) {
  return `<details><summary>撤回來源貼文</summary><p>所有引用這筆觀測的版本都將停止公開。</p>
    ${form("確認撤回", { action: "withdraw", observationId: id }, true)}</details>`;
}

function dashboard(data: Awaited<ReturnType<typeof snapshot>>) {
  const {
    stats,
    health,
    geminiQuota,
    intelGeminiQuota,
    sourceRegistry,
    intelQueue,
    searchGrounding,
    competitions,
    syncHistory,
    auditLog,
    issued,
    queue,
    posts,
  } = data;

  const badgeClass =
    health.level === "healthy"
      ? "pill pill--ok"
      : health.level === "degraded"
        ? "pill pill--warn"
        : "pill pill--halt";
  const badgeText =
    health.level === "healthy"
      ? "系統健康"
      : health.level === "degraded"
        ? `注意：${health.alerts.length} 項警告`
        : `警示：${health.alerts.length} 項異常`;

  return `<nav class="ops-nav" aria-label="後台分區導覽">
    <a href="#alerts">健康與警告</a>
    <a href="#stats">額度與監控</a>
    <a href="#review">待審事件 (${(queue.events ?? []).length})</a>
    <a href="#sources">多來源註冊表 (${sourceRegistry.length})</a>
    <a href="#freshness">13 賽事新鮮度</a>
    <a href="#history">同步故障歷史</a>
    <a href="#audit">操作稽核</a>
    <a href="#emergency">緊急控制</a>
  </nav>

  <div id="alerts" class="health-banner health-banner--${health.level}">
    <span class="${badgeClass}">${badgeText}</span>
    ${
      health.alerts.length === 0
        ? "<p>目前未偵測到高風險異常，所有開關與額度仍依派送前閘門運作。</p>"
        : `<ul>${health.alerts
            .map(
              (a) =>
                `<li><strong>[${a.severity === "high" ? "高" : "中"}] ${escape(a.title)}</strong><span>${escape(a.action)}</span></li>`,
            )
            .join("")}</ul>`
    }
  </div>

  <h2 id="stats">系統監控與額度摘要</h2>
  <section class="stat-grid">${Object.entries(stats)
    .map(([k, v]) => `<article>${escape(k)}<b>${escape(v)}</b></article>`)
    .join("")}</section>

  <h2 id="review">待審事件 · 433</h2>
  ${
    (queue.events ?? [])
      .map(
        (e) => `<article class="card-row">
          <div><small>${escape(stampDual(e.updated_at))}</small>
          ${e.conflict ? '<span class="pill pill--warn">有矛盾紀錄</span>' : ""}</div>
          <div>${e.has_edition ? `<a class="action-link" href="${link(e.event_id)}">檢查版本</a>` : "尚無可核准版本"}</div>
        </article>`,
      )
      .join("") || "<p class=\"empty-note\">無待審事件</p>"
  }

  <h2>待審與重試工作</h2>
  ${
    (queue.runs ?? [])
      .map(
        (r) => `<article>433 · ${escape(r.source_post_id)} · ${escape(r.status)} · ${escape(r.reason)}
    ${
      !r.authorized
        ? '<span class="pill pill--halt">授權失效</span>'
        : r.reason === "schema_invalid" && r.status === "needs_review"
          ? form("申請重新排隊", {
              action: "requeue",
              runId: r.run_id,
              observationId: r.current_observation_id,
              updatedAt: r.updated_at,
            })
          : ""
    }</article>`,
      )
      .join("") || '<p class="empty-note">無待處理工作</p>'
  }

  <h2 id="sources">多來源新聞情報註冊表與 AI 搜尋治理</h2>
  <article>
    <strong>Gemini Google Search Grounding 候選狀態：</strong>
    <span class="pill ${searchGrounding.ok ? "pill--ok" : "pill--warn"}">${searchGrounding.ok ? "前置條件已確認（仍待人工啟用）" : "預設停用（待確認費率／額度／條款）"}</span>
    ${
      intelGeminiQuota
        ? `<p>共用 Gemini 配額（${escape(intelGeminiQuota.day)} 太平洋時間）：已用 ${escape(intelGeminiQuota.used)} / 上限 ${escape(intelGeminiQuota.limit)}，剩餘 ${escape(intelGeminiQuota.remaining)}（近 60 秒 ${escape(intelGeminiQuota.usedLastMinute)} / RPM ${escape(intelGeminiQuota.rpmLimit)}）${intelGeminiQuota.paused ? ` · <span class="pill pill--halt">已安全停機（${escape(intelGeminiQuota.pauseReason)}）</span>` : ""}</p>`
        : ""
    }
    <p>所有新增供應商預設停用；AI 搜尋僅作為原始出處探索輔助，禁止虛構來源、證據或可信度。433 已轉列為候選來源之一，Fabrizio Romano 維持永久禁止。</p>
  </article>
  <div class="table-wrap"><table>
    <thead><tr><th>來源</th><th>類型</th><th>可信層級</th><th>授權範圍</th><th>狀態／到期／操作</th></tr></thead>
    <tbody>${sourceRegistry
      .map(
        (s) =>
          `<tr><td><strong>${escape(s.displayNameZh)}</strong></td><td>${escape(s.providerKindLabelZh)}</td><td>${escape(s.reliabilityLabelZh)}</td><td>${escape(s.authorizationLabelZh)}</td><td><span class="pill ${s.prohibited ? "pill--halt" : s.status === "revoked" ? "pill--halt" : s.enabled ? "pill--ok" : ""}">${s.prohibited ? "永久禁止" : s.status === "revoked" ? "已撤權" : s.enabled ? "已啟用" : "預設停用（候選）"}</span>${s.expiresAt ? ` · ${escape(stampDual(s.expiresAt))}` : ""}${!s.prohibited && s.enabled ? ` <details><summary>即時撤權</summary>${form("確認撤銷此來源", { action: "revokeSource", sourceId: s.sourceId }, true)}</details>` : ""}</td></tr>`,
      )
      .join("")}</tbody>
  </table></div>

  <h2>多來源待審情報事件（${intelQueue.length}）</h2>
  ${
    intelQueue
      .map(
        (e) => `<article class="card-row">
          <div>
            <strong>${escape(e.event_proposition)}</strong>
            <small>${escape(stampDual(e.updated_at))} · 可信度：${escape(CREDIBILITY_GRADE_LABELS_ZH[e.credibility_grade as keyof typeof CREDIBILITY_GRADE_LABELS_ZH] ?? e.credibility_grade)}（獨立來源 ${escape(e.independent_source_count)}，歸併轉載 ${escape(e.syndication_collapsed_count)}）</small>
            ${e.has_contradiction ? '<span class="pill pill--halt">偵測矛盾 · 禁止自動發布</span>' : ""}
          </div>
          <div><a class="action-link" href="/admin?intelEvent=${encodeURIComponent(e.event_id)}">審查多來源事件</a></div>
        </article>`,
      )
      .join("") || '<p class="empty-note">無待審多來源事件</p>'
  }

  <h2 id="freshness">13 項賽事新鮮度監控</h2>
  <div class="table-wrap"><table>
    <thead><tr><th>賽事</th><th>狀態</th><th>上次完整同步</th><th>上次收到資料</th></tr></thead>
    <tbody>${competitions
      .map(
        (c) =>
          `<tr><td><strong>${escape(c.shortName)}</strong></td><td><span class="pill ${c.staleOver24h ? "pill--warn" : c.freshness === "fresh" ? "pill--ok" : ""}">${escape(c.freshnessLabel)}</span></td><td>${escape(stampDual(c.lastSyncedAt))}</td><td>${escape(stampDual(c.lastDataReceivedAt))}</td></tr>`,
      )
      .join("")}</tbody>
  </table></div>

  <h2 id="history">比賽同步歷史與故障診斷（近 10 筆）</h2>
  ${
    syncHistory.length === 0
      ? '<p class="empty-note">尚無同步執行紀錄</p>'
      : `<div class="table-wrap"><table>
          <thead><tr><th>完成時間</th><th>結果</th><th>API 請求</th><th>場次</th><th>處置建議</th></tr></thead>
          <tbody>${syncHistory
            .map(
              (r) =>
                `<tr><td>${escape(stampDual(r.completedAt))}</td><td>${escape(r.status)}</td><td>${escape(r.apiFootballRequests)}</td><td>${escape(r.fixturesReceived)}</td><td>${escape(r.advice)}</td></tr>`,
            )
            .join("")}</tbody>
        </table></div>`
  }

  <h2>最近有效來源貼文</h2>
  ${
    posts
      .map(
        (p) => `<article>433 · ${escape(p.source_post_id)} · ${escape(stampDual(p.source_published_at))}
    ${withdraw(p.current_observation_id)}</article>`,
      )
      .join("") || '<p class="empty-note">無有效貼文</p>'
  }

  <h2 id="audit">近期操作與事件稽核紀錄</h2>
  ${
    auditLog.length === 0
      ? '<p class="empty-note">尚無稽核紀錄</p>'
      : `<div class="table-wrap"><table>
          <thead><tr><th>時間</th><th>類別</th><th>動作</th><th>對象</th></tr></thead>
          <tbody>${auditLog
            .map(
              (a) =>
                `<tr><td>${escape(stampDual(a.at))}</td><td>${escape(a.category)}</td><td>${escape(a.action)}</td><td>${escape(a.target)}</td></tr>`,
            )
            .join("")}</tbody>
        </table></div>`
  }

  <h2 id="emergency">緊急停機與授權控制</h2>
  <div class="emergency-grid">
    <article>
      <strong>433 排程緊急停機／恢復</strong>
      <p>暫停後將拒絕所有 433 排程派送，並保留既有時段與 Gemini 預扣紀錄。恢復前須確認故障解除且三項 D1 授權有效。</p>
      ${
        !geminiQuota.paused
          ? `<details><summary>立即暫停 433 排程</summary><p>將寫入 rel433:pause 停止後續排程派送。</p>${form("確認暫停 433 排程", { action: "pause433" }, true)}</details>`
          : `<details><summary>解除 433 排程暫停</summary><p>僅在三項 433 D1 授權仍有效時允許解除，不清除既有預扣與時段紀錄。</p>${form("確認恢復 433 排程", { action: "resume433" })}</details>`
      }
    </article>
    ${
      issued
        ? `<article><strong>撤銷 433 整體來源授權</strong><details><summary>撤銷 433 整體來源授權</summary>
    <p>停止擷取及模型處理，所有相關文章下架。重新授權需由管理系統外的權責人處理。</p>
    ${form("確認撤銷整個 433 來源", { action: "revoke433", issued }, true)}</details></article>`
        : ""
    }
  </div>`;
}

function detail(item: Awaited<ReturnType<typeof edition>>) {
  const { id: eventId, version } = item;
  return `<a class="back-link" href="/admin">← 營運首頁</a><h2>版本審核</h2><article class="review-box"><b>${escape(item.title)}</b>
    <p>${escape(item.summary)}</p>
    <div class="review-actions">${
      item.canApprove
        ? form("核准此版本", { action: "approve", eventId, version })
        : '<span class="pill pill--halt">證據失效或爭議未解，禁止核准。</span>'
    }
    ${form("拒絕此版本", { action: "deny", eventId, version }, true)}</div></article>
    <h2>來源追溯</h2>${item.links
      .map(
        (p) => `<article>433 · ${escape(p.source_post_id)} ${p.disputed ? '<span class="pill pill--warn">待釐清</span>' : ""}
      ${withdraw(p.current_observation_id)}</article>`,
      )
      .join("")}`;
}

function intelDetail(item: Awaited<ReturnType<typeof inspectIntelEvent>>) {
  return `<a class="back-link" href="/admin">← 營運首頁</a><h2>多來源事件人工審查</h2>
    <article class="review-box">
      <b>${escape(item.title)}</b>
      <p>${escape(item.summary)}</p>
      <p><span class="pill ${item.credibility?.hasContradiction ? "pill--halt" : "pill--warn"}">${escape(item.credibility?.labelZh ?? "尚待證實")}</span> 獨立來源：${escape(item.credibility?.independentSourceCount ?? 0)} · 歸併轉載：${escape(item.credibility?.syndicationCollapsedCount ?? 0)}</p>
      <p>${escape(item.credibility?.explanationZh ?? "")}</p>
      <div class="review-actions">${
        item.canApprove
          ? form("核准此多來源版本", { action: "approveIntel", eventId: item.eventId, evidenceHash: item.evidenceHash })
          : '<span class="pill pill--halt">矛盾未解或授權無效，禁止核准發布。</span>'
      }
      ${form("拒絕此多來源版本", { action: "denyIntel", eventId: item.eventId, evidenceHash: item.evidenceHash }, true)}</div>
    </article>
    <h2>原始觀測與證據來源（${item.observations.length}）</h2>
    ${item.observations
      .map(
        (obs) => `<article><strong>${escape(obs.source_id)}</strong> · Rev ${escape(obs.revision_number)} · ${escape(stampDual(obs.published_at))}
          <p>${escape(obs.headline)}</p>
          ${obs.withdrawn_at || obs.revoked_at ? '<span class="pill pill--halt">已撤回／撤權</span>' : `<details><summary>撤回此筆觀測</summary>${form("確認撤回觀測", { action: "withdrawIntelObs", observationId: obs.observation_id }, true)}</details>`}</article>`,
      )
      .join("")}`;
}

function page(content: string) {
  return new Response(
    `<!doctype html><html lang="zh-Hant-TW"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>台灣足球人｜營運管理</title><style>
  *{box-sizing:border-box}
  body{background:#f5f4ef;color:#13231d;font:15px/1.6 system-ui,-apple-system,"Noto Sans TC",sans-serif;margin:0;padding:1.5rem 4% 3rem}
  main{max-width:1120px;margin:0 auto}
  h1,h2{line-height:1.3;margin:0 0 .75rem}h2{margin-top:2rem;font-size:1.25rem}
  .ops-nav{display:flex;flex-wrap:wrap;gap:.5rem;margin:1rem 0 1.25rem;padding-bottom:.75rem;border-bottom:1px solid #d9ddd6}
  .ops-nav a{display:inline-flex;align-items:center;min-height:44px;padding:0 .85rem;background:#fff;border:1px solid #d9ddd6;color:#15583f;font-weight:700;text-decoration:none}
  .stat-grid,.emergency-grid{display:grid;gap:.75rem;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr))}
  article{background:#fff;padding:.95rem;border-top:3px solid #23684f;overflow-wrap:anywhere;margin:.35rem 0}
  .card-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.75rem}
  b{display:block;font-size:1.08rem;margin-top:.2rem}
  a,summary{color:#15583f;cursor:pointer;font-weight:700}
  summary{min-height:44px;display:inline-flex;align-items:center}
  .action-link,.back-link{display:inline-flex;align-items:center;min-height:44px;padding:0 .85rem;background:#dce9e1;color:#123f30;text-decoration:none}
  form{display:inline-block}
  button{cursor:pointer;background:#15583f;color:#fff;min-height:44px;padding:.6rem 1.05rem;border:0;font:inherit;font-weight:700;margin:.35rem .35rem .35rem 0}
  .btn-danger{background:#8d2f24}
  .pill{display:inline-block;padding:.18rem .55rem;font-size:.8rem;font-weight:700;background:#e4e9e4;color:#23352d}
  .pill--ok{background:#dce9e1;color:#124532}
  .pill--warn{background:#efe8cf;color:#70591b}
  .pill--halt{background:#f5d7d3;color:#7f2218}
  .health-banner{background:#fff;padding:1rem;border-left:5px solid #23684f;margin:1rem 0}
  .health-banner--degraded{border-left-color:#b8860b}
  .health-banner--halted{border-left-color:#8d2f24}
  .health-banner ul{margin:.75rem 0 0;padding-left:1.2rem;display:grid;gap:.45rem}
  .health-banner li span{display:block;color:#4a5a52;font-size:.9rem}
  .table-wrap{max-width:100%;overflow-x:auto;background:#fff;border:1px solid #d9ddd6}
  table{width:100%;border-collapse:collapse;font-size:.9rem}
  th,td{text-align:left;padding:.65rem .75rem;border-bottom:1px solid #e6e9e4;vertical-align:top}
  th{background:#f1f4f0;font-weight:700;white-space:nowrap}
  .review-actions{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.75rem;align-items:center}
  .empty-note{color:#55655c}
  </style><main><h1>台灣足球人｜營運管理</h1><p>僅供授權人員使用。時間同時標示 UTC 與台灣時間，各清單最多 50 筆。</p>${content}</main></html>`,
    { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } },
  );
}

async function submit(request: Request, db: D1Database, auth: Lease) {
  if (
    request.headers.get("origin") !== new URL(request.url).origin ||
    request.headers.get("sec-fetch-site") !== "same-origin" ||
    request.headers.get("content-type") !==
      "application/x-www-form-urlencoded" ||
    !/^[1-9]\d{0,3}$/.test(request.headers.get("content-length") ?? "") ||
    Number(request.headers.get("content-length")) > 2048
  ) {
    return deny(403);
  }
  const data = new URLSearchParams(await request.text());
  const field = (name: string) => {
    const value = data.get(name);
    if (!value || value.length > 150 || data.getAll(name).length !== 1) {
      throw Error("control_denied");
    }
    return value;
  };
  const action = field("action");
  let done;
  if (action === "revoke433") {
    const grant = await db
      .prepare(
        "SELECT owner_token FROM pipeline_leases WHERE lease_name='news-grant:433' AND acquired_at=?",
      )
      .bind(field("issued"))
      .first<string>("owner_token");
    if (!grant) return deny(409);
    await revokeSource(db, "433", grant, crypto.randomUUID(), auth);
    done = true;
  } else if (action === "pause433") {
    if (!(await stillAdmin(db, auth))) return deny(409);
    await db
      .prepare(
        `INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at)
        VALUES ('rel433:pause',?,${sqlNow},${sqlNow})
        ON CONFLICT(lease_name) DO UPDATE SET owner_token=excluded.owner_token,
          acquired_at=excluded.acquired_at,expires_at=excluded.expires_at`,
      )
      .bind(`manual_pause:${crypto.randomUUID().slice(0, 8)}`)
      .run();
    done = true;
  } else if (action === "resume433") {
    if (!(await stillAdmin(db, auth))) return deny(409);
    // Only resume if pause exists AND all three 433 D1 grants are valid.
    // Never delete rel433:slot:* or rel433:call:* reservation rows.
    const validGrants = await db
      .prepare(
        `SELECT count(*) AS n FROM pipeline_leases
        WHERE lease_name IN ('news-grant:433','news-access:433','news-model:433')
          AND ${liveExpiry()}
          AND owner_token = (SELECT owner_token FROM pipeline_leases WHERE lease_name='news-grant:433')`,
      )
      .first<{ n: number }>();
    if (validGrants?.n !== 3) return deny(409);
    const removed = await db
      .prepare("DELETE FROM pipeline_leases WHERE lease_name='rel433:pause'")
      .run();
    if (!removed.meta?.changes) return deny(409);
    done = true;
  } else if (action === "withdraw") {
    done = await moderate(db, auth, {
      action,
      observationId: field("observationId"),
    });
  } else if (action === "requeue") {
    done = await moderate(db, auth, {
      action,
      observationId: field("observationId"),
      runId: field("runId"),
      updatedAt: field("updatedAt"),
    });
  } else if (action === "approveIntel" || action === "denyIntel") {
    done = await moderateIntelEvent(db, auth, {
      action: action === "approveIntel" ? "approve" : "deny",
      eventId: field("eventId"),
      evidenceHash: field("evidenceHash"),
    });
  } else if (action === "withdrawIntelObs") {
    if (!(await stillAdmin(db, auth))) return deny(409);
    await withdrawIntelObservation(db, field("observationId"));
    done = true;
  } else if (action === "revokeSource") {
    if (!(await stillAdmin(db, auth))) return deny(409);
    const res = await revokePersistedSource(db, field("sourceId"), "管理員即時撤權");
    done = res.revoked;
  } else if (action === "pauseIntelGemini") {
    if (!(await stillAdmin(db, auth))) return deny(409);
    await pauseIntelGemini(db, "manual_pause");
    done = true;
  } else if (action === "resumeIntelGemini") {
    if (!(await stillAdmin(db, auth))) return deny(409);
    done = await resumeIntelGemini(db);
  } else if (action === "approve" || action === "deny") {
    const eventId = field("eventId"),
      version = field("version");
    const current = await edition(db, auth, eventId);
    if (current.version !== version || (action === "approve" && !current.canApprove)) {
      return deny(409);
    }
    done = await moderate(db, auth, { action, eventId, version });
  } else {
    return deny(400);
  }
  return done
    ? new Response(null, { status: 303, headers: { ...headers, Location: "/admin" } })
    : deny(409);
}

export async function adminRequest(request: Request, env: AdminEnv) {
  const url = new URL(request.url);
  if (
    !["/admin", "/api/admin"].includes(url.pathname) ||
    request.headers.has("rsc") ||
    !["GET", "POST"].includes(request.method) ||
    (request.method === "POST" && url.pathname !== "/api/admin")
  ) {
    return deny();
  }
  try {
    const auth = await acquireAdmin(request, env);
    if (!auth) return deny();
    try {
      if (request.method === "POST") return await submit(request, env.DB, auth);
      const id = url.searchParams.get("event");
      const intelId = url.searchParams.get("intelEvent");
      const entry = id ? await edition(env.DB, auth, id) : null;
      const intelEntry = !entry && intelId ? await inspectIntelEvent(env.DB, intelId) : null;
      const data = entry ?? intelEntry ?? (await snapshot(env, auth));
      if (!(await stillAdmin(env.DB, auth))) return deny();
      if (url.pathname === "/api/admin") return Response.json(data, { headers });
      if ("queue" in data) return page(dashboard(data));
      if ("evidenceHash" in data) return page(intelDetail(data));
      return page(detail(data));
    } finally {
      await env.DB.prepare(
        "DELETE FROM pipeline_leases WHERE lease_name='news-admin' AND owner_token=?",
      )
        .bind(auth.owner)
        .run();
    }
  } catch (error) {
    return deny(
      error instanceof Error &&
        [
          "control_denied",
          "review_required",
          "run_not_claimed",
          "evidence_changed",
        ].includes(error.message)
        ? 409
        : 503,
    );
  }
}

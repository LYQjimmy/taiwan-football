# Phase 0 — Engineering Baseline

盤點日期：2026-12-08（Asia/Taipei）

Repository：`LYQjimmy/taiwan-football`

工作基準：`origin/development`，`db1c57e4ffae81a1b1da743bc344c4c4c58f370d`

## 範圍與基準

- 已閱讀 `AGENTS.md`、`README.md`、`docs/cross-platform-development.md` 及 `docs/typecheck-baseline.md`。本文件只盤點，不代表已驗證正式 Sites、Cloudflare 或 D1 狀態。
- `origin/main`：`614e5b10f66c3dc1a253af85fe3bd95bd7bd52be`；`origin/development`：`db1c57e4ffae81a1b1da743bc344c4c4c58f370d`。目前 checkout 起始時與 development 同 SHA，工作樹乾淨。
- main → development 有 7 個既有未發布檔案、792 insertions／715 deletions；已保留原狀：`app/globals.css`、`app/matches/page.tsx`、`lib/matches/catalog.ts`、`lib/matches/normalize.ts`、`matches-sidecar/src/index.ts`、`tests/matches.test.mjs`、`tests/seo.test.mjs`。主要功能差異是比賽目錄擴增至 13 個賽事、世界盃資格賽對應多個 API-Football league ID、調整同步請求節流及 payload 結果上限；其餘含樣式與測試變更。
- 目前分支重新命名工具建立的本機名稱是 `lyqjimmy-core-p0`；本次指定的遠端分支仍為 `feature/core-p0`。提交前會明確推送到該遠端 ref，不覆寫既有分支。
- Repository 沒有追蹤中的 `.github` workflow 檔；`gh workflow list` 與最近 runs 查詢均無結果。因此目前沒有可確認的 GitHub Actions CI 閘門。

## 建置與驗證

環境：Node `v24.22.1`、npm `11.19.1`。依 lockfile 執行 `npm ci`，安裝成功；npm 回報 37 個 audit advisories（1 low、16 moderate、17 high、3 critical），本次未執行修補或升級。

| 檢查 | 結果 |
| --- | --- |
| `node scripts/check-local.mjs`：vinext 網站建置 | Pass |
| 同一 portable runner：matches sidecar 建置 | Pass |
| 同一 portable runner：news sidecar 測試 bundle | Pass |
| 同一 portable runner：現有 6 組測試檔 | 37 pass、0 fail、1 skip |
| `npx tsc --noEmit --incremental false` | Pass |

唯一 skip 是 SEO 測試中的 preview build 預設 `noindex`／不輸出 sitemap 測試。Runner 設定 Wrangler/Miniflare 為本機路徑並移除 provider、部署與 credential 類環境變數；未呼叫真實 provider、未部署、未讀寫正式資料。上述是本機 build／mock 測試，不是 Cloudflare 或 Sites 正式驗收。`docs/typecheck-baseline.md` 記錄的舊 junction 解析錯誤在本次獨立 lockfile 安裝後未重現。

## 架構、模組與 API 契約

- **網站與執行環境**：React／TypeScript，vinext 與 Vite 建置；`worker/index.ts` 交由 Cloudflare Worker 處理頁面/API，使用 `ASSETS`、D1 `DB` 與圖片 `IMAGES` bindings。`vite.config.ts` 的本機 D1 設定使用 placeholder ID，不能視為正式 binding。Sites／Cloudflare 的實際發布版本與資源設定未在本輪查證。
- **賽事管線**：`matches-sidecar/wrangler.jsonc` 設定 cron 為每日 UTC 00、06、12、18 時；`matches-sidecar/src/index.ts` 以 API-Football 為主要來源、football-data.org 為部分賽事來源，抓取約 42 天視窗、正規化後以 Bearer token POST 到 Sites ingest。API-Football 請求有 7 秒間隔。Sites handler 驗證 `MATCHES_SIDECAR_TOKEN`、限制 body 2 MB，再由 `lib/matches/ingest.server.ts` 寫入 D1。cron 是否在正式環境啟用未驗證。
- **新聞管線**：`sidecar/wrangler.jsonc` 設定每 5 分鐘 cron；`sidecar/src/index.ts` 從 Meta Graph Business Discovery 讀取 `fabriziorom`、`433`，再呼叫 Gemini 產生分析／assertions／events／文章提案，透過授權的 Sites state/ingest API 寫 D1。每 cycle 最多讀每來源兩頁、處理一個 AI task；使用 lease、cursor/watermark、重試及 health 記錄。cron 是否在正式環境啟用未驗證；此輪沒有改動 News V1。
- **公開 API**：
  - `GET /api/matches` 回傳賽事目錄；`?competition=<slug>` 回傳該賽事 fixtures、`last_synced_at`、`unavailable`。不支援 slug 為 400；D1 讀取失敗回 503。
  - `GET /api/news` 支援 `category`、`source`、`limit`（1–24）與 cursor，僅回傳已發布文章及 `next_cursor`；無效參數/cursor 為 400，讀取失敗為 503。`GET /api/news/:id` 只查已發布文章。
  - `POST /api/internal/matches-sidecar/ingest` 要求 Bearer `MATCHES_SIDECAR_TOKEN`，驗證正規化同步 payload，body 上限 2 MB。
  - `GET /api/internal/news-sidecar/state` 及 `POST /api/internal/news-sidecar/ingest` 要求 Bearer `NEWS_SIDECAR_TOKEN`；支援 `prepare`／`results` cycle、lease 與 schema 驗證，body 上限 256 KiB，繁忙/lease 衝突回 409。
  - 公開 `GET /api/instagram` 為 health/status 用途；測試確認它不呼叫 Meta。
- **D1 與 migration**：`db/schema.ts` 定義新聞原始貼文及 revisions、processing runs、assertions/history、events/sources/merge history、articles/revisions/evidence、source/pipeline health 與 leases；賽事側有 competitions、teams、fixtures、fixture sync runs。repository 有 `0000_lush_power_pack`、`0001_news_system_v1`、`0002_smiling_dreaming_celestial` 三個 migration 及 Drizzle journal。這只確認 Git 內的 migration 歷史；未連線查詢正式 D1 的已套用版本，亦未執行 migration。

契約來源：`app/api/matches/route.ts`、`app/api/news/route.ts`、`app/api/internal/**`、`lib/matches/{normalize,ingest,public}.server.ts`、`lib/news/{sidecar,public}.server.ts`、`db/schema.ts`、`drizzle/meta/_journal.json`、`matches-sidecar/src/index.ts`、`sidecar/src/index.ts`。

## 管線阻塞與待驗證

| 類別 | 盤點結果 | 責任／驗收方式 |
| --- | --- | --- |
| 程式／工程 | 未發現本次 build、typecheck 或既有測試失敗；但沒有 GitHub Actions workflow，push/PR 不會由 repo workflow 自動執行這些檢查。新聞 sidecar 每 cycle 限一個 AI task、每來源最多兩頁，若來源量或 Gemini 延遲增加，處理速度可能低於到件速度。 | Phase 1 建立不含 secrets 的 CI；以 mock 測試及 backlog/health 指標確認吞吐與重試行為，不直接調高呼叫量。 |
| 外部授權／配額 | 賽事 Worker 需要 `API_FOOTBALL_KEY`、`FOOTBALL_DATA_KEY`；目前 repository 對 football-data 僅配置部分 competition code，其餘以 API-Football 覆蓋。程式讀取不了外部帳號授權、賽季 coverage 或目前方案配額。新聞 Worker 需要 Meta Page access token、Instagram business account ID、Graph version，以及 `GEMINI_API_KEY`；實際 Meta 權限、Gemini model 可用性與額度均未測試。 | 由帳號管理者在各 provider 官方控制台核對授權、方案、競賽/季別涵蓋、版本與配額；只存放在既有 Secret 管理，不提供給此 repo。 |
| 正式環境待驗證 | 未查 Cloudflare/Sites 實際部署版本、Worker cron 是否啟用、`DB`／`ASSETS`／`IMAGES` bindings、兩個 sidecar URL/token 配對、正式 D1 migration 狀態、最近同步時間/錯誤/缺隊名或新聞 backlog。正式 D1、Secrets 與外部 API 均未接觸。 | 需人員授權後在既有 Cloudflare/Sites 控制台與正式監控核對；migration 必須先於隔離測試資料驗證，再依發布程序另行核准，不能由本 Phase 0 推定已套用。 |

## Phase 1 修復優先順序

1. **建立 CI 閘門**：使用 Node 24、`npm ci`，執行 portable runner 與 typecheck；PR 以 `development` 為基準，確認 Actions 狀態可見。不要在 workflow 注入正式 secrets 或呼叫 provider。
2. **固定隔離整合測試**：對 matches ingest/public DTO、新聞 state/prepare/results、租約到期、cursor 延續、provider partial failure 使用 SQLite/D1 mocks；保留 13 competition 與 provider 覆蓋邊界測試。
3. **補齊營運可觀測性與容量判準**：定義新聞 backlog、source gap、賽事各 provider 成功率/缺隊名與資料新鮮度的告警門檻，再決定是否需調整目前 per-cycle 限額；不得先增加真實 API/AI 呼叫。
4. **執行授權後的 Cloudflare/Sites 驗收**：核對 secrets 名稱和值配對（不輸出值）、Worker bindings/cron、D1 migration 版本、最近同步與公開 API；使用隔離資料驗證 migration，不以本地 mock 或建置成功代替正式驗收。

## 安全與操作界線

本輪只新增此盤點文件；不修改產品程式、Secrets、Cloudflare 資源或 Sites 設定，不部署、不呼叫正式 provider API、不執行正式 migration。GitHub branch push 與 Draft PR 是此任務明確要求的版本控制動作，不代表發布或合併。

## 參考

- [Cloudflare D1 Worker API](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [Wrangler commands](https://developers.cloudflare.com/workers/wrangler/commands/)
- [Google AI Studio Build mode](https://ai.google.dev/gemini-api/docs/aistudio-build-mode)
- 本 repo：`README.md`、`AGENTS.md`、`docs/cross-platform-development.md`、`docs/typecheck-baseline.md`

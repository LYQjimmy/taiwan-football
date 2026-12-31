# taiwan-football — 台灣足球人

既有網站的完整原始專案，供 Codex、Gemini 與其他工具共同維護。GitHub Repository 已為 **private**，可由取得合法權限的工具 clone；原本「尚未上傳」描述是歷史準備狀態。2026-10-17 已重新認證回讀，未修改既有遠端歷史。

正式網址：https://football-competition-guide-tw.jimmy484002.chatgpt.site

本輪 [MVP 發布手冊](docs/mvp/README.md) 收錄隔離建置、Staging、授權、預算與回滾。下方匯入記錄保留原始背景，MVP 排程、來源及部署現況以手冊為準。

## 來源與分支

- `sites-v27` tag：正式 Version 27 的 89 檔來源。Git tree 與原 commit `7e9a96d435a5fa0652a04c1f37d061f944b8758b` 相同。
- `main`：v27 應用程式，加上交接文件、Secret 忽略規則、本機驗證工具；沒有改動應用程式或修正型別錯誤。
- `development`：main 加上先前未發布的 7 個比賽 API 修改檔案。
- `gemini-test`：從 development 分出的 Gemini 測試分支。連接 AI Studio 前須確認實際目標分支。

未發布分支不代表正式網站狀態。這是新建的乾淨 Git 歷史，不包含舊 Sites repository 的完整歷史；來源識別与差異保留。不要自動 push main 或 force push。

## 架構與功能

React／TypeScript、Next 相容路由，透過 vinext／Vite 建置至 Cloudflare Workers。`app/` 包含入坑／賽制導讀、聯賽介紹、比賽中心、新聞列表與詳情、關於頁，以及公開／內部 API。

`lib/matches/` 保存賽事分類、中文隊名、台灣時間、provider normalization、去重及 D1 讀寫。`matches-sidecar/` 接 API-Football、football-data.org，再透過授權的 Sites ingest 寫入 D1。

`lib/news/`、`lib/ai/`、`lib/meta-instagram.server.ts` 和 `sidecar/` 保存 Meta／Instagram／Gemini 新聞管線、原文及修訂、assertion／event／article、驗證與排程。

`db/`、`drizzle/` 保存 D1 schema、3 個既有 migration 和 Drizzle metadata；不是正式資料列備份。`worker/index.ts` 使用 DB、ASSETS 與圖片處理的 IMAGES bindings。

## 安裝與驗證

需要 Node ≥22.19.0；行為測試使用 `node:sqlite` 的 D1 shim，驗收測試另外啟動本機 Miniflare/workerd 的真實 D1，建議 Node 24。

```sh
npm ci --ignore-scripts
node scripts/check-local.mjs
node scripts/mvp/check-rsc.mjs
npx tsc --noEmit --incremental false
```

portable runner 依序建置主站、match sidecar、news 測試 bundle，再跑既有測試、matches 行為測試、測試工具與 Miniflare D1 驗收；不部署、不套用正式 migration、不執行真實 provider 同步。產物只在忽略的 dist／.wrangler／.test-results。它移除子程序的 provider／部署 Secret 環境變數。

三層驗證的界線：`node:sqlite` shim 證明產品邏輯與 SQL guard；Miniflare D1 證明真實 workerd 的 batch／transaction／constraint／trigger 行為；正式 Cloudflare D1、實際 compatibility date、遠端 migration 與 Secrets **不在**本機 runner 內，需另行授權驗證。營運判讀見 `docs/phase0/matches-quota-runbook.md`。

原 package scripts 保持不變，其中 inline `WRANGLER_LOG_PATH=...` 適用 POSIX shell；Windows PowerShell 可使用上述 portable runner 或先設定 PowerShell 環境變數後直接執行工具。

既有借用 node_modules 的兩個型別錯誤来自 TypeScript 無法解析 rolldown，診斷見 `docs/typecheck-baseline.md`。不要在初始匯入時改為 any 或更換架構掩蓋問題。乾淨安裝的測試結果另見上傳前報告。

## Secret 與資料庫

根 `.env.example`、`config/sites.env.example`、`sidecar/.env.example` 和 `matches-sidecar/.env.example` 只有空值與名稱，保留原本根範本的新聞測試邊界。實際 Secret 留在 Sites Settings／Cloudflare Secret 管理。不要 commit `.env`、`.dev.vars`、OAuth、log、DB 或 node_modules；私人 repo 同樣不得存憑證。

MATCHES_SIDECAR_TOKEN 啟用時須在 Sites／match Worker 同值。Sites 使用 META_GRAPH_API_VERSION，news sidecar 使用 META_GRAPH_VERSION；保留名稱差異。D1 經 cloudflare:workers 的 env.DB 存取，不是 DATABASE_URL 連線。正式 DB ID、account、資料列、Worker 版本與 Secret 都不在 repo 中。

## Codex／Gemini 與正式發布

共同指引在 AGENTS.md、GEMINI.md、docs/cross-platform-development.md。工具使用不同分支，交接 diff／commit 及測試結果，由人審查後合併。

AI Studio 官方支持 GitHub 匯入及雙向同步，但文件未確認指定分支；UI 無法安全確認 gemini-test 時，使用隔離私人 sandbox 或 ZIP／patch 交接。Cloudflare D1／Cron／bindings 仍須原環境驗證；Node／Cloud Run 預覽無法代替。[Google 文件](https://ai.google.dev/gemini-api/docs/aistudio-build-mode)

保留 `.openai/hosting.json` 中既有 project ID、DB binding、r2:null，以及 Sites build integration 和已套用 migration。GitHub 是開發來源，Sites 是發布端。未來明確授權發布後，透過原 Sites project 的 save／deploy 流程，才能更新同一網址；GitHub push 不代表 Sites 已更新。[Sites 文件](https://learn.chatgpt.com/docs/sites?surface=app)

`public/` 全部 6 個原資源保留。外部 Logo／新聞頭像維持原 URL，前次備份快取與 ZIP 不上傳。第三方素材權利未完整審核，沒有擅自宣告開源授權。

## 跨工具交接紀錄

接手順序、分支與重大修改紀錄見 [docs/AI-HANDOFF.md](docs/AI-HANDOFF.md)。本輪文件只在獨立本機分支準備，尚未commit/push；各工具須獨立授權，不能假設已連接。

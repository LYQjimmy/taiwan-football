# Codex 與 Gemini 共用專案

這份交接保留「台灣足球人」既有 React／TypeScript／vinext、Cloudflare Workers、D1、兩個 sidecar 與排程架構。GitHub 保存原始碼，AI 工具提出修改；正式部署仍由既有 Sites／Cloudflare 發布流程完成。本文件描述開發流程，不代表已連接 AI Studio、建立遠端 sandbox 或執行部署。

## 分支用途

| 分支 | 基準與用途 |
| --- | --- |
| `main` | 正式 Sites v27 的來源 commit `7e9a96d435a5fa0652a04c1f37d061f944b8758b`，加上備份／跨平台交接文件與設定。交接內容不代表網站已發布新功能。 |
| `development` | 在上述基準上保存原本 7 個未提交修改檔的開發狀態；包括 13 項賽事 API 工作。這些變更須另行驗證，不能視為已正式啟用。 |
| `gemini-test` | 從 `development` 建立的 Gemini 實驗分支；用於先確認工具能讀寫既有專案與正確分支，再審查差異。 |

建議將 `main` 設為受保護分支。Codex 與 Gemini 的每個新任務從明確分支、相同基準 commit 開始，使用獨立 feature branch；透過 diff／pull request 審查後合併至 `development`，發布準備完成再合併至 `main`。同一批檔案避免由兩個工具同時修改；不使用 force push。GitHub 變更不等於 Sites 發布，也不應自動觸發正式 D1 migration、sidecar sync 或 deploy。

## AI Studio 的 GitHub 能力與待驗證處

Google 官方 Build mode 文件已記載從 GitHub 匯入既有程式，以及向 repository 推送、拉回更新的雙向同步；因此可以將 GitHub 作為共同原始碼來源。官方文件並未明確說明可選擇或切換指定 branch，不能據此宣稱 AI Studio 已能安全地只修改 `gemini-test`。首次連接時必須核對實際匯入／寫入的 repository、branch 及變更內容。[Google AI Studio 官方 Build mode 文件](https://ai.google.dev/gemini-api/docs/aistudio-build-mode)

先在 `gemini-test` 做小範圍試驗，只接受可審查的原始碼差異。AI Studio 的預覽結果不能取代 Cloudflare 的驗證：本專案 `db/index.ts` 使用 `cloudflare:workers` 的 `env.DB`，Worker 需要 ASSETS／DB／IMAGES bindings；獨立 sidecar 使用 Cloudflare scheduled handler。不能為了 AI Studio preview 能啟動，逕自替換 D1、刪除 sidecar、改成另一套資料處理或部署架構。

## 無法安全選擇 branch 時的替代流程

若 AI Studio 實際介面無法確認指定 branch，建立另一個 private repository `taiwan-football-gemini-sandbox` 作為程式實驗副本，再將 Gemini 的變更以 patch 或經審查的 commit 帶回主 repository 的 feature branch。

建立 sandbox 時，僅在另一份獨立副本移除 `.openai/hosting.json` 的 production `project_id`，避免沿用正式 Sites 發布目標；主 repository 的 manifest 保持原樣。sandbox 不放入 production secrets、Cloudflare OAuth／API 憑證、D1 正式資料 dump、正式部署 workflow。保留 Worker／D1 的 source 與 schema 以供理解架構；需要執行後端時使用獨立測試 binding 及測試環境，不使用正式 internal endpoint、排程或資料庫。

授權範圍必須依實際畫面核對：GitHub App 安裝通常可選擇 `Only select repositories`，只授權 private sandbox；公開 repositories 仍有至少唯讀可見性。OAuth App 若要求廣泛的 `repo` scope，單純選了一個 sandbox repository 不保證授權只限該 repository。不能縮小到符合需求的權限時，不連接 repository，改採 ZIP 匯入與 patch 手工交接。[GitHub App 安裝與選定 repositories](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party)、[GitHub OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)

## 驗證與密鑰管理

開發副本依 lockfile 安裝依賴，檢查 `typecheck`、Sites build、相關 news／matches／sidecar tests；本機 junction 型別問題見 [typecheck-baseline.md](typecheck-baseline.md)。驗證 Worker、D1 SQL 與 migrations 時，沿用 Cloudflare／Wrangler 的本機或獨立測試環境。`--remote`、production migration、deploy、受控同步及設定正式 secret 都是發布階段動作，不能混入一般預覽檢查。[Cloudflare D1 API](https://developers.cloudflare.com/d1/worker-api/d1-database/)、[Wrangler 官方指令](https://developers.cloudflare.com/workers/wrangler/commands/)

API Key、token、密碼、OAuth credentials、`.env`／`.dev.vars`、`.wrangler` logs 及真正的 secret 值均不進 Git，private repository 也一樣；範本只記錄變數名稱和空值。測試環境使用獨立 secret；正式 secret 留在既有 Sites runtime／Cloudflare secret 管理機制。`MATCHES_SIDECAR_TOKEN` 與 `NEWS_SIDECAR_TOKEN` 是兩條 internal 管線的授權邊界，Sites 與對應 sidecar 的值必須一致，且不能放進前端或 AI 對話。

正式發布前審查 API contracts、D1 migration、provider quotas、cron、secret binding 名稱與 internal endpoint，核對 account、project ID 及基準版本；部署後驗證既有頁面、API、資料與自動更新。沿用相同 Sites 專案發布才是保留原網址的路徑；AI Studio 自己的 deployment 並不更新原 Sites 網址。這份 repository 沒有替本次備份執行任何發布或正式設定變更。

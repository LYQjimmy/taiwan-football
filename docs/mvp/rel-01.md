# 台灣足球人｜REL-01 一次性放行清單

[PR #29](https://github.com/LYQjimmy/taiwan-football/pull/29) 延續 INT-02。僅本機合成驗收。新增費用上限 NT$0，任何未確認、需付費或可能自動扣款的環節維持關閉。核准文件只留證據編號、責任人、期限及核准範圍，密鑰只進受控 Secrets 管理介面。

| 放行項目 | 已完成 | 一次提交的資料、核准人與操作位置 | 成功判定 | 費用風險及停止／回退 |
| --- | --- | --- | --- | --- |
| A 比賽 | 官方直申方案檢查、D1 保留、限額與緩衝、拒絕轉址 | 帳戶持有人在[後台](https://dashboard.api-football.com/)核對直申 Free、可用賽季、共用量、硬停、展示及快取權與有效期。依[授權表 P1、P3](authorization.md)核准兩端相同日額及時段 | 合約涵蓋公開用途，限制值低於可分配額度，狀態查詢與帳本一致 | [方案](https://www.api-football.com/pricing)及[使用條款](https://www.api-football.com/terms)須逐案確認。超額、429、用量不明即停同步，失去展示權另關讀取 |
| B 新聞 | 只允許 433、每頁與每次模型派送驗權、D1 預扣、撤回下架 | 內容方提供 433 保存、改寫、AI 處理、展示及刪除權。App 負責人在 [Meta](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/business-discovery/)核對審查、版本、帳戶與 token 權限。在 [AI Studio](https://aistudio.google.com/rate-limit)核對指定模型、專案共用量、資料條款、地區及免費硬停 | 簽核記錄齊備，單來源合成流程成功，範圍、到期日與三個 D1 授權一致 | [Gemini 計費](https://ai.google.dev/gemini-api/docs/billing)與[限制](https://ai.google.dev/gemini-api/docs/rate-limits)須實查。無法排除計費、權利不清、權限錯誤即停。權利終止須撤銷來源 |
| C 管理 | 驗章、明確名單、短效權限、版本審核、不可公開快取 | 身分管理人核准每位操作員、專用網域、Access 應用與下列信任根，在 Zero Trust 及 D1 分別設定 | 具名本人可進，普通登入、偽造、撤權及 RSC 均拒絕，無快取命中 | 核對席位及網域費。異常先封入口、撤銷 D1 與 Access 工作階段，重新驗證 |
| D 平台 | 沿用專用 Staging、空 Cron、具名入口、三份 Worker 產物 | 資源管理人在 [Cloudflare](https://dash.cloudflare.com/) 及 Sites 確認帳戶、D1 UUID、三個既有 Worker、版本、私有入口、綁定支援、原專案／受眾／網址、復原點與簽核公鑰 | 只讀盤點與簽核相符，現有方案有足夠 CPU、儲存、流量、查詢及建置餘裕，沒有額外費用 | [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/)、[D1 限制](https://developers.cloudflare.com/d1/platform/limits/)、Images、Logs、Sites、CI 與備份都需核費。資源或費用漂移即隔離 |
| E Staging | 已整合本機建置、驗前檢查、D1、dry-run、管理及排程合成測試 | 發布人依[既有手冊](README.md#3-staging-操作順序須獨立核准)和[驗簽規則](final-r1.md)核准精確 SHA、產物摘要、時窗、獨立讀寫身分及每次操作 | CI、備份復原及私有測試皆通過，無真實金鑰、Cron、公開路由或供應商流量 | 僅用額度內專用資源。任何漂移即停止，隔離後退回已核准版本 |
| F 正式 | 已保留讀取與同步分離、停機及[回退程序](recovery.md) | 負責人確認 E 證據、當次範圍、備份、前版 ID、監看人與停止窗口。分開核准合併、發布、遷移、讀取與排程 | 先全關，核對私有管理與公開頁面，再逐項 P1–P4。檢查新鮮度、撤權、快取、帳本及錯誤率 | 費用或展示權不確定立即關閉相應項目。凍結寫入，先隔離再回退，禁止以舊資料回復權限 |

## C 的設定與撤權

1. 由受控入口保護專用 HTTPS 網域上的 `/admin` 與 `/api/admin` 全部子路徑。禁止 bypass、服務身分及快取，限制具名人員並要求 MFA。驗證代理會移除客戶端冒名 Header，傳遞 [Access 應用 JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/)。主站只認已驗章的 `Cf-Access-Jwt-Assertion`。ChatGPT 帳號、email Header 和一般使用者登入都不能取得權限。
2. 只在獨立批准的主站設 `MVP_STAGE=production`、`REL_ADMIN_ORIGIN`（無尾斜線）、`REL_ADMIN_ISSUER`（團隊 HTTPS 網域）、`REL_ADMIN_AUD`（64 位小寫十六進位）、`REL_ADMIN_SUBJECTS`（核准 sub，逗號分隔無空白）。從已確認的 issuer 取得[公開簽章金鑰](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)，僅固定可信 `{keys:[...]}` 為 `REL_ADMIN_JWKS`。輪替前雙人覆核並換釘，未知 kid 拒絕。限 RS256、人員型應用 token，有效期最多一小時。
3. 僅授權管理人可透過受控 D1 參數化操作簽發。核准後綁定完整 `rel-admin:<sub>` 及未來 UTC 毫秒 ISO 到期日。到期後重新核准並更換世代。網頁沒有自我授權功能。

```sql
INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at)
VALUES (?,lower(hex(randomblob(32))),strftime('%Y-%m-%dT%H:%M:%fZ','now'),?)
ON CONFLICT(lease_name) DO UPDATE SET owner_token=excluded.owner_token,
  acquired_at=excluded.acquired_at,expires_at=excluded.expires_at;
```

撤權時先以精確的同一名稱執行 `DELETE FROM pipeline_leases WHERE lease_name=? AND lease_name GLOB 'rel-admin:*'`，再移出名單並撤銷 Access 登入。確認舊 token 讀寫均遭拒。每次請求持有至多 30 秒的單一管理租約，競爭時稍後再試。寫入同時驗證授權世代。版本改變需重讀，爭議未解不可核准。僅未產生斷言且結構驗證失敗的當前工作可重新排隊，按鈕不直接派送。

## B 的接線與停機

- 兩端須有 `MVP_STAGE=production`、`REL_NEWS_SYNC=433`、`REL_NEWS_UNTIL`（UTC 毫秒 ISO）及獨立隨機 `REL_NEWS_TOKEN`。新聞 Worker 僅綁 [HTTP Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/) `NEWS_SITE` 指向主站。沒有可配置上游網址。若 Sites 無法提供這條可信通道就維持關閉，禁止繞道公共 API。舊雙來源 token 不適用。
- 主站另須 `REL_NEWS_GRANT`，與 token 分別產生 32 bytes 安全亂數，以 base64url 無填充編碼。由權責人以參數化 D1 batch 建立 `news-grant:433`、`news-access:433`、`news-model:433` 三筆 pipeline_leases，各自綁相同 grant 世代作 owner_token、當下 acquired_at 及不超過批准期限的 expires_at。兩時間均為 UTC 毫秒 ISO。不得自行發出、沿用已撤銷世代或讓舊觀測繼承新授權。
- 核實後才能在主站綁 `REL_META_PERMISSION=business-discovery-433`、`META_PAGE_ACCESS_TOKEN`、`META_IG_BUSINESS_ACCOUNT_ID`、`META_GRAPH_API_VERSION`（v主版.次版）、`GEMINI_API_KEY`、`REL_GEMINI_FREE=confirmed`。這些聲明無法代替供應商帳戶查核。依獨立專案餘額設 `REL_GEMINI_DAY_LIMIT`（1–96）、`REL_GEMINI_RPM`（1–6），上限是本版保護值。每次保留不退款，太平洋時間換日，滾動 60 秒。另核對 TPM、模型與其他使用者，無法保證零費用就不開啟。
- 本輪 Cron 留空。另案批准才可選 UTC 整點，每小時最多一次，每次一頁、一筆模型工作。相同時段重送回 409，失敗也不補跑。Meta 失敗或 Gemini 401、403、429 會寫入 `rel433:pause`。手動停機可由授權人插入同名暫停列（owner_token 填操作單號，時間均填當下 UTC，存在即停止），同時停用排程、移除兩端同步開關。已送出的請求無法召回。
- 在私有儀表板檢查來源、最後結果與保留量。`meta_failure` 查核 token、權限與回應格式，`model_quota`、`model_budget` 查核共用量與重置，`model_permission` 核對專案，長時間 running 或 cycle_failed 先核對 D1 與工作世代。單篇撤回用來源貼文按鈕，權利終止立即關 `MVP_NEWS_READ`、隔離快取並撤銷整個 433 來源。確認清單、內頁、API 與 RSC 隱藏。先撤權再清理；大批清理中斷要在隔離狀態核對剩餘觀測。
- 恢復前確認故障解除、簽核未過期、額度足夠及權限一致。撤銷後必須新世代與新觀測。僅授權人可刪除精確的 `rel433:pause`，保留時段與預扣紀錄，等待下個核准時段。展示另需 P2。不得啟用舊協定或第二來源。

## E、F 的驗收證據

依 [Core CI](../../.github/workflows/core-ci.yml) 先跑完整本機回歸。另將乾淨 `d2ded66` 的 dist 複製到 `.test-results/int02-baseline`，執行 `node scripts/mvp/recovery.mjs --int02`。使用 `node --test scripts/mvp/rel.test.mjs` 驗收模擬 Access、D1 管理、私有派送及預扣。Staging 依序執行 `node scripts/mvp/staging.mjs` 的 build、preflight、migrate-local、dry-run、smoke，檢查相同 SHA、摘要及空排程。實際 Staging 仍拒絕管理和同步，正向驗收限隔離 workerd 及模擬出口。

復原時先停排程與寫入，封閉網路和快取，核對備份與相容版本。在隔離副本清除管理授權及舊同步授權，重播撤權與下架、對帳當日額度和保留量，無法對帳就維持硬停。檢查外鍵、版本、對照文章、無權存取、最新資料時間及前版回讀後，才可重新簽核。禁止覆寫既有 migration 或回復舊 Secrets。

## REL-01-FINAL 合併前驗收

| 決策 | 所需證據及核准 |
| --- | --- |
| 合併至 development | 以 [PR #29](https://github.com/LYQjimmy/taiwan-football/pull/29) 最新 head 與 development 核對 Core CI 測試合併點、以下本機補驗及 diff。通過後可送人工合併審查。若 head 或基線變動，重核對受影響測試 |
| 部署至隔離 Staging | 另須 D、E 的專用帳戶、資源與費用核實、信任根、備份、已核准的版本與隔離入口。合併後在獲准分支重新建置與簽核摘要。不能沿用 CI 暫時合併點的產物 |
| 正式發布 | 另須 A–F 適用項目、Staging 實測、容量和回退證據、正式操作者與發布窗口。部署、資料讀取、同步、排程逐項核准。未核准的項目保持關閉 |

### 可重現指令

乾淨工作樹依 [MVP 手冊](README.md) 完成建置，僅使用合成資料。以下命令均在專案根目錄執行。

- Core CI 已執行 `node --test scripts/mvp/rel.test.mjs`。同一有效租約取得後分別替換、刪除授權，確認撤回寫入遭拒及已發布內容不變。模擬 429 後關閉 workerd，重開同一本機 D1，比對暫停、預扣、時段紀錄，確認停機 403、人工恢復後同時段 409。僅老化合成時段紀錄模擬下一時段，不清除預扣。
- Chromium 為獨立本機驗收。沿用[現有 Playwright 安裝](evidence.md)與可用的 Chromium，執行 `node --test scripts/mvp/admin.browser.mjs`。390px 拒絕及 1280px 核准均須同源 POST、303、待審清空、D1 狀態正確、無水平溢出或外站請求。代理只在 loopback 翻譯同源網址並注入合成簽章，不證明線上 Access 已接通。
- 冷備份與回退沿用上節 `--int02` 指令。核對 [INT-02 基準](https://github.com/LYQjimmy/taiwan-football/commit/d2ded66885a13f69240663e77bfb20f53aa174ca) 的乾淨 dist。此演練只證明本機讀取回退與復原，正式回退需另核准已部署的安全版本。各次 SHA、CI、獨立驗收結果以 PR 最新紀錄為準。

### 遠端正向驗收的隔離方式

現行 [PrivateStaging](../../config/mvp/staging-entry.js) 只允許合成讀取，管理及內部同步入口應回 404。新聞 Worker 未綁定主站且無 Cron。現有 [smoke](../../scripts/mvp/sidecar-smoke.mjs) 在本機 workerd 以模擬接收端測試封裝後的排程。遠端正向測試尚未執行，現有 Staging 命令不能直接完成。

1. 另案核准限時專用驗收環境與測試驅動程式。使用獨立帳戶、無公開 Worker 路由、空白合成 D1、測試身分與信任根。先證實和正式帳戶、資料、服務、DNS、憑證隔離及零增費。只允許測試閘道、測試綁定和模擬接收端。無法強制阻斷供應商出口就停止。不得把既有 Staging 切成 production、放寬程式條件或啟用 Cron。
2. 管理驗收使用隔離副本，僅在該副本模擬正式執行條件。以專用 Access 應用及具名測試人員經私有閘道進入，測試來源 Header 清洗、正確 JWT、錯誤受眾、未授權、同源核准／拒絕、撤權後舊憑證、RSC 及 no-store。核對 D1 和代理快取，保留去識別化結果。
3. 私有綁定驗收在隔離副本將 NEWS_SITE 綁至測試接收 Worker。由經審核的私有驅動程式一次性呼叫相同 scheduled 匯出，驗證收到固定內部 POST、時段與合成驗權結果，禁止紀錄 token。再以隔離主站副本驗證錯誤 token、缺 grant、暫停皆拒絕。完整正向發布僅在可強制攔截 Meta、Gemini 至合成回應器時測試，否則標記未驗，禁止連往真實供應商。
4. 測試前後對照既有 Staging 的版本、綁定、入口拒絕及空排程。收回臨時身分、測試授權與綁定，依核准程序清理隔離副本。任何越界、意外費用、資料外送或回退失敗立即停止並隔離。

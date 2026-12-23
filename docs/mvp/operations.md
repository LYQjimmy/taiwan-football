# 營運盤點與交接

| 責任 | 既有入口 | 使用邊界 |
| --- | --- | --- |
| 比賽服務狀態 | `/api/matches?competition=premier-league`、`app/matches/[competition]` | 完整同步與收到資料時間分開。沒有完整同步不可標為成功，503 不快取。 |
| 額度 | `getQuotaDashboard`、`lib/matches/quota.server.ts` | 伺服器唯讀快照可看當日帳本、保留額、lease 和未結清項目。禁止以重試歸零。 |
| 寫入健康 | `diagnoseSyncRuns`、`detectFixtureDrift`、`listNormalPartialSyncs` | 事件摘要、只有證據的異常和正常 partial 分開判讀，對照[既有維運手冊](../phase0/matches-quota-runbook.md)。 |
| 告警 | `lib/matches/alert-rules.ts` | 純函式處理嚴重度、去重與解除。沒有證據證明已持久化或接上實際通知。調整頻率時同步檢查 interval、grace 和 stale 門檻。 |
| 新聞 | `/api/instagram`、`source_health`、`pipeline_health`、`processing_runs` | 公開健康回應只列 433 的簡要狀態，不呼叫上游。歷史成功不代表現有授權。 |
| 撤權 | `lib/news/observations.server.ts` 的 `changeAvailability`、`revokeSource`、`suspendNews` | 沿用既有管理 lease 與證據治理。換 grant 不重綁舊稿，重新觀測、審核後才可再次公開。 |
| 寫入 | `/api/internal/*-sidecar` | 只供既有內部協定，無公開管理入口。Staging 阻擋，新聞雙來源部署停用。 |

`node scripts/mvp/operations.mjs` 使用隔離 D1 和既有 harness，建立有 fixture 但無完整同步狀態的案例。確認唯讀儀表板與診斷、異常偵測、預設間隔 6 小時加寬限 1 小時內不告警，超過門檻後只通知一次。測試不連接帳戶、不送通知。

## 離線面板與復原檢查

Node 24 完成主站建置後，從專案根目錄執行 `node scripts/mvp/operations.mjs`。工具只讀本次啟動的本機 Miniflare，寫入合成案例後以既有診斷和唯讀 API 產生 `.test-results/ops-*/dashboard.html`，實際路徑顯示於終端。以本機檔案開啟即可。面板不接受外部網址或任意檔案，不載入外部資源，不輸出原始錯誤、保留單識別碼或憑證。不要將它放入 public、部署包或公開 CI artifact。無帳本時用量顯示未知，新聞停用與過往健康分別呈現。

`node --test scripts/mvp/ops/test.mjs` 驗證欄位白名單、時間倒退、缺列、撤回及正向對照。完整 runner 包含這組測試及合成面板。跨版本復原另須按[復原手冊](recovery.md)備妥舊版建置。

## 交班

每日核對來源到期日、實際可用免費餘額、分賽事時間、失敗類別與 D1 用量。每次變更保存部署版本、核准單和結果。遇到授權失效、費用不明、超額、lease 異常或重複寫入，立即依[事故流程](recovery.md)停止受影響管線，保留去識別時間與原因。未啟用管線請標示為停用，勿當作持續失敗重試。每週複查備份是否可用，升版前重做隔離復原。

## NVIDIA 原型交付後

本分支未收到可核對的原型版本，暫緩採用判斷。先索取版本、資料流、執行位置、權限清單、授權與成本、脫敏範例和失效模式。以同一批合成案例比較既有功能，只考慮能補足缺口的部分。驗收須滿足新增費用為零、最小讀取權限、無憑證或原文外傳、可拔除且不影響同步。優先採用既有唯讀快照的私有介面，禁止提供 DB 管理權、建立公網管理 API 或自動啟用修復。若涉及外部服務、付費、寫入或新資料用途，退回另案審批。此次未另做儀表板、告警服務或 NVIDIA 整合。

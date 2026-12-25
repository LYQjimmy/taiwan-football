# 備份、事故與回復

REL-01 使用 [最新驗收指令](rel-01.md#可重現指令) 與 `node scripts/mvp/recovery.mjs --int02`，前版為 `d2ded66`，目錄為 `.test-results/int02-baseline`。下列未帶參數指令及摘要保留早期基準，不能當成本輪簽核證據。

## 可重做的本機演練

1. 另以乾淨 worktree 取 `b8e8ba73e85b63a6909fce0f8e8a24d36798710f`，依 README 安裝並 build。將該份 `dist` 整個複製為本分支的 `.test-results/baseline`，確認直接包含 server、client。本輪保存了整合階段的原始 build。不要混入 .env、舊 D1 或憑證。
2. 建置本分支後執行 `node scripts/mvp/recovery.mjs`。工具拒絕相同入口的兩份 build，在隨機、忽略的目錄建立本機 D1。先於 0005 填入合成比賽，升至 0007，檢查舊資料、外鍵與新增欄位。
3. 在另一個 D1 產生完整合成資料，停止 workerd 後冷拷貝。重啟原庫刪除合成賽程證明可偵測差異。從備份複製到第三路徑，以新版、舊版、新版依序執行 11 項 HTTP 檢查，逐次比對全部使用者表的排序內容摘要及外鍵。最後關閉兩個讀取開關，確認新聞為空、比賽 API 回 503、資料不變。
4. 此次入口 SHA-256 為舊版 `323e7bb378fb61252ccc63694f281a19fc43c13e59d3e7d6b2237822bafa6951`，新版 `4f09e5f05e114d3de1178befb1765aba4ff0912310a7955b815f6f42b8ae4a9c`。環境或重新建置可能改變摘要。演練只證實讀取回滾。舊版無本輪安全開關，禁止直接當作可放行的遠端回滾版本。

### 跨快照與撤回反例

`recovery.mjs` 在合成來源庫注入時間倒退和缺列，並在每次版本切換後以相同 fixture ID 比對備份前後時間。空基準、重複 ID 或無效時間均不能作為成功證據。此比較只涵蓋基準集合，不能取代完整內容摘要。

另從未修改的備份建立隔離副本，新增同一 433 授權下的合成對照文章。先確認未重播撤回時檢查會失敗，再模擬移除原文章的觀測權限，要求完整清單已隱藏撤回文章、詳情回 404，對照文章仍可見且詳情回 200。分頁未完不放行。此處僅模擬單一觀測撤回，不替代正式撤權紀錄重播、快取清除或遠端還原驗收。

## 遠端操作須另案核准

- 每次升版前及核准後的日常備份，由維運者記錄帳戶、DB 名稱與 ID、UTC 時間、版本、migration 清單、表列數及還原點。先核對免費保留期和既有受控儲存空間。無可用空間、授權或保護措施就暫緩。D1 Free 官方 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) 文件列出 7 天，實際可用範圍須在授權後確認。復原時間及可容忍資料損失由負責人簽核，尚無遠端量測。
- 需要離線副本時，停止寫入，等候已送出的請求結束，依 [官方匯出流程](https://developers.cloudflare.com/d1/best-practices/import-export-data/) 在獲授權且加密的非 repo 路徑執行 `wrangler d1 export <已核對的庫名> --remote --config <該環境專用設定> --output <受控路徑>`。檢查退出碼、非零大小與 SHA-256。匯出可能含受限文章與授權資料，依合約期限加密、限權和到期刪除，禁止上傳 Git、聊天、CI artifact 或直接灌進 Staging。
- 事故時先停 Cron、阻斷 Sidecar 入口與 provider egress，撤除同步設定與來源權限，隔離流量、暫停相關讀取。既有成功比賽 API 可能有快取，必要時另案核准清除。保存事故前後還原點，禁止重設每日帳本、直接釋放 reservation 或把部分資料當完整成功。
- 程式問題優先用經批准的相容舊版本，保持 DB 向前相容。回滾前核對舊版路由、來源阻擋、Secrets、綁定與觸發器，故障期間維持外層停機保護。[Workers 回滾](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/) 不回復 D1。Sites 主站使用原專案的已知安全版本。
- 資料問題須另案獲准，在隔離空庫驗證匯入或按 Time Travel 官方程序評估指定還原點。核對 schema、索引、trigger、外鍵、列數、重複賽事、新聞證據、grant 世代、未結算額度、部分寫入與時區。依最新撤權與刪除紀錄重新套用限制，避免回復舊授權。對帳完成前維持封鎖，依序驗證只讀、核准切換、再觀察，任一不符撤回流量。禁止降版 SQL、改寫已套用 migration 或自動恢復 Cron。

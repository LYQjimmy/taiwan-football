# MVP-Final-R1 發布安全與 CI

## 修正前後

基準 [a1102e3](https://github.com/LYQjimmy/taiwan-football/commit/a1102e31625e258e01b70891150b101024bf5560) 的 Core CI 和 portable runner 都沒有執行 scripts/mvp。於臨時目錄為舊 preflight 提供合成 server、client、match dist，僅保留 main 欄位的 wrangler.json，結果為 `preflight OK`，連無效的合成入口也被複製。獨立執行舊版身分條件式，兩組不同的模擬帳戶和庫 ID 均可自行組出通過的字串。重現時沒有執行遠端命令。

### R01

保留既有 runner 及 955 pass、1 skip 基準。Core CI 接續執行 6 項 policy 測試、4 種 release 組合、11 個主站 smoke 請求及 Staging 防護測試、獨立建置、preflight、migrate-local 和 smoke。任一步失敗終止。只使用本機合成資料、mock 與隔離 workerd D1，不注入正式憑證，不保留 checkout credentials。Staging CLI 在 CI 禁止遠端操作。migration 以全新目錄執行，逐項比對 8 個檔名和順序、檢查 payload_digest 與外鍵。

瀏覽器需另備 Chromium 及 Playwright，效能量測需穩定主機，復原演練需先前版本的建置。三者皆為[獨立驗收](evidence.md)，本輪不計入 Core CI。GitHub PR 工作流程使用實際 checkout 的 HEAD，可能是 GitHub 的合併測試 commit。CI 產物不可直接拿來部署。

### R02

1. 使用乾淨且受信任的 checkout、鎖定依賴與 Node 24。`node scripts/mvp/staging.mjs build` 從 Git HEAD 以私有 index 匯出獨立目錄，只建置該版本的主站與兩個 Sidecar 入口，不讀工作區 dist。舊的選取紀錄會失效。部署候選必須在已核准分支，不能是 detached HEAD。
2. `.test-results/staging-build.json` 包含目錄及 build 物件。記錄分支、完整 commit、builtAt 毫秒和 digest。SHA-256 範圍為實際打包的所有檔案路徑及內容，包含前後端、兩個 Sidecar、部署設定及 8 份 migration。忽略目錄本身不是授權憑據。每個動作先驗證 digest 再建立專用副本並重驗。HEAD、分支、檔案、時間不符，或工作區不乾淨時停止。有效期為 60 分鐘。重新建置要重新核准。
3. `node scripts/mvp/staging.mjs preflight` 只證明本機可用。`node --test scripts/mvp/staging.test.mjs` 使用短暫金鑰、虛構資源與記錄次數的 callback，涵蓋錯誤帳戶、庫、Worker、版本、分支、核准內容、時間、費用及核對中途異動。沒有 CLI mock 開關。正常案例也不發出真正請求。
4. `config/mvp/staging-trust.json` 的 accountId、databaseId、approvalKeySpki 目前皆為 null，遠端命令在任何網路請求之前即拒絕。未提供可核對身分，禁止猜測、從執行環境自行指定或借用正式資源。日後須另案審查專屬 Staging 帳戶、D1 UUID 與離線簽核公鑰或其受控載入方式，同步更新未設定信任根的驗收條件。私鑰永不進入 CI、部署程序或 Git。
5. 固定資料庫名稱為 tw-football-mvp-staging-db，Worker 對照見[手冊](README.md)。僅支援已存在的獨立測試資源。空白環境首建沒有授權流程，禁止以 deploy 代建。

## 人工授權與唯讀核對協定

以下程序尚未獲授權，也沒有實際連線。承辦人須獨立核對已審查的 branch、SHA 與乾淨建置摘要，不能直接簽署未核對的本機檔案。現有文字式 STAGING_APPROVAL、STAGING_ACCOUNT_ID 和 STAGING_D1_ID 均拒絕。只在批准後，以受控方式指定 STAGING_APPROVAL_FILE、最小權限的 STAGING_READ_TOKEN 與獨立的 STAGING_CF_TOKEN。禁止在命令列、報告或版本庫記錄憑證。

- 核准檔為 JSON envelope，payload 是 UTF-8 JSON 字串，signature 為該字串原始位元組的 Ed25519 簽章，以 base64 表示。公鑰使用 SPKI DER 的 base64。程式只驗簽，不提供簽發工具。
- payload 欄位依 [mock fixture](../../scripts/mvp/staging.test.mjs) 的 approval 結構。repository、stage、accountId、databaseId、databaseName、workers、三個 versions 必須精確指定。build 必須與完整建置紀錄相同。request 限單一 action、target 與 version。只有 rollback 可指定另一個版本 UUID，其餘為 null。issuedAt、expiresAt 為 UTC epoch 毫秒，必須在建置後核准，有效期最長 10 分鐘。核准檔只對應該次操作範圍，未提供跨主機防重放服務。
- budget 五欄必須明示 Workers 和 D1 為免費、用量足夠、無額外付費項、增額上限新台幣零元。由核准人核對[官方費率及實際帳戶](authorization.md)，包括儲存、Logs、Images、共用額度，以及路由與版本安全。缺少任一證明就禁止簽發。資源 API 不證明帳單，程式不會自動查帳或購買服務。
- 先驗本機建置和簽章，再使用唯讀憑證、固定 Cloudflare API 來源、禁止轉址、每次 10 秒逾時。只 GET [帳戶](https://developers.cloudflare.com/api/accounts/methods/get/) 與該帳戶下的 [D1](https://developers.cloudflare.com/api/d1/methods/get/)，比對 ID、UUID 和名稱。依固定腳本名稱核對 [部署](https://developers.cloudflare.com/api/workers/deployments/methods/list/)、[子網域](https://developers.cloudflare.com/api/workers/legacy/scripts/subdomain/methods/get/)、[排程](https://developers.cloudflare.com/api/workers/scripts/schedules/methods/get/)與[版本資源](https://developers.cloudflare.com/api/workers/legacy/scripts/versions/methods/get/)。最新部署必須單一版本承接 100%，逐一核對已簽版本、無公開子網域或預覽、空 Cron、主站唯一 DB 綁定與 Sidecar 無 D1。回滾另核對舊版。缺失、查無、權限不足、格式不符、逾時或不符預期均停止。
- 唯讀核對後在執行前再驗本機套件、HEAD、核准與時效。讀取和實際寫入無跨 API 原子性，仍需受控變更窗口、禁止並行發布、人工確認外部路由及部署後版本。尚未驗證真實帳戶 API 及權限。若實際回應與契約不同，保持封鎖並另案校正。

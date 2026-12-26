# 台灣足球人｜RPL-01 分批放行單

基準為 [PR #27 合併版](https://github.com/LYQjimmy/taiwan-football/commit/c77a8ef03eb499ee8c6bacb16a5b92159954a356)。**目前禁止遠端執行**。下列各批須分開核准，不能整頁串跑。所有動作的增額上限均為 **NT$0**，帳戶、餘裕、授權或復原能力不明就停止。不自動升級、購買、重試或啟用備援。以下預算分列供應商 HTTP 與自建工具的管理請求。Wrangler 內部管理請求數隨版本和上傳內容而變，未實測前不可聲稱固定，無法接受此風險時停在唯讀階段。

## 本機證據與已知邊界

- 在 Node 24 執行 [既有準備程序](README.md)，另跑 `node --test scripts/mvp/schema.test.mjs scripts/mvp/matches-release.test.mjs`。正式 journal 依序有 0000–0007。0001 歷史上只有 SQL，0002 的 prevId 指向 0000。以 SQLite 重放、對照 23 張業務表、36 個明訂索引、結算 trigger、外鍵與最新 snapshot，再由 Drizzle 比對 schema。保留原檔。
- [目錄](../../lib/matches/catalog.ts) 的 13 項賽事展開成 19 個聯賽 ID。[排程與解析](../../matches-sidecar/src/index.ts) 先讀 status，經主站驗證、claim A、同日 catalog cache 或 leagues、完整計畫 claim B、UTC fixtures，最後交給既有 [Ingest](../../lib/matches/ingest.server.ts) 與 [Ledger](../../lib/matches/quota.server.ts)。沿用 [診斷及 drift](operations.md)。未採用的 football-data.org 不計為失敗。未完整解析或有未取分頁的場次不刷新成功時間。
- [建置後整合測試](../../scripts/mvp/matches-release.test.mjs) 使用合成上游、本機 Worker 與 Miniflare D1。修正前 4 組中 3 組失敗，包含單來源被計成 partial、合法空回應缺成功時間、當日已有帳本時 status 429 後仍抓資料。保留 [分批寫入限制](../../tests/matches/acceptance/miniflare-d1-acceptance.test.mjs)。供應商失敗不清空既有賽程，但大批 Ingest 尾段失敗仍可能已有部分列更新。不得宣稱全批原子性。發現 drift 就停讀、停寫、保留帳本並對帳。
- [賽程頁](../../app/matches/%5Bcompetition%5D/page.tsx) 分列完整同步與資料更新，非即時，超過 24 小時警示。24 小時是本次首發建議週期，並非供應商 SLA。已快取的成功 API 可能延後反映變動。

## 共用執行條件

以下為 PowerShell 7，每次開新終端先跑此段。`RPL_SHA` 來自人工核准的完整 commit。所有路徑與權限由受控環境提供，不把正式金鑰、簽章檔、備份或資料列貼入終端、Git、PR 或對話。正式批次與 Staging 分開登入，勿同時注入兩環境憑證。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$env:WRANGLER_SEND_METRICS = 'false'
$env:WRANGLER_WRITE_LOGS = 'false'
if ($env:CI -or $env:GITHUB_ACTIONS -or (git status --porcelain) -or
    (git rev-parse HEAD) -cne $env:RPL_SHA -or (git branch --show-current) -eq '') { throw 'checkout' }
$wrangler = (Resolve-Path node_modules/wrangler/bin/wrangler.js).Path
function Test-ReleaseFile([string]$Path, [string]$Digest) {
  if ($Digest -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Digest) { throw 'unapproved file' }
}
```

## 1　授權唯讀盤點

**核准**。先由資源擁有者以唯讀管理介面核對帳戶、權限、現有所有 Worker 及歷史版本、路由／自訂網域、預覽、Cron、Access、service bindings、D1 UUID、遷移機制、Secret 名稱與計費。記錄正式 Sites project、網址、audience、使用量與回滾版本，不讀 Secret 值。無專用環境時只做人工盤點，轉第 2 批建立後再回來。禁止從未經驗證的 API 回應自動信任新身分。

**信任根**。兩人獨立核對 Staging 專屬帳戶 ID、D1 UUID、離線 Ed25519 公鑰指紋。按 [R1](final-r1.md) 在另案受審分支固定 `config/mvp/staging-trust.json` 的 `accountId`、`databaseId`、`approvalKeySpki`（SPKI DER 的 Base64）。當前全為 null，禁止使用本機 placeholder。屆時同步把「本版必須未設信任根」測試換成核准值固定比對，保留未設定、錯誤身分及偽簽拒絕測試。未完成前下列 inspect 會在出站前拒絕。

```powershell
node scripts/mvp/staging.mjs build
node scripts/mvp/staging.mjs preflight
node scripts/mvp/staging.mjs dry-run
node scripts/mvp/staging.mjs migrate-local
node scripts/mvp/staging.mjs smoke
```

人員核對分支、SHA、整包 digest、3 個 100% 單一現行版本與零費用證明。每次只簽一個 [request](../../scripts/mvp/staging.test.mjs)，例如 `{"action":"inspect","target":"site","version":null}`。建置 60 分鐘、簽核最多 10 分鐘，變更、過期或重建須重簽。只注入 `STAGING_APPROVAL_FILE` 路徑及 `STAGING_READ_TOKEN`，不得帶寫入 token。

```powershell
node scripts/mvp/staging.mjs inspect site
```

**預算與驗收**。供應商 0，工具 14 GET，0 寫入。驗簽、帳戶、D1、三組部署／子網域／排程／版本綁定均通過，人工確認無其他路由。費用風險為既有用量不明。缺權、分流、額外綁定、格式不符即停，撤銷短期憑證，無寫入可回滾。

## 2　建立或綁定專用 Staging

**核准**。僅允許專屬免費帳戶。優先綁定已存在的空白資源。若沒有庫，先人工核對帳戶後僅在獨立、無 Wrangler 專案設定的管理目錄，以限該帳戶的建庫權限執行一次。不得自動建立 Worker 來規避版本核對。

```powershell
if (!$env:RPL_STAGE_ADMIN_DIR -or !$env:CLOUDFLARE_ACCOUNT_ID -or $env:CLOUDFLARE_ACCOUNT_ID -cne $env:RPL_APPROVED_STAGE_ACCOUNT) { throw 'account' }
Push-Location -LiteralPath $env:RPL_STAGE_ADMIN_DIR
try { node $wrangler d1 create tw-football-mvp-staging-db } finally { Pop-Location }
```

| 目標 | 必要綁定與入口 |
| --- | --- |
| tw-football-mvp-staging | DB 僅指向 tw-football-mvp-staging-db，ASSETS、IMAGES，run_worker_first。預設入口 404。 |
| tw-football-mvp-staging-matches | 打包的 matches-sidecar，無 DB、無金鑰、無觸發器。 |
| tw-football-mvp-staging-news | 僅停用入口 sidecar/src/mvp.ts，無 DB、無擷取。 |

三者無 runtime Secrets、workers.dev、preview、Cron 或公開 route。變數限 [隔離設定](../../config/mvp/staging.json)，只准合成資料，禁止真實來源授權及正式資料複製。若尚無三個可回滾的 Worker，須由帳戶管理人**另行獲准**，在管理端先建立同名無外連、無公開入口、具上表綁定的拒絕服務基線並記錄版本。無法保證首建全程私有就暫停，現有簽核工具不代建。

既有的身分驗證閘道須同帳戶、私有且僅允許指定驗收人員。另案核准在閘道加下列 [Service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)，完成第 3 批主站部署後才接通。驗身分後以 `env.STAGE_SITE.fetch(request)` 轉送 GET／HEAD。不接受公網反向代理、僅靠 Header 或 noindex。限制帳戶內誰能建立呼叫方綁定，具名入口本身不驗使用者身分。

```json
{"services":[{"binding":"STAGE_SITE","service":"tw-football-mvp-staging","entrypoint":"PrivateStaging"}]}
```

**預算與驗收**。供應商 0，最多 1 庫、3 個基線、1 條私有綁定，既有即跳過。確認排程空白、無殘留 Secret、私有存取與 D1 儲存均無增費。回第 1 批固定信任根及查核。任何交叉綁定即停，先解除閘道，隔離新資源，刪除須另批核准。

## 3　備份、遷移、部署與回滾

逐一簽核。先依[復原手冊](recovery.md)取得獨立備份授權，以核准的 Staging 專用設定、全新加密目的地執行，禁止在 repo 中儲存。SQL 匯出及還原各一次，另計讀寫和儲存量。先驗還原副本。只接受歷史一致的 Wrangler 管理庫。

```powershell
Test-ReleaseFile $env:RPL_STAGE_CONFIG $env:RPL_STAGE_CONFIG_SHA256
if (!$env:RPL_BACKUP -or (Test-Path -LiteralPath $env:RPL_BACKUP)) { throw 'backup path' }
node $wrangler d1 export DB --config $env:RPL_STAGE_CONFIG --remote --output $env:RPL_BACKUP
if (!(Get-Item -LiteralPath $env:RPL_BACKUP).Length) { throw 'empty backup' }
(Get-FileHash -LiteralPath $env:RPL_BACKUP -Algorithm SHA256).Hash
node $wrangler d1 migrations list DB --remote --config $env:RPL_STAGE_CONFIG
```

對照 [journal](../../drizzle/meta/_journal.json) 0000 → 0007，只套待套項。下列**每行獨立執行**。每次更新 `STAGING_APPROVAL_FILE`，使用獨立的 `STAGING_READ_TOKEN` 與 `STAGING_CF_TOKEN`。每次寫入後先卸載寫入憑證，回讀新版本、重新簽署 inspect 再繼續。不得以舊版本清單連跑。

```powershell
node scripts/mvp/staging.mjs migrate site
node scripts/mvp/staging.mjs deploy site
node scripts/mvp/staging.mjs deploy matches
node scripts/mvp/staging.mjs deploy news
```

```powershell
node $wrangler d1 execute DB --remote --config $env:RPL_STAGE_CONFIG --command "SELECT name FROM d1_migrations ORDER BY id"
node $wrangler d1 execute DB --remote --config $env:RPL_STAGE_CONFIG --command "PRAGMA foreign_key_check"
node $wrangler d1 execute DB --remote --config $env:RPL_STAGE_CONFIG --command "SELECT type,name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
```

以經私有身分驗證的終端，`RPL_PRIVATE_ORIGIN` 只准核准的 HTTPS 閘道，不帶密鑰或查詢字串。另用未驗身分的工作階段確認無法讀取。無私有連線則停止。

```powershell
$gateway = [uri]$env:RPL_PRIVATE_ORIGIN
if ($gateway.Scheme -ne 'https' -or $gateway.UserInfo -or $gateway.Query -or $gateway.Fragment -or $gateway.AbsolutePath -ne '/') { throw 'gateway' }
foreach ($path in '/','/matches','/matches/premier-league','/api/matches?competition=premier-league','/transfer-news','/favicon.svg','/robots.txt','/sitemap.xml','/api/internal/news-sidecar/state') {
  $r = Invoke-WebRequest ([uri]::new($gateway,$path)) -MaximumRedirection 0 -SkipHttpErrorCheck -TimeoutSec 10
  $expected = if ($path -in '/sitemap.xml','/api/internal/news-sidecar/state') {404} else {200}
  if ($r.StatusCode -ne $expected -or ($r.Headers['X-Robots-Tag'] -join ',') -notmatch 'noindex' -or ($r.Headers['Cache-Control'] -join ',') -notmatch 'no-store') { throw $path }
}
```

**預算與驗收**。供應商 0。4 次簽核動作共 56 GET，4 次獨立回讀再 56 GET，最多 8 份 SQL、3 次部署、9 次私有讀取。核對 schema、trigger、索引、外鍵零異常、靜態與動態頁、空庫、匿名拒絕及 3 種視窗。CPU、儲存、D1 讀寫或 Logs 有增費風險、未知回應、部分遷移、公開存取即停。

**回滾**。先隔離閘道，每次另簽、核對現況與舊版，每次 15 GET 加 1 次回滾。只回退已變更且舊版安全的目標，逆序如下。D1 不降版。資料復原另案驗證還原點、重播撤權及額度對帳。

```powershell
node scripts/mvp/staging.mjs rollback news $env:RPL_OLD_NEWS
node scripts/mvp/staging.mjs rollback matches $env:RPL_OLD_MATCHES
node scripts/mvp/staging.mjs rollback site $env:RPL_OLD_SITE
```

## 4　最低必要的真實賽程驗證

**核准**。現行 `matchGrant` 只接受 production。Staging 保持合成，禁止冒用正式標記。因此須另准一次**原 Sites 正式環境停讀試跑**，涉及正式備份、必要遷移、受控部署、Secret、正式 D1 寫入、短時 Cron 和真實上游。不同意正式寫入就停在第 3 批。API-Football [免費方案](https://www.api-football.com/pricing) 標示每日 100、可用賽季有限。[條款](https://www.api-football.com/terms) 不代授網站發布權。僅接受[官方直申 Free 帳戶](authorization.md)，排除 RapidAPI。先核對帳戶可用賽季、實際限額、UTC 日界、硬停、無自動扣款、取用及保存權、資料保留期限；公開展示另驗。若無當季權限，停止，不能開 fallback。

1. 由發布人核對原 Sites 專案、URL、audience、現有 D1、綁定及安全舊版，關兩區讀取、同步及所有舊 Cron，隔離寫入與外部快取。比照第 3 批備份但用另行核准的正式設定，確認復原。核對實際 journal 及 SQL，只透過原管理機制套待套項。若無法證實歷史一致則停。透過原 [Sites 流程](../cross-platform-development.md) 發布該 SHA 的停讀版，保留 DB、ASSETS、IMAGES、r2 和網址。這一步是人工正式部署，不可用 Staging CLI，沒有已驗證的 Sites 發布 shell 指令。
2. 新 `MATCHES_SIDECAR_TOKEN` 只給主站與 Matches。`API_FOOTBALL_KEY` 只給 Matches。用既有加密設定通道，禁止傳命令列。不要配置 FOOTBALL_DATA_KEY、News、Meta 或 Gemini 憑證。Romano 禁用，433 不擷取、不發布。核對沒有舊 Secret 殘留。
3. 兩端套用 [P3](authorization.md) 全部變數。`MVP_FREE_DAILY_REQUESTS` **等於**已查證的供應商 limit_day，觀測不同會拒絕。`MVP_INTERVAL_HOURS=24`、`MVP_FREE_PLAN=hard-stop`，`MATCHES_QUOTA_GOVERNANCE=enabled`，retry/manual 上限均 0。首次 schedule cap 最多 39，buffer 至少 1，limit 至少 cap + buffer 且不超過真實日額，另扣共用量。若無 39 次餘裕，先評估能否完成整份計畫，不能切碎或繞過 claim。`MVP_MATCHES_GRANT_UNTIL` 使用僅涵蓋下一個 UTC 00:17 的短期限，保留本次執行和結算時間，不能跨下一個時段。
4. 在受控目錄準備核准的 Matches Wrangler JSON。從 [原設定](../../matches-sidecar/wrangler.jsonc) 保留 name、compatibility_date、no_bundle 及必要 Secrets 名稱，main 指向本次核准的絕對 dist/index.js。加入已核准的 account_id 和上述非秘密 vars，workers_dev、preview_urls、observability.enabled 均 false，routes 及 triggers.crons 均空。人工比對無其他 binding、路由或環境覆寫，無額外成本。以核准單提供路徑和 SHA-256。下列函式在第 4、5 批使用，寫入權限限正式 Matches Worker。若舊版不可回滾則不部署。

```powershell
function Test-MatchesRelease {
  Test-ReleaseFile $env:RPL_MATCH_CONFIG $env:RPL_MATCH_CONFIG_SHA256
  Test-ReleaseFile 'matches-sidecar/dist/index.js' $env:RPL_MATCH_JS_SHA256
  $c = Get-Content -Raw -LiteralPath $env:RPL_MATCH_CONFIG | ConvertFrom-Json
  if (!$env:RPL_APPROVED_PROD_ACCOUNT -or $c.account_id -cne $env:RPL_APPROVED_PROD_ACCOUNT -or
      $c.name -cne 'taiwan-football-matches-sidecar' -or $c.workers_dev -ne $false -or
      $c.preview_urls -ne $false -or $c.observability.enabled -ne $false -or
      $c.routes.Count -or $c.triggers.crons.Count -or $c.vars.MVP_INTERVAL_HOURS -ne '24' -or
      $c.vars.SITES_INTERNAL_BASE_URL -cne 'https://football-competition-guide-tw.jimmy484002.chatgpt.site' -or
      $c.main -ne (Resolve-Path 'matches-sidecar/dist/index.js').Path) { throw 'target' }
}
Test-MatchesRelease
node $wrangler deploy --config $env:RPL_MATCH_CONFIG --dry-run
```

逐行核准。先部署無排程版、回讀版本與權限，再開一個時段。以下最後一行是停排程，試跑完成或失敗即執行，並回讀確定已清空。`triggers deploy` 亦會處理 routes，只能用在已查無 routes 的專用 Worker。不可對主站執行。

```powershell
Test-MatchesRelease
node $wrangler deploy --config $env:RPL_MATCH_CONFIG
node $wrangler triggers deploy --config $env:RPL_MATCH_CONFIG --schedules '17 0 * * *'
node $wrangler triggers deploy --config $env:RPL_MATCH_CONFIG
```

**預算與驗收**。只准一個完整週期，不另外 curl 或手動補抓。1 次 status 也計入 HTTP 預算，冷快取 1 次 leagues 加 N 次 fixtures，N 是重疊的聯賽與賽季組合數。單季全目錄共 21 次 HTTP，雙季 40 次。當日快取命中可少 1 次。上限 39 個計量單位加 1 次 status，主站另最多 2 次 claim、1 次 ingest。這是單次批准預算，非 exactly-once 保證，重複事件仍可能發 status。無足夠保留量就拒絕整批。只讀查核使用另行核准的正式 D1 設定，不匯出資料列或 Secret。

```powershell
Test-ReleaseFile $env:RPL_PROD_DB_CONFIG $env:RPL_PROD_DB_CONFIG_SHA256
node $wrangler d1 execute DB --remote --config $env:RPL_PROD_DB_CONFIG --command "SELECT completed_at,status,api_football_requests,football_data_requests,competitions_succeeded,fixtures_received FROM fixture_sync_runs ORDER BY completed_at DESC LIMIT 2"
node $wrangler d1 execute DB --remote --config $env:RPL_PROD_DB_CONFIG --command "SELECT quota_day,used,reserved,external_upper,limit_total,overcommitted,counter_mismatch FROM quota_ledger WHERE provider='api_football' ORDER BY quota_day DESC LIMIT 2"
node $wrangler d1 execute DB --remote --config $env:RPL_PROD_DB_CONFIG --command "SELECT COUNT(*) AS drift FROM fixtures f LEFT JOIN competition_sync_state s ON s.competition_id=f.competition_id WHERE f.last_synced_at>COALESCE(s.last_data_received_at,'')"
```

對照本次時間窗，13 項全成功、至少 1 筆真實未來場次與官方公告一致、UTC 換算正確、備援 0、帳本及供應商數字相符、無未結算／drift／重複。只取得空資料不算真實場次驗收。401、403、429、5xx、partial、額度偏差、來源失效或 CPU 超限即停止。先封出站、停排程並核對、撤除兩端授權，保留停讀與帳本，必要時依下方版本回滾。只停 Cron 無法召回在途請求。

## 5　隔日自動同步與免費額度

**核准**。第 4 批通過後另准次日同一時段，兩端更新 grant、到期與核准設定摘要。先以第 4 批部署無排程版本並驗證。只允許一個新的 UTC 日及一個自動事件。不要手動呼叫 Worker。下列最後一行於事件後執行。

```powershell
Test-MatchesRelease
node $wrangler triggers deploy --config $env:RPL_MATCH_CONFIG --schedules '17 0 * * *'
node $wrangler triggers deploy --config $env:RPL_MATCH_CONFIG
```

**預算與驗收**。新增最多 40 次供應商 HTTP、3 次主站寫入請求與上列 3 次唯讀 SQL，無其他供應商。比對兩日 run、UTC 日切、claim、結算、相同場次不重複、更新時間前進。核對 [Workers CPU、子請求](https://developers.cloudflare.com/workers/platform/limits/)、[D1 讀寫與容量](https://developers.cloudflare.com/d1/platform/pricing/)、流量、備份、Images、Logs 與共用餘裕。免費額度、實測 CPU 或日界無法確認就不放行。漏跑、重複、失敗及費用異常同第 4 批停機。參考 [Cron 設定及傳播](https://developers.cloudflare.com/workers/configuration/cron-triggers/)，不可假設立即生效。

## 6　公開發布

**核准**。獨立審查、CI、Staging、兩次驗收、復原演練、當季展示／快取／轉載權和完整 MVP 的授權新聞、Gemini、撤回追溯均須通過。僅賽程先行需另取範圍核准。維持原 Sites 專案與網址，在原發布介面核准 `MVP_MATCHES_READ=enabled`，不自動放行新聞。重新核准有效期及每日排程後才可持續開啟。公開讀取與排程兩項獨立核准。

```powershell
$origin = 'https://football-competition-guide-tw.jimmy484002.chatgpt.site'
foreach ($path in '/','/matches','/matches/premier-league','/transfer-news','/robots.txt','/sitemap.xml') {
  $r = Invoke-WebRequest ($origin+$path) -MaximumRedirection 0 -TimeoutSec 10
  if ($r.StatusCode -ne 200) { throw $path }
}
$m = Invoke-RestMethod "$origin/api/matches?competition=premier-league" -MaximumRedirection 0 -TimeoutSec 10
if ($m.unavailable -or !$m.last_synced_at -or [datetimeoffset]$m.last_synced_at -lt [datetimeoffset]::UtcNow.AddHours(-24)) { throw 'stale' }
```

若英超非本次樣本，另用該賽事 slug 驗一筆。核對桌機、手機、canonical、快取、取消與延期，不公開測試資料。通過後且已核准持續排程才執行：

```powershell
Test-MatchesRelease
node $wrangler triggers deploy --config $env:RPL_MATCH_CONFIG --schedules '17 0 * * *'
```

**預算與回滾**。公開 smoke 7–8 GET，供應商 0，持續同步每日預算最多 40 HTTP，重複事件即停。流量或成本超過計畫、資料錯誤、權限或健康檢查異常，先封出站、停讀、隔離快取，按核准程序停 Cron、回滾安全版本、複查排程與 Secret，主站從原 Sites 回舊版。不可覆寫帳本或自動還原資料庫。

```powershell
Test-MatchesRelease
node $wrangler triggers deploy --config $env:RPL_MATCH_CONFIG
if (!$env:RPL_OLD_PROD_MATCHES) { throw 'missing approved rollback version' }
node $wrangler rollback $env:RPL_OLD_PROD_MATCHES --config $env:RPL_MATCH_CONFIG
```

**最短路徑估計**。若資源、權利、新聞與核准均備妥，完成私有驗收後需等到下個 UTC 00:17（台灣 08:17），再等 24 小時取得隔日自動同步證據。最快約 24–48 小時加審查、設定與觀察時間。任何前置條件未完成都無法承諾日期。

參考 [D1 遷移](https://developers.cloudflare.com/d1/reference/migrations/)、[備份](https://developers.cloudflare.com/d1/best-practices/import-export-data/)、[Wrangler](https://developers.cloudflare.com/workers/wrangler/commands/)、[版本回滾](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)。

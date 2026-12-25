# 台灣足球人 MVP 發布手冊

放行前先看 [REL-01 一次性設定與停止條件](rel-01.md)。先前產品進度見 [INT-02 功能矩陣](int-02.md)。正式新聞擷取、Staging 和部署仍未放行。

**目前只完成本機整備。Staging 與正式上線均待授權。** 基準為 [development b8e8ba7](https://github.com/LYQjimmy/taiwan-football/commit/b8e8ba73e85b63a6909fce0f8e8a24d36798710f)，沿用 #24、#25、#26。原 Sites 專案與正式網址不變。GitHub PR 不會代替部署。

閱讀順序為[驗收證據與重現](evidence.md)、[授權與免費額度](authorization.md)、[備份及緊急停止](recovery.md)、[日常維運與 NVIDIA 評估](operations.md)。

RPL-01 請依[分批放行單](rpl-01.md)執行。新增簽核唯讀核查、具名私有入口及單一賽程來源驗收。以下保留 PR #27 交接背景。

## 1. 本機準備

乾淨 worktree 使用 Node 24 與鎖定依賴。執行下列 PowerShell 指令，每步檢查退出碼，失敗就停止發布。不要放入任何真實環境變數或帳戶設定。

```powershell
npm ci --no-audit --no-fund
New-Item -Force -ItemType Directory .test-results | Out-Null
$env:TEMP = (Resolve-Path .test-results).Path
$env:TMP = $env:TEMP
$env:WRANGLER_SEND_METRICS = "false"
node scripts/check-local.mjs
node node_modules/typescript/bin/tsc --noEmit --incremental false
node scripts/mvp/smoke.mjs
node --test scripts/mvp/policy.test.mjs
node --test scripts/mvp/rel.test.mjs
node scripts/mvp/release.mjs
node --test scripts/mvp/staging.test.mjs
node scripts/mvp/staging.mjs build
node scripts/mvp/staging.mjs preflight
node scripts/mvp/staging.mjs migrate-local
node scripts/mvp/staging.mjs dry-run
node scripts/mvp/staging.mjs smoke
```

請先閱讀 [MVP-Final-R1 核准與唯讀核對程序](final-r1.md)。`build` 從乾淨 Git HEAD 獨立建置。`preflight` 僅驗本機設定、來源和整包摘要。其餘動作重驗同一份建置並使用專用副本。`migrate-local` 只用新目錄及 Wrangler 本機 D1。`dry-run` 三次均只執行 `deploy --dry-run`。`smoke` 對包裝過的 Worker 與合成資料執行，拒絕出站並檢查索引防護。不得以工作區 dist 或正式設定代替。

## 2. Staging 拓撲與 Secrets

| Worker | 入口及綁定 | 預設狀態 |
| --- | --- | --- |
| tw-football-mvp-staging | `config/mvp/staging-entry.js` 包裝 vinext 產物，DB → tw-football-mvp-staging-db、ASSETS → client、IMAGES | 僅合成讀取。內部 API 404、no-store、noindex，封鎖外站圖片及連線。 |
| tw-football-mvp-staging-matches | matches-sidecar/dist/index.js | 無路由、無 D1、無金鑰、無同步授權，額度全保留。 |
| tw-football-mvp-staging-news | sidecar/src/mvp.ts，建置時移除型別 | Staging 無服務綁定、無 D1、無金鑰，排程停用。News V1 舊測試 bundle 不用於部署。 |

三者 `workers_dev=false`、`preview_urls=false`、無公開路由、`crons=[]`。內部 URL 固定 `https://staging.invalid`。主站未建立私有入口前無外部可連結的 smoke URL。預設不需要 runtime Secrets。核對遠端無殘留 Secret，特別是 API_FOOTBALL_KEY、FOOTBALL_DATA_KEY、MATCHES_SIDECAR_TOKEN、NEWS_SIDECAR_TOKEN、META_PAGE_ACCESS_TOKEN、META_IG_BUSINESS_ACCOUNT_ID、META_GRAPH_VERSION、META_GRAPH_API_VERSION、GEMINI_API_KEY。不得將正式 Secret 複製到 Staging。部署認證只能在受控程序注入，禁止寫入 repo、參數、日誌或 PR。

## 3. Staging 操作順序（須獨立核准）

1. 核准單需列出 SHA、操作者、帳戶、專用 D1 名稱與 UUID、三個 Worker、免費方案、時間窗、變更與可回滾版本。先從管理端獨立核對身分和最低權限。沒有專用資源時另案核准建立，本程序只接受已存在的目標及版本，不允許以首次部署建立 Worker。不得使用正式 ID、正式 token 或付費私有網路。
2. 本版無受信任的 Staging 帳戶、D1 或簽核公鑰，遠端操作預設拒絕。須先另案固定信任根，再依 [R1 程序](final-r1.md) 驗簽並唯讀核對。下列遠端命令僅供未來獲准後使用，不能透過環境變數自行選擇帳戶或 D1。
3. 新空庫核對 0000–0007。舊庫先備份，比對已套用清單與 SQL，不可混用 Drizzle journal 和 Wrangler 遷移紀錄。紀錄不一致時先停止釐清。僅對專用 Wrangler 管理的庫執行 `node scripts/mvp/staging.mjs migrate site`。之後核對資料表、trigger、索引、外鍵與欄位。任何錯誤停在這一步。
4. 逐次核准並執行 `node scripts/mvp/staging.mjs deploy site`、`node scripts/mvp/staging.mjs deploy matches`、`node scripts/mvp/staging.mjs deploy news`。每次保存版本 ID、變更清單與空排程證據。不要直接執行根目錄 wrangler deploy。工具不開放外部路由、不自動植入資料。
5. 私有入口與遠端合成資料植入須額外批准。未植入時驗空狀態，禁止將本機演練的 grant、lease 或 DB 複製上去。從已核准的私有網路讀取首頁、新聞、比賽及 API，驗證下列清單。無私有入口時標記未驗證，不能暫時開公網。
6. 回滾時隔離流量及排程。確認目標舊版本同樣封鎖上游、無公開路由、相容目前 D1。逐一執行 `node scripts/mvp/staging.mjs rollback <news|matches|site> <舊版本UUID>`，回讀版本、Secrets、bindings、路由與排程並重跑驗收。無安全前版時維持隔離，按[復原手冊](recovery.md)處理。此命令不修改 schema。

## 4. Staging 驗收清單

- [ ] 帳戶、權限、免費硬停及儲存餘裕確認。沒有正式資源或憑證交叉。保存基準與預備回滾版本。
- [ ] DB、ASSETS 與 IMAGES 遠端綁定可用。八份遷移順序及歷史一致，資料僅限合成。驗證冷啟動、重新讀取與遠端還原演練。
- [ ] 兩個 Sidecar 無外部流量、無排程、無真實金鑰。未授權的內部請求失敗。外部匿名存取不可達。
- [ ] HTML 與 HTTP 標頭 noindex、robots 禁止全站、sitemap 404、靜態資源防索引。私有存取限制為第一道防線，[Google 說明](https://developers.google.com/search/docs/crawling-indexing/block-indexing)指出禁止抓取可能使爬蟲看不到 noindex。
- [ ] 重做三種視窗、各頁導覽、比賽和新聞、空資料、404、503、降級、撤權及鍵盤驗收。保存遮蔽後證據。
- [ ] 在核准的測試流量下量測 Worker CPU、D1 rows、快取、錯誤率及費用。無法滿足免費額度就停止。驗證回滾並簽核。

## 5. 正式發布清單

- [ ] 先取得 Staging 驗收、程式審查、CI、發布人及回滾負責人簽核。核對本次 SHA、原 Sites project、audience、網址及正式 D1。任何變更須另案明確批准。不可把 Staging 部署工具指向正式環境。
- [ ] 核准備份和復原演練。正式 migration 必須另案比對實際歷史，僅套用待套項。不得覆寫 migration、以新庫替換正式 DB 或直接套用 Staging Wrangler 紀錄。
- [ ] 核對每一來源的公開權、處理權、到期日與撤權程序。先關兩區讀取和同步，阻斷舊寫入、保留額度帳本並檢查殘留 Cron。日後若另准比賽同步，僅主站與 match Worker 共用新的 MATCHES_SIDECAR_TOKEN，API_FOOTBALL_KEY 只給 match Worker。新聞不放行擷取。
- [ ] 經批准使用原 Sites 發布流程更新同一專案，維持既有 URL、DB、ASSETS、IMAGES 與 r2 設定。核對公開頁 canonical、robots、sitemap、快取、404、503、存取權。依授權矩陣逐區開讀，不恢復 Cron。正式 smoke 不可拿合成資料寫入正式庫。
- [ ] 逐次觀察錯誤、CPU、讀寫、快取與費用。未授權外連、曝光舊稿、權限錯置、費用風險或恢復失敗即停機。保存操作人、時間、前後版本、測試與事件結果。NVIDIA 工具仍待交付。

參考 [Wrangler 官方命令](https://developers.cloudflare.com/workers/wrangler/commands/)、[Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)、[D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)、[原專案交接](../cross-platform-development.md)。以上未勾選項均未執行或未取得授權。

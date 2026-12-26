# 台灣足球人｜RPL-02 單一來源新聞候選模式（Protocol 3）

## 狀態與範圍

本文件記錄 **RPL-02 Single-Source News Production Readiness** 的候選實作、授權設計、驗收矩陣與真實環境驗收步驟。目前狀態：

- 僅完成本機 mock 驗證；**未啟用真實來源、未設定排程、未部署、未修改正式 Secret、未執行遠端 migration、未呼叫 Meta／Gemini 真實 API**。
- 正式站與既有 **Protocol 2 雙來源流程維持預設且未改寫**。在本機開發／測試 runtime 未設定任何單一來源環境變數時，站方端點仍只接受 `x-news-protocol: 2`；部署 Worker 則維持既有 fail-closed 行為（不讀取 sidecar token／單一來源設定，端點回 401）。
- **Protocol 3 單一來源模式預設停用**，只有在明確且有效的環境政策、即時 grant／access／model 租約與 sidecar 同意標頭同時成立時才會運作。
- 單一來源模式只允許 **433** 作為候選來源。**Romano／`fabriziorom` 不在此候選授權內，維持永久停用；未取得未來明確新授權前不得納入、代理、繞過或抓取。** 本次未新增任何 proxy、scraping、查詢字串憑證或付費備援。
- 沒有新增 migration，沒有更改資料表結構或公開文章 DTO 欄位（`news-public-snapshot-v2` 與既有精確欄位不變）；保留 `allowedEdition` 的 433-only 讀取篩選與既有雙來源防護。
- 分支已同步當時的 `origin/development`（含已合併的 INT-02／REL 433-only 站內流程、私有排程與管理端權限）；本 PR 未改寫那些流程，且 `runNewsSync` 在 `NEWS_SINGLE_SOURCE_*` 政策啟用時仍 fail-closed，避免站內 legacy sync 與 sidecar Protocol 3 並行。本 PR 本身沒有修改 matches、quota ledger、共用部署工具、CI／portable runner、migration、全域依賴或 lockfile；PR diff 僅含新聞模組、新聞 sidecar、新聞路由／公開呈現、新聞測試與新聞文件。

## 啟用政策與同意閘門

### 環境政策

共用純規則模組 `lib/news/single-source.ts` 由站方與排程 sidecar 共用，三項環境變數必須**成套**出現：

| 變數 | 規則 |
|---|---|
| `NEWS_SINGLE_SOURCE_MODE` | 必須精確等於 `"433"` |
| `NEWS_SINGLE_SOURCE_GRANT_REF` | 6–80 字元，僅 `[A-Za-z0-9_-]` |
| `NEWS_SINGLE_SOURCE_GRANT_UNTIL` | 必須是未來的標準 UTC ISO 字串（`Date.prototype.toISOString()` 格式，含毫秒與 `Z`） |

- 三者皆未設定：`singleSourcePolicy` 回傳 `disabled`，維持 Protocol 2。
- 只要出現任一項但未湊齊、格式錯誤、模式不是 `433` 或已過期：回傳 `invalid`，站方與 sidecar 都 **fail-closed**，不得退回 Protocol 2。
- 站方 `protocolForRequest` 在政策無效時回傳 `403 single_source_policy_invalid`；政策有效時：
  - 請求未帶 `x-news-protocol: 3` → `400 protocol_required`；
  - `x-news-grant-ref` 或 `x-news-grant-until` 缺失或與站方政策不符 → `403 grant_required`。
- 無政策時只接受 `x-news-protocol: 2`；其他值（包含 3）→ `400 protocol_required`。
- Sidecar 也以同一政策檢查自身環境；無效時 `runScheduledCycle` 直接拋出 `configuration_single_source`，在**任何 state、Meta 或 Gemini 請求前**停止。排程外層只記錄安全錯誤類別，不記錄 secret 或內容。

### 授權與租約

1. Sidecar 對站方 `/api/internal/news-sidecar/state`、`/ingest`（`authorize`／`prepare`／`evidence`／`results`）一律先通過 bearer token 驗證，再送 Protocol 3 與 grant／until 標頭。
2. 單一來源 cycle 取得 state 時只會建立／檢查 `news-fetch:433`，且必須有即時有效的 `news-grant:433` 與 `news-access:433` 租約；缺漏或過期會以 `lease_invalid`／409 關閉，不會要求或建立 `fabriziorom` 租約。
3. 處理階段沿用既有 `news-model:<source>`、任務 lease、generation、observation seq 與 content hash 防護；`processingTask` 在 Protocol 3 另外拒絕任何非 433 的待處理項目。
4. `sidecar/wrangler.jsonc` 的 `main` 維持 `src/mvp.ts`（無 HTTP handler）、`triggers.crons` 維持 `[]`、無 `vars`／`secrets`。部署 Worker 的 runtime 環境維持既有 fail-closed 行為（`runtimeEnvironment()` 在 `cloudflare:workers` 下回傳空物件），因此正式環境不會因本 PR 自動啟用單一來源或任何排程。

## 實作摘要

| 檔案 | 職責 |
|---|---|
| `lib/news/single-source.ts` | 共用政策解析、Protocol 2／3 來源集合、同意標頭與 `protocolForRequest` 閘門 |
| `lib/news/fetch.server.ts` | 保留 development 的 `SINGLE_SOURCE_ROUTE` 433-only 路由限制；fetch lease／receipt／digest 另參數化 Protocol，Protocol 3 receipt 綁定 `protocol: 3`，拒絕外部來源與跨 Protocol 重播；只釋放 433 fetch lease |
| `lib/news/pipeline.server.ts` | 保留 development 的 `only433` 選項、mixed-event hold 與 writer 433-only 檢查；Protocol 3 只挑選 433 待處理列與任務並套用 `only433` 防護；correction resume 只處理沒有非 433 證據連結的 433-only 事件 |
| `lib/news/sidecar.server.ts` | state／prepare／authorize／evidence／results 全部檢查目前政策與 Protocol 3；`prepare` 與每個 ingest action 驗證來源集合 |
| `lib/news/sync.server.ts` | 保留 development 既有的 INT-02 `only433` 路徑與 beforePage 防護；只要偵測到任何 `NEWS_SINGLE_SOURCE_*` 設定，站內 sync 立即以 `single_source_requires_sidecar_protocol` 拒絕，避免與 Protocol 3 並行 |
| `sidecar/src/index.ts` | 依 env 選擇 Protocol 3；對站方送 protocol／grant 標頭；state 必須 protocol 3 且恰為 433；只抓取 Meta `business_discovery.username(433)`；prepare 任務與 evidence assertion 只接受 433；狀態不符在 provider 呼叫前失敗 |
| `app/api/internal/news-sidecar/state/route.ts`、`ingest/route.ts` | 先驗 sidecar token，再驗同意閘門，才解析 body／碰資料庫；`single_source_policy_invalid` 對應 403 |
| `app/transfer-news/page.tsx`、`app/transfer-news/[id]/page.tsx` | 依不同來源名稱數量標示「單一來源」或來源數量；詳情頁顯示單一來源未經獨立確認的警語；`rumour` 標為「傳聞」、`official` 標為「來源稱已官宣」 |

### 公開呈現與編輯界線

- 列表頁以**不同來源名稱**計數：只有 433 時顯示「（單一來源）」；多個不同來源才顯示「（N 個來源）」。即使同一來源有多篇原文或多次修訂，也不會被說成多方獨立確認。
- 詳情頁：不同來源名稱 ≤ 1 時顯示「目前僅有單一來源，尚未經其他來源獨立確認。」；多來源時顯示「僅整理所列來源的陳述，不代表多方獨立確認。」；頁尾保留「內容僅代表所列來源的說法，不代表多方獨立確認。」
- 轉會狀態區分：rumour 顯示「傳聞」，official 顯示「來源稱已官宣」；既有證據規則仍禁止把第三方轉述升格為第一方官方公告，亦保留人工審核／拒絕流程（見 `docs/contracts/news-publication.md`）。
- 單一來源文章仍受既有修正、撤回、撤權隱藏、快取停用與刪除規則約束。

## 既有流程強化與覆蓋矩陣

以下每一列都是**本機 mock／SQLite／Workers 路由測試**，不代表正式環境已驗收。數值與完整輸出以最新一次 `node scripts/check-local.mjs` 及 `.test-results/` 為準。

| 要求 | 實作／防護 | 測試證據 |
|---|---|---|
| 授權 433 單一來源可在候選政策下發布 | 政策＋同意標頭＋433 租約＋Protocol 3 fetch／pipeline | `tests/sidecar.test.mjs`：`RPL-02 protocol 3 publishes an authorized 433 rumour with single-source attribution and zh-Hant output` |
| 未授權來源／請求被拒 | 站方閘門、來源集合檢查、receipt Protocol 綁定、state／task schema | `tests/sidecar.test.mjs`：`RPL-02 protocol 3 gate requires explicit matching authorization and fails closed`、`RPL-02 low-level fetch protocol 3 binds receipts and rejects foreign sources`；`tests/sidecar-cycle.test.mjs`：`RPL-02 protocol 3 rejects mismatched state or foreign tasks before provider calls`、`RPL-02 invalid or partial single-source configuration closes the cycle before any fetch`；`tests/news-system.test.mjs`：`RPL-02 single-source policy is default-off and fails closed for partial, invalid or expired configuration`、`RPL-02 protocol agreement gate rejects cross-protocol and mismatched grant requests` |
| 撤權停止抓取並移除公開內容 | 沿用 grant／access lease 即時檢查、`revokeSource` 隱藏與清除規則；state 回 409，sidecar 不再呼叫 provider | `tests/sidecar.test.mjs`：`RPL-02 revocation stops protocol 3 fetching and hides public content` |
| 併發撤權（抓取中／處理中）拒絕落地 | 每次 dispatch 重新授權、lease guard、run／generation／observation fence | `tests/sidecar.test.mjs`：`RPL-02 concurrent revocation during in-flight protocol 3 fetch and processing rejects work`；既有 `Independent …`、`P5-*` 撤權測試 |
| 重複來源資料不重複建立 | 原文 revision／observation 去重；同文重掃不產生新任務、版本或來源列 | `tests/sidecar.test.mjs`：`RPL-02 protocol 3 ignores duplicate scans and older reports without overwriting` |
| 舊消息不覆寫較新版本 | 既有時序／進度規則；舊弱消息只補來源，不新增版本 | 同上；既有 `TCS-004`、`TCS-004.a`、`B-R05` 系列 |
| 傳聞與官宣區分、不可自稱多方確認 | 狀態標籤、單一來源推論、證據規則 | `tests/sidecar.test.mjs`：`RPL-02 protocol 3 publishes…`（含列表／詳情「傳聞」「單一來源」與 zh-Hant 文案）、`RPL-02 multiple 433 posts cannot render as multi-source independent confirmation`；既有 `TCS-006.a` 官宣測試 |
| 更正更新版本 | 原文新版→新 revision→新文章版本，保留舊版不可變 | `tests/sidecar.test.mjs`：`RPL-02 protocol 3 correction updates the edition and retraction hides it` |
| 撤回停止發布且不自動復活 | 撤回使文章停止公開；下一輪空掃描不能重發 | 同上；既有 `P5-D02`、`P5-R01` |
| Gemini 失敗、無證據內容、Prompt Injection 不發布 | 嚴格 schema／解析、`enforceAnalysisInvariants`、`unsafeNewsData`、引用核驗、`needs_review` | `tests/sidecar.test.mjs`：`RPL-02 protocol 3 Gemini failure, unsupported claims and injected analysis never publish`；既有 `TCS-006`、`C-R01`／`C-R02`、`RUNTIME-07` 與 `news-system` schema／structured-output 測試 |
| 結構化輸出與 zh-Hant 摘要 | `responseMimeType: application/json`、封閉 schema、解析器一致；文章輸出要求繁體中文 | `tests/news-system.test.mjs`：`structured output supports multiple event candidates and rejects invalid assertion references`、`RUNTIME-03`、`RUNTIME-05`、`RUNTIME-07`、`Gemini provider is centralized, free-model pinned, structured, and quota-safe`；`tests/sidecar.test.mjs`：RPL-02 發布測試；`tests/sidecar-cycle.test.mjs`：Protocol 3 cycle 測試 |
| Token 過期／權限不足 | bearer token、grant／access／model lease 到期與權限分離、sidecar 授權錯誤分類 | `RPL-02 protocol 3 gate…`（缺少／過期 433 lease → 409；錯誤政策 → 403）；`tests/sidecar-cycle.test.mjs` `P2-02` 系列；既有 `Independent …` 與 `P5-D04`／`P5-R02` |
| 分頁／游標正確性 | 每頁先 `authorizePage`；沿用 fetch_id／cursor checkpoint；空頁仍依 `end`／`next` 判斷；游標與來源、grant、Protocol 綁定 | `tests/sidecar-cycle.test.mjs`：`RPL-02 scheduled protocol 3 fetches only 433 with grant headers and cursor pagination`；既有 `P5-G07`、`P5-G09`、`P2-01`、`Independent new Meta fetch under B cannot dispatch A cursor` |
| Rate limit／耗額安全停止 | Meta 4xx／429 不重試查詢字串憑證；Gemini 429 區分 `rate_limit` 與 `quota_exhausted`；不產生 evidence／不發布 | `tests/sidecar-cycle.test.mjs`：`Meta 4xx never retries with a query credential`、`RPL-02 protocol 3 stops safely on Gemini quota exhaustion without evidence or publication`；`tests/news-system.test.mjs`：Gemini quota-safe 與 `classifyGeminiHttpError`；既有 `P2-02` |
| Protocol 2 維持不變、部署維持停用 | 無 env 時預設 Protocol 2；部署 sidecar 入口與 cron 維持關閉；站內 legacy sync 對單一來源設定 fail-closed | `RPL-02 protocol 3 gate…` 的 legacy state 斷言；`tests/news-system.test.mjs`：`RPL-02 deployed Worker keeps single-source mode disabled and legacy sync fails closed`；完整既有測試套件 |

> 所有「RPL-02」測試皆使用合成 token／grant／fixture 與 mock fetch，不連線 Meta、Gemini、Cloudflare 或正式 D1。`node scripts/check-local.mjs` 會先清除子程序環境中的 provider／部署類 Secret 變數。

## 本機驗證

在 `feature/rpl-02-news`、以 mock／SQLite／本機 Workerd 驗證：

```sh
node scripts/check-local.mjs
npx tsc --noEmit --incremental false
node --test --test-name-pattern "RPL-02" tests/sidecar.test.mjs
node --test --test-name-pattern "RPL-02" tests/sidecar-cycle.test.mjs
node --test --test-name-pattern "RPL-02" tests/news-system.test.mjs
```

結果摘要（2026-12-26，最新一次完整執行）：

- `node --test tests/sidecar.test.mjs`：491 passed、0 failed（含 9 個 RPL-02 測試）。
- `node --test tests/sidecar-cycle.test.mjs`：17 passed、0 failed（含 4 個 RPL-02 測試）。
- `node --test tests/news-system.test.mjs`：27 passed、0 failed（含 3 個 RPL-02 測試）。
- `node --test tests/meta-instagram.test.mjs`：6 passed、0 failed。
- `npx tsc --noEmit --incremental false`：通過。
- 完整 `node scripts/check-local.mjs`：9 個步驟全部 exit code 0；`existing-tests` 共 625 項、624 passed、0 failed、1 skipped（含全部 16 個 RPL-02 測試）。所有步驟僅本機建置與 mock 測試，`productionCalls: false`。

## 真實環境 Meta／Gemini 驗收步驟（尚未執行）

**以下步驟全部未執行。** 真實驗收需要人工明確授權、正式或隔離環境的憑證與資源，不得由本 PR 自動觸發。建議先在隔離 staging／本機 Workerd 搭配獨立 D1 與真實來源完成，再另案申請正式環境。

### A. 前置授權與環境隔離

1. 人工確認 RPL-02 單一來源候選政策、433 來源的使用／編輯方針、資料保存與撤權流程；確認 Romano／`fabriziorom` 仍不在授權範圍。
2. 由具權限人員在 Meta 側確認 433 專業帳號的 Business Discovery 讀取權限、App 角色與所需權限已核准；確認 token 類型、到期時間與撤銷方式（見下方來源）；**不要**把 token 寫入 repo、log、PR 或聊天。
3. 由具權限人員建立隔離環境的 `NEWS_SINGLE_SOURCE_GRANT_REF`／`NEWS_SINGLE_SOURCE_GRANT_UNTIL` 政策值，以及 `news-grant:433`、`news-access:433`、`news-model:433` 租約；確認 sidecar 與站方 env 完全一致。
4. 確認 Gemini 專案、API key、模型 `gemini-3.1-flash-lite`、可用額度與計費／資料使用政策已由人工審查。
5. 目前部署 sidecar 入口為 `src/mvp.ts` 且 cron 為空、部署站方 runtime 亦停用 sidecar 端點；在另行核准的部署變更前，真實環境驗收只能使用受控本機／隔離 Workerd 與獨立憑證，不能直接對正式站開啟排程。

### B. Meta／433 驗收（由授權人員在隔離環境執行）

1. 以正式授權流程取得 433 的短期測試貼文或可辨識測試資料，執行一次 Protocol 3 cycle；只記安全欄位，不記錄 token、完整 caption 或未授權內容。
2. 檢查 `/state` 回傳 `protocol: 3`、僅含 `433` 與新的 `fetch_id`；確認 sidecar 只對 `graph.facebook.com` 發出 `business_discovery.username(433)` 請求，絕無 `fabriziorom`。
3. 驗證分頁：確認第一頁 `after` cursor 被下一頁沿用、尾頁以 `end`／無 `next` 停止；若 cursor 失效（例如錯誤 100）應安全停止、保留 gap 標記且不發布半套資料。
4. 驗證權限與 token：以過期／撤銷 token 或移除權限測試失敗路徑，確認不自動重試、不繞道查詢字串憑證，且不落地未授權資料。
5. 驗證 rate limit：在受控測試中觸發或模擬 429／限流錯誤，確認只記安全診斷並停止後續 provider 呼叫；不要以正式帳號灌流量測試。
6. 驗證 editorial／公開面：單一來源文章出現「（單一來源）」與「目前僅有單一來源，尚未經其他來源獨立確認。」；rumour 顯示「傳聞」；official 顯示「來源稱已官宣」；執行人工拒絕、撤回、撤權與更正流程，確認公開列表／詳情／metadata 與快取立即停止顯示。

### C. Gemini 驗收（由授權人員在隔離環境執行）

1. 以授權金鑰執行結構化輸出（analysis／assertions／events／article），確認 JSON schema 解析通過、輸出為 zh-Hant，且不把模型自由文字直接當事實發布。
2. 準備可控的無證據金額／錯誤實體／prompt injection 測試輸入，確認留在 `needs_review` 或拒絕，不建立公開版本。
3. 模擬 429 `RESOURCE_EXHAUSTED`／配額耗盡，確認不呼叫 evidence、不建立文章，且只記安全錯誤碼；確認不會無界重試。
4. 核對模型可用性、費率、rate limit、免費／付費層資料使用條款（免費層可能用於改善產品），再決定是否申請正式預算。

### D. 停止條件與回滾

- 任一授權、權限、token、配額、費率、模型或隱私條款未確認即停止，不進入正式環境。
- 撤權時沿用既有 `revokeSource`／`changeAvailability` 流程同步撤銷 433 的 grant／access／model 租約並清除必要內容；舊雙來源 sync 遇到單一來源設定會 fail-closed。
- 如真實驗收發現 Meta 官方文件所述「不要長期保存 cursor」與現有 checkpoint 設計有衝突，先停止啟用並提出修正方案，不直接改動 schema 或 migration。

## 所需人工授權、成本與風險（啟用前一次性確認）

### 必須取得的人工授權

- RPL-02 單一來源模式與 433 作為候選來源的明確授權（含編輯政策、人工審核流程、修正／撤回／撤權作業）。
- Meta App／Instagram 專業帳號／433 資料讀取權限與 token 管理授權；確認 Meta 平台條款允許此用途。
- Gemini API 金鑰、模型與資料使用／計費授權。
- 隔離環境 D1、Workerd、Secret 寫入與（未來的）sidecar 部署／Cron／站方 Worker 設定變更授權；正式環境啟用需另案核准。
- 若未來要擴大來源或變更 DTO／schema／migration，需另行審查與授權。

### 成本

- Meta／Instagram API 本身目前規劃不新增付費；Business Discovery 受 Meta 平台 rate limit 限制，超限可能被 throttle。
- Cloudflare Workers／D1／Sites／Logs 用量依既有免費或付費方案計費；本 PR 未新增排程或部署。
- Gemini：目前以 `gemini-3.1-flash-lite` 免費模型假設進行 mock 驗證；真實費用、免費額度、資料使用與模型供應依官方文件與帳戶實際方案為準，正式啟用前須核算。
- 人工編輯／審核與撤權處理成本。

### 已知風險與不確定性

- 單一來源模式本質上沒有第二來源獨立確認；即使有編輯審核，仍可能發布錯誤或未經證實的轉會消息。公開免責標示與「傳聞」標籤只能降低誤導，不能消除風險。
- 既有 `source_health.next_cursor` 會跨 cycle 保存 cursor，但 Meta 官方文件明確建議不要保存 cursor，因其可能因新增／刪除項目而失效；錯誤時本流程應安全停止並留下 gap，但真實環境仍需驗證。
- Meta 權限、token 有效期、rate limit、錯誤碼與 Business Discovery 可用性可能變更；文件已於 2026-12-26 查閱，但實際 App 權限與審核狀態無法由 mock 證明。
- Gemini 模型、免費額度、費率、rate limit 與免費層資料使用條款可能變更；文件目前顯示 `gemini-3.1-flash-lite` 為穩定模型，但正式 acceptance 必須重新確認。文件範例已出現新版 Interactions API，本專案仍使用 `generateContent` 與 pinned contract，需在真實環境確認端點相容。
- Prompt injection、模型幻覺或未支持主張只能以既有規則、schema、引用核驗與人工審核降低；新攻擊面仍需真實資料與安全審查。
- 未執行真實環境 acceptance 前，不得對外宣稱正式可上線或已通過 production readiness。

## 主要來源（查閱日期：2026-12-26）

- Meta Instagram Platform — Business Discovery：<https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/business-discovery>（確認 endpoint、`business_discovery.username(...)` 與 media edge 用法；實際權限與 App Review 要求以其 reference 文件與 App Dashboard 為準。另於查閱時 `instagram-api-with-instagram-login` 路徑回傳 404，不引用該路徑）。
- Meta Graph API — Rate Limits：<https://developers.facebook.com/docs/graph-api/overview/rate-limiting/>（確認 Business Discovery 受 Platform Rate Limits 約束、節流錯誤碼與停止呼叫建議；實際配額依 App／使用者／方案而異）。
- Meta Graph API — Paginated Results：<https://developers.facebook.com/docs/graph-api/results/>（確認 cursor 分頁、空頁可能仍有 next、不要以回傳數少於 limit 判定結束、文件建議不要保存 cursor）。
- Meta — Access Tokens：<https://developers.facebook.com/docs/facebook-login/guides/access-tokens>（確認 token 有到期與權限、有效期可能變動；不得硬編碼）。
- Meta Graph API — Handle Errors：<https://developers.facebook.com/docs/graph-api/guides/error-handling>（確認 190 過期／撤銷、10 權限、throttling 錯誤等分類）。
- Gemini API — Structured Outputs：<https://ai.google.dev/gemini-api/docs/structured-output>（確認 JSON Schema 結構化輸出能力；注意文件範例目前使用 Interactions API，本專案使用既有 `generateContent` 契約）。
- Gemini API — Rate Limits：<https://ai.google.dev/gemini-api/docs/rate-limits>（確認限制依專案／模型／方案而異、429 `RESOURCE_EXHAUSTED` 與配額可能變動）。
- Gemini API — Pricing：<https://ai.google.dev/gemini-api/docs/pricing>（確認免費／付費層差異與免費層資料使用說明；實際費率與可用模型以官方頁面與帳戶為準）。
- Gemini API — Models：<https://ai.google.dev/gemini-api/docs/models>（查閱時 `gemini-3.1-flash-lite` 列為穩定模型；模型供應與 deprecation 可能變更）。
- 專案既有契約：`docs/contracts/news-publication.md`、`docs/contracts/news-gemini-output.md`、`docs/phase0/news-audit.md`、`docs/news-p1b5b-validation.md`、`docs/mvp/authorization.md`。

## 共享變更審查請求

本 PR **不需要**修改共用部署工具、CI／portable runner、matches、quota ledger、migration 或全域依賴；新增測試已包含在既有 `tests/sidecar.test.mjs`、`tests/sidecar-cycle.test.mjs`、`tests/news-system.test.mjs`，會被既有 runner 自動執行。

若未來要將 Protocol 3 正式啟用於部署環境，需由 Codex 審查一個獨立的啟用計畫（本 PR 未實作）：(1) 人工核准單一來源政策與 433 授權；(2) 另行變更 `sidecar/wrangler.jsonc` 入口與 Cron，並在受控流程注入 sidecar env／Secret；(3) 另行調整部署站方 runtime 對 sidecar token 與單一來源環境的讀取（目前部署 Worker 維持停用）；(4) 於隔離環境完成真實 Meta／Gemini acceptance 與撤權演練後，才申請正式啟用。以上皆須另行授權，不得由本 PR 自動執行。

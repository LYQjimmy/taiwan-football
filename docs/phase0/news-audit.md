# 台灣足球人｜Phase 0 新聞管線盤點

2026-12-08 · [LYQjimmy/taiwan-football 基準原始碼](https://github.com/LYQjimmy/taiwan-football/tree/db1c57e4ffae81a1b1da743bc344c4c4c58f370d) · `feature/news-p0` → `development`

起始工作區乾淨，HEAD 與遠端 development 均為 `db1c57e4ffae81a1b1da743bc344c4c4c58f370d`。依 AGENTS.md、[README](../../README.md)、[跨平台交接](../cross-platform-development.md) 盤點 News V1。下列行號以基準版為準。僅新增本文件，未讀取正式憑證、呼叫正式供應商或同步端點、操作正式 D1、部署或開通計費。

**結論**　既有新聞測試通過，仍有待審事件公開、文章錯引及舊結果覆寫的路徑。建議 Phase 1 先封住發布與寫入，再處理回補。外部授權與再利用尚未驗收，不能據此判定可上線。以下缺陷來自程式與 SQL 檢視，除明列實測外，情境均為待新增的回歸測試。

## V1 如何從貼文走到頁面

1. **排程與授權**　[sidecar 設定](../../sidecar/wrangler.jsonc) 每五分鐘觸發，未提供公開 fetch handler。[Worker](../../sidecar/src/index.ts#L384) 用 NEWS_SIDECAR_TOKEN 呼叫 Sites 的 GET `/api/internal/news-sidecar/state` 與 POST `/api/internal/news-sidecar/ingest`。兩端須同值。state 取得 270 秒租約，忙碌回 409。ingest 分 prepare、results，檢查 Bearer、租約、結構及 256 KiB 上限，完成後釋放。探測尚無成功紀錄才要求 Gemini probe。
2. **擷取與原文**　對 fabriziorom、433 做 Business Discovery，各讀首頁 12 筆，依水位及缺口最多再取一頁。取 ID、文字、媒體類型、連結、時間。[來源健康](../../lib/news/source-health.server.ts) 失敗保留上次成功水位及游標並標記缺口，第二頁失敗仍可收首頁。[原文](../../lib/raw-posts.server.ts#L50) 依來源與貼文 ID 辨識，相同雜湊更新觀察時間，異動新增 revision。另有 [Sites 同步函式](../../lib/news/sync.server.ts) 經 [Meta adapter](../../lib/meta-instagram.server.ts) 取頁及站內處理，未找到公開同步入口。兩條路徑需分測。
3. **篩選與生成**　[規則](../../lib/news/rules.ts) 排空文，Romano 偏保留，433 排除比分、娛樂及廣告等。prepare 依時間取最多一筆，run 以 revision 與 pipeline 版本去重，逾十分鐘的 processing 可回收。Worker 用 [Gemini 合約](../../lib/ai/gemini-contract.ts) 依序判斷、抽取主張、提議事件、逐事件寫繁中標題摘要，可提早停止。Sites [重驗結果](../../lib/news/sidecar.server.ts#L273) 並把索引映射為主張 ID。可重試錯誤按次數退避，其他錯誤可進待審。
4. **事件與狀態**　[處理器](../../lib/news/pipeline.server.ts#L172) 用類別、首位球員、轉出入隊、首項賽事與時間組鍵。轉會窗依貼文 UTC 月份推估，1–3 月冬、4–9 月夏、10–12 月次年冬，其餘類別按日。這是分桶規則，未對照各聯賽註冊期。進度由 rumour 到 official 取較高順位，報價、協議、結果與官方依據分欄。here_we_go 清除官方依據，缺結果時補 pending。第一方聲明降為來源轉述。另有合併歷史。
5. **修訂與公開**　[資料模型](../../db/schema.ts) 與 [V1 SQL](../../drizzle/0001_news_system_v1.sql) 串接原文版本、run、主張及歷史、事件來源、文章版本及證據。一事件一文，採用 ID 排序後相同即略過，否則新增版本、保存前版與模型資訊，保留首次發布時間，正文為空。[公開查詢](../../lib/news/public.server.ts#L60) 供 [列表 API](../../app/api/news/route.ts)、[詳情 API](../../app/api/news/%5Bid%5D/route.ts)、[列表頁](../../app/transfer-news/page.tsx)及[詳情頁](../../app/transfer-news/%5Bid%5D/page.tsx) 共用，列表支援游標。[/api/instagram](../../app/api/instagram/route.ts) 僅回健康資訊。公開讀取不觸發生成。

## 外部依賴與判讀

僅查公開官方文件。未取得帳戶後台或事故的去識別診斷，無法確認正式環境是否正在發生下列錯誤。

- **Meta 授權**　依 [Business Discovery 端點](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/business_discovery/) 與 [Facebook Login](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/)，核對 App 模式、角色、存取層級及必要審查、連結 Page 與查詢方專業 IG ID。目標用 username，須為可查的 Business／Creator，年齡限制可能不回資料。端點列 Facebook User token、instagram_basic、instagram_manage_insights、pages_read_engagement，經 Business Manager 授予 Page 角色時另列 ads_read 或 ads_management。程式變數名 META_PAGE_ACCESS_TOKEN 無法證明實際 token 類型或相容性。核對 META_IG_BUSINESS_ACCOUNT_ID、Sites 的 META_GRAPH_API_VERSION 與 Worker 的 META_GRAPH_VERSION，不盲換金鑰或擴權。
- **Code 100**　優先排查參數、版本、fields、after、節點 ID、對象可見性與權限。固定合成請求也組錯欄位屬程式問題。只有特定帳號失敗仍需查資格。[Meta 錯誤表](https://developers.facebook.com/docs/marketing-api/error-reference/) 將 100 列為參數錯誤，該表適用 Marketing API，對 IG 僅作排查線索。單憑 100 無法判定 token 失效。
- **Code 190**　依 [Graph 錯誤處理](https://developers.facebook.com/docs/graph-api/guides/error-handling/) 查失效、撤銷、過期及 subcode。先核對是否綁錯環境，由帳戶管理者處理必要的重新授權。兩碼均不可把憑證改放 URL 重送。只保留允許的數字碼、來源、階段及時間，不保存完整 URL、標頭或錯誤原文。
- **配額與成本**　[Meta 限流](https://developers.facebook.com/docs/graph-api/overview/rate-limiting/) 依適用情境及用量判讀，無法核定本 App 可用量。[Gemini 定價](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite) 列固定模型 gemini-3.1-flash-lite 標準免費層輸入與輸出免費，付費層另計。GEMINI_API_KEY 所屬專案、地區、帳務及[實際 RPM、TPM、RPD](https://ai.google.dev/gemini-api/docs/rate-limits) 未查，換同專案金鑰不增加額度。429 要分瞬時限流及配額耗盡。模型名稱無法保證零費用。
- 每天理論 288 輪，兩來源均執行時約 576–1,152 次 Graph 請求。單篇生成完整路徑為 3 加事件數次 Gemini 請求，最多 8 事件，另計探測。即使每輪只有一事件也可達每日 1,152 次生成請求。這是容量估算。[Workers Free](https://developers.cloudflare.com/workers/platform/limits/) 帳戶每日 100,000 requests，另有 CPU、子請求與 D1 限制，未量測實際餘裕。
- **再利用待確認**　可讀貼文或附上連結均不足以證明可長存、送第三方、翻譯改寫、重刊或使用影像。逐來源記錄用途、權利依據、保存期限、撤權及刪除流程。[Meta Platform Terms](https://developers.facebook.com/terms/) 本次無法取得全文，須由權責人核對適用版本及 AI 處理限制，未確認前僅用合成資料。[Gemini 條款](https://ai.google.dev/gemini-api/terms) 說明未付費服務可能使用輸入輸出改善產品及人工審閱，須核對地區與帳務例外，避免傳入敏感或機密內容。未確認任何來源已授權再利用。

## 缺陷、最小修復與可重現驗收

高代表可能錯發、錯引、遺失或污染資料。中代表特定路徑失效、診斷或容量風險。以下 P 指 lib/news/pipeline.server.ts，S 指 lib/news/sidecar.server.ts，W 指 sidecar/src/index.ts。每項驗收均使用合成資料、假時鐘及攔截的 fetch。

### 先阻止錯發

|編號與程度|位置與問題|Phase 1 最小變更及驗收|
|---|---|---|
|A 高，矛盾仍公開|P:178–204、279–315 與 public.server.ts:60–67。pending → completed 也可能被列衝突。相反結果會覆寫，待審仍可更新事件，keep 直接發文。公開只查文章、版本及未合併，舊文也可能搭配待審的新狀態。既有事件的 event_state、金額與合約未隨更新一致修訂。|集中判定合法轉移，區分正常進展、否認、撤回及亂序。衝突先存證待審，禁止改公開狀態，讀寫同時擋待審。測 pending → completed 可追溯，completed ↔ collapsed 兩種順序都待審，列表、詳情、頁面與 metadata 都不外露，舊傳聞不能蓋過新證據。|
|B 高，證據錯配|P:115–122、221–276，W:338–354，S:235–243。撰稿取得整帖主張，合法 ID 可屬另一事件。重試依時間與 UUID 重排已存主張，索引可能錯指。supported_claim 重複整段摘要。public.server.ts:97–110 列全事件來源，未依當版證據，來源篩選也會命中未採用貼文。|持久化穩定索引或 ID，只允許事件有效證據子集，逐主張連回原文版本、摘錄與連結。兩事件互換 ID、空集合、重複與重試亂序不得錯發。公開來源與篩選必須等於當版有效引用。|
|C 高，幻覺與提示注入|rules.ts:40–76、validation.ts:65–130、gemini-contract.ts:3–11。提示已標記不可信，仍僅部分比對摘錄、實體與金額措辭。合法 JSON 可夾帶錯誤否定、幣別、年限、官方程度或標題。here_we_go 可保留傳入的 completed。|對無法逐項驗證的內容轉待審，必要時僅用核實欄位套固定句型。測 caption 與二階主張內的偽系統指令、Unicode、否定句、杜撰金額與升格官宣。即使 mock 回傳格式合法也不得發布或引發額外網路操作。|
|D 高，更正與撤稿|P:115–135、243–266、286–305，raw-posts.server.ts:127 起。拒收或零主張可能留下舊證據，同 ID 的文字更正被略過。標不可用只隱藏來源。purge 會撤部分文章並刪關聯，但仍留文章版本文字及衍生資料。|更正、不可用、撤權後重算引用，無支持即撤下。對有權保存的更正以內容和證據判版，依核准刪除範圍清理衍生文字與快照。測改成廣告、單源刪除、多源剩餘證據、重複刪除及同證據訂正。不得把缺頁誤判刪文。|

### 再確保去重、寫入與同步可恢復

|編號與程度|位置與問題|Phase 1 最小變更及驗收|
|---|---|---|
|E 高，事件重複或誤併|P:172–178、408 起，rules.ts:78–110，0001 SQL:71。非轉會用等號比 NULL 永遠無法命中。轉會精確鍵已有分窗，但同名、缺隊、多人順序、分隔符或跨界延續仍會誤併或拆散。canAutoMerge 單測未經實際寫入，mergeNewsEvents 未核對窗與實體，也未搬移證據。|用 NULL 安全比較與結構化鍵，缺識別或跨窗僅供人工核對，合併前驗證並保留來源。實跑 ingest 覆蓋同日非轉會、異目的地、同名不同人、3/31→4/1、9/30→10/1 UTC 及十二月→翌年一月。同鍵重送一事件，異窗不得自動合併。|
|F 高，併發與過期結果|P:75–114、172、239、340、375，S:264–307。run 具唯一鍵及條件領取，文章批次有唯一版號，但事件只有一般索引，先查後建可競爭。兩路租約分開，results 未綁領取世代或確認仍為原文現版。標 processed 的條件太晚。主張、事件、文章與完成標記分次提交。|在提交時比對租約世代、run、現版與可用性，失敗不得改公開資料。以唯一有效鍵和條件更新防競爭，分段可安全重播。雙寫、租約交接、斷在各批次、回應遺失再送，最終僅一事件、一現版、無錯鏈，晚到結果無副作用。|
|G 高，原文回復|raw-posts.server.ts:61–120，0001 SQL:16–18。僅對目前雜湊短路，A→B→A 再插相同版本 ID 與雜湊會撞唯一鍵。MAX 加一也有競爭。|復用歷史內容並記錄新觀察與重審，條件切換現版。重播 A、並行 A/B、回復 A 均可收斂，保留順序且不沿用失效發布決定。|
|H 高，同步缺口|W:172–245、384–435，S:189–227、310–318。壞列靜默略過，舊回補游標優先時大量新文可能落在兩頁間。僅看 after，游標格式受限。來源失敗仍可完成 results 並刷新管線成功時間。|分開首頁水位與回補進度，持久化未覆蓋區間、跳過數與部分失敗。測單源 5xx、次頁逾時、新增超過 12 筆、游標重複或失效、末頁仍有 after、壞列、超量請求及中斷重啟。保留成功游標，健康狀態可見缺口，補齊或明示需人工介入，禁止無限迴圈。|
|I 中，站內 Gemini 合約不一致|gemini.server.ts 的 GeminiProvider.analyzeRawPost 使用只含 decision、reason_codes 的 schema，直接交給 validation.ts:106 要求另兩個陣列的 parser。符合該 schema 的回應會失敗。W:308 起另行組裝，不能用其成功推定站內可用。|共用分段解析或停用不相容入口。對兩路餵符合各階段合約的 keep、reject、待審與壞 JSON，驗證結果一致、錯誤可辨。|
|J 中，診斷與費用|meta-instagram.server.ts:210 起將非成功概括為 request_failed。W:156、210、400、433 保留數字於週期摘要但送 Sites 時丟失，4xx 合流且未取 subcode。gemini-error.ts:28 起區分兩種 429 卻均可重試。未見專案總額度閘門，probe 或多階段失敗也可能耗額。|兩路共用安全分類。測 100、190、權限、429、5xx、逾時與非 JSON。持久化去識別分類，授權錯誤暫停該來源，短期限流有界退避，耗盡等重置，未知預算停止生成。檢查探測及失敗也計次、無付費切換、日誌無憑證或原文。|

## 本機驗證

Windows、Node v24.22.1，以上述基準程式及 lockfile 安裝。初次 npm ci 因沙箱 DNS 失敗，允許存取套件來源後成功。執行 `node scripts/check-local.mjs`，runner 移除供應商與部署憑證環境變數。主站、matches Worker、新聞測試 bundle 建置均通過。六份測試共 **37 Pass、0 Fail、1 Skip**，跳過 SEO preview noindex／sitemap 案例。

另執行 `node --test tests/news-system.test.mjs tests/meta-instagram.test.mjs tests/sidecar.test.mjs tests/sidecar-cycle.test.mjs`，**17 Pass、0 Fail、0 Skip**，與上列重疊。

|測試檔|通過|既有保障與邊界|
|---|---:|---|
|[news-system](../../tests/news-system.test.mjs)|7|來源篩選、部分不變條件、合併 helper、格式與診斷。部分為原始碼比對，未覆蓋實際衝突發布。|
|[meta-instagram](../../tests/meta-instagram.test.mjs)|5|隔離 SQLite migration、唯一性、健康端點、公開 DTO 與前端洩密檢查。沒有真實授權驗收。|
|[sidecar](../../tests/sidecar.test.mjs)|3|內部認證、互斥租約、游標保留、成功寫入及設定檢查。未證明並行與過期交錯安全。|
|[sidecar-cycle](../../tests/sidecar-cycle.test.mjs)|2|模擬完整週期及 Code 100 不以 URL 憑證重試。未驗 Code 190 與持久化分類。|

另用記憶體 SQLite 驗證 `SELECT NULL = NULL, NULL IS NULL` 得 NULL、1，支持 E 的查詢判讀。未執行正式資料重播、真實 OAuth、額度探測、遠端 migration、正式 Cron 或發布驗收。未觀察到測試失敗不代表 A–J 已修復。

## Phase 1 完成條件

先做 A–D 的讀寫保護及來源對應，再做 E–H 的一致性與恢復，I–J 在重新啟用相應入口前完成。維持 V1 公開介面與認證，若需唯一索引先以隔離資料盤點重複，僅新增 migration，保留已套用歷史。每項先用失敗案例重現，再驗修復，檢查資料列、公開 API 與頁面，重跑上述四檔及完整 runner，列出 SHA、跳過與未驗證項目。測試禁止真實網路供應商請求。

正式啟用另需權責人確認授權鏈、資料用途與刪除、免費層及可用額度，並另行授權正式驗證。這些外部條件不妨礙先做離線修復。

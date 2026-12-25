# 台灣足球人 INT-02 功能矩陣與接續順序

基準 [development bbdb8cf](https://github.com/LYQjimmy/taiwan-football/commit/bbdb8cf1383efa14339ade06c3fd61f8f44a936c)。[新聞整合 #25](https://github.com/LYQjimmy/taiwan-football/pull/25) 已包含 [Gemini #23](https://github.com/LYQjimmy/taiwan-football/pull/23)。沿用 [#27](https://github.com/LYQjimmy/taiwan-football/pull/27) 與 [#28](https://github.com/LYQjimmy/taiwan-football/pull/28) 的閘門。工作分支 `feat/int-02-product-completion`。未找到可直接核驗的 NVIDIA 移植包或可獨立歸屬 DeepSeek 的版本，依已合併內容接續。原工作區及未追蹤實驗保留。

## 功能矩陣

下表驗證限隔離本機及合成資料。最終執行結果以 PR 所列 SHA 和對應日誌為準。

| 項目 | 狀態 | 實作、行為及界線 |
| --- | --- | --- |
| 供應商故障與結算 | IMPLEMENTED_AND_VERIFIED | `matches-sidecar/src/index.ts`、`tests/matches/behavior/provider-{http,application}-errors.test.mjs`、`quota-pipeline.test.mjs`。保留 HTTP 優先順序、權限與限流停止、帳本結算。目錄失敗仍可彙整為 catalog_unavailable。未另加自動重試。 |
| 主動取消 | NOT_APPLICABLE | 排程無使用者取消契約。AbortError 依既有 timeout 語意處理，不主張能辨別外部取消原因。 |
| 免費額度 | IMPLEMENTED_AND_VERIFIED | `lib/matches/{mvp-budget,quota-config,quota.server}.ts` 與 `scripts/mvp/{policy,matches-release}.test.mjs`。顯式上限、來源期限、跨 UTC 日界、保留及硬停。真實帳戶仍未知。 |
| 比賽資料 | IMPLEMENTED_AND_VERIFIED | `tests/matches.test.mjs`、`tests/matches/behavior/fixture-*`、`app/matches/[competition]/page.tsx`。UTC、台北跨日、重複與延期、取消、暫停、部分同步與超過 24 小時提示。不擴充比分或付費欄位。 |
| 單來源新聞 | IMPLEMENTED_AND_VERIFIED | `lib/news/sync.server.ts` 的伺服器選項 `only433: true`。只領取 433 鎖，逐頁驗權，只處理 433 backlog，混合歷史進人工審核，不執行跨來源舊稿修復。`tests/sidecar.test.mjs` 的 INT02 測例透過實作的 Meta、Gemini adapter 和模擬回應驗證 D1 寫入、重播、撤權與外連中斷。 |
| 模型失敗及發布 | IMPLEMENTED_AND_VERIFIED | `tests/gemini-runtime.test.mjs`、`tests/sidecar{,-cycle}.test.mjs`。INVALID_ARGUMENT、結構驗證、矛盾、人工審核、R-01/R-02 與舊世代隔離。手動核准只可重核已存在的版本。 |
| 新聞正式擷取 | BLOCKED | `sidecar/src/mvp.ts` 保持關閉。既有 protocol 2 雙來源只留離線回歸。未取得 433、平台、AI 用途或免費預算核准。不得啟動舊管線，不得使用 Romano。 |
| 首頁、搜尋與 RWD | IMPLEMENTED_AND_VERIFIED | `app/page.tsx`、`app/transfer-news/page.tsx`、`worker/index.ts`、`scripts/mvp/{smoke,browser}.mjs`。首頁最多三則，搜尋限最新 18 則公開稿，依類別、台灣發布日和已標記賽事過濾。網址、返回、清除、長標題及撤權皆有本機驗收。 |
| SEO 與安全 | IMPLEMENTED_AND_VERIFIED | `tests/seo.test.mjs`、`scripts/mvp/{check-rsc,release,security.test}.mjs`。正式建置模式和 preview 分開驗。未驗證實際搜尋引擎、正式快取與實機無障礙。 |
| 營運服務與面板 | PARTIAL | `lib/news/review.server.ts` 有受 news-admin lease 限制的 433 佇列、版本核對、核准、拒絕、撤回和重新排隊。只允許未建立 assertion 的格式錯誤重排，無供應商呼叫。`scripts/mvp/operations.mjs` 顯示合成摘要、帳本餘額、重置和故障建議，無敏感日誌。 |
| 正式管理者身分 | CONTRACT_GAP | `app/chatgpt-auth.ts` 提供登入識別，未定義誰可領管理權限或私有管理入口。禁止從一般登入推定權限。無既有版本、證據不足或仍有衝突的項目不能直接核准。 |
| Staging / 正式資源 | IMPLEMENTED_UNVERIFIED | `scripts/mvp/staging.mjs` 可執行本機包裝、完整性檢查、遷移與三個 dry-run。遠端身分、版本、綁定、流量、成本及回滾未核驗。 |
| 收藏、My Football、ICS、PWA | NOT_IMPLEMENTED | `app/`、`lib/`、`public/` 未找到既有入口。資料權利與撤回邊界未解，延後，不掛空入口。 |

## 已確認缺陷及重現

| 修復前版本 | 重現、預期與實際 | 回歸及修復 |
| --- | --- | --- |
| bbdb8cf1383efa14339ade06c3fd61f8f44a936c | 在 governed /fixtures 的 200 回應讀取時拋 AbortError 或 TypeError。應分為逾時和斷線，原先均報格式錯誤，壞 JSON 應維持格式錯誤。 | a051d6f，quota-pipeline 的 INT02 三例各發送、結算一次，保留 header。 |
| 4670f6a640db08369b96cb15af86243a7ca3cb48 | 保留原雙欄新聞標題的頁面在 768px 會讓英文小標超過第一欄。新增篩選後空結果與有結果皆可重現，預期無局部溢出。 | f79e410，移除閒置第二欄，browser 在六種寬度檢查元素與文件寬度。 |
| 80f29ec1ba9d62d48c0b99cea1e3ee5f894b1f36 | 標記 hard-stop，誤設日額及上限 101、排程 91、緩衝 10。應在派送前拒絕，原先可送出模擬 /status。 | 52e96d4，policy 的 INT02 測例證明 101 零請求，100 及較低合規設定仍可驗證。 |

單來源是新增契約。基準只給 433 授權時原雙來源鎖回報 lease_invalid 屬預期拒絕。新流程沿用逐次驗權，保留舊協定嚴格檢查。舊 NVIDIA 測試工具未匯入。現行 quota-pipeline 使用 fakeClock 和真實 route，Miniflare 驗證 D1、跨日、lease 及唯一約束。SQLite shim 的 batch 不回傳 SELECT 列，測試唯讀面另用 all，重新排隊另跑本機 D1。

## 待辦、授權及回退

- P0 放行前核對 [直申 Free 費率](https://www.api-football.com/pricing) 與[條款](https://www.api-football.com/terms)。公開日額 100，UTC 零時重置，達額當日停用。只設上限，不給預設額度。核准帳戶硬停、共同用量、賽季、保存與展示權。排除 RapidAPI。確認 Sites、Workers、D1 及 CI 零增費、私有入口、簽核人、備份、健康檢查與可回退版本。
- P1 核准 433 和 Meta 取用、留存與撤權範圍、Gemini 處理及費用硬停，明確管理者名單和安全簽發方式。完成私有操作介面與核准後的單來源部署接線。審核失敗須停留於非公開狀態。Staging 僅依[分批手冊](rpl-01.md)另行授權。
- P2 補實機、輔助技術、正式流量效能與私有維運通知驗證。P3 確認賽程匯出權、離線撤回與儲存清除後，再評估收藏、行事曆與 PWA。
- 審查順序為比賽修正與日額上限、新聞、前端、管理。管理端依賴既有新聞 lease。首頁與 no-store 同進退。若需回退，先隔離流量與排程，連同相依修改逆序撤銷，保留額度及撤權紀錄並依[復原手冊](recovery.md)重驗。不降級資料庫，不解除安全限制。
- 接續時在獨立工作區執行 `git status -sb`、`git rev-parse HEAD`、`git diff --check origin/development...HEAD`，按 [Core CI](../../.github/workflows/core-ci.yml) 重現。瀏覽器依[驗收手冊](evidence.md)安裝隔離的 Playwright。回退基準使用 bbdb8cf 的乾淨 dist。本機 Staging 步驟僅 build、preflight、migrate-local、dry-run、smoke。

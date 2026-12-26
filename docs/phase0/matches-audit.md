# Phase 0 — Matches Audit（賽事功能盤點）

- 盤點日期：2026-12-08（Asia/Taipei）
- 修訂：第 2 版（2026-12-08），依 PR #3 審查意見調整
- 基準 SHA：`db1c57e4ffae81a1b1da743bc344c4c4c58f370d`
- 分支：`feature/matches-p0`
- 範圍：`lib/matches/`、`matches-sidecar/`、`app/matches/`、`app/api/matches`、`app/api/internal/matches-sidecar`、`db/schema.ts`、`drizzle/`、`tests/`、`scripts/`
- 限制：未修改產品程式、未呼叫任何供應商 API、未執行正式同步、未部署、未套用遠端 migration、未操作 secrets。
- 本文件只記錄程式支援、Mock／本機測試與真實資料可用性三者的差異；**本次沒有真實供應商資料**，因此任何「資料可用」結論都只能是待驗證。

本版修訂重點：

1. 將「程式配置上限」、「依程式推算的預估用量」與「真實帳戶用量」分成三層，不再混稱「已使用 80/100」。
2. 重新實數 alias 與中文隊名（**15 筆 alias、36 筆中文隊名**，先前誤記 16／37）。
3. Phase 1 改為**離線行為測試先行**；真實 API 驗證移到授權後的獨立驗收關卡。
4. 額度驗收改為**每日總預算**，必須涵蓋排程、重試與手動重跑，不得只限制單輪。
5. 明確規定 `±36h` 只是去重**候選**條件，不得自動強制合併；補上合法不同場次、延期、同名球隊、非拉丁名稱的測試案例。
6. 更新官方來源與條款結論（football-data.org 註冊頁 T&C、FAQ 署名要求、隊徽權利；API-Football 存取權與發布授權分離）。

---

## 1. 執行摘要

| 項目 | 結果 |
| --- | --- |
| 建置（主站 + match sidecar + news test bundle） | **Pass**（3/3 exit 0） |
| 既有測試（6 份） | **Pass** 37、Fail 0、Skip 1（共 38） |
| `tsc --noEmit --incremental false` | **Pass**（exit 0，0 errors） |
| 13 項賽事路由與目錄 | **Pass**（程式層面 13/13 存在） |
| API 用量 | API-Football 單季配置 **20 次/輪**（4 輪 → **80 次/日**）；雙賽季假設 **39 次/輪、156 次/日**（僅假設，非絕對上限）。Worker subrequest 單／雙季 **27／46**，節流間隔 **126／259 秒**；真實帳戶用量**未取得**（無 dashboard 讀值） |
| 隊名資料 | alias **15 筆**、中文隊名 **36 筆**（無國家隊） |
| 真實資料可用性 | **未驗證（阻塞）**：無供應商 key、無測試 D1 資料；本階段禁止呼叫供應商 API |
| 主要風險 | 跨供應商去重不完整、7 項賽事無備援、排程在非重疊期已用掉 80% 配置額度且重疊期可能超過每日上限、ingest 與 sidecar 解析缺少行為測試、署名與再利用授權未落地 |

結論：**程式骨架與本機驗證通過，但不能視為賽事資料功能已驗收**。Phase 1 先以離線行為測試建立可回歸的基準並修正身分／去重／額度邏輯；真實 API 只在取得授權後以獨立關卡驗收。

---

## 2. 環境與基準

指令與實際輸出（節錄，完整輸出見 `.test-results/`，該目錄已被 git 忽略）：

| 指令 | 結果 |
| --- | --- |
| `git rev-parse HEAD`（建立分支前） | `db1c57e4ffae81a1b1da743bc344c4c4c58f370d` |
| `git switch -c feature/matches-p0 db1c57e…` | `Switched to a new branch 'feature/matches-p0'` |
| `node --version` | `v24.22.1` |
| `npm --version` | `11.19.1` |
| `npm ci` | `added 502 packages, audited 503 packages in 44s`；npm 回報 37 個 vulnerabilities（1 low / 16 moderate / 17 high / 3 critical，全部位於依賴樹，未逐一分析） |
| `npx tsc --noEmit --incremental false` | exit 0、無輸出 |
| `node scripts/check-local.mjs` | 4 個步驟全部 `exitCode: 0`；測試 `pass 37 / fail 0 / skipped 1` |

備註：

- npm 11 的 `allowScripts` 機制未執行 7 個套件的 install script（含 `workerd`、`esbuild`、`sharp`）。本次建置與測試不需要 `workerd` 執行檔即可完成；但若 Phase 1 要跑 `wrangler dev` / `d1 execute --local`，需先經人工核准安裝腳本，否則會缺少 `node_modules/workerd/bin/workerd.exe`。
- `docs/typecheck-baseline.md` 記載乾淨安裝後 `tsc` 應 exit 0；本次結果與該文件一致。舊的 2 個型別錯誤來自跨專案 junction 依賴布局，不是原始碼缺陷。
- `seo.test.mjs` 以 `worker.fetch(new Request(productionUrl + path))` 在**同進程**呼叫 Worker，未發出真實 HTTP 或供應商請求；但因未注入 `DB` binding，`listUpcomingFixtures()` 走 `catch` 分支回傳 `unavailable: true`。因此 SEO 測試只證明「資料庫不可用時頁面仍 200」，**沒有驗證任何真實賽程渲染**。

---

## 3. 架構盤點

### 3.1 檔案與職責

| 檔案 | 行數 | 職責 |
| --- | --- | --- |
| `lib/matches/catalog.ts` | ~196 | 13 項賽事目錄、分類、provider ID、logo、slug 查詢 |
| `lib/matches/types.ts` | ~67 | 正規化 fixture／team／sync payload 型別 |
| `lib/matches/normalize.ts` | ~261 | 隊名正規化、狀態映射、賽季／視窗、台北時間格式化、ingest payload 白名單驗證 |
| `lib/matches/reconcile.ts` | ~40 | 跨供應商 fixture 去重**候選**判斷（同賽事、同隊、kickoff ±36h、該供應商 ID 尚未綁定）；候選不等於可合併 |
| `lib/matches/ingest.server.ts` | ~422 | 將 sidecar payload 寫入 D1：competitions upsert、teams 解析、fixtures upsert／去重、sync run 記錄 |
| `lib/matches/public.server.ts` | ~98 | 公開查詢：依 slug 取未來賽程、最近同步時間、DB 失敗時安全降級 |
| `lib/matches/team-names.ts` | ~43 | 36 筆英文 canonical key → 繁體中文隊名 |
| `lib/matches/auth.server.ts` | ~40 | `MATCHES_SIDECAR_TOKEN` Bearer 驗證（SHA-256 + 固定時間比較） |
| `matches-sidecar/src/index.ts` | ~464 | 排程抓取 API-Football／football-data.org、正規化、POST 回 Sites ingest |
| `matches-sidecar/wrangler.jsonc` | 25 | cron `17 0,6,12,18 * * *`、必填 secrets、observability |
| `app/matches/page.tsx` | ~92 | 賽事索引（依 3 分類分組） |
| `app/matches/[competition]/page.tsx` | ~162 | 單一賽事賽程頁（`force-dynamic`）、台北時間、狀態標籤 |
| `app/api/matches/route.ts` | ~52 | 公開 JSON API（`?competition=slug`）與 400/503 行為 |
| `app/api/internal/matches-sidecar/ingest/route.ts` | ~34 | 內部 ingest：Token 驗證、2MB 上限、payload 驗證、500 降級 |
| `db/schema.ts`（matches 段） | 321–443 | `competitions` / `teams` / `fixtures` / `fixture_sync_runs` |
| `drizzle/0002_smiling_dreaming_celestial.sql` | 113 | 建表、索引、seed 9 筆 competitions |

### 3.2 資料流

```text
Cron (4×/day, 17 分)
  └─ matches-sidecar
       ├─ API-Football /leagues（1 次）
       ├─ API-Football /fixtures（每 league id 1 次，間隔 7s）
       ├─ football-data.org /competitions/{code}/matches（6 個 code，平行）
       └─ POST {SITES}/api/internal/matches-sidecar/ingest（Bearer MATCHES_SIDECAR_TOKEN）
             └─ parseMatchSyncPayload（白名單）
             └─ ingestMatchSync（D1 batch，每批 75 句）
                   ├─ competitions upsert（13 筆）
                   ├─ teams get-or-create（canonical key ↔ provider id）
                   ├─ fixtures get-or-create／去重合併
                   └─ fixture_sync_runs 寫入
公開端
  ├─ /matches、/matches/:slug → listUpcomingFixtures（D1，失敗回 unavailable）
  └─ /api/matches → 同上（5 分鐘快取）
```

### 3.3 十三項賽事與 provider 對照

`footballDataCode` 已對照 football-data.org 官方 League Codes 表（`PL`、`PD`、`BL1`、`SA`、`FL1`、`CL` 均有效）。API-Football 的 league id 為目錄宣告值；官方站點本次以自動抓取回傳 **HTTP 403**，且本階段禁止呼叫供應商 API，故除社群通用值外一律標「待確認」。

| # | 賽事 | 分類 | API-Football id | football-data code | 雙來源 |
| --- | --- | --- | --- | --- | --- |
| 1 | 英超 Premier League | domestic_league | 39 | PL | 是 |
| 2 | 西甲 LaLiga | domestic_league | 140 | PD | 是 |
| 3 | 德甲 Bundesliga | domestic_league | 78 | BL1 | 是 |
| 4 | 義甲 Serie A | domestic_league | 135 | SA | 是 |
| 5 | 法甲 Ligue 1 | domestic_league | 61 | FL1 | 是 |
| 6 | 歐冠 UEFA Champions League | uefa_club | 2 | CL | 是 |
| 7 | 歐霸 UEFA Europa League | uefa_club | 3 | — | 否 |
| 8 | 歐協聯 UEFA Conference League | uefa_club | 848 | — | 否 |
| 9 | 歐國聯 UEFA Nations League | national_team | 5 | — | 否 |
| 10 | 歐國盃 UEFA European Championship | national_team | 4 | —（可用 `EC`，未設） | 否 |
| 11 | 美洲盃 Copa América | national_team | 9 | — | 否 |
| 12 | 亞洲盃 AFC Asian Cup | national_team | 7 | — | 否 |
| 13 | 世界盃資格賽 FIFA World Cup Qualifiers | national_team | 32（fixtures 另含 29,30,31,32,33,34,37） | — | 否 |

數量：3 分類（五大聯賽 5、歐洲賽事 3、國家隊 5）= 13；API-Football 覆蓋 13/13；football-data.org 覆蓋 6/13。

待確認事項：

- API-Football league id（39/140/78/135/61/2/3/848/5/4/9/7/32）與 29–34、37 的實際名稱對照，需在 Phase 1 以已授權帳號的 `/leagues` 回應核對。特別是 32 同時是「世界盃資格賽」的 `apiFootballId` 與 fixtures 清單成員，需確認是否為「歐洲區資格賽」而非全球資格賽。
- football-data.org 免費層包含 `EC`（European Championships）與 `WC`（World Cup），目錄未設 `EC`，因此歐國盃少一個可用備援；`WC`（會內賽）不在 13 項清單內，屬產品範圍決定，不是缺陷。

---

## 4. 逐項檢查結果

嚴重程度定義：**Critical** 立即造成錯誤資料或不可用；**High** 在正常營運下高機率造成錯誤或缺資料；**Medium** 特定條件下出錯或難以偵測；**Low** 品質／維護性問題。

### 4.1 Provider ID 與賽事支援

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-01 | API-Football league id 無法以官方來源即時核對（站點 403、禁止呼叫 API）；`29–34,37` 的語意未文件化，若對應錯誤會整批抓錯聯賽。 | `lib/matches/catalog.ts:166-177` | Medium（驗證缺口） |
| M-02 | 歐國盃未設 `football_data_code: "EC"`，白白放棄一個免費備援來源。 | `lib/matches/catalog.ts:129-140` | Low |
| M-03 | 賽事 logo 全部熱鏈 `media.api-sports.io`；`next.config.ts` 與 `normalize.ts` 有主機白名單，但第三方素材權利未審核（README 已載明）。 | `catalog.ts:31+`、`next.config.ts:6-11` | Low（法務待確認） |

### 4.2 賽季判定

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-04 | API-Football 賽季以「與 42 天視窗重疊」挑選，原實作只取**一個** season（current 優先、再取年份大者）。跨季（7 月）時可能漏掉另一賽季仍在視窗內的場次。Phase 1A-5 已改為請求所有重疊賽季並以 league/season 去重；代價是重疊期請求量增加（見 4.3.1）。 | `matches-sidecar/src/index.ts:301-330, 386-502` | Medium（已修復） |
| M-05 | football-data.org 依 provider 的「active season」規則（開季前 30 天內才算 active），但請求視窗固定 42 天；跨季尾端最多 12 天可能查無資料。 | `matches-sidecar/src/index.ts:340-396`、`normalize.ts:88-100` | Medium |
| M-06 | `apiFootballSeason(now)` 為死碼，且用「6 月切季」的簡化規則，與 sidecar 實際判定不一致，容易誤用。 | `lib/matches/normalize.ts:84-86` | Low |
| M-07 | 若聯賽目錄的 `seasons` 不含重疊賽季，sidecar 回報 `success: true, fixtures: []`，表面成功、實際無資料，無法與「真的沒有賽程」區分。 | `matches-sidecar/src/index.ts:266-276` | Medium |

### 4.3 資料覆蓋與 API 用量

#### 4.3.1 用量三層區分

先前版本把「配置上限」寫成「已使用 80/100」，這是錯的。三層必須分開：

| 層次 | 數值 | 依據 | 可信度 |
| --- | --- | --- | --- |
| 程式配置上限 | API-Football 單季每輪 1 次 `/leagues` + 19 次 `/fixtures` = **20 次**；4 輪/日 → **80 次/日**。雙賽季假設為 1 + 38 = **39 次/輪**、**156 次/日**，但這不是絕對上限：程式沒有硬性賽季數上限，目錄若回傳更多重疊年份會再增加。football-data 每輪 6 次 → 24 次/日。Worker subrequest（含 1 次 ingest POST）單／雙季為 **27／46**；API-Football 節流間隔為 **126／259 秒**（18／37 個 7 秒間隔，`/leagues` 後第一次 `/fixtures` 不暫停） | `catalog.ts`：13 項賽事、世界盃資格賽另加 7 個 id，合計 19 個 API-Football league id。相同 league/season 去重；賽季不重疊時不發 fixtures 請求，所以 20 不是固定值 | 可由程式碼與現有測試直接驗證 |
| 依程式推算的預估 | 非重疊期最多 **80/100**；若 19 個 league 在 4 輪都有兩個重疊賽季，則為 **156/100**（雙賽季假設）。是否真的達到 156 取決於 provider 目錄與實際重疊，並非絕對上限；尚未含重試與手動重跑 | 以 provider 正常回傳、每輪都執行 4 次為假設 | 推算值，非實測 |
| 真實帳戶用量 | **未取得**：無授權 key、無 dashboard 讀值、無回應 header 記錄 | 本階段禁止呼叫供應商 API | 未知，Phase 1 授權後量測 |

因此本文件只主張「單賽季排程配置會用掉每日額度的 80%；雙賽季假設下為 156%，但 156 不是絕對上限」，不主張「帳戶已用掉 80 次」。

額度治理的架構設計見 [`matches-quota-governance-design.md`](./matches-quota-governance-design.md)（Phase 1A-6a，**只含設計**：未改程式、schema、migration 或部署設定）。該文件把 100/日、60-20-10-10 分配都視為**未經授權驗證的情境假設**，並說明為何 4 輪×19 個 league 的排程無法同時符合「每日 60 次」的預算。

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-08 | 只有 6/13 有第二來源；歐霸、歐協聯、歐國聯、歐國盃、美洲盃、亞洲盃、世界盃資格賽在 API-Football 失敗或額度耗盡時**完全沒有備援**。 | `catalog.ts`、`sidecar/index.ts:342-350` | High |
| M-09 | 沒有**每日總預算**概念：排程配置在非重疊期已佔 80/100，一次完整重試（+20）就到 100；Phase 1A-5 改為請求所有重疊賽季後，雙賽季假設為 156/日（不是絕對上限）。程式沒有 ledger、沒有剩餘量 header 檢查、也沒有「預算不足就拒絕執行」的行為。現有測試只驗靜態算術，額度治理留待 Phase 1A-6。 | `sidecar/index.ts:331-502`、`wrangler.jsonc:19`、`tests/matches.test.mjs:293-330` | High |
| M-10 | 世界盃資格賽每輪最多 7 次 league 查詢，非賽事期間仍可能浪費額度；無「無賽季即跳過」的持久快取，也沒有把節省下來的額度留給重試。 | `sidecar/index.ts:255-279` | Medium |
| M-11 | 缺少金鑰時仍會 POST 一份全 `missing_secret` 的 payload，寫入 `failed` sync run；4×/day 產生噪音，且無早退。 | `sidecar/index.ts:209-217,351-360,425-452` | Low |
| M-12 | 沒有 fixture 移除／保留策略：provider 不再回傳的場次不會被刪除或標記，`fixtures` 只增不減。 | `ingest.server.ts`（全檔無刪除／過期處理） | Medium |

### 4.4 中文隊名與隊名身分

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-13 | 中文隊名實際只有 **36 筆**（不是 37），全部是俱樂部、**沒有國家隊**；亞洲盃、世界盃資格賽、歐國盃、美洲盃、歐國聯全部顯示英文。 | `lib/matches/team-names.ts:1-42` | High（產品品質） |
| M-14 | `translation_status` 只要對到表就寫 `verified`，但沒有任何人工驗證流程；欄位名與語意不符。 | `ingest.server.ts:148-160,194-195` | Medium |
| M-15 | 跨供應商隊名靠 `canonicalTeamKey` ＋ **15 筆 alias**；football-data 優先採用 `shortName`（可能只有 "Bayern"、"Real Madrid"），會產生與 API-Football 不同的 canonical key，導致同隊兩列、連帶去重失效。 | `sidecar/index.ts:125-135`、`normalize.ts:10-60` | **High** |
| M-16 | `canonicalTeamKey` 以 `[^a-z0-9]+` 過濾，非拉丁隊名（例如全中文、全日文、全韓文）會變成空字串；空 key 會撞 `teams_canonical_key_unique`，或讓不同球隊被視為同一隊。 | `normalize.ts:46-60`、`db/schema.ts:368` | Medium（視 provider 語言而定） |
| M-17 | `teams` 的 canonical key 建立後不隨名稱變更重算；provider 改名或先由 shortName 建檔，之後無法收斂。 | `ingest.server.ts:144-232` | Medium |

### 4.5 時間轉換

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-18 | 轉換邏輯本身正確（UTC ISO → `Asia/Taipei`，DB 存 ISO UTC，字串比較安全）；但 12 小時制對凌晨場次顯示「上午4:00」而非「凌晨4:00」，僅測試 2 個時間點。 | `normalize.ts:102-121`、`tests/matches.test.mjs:67-76` | Low |
| M-19 | 頁面 `lastUpdated` 取「全域最近一次成功 run」，不是該賽事自己的同步時間，可能用舊資料搭配新時間標籤。 | `public.server.ts:64-70`、`page.tsx:104-112` | Medium |
| M-20 | `in_progress` / `finished` 不顯示（合理），但公開查詢同時排除，若同步停擺，使用者只會看到空清單，無法得知資料落後。 | `public.server.ts:51-55` | Low |

### 4.6 去重

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-21 | 去重完全依賴 `team_id` 相等（見 M-15），隊名不一致時同一場比賽會出現兩列；`fixtures` 也沒有 `(competition, home, away, kickoff)` 唯一鍵，只有應用層判斷。 | `reconcile.ts:12-39`、`db/schema.ts:397-416` | **High** |
| M-22 | `±36h` 目前被當成「符合即合併」的條件，但時間接近**不足以證明是同一場**。同隊同賽事 36 小時內可能有兩場（補賽、盃賽／聯賽交錯、青年或預備隊被誤抓），延期後也可能同時存在「原時間」與「新時間」的紀錄。現行邏輯沒有第二層佐證，也沒有「不確定就保留兩列」的出口。 | `reconcile.ts:35-38`、`ingest.server.ts:245-306` | **High**（誤併風險） |
| M-23 | 併發／重試沒有 idempotency key：兩次 ingest 同時執行時，`teams`／`fixtures` 是 plain INSERT，可能 UNIQUE 失敗回 500，而不是安全 upsert。 | `ingest.server.ts:161-179,282-306` | Medium |

#### 4.6.1 去重決策規則（修訂）

`±36h` **只產生候選**，不得單獨作為合併依據。建議規則：

| 情境 | 判定 | 必要佐證 |
| --- | --- | --- |
| 同一 provider 的 fixture ID 已存在 | 直接 UPDATE（kickoff/status/round） | provider ID 唯一鍵 |
| 跨 provider、同 competition、同 home/away、kickoff ±36h | **候選**，暫不合併 | 需下列至少一項 |
| 候選佐證 A | 可合併 | `round`／`stage` 正規化後相同 |
| 候選佐證 B | 可合併 | 既有列已綁定另一 provider 的同對戰 ID（先前已確認） |
| 候選佐證 C：延期 | 可合併 | 同一 provider ID 追蹤到時間變更；或主辦方公布的新時間可由既有 ID 對應 |
| 無佐證、round 不同、或時間差 >36h 且無 ID 關聯 | **不合併** | 保留兩列，記錄 `dedup_unresolved` 供人工檢視 |
| 同名球隊（不同國家／不同賽事） | 不合併 | canonical key 需含國家或賽事範圍，不得只靠隊名 |
| 非拉丁隊名 | 不得產生空 key | 轉寫或 provider ID fallback；空 key 視為錯誤 |

#### 4.6.2 修復狀態（Phase 1A-2b）

D-03（M-22）與 D-04（M-21/M-22）已修復，測試移至
`tests/matches/behavior/fixture-identity-rounds.test.mjs`、
`tests/matches/behavior/fixture-identity-postponement.test.mjs` 與
`tests/matches/behavior/fixture-identity-batch-ambiguity.test.mjs`。
`reconcile.ts` 現在要求賽事、已確認隊伍身分、推導賽季與相容輪次；
±36h 只是候選搜尋視窗，延期只在 14 天內且有 `postponed`／`suspended`
佐證時才放寬。輪次相容改用受控階段映射（Final、Semi-final、Quarter-final、
Round of 16/32 各自獨立；聯賽與小組輪次必須有輪次號，小組輪次另需明確
小組代號；`Matchday`、無號碼的 `Group A`、通用 `Group Stage` 均不合併；
Final、Round of 16 等可合法無編號；通用 play-off／qualification／
preliminary／knockout 缺號碼亦不合併）。同一批資料先做雙向候選檢查，只有
一對一配對可合併，一對多／多對一／多對多一律保留新列，結果不隨輸入順序
改變；若既有列在同批被精確 provider ID 更新輪次或時間，跨供應商候選必須
同時符合更新後的證據，不得只依舊 snapshot 綁定。開賽時間權威仍屬
primary provider，`provider_updated_at` 只由實際套用的排程更新推進，
避免舊訊息覆寫已確認改期；`last_synced_at`／`updated_at` 於 Phase 1A-4
改為只前進，舊批次不能再回退；公開的 per-competition 同步時間已於
Phase 1A-4b 由 `competition_sync_state` 提供（D-08）。
Schema 仍缺明確賽季欄位、provider 提供的更新時間與待人工檢視佇列，
提案見 [`matches-fixture-identity-proposal.md`](./matches-fixture-identity-proposal.md)，
本次未執行 migration。

必要測試案例（離線，全部不得連 provider）：

| 編號 | 案例 | 期望 |
| --- | --- | --- |
| T-01 | 同一 provider 重送同一 fixture ID | 1 列；欄位更新，不新增 |
| T-02 | 兩 provider 同場、kickoff 差 5 分鐘、round 相同 | 1 列；兩個 provider ID 並存 |
| T-03 | 同隊同賽事 36h 內兩場、round 不同 | **2 列**，不得合併 |
| T-04 | 延期：同 provider ID、kickoff 改 3 天後 | 1 列；更新 kickoff，不新增 |
| T-05 | 跨 provider、kickoff 差 3 天、無佐證 | **2 列**＋`dedup_unresolved`，不得強制合併 |
| T-06 | 同名球隊、不同國家／不同賽事 | 2 個 team；canonical key 不同 |
| T-07 | 全中文／全日文／全韓文隊名 | key 非空且互異；不撞唯一索引 |
| T-08 | 同隊同 kickoff、competition 不同 | 不合併 |
| T-09 | 模糊情境（round 缺失、時間差 30h） | 預設不合併，留下待處理紀錄 |

### 4.7 備援、限流、排程

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-24 | API-Football 間隔 7 秒（≈8.6/min）貼近免費 10/min；首個 `/leagues` 與第一個 `/fixtures` 幾乎同時送出，沒有統一節流器。 | `sidecar/index.ts:180,281-283` | Medium |
| M-25 | football-data 6 個請求以 `Promise.all` 同時送出，免費層 10/min 目前安全，但無節流器，擴充賽事即可能超限。 | `sidecar/index.ts:363-395` | Low |
| M-26 | 429／5xx 無 `Retry-After` 或 backoff，失敗後要等 6 小時下一輪；沒有告警。 | `sidecar/index.ts:49-55,291-334` | Medium |
| M-27 | API-Football 常以 HTTP 200 + `errors` 回報錯誤（例如無效金鑰）；`/fixtures` 有檢查 `errors`，但 `/leagues` 沒有，會把所有賽事誤標成 `provider_competition_missing`，掩蓋 auth 問題。 | `sidecar/index.ts:220-246` vs `300-310` | Medium |
| M-28 | cron `17 0,6,12,18`＝4 次/日（台北 02:17 / 08:17 / 14:17 / 20:17），無 jitter、無單次執行鎖；重疊執行會放大 M-23。 | `wrangler.jsonc:18-20` | Low |
| M-29 | sidecar 以 `ctx.waitUntil` 執行完整同步。單季節流為 18×7s = **126 秒**，雙季假設為 37×7s = **259 秒**，再加網路時間。Worker subrequest 單／雙季為 **27／46**（含 6 次 football-data 與 1 次 ingest POST）；雙季 46 仍低於免費層 50，但牆鐘時間與 cron 重疊風險增加，且無文件化監控。 | `sidecar/index.ts:331-502` | Medium |

### 4.8 錯誤處理與可觀測性

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-30 | `competitionSucceeded` 以「13 項目錄中任一 result 成功」計算；世界盃資格賽有 7 個 league result，部分成功仍算整項成功，`fixtures_received` 加總但沒有 per-league 明細，事後難以定位缺哪一區。 | `ingest.server.ts:366-404` | Medium |
| M-31 | `fixture_sync_runs` 是最後才寫入；若前面的 batch 成功、run 記錄失敗，資料已變更但沒有對應紀錄。 | `ingest.server.ts:382-406` | Medium |
| M-32 | ingest 500 只回 `{error:"ingest_failed"}`，不記錄 `run_id`；sidecar 也不重試，失敗只能靠 Cloudflare 日誌追。 | `ingest/route.ts:24-33` | Medium |
| M-33 | 公開 DB 失敗時一律 `unavailable: true`，與「從未同步」無法區分；UI 文案相同。 | `public.server.ts:94-96`、`page.tsx:153-157` | Low |

#### 4.8.1 修復狀態（Phase 1A-3）

D-01（M-27）、D-06（M-11）與 D-09（M-30）已修復，測試移至
`tests/matches/behavior/provider-application-errors.test.mjs`、
`tests/matches/behavior/sidecar-credentials.test.mjs` 與
`tests/matches/behavior/wcq-partial-end-to-end.test.mjs`。

- `/leagues` 與 `/fixtures` 的 HTTP 200 `errors` 會分類為
  `provider_auth`、`provider_quota`、`provider_permission`、
  `provider_competition_not_found` 或 `provider_application_error`；
  空 `errors` 與空 `response` 仍屬合法空資料。`/leagues` 失敗時不再產生
  fixtures 請求，也不會把錯誤標成 `provider_competition_missing`。
- 兩個端點共用同一個判定順序：先看 HTTP 狀態，再看 body 是否為物件，最後
  才判應用層錯誤。任何**非空**的 `errors`（包含文件未描述的結構，例如裸數字、
  `[null]`、`[{}]`、非字串值）都算失敗，不會因缺少正常 `response` 而變成
  成功或 `provider_invalid_response`。
- 兩個供應商 key 都缺失（含只有空白）時，sidecar 在發出任何請求前停止，
  回傳 `ok: false`／`missing_provider_credentials`；只缺一個 key 時仍使用
  另一個來源並照常 ingest。同一段預檢也檢查 `MATCHES_SIDECAR_TOKEN` 與
  `SITES_INTERNAL_BASE_URL`：缺少／空白 token 回傳 `missing_internal_secret`，
  非 HTTPS 或無法解析的 URL 回傳 `invalid_internal_url`，兩者都在零供應商
  請求下結束。
- 賽事狀態以該賽事的所有 supported 結果計算：全部成功才是
  `succeeded`，部分成功是 `partial`，全部失敗才是 `failed`。世界盃資格賽
  七個 league 中一個成功、六個失敗現在是 `partial`；成功的場次仍寫入
  `fixtures`，六個失敗原因寫入 `fixture_sync_runs.error_summary`，並可從
  `/api/matches?competition=world-cup-qualifiers` 讀到成功場次。因為 schema
  沒有 partial 計數欄位，`competitions_failed` 記錄「未完全成功」
  （partial＋failed），回傳摘要另含 `competitionsPartial`。
- 端到端測試已固定時鐘與賽季日期，不再依賴執行年份；`error_summary` 只在
  `fixture_sync_runs` 內，公開 API 不輸出內部錯誤字串。
- 僅 `partial` 的批次會推進 `last_data_received_at`，但不會推進公開的
  `last_synced_at`（後者只代表最後一次完整成功）；頁面分開顯示兩個時間。
  D-08 已於 Phase 1A-4b 完整修復。
- D-07（M-33）已於 Phase 1A-4 修復，測試移至
  `tests/matches/behavior/public-error-caching.test.mjs`。
- D-08（M-19）已於 Phase 1A-4b 修復：新增 `competition_sync_state`
  （migration `0003`），公開 `last_synced_at` 改為本賽事最後完整成功時間，
  另提供 `last_data_received_at`。
- D-10（M-04）已於 Phase 1A-5 修復：sidecar 請求所有與視窗重疊的
  API-Football 賽季，並以 league/season 去重；測試移至
  `tests/matches/behavior/multi-season-requests.test.mjs`。

#### 4.8.2 修復狀態（Phase 1A-4 / 1A-4b / 1A-5）

D-07（M-33）已修復：`/api/matches` 在 `unavailable` 時回傳
`cache-control: no-store`，不再附帶 `max-age`／`s-maxage`／
`stale-while-revalidate`；正常成功回應仍保留
`public, max-age=300, s-maxage=900, stale-while-revalidate=3600`。賽事頁面
本身維持 `no-store`（含可正常渲染與 DB 不可用兩種情況），400 也維持
`no-store`，最終 Cloudflare Worker 回應未被覆寫。測試涵蓋 route handler、
頁面渲染與 Worker 最終標頭：
`tests/matches/behavior/public-error-caching.test.mjs`。

D-08（M-19）分成兩部分：

- **已修復（無需 schema）**：`fixtures.last_synced_at`、
  `fixtures.updated_at` 與 `competitions.updated_at` 改為單調前進，重送舊批次
  不會再讓時間回退。`competitions.updated_at` 的兩個寫入端格式不同
  （migration seed 用 SQLite `CURRENT_TIMESTAMP` 的空格格式，ingest 用 ISO
  8601 的 `T`／`Z`），因此改用 `julianday()` 正規化後比較，不再直接比字串
  （R-01）；混格式、舊批次、新批次與相同瞬間的測試見
  `tests/matches/behavior/competition-timestamp-format.test.mjs`，fixture
  時間戳測試見
  `tests/matches/behavior/fixture-timestamps-monotonic.test.mjs`。
- **已修復（Phase 1A-4b，需 schema）**：新增 additive migration `0003`
  建立 `competition_sync_state`（`competition_id` PK/FK、`last_attempted_at`、
  `last_succeeded_at`、`last_data_received_at`、`last_attempt_status`、
  `last_error_summary`、`updated_at`）。公開頁面與 API 的 `last_synced_at`
  改為本賽事最後一次完整成功（含合法空資料），另回傳
  `last_data_received_at`；部分成功只推進資料時間，全部失敗只更新嘗試與結果。
  未曾同步維持 `NULL`，不回填歷史。寫入以 `julianday()` 條件更新，
  `last_attempted_at`、`last_succeeded_at`、`last_data_received_at` 各自與
  本身歷史獨立比較並單調前進：較晚抵達但較早完成的完整成功可補上成功與
  資料時間，不會覆寫較新的嘗試狀態或錯誤摘要；相同時間則保留既有嘗試結果，
  只有仍為 `NULL` 的成功／資料欄位可補值。重送不會回退。分批寫入每批 75
  句，狀態句排在所有資料句之後，但整次 ingest 並非全域交易；測試涵蓋第二批
  失敗時前批已提交、狀態未寫入及重送恢復。內部
  `last_attempt_status`／`last_error_summary` 不出現在公開 API 或頁面。
  測試見 `tests/matches/behavior/per-competition-sync-state.test.mjs`、
  `per-competition-last-synced.test.mjs`、`migration-competition-sync-state.test.mjs`
  與 `sync-state-page.test.mjs`。設計文件
  [`matches-per-competition-sync-proposal.md`](./matches-per-competition-sync-proposal.md)
  已更新為實作狀態。

D-10（M-04）已修復：

- 賽季選擇改為 `apiFootballSeasonsForWindow`：回傳所有 `start`／`end`
  與 42 天視窗重疊的年份（含邊界日期），不再只取 `current` 或年份最大者。
- **請求去重與 fixture 歸屬是兩件事**：請求計畫以 `leagueId:season` 去重；
  同一 league id 被多個賽事引用時只發一次，payload 會為每個引用該任務的
  賽事各產生一份結果。但 ingest 以 provider fixture ID 查找既有資料列
  （`fixturesByProvider`），相同 provider fixture ID 只會指向**單一**
  `fixtures` 資料列，且 UPDATE 不會改寫 `competition_id`。因此該列保留最初
  寫入的 `competition_id`；現有 schema 沒有 fixture ↔ competition 關聯表，
  **不支援多重歸屬，也不能保證跨賽事產生多列**。重複的目錄賽季仍收斂為
  一次請求。
- 任一必要賽季失敗時，該賽事為 `partial`（其他賽季或供應商成功）或
  `failed`（全部失敗），不會誤報完整成功；成功賽季的 fixtures 仍寫入，
  且不推進完整成功時間。所有重疊賽季都回合法空資料時仍是完整成功。
- 既有 fixture 身分與去重規則不變：同一場 fixture 由兩個重疊賽季回傳時，
  ingest 只存一列（`fixturesReceived` 仍反映兩個回應）。
- 請求量：API-Football 單季為 1 + 19 = 20 次/輪（4 輪 80/日）；雙賽季
  假設為 1 + 38 = 39 次/輪（4 輪 156/日）。156 只有在 19 個 league id
  每輪都有兩個重疊賽季時成立，**不是絕對上限**，也不代表 provider 實際
  用量。Worker subrequest 單／雙季為 27／46（含 6 次 football-data 與
  1 次 ingest POST）；API-Football 節流間隔為 126／259 秒（18／37 個
  7 秒間隔）。額度治理（每日 ledger、保留量、預算不足拒絕執行）留待
  Phase 1A-6。
- Payload 契約：結果上限由 50 調整為有界的
  `MAX_MATCH_SYNC_RESULTS = 200`，高於雙賽季的 38 + 13 = 51 筆；每筆結果
  仍限制 1,500 場 fixtures，ingest route 仍有 2 MB 大小防護。50 筆上限會
  讓合法的雙賽季 payload 被 HTTP 400 拒絕。
- 測試涵蓋跨年、賽季交界、邊界日期、多賽季重疊、無重疊、重複請求、
  51 筆結果的 payload、兩賽季各自回傳不同 fixtures、必要賽季全部失敗、
  合法空資料、部分失敗、重複賽程與 sidecar → ingest → API 行為：
  `tests/matches/behavior/multi-season-requests.test.mjs`。

### 4.9 D1 schema 與 migration

Phase 1A-4b 新增 additive migration `drizzle/0003_competition_sync_state.sql`：
只建立 `competition_sync_state` 資料表與 status CHECK／competition FK，
未修改 `competitions`、`fixtures`、`fixture_sync_runs`，未回填歷史。
`drizzle/meta/_journal.json` 與 `0003_snapshot.json` 同步更新。已在本機
隔離資料庫驗證「全新建庫」與「0000–0002 既有資料升級」，未執行遠端
migration。

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-34 | migration 只 seed 9 筆 competitions；其餘 4 項（歐國盃、美洲盃、亞洲盃、世界盃資格賽）要等第一次 ingest 才有 DB 列。首次同步前頁面顯示「目前尚未有未來賽程」，不是「尚未同步」。 | `drizzle/0002_...sql:99-111`、`tests/matches.test.mjs:206-209` | Medium |
| M-35 | 查詢與索引搭配良好（`fixtures_competition_status_kickoff_idx` 已由 `EXPLAIN QUERY PLAN` 驗證）；但 `fixtures` 缺 `(competition_id, home_team_id, away_team_id, kickoff_at)` 唯一鍵，去重只能靠程式。 | `db/schema.ts:397-416`、`tests/matches.test.mjs:216-221` | Medium |
| M-36 | `competitions.api_football_id` / `football_data_code` 為單欄唯一索引；目前資料不衝突，但無法表達「同一賽事多個 fixture league id」的模型（世界盃資格賽以陣列存在程式碼，DB 沒有對應表）。 | `db/schema.ts:337-345`、`catalog.ts:174` | Low |
| M-37 | 沒有 `updated_at` trigger、沒有 FK cascade、沒有 retention；目前由應用程式寫入時間，可接受但需在 Phase 1 文件化。 | `db/schema.ts` 全段 | Low |

### 4.10 公開頁面與 API

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-38 | `force-dynamic` 與 `generateStaticParams` 並存，static params 實際無效（build 分類為 Dynamic）；每次請求都查 D1。 | `app/matches/[competition]/page.tsx:12,22-24` | Low |
| M-39 | `/api/matches` 無分頁（固定上限 100），回傳全部未來賽程；目前資料量小可接受。 | `app/api/matches/route.ts:35`、`public.server.ts:37` | Low |
| M-40 | 賽程頁沒有「資料延遲」說明；football-data 免費層明載 schedules delayed，若未來以它為主要來源需揭露。 | `page.tsx:146` | Low |

### 4.11 署名與再利用授權

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-41 | **沒有可見署名**。football-data.org T&C §7 與 FAQ 都要求可見的 "Football data provided by the Football-Data.org API"（或 "Data provided by football-data.org"）；但 `app/` 全站找不到字串，且 `tests/matches.test.mjs:158` 反向斷言 page+api 不得出現 `football-data\.org`，直接阻擋合規寫法。 | `app/matches/*`、`tests/matches.test.mjs:158` | **High**（合規） |
| M-42 | 隊徽是熱鏈第三方（`media.api-sports.io`、`crests.football-data.org`）。football-data T&C §9.2 明訂 logo 著作權屬原權利人，須自行取得同意；目前沒有同意紀錄或替代方案。 | `next.config.ts:6-11`、`catalog.ts`、`normalize.ts:28-35` | High（法務待確認） |
| M-43 | 把「API 可存取」當成「可公開再利用」的風險：API-Football 條款無法以自動化取得（403），授權範圍、快取期限、署名義務未確認；football-data T&C 另有單一應用／單一網域（§2.3）與合理使用（§3）限制。 | 見 §5 | High（上線阻塞） |

---

## 5. 供應商方案與資料再利用（含來源 URL）

查核日期：2026-12-08。方法：以自動抓取嘗試官方頁面；football-data.org 可讀，API-Football 三個頁面皆回 **HTTP 403**，內容為 Cloudflare 的 `Just a moment...` 挑戰頁（非條款本文）。因此：

- API-Football 的**方案數值**（100 次/日、10 次/分鐘）依 PR #3 審查所確認，本文件據此引用；本次未獨立重驗該頁內文。
- API-Football 的**帳戶適用條款**（再利用、署名、快取）未取得，仍標「待確認」。
- 不以第三方摘要或部落格轉述當成已驗證條款。

**核心區分：API 可存取 ≠ 可公開再利用。** 方案額度只決定「能不能抓」，署名、快取、再散布、商業使用與隊徽權利是另一層授權，必須分別確認。

### 5.1 football-data.org

| 項目 | 內容 | 來源 |
| --- | --- | --- |
| 免費方案（註冊頁） | 12 competitions；Basic data（Fixtures、Results、League Tables）；**10 API calls per minute** | <https://www.football-data.org/client/register>（已抓取） |
| 方案頁 | Free €0；scores delayed、fixtures、schedules delayed、league tables | <https://www.football-data.org/pricing>（已抓取） |
| 免費涵蓋賽事 | Champions League、Primeira Liga、Premier League、Eredivisie、Bundesliga、Ligue 1、Serie A、La Liga、Championship、Serie A Brazil、Worldcup、European Championships | <https://www.football-data.org/coverage>（已抓取） |
| 限流 | 未註冊 100 req/24h 且僅 area/competition 清單；免費註冊 10 req/min；Standard 30、其餘 60 | <https://docs.football-data.org/general/v4/policies.html>（已抓取） |
| 正式條款 | 註冊頁內嵌 General Terms and Conditions（Last updated 2018-06-01）；重點：§2.3 API key 僅供**單一應用／單一網域**、§3 合理使用、§7 **必須可見署名**、§9.1 終止後不得再引用資料、§9.2 **隊徽須自行取得權利人同意** | <https://www.football-data.org/client/register>（已抓取） |
| 署名文字 | T&C §7：`Football data provided by the Football-Data.org API`；FAQ：`Data provided by football-data.org`，須放在 footer／about／其他可見位置 | <https://www.football-data.org/client/register>、<https://www.football-data.org/documentation/faq>（皆已抓取） |
| 商業使用 | 2015 部落格稱「only free for non-commercial use」；但 2018 T&C 未出現 non-commercial 字樣 → **兩者不一致，帳戶實際適用條款待確認** | <https://www.football-data.org/blog>、<https://www.football-data.org/client/register> |

對本專案的意義：6 個 code（PL/PD/BL1/SA/FL1/CL）都在免費 12 賽事內；歐國盃可用 `EC` 但目前未設。**目前網站沒有署名，且測試反向禁止該字串（M-41）；隊徽也沒有權利證明（M-42）。** 在補上署名與釐清商用定義前，不能宣稱合規。

### 5.2 API-Football（API-Sports）

| 項目 | 內容 | 來源 |
| --- | --- | --- |
| 免費方案額度 | **100 requests/day、10 requests/minute**（依 PR #3 審查確認；本次自動抓取僅取得 Cloudflare 403 挑戰頁，未取得頁面內文，故未獨立重驗） | <https://www.api-football.com/pricing/>（403 自動抓取）、<https://www.api-football.com/news/post/how-to-optimize-api-sports-calls-and-quota-usage>（403 自動抓取） |
| 方案與歷史範圍 | **待確認**：免費層可存取賽季數、是否含當季、超額行為（需登入 dashboard 或人工閱讀 pricing 頁細節） | <https://www.api-football.com/pricing/> |
| 條款／再利用 | **待確認**：`/terms` 自動抓取回 403（Cloudflare 挑戰頁），未能確認是否允許公開轉載、快取期限、署名義務。**API 存取權不得直接推論為發布授權**；帳戶實際適用版本仍需人工留存 | <https://www.api-football.com/terms> |
| 隊徽／logo | **待確認**：需以人工閱讀文件與帳戶條款確認 | <https://www.api-football.com/documentation-v3>（自動抓取 403） |

對本專案的意義：13 項賽事全部依賴 API-Football，排程配置已用掉每日額度的 80%。在條款與再利用權利未確認前，不能宣稱可長期公開提供資料；也不能把手動重跑當成免費選項。

### 5.3 三層授權對照

| 面向 | football-data.org | API-Football | 對本專案 |
| --- | --- | --- | --- |
| 免費額度 | 10 次/分鐘（無每日總量明文） | 100 次/日、10 次/分鐘 | 兩者節流模型不同，需分開計量 |
| 署名 | T&C 與 FAQ 均要求可見署名 | 待確認 | 目前未實作（M-41） |
| 商業使用 | 部落格與 T&C 不一致，待確認 | 待確認 | 上線前必須有書面結論 |
| 隊徽 | 須自行取得權利人同意 | 待確認 | 目前熱鏈，無同意紀錄（M-42） |
| 再散布／快取 | 未見明文，待確認 | 待確認 | 不可預設可用 |
| 單一應用／網域 | §2.3 有明文 | 待確認 | 多網域預覽需確認是否違反 |

### 5.4 其他待確認

- 兩個供應商的資料準確度保證、SLA、費率調整通知方式。
- 賽事名稱／隊徽的商標授權（README 已載明第三方素材權利未完整審核）。
- 實際帳戶在 dashboard 顯示的方案與條款版本（Phase 1 授權後截圖或匯出留存）。

---

## 6. 測試與驗證結果

### 6.1 實際執行

```text
node scripts/check-local.mjs
  site-build            exit 0（284 + 105 + 290 + 112 + 111 modules）
  match-worker-build    exit 0（dist/index.js 16.93 kB）
  news-worker-test-bundle exit 0
  existing-tests        exit 0（tests 38 / pass 37 / fail 0 / skip 1）

npx tsc --noEmit --incremental false
  exit 0（0 errors）
```

Skip 的 1 項是 `preview build defaults to noindex…`，屬既有設計（正式模式不執行 preview 檢查）。

### 6.2 測試品質評估

| 測試 | 型態 | 評價 |
| --- | --- | --- |
| 13 項路由與 football-data code | 真實 import + 斷言 | 有效 |
| 台北時間、狀態映射、alias | 真實 import + 斷言 | 有效但樣本少（時間 2 筆；15 筆 alias 只測 4 筆） |
| 去重候選 | 純函式 | 有效，僅 2 個案例；36h 邊界、合法不同場次、延期、同名球隊皆未測 |
| ingest payload 白名單 | 純函式 | 有效 |
| 「public pages query…」「fixture cards…」「additional national-team…」 | **原始碼字串 regex** | 脆弱；改寫實作即失效，且不能證明行為 |
| migration／index | 真實 `node:sqlite` | 有效（但只驗 9 筆 seed） |
| sidecar quota | **原始碼 regex + 算術** | 只證明靜態 `20×4=80`；沒有每日總預算、重試、手動重跑或節流器行為 |
| SEO 13 路由 | Worker 同進程 200 | 有效，但 DB 未注入，只走到 `unavailable` 分支 |
| 署名／條款 | 無 | 無任何測試或頁面檢查可防止 M-41 回歸 |

**完全沒有測試**：`ingestMatchSync`（團隊解析、去重合併、provider 優先權、batch 失敗）、sidecar 的 provider 回應解析（`parseApiFootballFixture`、`parseFootballDataFixture`）、`/api/matches` 回應格式與 400/503、Token 驗證的 401 路徑。這些是 Phase 1 的主要測試缺口。

### 6.3 三層狀態區分

| 層次 | 目前狀態 |
| --- | --- |
| 程式支援 | 13/13 路由、目錄、schema、sidecar 流程齊備；build 與 typecheck 通過 |
| Mock／本機測試 | 37 通過、0 失敗；但多為字串斷言，未覆蓋 ingest 與 provider 解析 |
| 真實資料 | **未驗證**：無 key、無 D1 實際資料、未呼叫供應商；頁面在無 DB 時僅驗證降級文案 |

---

## 7. Phase 1 修復順序與驗收條件

### 7.1 修復順序（離線先行，真實 API 後置）

| 順序 | 工作 | 對應缺陷 | 為什麼先做 |
| --- | --- | --- | --- |
| 1 | **離線行為測試基線**：以 mock `fetch`＋fake clock＋`node:sqlite`（或 D1 adapter）建立 sidecar／ingest／route 測試；先寫失敗測試（T-01–T-09、錯誤分類、idempotency、署名） | M-21–M-23、M-30–M-32、M-41 | 不需要 key 或真實 API，就能把風險變成可回歸的紅燈 |
| 2 | **身分正規化與去重修正**：alias 系統化、shortName 不優先、同名球隊加國家／賽事範圍、非拉丁 key fallback、36h 僅候選＋佐證規則、`dedup_unresolved` 佇列 | M-13、M-15–M-17、M-21、M-22 | 直接造成重複賽事與錯誤中文名；測試 1 已就位 |
| 3 | **每日額度帳與錯誤分類**：daily ledger（排程＋重試＋手動）、重試保留量、預算不足拒絕執行、`/leagues` 檢查 `errors`、429/5xx backoff、缺 key 早退（設計見 [`matches-quota-governance-design.md`](./matches-quota-governance-design.md)） | M-09–M-11、M-24–M-27 | 排程已佔 80%，沒有總帳就一定會撞 429 |
| 4 | **賽季邊界與覆蓋**：跨季多 season、football-data 視窗裁切或 season 參數、補 `EC`、7 項無備援的產品決策 | M-02、M-04–M-08 | 賽季交界與非歐洲賽事會缺資料 |
| 5 | **署名與授權落地**：可見署名、移除反向斷言、隊徽替代或同意紀錄、條款快照 | M-41–M-43 | 目前直接不合規，且屬上線阻塞 |
| 6 | **資料治理**：`fixtures` 唯一鍵、retention／下架、per-competition last sync、migration seed 13 筆、run 記錄與資料同交易 | M-12、M-19、M-31、M-34、M-35 | 長期正確性與可追溯 |
| 7 | **授權後真實 API 驗收**（獨立關卡）：隔離測試 D1、授權測試 key、13 項賽事報告、帳戶額度與條款留存 | M-01、M-05、M-07、M-08、M-43 | 沒有授權就不能做；不應阻塞 1–6 的離線工作 |

### 7.2 客觀驗收條件

#### A. 離線關卡（不需要任何 provider key）

1. **建置與型別**：`npm ci`（依 lockfile）→ `node scripts/check-local.mjs` exit 0；`npx tsc --noEmit --incremental false` exit 0；測試 fail 0。
2. **行為測試**：以下全部以 mock／in-memory 執行，不得連線供應商：
   - `/leagues` 回 200 但 `errors` 非空 → 標 `provider_auth`（或對應 errorClass），不得標 `provider_competition_missing`。
   - fixtures 回 401／429／500／timeout → 該賽事 `success:false`、`errorClass` 正確，其餘賽事不受影響。
   - 重複執行同一 payload → 列數不變（idempotent），不回 500。
   - 跨 7/1 的 42 天視窗 → 兩個賽季的場次都出現。
   - 去重案例 T-01–T-09 全部存在；其中 **T-03、T-05、T-08、T-09 必須維持 2 列或保留待處理紀錄**，不得因時間接近而合併。
3. **每日總預算**（不是單輪上限）：以每日 ledger 計，**排程＋重試＋手動重跑合計 ≤ 90 次**（免費層 100 的 90%，保留 10% 安全邊際），且：
   - 必須保留至少 **1 整輪（20 次）** 的重試空間與 **10 次**手動空間，等價於排程需降到 **≤60 次/日**；若維持 4 輪×20=80，就必須改排程頻率、以賽季判定減少呼叫，或改用付費層，**不得只以「單輪 ≤25」過關**。
   - 以 fake clock 模擬「4 次排程＋1 次完整重試＋1 次手動」：系統必須維持 ≤90，或在預算不足時**拒絕執行並記錄原因**，不得先發請求再超額。
   - 每分鐘：API-Football ≤10、football-data ≤10；超限前必須等待。
4. **去重正確性**：SQL 檢查「已確認同一場」的重複 = 0；`dedup_unresolved` 必須可列出未合併候選；`teams.canonical_key` 不得為空、不得有同隊兩列；`±36h` 不得單獨觸發合併。
5. **署名**：公開頁（footer 或 about）出現可見的 `Football data provided by the Football-Data.org API`（或 FAQ 版本）；新增回歸測試**要求存在**，同時不得洩漏 key／內部 header；移除 `tests/matches.test.mjs:158` 的反向斷言。
6. **錯誤韌性**：模擬 provider 全失敗時，公開頁仍 200、顯示「暫時無法載入」、`last_synced_at` 不前進；ingest 失敗不得留下半套 `fixture_sync_runs`。
7. **翻譯**：未來 42 天內五大聯賽出賽隊伍 `name_zh` 覆蓋 100%（或以 allowlist 明列例外）；國家隊至少 20 隊建檔；`translation_status` 不得再把「有對到表」稱為 verified。
8. **範圍**：不改動 News V1／Meta／Instagram／Gemini 管線；migration 只新增，不修改已套用歷史；不部署、不做遠端 migration。

#### B. 授權後關卡（A 通過後才執行）

1. 使用**隔離測試 D1** 與經核准的測試 key，不得使用正式環境或正式 secret。
2. 13 項賽事逐項輸出 `fixtures>0` 或 provider 明確回報無賽程；不得出現「賽季判定失敗造成的靜默空清單」；五大聯賽在賽季中至少各 1 場，國家隊賽事於窗口至少 1 場（非窗口標 `no_fixtures_in_window`）。
3. 以 dashboard／回應 header 記錄**真實帳戶用量**，與 ledger 對帳；實際用量必須 ≤ 方案上限且 ≤ 本文件的每日預算。
4. 留存當日適用的方案與條款快照（含 API-Football 條款、football-data 帳戶條款），確認署名、商業使用、再散布與隊徽權利；未確認前不得對外宣稱授權完成。
5. API-Football league id（含 29–34、37）以 `/leagues` 回應核對並更新目錄。

---

## 8. 阻塞與待人工決策

| 類型 | 內容 | 影響 |
| --- | --- | --- |
| 憑證 | 無 `API_FOOTBALL_KEY`、`FOOTBALL_DATA_KEY`、`MATCHES_SIDECAR_TOKEN`，且禁止使用正式 secret | 真實資料驗證延到授權後關卡；不阻塞離線行為測試 |
| 環境 | 無隔離測試 D1／Worker runtime；`workerd` install script 未執行（npm allowScripts） | 離線測試可用 `node:sqlite`；若要 `wrangler dev`／local D1，需人工核准安裝腳本 |
| 法務 | football-data.org T&C 已確認要求**可見署名**與**隊徽自行取得同意**；部落格與 T&C 的商用說法不一致；API-Football 條款頁 403 | 目前網站未署名、無隊徽同意紀錄 → 上線阻塞；帳戶實際條款待確認 |
| 額度 | 排程配置已佔 100/日中的 80，未保留重試與手動重跑空間 | 未建立每日總預算前，任何重試都可能 429；需改排程或付費 |
| 供應商核對 | API-Football league id（含 29–34、37）無法以官方目錄核對；禁止呼叫 API | ID 對照只能標「待確認」，於授權後以 `/leagues` 核對 |
| 產品 | 7 項賽事無第二來源；歐國盃可用 `EC` 未設；世界盃會內賽不在清單 | 需決定是否接受單一來源風險與是否擴充賽事 |
| 既有依賴 | npm audit 回報 37 個 vulnerabilities（3 critical） | 未逐一分析；不屬本階段範圍，但應排入依賴維護 |

---

## 9. 附錄：本次未執行的事項

- 未呼叫 API-Football／football-data.org 任何端點（含無 key 的公開請求）。
- API-Football 的 `pricing`／`terms`／quota 文章皆以自動抓取嘗試，均回 403 且內容為 Cloudflare `Just a moment...` 挑戰頁；未登入或註冊帳戶，因此方案數值引用 PR #3 審查確認的結果，**帳戶實際條款仍待人工核對**。
- 未執行 `wrangler dev`、`wrangler d1 execute --remote`、`wrangler deploy`、cron 觸發或正式 ingest。
- 未修改 `lib/`、`app/`、`matches-sidecar/`、`db/`、`drizzle/`、`tests/`。
- 未新增或修改 secrets、`.env`、`.dev.vars`、`.openai/hosting.json`。
- 未執行 `npm install-scripts approve` 或任何 postinstall。
- 第 2 版僅修訂本文件；程式與測試未變更，第 6 節結果沿用同一 SHA 的執行紀錄。

# Phase 0 — Matches Audit（賽事功能盤點）

- 盤點日期：2026-12-08（Asia/Taipei）
- 基準 SHA：`db1c57e4ffae81a1b1da743bc344c4c4c58f370d`
- 分支：`feature/matches-p0`
- 範圍：`lib/matches/`、`matches-sidecar/`、`app/matches/`、`app/api/matches`、`app/api/internal/matches-sidecar`、`db/schema.ts`、`drizzle/`、`tests/`、`scripts/`
- 限制：未修改產品程式、未呼叫任何供應商 API、未執行正式同步、未部署、未套用遠端 migration、未操作 secrets。
- 本文件只記錄程式支援、Mock／本機測試與真實資料可用性三者的差異；**本次沒有真實供應商資料**，因此任何「資料可用」結論都只能是待驗證。

---

## 1. 執行摘要

| 項目 | 結果 |
| --- | --- |
| 建置（主站 + match sidecar + news test bundle） | **Pass**（3/3 exit 0） |
| 既有測試（6 份） | **Pass** 37、Fail 0、Skip 1（共 38） |
| `tsc --noEmit --incremental false` | **Pass**（exit 0，0 errors） |
| 13 項賽事路由與目錄 | **Pass**（程式層面 13/13 存在） |
| 真實資料可用性 | **未驗證（阻塞）**：無供應商 key、無測試 D1 資料；本階段禁止呼叫供應商 API |
| 主要風險 | 跨供應商去重不完整、7 項賽事無備援且額度僅剩 20%、ingest 與 sidecar 解析缺少行為測試、免費方案商業使用條款待確認 |

結論：**程式骨架與本機驗證通過，但不能視為賽事資料功能已驗收**。Phase 1 必須先建立可重現的真實資料驗證環境，再修正身分／去重與額度問題。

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
| `lib/matches/reconcile.ts` | ~40 | 跨供應商 fixture 去重候選判斷（同賽事、同隊、kickoff ±36h、該供應商 ID 尚未綁定） |
| `lib/matches/ingest.server.ts` | ~422 | 將 sidecar payload 寫入 D1：competitions upsert、teams 解析、fixtures upsert／去重、sync run 記錄 |
| `lib/matches/public.server.ts` | ~98 | 公開查詢：依 slug 取未來賽程、最近同步時間、DB 失敗時安全降級 |
| `lib/matches/team-names.ts` | ~43 | 37 筆英文 canonical key → 繁體中文隊名 |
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
| M-04 | API-Football 賽季以「與 42 天視窗重疊」挑選，但只取**一個** season（current 優先、再取年份大者）。跨季（7 月）時可能漏掉另一賽季仍在視窗內的場次。 | `matches-sidecar/src/index.ts:182-198` | Medium |
| M-05 | football-data.org 依 provider 的「active season」規則（開季前 30 天內才算 active），但請求視窗固定 42 天；跨季尾端最多 12 天可能查無資料。 | `matches-sidecar/src/index.ts:340-396`、`normalize.ts:88-100` | Medium |
| M-06 | `apiFootballSeason(now)` 為死碼，且用「6 月切季」的簡化規則，與 sidecar 實際判定不一致，容易誤用。 | `lib/matches/normalize.ts:84-86` | Low |
| M-07 | 若聯賽目錄的 `seasons` 不含重疊賽季，sidecar 回報 `success: true, fixtures: []`，表面成功、實際無資料，無法與「真的沒有賽程」區分。 | `matches-sidecar/src/index.ts:266-276` | Medium |

### 4.3 資料覆蓋與備援

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-08 | 只有 6/13 有第二來源；歐霸、歐協聯、歐國聯、歐國盃、美洲盃、亞洲盃、世界盃資格賽在 API-Football 失敗或額度耗盡時**完全沒有備援**。 | `catalog.ts`、`sidecar/index.ts:342-350` | High |
| M-09 | 免費額度使用率 80%：每輪 20 次（1 次 `/leagues` + 19 次 `/fixtures`）× 4 輪 = 80/100。任何手動重跑、重試或新增賽事就會撞 429，且沒有跨日計數器或預算守門。 | `sidecar/index.ts:180,337`、`wrangler.jsonc:19`、`tests/matches.test.mjs:228-247` | High |
| M-10 | 世界盃資格賽每輪最多 7 次 league 查詢，非賽事期間仍可能浪費額度；無「無賽季即跳過」的持久快取。 | `sidecar/index.ts:255-279` | Medium |
| M-11 | 缺少金鑰時仍會 POST 一份全 `missing_secret` 的 payload，寫入 `failed` sync run；4×/day 產生噪音，且無早退。 | `sidecar/index.ts:209-217,351-360,425-452` | Low |
| M-12 | 沒有 fixture 移除／保留策略：provider 不再回傳的場次不會被刪除或標記，`fixtures` 只增不減。 | `ingest.server.ts`（全檔無刪除／過期處理） | Medium |

### 4.4 中文隊名與隊名身分

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-13 | 中文隊名僅 37 筆，且**沒有國家隊**（亞洲盃、世界盃資格賽、歐國盃、美洲盃全部顯示英文）。 | `lib/matches/team-names.ts:1-42` | High（產品品質） |
| M-14 | `translation_status` 只要對到表就寫 `verified`，但沒有任何人工驗證流程；欄位名與語意不符。 | `ingest.server.ts:148-160,194-195` | Medium |
| M-15 | 跨供應商隊名靠 `canonicalTeamKey` ＋ 16 筆 alias；football-data 優先採用 `shortName`（可能只有 "Bayern"、"Real Madrid"），會產生與 API-Football 不同的 canonical key，導致同隊兩列、連帶去重失效。 | `sidecar/index.ts:125-135`、`normalize.ts:10-60` | **High** |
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
| M-22 | 36 小時容差對「同隊同賽事、短期內兩場」（補賽、兩回合）可能誤併；目前無測試覆蓋此邊界。 | `reconcile.ts:35-38` | Medium |
| M-23 | 併發／重試沒有 idempotency key：兩次 ingest 同時執行時，`teams`／`fixtures` 是 plain INSERT，可能 UNIQUE 失敗回 500，而不是安全 upsert。 | `ingest.server.ts:161-179,282-306` | Medium |

### 4.7 備援、限流、排程

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-24 | API-Football 間隔 7 秒（≈8.6/min）貼近免費 10/min；首個 `/leagues` 與第一個 `/fixtures` 幾乎同時送出，沒有統一節流器。 | `sidecar/index.ts:180,281-283` | Medium |
| M-25 | football-data 6 個請求以 `Promise.all` 同時送出，免費層 10/min 目前安全，但無節流器，擴充賽事即可能超限。 | `sidecar/index.ts:363-395` | Low |
| M-26 | 429／5xx 無 `Retry-After` 或 backoff，失敗後要等 6 小時下一輪；沒有告警。 | `sidecar/index.ts:49-55,291-334` | Medium |
| M-27 | API-Football 常以 HTTP 200 + `errors` 回報錯誤（例如無效金鑰）；`/fixtures` 有檢查 `errors`，但 `/leagues` 沒有，會把所有賽事誤標成 `provider_competition_missing`，掩蓋 auth 問題。 | `sidecar/index.ts:220-246` vs `300-310` | Medium |
| M-28 | cron `17 0,6,12,18`＝4 次/日（台北 02:17 / 08:17 / 14:17 / 20:17），無 jitter、無單次執行鎖；重疊執行會放大 M-23。 | `wrangler.jsonc:18-20` | Low |
| M-29 | sidecar 以 `ctx.waitUntil` 執行完整同步（19×7s ≈ 133s 以上），符合 Cloudflare cron 牆鐘時間，但 subrequest 數（21）與免費層上限（50）無文件化監控。 | `sidecar/index.ts:454-462` | Low |

### 4.8 錯誤處理與可觀測性

| ID | 問題 | 位置 | 嚴重度 |
| --- | --- | --- | --- |
| M-30 | `competitionSucceeded` 以「13 項目錄中任一 result 成功」計算；世界盃資格賽有 7 個 league result，部分成功仍算整項成功，`fixtures_received` 加總但沒有 per-league 明細，事後難以定位缺哪一區。 | `ingest.server.ts:366-404` | Medium |
| M-31 | `fixture_sync_runs` 是最後才寫入；若前面的 batch 成功、run 記錄失敗，資料已變更但沒有對應紀錄。 | `ingest.server.ts:382-406` | Medium |
| M-32 | ingest 500 只回 `{error:"ingest_failed"}`，不記錄 `run_id`；sidecar 也不重試，失敗只能靠 Cloudflare 日誌追。 | `ingest/route.ts:24-33` | Medium |
| M-33 | 公開 DB 失敗時一律 `unavailable: true`，與「從未同步」無法區分；UI 文案相同。 | `public.server.ts:94-96`、`page.tsx:153-157` | Low |

### 4.9 D1 schema 與 migration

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

---

## 5. 供應商方案與資料再利用（含來源 URL）

查核日期：2026-12-08。以下只列可直接以官方頁面驗證的內容；無法取得者標「待確認」，不以第三方摘要當成已確認事實。

### 5.1 football-data.org

| 項目 | 內容 | 來源 |
| --- | --- | --- |
| 免費方案 | €0/月；12 個賽事；scores 延遲、fixtures、schedules 延遲、league tables；**10 calls/minute** | <https://www.football-data.org/pricing>（已抓取） |
| 免費涵蓋賽事 | Champions League、Primeira Liga、Premier League、Eredivisie、Bundesliga、Ligue 1、Serie A、La Liga、Championship、Serie A Brazil、Worldcup、European Championships | <https://www.football-data.org/coverage>（已抓取） |
| 限流細節 | 未註冊 100 req/24h 且僅 area/competition 清單；免費註冊 10 req/min；Standard 30、其餘 60 | <https://docs.football-data.org/general/v4/policies.html>（已抓取） |
| 商業使用 | 官方部落格明言「only free for non-commercial use；商業使用請聯絡作者」 | <https://www.football-data.org/blog>（2015-04-23 文章，已抓取） |
| 正式 ToS | **待確認**：`/terms` 回 404，官網頁尾未見條款連結；再散布、快取、署名要求需向作者確認 | —（查無官方條款頁） |

對本專案的意義：目錄中 6 個 code（PL/PD/BL1/SA/FL1/CL）都在免費 12 賽事內；歐國盃可用 `EC` 但目前未設。**若「台灣足球人」被認定為商業用途，免費層授權即不成立**，這是上線前的法務阻塞。

### 5.2 API-Football（API-Sports）

| 項目 | 內容 | 來源 |
| --- | --- | --- |
| 免費方案 | 宣稱 $0、100 requests/day；社群與供應商新聞頁另述 10 req/min、可使用所有 endpoints、歷史賽季受限 | <https://www.api-football.com/pricing>（自動抓取回 **403**，待確認）<br><https://api-football.com/news/post/how-to-optimize-api-sports-calls-and-quota-usage>（第三方／供應商內容，待確認） |
| 方案與歷史範圍 | **待確認**：免費層可存取的賽季數、是否含當季，需登入 dashboard 核對 | — |
| 資料再利用／再散布 | **待確認**：`/terms`、`/documentation-v3` 均回 403；未能確認是否允許公開轉載、快取期限、署名義務 | <https://api-football.com/terms>（403） |
| Logo／隊徽 | 文件片段提及使用者需自行確保 logo 使用合法；未能取得完整條文 → 待確認 | <https://www.api-football.com/documentation-v3>（403） |

對本專案的意義：目前 13 項賽事全部依賴 API-Football，且每日用掉 80/100 次。方案條款與再散布權利未確認前，**不能宣稱可長期公開提供資料**。

### 5.3 其他待確認

- 兩個供應商的資料準確度保證、SLA、費率調整通知方式：未確認。
- 賽事名稱／隊徽的商標授權：未審核（README 已載明第三方素材權利未完整審核）。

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
| 台北時間、狀態映射、alias | 真實 import + 斷言 | 有效但樣本少（時間 2 筆、alias 4 筆） |
| 去重候選 | 純函式 | 有效，僅 2 個案例（36h 邊界未測） |
| ingest payload 白名單 | 純函式 | 有效 |
| 「public pages query…」「fixture cards…」「additional national-team…」 | **原始碼字串 regex** | 脆弱；改寫實作即失效，且不能證明行為 |
| migration／index | 真實 `node:sqlite` | 有效（但只驗 9 筆 seed） |
| sidecar quota | **原始碼 regex + 算術** | 只證明「目前數字 ≤100」，不證明節流器存在 |
| SEO 13 路由 | Worker 同進程 200 | 有效，但 DB 未注入，只走到 `unavailable` 分支 |

**完全沒有測試**：`ingestMatchSync`（團隊解析、去重合併、provider 優先權、batch 失敗）、sidecar 的 provider 回應解析（`parseApiFootballFixture`、`parseFootballDataFixture`）、`/api/matches` 回應格式與 400/503、Token 驗證的 401 路徑。這些是 Phase 1 的主要測試缺口。

### 6.3 三層狀態區分

| 層次 | 目前狀態 |
| --- | --- |
| 程式支援 | 13/13 路由、目錄、schema、sidecar 流程齊備；build 與 typecheck 通過 |
| Mock／本機測試 | 37 通過、0 失敗；但多為字串斷言，未覆蓋 ingest 與 provider 解析 |
| 真實資料 | **未驗證**：無 key、無 D1 實際資料、未呼叫供應商；頁面在無 DB 時僅驗證降級文案 |

---

## 7. Phase 1 修復順序與驗收條件

### 7.1 修復順序（依阻塞程度）

| 順序 | 工作 | 對應缺陷 | 為什麼先做 |
| --- | --- | --- | --- |
| 1 | 建立可重現的真實資料驗證：隔離測試 D1、授權測試 key、唯讀檢查腳本（輸出每項賽事的 requests/status/fixtures/errorClass） | M-01、M-07、M-08、M-11、全體 | 沒有真實資料，後續修正無法驗收 |
| 2 | 隊名身分收斂：provider→canonical 對照表、national team 名稱、非拉丁 key fallback、shortName 不優先 | M-13、M-15、M-16、M-17、M-21 | 直接造成重複賽事與錯誤中文名 |
| 3 | 額度與錯誤分類：統一節流器、`/leagues` 檢查 `errors`、429/5xx backoff、單輪預算守門、缺 key 早退 | M-09、M-10、M-24–M-27 | 免費層只剩 20% 餘裕，且錯誤會被誤標 |
| 4 | 賽季邊界與覆蓋：跨季多 season、football-data 視窗裁切或改 season 參數、補 `EC`、決定 7 項無備援的產品策略 | M-02、M-04–M-07、M-08 | 賽季交界與非歐洲賽事會缺資料 |
| 5 | 行為測試：以 mock fetch 測 sidecar 解析／錯誤；以 `node:sqlite` 或 D1 adapter 測 ingest 去重與 idempotency；測 `/api/matches` | M-21、M-23、M-30–M-32、測試缺口 | 讓修正可回歸 |
| 6 | 資料治理：`fixtures` 唯一鍵、retention／下架、per-competition last sync、migration seed 13 筆、run 記錄與資料同交易 | M-12、M-19、M-31、M-34、M-35 | 長期正確性與可追溯 |
| 7 | 文案與翻譯治理：`translation_status` 改名或加 `reviewed_by`、延遲揭露、區分未同步／無賽程／不支援 | M-14、M-18、M-20、M-33、M-40 | 對外誠實度 |

### 7.2 客觀驗收條件（Phase 1 完成定義）

1. **建置與型別**：`npm ci`（依 lockfile）→ `node scripts/check-local.mjs` exit 0；`npx tsc --noEmit --incremental false` exit 0；測試 fail 0。
2. **測試覆蓋**：新增至少以下行為測試，且全部離線（不得連供應商）：
   - `/leagues` 回 200 但 `errors` 非空 → 標 `provider_auth`（或對應 errorClass），不得標 `provider_competition_missing`。
   - fixtures 回 401/429/500/timeout → 該賽事 `success:false`、`errorClass` 正確，其餘賽事不受影響。
   - 同一場比賽由兩個 provider 回報（隊名不同）→ ingest 後 `fixtures` 只有 1 列，且兩個 provider ID 都存在同一列。
   - 重複執行同一 payload → 列數不變（idempotent），不回 500。
   - 跨 7/1 的 42 天視窗 → 兩個賽季的場次都出現。
3. **真實資料報告**（需授權 key 與隔離 D1，不得用正式環境）：
   - 13 項賽事逐項輸出 `fixtures>0` 或「provider 明確回報無賽程」；不得出現「賽季判定失敗造成的靜默空清單」。
   - 五大聯賽在賽季中至少各 1 場未來賽程；國家隊賽事於賽事窗口至少 1 場（非窗口則標 `no_fixtures_in_window`）。
4. **去重**：以 SQL 檢查「同 competition、同 home/away、kickoff ±36h」重複 = 0；`teams.canonical_key` 無空字串、無同隊兩列（以人工抽查 + provider id 對照）。
5. **額度**：單輪 API-Football 請求 ≤ 25、每日 4 輪 ≤ 80（保留 ≥20% 餘裕）；football-data 每分鐘 ≤ 10；以 fake clock 測試節流器。
6. **錯誤韌性**：模擬 provider 全失敗時，公開頁仍 200、顯示「暫時無法載入」、`last_synced_at` 不前進；ingest 失敗不得留下半套 `fixture_sync_runs`。
7. **翻譯**：未來 42 天內五大聯賽出賽隊伍 `name_zh` 覆蓋 100%（或以 allowlist 明列例外）；國家隊至少 20 隊建檔。
8. **法務**：文件化兩個供應商的免費層條款、商業使用結論與署名方式；未確認前不得對外宣稱資料授權完成。
9. **範圍**：不改動 News V1／Meta／Instagram／Gemini 管線；migration 只新增，不修改已套用歷史；不部署、不做遠端 migration。

---

## 8. 阻塞與待人工決策

| 類型 | 內容 | 影響 |
| --- | --- | --- |
| 憑證 | 無 `API_FOOTBALL_KEY`、`FOOTBALL_DATA_KEY`、`MATCHES_SIDECAR_TOKEN`，且禁止使用正式 secret | 無法驗證真實資料與錯誤分類（Phase 1 第 1 項） |
| 環境 | 無隔離測試 D1／Worker runtime；`workerd` install script 未執行（npm allowScripts） | 無法跑 `wrangler dev`／local D1，需人工核准安裝腳本 |
| 法務 | football-data.org 免費層僅限非商業；API-Football 條款不可得（403） | 不能確認公開展示與再散布合法 |
| 供應商核對 | API-Football league id（含 29–34、37）無法以官方目錄核對；禁止呼叫 API | ID 對照只能標「待確認」，Phase 1 需以授權帳號核對 |
| 產品 | 7 項賽事無第二來源；歐國盃可用 `EC` 未設；世界盃會內賽不在清單 | 需決定是否接受單一來源風險與是否擴充賽事 |
| 既有依賴 | npm audit 回報 37 個 vulnerabilities（3 critical） | 未逐一分析；不屬本階段範圍，但應排入依賴維護 |

---

## 9. 附錄：本次未執行的事項

- 未呼叫 API-Football／football-data.org 任何端點（含無 key 的公開請求）。
- 未執行 `wrangler dev`、`wrangler d1 execute --remote`、`wrangler deploy`、cron 觸發或正式 ingest。
- 未修改 `lib/`、`app/`、`matches-sidecar/`、`db/`、`drizzle/`、`tests/`。
- 未新增或修改 secrets、`.env`、`.dev.vars`、`.openai/hosting.json`。
- 未執行 `npm install-scripts approve` 或任何 postinstall。

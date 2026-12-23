# 本機驗收證據

以下是 MVP-01 至 MVP-10 的歷史結果。R1 的 CI 必跑項目、獨立驗收、修正前後證據與核准程序請見 [MVP-Final-R1](final-r1.md)。

Windows、Node 24.22.1、vinext 0.0.50、Vite 8.0.13、Miniflare 4.20260515.0、Wrangler 4.92.0。來源為合成新聞 Player A、合成藍隊和紅隊。`local.mjs` 只向本機 D1 寫入離線 fixture。為相容既有雙來源測試協定，建種時有兩個模擬 lease 槽，Romano 槽為空、無貼文、無網路，完成後移除該來源 lease。讀取驗證僅 433，這不代表正式來源已准用。

## 結果與 checkpoint

| 工作包 | checkpoint | 可重做的結果 |
| --- | --- | --- |
| 01 | 3ce373e | 指定基準的 production build 與 match Worker、新聞測試 bundle 建置成功。`smoke.mjs` 同一個 Worker 驗證 11 項 HTTP 回應。 |
| 02 | 3d0b620 | `staging.mjs` 產生獨立設定。最終 Wrangler dry-run 主站、比賽、停用新聞入口 gzip 為 378.99、14.51、0.17 KiB。`migrate-local` 依序套用 0000–0007，欄位查詢成功，重列無待套用項。 |
| 03 | fcf895a | `policy.test.mjs` 最終 6 項通過。預算、1,440 分鐘時段、授權時效、混合來源拒絕、無授權排程、模擬 status 或 claim 拒絕。 |
| 04 | d2799cd | `release.mjs` 四種讀取組合通過。即使附上合成 token，兩個未獲授權的內部入口仍拒絕。撤權後 API 404，HTML 不再含原稿。 |
| 05 | 1697a8f | Chromium 159.0.8154.6。1440×900、390×844、820×1180 各 9 個頁面檢查與 2 個空資料／故障情境通過。故意攔阻外站時每尺寸 13 個破圖降至 0，最終無站外請求、未捕獲 JS 例外或檢查項目文字溢出。 |
| 06 | 6b324fd | `bench.mjs` 結果見下方。相關 API、快取、同步時間與賽事測試 27 項通過。 |
| 07 | 415cad6 | 正式 HTML、robots、sitemap、canonical、OG、description、單一 main/h1、語言、鍵盤展開和跳轉通過。Preview 模式 1 通過，另 8 個正式案例依模式跳過。Staging HTML 及標頭 noindex、robots 禁止全站、sitemap 404。未做全套 WCAG 或實體裝置驗收。 |
| 08 | 0fcb6b0 | `recovery.mjs` 通過含資料升級、冷備份復原、舊版讀取、再升版與停機檢查。詳見[復原紀錄](recovery.md)。 |
| 09 | c2deaec | `operations.mjs` 驗證既有診斷、唯讀額度、異常與通知去重。NVIDIA 原型待交付。 |
| 10 | 本文件所在交付 commit | [部署程序及未勾選的人工清單](README.md)、[供應商矩陣與控費](authorization.md)、[維運](operations.md)。 |

## 測試履歷與限制

- 初次沙箱使用預設暫存路徑發生 `SQLITE_CANTOPEN`，既有組 520 通過、75 失敗、1 跳過。改將 TEMP、TMP 指到 .test-results 後，同一沙箱下可用。合成種子起初因 watermark 不一致被拒絕，已校正。整合階段 portable runner 重跑 603 + 299 + 25 + 28 = 955 通過、0 失敗、1 跳過。
- 修改後的整組回歸在既有組 601 通過、2 失敗、1 跳過而停止。失敗為舊規格仍要求列出兩個健康來源以及每五分鐘新聞 Cron 和 Secrets。保留舊協定測試，將部署斷言改成健康清單只有 433、無 Cron、無新聞 secrets/vars、入口固定停用。兩項定向重跑均通過。另跑 SEO、Meta、matches 與 sidecar-cycle 四檔共 40 通過、1 跳過，另驗新聞部署斷言通過，重疊結果不加總。其餘 matches 行為與工具 324 通過，Miniflare D1 驗收 28 通過。這是分組補驗，沒有把失敗的 portable runner 標成全綠。TypeScript 無錯誤。
- 最初的告警測試誤以為 2 小時會觸發，改驗證 2 小時靜默、8 小時觸發。拒絕測試原本把 status 和 claim 都設成 403，實際在 status 即停，現分開驗證兩個拒絕點。
- Git 歷史保留程式與結果摘要，忽略原始測試記錄、截圖、D1 內容與建置包。這些不是正式資料、供應商可用性、線上效能、GitHub CI 或部署驗收。

## 附加重現步驟

先依[手冊](README.md)完成建置及 TEMP 設定。瀏覽器工具只裝在忽略路徑。本次使用既有相符的 Chromium。無快取時可使用相同版本 Playwright CLI 安裝其對應 Chromium。

```powershell
npm install --prefix .test-results --no-save --ignore-scripts --no-audit --no-fund playwright-core@1.65.1
node scripts/mvp/browser.mjs
node scripts/mvp/bench.mjs
node scripts/mvp/operations.mjs
node --test tests/matches/behavior/*.test.mjs tests/matches/tools/*.test.mjs
node --test tests/matches/acceptance/miniflare-d1-acceptance.test.mjs
node --test --test-name-pattern='public Instagram endpoint|sidecar source is Free' tests/meta-instagram.test.mjs tests/sidecar.test.mjs
$env:SEO_TEST_MODE = 'preview'
$env:VERCEL = '1'
node --test tests/seo.test.mjs
Remove-Item Env:SEO_TEST_MODE, Env:VERCEL
```

瀏覽器報告及截圖位於 `.test-results/browser.json` 與 `.test-results/<寬度>-<頁面>.png`。模擬 D1 故障只針對剛建立的暫存庫。復原演練需另備基準成品，依[復原步驟](recovery.md)執行。

## 效能量測

[改善前](before.json)與[改善後](after.json)為兩次本機結果。前版用 1697a8f，複製 6b324fd 的 `scripts/mvp/bench.mjs` 到該隔離副本後重建。後版直接在 6b324fd 重建。各自執行測量，5,000 筆已過期 scheduled 加 1 筆未來比賽，取一次暖機後 15 次完整 HTTP 的中位數。測試由原始檔抽出查詢對本機 D1 量測，另用建置後 Worker 讀同一資料。時間受主機負載影響。

| 指標 | 前 | 後 |
| --- | ---: | ---: |
| 賽程主查詢 rows_read | 5,009 | 12 |
| 英超頁 p50 ms | 27.00 | 22.35 |
| 英超 API p50 ms | 12.58 | 9.69 |
| 新聞頁 p50 ms | 19.75 | 21.44 |
| 首頁 p50 ms | 16.45 | 15.58 |
| 前端 JS gzip 合計 bytes | 91,168 | 91,168 |
| 前端 CSS gzip 合計 bytes | 6,532 | 6,532 |

索引查詢計畫由 competition_id、status 增加 kickoff_at 下限，保留異動賽事 30 天、正常賽事僅未來的條件。此筆數不含第二個狀態查詢。未引入新索引，排序仍使用暫存 B-tree。前端為所有產物加總，非首屏實際傳輸量。新聞頁本次較慢，未推論整站加速。

比賽 API 成功維持 300 秒瀏覽器、900 秒共享、3600 秒 stale-while-revalidate。錯誤不快取，賽程頁與新聞不共用快取，保留撤權即時性。Workers 的 CPU 不等於 HTTP 耗時。SSR、新聞逐批驗證、證據查詢、同步批次和失敗重試仍可能觸及 CPU 或子請求上限。未在真實帳戶量測前維持阻擋，不依本機 p50 承諾正式容量。

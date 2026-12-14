# News 1B-5b　觀察、修訂及撤回

本輪把 [G、D 設計及案例](phase0/news-observation-correction-design.md) 合在同一個升級單位。資料來自本機合成貼文及 mock provider。**正式來源與清除作業仍封鎖。**

## 升級與停機

1. 先停兩路寫入、排空在途請求並關閉公開讀取。保留授權允許的復原點。禁止回灌可能含已撤權資料的舊副本。
2. 空庫依 journal 順序建庫。既有 0005 資料庫只追加 [0006](../drizzle/0006_news_observations.sql)。在隔離環境跑 [initializeObservations](../lib/raw-posts.server.ts)，先核對 current revision、歸屬、欄位及重算 hash，再逐帖提交 baseline。可重跑。未建立觀察的異常列保持隔離。舊主張不補觀察 ID，舊快照保持原值，舊 run 的成功決定不得復用。
3. 核對外鍵、空指標、舊 processing、審核及待修訂關聯，再按權限重新處理。無法證實舊 pending 純屬材料修訂時持續阻擋。只有可證實的相鄰觀察與狀態歷史才能自動退役。舊版讀寫程式不可與新版混用。
4. Sidecar state 使用 `x-news-protocol: 2`，prepare、evidence、results 都帶 protocol 2。從 C0 的續頁或首頁連續取得頁面。state 發出的 fetch_id 只能在該輪使用。來源租約保存 C0、清單及 C1 的摘要。原請求可在有效租約內補齊部分提交，領取權用掉後即使回應遺失也要等新一輪。若在消耗領取權和領取之間中斷，原文維持未處理，下輪再領。續頁完成時沿用先前安全水位，由之後完整首頁掃描推進。
5. 已切版後回滾須先在外部停流量，再用 [suspendNews](../lib/news/observations.server.ts) 封閉新聞讀寫、撤銷租約、停止執行中的任務。保留 0006、歷史證據和新閘門，只能向前復原。測試以既有讀取條件模擬降版，沒有啟動舊服務或還原正式備份。

## 合成授權及限制

- 本機測試才給予短效能力。來源的 `news-grant:` 管保存及發布，`news-access:` 管抓取，`news-model:` 管模型處理。同一授權世代使用相同的不透明 ID。無自動授權或公開發放端點。任一來源缺少抓取授權會封閉整輪雙來源抓取。API 權限失效不等於貼文已撤回。
- [changeAvailability 和 revokeSource](../lib/news/observations.server.ts) 處理明示狀態。停止再利用先關閉來源能力與租約，再逐帖記錄 revoked。中斷後必須以同一操作完成封鎖及核對，禁止直接重發權限。恢復必須取得新授權、建立 restored 觀察並重審。無法收回已送出的網路請求。
- [recheckEdition](../lib/news/pipeline.server.ts) 在獨立租約內重算受控句型，僅讓剩餘證據完整支持原有事實的版本自動重發。兩路按批找回未完成的撤回工作。人工核准限定於受審版本向量與分配的新文章版本。審核記錄包含操作 ID、模擬能力的單向指紋、版本摘要、決定及觀察。未解反證、缺失關聯或未驗證內容均保持隱藏。沒有對外管理路由。
- [purgeMetaPlatformPost](../lib/raw-posts.server.ts) 只接受已撤權、操作及觀察吻合、整條依賴鏈均獲核准的單帖清除。失敗時先前的撤權繼續生效。混合來源、合併歷史、待裁決、無法核對的依賴不自動刪除。SQLite 邏輯列清除不證明磁碟覆寫、外部模型、CDN 或備份已刪除。
- **正式放行的阻塞**　需要來源逐用途授權、保存與刪除期限、管理員身分及外部回執。最小後續方案為獨立的受控授權／刪除工作登錄，追蹤操作 ID、來源及用途、授權世代、核准範圍、封鎖與各副本回執，並在再授權和備份復原前核對。識別資料是否可保存待確認。混合資料須逐版核准相依範圍及保留其他來源的重建計畫。本輪未建立額外資料表，也未接正式服務。

## 本機驗收索引

先執行 `node scripts/check-local.mjs` 建置測試 Worker，再執行 `node --test --test-name-pattern=P5- tests/sidecar.test.mjs tests/sidecar-cycle.test.mjs`。Miniflare 使用 `node --test tests/news-observation-d1.test.mjs` 獨立驗證，不能併入 portable runner 計數。另執行 `node node_modules/typescript/bin/tsc --noEmit --incremental false`。

| 案例 | TCS v1.2 | 可重跑的驗證 |
|---|---|---|
| G01–G03 | 001.a、011、011.a | 原操作重送、相同內容、A→B→A 三種 B、重綁及觀察和任務分別過期 |
| G04–G06 | 011、011.a | 交接、平行首寫、批次回滾、舊 run、孤兒、初始化中斷、協定拒絕。另保留 F-R01 和 TCS-011 舊測試 |
| G07–G10 | 011、011.a | 變更清單、跨來源部分提交、續頁、游標競態、健康及領取回應遺失 |
| G11 | 001.a、010 | 恢復中斷、停機、舊版可見條件、新版拒絕舊寫入 |
| D01–D03 | 001.a、010、010.a | 受控標題更正、同帖多事件、未引用來源、支持完整／不足及無新輸入重算 |
| D04–D06 | 010、010.a、011.a | 分用途能力、撤權、單帖清除和混合來源拒絕、暖讀後失敗、頁面、metadata 與 no-store |
| D07–D10 | 001.a、010、010.a、011、011.a | 材料阻擋、斷鏈、反證、裁決、末批競態及正常重發 |

每一組的適用變體以 [測試斷言](../tests/sidecar.test.mjs) 為準。SQLite 驗整合與可控制交錯。[本機 Miniflare](../tests/news-observation-d1.test.mjs) 驗實際 D1 批次、migration、重播、切版、重新發布及回滾。沒有遠端 D1、正式授權或真實外部刪除驗收。

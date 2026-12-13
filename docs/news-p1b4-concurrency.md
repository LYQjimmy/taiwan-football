# News Phase 1B-4 併發寫入驗收

基準 [30342aa](https://github.com/LYQjimmy/taiwan-football/tree/30342aa221296c9d9c2380f83e345301d9d2b73c)。範圍為 [缺陷 F](phase0/news-audit.md) 及 [D-04、TCS-011／011.a](contracts/news-publication.md)。下列結果使用本機合成資料。

## 原有寫入與本次處理

[0001](../drizzle/0001_news_system_v1.sql) 已限制每個 revision／pipeline 僅一個 run、每事件一篇文章、同篇同版號唯一及同事件主張唯一。事件鍵只有一般索引。重試須保留 run ID 供歷史外鍵使用。[0004](../drizzle/0004_news_public_snapshot.sql) 的快照格式不變。

| 寫入位置 | 基準風險 | 交易內檢查及失敗行為 |
|---|---|---|
| [原文](../lib/raw-posts.server.ts)、[來源健康](../lib/news/source-health.server.ts) | 讀取現版到切版之間可能已換版。sidecar 在請求開頭檢查租約 | 插入、切版及同內容再觀察比對預期原文指標和 hash。sidecar 每批另驗持有人與期限。站內原文同步早於任務領取，不使用任務世代。來源之間仍可部分成功 |
| [站內](../lib/news/pipeline.server.ts)、[sidecar](../lib/news/sidecar.server.ts) 領取 | 120 秒與 270 秒兩把租約可同時有效。以開始時間批量重設 processing 可干擾別路任務 | 在同批領取 run 並寫入 `news-task:<run_id>` 子租約。每次重新產生隨機 UUID，綁定父租約名稱、持有人及期限。只回收已失去有效持有人的任務。舊版缺子租約的 processing 保留十分鐘寬限 |
| 抽取、事件、反證與待修訂 | 主張和各事件原本分批，雙方可同時查無事件 | 一批寫入主張、歷史、所有事件及關聯。先驗證查詢時的主張和事件集合，包含不存在的鍵及 NULL 安全比對的轉會窗。遇既有重複有效鍵即拒絕。批末在子租約內保留事件及文章版號、連結、來源狀態和證據狀態供後續請求比對 |
| 撰稿、文章及完成 | 文章先發布，run 與 processed 分次寫入，回應遺失會誤降級 | 所有草稿通過後一次安裝各篇現版指標、修訂、U、逐項引用、快照、公開事實、processed 和 run 終態。批內驗證安裝與完成結果，關閉子租約。失敗不能取消前批的真實反證或材料變更阻擋 |
| 拒絕、錯誤、重播 | 只憑 run ID 更新，舊錯誤可覆蓋成功 | 相同的任務與版本條件約束錯誤寫入。引用失效只允許仍有效的任務記錄待審。傳輸中斷可重試，重新依不可變內容接回主張 ID。已完成重播可回 409，無重複寫入。健康、probe 與釋放是獨立的父租約操作 |
| 其他寫入 | 舊 run ID 可能被誤用，刪文可能遺留子租約 | 獨立合併工具未接入兩條自動處理路徑，拒絕只帶 run ID 的任務寫入。清除平台貼文時連同子租約刪除。獨立下架與刪除仍由原來的管理流程執行 |

[寫入條件](../lib/news/write-fence.server.ts) 在 D1 執行 SQL 時取資料庫時間，核對世代、父子租約、processing、pipeline、run、原文與修訂的關聯、現版、hash、可用性及所涉事件與文章版本。條件不成立時利用既有 NOT NULL 約束使 SQL 失敗，依 [D1 batch 交易語意](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) 回滾整批。批次外的狀態讀取與回傳筆數不負責回滾。

[Worker](../sidecar/src/index.ts) 必須在 evidence、成功或錯誤 results 原樣回傳 prepare 的 generation。舊協定缺欄位會拒收。切換時須協調兩端版本並排空舊寫入者。未新增唯一索引，互斥保證限於採用同一批次檢查的寫入者。兩路同時修改同一事件時，持有過期版本的寫入會被拒絕，待後續重新領取。未驗證正式 D1 延遲、資源上限或負載。

## 重現與後續驗收

建置後執行 `node --test --test-name-pattern=TCS-011 tests/sidecar.test.mjs`。[測試](../tests/sidecar.test.mjs) 同步控制 JS 與 SQL 時鐘，在真正開始批次前插入另一持有人、在批中注入錯誤、或在提交後丟棄回應。最初 12 項在基準有 11 項失敗，包括同鍵出現兩事件、過期者寫入、原文切版後污染 run、完成失敗仍多一版與遺失回應後成功降為待審。單純重送已完成的 sidecar 結果原已無副作用。

修正後 26 項併發案例通過，包括同一父租約內重新領取、雙路交接、批中錯誤與回應遺失。另以本機 Miniflare D1 套用既有 migration，驗證 sidecar 正常發布與故意觸發批次後段的 NOT NULL 錯誤後前段寫入確實回滾。

**G 仍未通過。** 另以相同來源、貼文 ID 和時間送 A、B、A 三次 prepare。B 回 200，兩筆修訂、現版第 2 版。回復 A 回 400，仍為兩筆修訂及 B 現版。原文 ID 來自內容，舊 hash 唯一鍵阻止再次插入。任務 UUID 無法代替原文觀察序號。

後續另案評審持久化的遞增觀察序號與領取時的對應值，保留舊內容身分及快照。須測試舊資料初始化、回復版本重新審核、同一 A 重播、並發切版、僅觀察序號過期及世代和觀察序號同時過期。原任務均不得寫入。此次沒有變更 Schema 或 migration。

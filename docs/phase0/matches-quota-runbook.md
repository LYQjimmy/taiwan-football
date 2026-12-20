# Matches 同步營運手冊（1A-6b-2）

本手冊說明 governed matches pipeline 在**部分寫入**（partial write）、**時間戳
不一致**與**異常 reservation** 出現時如何辨識、如何恢復，以及應設定哪些告警。
它只描述既有行為，不新增資料表、migration 或自動修復機制。

適用範圍：`lib/matches/ingest.server.ts` 的 chunk + guarded tail 寫入、
`lib/matches/quota.server.ts` 的 Claim/Ledger/Settlement，
`matches-sidecar` 的 governed run summary，以及
`lib/matches/public.server.ts` 的對外呈現。

相關文件：[`matches-quota-governance-design.md`](./matches-quota-governance-design.md)、
[`../../tests/matches/README.md`](../../tests/matches/README.md)。

---

## 1. 保證邊界

一次 Ingest 會先分批（每批最多 75 條 statement）寫入 fixtures／teams，最後把
run row、`competition_sync_state` 與 quota settlement 放在**同一個**
`db.batch()`（guarded tail，`ingest.server.ts:89-151`）。

| 區域 | 交易保證 | 尾端失敗時的結果 |
| --- | --- | --- |
| 先前的 fixtures／teams chunk | 每個 chunk 各自 atomic，**跨 chunk 不 atomic** | 已 commit 的 chunk 保留 |
| guarded tail（run、state、settlement） | 單一 D1 batch，全有或全無 | 全部回滾 |

關鍵細節：最後一個 batch 是 `[...remainingHead, ...tail]`
（`ingest.server.ts:148-149`）。當 fixtures／teams 的 head 放得進
`75 - tail.length` 時，**fixture 與 tail 同批**，尾端失敗不會留下任何 fixture；
只有 head 超過一個 chunk 時，前面已 commit 的 chunk 才會留在資料庫（A5 的 40
場 fixture 就是這種情況）。所以「尾端失敗」不等於「一定有部分寫入」，要看
payload 大小。

「部分寫入」是設計上已知且接受的狀態，不是資料損壞：fixture upsert 具
idempotency，下一次成功執行會收斂（A6）。但尾端失敗時**不會留下 run row**，
所以只靠 `fixture_sync_runs` 無法發現該次嘗試（D-B）。

本輪維持的規則：

* fail-closed：任何不確定的 quota 狀態都停止執行，不降級為網路錯誤。
* 不自動回收：`reserved` 只能由合法的 settlement 減少；lease 到期不退款。
* `used + reserved + external_upper <= limit_total - safety_buffer`（`overcommitted = 1` 除外）。

---

## 2. 部分寫入辨識

### 2.1 訊號組合

| 觀察 | 判讀 | 動作 |
| --- | --- | --- |
| `MAX(fixtures.last_synced_at)` 比 `competition_sync_state.last_data_received_at` 新（或該競賽根本沒有 state row） | 有 chunk 已 commit，但該次 run 的 guarded tail 沒 commit | 等下一次排程；必要時依 §4 驗證 |
| `fixtures.last_synced_at` 比 `last_succeeded_at` 新，但等於或早於 `last_data_received_at` | **正常 partial 同步**：資料已收到（run row `status = 'partial'`），只是該競賽沒有全部 provider 成功 | 不是部分寫入；依 `last_error_summary` 處理 provider |
| 完全沒有 `fixture_sync_runs` row，但 fixtures 時間戳是近期 | 第一次同步即尾端失敗 | 同上；這是 D-B 的主要盲點 |
| `quota_reservations.state = 'reserved'` 且 `expires_at` 已過 | 失敗或中止的 run 留下的持有 | §5；**不要**手動退款 |
| `quota_ledger.reserved > 0` 但沒有 live lease | 同上，額度被鎖住到 UTC 當日結束 | §5 |
| `fixture_sync_runs.status <> 'succeeded'` 且 `error_summary` 有值 | 尾端成功 commit 的失敗 run（provider 失敗但證據被接受） | 依 `error_summary` 處理 provider 問題 |
| 公開頁面 `lastSyncedAt` 落後於 fixtures 時間 | partial 與尾端失敗都會如此（A7） | 用 §2.2 兩段查詢區分；不會自動回填 |

### 2.2 查詢

尾端失敗（真正的部分寫入）：fixtures 比「最後一次收到資料」新。

```sql
SELECT f.competition_id,
       MAX(f.last_synced_at) AS newest_fixture,
       s.last_attempted_at,
       s.last_attempt_status,
       s.last_data_received_at,
       s.last_succeeded_at
FROM fixtures f
LEFT JOIN competition_sync_state s
       ON s.competition_id = f.competition_id
GROUP BY f.competition_id
HAVING newest_fixture > COALESCE(s.last_data_received_at, '')
ORDER BY newest_fixture DESC;
```

**不要**用 `newest_fixture > last_succeeded_at` 當判準：正常 partial 同步同樣會
讓 fixtures 前進而 `last_succeeded_at` 停在最後一次完整成功，兩者無法區分
（反例見 A8）。若查詢回傳 0 列但頁面看似落後，先用下一段確認是不是正常 partial：

```sql
-- 正常 partial：fixtures 與「最後一次收到資料」同時前進
SELECT f.competition_id,
       MAX(f.last_synced_at) AS newest_fixture,
       s.last_attempt_status,
       s.last_data_received_at,
       s.last_succeeded_at
FROM fixtures f
JOIN competition_sync_state s
  ON s.competition_id = f.competition_id
GROUP BY f.competition_id
HAVING newest_fixture <= s.last_data_received_at
   AND (s.last_succeeded_at IS NULL
        OR s.last_succeeded_at < s.last_data_received_at);
```

當日 run 與尾端失敗（沒有 row 也是線索）：

```sql
SELECT run_id, started_at, completed_at, status, error_summary,
       api_football_requests, football_data_requests
FROM fixture_sync_runs
WHERE started_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')
ORDER BY started_at DESC;
```

沒有 live lease 卻仍有 `reserved` 的 quota day：

```sql
SELECT l.provider, l.quota_day, l.used, l.reserved, l.external_upper,
       l.limit_total, l.updated_at,
       (SELECT COUNT(*) FROM quota_reservations r
         WHERE r.provider = l.provider AND r.quota_day = l.quota_day
           AND r.state = 'reserved') AS open_reservations
FROM quota_ledger l
WHERE l.reserved > 0
  AND NOT EXISTS (
    SELECT 1 FROM pipeline_leases p
     WHERE p.lease_name = 'matches-sidecar-sync'
       AND p.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  )
ORDER BY l.quota_day DESC;
```

單筆異常 reservation 明細：

```sql
SELECT reservation_id, provider, quota_day, phase, purpose, requested,
       state, debited, created_at, expires_at, run_id
FROM quota_reservations
WHERE state = 'reserved'
ORDER BY created_at DESC;
```

---

## 3. 時間戳語意

| 欄位 | 代表 | 由誰寫入 |
| --- | --- | --- |
| `fixtures.last_synced_at` | 該 fixture row 最後一次由 ingest 寫入 | 每個 fixture chunk |
| `fixtures.updated_at` | row 更新時間（只前進） | 每個 fixture chunk |
| `competition_sync_state.last_attempted_at` | 該競賽最後一次被嘗試 | guarded tail |
| `competition_sync_state.last_data_received_at` | 最後一次收到資料（partial 也算） | guarded tail |
| `competition_sync_state.last_succeeded_at` | 最後一次完整成功 | guarded tail |
| `fixture_sync_runs.started_at` / `completed_at` | sidecar 的執行區間 | guarded tail |
| `quota_reservations.created_at` / `expires_at` | 持有開始與 lease 期限 | Claim |
| `quota_reservations.settled_at` | 結算時間 | Settlement |
| `quota_ledger.updated_at` | ledger 最後變動 | Claim／Settlement |

不變量與判讀：

* `lastSucceededAt <= lastDataReceivedAt`；`lastAttemptedAt` 可晚於兩者（失敗嘗試）。
  三者皆由 guarded tail 以同一個 `now`（payload 的 `completedAt`）寫入。
* 公開頁 `lastSyncedAt` = `last_succeeded_at`，`lastDataReceivedAt` =
  `last_data_received_at`（`public.server.ts:102-103`）。
* 正常 partial 同步：`last_succeeded_at` 停在最後一次完整成功，但
  `last_data_received_at` 與 `last_attempted_at` 前進，`MAX(fixtures.last_synced_at)`
  等於 `last_data_received_at`，且存在一列 `status = 'partial'` 的 run row。
  此時 fixtures 看起來比 `lastSyncedAt` 新是**預期**的，不是部分寫入。
* 尾端失敗：`fixture_sync_runs`、`competition_sync_state` 與 settlement 都**沒有**
  變動，所以 `last_data_received_at`（或整個 state row）、`last_attempted_at`、
  run row 全部停在失敗前，而 fixtures chunk 的 `last_synced_at` 已前進。
* 判準因此是 `MAX(fixtures.last_synced_at) > last_data_received_at`（或 state
  row 不存在），**不是** `> last_succeeded_at`。
* 時鐘一律為 UTC；跨 00:00 的 run 只結算在原 quota day（A2）。

---

## 4. 恢復流程

1. **確認**：用 §2.2 第一段查詢確認是「尾端失敗」（fixtures 領先
   `last_data_received_at`），而不是「正常 partial」（只領先 `last_succeeded_at`）。
   若 `fixture_sync_runs` 有 `status = 'failed'` 且 `error_summary` 指向 provider，
   依 provider 問題處理，不是本流程。
2. **等待**：下一次 6 小時排程會以新的 claim 重跑（A6）。本手冊不指示修改 cron、
   部署或手動觸發；任何手動觸發都需要人類授權。
3. **驗證恢復**：
   * 新的 `fixture_sync_runs` 為 `succeeded`；
   * 該競賽 `last_attempt_status = 'succeeded'` 且 `last_succeeded_at` 前進；
   * fixture 數量不重複（同一 `provider_fixture_id` 仍是一列）；
   * 公開頁 `lastSyncedAt` 更新。
4. **配額**：失敗 run 的 reservation 仍為 `reserved`，不會被本次恢復結算。
   這是預期行為，見 §5。不要在恢復流程中手動修改 ledger。
5. **記錄**：把 `runId`、`quota_day`、fixture 數量差異與 reservation 數量寫入
   事件紀錄，供後續 1A-6c 評估。

---

## 5. 異常 reservation

定義：`state = 'reserved'` 且 `expires_at` 已過，或 ledger `reserved > 0` 而沒有
live lease。

預期行為（設計 I-2／R-08）：

* 持有保留到該 `quota_day` 結束，不退款、不轉移到新的一天（I-4）。
* 沒有 `abandoned` 狀態、沒有 expiry sweep、沒有 gap-based release。
* 可用額度因此下降：每次失敗 run 可鎖住 `1 + plan.length` 單位，雙賽季計畫最壞
  約 39 單位。
* 若當日額度耗盡，後續 claim 會 fail-closed（`quota_denied`／`quota_unknown`），
  這是正確行為，不是故障。

現階段（1A-6b）**沒有定義任何人工提前釋放程序**（設計 I-2／R-08）。可以做的
只有：

* 等待 UTC 換日；新的一天從 `used = reserved = external_upper = 0` 開始。
* 記錄洩漏量（`quota_day`、`reserved`、reservation 數量、`runId`），作為後續
  1A-6d 是否設計「具 per-envelope 證據的回收」的輸入（設計 §7.4）。
* 若當日額度因此耗盡，接受該日停止同步；這是 fail-closed 的預期結果。

不得以一次性腳本、SQL 或維運工具提前釋放：把 `reserved` 歸零、刪除或改寫
`quota_reservations`、把舊日 `reserved` 記到新日、以 provider 總量差額批次釋放，
都不在現階段允許範圍內。任何未經 settlement 的減少都會讓同一單位被重複使用。

保留與洩漏量記錄策略見
[`matches-quota-reservation-retention.md`](./matches-quota-reservation-retention.md)；
該文件只提策略，本輪不實作任何刪除或清理。

---

## 6. 告警條件

| 條件 | 建議門檻 | 嚴重度 | 第一步 |
| --- | --- | --- | --- |
| run summary `ok = false` | 任何一次 | 高 | 依 `reason` 分類（見下） |
| `reason` ∈ `lease_lost`、`run_conflict`、`sync_in_progress` | 任何一次 | 高 | 檢查是否有並行 run 或時鐘偏移 |
| `reason` ∈ `sites_http_5xx`、`sites_network`、`ingest_failed` | 連續 2 次 | 高 | 檢查 Sites／D1 可用性與 A5 型部分寫入 |
| `reason` ∈ `quota_denied`、`quota_unknown`、`cap_exceeded` | 任何一次 | 中 | 檢查 policy、`/status` 與殘留 reserved |
| `status = 'failed'` 或 `'partial'` | 連續 3 次 | 中 | 檢查 provider 錯誤與 catalog；`partial` 本身不是部分寫入 |
| 無 live lease 但 `ledger.reserved > 0` | 持續超過一個排程週期 | 中 | §5；記錄洩漏量 |
| `used + reserved + external_upper` 逼近 `limit_total` | 12:00 UTC 前超過 80% | 中 | 檢查是否有失敗 run 鎖住額度 |
| `overcommitted = 1` 或 `counter_mismatch = 1` | 任何一次 | 高 | 停止手動變更，檢查外部共用 key |
| `MAX(fixtures.last_synced_at)` 領先 `last_data_received_at` | 超過一個排程 + 寬限 | 中 | §2／§4，確認是否尾端失敗 |
| `MAX(fixtures.last_synced_at)` 領先 `last_succeeded_at`，但未領先 `last_data_received_at` | — | 不告警 | 正常 partial（A8），fixtures 較新是預期 |
| 公開頁 `lastSyncedAt` 超過 12 小時未前進 | 連續 2 個排程 | 中 | 檢查 provider、quota 與 run summary |

告警內容至少包含：`runId`、`reason`、`status`、`sitesStatus`、`windowFrom`、
`windowTo`、`apiFootballRequests`、`footballDataRequests`，以及當日
`quota_ledger` 的 `used`／`reserved`。run summary 的 `reason` 現在直接反映
Ingest 的最終結果（D-A），不需要再從 route 回應推測。

---

## 7. 禁止事項

* 不在本手冊範圍內變更 schema、migration、cron 或部署設定。
* 不自動回收異常 reservation，也不以總量差額釋放額度。
* 不修改 `quota_ledger` 或 `quota_reservations` 來提早釋放額度：現階段沒有定義
  任何人工釋放程序（§5）；唯一合法的減少途徑是 settlement。
* 不把舊 quota day 的 `reserved` 結轉到新的一天。
* 不呼叫真實 provider 來「驗證」恢復；恢復由下一次排程與唯讀查詢確認。

---

## 8. 對應的驗收證據

| 情境 | 測試 |
| --- | --- |
| 部分寫入：fixtures 已 commit、run/state/settlement 未 commit | `tests/matches/acceptance/miniflare-d1-acceptance.test.mjs` A5 |
| 反例：正常 partial 同步不應被誤判為部分寫入（fixtures ≤ `last_data_received_at`） | 同上 A8 |
| 下一次成功 run 收斂且不重複 | 同上 A6 |
| 公開頁保留舊 `lastSyncedAt`，fixture 較新 | 同上 A7 |
| 尾端 lease 失效全數回滾，summary 回報 `lease_lost`／`failed` | 同上 A4 |
| Ingest 拒絕（lease_lost／run_conflict／5xx／network）不得回報 succeeded | `tests/matches/behavior/quota-pipeline.test.mjs` D-A1–D-A4 |
| football-data-only 路徑同樣跟隨 Ingest 結果 | 同上 D-A5 |

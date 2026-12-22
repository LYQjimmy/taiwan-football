# Matches `quota_reservations` retention 策略（1A-6c）

適用範圍：[`matches-quota-governance-design.md`](./matches-quota-governance-design.md)
§7.4、[`matches-quota-runbook.md`](./matches-quota-runbook.md) §5–§7 的
`quota_reservations` 與其對應的 `quota_ledger.reserved`。

**本文件只提出策略，不實作任何刪除、清理、退款或釋放。** 1A-6c 沒有新增
cleanup cron、migration、SQL 腳本或維運工具；`quota_reservations` 的所有列
（`reserved` 與 `settled`）都必須原樣保留。策略的未來執行需要人類明確授權，
且不得以本文件作為立即清理的依據。

## 1. 現行不變量（已實作，不得改變）

* `reserved` 只能由合法 settlement（帶 `consumed`）減少；lease 到期、Worker
  終止、Ingest 回應遺失、guarded-tail 失敗都不退款。
* 沒有 `abandoned` 狀態、沒有 expiry sweep、沒有 gap-based release，也不會把
  舊 `quota_day` 的 `reserved` 結轉或記到新的一天。
* 跨 UTC 00:00 後舊日 ledger row 保留為稽核紀錄；新日從
  `used = reserved = external_upper = 0` 開始。舊日 `reserved` 不會被新日使用。
* 唯一合法的回收（若未來定義）必須有 **per-envelope 證據**；provider 總量或
  `/status` 的總量差額不足證明某個 envelope 未被使用，不得批次釋放。
* `quota_reservations` 仍是 replay／衝突偵測與 settlement 對帳的證據；刪除列會
  破壞 `settlement_digest`、`run_id` 與 reservation 狀態的稽核鏈。

## 2. 保留分層策略（提案；本輪不刪除）

| 階段 | 保留對象 | 策略 | 本輪行為 |
| --- | --- | --- | --- |
| 當日（open `quota_day`） | 當日所有 `quota_reservations` 與 ledger row | **永不刪除、不改寫**。`reserved` 列持續構成 hold，直到合法 settlement 或 UTC 換日；`expires_at` 已過也一樣 | 只讀；dashboard 顯示 open／expired-open／abandoned-hold 投影 |
| 已關閉（closed `quota_day`） | 舊日 ledger、所有 reservation（含未結算的 `reserved`） | **無限期保留為稽核紀錄**。在 1A-6d 完成證據型回收設計之前，不建議設定自動刪除期限；若未來要設定保存期限，先保留至少 90 天的操作／對帳窗口，再經人類核可的 migration／工具處理 | 不刪除、不歸檔、不釋放 |
| 未來清理（未授權） | 僅已關閉且超過核可保存期限的列 | 必須是獨立的、經明確授權的離線清除流程，且只能刪除 reservation 列；**不得修改 `quota_ledger`、不得減少任何 `reserved`、不得重算歷史帳**；清除前後須有 audit 紀錄與可驗證的備份 | **不存在**任何實作 |

> 策略重點：retention 是「保留多久／誰有權清理」，不是 quota recovery。
> 哪怕未來刪除舊列，也不得因此把額度退回或記到新的一天。

### 2.1 未完成 run 的 digest binding 保留策略

除了 `quota_reservations` 外，受治理 Ingest 在 `pipeline_leases` 的
`matches-ingest-run:<runId>` 列保存該次 run 的整包 payload digest binding
（`owner_token` 為 digest）。只要 `fixture_sync_runs` 尚未有該 `run_id` 的
committed run row，該列就不是可隨意清除的一般過期 lease：程式會把它保留為
durable binding，並將 `expires_at` 設為 `1970-01-01T00:00:00.000Z`。之後只有
相同 digest 可以 takeover 並收斂，不同 digest 一律 `run_conflict`／409；
重複失敗或 acknowledgement 遺失也不得抹除原有 binding。

**禁止自動刪除尚未安全處理的 binding。** 任何 cleanup cron、排程、一次性
SQL、維運腳本或人工操作，都不得以「清理過期 lease」為由刪除該列、改寫其
`owner_token`／`acquired_at`，或把它復活成一般可用 lease。只有正常 Ingest
流程在正式 run row committed 後可釋放；若未來需要人工介入，必須先確認沒有
未處理的 partial fixtures／run row／reservation，取得明確人類授權、留存稽核
紀錄與可驗證備份，且仍不得藉此修改 ledger 或提前釋放額度。

## 3. 洩漏量記錄（供後續 1A-6d 評估輸入）

每次評估留存下列欄位；它們是觀測值，不是清理指令：

* `quota_day`、`provider`
* `reserved`（ledger 當日未結算總量）
* open reservation 數量、其中 `expires_at` 已過（expired open）的數量
* open reservations 的 `SUM(requested)`
* 對應 `run_id`（若可由 reservation 得知；guarded-tail 失敗或無 run row 時為 `null`）

已實作的唯讀投影：

* [`lib/matches/quota-dashboard.server.ts`](../../lib/matches/quota-dashboard.server.ts)
  — `getQuotaDashboard()` 只發 SELECT，回傳 `abandonedHolds`、open
  reservations、live lease 與 `used`／`reserved`／`externalUpper`／可用量。
* [`lib/matches/alert-rules.ts`](../../lib/matches/alert-rules.ts) — 無 live lease
  且 `reserved > 0` 持續超過一個排程週期即告警（含 dedup 與 recovery）。
* [`lib/matches/diagnostics.server.ts`](../../lib/matches/diagnostics.server.ts) 與
  [`lib/matches/drift.server.ts`](../../lib/matches/drift.server.ts) — 找出
  沒有 run row 的 guarded-tail 部分寫入，並附上當日 open reservation 摘要。

最壞情況（單一失敗 run）：`1 + plan.length` 單位被鎖在當日；雙賽季計畫約 39
單位。接受此 fail-closed 結果，不以任何方式提前釋放；當日額度不足時後續 claim
回報 `quota_denied`／`quota_unknown` 並停止同步。

## 4. 未來回收的前提（1A-6d，全部不在本輪範圍）

只有以下條件全部成立才可另案評估，且不得在本輪或 runbook 恢復流程中偷跑：

1. 對每個 envelope 有可驗證的未消耗證據（例如：明確的 provider 結果、leased
   epoch 與 reservation 的對應、且非聚合總量推測）。
2. 回收必須原子且冪等，並與 ledger、reservation 狀態及 audit 記錄一致。
3. 有對應的 migration、測試與人類授權，不得以一次性 SQL 或維運腳本進行。
4. 承認攔截到的洩漏量不足以安全回收時，維持現行策略：等到 UTC 換日。

## 5. 禁止事項

* 不得以一次性腳本、SQL、dashboard 操作或維運工具修改／刪除
  `quota_reservations` 以提前釋放額度。
* 不得在讀取 dashboard、diagnostics 或 alert 時順便清理、退款或更新列。
* 不得把舊日 `reserved` 歸零、轉移或補記到新日。
* 不得用 provider 總量差額批次釋放。
* 不得自動刪除或改寫尚未安全處理的 `matches-ingest-run:<runId>` digest
  binding（§2.1）。
* 不得把本文件當成已獲授權的刪除計畫。

## 6. 關聯測試與文件

* `tests/matches/behavior/quota-dashboard.test.mjs` — DASH-01／DASH-02 以表快照
  與 SQL 觀測證明 dashboard 只發 SELECT、不修改帳或釋放 reservation，且不洩漏
  owner token／digest。
* `tests/matches/behavior/alert-rules.test.mjs` — ALERT-04 驗證
  `reserved > 0` 無 live lease 的持續門檻、去重與恢復；ALERT-05 驗證 80% 用量
  與 ledger 完整性告警。
* `tests/matches/behavior/drift-detection.test.mjs`、
  `tests/matches/behavior/run-diagnostics.test.mjs` — D-B 盲點、正常 partial
  反例與安全診斷輸出。
* `tests/matches/behavior/payload-digest.test.mjs` — 未完成 run 的 digest
  binding 保留、同 digest 收斂與異 digest conflict；
  `tests/matches/behavior/migration-payload-digest.test.mjs` 與
  `tests/matches/acceptance/miniflare-d1-acceptance.test.mjs` A16 — 官方
  migration 0006→0007 升級保留既有資料、歷史 `payload_digest = NULL` 及
  ledger／trigger。
* Migration 0007 部署順序、回滾限制與 production readiness 區分見
  [`matches-quota-runbook.md`](./matches-quota-runbook.md) §9。
* 設計：[`matches-quota-governance-design.md`](./matches-quota-governance-design.md)
  §7.4（no automatic recycling）／§9.4。
* 手冊：[`matches-quota-runbook.md`](./matches-quota-runbook.md) §5（異常
  reservation）、§5.1（binding 保留）、§6（告警條件）、§7（禁止事項）。

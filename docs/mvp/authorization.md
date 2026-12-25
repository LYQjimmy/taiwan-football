# 台灣足球人｜來源授權及零新增費用

新增服務費用上限 **NT$0**。未驗證既有帳戶、付款模式、共同使用量、合約或來源用途時不可送出請求。下列是公開文件與本分支部署規則，未取得任何實際帳戶授權證明。

| 對象 | 目前允許 | 放行前應核對 |
| --- | --- | --- |
| [API-Football](https://www.api-football.com/pricing) | 關閉。優先評估唯一有每日 claim 的供應商 | 公開免費方案列出每日 100 次、賽季有限。需確認實際帳戶、UTC 重置、硬停與無自動收費、賽季、展示、快取、再發布及到期日。INT-02 僅以 100 作為防誤設上限，仍須提供已核實的設定。 |
| [football-data.org](https://www.football-data.org/pricing) | MVP 排程強制移除第二把 key | 公開免費方案每分鐘 10 次。既有實作為速率限制，沒有同等日額度保留。另行審核使用條款及治理前停用。 |
| 賽事圖、隊徽、來源頭像 | 不從外站載入 | 另需素材展示與轉載權。MVP 用賽事縮寫和隊名首字。 |
| [Meta / Instagram](https://developers.facebook.com/docs/instagram-platform/) 與 433 | 禁止擷取。只可獨立放行符合既有證據及授權的 433 讀取 | 須取得平台權限、內容方授權、保存期限、撤回和 AI 處理依據。既有 Sidecar 協定綁定雙來源。REL-01 單來源私有接線預設關閉，詳見[放行清單](rel-01.md)。 |
| Romano / fabriziorom | **禁止** | 不得建立真實 grant、抓取、加工、刊登或用於混合證據。沒有開關能放寬這項規則。 |
| [Gemini](https://ai.google.dev/gemini-api/docs/pricing) | 禁止呼叫，含探測 | 確認模型可用、資料用途與地區、免費硬停、模型授權及獨立額度控制後另案審議。 |
| Sites、[Workers](https://developers.cloudflare.com/workers/platform/pricing/)、[D1](https://developers.cloudflare.com/d1/platform/pricing/) | 僅本機 | 確認實際帳戶無增額計費、Images、Logs、儲存、既有用量及私有存取成本。未驗證前不部署。 |

## API-Football 帳戶類型核查

**目前唯一候選是 [API-Football 官方直接申請](https://dashboard.api-football.com/) 的 Free 帳戶。尚未查驗實際帳戶。** 依 [官方條款的訂閱與超額規則](https://www.api-football.com/terms) 和 [直接方案費率](https://www.api-football.com/pricing) 區分如下。

| 核查項目 | 官方直接申請 Free | RapidAPI |
| --- | --- | --- |
| 日額與重置 | 公開標示 100 次／日，賽季有限。每日 UTC 00:00（台灣 08:00）重置。 | 額度依平台訂閱，日界從訂閱當時起算每 24 小時。不可套用官方直申日界。 |
| 計費 | 官方說明額度用完停止處理，不收超額費。須另查實際方案、共用量及是否有付費附加項。 | 依訂閱可能按月續費及超額計費。即使標示免費，也排除於本版。 |
| 驗收 | 核對申請入口、直連 v3.football.api-sports.io、x-apisports-key 標頭名稱、Free、當季、日額及硬停。 | 平台代理端點、X-RapidAPI-Key 或 RapidAPI 訂單一律拒絕，不進行試呼叫。 |

核准人只在受控介面查核，保存遮蔽後的方案、核對日期、額度、審批人及到期日，不記錄金鑰。只在核對通過後設定 P3。任何無法確認的帳戶、付費、促銷或混用方案均停用。API 存取不授予網站公開展示權，仍須獨立確認。

## 分階段控制

- P0 清空兩個讀取旗標及同步授權。Cloudflare 主站維持導讀和賽事目錄，場次 API 為 503/no-store、新聞清單為空、詳情隱藏。停機時同時隔離外部快取。Node 模組既有離線測試仍可注入本機 DB，不可把 Node 測試服務當作對外 Worker。
- P1 僅主站 `MVP_MATCHES_READ=enabled`。只供已批准公開的既有資料。P2 可獨立設定 `MVP_NEWS_READ=433`。開啟前逐項核對授權，讀取仍檢查原始觀測、grant 世代、撤權、證據與 snapshot。這兩個開關可單用或合用。Staging 為合成資料預設兩者開啟。
- P3 比賽同步仍停用。另案核准時，主站和比賽 Sidecar 必須使用相同設定。`MVP_STAGE=production`、`MVP_MATCHES_SYNC=api-football`、`MVP_MATCHES_GRANT_REF` 為可稽核的核准單號（6–80 位英數、底線或連字號）、`MVP_MATCHES_GRANT_UNTIL` 為 UTC 毫秒 ISO 字串。來源核准單必須由人核實，程式僅驗格式和期限。憑證本身不構成授權。到期或撤回時同時撤除兩端設定及 token，立即阻斷 egress。已核發且在途的請求無法召回。
- P4 新聞擷取尚未放行。`sidecar/src/mvp.ts` 僅支援另案簽核的 433 私有服務綁定，預設無排程、無授權。舊協定保留離線回歸，Cloudflare 端拒絕舊的內部 token。禁止手動啟動舊 pipeline、改回舊入口或藉恢復資料重建授權。

## 比賽同步的免費預算

1. 只在供應商確認超額會硬停且不計費時指定 `MVP_FREE_PLAN=hard-stop`。`MVP_FREE_DAILY_REQUESTS` 填經核准的免費日額，扣除其他應用及保留量後再決定本專案上限。任一資訊缺失、方案變更或帳戶可能按量收費即保持關閉。
2. `MATCHES_QUOTA_GOVERNANCE=enabled`。`MATCHES_QUOTA_LIMIT` 不可高於已驗證日額。`MATCHES_QUOTA_CAP_SCHEDULE` 為正整數，`MATCHES_QUOTA_CAP_RETRY` 與 `MATCHES_QUOTA_CAP_MANUAL` 均為 0，`MATCHES_QUOTA_SAFETY_BUFFER` 至少 1。總和不得超過 limit。沿用既有 D1 ledger、外部使用估算、lease、claim A/B、結算與 50 次子請求保護。可選 /status 在 claim 前，只有授權和預算檢查通過才會進入。claim 拒絕不得抓目錄或賽程，不得借用備援服務。
3. `MVP_INTERVAL_HOURS` 僅接受 6、12、24，按 UTC 第 17 分鐘及整除小時篩選，每日最多 4、2、1 個合格時段。它只過濾傳入事件，不建立 Cron，也不保證事件只投遞一次。真正的次數限制由 D1 保留量及供應商硬停共同承擔。兩份部署設定均為空 Cron。
4. 離線測試值 80、70、60、10 分別為免費額度、limit、schedule、buffer，並非正式分配。按既有目錄無快取單季約 20 次、雙季約 39 次，兩次雙季超過範例 schedule。先選 24 小時，僅於有實測餘裕時考慮 12 或 6。遇到 429、額度不明、過期、異常保留或共用額度不足時關閉同步。保留上次完整與最近資料時間，不做補抓風暴。
5. 官方 Free 公開值為 Workers 每日 100,000 次與每次 CPU 10 ms，D1 每日讀 5,000,000 列、寫 100,000 列，[單庫 500 MB、每次 Worker 上限 1,000 次 D1 查詢](https://developers.cloudflare.com/d1/platform/limits/)。這些是共享限制。部署前確認帳戶實際餘裕。以 80% 作為人工降頻警戒，規劃用量將超出餘額就停寫、停止新聞處理、必要時隔離流量。程式未連線讀取雲端帳單，不能靠本機測試保證帳戶費用。

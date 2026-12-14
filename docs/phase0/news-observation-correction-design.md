# 新聞原文觀察、更正與撤回設計

**Phase 1B-5a 提案，尚未實作。** 基準為 [development b086891](https://github.com/LYQjimmy/taiwan-football/tree/b0868910fc3b4bbcfae93e8b0017e18ebe3de650)。依據為[盤點 D、G](news-audit.md)、[發布契約 D-03～D-05 與 TCS v1.2](../contracts/news-publication.md)及 [1B-4 併發驗收](../news-p1b4-concurrency.md)。以下欄位名、SQL、內部協定和測試均待評審。**0006 未授權，沒有建立 migration。**

## 1. 從已知失敗界定兩階段

**G 仍為 FAIL。** 先前的本機重現固定來源、貼文 ID 與發布時間。A 切到 B 回 200，已有兩份內容。再送 A 回 400，指標留在 B。[原文寫入](../../lib/raw-posts.server.ts)只對當前 hash 短路，再插 A 會碰到相同 revision ID 及貼文內 hash 唯一鍵。單改成忽略插入仍有風險。[任務選取與抽取](../../lib/news/pipeline.server.ts)會找到 A 的舊成功 run 和舊主張，單靠現版 ID、hash 與可用性也無法分辨兩次 A。

| 階段 | 必須交付 | 停止條件 |
|---|---|---|
| **1B-5b · G** | 持久化觀察、按完整 hash 復用內容、取得前的排序保護、切版即停用舊證據、重新排程與抽取、雙路世代加觀察檢查、讀取閘門與新引用來源識別 | A→B→A 能走到第三次觀察及獨立審核。沒有通過新版發布流程時，舊文章持續隱藏。不得因 5c 未完成保留失效公開內容 |
| **1B-5c · D** | 更正與撤回原因、跨事件影響查找、剩餘證據重算、換版與重新發布、來源撤權、刪除及快取清理 | 須先具備 5b 的觀察檢查。任何支援、授權或清除範圍不明時停止公開，保留待辦，禁止自動復活 |

### 四種身分

| 身分 | 唯一範圍與生命週期 | 可復用的部分 |
|---|---|---|
| Content Hash | 貼文身分沿用 [0000](../../drizzle/0000_lush_power_pack.sql) 的 `(source, source_post_id)`。依原函式對 caption、媒體類型、永久連結與標準化來源時間做 SHA-256。內容以 `(raw_post_id, content_hash)` 唯一，`revision_number` 表示內容首次落庫順序 | 只在同一貼文、完整內容相符、未禁用且仍獲准保存時復用不可變 revision。ID 前綴碰撞或欄位不符即隔離 |
| Observation Sequence | 每貼文一條持久序列。首次接收、內容改變、確認失效或獲准恢復各加一。以 `(raw_post_id, seq)` 定序，另用永不重用的 `observation_id` 識別這一次。無狀態改變的再觀察只刷新看見時間 | 同一操作重播維持同一觀察。相同內容在中間經過別的狀態後必須有新 ID 與序號。禁止依來源發布時間、抓取完成時間或 hash 排序 |
| Task Generation | 一次領取對應一個新 UUID，連同 run、pipeline、觀察及父子租約綁定。成功、失敗、釋放、到期或交接後失效 | 同一觀察重試可用原 run 與已核對的本次主張 ID，每次再領都換世代。已發布版本無需活租約 |
| Article Revision | 一事件一文章，`(article_id, revision_number)` 唯一。通過閘門才遞增，連到同文前版，首次發布時間保留 | 完全等價重播不增版。文字、公開事實、主來源、實際證據或其觀察改變須增版。歷史可否保存另受授權限制 |

假設第一版已發布，B 被拒，第三次 A 仍有足夠證據。下表為**預期**，字母代表合成內容。

| 操作 | 內容列 / 觀察 | 任務 | 對外結果 |
|---|---|---|---|
| 收到 A 並核准 | rA / o1，seq 1 | runA、g1、主張 a1 | 文章 R1，U={a1} |
| 再送同一 A | rA / o1 | 不另建成功任務 | R1 不變 |
| 改成 B | rB / o2，seq 2 | runB、g2，拒收或零主張 | 切版即隱藏 R1，沒有新文章版 |
| 恢復為 A | rA / o3，seq 3 | runA 重新綁定 o3、g3，另抽 a3 | 重審前仍隱藏。5c 核准後才可建立 R2，U={a3}，前版 R1 |
| o1 的結果晚到 | 維持兩份內容、三次觀察 | 即使帶有相同 rA 與 hash 也拒收 | 不動 R2、U、快照或任務 |

## 2. 1B-5b 的最小增量 Schema 候選

保留 [0001 的唯一鍵與外鍵](../../drizzle/0001_news_system_v1.sql) 和 [0004 快照欄位](../../drizzle/0004_news_public_snapshot.sql)。不刪除 `processing_runs(revision_id,pipeline_version)` 唯一索引，不將序號塞入 pipeline 名稱。0005 與 Matches Ledger 完全不涉及。

| 候選儲存 | 約束與用途 |
|---|---|
| 新表 `raw_post_observations` | `observation_id TEXT PRIMARY KEY NOT NULL`，`raw_post_id TEXT NOT NULL`、`revision_id TEXT NOT NULL` 各自外鍵，`seq INTEGER NOT NULL CHECK(seq>0)`，`operation_id TEXT NOT NULL`，`kind TEXT NOT NULL`，`observed_at TEXT NOT NULL`。唯一 `(raw_post_id,seq)` 與 `(raw_post_id,operation_id)`。kind 限 baseline、content、unavailable、withdrawn、revoked、restored。失效事件指向最後已知內容，無內容可核對時隔離，不造假版本 |
| `raw_posts` | 新增 nullable `current_observation_id` 外鍵及 `last_fetch_id TEXT`。序號只存在觀察列，由指標取得。重播同輪未變更的觀察也能判重。指標為 NULL 時禁止處理及公開 |
| `processing_runs` | 新增 nullable `input_observation_id` 外鍵，指出當前工作所屬觀察。沿用既有 run ID 作每份內容和 pipeline 的可重新領取紀錄 |
| `source_assertions` | 新增 nullable `observation_id` 外鍵，索引 `(observation_id,assertion_status)`。一次觀察的抽取比對限該觀察。不同觀察一律新 assertion ID，不重新啟用舊列 |
| `assertion_status_history` | 新增 nullable `cause_observation_id` 外鍵，記錄觸發該次狀態改變的觀察。舊主張所屬觀察由主張列取得，不能從後來已重新綁定的 run 反推。無權留存時一併清除 |

這些是候選欄位，舊表新增欄位預設 NULL。原文先以 NULL 指標落庫，再插內容、觀察、回填指標，全部同批。分別存在的外鍵不足以證明同一貼文，寫入和讀取都須聯結驗證 `p.raw_post_id=o.raw_post_id=v.raw_post_id`、`p.current_revision_id=o.revision_id=v.revision_id`、hash 及來源相等。完整刪除時先斷開指標再依外鍵順序清理。若日後獲准重新建立已刪貼文，即使確定性 raw ID 與序號重現，舊的隨機觀察 ID 與 generation 也不得再次有效。

### R-02　來源級 fetch_id 與游標提交

[站內同步](../../lib/news/sync.server.ts)和 [sidecar prepare](../../lib/news/sidecar.server.ts) 都會先寫貼文、再更新 [source_health](../../lib/news/source-health.server.ts)。逐帖的 `last_fetch_id` 無法檢出重送時新增或拿掉一帖，也無法保護空集合與游標。以下沿用候選欄位及既有租約，分開定義來源操作、貼文提交與任務領取。

**一輪操作的身分**

1. 抓取前取得來源租約，伺服器產生不可重用的 `fetch_id`。固定協定版、來源、路徑、父租約身分（如適用）、有效期、抓取模式與頁數上限，以及起點 C0＝來源健康列是否存在、原水位 ID／時間、`next_cursor`、`possible_gap`。用資料庫值核對起點，保留 NULL 語意。站內與 sidecar 不得互借 ID。
2. v2 prepare 須帶回原 ID 和完整來源結果。每頁提供請求游標、回傳游標、是否結尾、成功或錯誤類別、該頁貼文身分及內容。另含來源級 success、error_class、possible_gap、建議結束游標與水位。伺服器核對首頁與續頁路徑、分頁順序、缺頁、重複游標、終止原因與欄位一致性，自行推導可提交的終點 C1。無法證明連續時不得推進。現行 [Worker](../../sidecar/src/index.ts) 的扁平 posts 和單一 next_cursor 不足以證明此點。
3. 逐帖依原文規則重算完整 hash，保留來源、外部 ID、所在頁與頁內順序。完全相同的重複項只落庫一次，但摘要保留各頁原始項數與出現位置。同 ID 異內容整個來源拒收。用固定欄序、型別、UTC、明確 NULL 與 UTF-8 JSON 編碼上述起點、每頁清單、去重後集合、結果及終點，伺服器計算 SHA-256。空集合也須綁定。禁止以客戶端摘要、末筆 ID 或項數替代。來源間按名稱固定順序，跨來源請求也綁定完整來源名單與各摘要。
4. **先固定，再寫入。** 沿用 `pipeline_leases.owner_token` 的伺服器端 JSON，來源列依序由「已取得」轉「已固定摘要」再到「已結算」。在第一筆原文或健康寫入前，用一個 batch 驗全部請求成員、父子租約、C0 和授權，條件固定各來源摘要與整份請求摘要。兩個首送交錯時只容許一份內容勝出。只存摘要、識別、階段及必要計數，不存原文或明文游標。不可改寫既有父租約 token。下方 SQL 的 `:fetch_owner` 是含已固定摘要的完整預期值，每批都驗該值、期限與 C0。

**來源租約的邊界。** 站內在抓取前取得，sidecar 由 state 先取得。兩路共用同一把來源鎖，依固定來源順序領取，未取得者不得抓取或落庫。每帖以 `(raw_post_id, fetch_id)` 判重，切版時 operation_id 使用該 fetch_id。未改內容的新輪只單調刷新看見時間和 last_fetch_id。停用、撤回或撤權須同批使舊來源租約失效，禁止在途回應於事後重讀現版並重新開放。正常結束時按 owner 條件釋放，逾期一律再抓取，禁止換 ID 包裝舊回應。來源若提供過時副本又沒有可信修訂順序，仍須重審。

**提交及重播規則**

| 當前階段與輸入 | 可做的事 | 不得發生的副作用 |
|---|---|---|
| 相同 ID 但來源、貼文、分頁、起迄游標、水位或成功狀態有異 | 首次格式錯誤回 400，已固定後合法格式但摘要不符回 409。檢查全請求後才可續寫 | 不得套用交集、追加項目、改游標、刷新租期、累加失敗或領新任務 |
| 摘要相同，部分貼文已提交 | 僅限原有效租約。逐項確認 `last_fetch_id`、當前 hash、觀察指標及可用性。已切版者另核對 operation ID 和新觀察。完全吻合者跳過，只補未提交項。原文與完成記號須同批 | 已提交的停用立即有效。不得倒回、重寫 last_seen_at、再增序號或以新基準覆蓋衝突 |
| 全部項目已持久化 | 同批驗整份清單的完成記號、觀察、租約及 C0，更新健康列與 C1，並將租約標為已結算。成功空頁也須驗終止證明 | 漏一項、守衛不符或結算失敗均維持原進度。不得用交易外計數推定成功 |
| 結算回應遺失或雙來源僅一方完成 | 保留各來源已結算收據至本輪結束或到期。相同請求核對已結算方的 C1 並跳過，未完成方仍驗 C0。兩者可獨立成功或失敗 | 不重算成功時間、健康計數或已完成的文章。整輪重送不得重領另一個 task |
| owner 交接、租約到期、撤權或收據已清 | 舊請求一律拒絕。新 owner 讀取最後已提交進度，重新抓取並使用新 ID。同內容按現版去重 | 不接受換 ID 包裝舊結果、不回滾已提交貼文、不推定失敗來源已完成 |

**推進條件。** 來源抓取成功與 AI 發布分開結算。整段連續、無壞列且每項均已提交才可保存下一個已驗證的續頁位置。達頁數上限但有合法續頁時保留原已確認水位，記下一頁與 gap=1。只有確認銜接原水位或完整走到結尾且沒有其他缺口，才可單調更新水位並清除已完成的游標及 gap。首次空集合不得捏造水位。若既有續頁與新首頁之間的缺口無法由單一游標表示，保留最後安全進度及 gap，另輪重新核實，禁止跳段。網路錯誤、次頁失敗、失效或循環游標、截斷、壞列均保留舊游標與水位。已驗證的局部貼文可保留，失敗健康紀錄與 gap=1 只結算一次。重新取得不同頁面須另開新輪。

**領取邊界。** 全部來源各自結算後，才允許一次 prepare 領取。將整輪摘要與「已領取／無任務」標記和 1B-4 的 claim 同批提交，將標記放在本輪來源租約的收據中。並行第二次領取必須失敗。領取後回應遺失可直接回 409，讓原任務依既有到期回收規則換世代，不能重新發出不同任務。站內也只進入一次本輪排程，後續處理仍逐任務檢查。收據只提供租期內續作，無須新增永久 fetch 表。若既有容量無法在批內核對完整清單，縮小單輪上限或停止推進，持久續傳另審。

### 原子切版 SQL 草案

以下示範「已有貼文，接受一次內容變更」的核心順序。這是提案，**未執行**。`:名稱` 代表日後轉為綁定參數的值。`:fetch_owner` 須由服務端核對已固定的完整收據，另驗成員、清單摘要和 C0，不接受客戶端指定 owner。預讀取得舊指標、seq、hash、停用值、上次 fetch 及影響集合。新內容才分配新 revision ID 和下一個內容序號，回到 A 時直接解析為原 rA。所有敘述與下述影響處理必須放進同一個 [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)，沿用 1B-4 的條件失敗即觸發 NOT NULL 錯誤。不得以交易外 affected rows 代替回滾。

```sql
-- 1. 呼叫端另加 sidecar 父租約、權限及受影響事件和文章版本的批內 guard。
-- 本例只允許目前可用的原文改版，不處理恢復。
INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at)
SELECT NULL,'','','' WHERE NOT EXISTS (
  SELECT 1 FROM raw_posts p
  JOIN raw_post_observations o ON o.observation_id=p.current_observation_id
  JOIN raw_post_revisions v ON v.revision_id=o.revision_id
  JOIN pipeline_leases l ON l.lease_name='news-fetch:'||p.source
  WHERE p.raw_post_id=:post AND p.source=:source AND p.source_post_id=:external_id
    AND o.raw_post_id=p.raw_post_id AND v.raw_post_id=p.raw_post_id
    AND o.observation_id=:old_obs AND o.seq=:old_seq
    AND o.kind IN ('baseline','content','restored')
    AND p.current_revision_id=:old_rev AND v.revision_id=:old_rev
    AND p.content_hash=:old_hash AND v.content_hash=:old_hash AND :hash<>:old_hash
    AND p.unavailable_at IS :old_unavailable AND p.unavailable_at IS NULL
    AND v.unavailable_at IS NULL AND p.last_fetch_id IS :last_fetch
    AND p.last_fetch_id IS NOT :fetch AND l.owner_token=:fetch_owner
    AND l.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
);

-- 2. 只復用同一貼文的完整 hash，其他唯一鍵衝突仍須中止。
INSERT INTO raw_post_revisions
  (revision_id,raw_post_id,revision_number,content_hash,caption_raw,media_type,
   source_permalink,source_published_at,observed_at,unavailable_at)
SELECT :new_rev,:post,1+COALESCE(MAX(revision_number),0),:hash,:caption,:media,
       :url,:published,:now,NULL
FROM raw_post_revisions WHERE raw_post_id=:post
ON CONFLICT(raw_post_id,content_hash) DO NOTHING;

INSERT INTO raw_post_observations
  (observation_id,raw_post_id,revision_id,seq,operation_id,kind,observed_at)
SELECT :new_obs,:post,v.revision_id,:old_seq+1,:fetch,'content',:now
FROM raw_post_revisions v
WHERE v.raw_post_id=:post AND v.content_hash=:hash AND v.unavailable_at IS NULL
  AND v.caption_raw IS :caption AND v.media_type=:media
  AND v.source_permalink=:url AND v.source_published_at=:published;

-- 3. 先依舊 U 找到已採用這次觀察的所有現版，不能依新分析找。
UPDATE news_articles SET article_status='superseded', updated_at=:now
WHERE article_status='published' AND EXISTS (
  SELECT 1 FROM article_revisions r
  JOIN article_evidence ae ON ae.article_revision_id=r.article_revision_id
  JOIN source_assertions s ON s.assertion_id=ae.assertion_id
  WHERE r.article_id=news_articles.article_id
    AND r.revision_number=news_articles.current_revision_number
    AND s.raw_post_id=:post AND s.observation_id=:old_obs
);
-- 此 UPDATE 只涵蓋舊 U。另須同批封鎖舊觀察尚在 pending_revision 的受影響文章，
-- 保留未解爭議，執行下文的歷史、狀態及任務隔離敘述。

UPDATE raw_posts
SET current_observation_id=:new_obs,
    current_revision_id=(SELECT revision_id FROM raw_post_observations
                         WHERE observation_id=:new_obs AND raw_post_id=:post),
    content_hash=:hash, caption_raw=:caption, media_type=:media,
    source_permalink=:url, source_published_at=:published, processed=0,
    last_fetch_id=:fetch, last_seen_at=MAX(last_seen_at,:now)
WHERE raw_post_id=:post AND current_observation_id=:old_obs
  AND current_revision_id=:old_rev AND content_hash=:old_hash
  AND unavailable_at IS :old_unavailable AND last_fetch_id IS :last_fetch;

-- 4. 零列、錯鏈或過期都不能提交。
INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at)
SELECT NULL,'','','' WHERE NOT EXISTS (
  SELECT 1 FROM raw_posts p
  JOIN raw_post_observations o ON o.observation_id=p.current_observation_id
  JOIN raw_post_revisions v ON v.revision_id=o.revision_id
  JOIN pipeline_leases l ON l.lease_name='news-fetch:'||p.source
  WHERE p.raw_post_id=:post AND p.current_observation_id=:new_obs
    AND o.raw_post_id=:post AND o.seq=:old_seq+1 AND o.operation_id=:fetch
    AND v.raw_post_id=:post AND v.revision_id=p.current_revision_id
    AND v.content_hash=:hash AND p.content_hash=:hash AND p.processed=0
    AND p.unavailable_at IS NULL AND v.unavailable_at IS NULL
    AND l.owner_token=:fetch_owner AND l.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
);
```

**第 3 步不可省略的同批工作**

- 在第一個 guard 讀出並比對舊觀察連到的全部事件、現版指標、實際引用、反證和待修訂關係。由舊主張與 article_evidence 反查，涵蓋同帖多事件，不依賴新模型輸出。若集合在預讀後改變，整批重算。失效由受權的原文操作執行，不借用過期分析任務。
- 先依 R-01 在事件層保留未解反證及人工限制，封鎖受舊材料影響的文章，再寫 assertion_status_history，再將屬於舊觀察的 active／needs_review 主張改為 superseded，正式撤回改為 retracted。已失效列不倒退。依第 3 節停用受影響現版，保留舊證據關係供獲准追溯。使舊觀察的子租約失效，只比對該舊觀察所屬 run。舊 processing 記作 failed 並記固定失效原因，已完成紀錄不在切版時改寫。任何中途錯誤連同新內容及觀察一起回滾。
- 末段另驗歷史筆數、舊證據不再有效、受影響現版不可見、來源與父租約仍有效。若影響面需分批，先以觀察或授權閘門封住全部相關讀取與工作，再據持久清單逐批清理。無法先建立完整閘門時暫停該來源發布，不拆成可能外露的批次。
- 同內容刷新使用相同的舊觀察、hash、可用性、fetch 及授權比對，改驗 hash 相等，只更新 last_fetch_id 和 last_seen_at，不清除 `unavailable_at` 或重設 processed。停用及核准恢復是另外的切換，內容可不變，仍須精確比對原停用時間含 NULL，序號遞增並保留 1B-4 R-01 的防護。衝突回 409 或內部等價錯誤，禁止改用最新序號盲試舊輸入。

### 任務、主張及雙路協定

- **重新領取。** [pendingRows、claimProcessingRun](../../lib/news/pipeline.server.ts) 必須把舊 `input_observation_id` 與現觀察不同視為新工作，即使同 rA 的 run 已 succeeded、failed 或 needs_review。先確認該貼文現觀察可處理，舊子租約已失效且舊 run 綁定未變。原子改綁 o3、更新輸入與版本資訊、清除上次計數／退避／錯誤／完成時間並換 generation。相同觀察仍按原退避與終態規則。run 是可變的執行紀錄，稽核看觀察、主張歷史和文章版。若須逐次保存完整用量與模型輸出，另審保存依據與儲存方案。
- **提交。** 在 [taskGuards、stageFence、versionGuard](../../lib/news/write-fence.server.ts) 加入觀察 ID 及 seq，比對領取收據、run、貼文頭、修訂及所有關聯證據的觀察。保留父子租約、資料庫時間、owner、generation、processing、pipeline、hash、可用性、事件及文章預期版本檢查。涵蓋抽取、證據預備、零主張、拒收、待審、錯誤、重試、processed 與發布。失敗處理也要驗，不得用失效任務寫回失敗。重試只對同觀察做不可變內容映射，禁止只用 revision_id 載入歷史主張或按位置猜 ID。
- **協定候選。** [站內接收](../../lib/news/sidecar.server.ts)與 [Worker](../../sidecar/src/index.ts) 協調啟用 v2。state 回協定版與逐來源 fetch ID，prepare 逐來源送回 R-02 規定的完整操作和分頁資訊。每個 task 的 `run_id, revision_id, content_hash, observation_id, observation_seq, generation` 與外層 lease_token 綁定。evidence、results（含 probe 失敗及模型錯誤）原樣送回，服務端重讀核對，禁止用現值補缺。缺欄位或型別錯誤回 400，版本不相容或過期回 409，認證仍沿用 401／403。未知版本在外送前停止。不得輸出租約、憑證或原文到診斷紀錄。
- **發布。** 首批保留反證、待審和材料變更阻擋。末批原子安裝事件公開事實、文章指標、版本、U、逐項引用、快照、run 終態及 processed。新快照另定 v2，在每項 [citationOrigin](../../lib/news/public-snapshot.ts) 加觀察 ID、seq，同步更新編碼、SQL 閘門、歷史查核和[公開驗證](../../lib/news/public.server.ts)。舊 v1 與 NULL 維持原樣，禁止把現行序號填進舊快照。內部歷史報價與協議仍須查有效證據，不能藉換版清掉有效反證或把未採用事實帶到公開 DTO。

### R-01　待修訂、待審與反證的生命週期

[現行 PENDING_ARTICLE](../../lib/news/publication.ts) 只比對事件及 `pending_revision` 角色。[發布批次](../../lib/news/pipeline.server.ts) 以 held.revision_id 辨認可完成的修訂，回到 A 時會重遇相同 revision。現行 `PUBLIC_EVENT` 另看事件審核、合併、官宣限制、needs_review 主張與 contradicting 角色。**不可把這兩個查詢統一改成只查當前 active 主張。** 材料變更的工作可以失效，已確認的爭議與人工決定有獨立的解除條件。

| 類別 | 建立與維持 | 退出或取代 |
|---|---|---|
| 有效待修訂 | 新材料動搖現版時，首批寫入 pending_revision 並阻擋舊版。按事件、assertion ID、貼文、觀察 ID／seq、revision、hash 綁定。仍為當前可用、同源、獲授權的 active 主張才是可處理的修訂 | 只有核對該觀察及預期現版的新領取者，可在成功安裝替代版的同一批次處置其負責的主張。撰稿失敗、租約到期、generation 交接均不解除 |
| 歷史待修訂 | 已證明換觀察或失效，且只有材料修訂原因。先持久封鎖受影響文章，即使這項新材料尚未進入舊 U 也要封鎖。保留允許的歷史關係與原因 | 同批記錄失效並將主張轉到適當終態。舊角色不再計入有效待修訂，也不轉為支持。5c 可用其他有效觀察建立合法更正版，舊文章仍不可見 |
| 人工待審或真實反證 | 事件 review_state 保持 needs_review，保留反證角色與雙方依據。主張被更正、撤回、清除或換觀察前，先把未解阻擋持久保留在事件層。單純輸入待審且未影響事件者只隔離該輸入 | 僅依 [D-02 裁決契約](../contracts/news-publication.md) 驗證管理員權限、決定範圍與採排證據，逐項記錄理由及狀態歷史。keep、新觀察、到期、刪除或失去反證列都不是裁決 |
| 已裁決或原因不明 | 原拒絕、限制及撤稿決定持續有效。人工核准僅及於核定的事件、事實與證據。新觀察不得繼承核准。舊列缺綁定、孤兒、混有爭議或狀態不一致皆封鎖 | 有權裁決明確取代原決定後重算，再過發布閘門。人工核准不得寫成 auto_approved。缺可驗證的裁決儲存或安全解除途徑時保持待審 |

**讀寫共用判斷，先判定原因再處理歷史列。** 5b 沿用 event_sources、assertion_status_history、事件 review_state 和文章狀態，配合候選 observation_id 與 cause_observation_id。失效交易須記錄原阻擋、失效原因與後繼觀察，讓 5c 能區分已證明退役的材料修訂和未解爭議。若兩者並存，人工限制及反證優先。

1. **事件閘門。** 保留 PUBLIC_EVENT 的合併、審核、官宣與真實反證限制。先檢查事件層否決、未解人工待審和未解反證，再判主張能否進入 E。失效反證不可用於發布，也不因失效自動解除爭議。只有已核對裁決涵蓋的舊爭議可停止阻擋。若既有結構無法區分人工裁決與一般失效，維持封鎖並另案評審，禁止用 superseded 推論爭議已解。
2. **修訂閘門。** 對每筆 pending_revision 做完整關聯檢查，分類為有效、已證明退役或不明。須能找出缺失的關聯，不能因內連接漏列就視為已退役。對既有歷史列，須先核對狀態歷史、舊觀察與後繼觀察、事件及文章封鎖，再作可重播的退役處理。無法證明只屬材料修訂則轉待審。有效或不明任一存在時，[公開讀取](../../lib/news/public.server.ts) 一律隱藏。全部退役也只代表可進入更正審核，不得直接重開舊版。
3. **提交例外。** 寫入端先通過事件閘門，再以完整身分比對本次要處理的待修訂集合。有效但不在此次處置範圍的任何一筆仍阻擋。新舊觀察即使共用 rA 也不得互相完成。只有納入新 U 且驗證通過的主張可轉為支持，其他項目須有明確退役或裁決依據，否則保持阻擋。禁止按 revision_id 整批改角色。首批與末批版本比對都含角色、主張狀態、觀察、事件審核、裁決與文章指標。發生變動即拒絕，失敗保留先前阻擋。
4. **換版界線。** 5b 須在切換舊觀察前找出尚未完成的材料修訂所影響的文章，將它們與舊 U 受影響者一起設為不可公開。5c 才能在所有解除條件成立時，原子安裝新版本、重算 U 及公開事實並完成處置。若舊文已封鎖、替代版安裝失敗，仍回隱藏結果。

## 3. 1B-5c 的更正與撤回

### 以觀察為單位的狀態轉移

下列為業務語意。沿用既有欄位容許值，避免新增未受支援的 run 或 assertion 狀態。`processed` 只描述現觀察的工作進度，不能授權公開。每次正式操作要有可驗證來源、權限、穩定操作 ID 及預期觀察。舊操作重送不產生第二次失效或換版。

| 輸入與前提 | 觀察、處理及證據 | 公開處置 |
|---|---|---|
| 首次可用或有效改文 | 新觀察、processed=0，先失效舊證據再抽取。新主張先按本事件核實 | 沒有合格版本不公開。僅無關、過期輸入不改仍有效的文章 |
| 改文成廣告、規則排除或模型拒收 | 確認拒收可沿用 succeeded 且 processed=1，當次無可用主張。即使未進入抽取，舊主張已在切版失效 | 重新檢查所有受影響現版，禁止保留「上次成功」 |
| 零主張、語意不明、模型失敗 | 無有效主張的 keep 或需裁決者進 needs_review。暫時錯誤 retryable、processed=0，重試不延用舊證據。既有文章收到相容獨立來源時，單純模型捏造不能製造反證 | 舊依據已失效則維持隱藏。相容且舊依據仍完整則維持原版 |
| 同證據文字訂正或正式更正 | 原文未改不推進觀察。文字、每項事實及否定重新核實。原文改動走新觀察。實質矛盾、終態回退或裁決不明進待審 | 證據 ID 相同仍可因合法文字更正而增版。無支援訂正不得發布。若已證明現版錯誤，先隱藏再審 |
| 缺一頁、限流、逾時、5xx | 記 source_health 缺口及有限重試。不能從缺席推論失效，不推進貼文觀察 | 有效授權和舊證據未變時維持現狀，不清資料 |
| 明確暫不可用 | 記 unavailable 觀察、停用時間、processed=0，封鎖處理及舊引用。與正式撤回分開 | 立即隱藏受影響現版。重新確認可用及授權後另建 restored 觀察再審 |
| 正式撤回、證實刪文 | 記 withdrawn，舊主張 retracted，取消相關任務。一般重新抓到相同內容不能自行解除 | 立即阻擋，依剩餘支持決定是否另版。刪文訊號與要求清除本地資料分開判定 |
| 存取權失效、再利用權撤回 | 存取失效停止抓取及外送，不能推定平台刪文。再利用權撤回先關閉授權範圍、使在途操作失效，再記 revoked。授權不明視為未獲准 | 逐用途判斷。缺公開權即停用相關文章，缺保存權啟動清除。重新授權不復活舊版 |
| 核准資料刪除或期滿 | 先禁止讀、寫、外送與重新匯入，再依核准範圍執行可重試清除。不要求保留違反刪除義務的觀察 | 舊 URL、來源篩選、受控快取均不可洩漏。未確認清除完成不能報告已刪除 |

**授權邊界。** 以來源或更細的核准範圍判斷取得、送模型、公開改寫、保存及刪除。驗證期限和授權版本，提交時再驗一次。大範圍撤權要先有所有讀寫路徑共用、能持久關閉且可在交易內核對的授權狀態，不能等待逐篇掃完。現有 source_health、API 成功或永久連結都不構成授權。若沒有批准的權限登錄、刪除工作紀錄或恢復裁決機制，5c 必須另案提案，正式來源繼續關閉。0006 的觀察表本身無法履行這些責任。

### 重算現版 U

1. 以事件關聯、文章版本的實際引用及現版事實反查受影響集合。即使該帖最新一次沒有任何 event_candidates 也必須執行。撤掉未採用、未影響公開事實的普通候選，不改仍有效的 U。若涉及矛盾、人工待審或內部狀態的依據則另核對，消失的反證不自動解鎖。
2. **先隱藏，後重算。** U 中任一引用失效，當前文章先設 superseded 或等效阻擋，現版指標仍指最後版本供追溯。讀取逐項要求現觀察、同源、同事件、現行 revision/hash、可用、授權、支持角色及既有發布閘門。在篩選、排序、分頁前排除整篇，禁止只刪掉來源欄或查找上一個 published 版。
3. 對同一事件重新建立有效支持集合 E。逐項驗主體、交易方向、進度、結果、報價、協議、確定程度、標題及摘要。由可支持的事實重建候選文字和 U′，要求非空、去重、為 E 的子集，與 article_evidence 的 ID 集合完全相等，每項 supported_claim 與 v2 證據可回查。空白、越界、跨事件、撤回、無法核實或真實矛盾均不放行。禁止只計來源數、直接沿用舊摘要或把未引用來源補成主來源。
4. 單源失去支持，維持隱藏。多源撤一而其餘足以支持，重新產生版本，只列 U′ 的來源與連結，主來源必在其中。缺少必要事實維持隱藏。若要降級或改寫成另一項可證實的事實，另行更正審核。涉及受限裁決須有授權管理員與完整稽核，無可用裁決流程則待審。
5. 以事件 ID、失效時現版 ID、原因操作 ID 和候選觀察集合固定重算工作。即使剩餘來源沒有新的貼文，也要能從被阻擋的現版及失效紀錄找回工作。重新領取須有獨立世代、租約、有效的剩餘證據與預期版本，禁止冒用已撤回貼文的 run。若需跨批清除，先保存獲准的待辦。沒有可持久重建的工作識別前，保持隱藏並列為 5c 阻塞。
6. 只有核准的更正或重發流程可由 superseded 切回 published。比較現版與新提案的文字、公開欄位、逐項證據、主來源、觀察及審核決定。等價重送與純展示排序不增版。變更或撤稿後重發須建立新版本，保留首次發布時間，另記本版發布時間。提交前再核對現版、授權、反證及所有引用的觀察，失配整批拒絕。失敗不恢復受阻舊文。

### 保存、清除及快取

- 若仍准保存，維持不可變舊版和審核鏈，只准受控追溯。不得公開歷史查詢。若必須刪除，先根據貼文、主張、事件與所有歷史引用列出衍生資料，**在移除關聯前**取得清除範圍。逐來源以書面核准範圍和期限處理，本文不假設任何保存天數。
- 檢查 [purgeMetaPlatformPost](../../lib/raw-posts.server.ts) 涵蓋的關聯以外，還須處理文章標題、摘要、正文、used IDs、supported_claim、完整快照及來源 URL、事件命題和衍生欄位、合併歷史 prior_state_json、主張摘錄及 normalized_json、觀察、run、子租約、原文與各修訂、索引、佇列、診斷／外送副本及備份回復流程。混合來源若不能可靠分離，移除受影響整版，不原地改寫為貌似乾淨的舊快照。保留其他有權且獨立的證據供重建。
- 依外鍵先解除引用，處理文章和前版指標、事件關聯與歷史，再刪主張、任務、觀察及內容。僅在允許時留不含原文的刪除稽核或版號占位，不能保存時清除整條受影響鏈並阻擋舊 ID 重用。不得留下可反查個資的 hash、連結或未核准備份。清除失敗保持封鎖，按操作 ID 冪等重試，核對零殘留及外部處理回執後才能結案。
- 列表、詳情、頁面、metadata 和錯誤回應延續 no-store。清理已存在的受控瀏覽器／伺服器／共享快取，包括不同查詢、分頁、舊 URL 和 stale 回應。封鎖後不得回 304 或在資料庫失敗時供應舊內容。無法控制的第三方快取及外部刪除回執另列未驗，不推定同步清除。

## 4. 初始化、相容與回滾

**R-03 發布界線。5b 可獨立合併至 development，不可單獨部署。** 合併只供程式整合與隔離測試，不授權套用 0006、啟動新寫入者、重新開放新聞或切換正式流量。以下初始化與切換步驟只供聯合版本演練及日後另行授權的發布使用。

| 階段 | 允許的結果 |
|---|---|
| 只有 5b，或初始化、重審、合法恢復任一步驟未完成 | 未核實及失效文章維持隱藏。不得靠 baseline、回到相同內容、processed=1、重新取得權限或清空 pending_revision 恢復。不能逐篇可靠隔離時停用新聞公開入口 |
| 5b 與 5c 均完成，尚未通過聯合驗收 | 只做隔離演練，維持上述封鎖。任何路徑仍可繞過觀察、裁決、授權或清除閘門即停止放行 |
| 聯合驗收通過且另獲發布授權 | 逐篇確認觀察歸屬、重新審核、授權、清除義務及更正／重發資格。受阻舊文只可由成功安裝的合格新版取代。回滾仍保留全部阻擋 |

1. **授權前。** 先評審候選欄位、外鍵循環與清除順序、來源租約時間及大型事件的批次上限。另行授權後才可建立 migration、Drizzle schema、snapshot 和 journal。編號 0006 須在實作時重查。既有 0000～0005 不改。
2. **預檢與排空。** 先在隔離副本盤點空指標、跨貼文 revision、hash 不一致、重複鍵、孤兒、待審、不可用及執行中任務。保存獲准的還原點與列數。暫停兩路新領取，等在途工作完成或租約到期，關閉舊寫入者。升級期間未完成驗證的資料不供公開。
3. **可重入初始化。** 對可核對的每一貼文建立一列 seq=1 的 baseline，僅表示接管當下。用同一升級操作鍵及「舊指標仍相符且新指標為 NULL」條件分批填入。不可用者維持阻擋並標記原因，不猜測撤回。無原文 revision、hash 錯誤或無法辨識者隔離，禁止把歷史內容編號當觀察次序。重跑不加序號，不重設已遷移的資料。
4. **舊版處置。** 未證明觀察歸屬的舊主張、歷史與 run 留 NULL，不能當成當前證據。舊 processing 必須失效，禁止沿用舊 succeeded 決定。可處理的 baseline 重新排程，舊 processed 值不得阻止重審。上線前逐篇核對舊 U、內容、授權和版本鏈。無法證明者先隱藏，重新抽取、核准後建立新版本。不要倒填快照或清除既有反證和待審。預期代價為暫時降低可見篇數及增加重審量，沒有預算或授權時不呼叫模型。
5. **聯合放行。** 5b 與 5c 同時滿足前述條件後，先啟用能驗雙身分的讀取端，再啟用 v2 站內、接收端與 Worker。舊 Worker 不得以 v1 取得新任務。演練新舊混用、同輪重試及中斷重開，檢查外鍵、現版指標、觀察唯一性、文章與 U 一致，再分批恢復。任何未升級路徑都不能繞過新閘門。
6. **回滾。** 首筆新觀察前可在停寫下撤回程式，保留空的新增結構。若已產生新觀察、失效或刪除紀錄，停抓、停寫、使所有舊租約失效，維持能讀新閘門的版本或暫停新聞公開。禁止把舊寫入者直接接回、降序或回復可能重現已刪內容的備份。保留新增資料，依允許的操作紀錄核對並向前修復。只有在隔離副本證明舊版不會復活證據且另獲核准後才考慮資料還原。

## 5. 可執行驗收矩陣

**下表全部為未實作、未執行的設計案例。** G 的舊反例仍為 FAIL。1B-4 的既有通過數不代表以下案例已驗收。

### 測試方式與共同斷言

- 後續沿用 [sidecar 測試](../../tests/sidecar.test.mjs) 的 `race`、`interleave`、`visibility` 和 [Worker 循環測試](../../tests/sidecar-cycle.test.mjs)。隔離 SQLite 及本機 D1，合成來源 X=fabriziorom、Y=433，固定不同貼文 ID。A 為「Player A could join Club B.」，B 為明確廣告，另備零主張、有效更正、反證與同帖兩事件。每個測試獨立建庫。模擬逐用途授權、JS／DB 假時鐘、拒絕所有未預期網路，斷言未授權外送為零。
- 每列同跑站內與 sidecar，交錯列互換先後與路徑。先用正式讀取函式及本機 Worker 建立可見正向對照並預熱快取。在讀後、batch 前、各批內最後一筆前、提交後回應前設暫停點。保存操作順序、預期與實際 SQL 列、HTTP 結果、請求次數及停止點。不得用固定 sleep 猜時序。
- **資料斷言 S。** 以貼文查 content 筆數、觀察序列與現版，對照 run 綁定、generation、processed、主張狀態及歷史、事件關聯與審核、文章版號和前版 ID。逐版比較 U、article_evidence、逐項 supported_claim 和快照。另比對 fetch 摘要與階段、逐帖完成記號、C0／C1、健康計數、待修訂集合及裁決前後狀態。過期操作前後逐列相等，包含接手者租約。除核准刪除外，舊版快照逐位元組不變。
- **公開斷言 P。** 同查 `/api/news`、`?source=433`、`?source=fabriziorom`、游標下一頁、`/api/news/<id>`、`/transfer-news` 和詳情 HTML。可見時檢查 200、標題、摘要、主來源、連結、轉會欄位及 metadata 與該版 U 相符。隱藏時列表與分頁不含該文，詳情 API 404、頁面 notFound，標題、description、OG、結構化資料及序列化頁面資料均不得殘留舊值。檢查 no-store、預熱後重取、條件請求、離線／失敗時沒有 stale 副本。另放一篇無關可見文章防止全站封鎖假通過。
- **重播斷言 R。** 原封重送同一操作兩次，分別模擬首次回應遺失及新 owner 接手。驗無額外觀察、主張、任務成功、版本、公開內容或清除副作用。故障前後依已提交邊界核對，未完成版本不可外露。除明列例外，所有列均跑 S、P、R。

| 擬用測試名 / 契約 | 操作或故障注入 | 必須觀察到的結果 |
|---|---|---|
| G01 · TCS-001.a | X 首發 A，原請求重送，再以正常新輪次送相同 A | 一內容、一觀察、一事件、一公開版。重播不動資料，新輪只刷新看見時間和 fetch 記號 |
| G02 · TCS-001.a、TCS-011.a | A→B→A，分別令 B 被拒、零主張、正常採用。第三次 A 停在抽取前再放行 | 內容 2、觀察 3、指標 rA/o3。舊 a1 不可用，另有 a3。第三次必重審，5b 先驗不復活，5c 再驗重新核准增版 |
| G03 · TCS-011 | 只改觀察，保留相同 rA、hash，故意讓測試中的 owner 與世代其他條件相符。再分別只換 generation 及兩者皆換 | 三組各自拒絕 evidence、成功、拒收與錯誤結果，無狀態污染。不能只靠世代不符使觀察過期測試通過 |
| G04 · TCS-011.a | 同時首次寫入、並行 A/B、舊抓取晚到、同輪兩種內容、同 run 再領、租約交接 | 只接受具權且基準相符的一次切換，無重複鍵、錯鏈或回退。衝突需新輪抓取，過期 owner 不動新任務 |
| G05 · TCS-011.a | 同內容與改文讀後停用或再停用。分別在原文、失效、stage、換版與 processed 批中斷線或遺失回應 | 停用時間不被清除。失敗批次零部分寫入，已提交阻擋不被解除。重試收斂為一個有效現版或保持隱藏 |
| G06 · TCS-011、TCS-011.a | 空庫及 0000～0005 升級，含 NULL 舊版、孤兒、舊成功 A、舊 processing、重跑初始化、新舊協定混用與回滾 | 合法貼文各一 baseline。異常隔離，舊決定不復用，無重複回填。錯協定無寫入，回滾不復活失效資料 |
| G07 · TCS-011、TCS-011.a | 同一 fetch_id 首送交錯。分別新增、移除、替換貼文，修改分頁、游標、gap、水位、結果或另一來源。含空集合及首筆落庫前中斷 | 只有一份摘要可固定。不同內容重播拒絕，兩來源均無額外寫入。等價請求只續作原清單 |
| G08 · TCS-011.a | X 三帖在第二帖前及第三帖提交後丟失回應，Y 已結算。重送原請求，再換 owner 重送舊操作 | 原租約內只補缺項，Y 不動，X 全部完成前保留 C0。接手後舊請求零副作用，新輪重新抓取不重複切版 |
| G09 · TCS-011.a | 注入次頁失敗、壞列、循環游標、合法續頁、成功空頁與完整補齊。結算前讓另一操作更新 C0 | 失敗保留安全游標與水位，gap=1。合法續頁只前推連續段，補齊才更新水位。空頁不造水位，過期結算不覆蓋新值 |
| G10 · TCS-011、TCS-011.a | 在健康寫入後批內失敗、結算提交後遺失回應、兩次 prepare 搶同一任務、領取後遺失回應。含無任務結果 | 結算和收據同成同敗。每來源健康計數只變一次。重播不再領取，過期後只由新世代接手 |
| G11 · TCS-001.a、TCS-010、TCS-011.a | 只整合 5b，分別中斷初始化、重審和合法恢復，模擬降版與舊讀取端 | 單獨部署判定拒絕。失效文全程隱藏，無舊快取或舊版回退。再以 5b＋5c 合格新版作正向對照 |
| D01 · TCS-001.a、TCS-010 | 以同一 U 中兩句均通過受控驗證的主張分別作標題，保留相同摘要，重播第二個，另測純展示排序及無據改寫 | 合法訂正只增一版，首次時間不變，舊版可追溯。重播及純排序不增版。無據內容不公開 |
| D02 · TCS-010、TCS-010.a | 單源撤回、改廣告、零主張、同帖多事件、非採用來源撤回 | 失去依據的所有現版立即隱藏。無關事件與未受影響的 U 維持可見。無舊版回退 |
| D03 · TCS-010.a | X、Y 同時採用，撤 X。Y 分別完整支持、僅支持部分、實質反證。另測 Y 原先未採用 | 舊版一律先隱藏。充分支持才可建只引 Y 的新版本，移除 X 篩選和主來源。原未採用者須先驗證再選入。其餘保持隱藏或待審 |
| D04 · TCS-010 | 暫時缺頁、逾時、失去 API 存取權、明確不可用、正式撤回、重新取得授權依序注入 | 各自區分健康狀態及再利用權。缺頁不刪文，未授權外送為零，恢復後重審才可另版公開 |
| D05 · TCS-010.a | 撤權並要求清除。原文、歷史摘要、事件、快照、快取各置合成識別字。中途失敗、重送、還原演練 | 先封鎖，清除範圍內逐表及衍生副本搜尋為零，無孤兒或失效快取。僅存允許的稽核。缺外部回執不能宣稱完成 |
| D06 · TCS-010、TCS-011.a | 更正撰稿途中撤回另一引用、撤權或更新現版，預熱後讓資料庫失敗，重送舊草稿 | 拒絕晚到版本，維持新阻擋或新現版。列表、詳情、HTML、metadata 及快取一致，無舊 304、stale 或舊來源連結 |
| D07 · TCS-001.a、TCS-010 | 材料變更只在 pending_revision、尚未進 U，撰稿失敗後 A→B→A。新觀察同 revision 但不同主張 | 失效時封鎖舊文。可證明的純歷史阻擋退役，不被新任務誤改角色。5c 合格更正版可另版發布，重播不增版 |
| D08 · TCS-010、TCS-011.a | 同事件兩筆有效待修訂及一筆歷史列，分別注入另一來源未處置、斷鏈、租約交接與批末失敗 | 不能只完成一筆就解鎖。未知列待審，失敗不恢復舊版。全部合法處置後精確更新角色、U、快照及版本鏈 |
| D09 · TCS-010.a、TCS-011 | 真實反證與人工待審各自經歷切版、撤回、刪除、再送 keep。另測人工否決與核准超出原範圍 | 未解事件仍被 PUBLIC_EVENT 阻擋，舊核准不沿用，反證不得當支持。未授權或無稽核的解除不生效 |
| D10 · TCS-010、TCS-011.a | 模擬授權管理員作出具稽核的有效裁決，重發前再插入反證或變更裁決。另跑無競爭對照 | 舊草稿拒收。無競爭時仍須重算 U、核對所有條件才可發布新版本，不冒記 auto_approved。無安全裁決途徑時維持待審 |

**執行入口。** 實作時在上述測試檔以 `P5-G01` 至 `P5-G11`、`P5-D01` 至 `P5-D10` 作名稱前綴。建置後用 `node --test --test-name-pattern="P5-(G(0[1-9]|1[01])|D(0[1-9]|10))" tests/sidecar.test.mjs tests/sidecar-cycle.test.mjs` 篩選，核對每個 ID 的雙路及變體名單，零匹配或漏列不能算通過。另跑完整 runner、typecheck 和獨立的升級／清除演練。測試檔與案例尚未新增。

**評審決策。** 5b 需核准候選資料結構、既有 run 重新綁定方案、來源級互斥及 v2 切換順序。5c 另需確認再利用與保存依據、撤權即時阻擋機制、重審責任及刪除完成證明。若不同意重新綁定 run，須另評審以觀察為鍵的獨立任務表或重建既有唯一索引，不得在 0006 暗中變更原限制。

**本輪界線。** 只交付此設計。現行基準的 595 項通過案例為後續回歸底線。正式來源的再利用、保存期限、刪除責任、遠端容量及版本切換均未驗證，須另行核准。

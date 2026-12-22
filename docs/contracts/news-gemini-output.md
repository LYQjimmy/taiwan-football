# 台灣足球人｜Gemini 新聞輸出契約

本表涵蓋 NEWS-RUNTIME-03 與 [NEWS-RUNTIME-05 發布契約矩陣](#news-runtime-05-發布契約矩陣)，比較 [c75ecf1](https://github.com/LYQjimmy/taiwan-football/tree/c75ecf10ba2084e92f55b4237f5704bf3444de6d) 與 PR #23 的修復。主站與 Sidecar 共用 [模型指令及五份 Schema](../../lib/ai/gemini-contract.ts)、[分階段分析](../../lib/ai/gemini-analysis.ts)和[本機驗證器](../../lib/news/validation.ts)。來源是合成貼文，離線測試不代表 Gemini 已接受新版請求。

## 約束分工

[Google Structured Output 限制](https://ai.google.dev/gemini-api/docs/structured-output#simplifying-complex-schemas)指出，複雜陣列的長度限制會展開項目結構，列舉、分支和巢狀物件也會增加解碼狀態。新版要求所有鍵、封閉物件、指定型別及列舉。可空的字串列舉使用兩個簡單分支，分別允許列舉字串與 JSON null。保留簡單的原因碼陣列上限，複雜陣列的上限由本機執行。長度、去重、證據、索引關聯和發布判定都不能只靠 Schema。實際 HTTP 400 風險須在另行授權的整合測試確認。

[共用字彙](../../lib/news/vocabulary.ts)同時供 TypeScript 型別、Schema 與本機驗證使用。十組 Gemini 列舉逐字匹配，不修正大小寫、別名或空白，不把未知字串轉為 null。「可空」均指鍵仍必填，值可以是 JSON null。字串長度按 JavaScript 字串長度計。

## 各階段差異

| 階段與欄位 | c75ecf1 的差異 | 修復後的請求與本機判定 |
|---|---|---|
| 共通回應 | HTTP 成功仍可能是無效資料 | 延續單一候選、若有 finishReason 須為 STOP。只收文字和合法思考欄位，略過思考文字及簽章。工具、未知 Part 欄位、無答案、無效 JSON、危險內容均拒收 |
| 共通物件 | Schema 禁額外鍵，但部分巢狀鍵會被本機投影移除 | 檢查 Probe、各階段根物件、斷言、事件和費用物件。額外鍵不寫入錯誤資訊 |
| Probe · ok | boolean 允許 false，原指令沒有指定 true | 指令要求 true，本機只接受單鍵 true |
| Analysis · decision | 原 Schema 和本機有兩份清單，指令含其他階段的抽取工作 | 共用 decision，僅 keep 進入斷言階段。reject、needs_review 直接結束 |
| Analysis · reason_codes | 每項長度僅本機知道 | 最多 20 個非空原因碼，每項最多 200，允許空清單 |
| Assertions · assertions | 上限只在本機 | 指令最多 30 筆，本機硬性檢查。Schema 不設 maxItems。空清單停止，缺欄位拒收 |
| assertion_type | 只指定字串 | 描述與本機要求非空、最多 100 |
| predicate | 只指定字串 | NEWS-RUNTIME-07 共用 15 種關係及待審值 unsupported |
| subject_text、object_text | 供應商要求字串，本機也可能接受直接傳入 null | 主詞 1–200，受詞最多 300。模型無受詞只可傳空字串，進入內部資料才轉為 null。兩者均須在引句中 |
| modality | 任意字串可通過供應商 Schema | 共用 modality，必填不可空。official 不代表能發布 |
| evidence_excerpt、confidence | 缺少長度和範圍提示 | 引句為原文連續片段，1–500。信心值為 0–1 有限數。證據不合格不送往 Events |
| Events · event_candidates | 複雜記錄設 maxItems 8 | 移除供應商陣列上限，指令和本機保留 8 筆。不得缺欄位 |
| category、subcategory | category 清單重複，次分類長度只在本機 | 共用 category，必填不可空。次分類必填且僅限 JSON null，字串、缺鍵或其他型別均拒收 |
| players、clubs、competitions | 缺少筆數和文字上限提示 | 每組最多 20，每項 1–200。空清單表示沒有該類實體，實體須有原文依據 |
| from_club、to_club、contract_length | 只有可空型別，缺上限提示 | 可空，球隊 1–300，年限 1–100。年限仍受既有待審限制 |
| transfer_status | 任意字串或 null | 共用可空進度列舉，rumour 拼法必須一致，here_we_go 不能推定官宣 |
| bid_status | 任意字串或 null | 共用可空報價狀態，none 是合法列舉，不把未知值改為 none |
| transfer_outcome | 任意字串或 null | 共用可空結果列舉，完成與官宣分別驗證 |
| agreement_scope | 任意字串或 null | 共用可空協議範圍，unknown 是既有明確值，不用作其他字串的替代 |
| official_basis | 任意字串或 null，官宣提示原在 Analysis | 共用可空依據列舉，指令移至 Events。媒體轉述不能建立第一方公告 |
| event_proposition、assertion_indexes | 原文與引用關係無法由結構驗證 | 事件原句 1–500。索引為零起算、非負、整數、不重複且小於斷言數。空引用不能作為發布證據 |
| transfer_fee | 允許物件或 null，缺少何時不可建立物件的規則 | 詳見下表。非空費用仍不能取得自動發布資格 |
| Article · title、summary | 只有字串結構，原指令沒有長度 | 標題 1–120，摘要 1–600。標題逐字取自所引主張，摘要依引用順序串接相異主張，不加分隔 |
| Article · used_assertion_ids | Schema 接受空清單和重複 ID | 1–30 筆、各 1–200，唯一且不得靠修剪修正。僅能引用提供的 ID，新事實仍須本次輸入證據 |

## 費用契約

沒有明示費用時，整個 `transfer_fee` 必須是 null。不能建立空物件、填零、捏造拆分或用 undisclosed 表示沒提及。非空物件必須有以下六鍵且禁止額外鍵。

| 欄位 | 原先差異 | 指令與本機限制 |
|---|---|---|
| precision | 任意字串 | 共用七種列舉。精確、約數、報導、整包、自由轉會、租借費、明示未公開各有獨立值。禁止推定 |
| amount | 僅數字或 null | 明示總額，未知用 null，不從分項加總 |
| base_fee | 僅數字或 null | 明示保證部分，未知用 null |
| add_ons | 僅數字或 null | 明示附加部分，未知用 null。三個金額欄位僅收非負有限數或 null，不接受數字字串 |
| currency | 未提示長度或來源 | 原文明示才填，否則 null，非空值 1–12 |
| wording | 無逐字引用關聯檢查 | 必填非空 1–200，須為該轉會事件引用的某一斷言原文片段。只出現在其他段落不合格 |

引句存在只能證明文字出現過。數字單位、幣別、費用意義與拆分仍無法由現有渲染器獨立核實。未引用的費用在模型輸出階段拒收，有引用的非空費用仍交給[既有待審規則](../../lib/news/rules.ts)和[發布檢查](../../lib/news/pipeline.server.ts)，不會刪除費用後繼續發布。

## 去敏與驗收

主站沿用 HTTP 與本機分類，若可定位欄位，附加固定欄位名，如 `schema_invalid:http_200:business_rule:transfer_fee.precision`。Sidecar 在本機週期摘要附加 `output_field`，不改 ingest 協定。第一個失敗即停止該階段，不收集輸出值、任意鍵名、回應原文、思考文字或簽章。

在 Node 24 對各階段的 `JSON.stringify(responseJsonSchema)` 做 UTF-8 SHA-256，保留屬性順序。雜湊不包含提示詞、模型、輸入和憑證。

| 階段 | c75ecf1 | 修復後 |
|---|---|---|
| Probe | `b18eb43d42910c3d31c044ae72d32fd0ea0caf096a1311cb84b939009bf69728` | `b18eb43d42910c3d31c044ae72d32fd0ea0caf096a1311cb84b939009bf69728` |
| Analysis | `5820bcb43a8837b8ad37fd1aa41e8894cb467b49a103aeb2b537dc70d9bf4f76` | `5820bcb43a8837b8ad37fd1aa41e8894cb467b49a103aeb2b537dc70d9bf4f76` |
| Assertions | `556bf200d7bc8870665bcfadf65349e5a2c86ec87ed7a310c568819cd9cd2a71` | `65f41078e91065d69078abdf2af28dcf5c3511424683eb9dee0b9c4f2cb2414c` |
| Events | `a0f24fadc126032ee015a824307bdc76a9523d2e568af7d2aaa8540203b2d098` | `cac9d7f52084c9ce94cd76cd00032a696d3fbbd89d585778f6efbc646ddbd420` |
| Article | `5a46248078b7c45d25b752af3eed0226f3ef5f9fc847a69d008d7995e3e95823` | `5a46248078b7c45d25b752af3eed0226f3ef5f9fc847a69d008d7995e3e95823` |

NEWS-RUNTIME-07 僅更動 Assertions 的 Schema。前版 24ccf9e9 的 Assertions SHA-256 為 `4399f78e179a401d7b7109549f87efd1c00d0846b1595de910253d2103b5174d`。

NEWS-RUNTIME-05 僅更動 Events 的 Schema。前版 15796b4 的 Events SHA-256 為 `9e478112b45f42bdd14b38bba521875354b5db3a718239ae6efe6c56741b4a59`。

[Ajv 與列舉](../../tests/news-system.test.mjs)、[正式轉接器與去敏案例](../../tests/gemini-runtime.test.mjs)、[主站與 Sidecar 的隔離 D1 流程](../../tests/sidecar.test.mjs)隨 `node scripts/check-local.mjs` 執行。Ajv 只驗證 JSON Schema，無法證明 Google 解碼器接受新版結構。

## NEWS-RUNTIME-07 主張關係與發布契約

[24ccf9e9](https://github.com/LYQjimmy/taiwan-football/tree/24ccf9e9056fc2a9bb4f34f9838d20ef768e8a59) 的 Assertions 指令規範了語氣，未限定 predicate。舊 Schema 接受任意字串，解析器只檢查非空和 100 字元上限。兩路真實驗收的 Assertions 請求雜湊相同。Sidecar 的引文、語氣及結構通過，替換合成對照組中單一 predicate 後，`supportedClaim()` 無法產生可引用主張。實際字串未保存，無法判斷模型為何選用它。

最小合成反例以 `Player A could join Club B.` 為原文，保留完整引文、主受詞和 `possible`，只把 `could_join` 改成測試自造的 `synthetic_relation`。舊 Schema 接受，舊發布器拒絕。另一反例使用合法的 `completed_transfer`，仍不得據此宣稱已完成轉會。

### 模型可選關係

[共用字彙](../../lib/news/vocabulary.ts)產生 Assertions 指令中的關係說明及單層字串 enum，兩路的 Gemini 解析器要求逐字相符。15 個關係涵蓋下表句型。第 16 個值 `unsupported` 供不明確或沒有相符關係的主張待審，不能用來發布。原文、語氣和上下文都須通過[證據檢查](../../lib/news/article-evidence.ts)，列舉本身不能證明事實。

| 原文可證明的語意 | 新 Gemini predicate | 舊版轉會資料另可相容的值 |
|---|---|---|
| 可能加盟，保留 possible | `could_join` | `rumour` |
| 正在談判，含尚未成交 | `negotiates` | `negotiations` |
| 達成協議 | `reached_agreement` | `agreement`、`agreed` |
| 已談妥個人條件 | `agreed_personal_terms` | `personal_terms` 及一般協議值 |
| 已加盟、簽約或完成轉會 | `completed_transfer` | `completed`、`joined`、`signed_for` |
| 交易破局 | `collapsed` | 無 |
| Here we go 報導，不能當作官宣 | `here_we_go` | 無 |
| 報價準備、提交、撤回、獲接受、遭拒 | `preparing`、`submitted`、`withdrawn`、`accepted`、`rejected` | `bid` |
| 主教練任命、辭職 | `appointed`、`resigned` | 舊版只查句型，現在也須精確比對關係 |
| 球隊奪冠 | `won` | 舊版只查句型，現在也須精確比對關係 |

既有轉會比對器另接受非終局句型的 `pending`，並沿用大小寫、空格及連字號正規化。`pending` 只表示尚無終局，進度仍由原句決定，不把舊值當成特定進度與 Events 比對。個人條件與首輪報價遭拒的雙句證據沿用兩項事實檢查。這些舊值不加入供應商選單，不回寫或猜測模型關係。內部 v2 分析資料仍須經發布器複核，舊人事或冠軍主張若缺乏相符關係，重新驗證時會被擋下。

### 兩路驗收與待審

- 主站 GeminiProvider 和 Sidecar Worker 都呼叫 [analyzeGeminiPost](../../lib/ai/gemini-analysis.ts)。未知字串於 Assertions 階段以固定欄位 `predicate` 拒收，任務待審，不呼叫 Events。明示 `unsupported` 保留主張，由共用規則將分析標為待審。
- Events 只收到引文、主受詞與語氣，不轉送模型謂詞。主站直接取得事件證據，Sidecar v2 經 evidence 取得相同快照再於 Worker 驗證。若本次選中的主張無法全部重建，或具體關係的引文支持的轉會進度與事件標籤不符，兩路均在撰稿前待審。不得以另一筆合格證據掩蓋不相容主張。既有來源授權、引文、衝突和原子發布檢查均保留。
- 模型契約採單層 enum，避免自由字串漂移，也不增加巢狀條件及陣列展開。本機保留 30 筆上限。提示及 Schema 標籤升至 `news-understanding-v3`，沿用 `news-v1.5` 任務身分，v1、v2 已完成觀察不得因此重跑。
- 建置主站和 Worker 後，執行 `node --test --test-name-pattern=RUNTIME-07 tests/news-system.test.mjs tests/gemini-runtime.test.mjs tests/sidecar.test.mjs`。實際解碼相容性及模型選詞仍待獨立授權的真實驗收。

## NEWS-RUNTIME-05 發布契約矩陣

本節描述 PR #23 這個分支的實作，配合[新聞發布契約](news-publication.md)閱讀。每項條件都要按順序檢查。能進入下一關不代表已經發布。「拒收」指拒絕這份提案、證據或文章，處理紀錄仍可能是 `needs_review`。表中的「待審」也可能是目前能力有限，不能據此認定供應商違約。

### 次分類的用途與邊界

`subcategory` 是保留欄位。[事件鍵](../../lib/news/rules.ts)不使用次分類，主張模板也不依它選句。新事件會記錄此欄，然而 [eventEvidence 和發布批次](../../lib/news/pipeline.server.ts)及[公開讀取](../../lib/news/public.server.ts)均禁止帶有次分類的文章。舊版允許 Gemini 產生字串，導致有效 Events 回應無法進入 Article。

現在每個事件都必須明確傳入 `"subcategory": null`。Schema 採 `{"type":"null"}`，未增列舉、巢狀分支或陣列上限。非空字串、空白、空字串及字串 `"null"` 都是 `business_rule`，缺鍵、數字、布林、陣列和物件是 `data_type`。任一事件違反即拒收整份 Events。禁止刪鍵、替換為 null、剔除該筆後繼續或移除其他真實事實。安全檢查優先於欄位診斷。

[共用解析器](../../lib/news/validation.ts)同樣檢查 Sidecar 的 evidence 與 results 輸入。舊版 Worker 若送來字串，新版主站會拒收，應配對驗證版本。沒有改寫舊資料或排程重新處理。舊事件若已存非空次分類，即使新分析合格仍可能被發布批次攔下，須另行審查。

### 進入文章流程前

| 檢查 | 可繼續自動發布 | 必須待審 | 拒收或停止 |
|---|---|---|---|
| 來源與分析 | 來源規則通過，keep，有斷言與事件 | 模型要求審查、缺事件、無法取得支持 | 空文、來源篩選或 reject 正常結束。危險輸入隔離，危險模型內容、結構、型別、列舉或索引不合格拒收 |
| 引用與事實 | 引句逐字存在，包含主受詞，實體可查，事件命題為原文 | 實體、命題無依據，official 語態或進度、官宣依據、合約期、有引用的費用、Here we go 配非 pending 結果 | Gemini 斷言引句或主受詞不符、費用不屬轉會或未引述措辭、次分類非 null。不得把官宣或成交當作 Here we go 的推論 |
| 身分與重送 | 現行可用修訂、內容雜湊與來源一致，重送可唯一對回原斷言 | 萃取不一致須查核 | 重複斷言身分、重複事件鍵、跨修訂或來源、無法重建穩定 ID 不可進入發布 |
| 事件歸屬 | 同事件鍵與轉會窗，引用對應當事人，排除個別假設例句 | 全是假設、同一既有主張被重新標記或混合假設且無新事實時隔離。已有待審或衝突的事件不可用新 keep 解除 | 無關或過時且無反證的輸入可被 ignore，不改原文。相反終局、當事人直接否認已達協議、同輪相反報價結果屬衝突，禁止推進 |
| 轉會進度 | 時序有效，結果、報價輪次與協議範圍有同一情境的支持 | 無效時間、終局或否認不明、否定或條件語境、缺當事人證據、報價動作不明、輪次不明或與時間矛盾、非法狀態轉移、範圍衝突、缺全面協議明文 | 一般較舊報導、無關更新或進度倒退可被忽略。不得用到達時間推測輪次。舊報導若帶明確反證仍可觸發審查 |

依據為 [enforceAnalysisInvariants](../../lib/news/rules.ts)、[analyzeGeminiPost](../../lib/ai/gemini-analysis.ts)、[stageEvent](../../lib/news/pipeline.server.ts) 和 [assessPublication](../../lib/news/publication.ts)。非轉會事件仍檢查既有事件能否公開。真正有變動的轉會可先進入 pending_revision，未完成新版本前不能靠舊文章宣告成功。

### 證據、文章與提交

| 檢查 | 可繼續自動發布 | 必須待審 | 拒收或停止 |
|---|---|---|---|
| eventEvidence | 費用、年限、官宣依據、次分類、原球隊皆空，至多一人一賽事，所有球隊符合 publicClub。非轉會可用唯一球隊 | 超出範圍保留事實，停止撰稿。原球隊、多名球員、多項賽事、球隊不符均不可刪除後發布 | 無證據不可呼叫 Article。此處仍保留次分類防線 |
| 證據來源 | active 斷言，primary、corroborating 或 pending_revision，來源 433 或 fabriziorom，現行修訂、雜湊、可用性、Instagram 連結及原文片段通過 | 無剩餘合格主張 | 本次修訂僅取選中 ID。歷史主張只保留與本次已核實文字一致者。過期、不可用、未選中或非原文的引句不可引用 |
| supportedClaim 身分 | 轉會和人事須人與球隊且無賽事，重大新聞須球隊與賽事且無球員。實體名合理且互異 | 實體缺失、名稱含限定詞或方向、主受詞不符、受詞等於主詞、方向顛倒、無法確認主張 | 排除不安全內容、official、重複或非完整原句、片段切掉限定語、假設或示例、鄰句否認或更正、冒用模板符號。只接受指定的並列主詞例外 |
| supportedClaim 模板 | 已支援的可能加盟、談判、達成協議、個人條件、破局、完成、Here we go、報價、人事任免或奪冠句型。通常為 reported 或 agreed，可能加盟只接受 possible 或 reported | 謂詞不相容、無可用句型或不支持的語氣。多句個人條件與首輪拒絕須符合專用模板 | 未匹配的主張不進入文章。模型提供的 predicate、標籤或信心值不能取代原句 |
| Sidecar 快照 | Sites 回傳對應事件的唯一草稿，本機重新渲染主張，檢查 ID 格式、來源和 current_input 型別 | 有草稿但證據清單為空就停止。零草稿可代表無待寫文章 | HTTP 或快照格式錯誤、未知或重複事件、不安全資料、無法重建的主張、錯誤 ID 或欄位均不可送往作者 |
| Article 與 planArticle | 1–30 個相異且已提供的 ID。新事件或實質變動需本次引用。標題逐字等於一則主張，摘要按引用順序串接相異主張 | 無有效證據、寫作失敗仍保留既有待審或版本保護 | 不安全、額外鍵、空白、過長、錯誤或重複 ID、缺本次證據、標題或摘要改寫均拒收。Sidecar 結果還須核對唯一事件鍵及已備妥文章 |
| citedFacts 與複核 | 引用事實相容，轉會無終局時預設 pending，選中的本次證據重新評估仍可發布 | 未能證明進度的舊狀態只供內部延續 | 衝突事實、結果不符、非 none 報價不符、非 unknown 協議範圍不符或重評失敗，拒收該稿。相同引用、文字與綁定可沿用現版 |
| 交易與公開讀取 | 同一租約、任務世代、輸入、版本和證據，事件可公開且未合併，唯一來源及引用、事件鍵、窗、身分、時間、待更新歸屬和版本編號均通過 | 衝突、待審、其他修訂的待更新或缺證據不公開 | 寫入前重新比對引用來源與數量、空原球隊和次分類。過期工作者或交易條件失敗不得提交新版。公開讀取另驗引用順序、主張、標題、摘要、狀態、綁定與快照，失配即隱藏 |

依據為 [article-evidence](../../lib/news/article-evidence.ts)、[pipeline](../../lib/news/pipeline.server.ts)、[Sidecar Worker](../../sidecar/src/index.ts)、[Sites ingest](../../lib/news/sidecar.server.ts)、[寫入保護](../../lib/news/write-fence.server.ts)與[公開讀取](../../lib/news/public.server.ts)。流程先暫存斷言和事件，再以發布批次安裝文章與引用。暫存成功不等於文章已發布。多事件按各事件判定，不能用整體任務狀態推定每篇文章的結果。網路、額度、租約與批次中斷依原有失敗或重試流程處理，與內容分類分開。

### 診斷與驗證界線

- 合規但應待審的費用或年限保持 `needs_review`，不新增模型錯誤。進入撰稿準備後沒有證據，記錄 `publication_hold:from_club` 等固定欄位。若無法唯一定位，使用 `assertions` 表示沒有合格主張，不推測具體原因。
- 非法次分類在 Events 即停止。主站例為 `schema_invalid:http_200:business_rule:subcategory`。Sidecar 週期摘要保留階段、HTTP、`output_failure` 和 `output_field`。正常證據阻擋沒有 Article HTTP 狀態。維持既有 ingest 格式，Sites 重新判定，Worker 的 completed 僅表示本機處理完成。
- 文章或事實不符以 `evidence_mismatch` 搭配固定欄位，如 `used_assertion_ids`、`title`、`summary`、`transfer_outcome`、`bid_status` 或 `agreement_scope`。驗證點未收到 HTTP 狀態時不推測。診斷不包含輸出值、引文、任意鍵名、思考文字、簽章或憑證。
- [15796b4](https://github.com/LYQjimmy/taiwan-football/tree/15796b4dd0ece748503c77141a5f380e5d2c98f5) 的兩條真實流程都卡在撰稿前。獨立 Article 測試不算端到端通過。本版只跑離線測試，仍需另行驗證 Google 解碼器對單一 null 型別的接受度和兩條完整流程。

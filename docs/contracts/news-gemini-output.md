# 台灣足球人｜Gemini 新聞輸出契約

本表比較 [c75ecf1](https://github.com/LYQjimmy/taiwan-football/tree/c75ecf10ba2084e92f55b4237f5704bf3444de6d) 與 PR #23 的 NEWS-RUNTIME-03 修復。主站與 Sidecar 共用 [模型指令及五份 Schema](../../lib/ai/gemini-contract.ts)、[分階段分析](../../lib/ai/gemini-analysis.ts)和[本機驗證器](../../lib/news/validation.ts)。來源是合成貼文，離線測試不代表 Gemini 已接受新版請求。

## 約束分工

[Google Structured Output 限制](https://ai.google.dev/gemini-api/docs/structured-output#simplifying-complex-schemas)指出，複雜陣列的長度限制會展開項目結構，列舉、分支和巢狀物件也會增加解碼狀態。新版要求所有鍵、封閉物件、指定型別及列舉。可空的字串列舉使用兩個簡單分支，分別允許列舉字串與 JSON null。保留簡單的原因碼陣列上限，複雜陣列的上限由本機執行。長度、去重、證據、索引關聯和發布判定都不能只靠 Schema。實際 HTTP 400 風險須在另行授權的整合測試確認。

[共用字彙](../../lib/news/vocabulary.ts)同時供 TypeScript 型別、Schema 與本機驗證使用。九組列舉逐字匹配，不修正大小寫、別名或空白，不把未知字串轉為 null。「可空」均指鍵仍必填，值可以是 JSON null。字串長度按 JavaScript 字串長度計。

## 各階段差異

| 階段與欄位 | c75ecf1 的差異 | 修復後的請求與本機判定 |
|---|---|---|
| 共通回應 | HTTP 成功仍可能是無效資料 | 延續單一候選、若有 finishReason 須為 STOP。只收文字和合法思考欄位，略過思考文字及簽章。工具、未知 Part 欄位、無答案、無效 JSON、危險內容均拒收 |
| 共通物件 | Schema 禁額外鍵，但部分巢狀鍵會被本機投影移除 | 檢查 Probe、各階段根物件、斷言、事件和費用物件。額外鍵不寫入錯誤資訊 |
| Probe · ok | boolean 允許 false，原指令沒有指定 true | 指令要求 true，本機只接受單鍵 true |
| Analysis · decision | 原 Schema 和本機有兩份清單，指令含其他階段的抽取工作 | 共用 decision，僅 keep 進入斷言階段。reject、needs_review 直接結束 |
| Analysis · reason_codes | 每項長度僅本機知道 | 最多 20 個非空原因碼，每項最多 200，允許空清單 |
| Assertions · assertions | 上限只在本機 | 指令最多 30 筆，本機硬性檢查。Schema 不設 maxItems。空清單停止，缺欄位拒收 |
| assertion_type、predicate | 只指定字串 | 描述與本機要求非空、各最多 100 |
| subject_text、object_text | 供應商要求字串，本機也可能接受直接傳入 null | 主詞 1–200，受詞最多 300。模型無受詞只可傳空字串，進入內部資料才轉為 null。兩者均須在引句中 |
| modality | 任意字串可通過供應商 Schema | 共用 modality，必填不可空。official 不代表能發布 |
| evidence_excerpt、confidence | 缺少長度和範圍提示 | 引句為原文連續片段，1–500。信心值為 0–1 有限數。證據不合格不送往 Events |
| Events · event_candidates | 複雜記錄設 maxItems 8 | 移除供應商陣列上限，指令和本機保留 8 筆。不得缺欄位 |
| category、subcategory | category 清單重複，次分類長度只在本機 | 共用 category，必填不可空。次分類可空，否則 1–100 |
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
| Assertions | `556bf200d7bc8870665bcfadf65349e5a2c86ec87ed7a310c568819cd9cd2a71` | `4399f78e179a401d7b7109549f87efd1c00d0846b1595de910253d2103b5174d` |
| Events | `a0f24fadc126032ee015a824307bdc76a9523d2e568af7d2aaa8540203b2d098` | `9e478112b45f42bdd14b38bba521875354b5db3a718239ae6efe6c56741b4a59` |
| Article | `5a46248078b7c45d25b752af3eed0226f3ef5f9fc847a69d008d7995e3e95823` | `5a46248078b7c45d25b752af3eed0226f3ef5f9fc847a69d008d7995e3e95823` |

[Ajv 與列舉](../../tests/news-system.test.mjs)、[正式轉接器與去敏案例](../../tests/gemini-runtime.test.mjs)、[主站與 Sidecar 的隔離 D1 流程](../../tests/sidecar.test.mjs)隨 `node scripts/check-local.mjs` 執行。Ajv 只驗證 JSON Schema，無法證明 Google 解碼器接受新版結構。

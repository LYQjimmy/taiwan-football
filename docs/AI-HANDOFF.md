# 跨工具開發交接

文件準備日：2026-10-17（Asia/Taipei）。本頁是所有人類與AI共用的接手入口，與供應商無關；不代表外部工具已授權或本次已commit/push。Repository：[LYQjimmy/taiwan-football](https://github.com/LYQjimmy/taiwan-football)。

## 接手順序

先確認本工具自己的GitHub身分與私人庫/本機目錄權限，檢查git status與remote，再fetch最新原始碼；有dirty或分歧先保全，不能用reset/force替代分析。先讀README、CONTRIBUTING、AGENTS及docs的架構/SETUP/DEPLOYMENT、cross-platform-development。本次文件提案基於main的614e5b10f66c3dc1a253af85fe3bd95bd7bd52be，真正下次接手要重新查遠端。

從核對過的基準開feature/*、fix/*或ai-test/<tool>-<task>，不要直接覆蓋main。重大修改前後留下可比較的diff、標準測試與結果；原測試不能刪除、skip或弱化來取得綠燈。既有問題與新增回歸分開。經使用者確認具體變更後才commit/push，沿用既有相關PR，不另開重複文件PR；合併與正式部署另待授權。

核心協作規範在[CONTRIBUTING](../CONTRIBUTING.md)；工具專用檔只作入口。禁止提交secrets、正式DB、私人OAuth或未授權資料；不修改正式DB、不自行部署/改URL/啟付費。衝突逐檔分析並重測，不force push。工具若無法確認分支、或會不經確認自動push，只使用另經核准的隔離測試庫。

## 本專案的接續限制

台灣足球人：React/TypeScript/vinext/Workers/D1，保留matches/news兩條sidecar與既有排程。main是v27應用加交接文件；development/gemini-test另有未發布賽事修改。Sites42提交史與GitHub3提交史分開保全，不可改寫或混稱同一歷史。

先讀 [跨平台規範](cross-platform-development.md)、[本機設定](SETUP.md) 與README。依原lockfile安裝，執行既有node scripts/check-local.mjs及tsc；把build、mock與正式provider/D1分開。不要為Gemini預覽替換D1、刪sidecars或改寫Meta/Gemini News V1。正式secrets/DB與平台身份不在repo，換主機需另行核對bindings、API quota、存取、cron與原runtime secret名稱及對應sidecar授權邊界。

## 每次重大修改的交接紀錄

將下列紀錄追加到本頁，或另存docs/handoffs/<日期>-<任務>.md並從本頁連結；尚無任務就不要生成空紀錄。不要把當前工具的聊天記憶當成唯一紀錄。

| 欄位 | 必填內容 |
| --- | --- |
| 任務/完成內容 | 具體功能、未做的範圍；不要把草稿寫成正式版 |
| 工具/模式/日期 | 本機/雲端、runtime版本、Asia/Taipei |
| repo/branch/base SHA | 完整repo URL、任務分支、修改前commit |
| commit狀態 | 已提交的完整SHA；尚未核准就填未提交及工作樹diff位置 |
| 修改檔案 | 每個路徑與理由；SQL/generated檔另外標示 |
| 測試 | 實際指令、exit code、pass/fail/skip、測試分支SHA與日誌；沒跑填未執行 |
| 既有/新增問題 | 已知baseline與本次回歸分開；mock不當正式服務驗收 |
| 待辦/下一工具限制 | 授權、OS/runtime、資料/secret需持有人補入，附相關PR |
| 還原 | 基準SHA、保全位置、未提交patch；共享版本以審查過的revert PR處理 |
| 人工確認 | 具體commit/push/PR/合併/部署核准範圍；沒有核准填待確認 |

實際值、密碼、個資與Token一律不填本文件。停用某個AI不影響Git原碼與這份交接規範。


# 台灣足球人本機設定入口

先讀 [README安裝/驗證](../README.md) 及 [跨平台規範](cross-platform-development.md)。Node需滿足package.json >=22.13.0，既有SQLite測試建議Node24；以原package-lock.json獨立npm ci，不借用別專案node_modules。Windows使用node scripts/check-local.mjs與本機tsc入口，POSIX inline env script不能直接當PowerShell指令。

首次依賴安裝先審lifecycle；無腳本安裝可用npm ci --ignore-scripts --no-audit --no-fund，保留lockfile；若原鎖定optional平台包不完整先記環境問題，不增新依賴掩蓋。執行check-local與tsc --noEmit --incremental false並如實記exitcode；typecheck、build、mock與正式D1/provider分開，歷史解析問題見 [typecheck-baseline](typecheck-baseline.md)。

僅使用已追蹤空env範本，開發不要提供正式secrets。D1是Worker binding不是DATABASE_URL；本輪不啟dev server或正式同步，不修改production project_id。

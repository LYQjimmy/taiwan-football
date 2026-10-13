# TypeScript 檢查基準

檢查日期：2026-10-13（Asia/Taipei）。此文件記錄來源專案當時的本機依賴解析問題，不表示已修復依賴、重新部署，或證明正式網站故障。

## 原樣執行結果

來源專案使用 TypeScript 5.9.3、Vite 8.0.13。對原始程式執行 `tsc --noEmit --incremental false`，重現以下兩項錯誤：

```text
build/sites-vite-plugin.ts(22,5): TS2353: 'name' does not exist in type 'Plugin<any>'.
build/sites-vite-plugin.ts(24,20): TS7006: Parameter 'config' implicitly has an 'any' type.
```

檢查未修改 `build/sites-vite-plugin.ts`，沒有加入 `any`、型別斷言、抑制註解或其他 source 補丁。

## 已確認原因

當時本機 `node_modules/vite` 等依賴是借用其他專案的 Windows junction。TypeScript 可以讀到 Vite 8.0.13 的 declaration，但從該路徑找不到 Rolldown。專案頂層 `node_modules/rolldown` 不存在；Rolldown 1.0.1 實際存在於 `node_modules/.pnpm/rolldown@1.0.1/node_modules/rolldown`，並有 `.pnpm/node_modules` 中的 junction。這是當時本機依賴布局的解析缺口，不是原始碼缺少某個頁面。

直接證據：

- `node_modules/vite/dist/node/index.d.ts:2786` 的 `Plugin<A>` 繼承 `Rolldown.Plugin<A>`。
- 同檔 `:2914` 的 `configResolved` 使用從 Rolldown 匯入的 `ObjectHook`。
- `--traceResolution` 回報 `Module name 'rolldown' was not resolved`。
- 以 `--skipLibCheck false` 進行診斷，Vite declaration 的第 5、6、7、9、10、29 行明確出現 TS2307，找不到 `rolldown` 及其子模組；`vite/types/internal/rollupTypeCompat.d.ts:1`、`:3` 也出現相同問題。
- 現有 `tsconfig.json` 設定 `skipLibCheck: true`，所以這些 dependency declaration 錯誤平常被隱藏，來源檔仍受到不完整型別的影響。

傳導關係如下：找不到 Rolldown 的基底 `Plugin`，Vite `Plugin` 就失去繼承的 `name`，產生 TS2353；找不到 `ObjectHook`，`configResolved` 的參數失去 contextual type，產生 TS7006。Vite 8 的 Rollup 相容型別也由 Rolldown 提供，沒有證據指向缺少 `@types/rollup`。

## 診斷性驗證

使用 TypeScript Compiler API，僅在記憶體中將 `rolldown` 與 `rolldown/parseAst`、`rolldown/plugins`、`rolldown/utils`、`rolldown/filter` 的型別解析指向上述已存在的 `.d.mts`。來源保持原樣，`noEmit` 且停用 incremental；結果為 `totalDiagnostics: 0`、`pluginDiagnostics: []`。

這項驗證沒有寫入 `tsconfig.json`、source、依賴或診斷輸出檔，也沒有安裝／修復套件。它證明上述兩個錯誤與本機解析布局有關；不能當作正常安裝環境的正式 typecheck 通過紀錄。此備份不包含 `node_modules`，也不包含記憶體中的診斷映射。

## 為何 build 成功仍可能有型別錯誤

`package.json` 將 `build`（`vinext build`）與 `typecheck`（`tsc --noEmit`）分開。所檢查的 `vinext/dist/cli.js` 建置流程呼叫 Vite builder，沒有執行 `tsc`。Vite 會將 TypeScript 轉譯為 JavaScript，但不進行完整的 TypeScript 型別檢查，因此產生建置輸出與上述 declaration 解析錯誤可以同時發生。[Vite 官方 TypeScript 說明](https://vite.dev/guide/features.html#typescript)

`skipLibCheck` 是略過 declaration 檢查，不是修復依賴解析的方法。[TypeScript 官方 skipLibCheck 說明](https://www.typescriptlang.org/tsconfig/skipLibCheck.html)

## 接手後的檢查方式

在獨立開發副本使用 Node.js ≥22.13.0，依 `package-lock.json` 安裝依賴；不要沿用跨專案 `node_modules` junction。2026-10-14 的 GitHub 準備副本已以 npm 10.9.3 執行 `npm ci` 安裝 506 個套件，未修改 lockfile 或上述 source；正常 `tsc --noEmit --incremental false` exit 0。原專案的共用依賴目錄未更動。建置及分支測試另見上傳前報告。不得因上述本機問題直接改寫網站架構、停用型別檢查或改動正式環境。

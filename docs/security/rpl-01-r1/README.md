# RPL-01-R1 依賴安全核查

2026-12-23，Windows，Node 24.22.1、npm 11.19.1。基準為 [PR #28 修正前](https://github.com/LYQjimmy/taiwan-football/commit/7f7363eef3e1dfe758f39509a1720b881f1e5703)，修正後採用 [45a095a 的鎖檔](https://github.com/LYQjimmy/taiwan-football/blob/45a095a21bc604ad0087053349ad1ef7eb46bf69/package-lock.json)。下方四份檔案包含完整 npm 回應。用 `npm ci --ignore-scripts --no-audit` 重裝後再查兩次，與修正後的兩份結果分別逐位元相同。重新查詢可能因公告更新而不同。

| 指令 | 先前 Critical / High / Moderate / Low | 修正後 | 退出碼 |
| --- | --- | --- | --- |
| `npm audit --json` | [4 / 16 / 17 / 1](before-full.json) | [0 / 0 / 0 / 0](after-full.json) | 1 → 0 |
| `npm audit --omit=dev --json` | [1 / 4 / 2 / 0](before-prod.json) | [0 / 0 / 0 / 0](after-prod.json) | 1 → 0 |

38 是 npm 列出的套件數，包含繼承風險的父套件。123 筆直接公告範圍對應 116 個不同 GHSA。另核對 [GitHub Advisory Database](https://github.com/advisories)、[React](https://github.com/react/react/security/advisories)、[RSC 外掛](https://github.com/vitejs/vite-plugin-react/security/advisories)、[Vinext](https://github.com/cloudflare/vinext/security/advisories)、[Vite](https://github.com/vitejs/vite/security/advisories) 及 [Next.js](https://github.com/vercel/next.js/security/advisories)。另有 15 個舊版命中的公告，包含 React 1 項、外掛 4 項、Vinext 2 項，以及 Next.js 12 月 15 日公告的 8 項。合計 131 個不同公告，核對後沒有新鎖檔版本仍落在這些受影響範圍內。表內以對應分支的修復版及 GitHub 已整理的版本區間判讀，避免僅看原始公告的下限或把 npm 父套件的建議降版當作修補。

## 部署判定與限制

- 在隔離的舊版及新版建置中，RSC、SSR 和瀏覽器輸出都有 Vinext、@vitejs/plugin-rsc 和 react-server-dom-webpack。即使後兩者列在 devDependencies，舊版真的包含受影響的 server.edge。SEC-01 修補線為 19.2.9 或 19.3.1，配合 Vinext 1.4.9 的 peer 要求，同步鎖定 React、React DOM 和 RSC 在 19.3.1。SEC-02 的 0.5.38 之後還有修補，採 0.5.41。SEC-03 和 SEC-04 的修補起點為 1.2.0。先獨立試建 Vinext 1.x，再套至分支。保留 Workers 相容日期及私有入口，調整首頁 metadata 以維持原有 SEO。
- [建置記錄器](../../../build/rsc-audit.ts) 追蹤實際輸出模組與每個 JS chunk。執行 `node scripts/mvp/check-rsc.mjs` 比對 [核准指紋](../../../scripts/mvp/check-rsc.mjs)、鎖檔、安裝版本、外掛內附副本、產物雜湊及額外 JS。這次 102 個 RSC、14 個 SSR、9 個瀏覽器 chunk，分別使用 19.3.1 的 server.edge、client.edge、client.browser。Staging 複製後再驗一次，接著計算整包摘要。下次換版須重核公告與指紋。此檢查信任建置工具與來源，不保證能識別任意混淆或供應鏈入侵。
- Next.js 16.2.6 升至 16.5.3，涵蓋 16.5.2 修復。兩版輸出都沒有獨立 Next 套件模組，實際使用 Vinext 相容層，沒有啟動 Next server。相同功能仍需測試。Vite 開發伺服器、cross-spawn、ESLint、Drizzle Kit、PostCSS、影像及字型工具、Wrangler、Miniflare 等未以獨立模組出現在這三組網站輸出。相關風險主要在開發、CI、模擬與打包環境，已一併處理。模組清單無法排除所有內嵌程式碼。路徑表示可達套件，不代表已觸發漏洞。兩個 Sidecar 是獨立入口，Staging 新聞端仍為停用版本。
- 只對 satori 0.33.5 指定 fflate 0.7.5，對 @esbuild-kit/core-utils 3.3.2 指定 esbuild 0.25.12。後者超出上游 ~0.18.20，保留同步與非同步轉譯、壓縮往返和 Drizzle schema 回歸測試。上游解除限制後應重審覆寫。Node 最低版本提高至 22.19.0，本輪驗證為 Node 24。
- 本機以合成資料驗證。沒有驗證遠端部署、正式帳戶、授權或外部服務。仍依 [原發布程序](../../mvp/rpl-01.md) 和 [帳戶限制](../../mvp/authorization.md) 執行。免費候選僅限 API-Football 直申 Free。零已知命中不保證沒有未揭露漏洞。

兩張表以套件名稱對照。第一表每個舊安裝節點列一條依賴路徑，含 peer 依賴，另附 npm 遺漏的 RSC 外掛。第二表列出各公告的受影響範圍與修補結果，重複 ID 代表不同範圍。無直接公告的父套件由第一表「繼承自」追至已修正的子依賴。

## 舊鎖檔的依賴與可達性

| 套件 | 等級 | omit-dev 列出 | 執行環境 | 根專案起最短路徑 | 繼承自 | 新鎖檔全部版本 |
| --- | --- | --- | --- | --- | --- | --- |
| @babel/core | low | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → eslint-plugin-react-hooks@7.1.1 → @babel/core@7.29.0 | — | 7.29.21 |
| @cloudflare/vite-plugin | high | 否 | 本機與封裝 | @cloudflare/vite-plugin@1.37.1 | miniflare, wrangler, ws | 1.72.3 |
| @esbuild-kit/core-utils | moderate | 否 | 建置工具或間接依賴 | drizzle-kit@0.31.10 → @esbuild-kit/esm-loader@2.6.5 → @esbuild-kit/core-utils@3.3.2 | esbuild | 3.3.2 |
| @esbuild-kit/esm-loader | moderate | 否 | 建置工具或間接依賴 | drizzle-kit@0.31.10 → @esbuild-kit/esm-loader@2.6.5 | @esbuild-kit/core-utils | 2.6.5 |
| @typescript-eslint/eslint-plugin | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → typescript-eslint@8.59.3 → @typescript-eslint/eslint-plugin@8.59.3 | @typescript-eslint/type-utils, @typescript-eslint/utils | 8.77.0 |
| @typescript-eslint/parser | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → typescript-eslint@8.59.3 → @typescript-eslint/parser@8.59.3 | @typescript-eslint/typescript-estree | 8.77.0 |
| @typescript-eslint/type-utils | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → typescript-eslint@8.59.3 → @typescript-eslint/eslint-plugin@8.59.3 → @typescript-eslint/type-utils@8.59.3 | @typescript-eslint/typescript-estree, @typescript-eslint/utils | 8.77.0 |
| @typescript-eslint/typescript-estree | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → typescript-eslint@8.59.3 → @typescript-eslint/typescript-estree@8.59.3 | minimatch | 8.77.0 |
| @typescript-eslint/utils | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → typescript-eslint@8.59.3 → @typescript-eslint/utils@8.59.3 | @typescript-eslint/typescript-estree | 8.77.0 |
| @vercel/og | moderate | 否 | 建置工具或間接依賴 | vinext@0.0.50 → @vercel/og@0.8.6 | satori | 1.0.3 |
| baseline-browser-mapping | moderate | 是 | 建置工具或間接依賴 | next@16.2.6 → baseline-browser-mapping@2.10.30 | — | 2.11.46 |
| brace-expansion | high | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → typescript-eslint@8.59.3 → @typescript-eslint/typescript-estree@8.59.3 → minimatch@10.2.5 → brace-expansion@5.0.6 | — | 1.1.22, 5.1.6 |
| brace-expansion | high | 否 | 建置工具或間接依賴 | eslint@9.39.4 → minimatch@3.1.5 → brace-expansion@1.1.14 | — | 1.1.22, 5.1.6 |
| browserslist | high | 否 | 建置工具或間接依賴 | react-server-dom-webpack@19.2.6 → webpack@5.106.2 → browserslist@4.28.2 | — | 4.30.0 |
| cross-spawn | critical | 否 | 建置工具或間接依賴 | eslint@9.39.4 → cross-spawn@7.0.6 | — | 7.1.2 |
| drizzle-kit | moderate | 否 | 建置工具或間接依賴 | drizzle-kit@0.31.10 | @esbuild-kit/esm-loader | 0.31.10 |
| esbuild | moderate | 否 | 建置工具或間接依賴 | drizzle-kit@0.31.10 → @esbuild-kit/esm-loader@2.6.5 → @esbuild-kit/core-utils@3.3.2 → esbuild@0.18.20 | — | 0.25.12, 0.28.2 |
| esbuild | moderate | 否 | 建置工具或間接依賴 | vite@8.0.13 → esbuild@0.28.0 | — | 0.25.12, 0.28.2 |
| esbuild | moderate | 否 | 建置工具或間接依賴 | wrangler@4.92.0 → esbuild@0.27.3 | — | 0.25.12, 0.28.2 |
| fast-uri | high | 否 | 建置工具或間接依賴 | react-server-dom-webpack@19.2.6 → webpack@5.106.2 → schema-utils@4.3.3 → ajv@8.20.0 → fast-uri@3.1.2 | — | 3.1.9 |
| fflate | moderate | 否 | 建置工具或間接依賴 | vinext@0.0.50 → @vercel/og@0.8.6 → satori@0.16.0 → @shuding/opentype.js@1.4.0-beta.0 → fflate@0.7.4 | — | 0.7.5 |
| image-size | high | 否 | 建置工具或間接依賴 | vinext@0.0.50 → image-size@2.0.2 | — | 移除 |
| js-yaml | high | 否 | 建置工具或間接依賴 | eslint@9.39.4 → @eslint/eslintrc@3.3.5 → js-yaml@4.1.1 | — | 4.3.3 |
| miniflare | high | 否 | 本機與封裝 | miniflare@4.20260515.0 | sharp, undici, ws | 5.20261210.1 |
| minimatch | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → typescript-eslint@8.59.3 → @typescript-eslint/typescript-estree@8.59.3 → minimatch@10.2.5 | — | 3.1.5, 11.0.22 |
| nanoid | high | 是 | 建置工具或間接依賴 | next@16.2.6 → postcss@8.4.31 → nanoid@3.3.12 | — | 3.3.20 |
| next | critical | 是 | Next 相容層 | next@16.2.6 | postcss, sharp | 16.5.3 |
| postcss | high | 是 | 建置工具或間接依賴 | next@16.2.6 → postcss@8.4.31 | — | 8.5.23, 8.5.35 |
| postcss | high | 否 | 建置工具或間接依賴 | @tailwindcss/postcss@4.2.1 → postcss@8.5.14 | — | 8.5.23, 8.5.35 |
| react-server-dom-webpack | critical | 否 | Worker、SSR、瀏覽器 | react-server-dom-webpack@19.2.6 | — | 19.3.1 |
| satori | moderate | 否 | 建置工具或間接依賴 | vinext@0.0.50 → @vercel/og@0.8.6 → satori@0.16.0 | — | 0.33.5 |
| semver | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → typescript-eslint@8.59.3 → @typescript-eslint/typescript-estree@8.59.3 → semver@7.8.0 | — | 6.3.2, 7.8.6 |
| semver | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → eslint-import-resolver-typescript@3.10.1 → is-bun-module@2.0.0 → semver@7.8.0 | — | 6.3.2, 7.8.6 |
| semver | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → eslint-plugin-import@2.32.0 → semver@6.3.1 | — | 6.3.2, 7.8.6 |
| semver | moderate | 是 | 建置工具或間接依賴 | next@16.2.6 → sharp@0.34.5 → semver@7.8.0 | — | 6.3.2, 7.8.6 |
| sharp | high | 是 | 建置工具或間接依賴 | next@16.2.6 → sharp@0.34.5 | — | 0.35.5, 0.35.6 |
| source-map-js | high | 是 | 建置工具或間接依賴 | next@16.2.6 → postcss@8.4.31 → source-map-js@1.2.1 | — | 1.3.0 |
| terser | moderate | 否 | 建置工具或間接依賴 | vite@8.0.13 → terser@5.47.1 | — | 5.51.4 |
| typescript-eslint | moderate | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → typescript-eslint@8.59.3 | @typescript-eslint/eslint-plugin, @typescript-eslint/parser, @typescript-eslint/typescript-estree, @typescript-eslint/utils | 8.77.0 |
| undici | high | 否 | 本機與封裝 | miniflare@4.20260515.0 → undici@7.24.8 | — | 8.13.1 |
| vinext | high | 否 | Worker、SSR、瀏覽器 | vinext@0.0.50 | @vercel/og, image-size | 1.4.9 |
| vite | critical | 否 | 建置工具或間接依賴 | vite@8.0.13 | — | 8.4.5 |
| wrangler | high | 否 | 本機與封裝 | wrangler@4.92.0 | esbuild, miniflare | 4.175.0 |
| ws | high | 否 | 本機與封裝 | @cloudflare/vite-plugin@1.37.1 → ws@8.18.0 | — | 8.23.1 |
| zod | high | 否 | 建置工具或間接依賴 | eslint-config-next@16.2.6 → eslint-plugin-react-hooks@7.1.1 → zod@4.4.3 | — | 4.6.6 |
| @vitejs/plugin-rsc | critical | 否 | Worker、SSR、瀏覽器 | @vitejs/plugin-rsc@0.5.26 | — | 0.5.41 |

## 逐項核查

| 套件 | 等級 | 公告 | 受影響範圍 | 舊版命中 | 對應分支修復版 | 新鎖檔全部版本 | 來源 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| @babel/core | low | [GHSA-4x5r-pxfx-6jf8](https://github.com/advisories/GHSA-4x5r-pxfx-6jf8) CVE-2026-49356 | <=7.29.0 | 7.29.0 | 7.29.6 | 7.29.21 | npm |
| @vitejs/plugin-rsc | critical | [GHSA-59pf-q495-3c99](https://github.com/vitejs/vite-plugin-react/security/advisories/GHSA-59pf-q495-3c99)  | <0.5.38 | 0.5.26 | 0.5.38 | 0.5.41 | 上游 |
| @vitejs/plugin-rsc | high | [GHSA-p2vf-5cpm-vww4](https://github.com/vitejs/vite-plugin-react/security/advisories/GHSA-p2vf-5cpm-vww4)  | <= 0.5.39 | 0.5.26 | 0.5.40 | 0.5.41 | 上游 |
| @vitejs/plugin-rsc | high | [GHSA-p2w6-cmq4-qjfj](https://github.com/vitejs/vite-plugin-react/security/advisories/GHSA-p2w6-cmq4-qjfj) CVE-2026-44907 | <=0.5.28 | 0.5.26 | 0.5.29 | 0.5.41 | 上游 |
| @vitejs/plugin-rsc | medium | [GHSA-p2jg-2fqh-56c7](https://github.com/vitejs/vite-plugin-react/security/advisories/GHSA-p2jg-2fqh-56c7)  | <= 0.5.40 | 0.5.26 | 0.5.41 | 0.5.41 | 上游 |
| baseline-browser-mapping | moderate | [GHSA-w5vr-8v7q-w6rv](https://github.com/advisories/GHSA-w5vr-8v7q-w6rv) CVE-2026-45819 | >=2.0.0 <2.11.0 | 2.10.30 | 2.11.0 | 2.11.46 | npm |
| brace-expansion | high | [GHSA-3jxr-9vmj-r5cp](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp) CVE-2026-13149 | <1.1.16 | 1.1.14 | 1.1.16 | 1.1.22, 5.1.6 | npm |
| brace-expansion | high | [GHSA-3jxr-9vmj-r5cp](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp) CVE-2026-13149 | >=3.0.0 <5.0.7 | 5.0.6 | 5.0.7 | 1.1.22, 5.1.6 | npm |
| brace-expansion | high | [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) CVE-2026-102276 | <1.1.19 | 1.1.14 | 1.1.19 | 1.1.22, 5.1.6 | npm |
| brace-expansion | high | [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) CVE-2026-102276 | >=4.0.0 <5.0.10 | 5.0.6 | 5.0.10 | 1.1.22, 5.1.6 | npm |
| brace-expansion | high | [GHSA-mh99-v99m-4gvg](https://github.com/advisories/GHSA-mh99-v99m-4gvg) CVE-2026-14257 | <1.1.17 | 1.1.14 | 1.1.17 | 1.1.22, 5.1.6 | npm |
| brace-expansion | high | [GHSA-mh99-v99m-4gvg](https://github.com/advisories/GHSA-mh99-v99m-4gvg) CVE-2026-14257 | >=4.0.0 <5.0.8 | 5.0.6 | 5.0.8 | 1.1.22, 5.1.6 | npm |
| brace-expansion | high | [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7) CVE-2026-102278 | <1.1.20 | 1.1.14 | 1.1.20 | 1.1.22, 5.1.6 | npm |
| brace-expansion | high | [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7) CVE-2026-102278 | >=4.0.0 <5.0.11 | 5.0.6 | 5.0.11 | 1.1.22, 5.1.6 | npm |
| brace-expansion | high | [GHSA-rgw5-rvv9-x895](https://github.com/advisories/GHSA-rgw5-rvv9-x895) CVE-2026-69152 | <1.1.18 | 1.1.14 | 1.1.18 | 1.1.22, 5.1.6 | npm |
| brace-expansion | high | [GHSA-rgw5-rvv9-x895](https://github.com/advisories/GHSA-rgw5-rvv9-x895) CVE-2026-69152 | >=4.0.0 <5.0.9 | 5.0.6 | 5.0.9 | 1.1.22, 5.1.6 | npm |
| brace-expansion | moderate | [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr) CVE-2026-102277 | <1.1.21 | 1.1.14 | 1.1.21 | 1.1.22, 5.1.6 | npm |
| brace-expansion | moderate | [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr) CVE-2026-102277 | >=4.0.0 <5.0.12 | 5.0.6 | 5.0.12 | 1.1.22, 5.1.6 | npm |
| browserslist | high | [GHSA-73wf-gq98-2v4g](https://github.com/advisories/GHSA-73wf-gq98-2v4g) CVE-2026-73088 | <=4.28.6 | 4.28.2 | 4.28.7 | 4.30.0 | npm |
| browserslist | high | [GHSA-c83g-rgw3-j3cx](https://github.com/advisories/GHSA-c83g-rgw3-j3cx) CVE-2026-73089 | <=4.28.6 | 4.28.2 | 4.28.7 | 4.30.0 | npm |
| cross-spawn | critical | [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) CVE-2026-137199 | >=7.0.0 <7.1.0 | 7.0.6 | 7.1.0 | 7.1.2 | npm |
| cross-spawn | high | [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) CVE-2026-137198 | >=7.0.4 <7.1.0 | 7.0.6 | 7.1.0 | 7.1.2 | npm |
| cross-spawn | high | [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) CVE-2026-137197 | >=7.0.0 <7.1.1 | 7.0.6 | 7.1.1 | 7.1.2 | npm |
| esbuild | low | [GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr)  | >=0.27.3 <0.28.1 | 0.27.3, 0.28.0 | 0.28.1 | 0.25.12, 0.28.2 | npm |
| esbuild | moderate | [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99)  | <=0.24.2 | 0.18.20 | 0.25.0 | 0.25.12, 0.28.2 | npm |
| fast-uri | high | [GHSA-4c8g-83qw-93j6](https://github.com/advisories/GHSA-4c8g-83qw-93j6) CVE-2026-13676 | >=3.0.0 <3.1.3 | 3.1.2 | 3.1.3 | 3.1.9 | npm |
| fast-uri | high | [GHSA-7p8r-x3mc-p8w7](https://github.com/advisories/GHSA-7p8r-x3mc-p8w7) CVE-2026-18446 | >=3.0.0 <3.1.5 | 3.1.2 | 3.1.5 | 3.1.9 | npm |
| fast-uri | high | [GHSA-f65p-4m7j-42xc](https://github.com/advisories/GHSA-f65p-4m7j-42xc) CVE-2026-75975 | >=3.0.0 <3.1.6 | 3.1.2 | 3.1.6 | 3.1.9 | npm |
| fast-uri | high | [GHSA-fph4-wmhf-6fwf](https://github.com/advisories/GHSA-fph4-wmhf-6fwf) CVE-2026-75899 | >=3.1.2 <3.1.6 | 3.1.2 | 3.1.6 | 3.1.9 | npm |
| fast-uri | high | [GHSA-jqff-g426-hqxp](https://github.com/advisories/GHSA-jqff-g426-hqxp) CVE-2026-76172 | >=3.0.0 <3.1.6 | 3.1.2 | 3.1.6 | 3.1.9 | npm |
| fast-uri | high | [GHSA-qw65-cvwx-89v3](https://github.com/advisories/GHSA-qw65-cvwx-89v3) CVE-2026-84292 | >=3.0.0 <3.1.7 | 3.1.2 | 3.1.7 | 3.1.9 | npm |
| fast-uri | high | [GHSA-v2hh-gcrm-f6hx](https://github.com/advisories/GHSA-v2hh-gcrm-f6hx) CVE-2026-16221 | >=3.0.0 <=3.1.3 | 3.1.2 | 3.1.4 | 3.1.9 | npm |
| fast-uri | low | [GHSA-333x-w4r6-6crp](https://github.com/advisories/GHSA-333x-w4r6-6crp) CVE-2026-110725 | >=3.0.0 <3.1.9 | 3.1.2 | 3.1.9 | 3.1.9 | npm |
| fast-uri | low | [GHSA-xhq7-xmqj-769h](https://github.com/advisories/GHSA-xhq7-xmqj-769h) CVE-2026-110095 | >=3.0.0 <3.1.9 | 3.1.2 | 3.1.9 | 3.1.9 | npm |
| fast-uri | moderate | [GHSA-hrr3-gc8f-f4qj](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj) CVE-2026-86472 | >=3.0.0 <3.1.8 | 3.1.2 | 3.1.8 | 3.1.9 | npm |
| fast-uri | moderate | [GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg) CVE-2026-110306 | >=3.0.0 <3.1.9 | 3.1.2 | 3.1.9 | 3.1.9 | npm |
| fflate | moderate | [GHSA-px8p-9vwx-vf98](https://github.com/advisories/GHSA-px8p-9vwx-vf98) CVE-2026-45820 | >=0.7.0 <0.7.5 | 0.7.4 | 0.7.5 | 0.7.5 | npm |
| image-size | high | [GHSA-5p2g-fcmc-qvqq](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq) CVE-2025-71329 | >=1.2.0 <=2.0.2 | 2.0.2 | 2.0.3 | 移除 | npm |
| image-size | high | [GHSA-w3rx-r6r6-pgpr](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr) CVE-2025-71330 | >=0.6.3 <=2.0.2 | 2.0.2 | 2.0.3 | 移除 | npm |
| js-yaml | high | [GHSA-2883-xcg3-v3hh](https://github.com/advisories/GHSA-2883-xcg3-v3hh) CVE-2026-84375 | >=4.0.0 <4.3.2 | 4.1.1 | 4.3.2 | 4.3.3 | npm |
| js-yaml | high | [GHSA-52cp-r559-cp3m](https://github.com/advisories/GHSA-52cp-r559-cp3m) CVE-2026-59869 | >=4.0.0 <4.3.0 | 4.1.1 | 4.3.0 | 4.3.3 | npm |
| js-yaml | high | [GHSA-5p4m-2wfm-xmqj](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj)  | >=4.0.0 <4.3.1 | 4.1.1 | 4.3.1 | 4.3.3 | npm |
| js-yaml | moderate | [GHSA-h67p-54hq-rp68](https://github.com/advisories/GHSA-h67p-54hq-rp68) CVE-2026-53550 | >=4.0.0 <=4.1.1 | 4.1.1 | 4.2.0 | 4.3.3 | npm |
| minimatch | moderate | [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) CVE-2026-140006 | >=7.4.0 <=11.0.7 | 10.2.5 | 11.0.8 | 3.1.5, 11.0.22 | npm |
| minimatch | moderate | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) CVE-2026-118764 | >=7.0.0 <11.0.1 | 10.2.5 | 11.0.1 | 3.1.5, 11.0.22 | npm |
| nanoid | high | [GHSA-28wg-ghj8-5hjv](https://github.com/advisories/GHSA-28wg-ghj8-5hjv) CVE-2026-67214 | <3.3.16 | 3.3.12 | 3.3.16 | 3.3.20 | npm |
| nanoid | high | [GHSA-2v37-7h3g-55p8](https://github.com/advisories/GHSA-2v37-7h3g-55p8) CVE-2026-67213 | <3.3.18 | 3.3.12 | 3.3.18 | 3.3.20 | npm |
| next | critical | [GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw)  | >=16.0.0 <=16.4.0 | 16.2.6 | 16.4.1 | 16.5.3 | npm |
| next | critical | [GHSA-2xp9-vwfh-vxw4](https://github.com/advisories/GHSA-2xp9-vwfh-vxw4)  | >=16.0.0 <16.3.3 | 16.2.6 | 16.3.3 | 16.5.3 | npm |
| next | critical | [GHSA-673q-mjm6-r5xr](https://github.com/advisories/GHSA-673q-mjm6-r5xr)  | >=16.0.0 <=16.4.0 | 16.2.6 | 16.4.1 | 16.5.3 | npm |
| next | critical | [GHSA-p293-qw3h-jr36](https://github.com/advisories/GHSA-p293-qw3h-jr36) CVE-2026-75604 | >=16.0.0 <16.3.3 | 16.2.6 | 16.3.3 | 16.5.3 | npm |
| next | critical | [GHSA-vcvr-r3jv-pc5j](https://github.com/advisories/GHSA-vcvr-r3jv-pc5j)  | >=16.2.0 <16.3.6 | 16.2.6 | 16.3.6 | 16.5.3 | npm |
| next | high | [GHSA-4f2j-f7g9-g3gf](https://github.com/vercel/next.js/security/advisories/GHSA-4f2j-f7g9-g3gf) CVE-2026-154798 | >= 16.0.0, <= 16.5.1 | 16.2.6 | 16.5.2 | 16.5.3 | 上游 |
| next | high | [GHSA-6gpp-xcg3-4w24](https://github.com/advisories/GHSA-6gpp-xcg3-4w24) CVE-2026-64642 | >=16.0.0 <16.2.11 | 16.2.6 | 16.2.11 | 16.5.3 | npm |
| next | high | [GHSA-7v27-pfr2-q832](https://github.com/vercel/next.js/security/advisories/GHSA-7v27-pfr2-q832) CVE-2026-154799 | >= 16.0.0, <= 16.5.1 | 16.2.6 | 16.5.2 | 16.5.3 | 上游 |
| next | high | [GHSA-8887-pcm3-cj28](https://github.com/vercel/next.js/security/advisories/GHSA-8887-pcm3-cj28) CVE-2026-154800 | >= 16.0.0, <= 16.5.1 | 16.2.6 | 16.5.2 | 16.5.3 | 上游 |
| next | high | [GHSA-88fg-wmqf-r2vf](https://github.com/vercel/next.js/security/advisories/GHSA-88fg-wmqf-r2vf) CVE-2026-154801 | >= 16.0.0, <= 16.5.1 | 16.2.6 | 16.5.2 | 16.5.3 | 上游 |
| next | high | [GHSA-89xv-2m56-2m9x](https://github.com/advisories/GHSA-89xv-2m56-2m9x) CVE-2026-64649 | >=16.0.0 <16.2.11 | 16.2.6 | 16.2.11 | 16.5.3 | npm |
| next | high | [GHSA-cjq9-62q9-8jv4](https://github.com/advisories/GHSA-cjq9-62q9-8jv4) CVE-2026-94483 | >=16.0.0 <16.3.8 | 16.2.6 | 16.3.8 | 16.5.3 | npm |
| next | high | [GHSA-m99w-x7hq-7vfj](https://github.com/advisories/GHSA-m99w-x7hq-7vfj) CVE-2026-64641 | >=16.0.0 <16.2.11 | 16.2.6 | 16.2.11 | 16.5.3 | npm |
| next | high | [GHSA-p3m5-59mp-jv5r](https://github.com/advisories/GHSA-p3m5-59mp-jv5r) CVE-2026-94482 | >=16.0.0 <=16.4.0 | 16.2.6 | 16.4.1 | 16.5.3 | npm |
| next | high | [GHSA-p9j2-gv94-2wf4](https://github.com/advisories/GHSA-p9j2-gv94-2wf4) CVE-2026-64645 | >=16.0.0 <16.2.11 | 16.2.6 | 16.2.11 | 16.5.3 | npm |
| next | high | [GHSA-rq6j-fh97-5944](https://github.com/vercel/next.js/security/advisories/GHSA-rq6j-fh97-5944) CVE-2026-154808 | >= 16.0.0, <= 16.5.1 | 16.2.6 | 16.5.2 | 16.5.3 | 上游 |
| next | low | [GHSA-39w2-rjm5-chcv](https://github.com/advisories/GHSA-39w2-rjm5-chcv) CVE-2026-94486 | >=16.0.0 <16.3.8 | 16.2.6 | 16.3.8 | 16.5.3 | npm |
| next | medium | [GHSA-ccxq-p9j9-rxm5](https://github.com/vercel/next.js/security/advisories/GHSA-ccxq-p9j9-rxm5) CVE-2026-154807 | >= 16.0.0, <= 16.5.1 | 16.2.6 | 16.5.2 | 16.5.3 | 上游 |
| next | medium | [GHSA-v3w4-h9c5-whmh](https://github.com/vercel/next.js/security/advisories/GHSA-v3w4-h9c5-whmh) CVE-2026-154809 | >= 16.0.0, <= 16.5.1 | 16.2.6 | 16.5.2 | 16.5.3 | 上游 |
| next | medium | [GHSA-v7pf-f7p7-pj9g](https://github.com/vercel/next.js/security/advisories/GHSA-v7pf-f7p7-pj9g) CVE-2026-154810 | >= 16.0.0, <= 16.5.1 | 16.2.6 | 16.5.2 | 16.5.3 | 上游 |
| next | moderate | [GHSA-4633-3j49-mh5q](https://github.com/advisories/GHSA-4633-3j49-mh5q) CVE-2026-64647 | >=16.0.0 <16.2.11 | 16.2.6 | 16.2.11 | 16.5.3 | npm |
| next | moderate | [GHSA-4c39-4ccg-62r3](https://github.com/advisories/GHSA-4c39-4ccg-62r3) CVE-2026-64646 | >=16.0.0 <16.2.11 | 16.2.6 | 16.2.11 | 16.5.3 | npm |
| next | moderate | [GHSA-4jqv-mc3x-m676](https://github.com/advisories/GHSA-4jqv-mc3x-m676) CVE-2026-94543 | >=16.0.0 <16.3.8 | 16.2.6 | 16.3.8 | 16.5.3 | npm |
| next | moderate | [GHSA-68g3-v927-f742](https://github.com/advisories/GHSA-68g3-v927-f742) CVE-2026-64648 | >=16.0.0 <16.2.11 | 16.2.6 | 16.2.11 | 16.5.3 | npm |
| next | moderate | [GHSA-7qx7-33qx-rqx2](https://github.com/advisories/GHSA-7qx7-33qx-rqx2) CVE-2026-119347 | >=16.0.0 <=16.4.4 | 16.2.6 | 16.4.5 | 16.5.3 | npm |
| next | moderate | [GHSA-955p-x3mx-jcvp](https://github.com/advisories/GHSA-955p-x3mx-jcvp) CVE-2026-64643 | >=16.0.0 <16.2.11 | 16.2.6 | 16.2.11 | 16.5.3 | npm |
| next | moderate | [GHSA-f3mh-rxg3-f5g2](https://github.com/advisories/GHSA-f3mh-rxg3-f5g2) CVE-2026-119346 | >=16.0.0 <=16.4.4 | 16.2.6 | 16.4.5 | 16.5.3 | npm |
| next | moderate | [GHSA-f87g-xv8r-7p7x](https://github.com/advisories/GHSA-f87g-xv8r-7p7x) CVE-2026-94485 | >=16.0.0 <16.3.8 | 16.2.6 | 16.3.8 | 16.5.3 | npm |
| next | moderate | [GHSA-mcj8-r9mp-w47p](https://github.com/advisories/GHSA-mcj8-r9mp-w47p) CVE-2026-94484 | >=16.0.0 <16.3.8 | 16.2.6 | 16.3.8 | 16.5.3 | npm |
| next | moderate | [GHSA-pc58-hwjq-p385](https://github.com/advisories/GHSA-pc58-hwjq-p385) CVE-2026-119348 | >=16.0.0 <=16.4.4 | 16.2.6 | 16.4.5 | 16.5.3 | npm |
| next | moderate | [GHSA-q8wf-6r8g-63ch](https://github.com/advisories/GHSA-q8wf-6r8g-63ch) CVE-2026-64644 | >=16.0.0 <16.2.11 | 16.2.6 | 16.2.11 | 16.5.3 | npm |
| next | moderate | [GHSA-rhh4-g77r-r9qj](https://github.com/advisories/GHSA-rhh4-g77r-r9qj) CVE-2026-119349 | >=16.0.0 <=16.4.4 | 16.2.6 | 16.4.5 | 16.5.3 | npm |
| next | moderate | [GHSA-vc7v-qv4w-wrv8](https://github.com/advisories/GHSA-vc7v-qv4w-wrv8) CVE-2026-119351 | >=16.2.0 <=16.4.4 | 16.2.6 | 16.4.5 | 16.5.3 | npm |
| postcss | high | [GHSA-6g55-p6wh-862q](https://github.com/advisories/GHSA-6g55-p6wh-862q) CVE-2026-45623 | <=8.5.11 | 8.4.31 | 8.5.12 | 8.5.23, 8.5.35 | npm |
| postcss | high | [GHSA-r28c-9q8g-f849](https://github.com/advisories/GHSA-r28c-9q8g-f849) CVE-2026-73646 | <=8.5.17 | 8.4.31, 8.5.14 | 8.5.18 | 8.5.23, 8.5.35 | npm |
| postcss | moderate | [GHSA-fxqj-rqcc-2cmp](https://github.com/advisories/GHSA-fxqj-rqcc-2cmp) CVE-2026-69153 | <=8.5.22 | 8.4.31, 8.5.14 | 8.5.23 | 8.5.23, 8.5.35 | npm |
| postcss | moderate | [GHSA-qx2v-qp2m-jg93](https://github.com/advisories/GHSA-qx2v-qp2m-jg93) CVE-2026-41305 | <8.5.10 | 8.4.31 | 8.5.10 | 8.5.23, 8.5.35 | npm |
| react-server-dom-webpack | critical | [GHSA-xqc2-xf4c-x3h3](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3) CVE-2026-126187 | >=19.2.0 <19.2.9 | 19.2.6 | 19.2.9 | 19.3.1 | npm |
| react-server-dom-webpack | high | [GHSA-h3gv-c5rc-p453](https://github.com/react/react/security/advisories/GHSA-h3gv-c5rc-p453) CVE-2026-130165 | 19.0.0, 19.0.1, 19.0.2, 19.0.3, 19.0.4, 19.0.5, 19.0.6, 19.0.7, 19.0.8, 19.1.0, 19.1.1, 19.1.2, 19.1.3, 19.1.4, 19.1.5, 19.1.6, 19.1.7, 19.1.8, 19.1.9, 19.2.0, 19.2.1, 19.2.2, 19.2.3, 19.2.4, 19.2.5, 19.2.6, 19.2.7, 19.2.8, 19.3.0 | 19.2.6 | 19.0.9, 19.1.10, 19.2.9, 19.3.1 | 19.3.1 | 上游 |
| react-server-dom-webpack | high | [GHSA-wx67-qw84-cm4g](https://github.com/advisories/GHSA-wx67-qw84-cm4g) CVE-2026-44907 | >=19.2.0 <19.2.8 | 19.2.6 | 19.2.8 | 19.3.1 | npm |
| satori | moderate | [GHSA-wx4j-mvgx-mqwp](https://github.com/advisories/GHSA-wx4j-mvgx-mqwp) CVE-2026-94545 | >=0.0.27 <0.33.5 | 0.16.0 | 0.33.5 | 0.33.5 | npm |
| semver | moderate | [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) CVE-2026-137201 | >=6.0.0 <6.3.2 | 6.3.1 | 6.3.2 | 6.3.2, 7.8.6 | npm |
| semver | moderate | [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) CVE-2026-137201 | >=7.0.0 <7.8.6 | 7.8.0 | 7.8.6 | 6.3.2, 7.8.6 | npm |
| sharp | high | [GHSA-f88m-g3jw-g9cj](https://github.com/advisories/GHSA-f88m-g3jw-g9cj)  | <0.35.0 | 0.34.5 | 0.35.0 | 0.35.5, 0.35.6 | npm |
| sharp | high | [GHSA-rgj7-g3m4-5g8c](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c)  | <0.35.4 | 0.34.5 | 0.35.4 | 0.35.5, 0.35.6 | npm |
| sharp | high | [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w)  | <0.35.5 | 0.34.5 | 0.35.5 | 0.35.5, 0.35.6 | npm |
| source-map-js | high | [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) CVE-2026-93749 | >=1.0.0 <1.2.2 | 1.2.1 | 1.2.2 | 1.3.0 | npm |
| terser | moderate | [GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44) CVE-2026-140012 | >=5.0.0 <5.51.3 | 5.47.1 | 5.51.3 | 5.51.4 | npm |
| undici | high | [GHSA-2m5v-pch6-74hx](https://github.com/advisories/GHSA-2m5v-pch6-74hx) CVE-2026-109383 | >=7.0.0 <7.30.1 | 7.24.8 | 7.30.1 | 8.13.1 | npm |
| undici | high | [GHSA-4cwx-7wf7-3272](https://github.com/advisories/GHSA-4cwx-7wf7-3272) CVE-2026-13697 | >=7.0.0 <7.29.0 | 7.24.8 | 7.29.0 | 8.13.1 | npm |
| undici | high | [GHSA-4w7w-5xrc-9h26](https://github.com/advisories/GHSA-4w7w-5xrc-9h26) CVE-2026-109829 | >=7.0.0 <7.30.1 | 7.24.8 | 7.30.1 | 8.13.1 | npm |
| undici | high | [GHSA-hm92-r4w5-c3mj](https://github.com/advisories/GHSA-hm92-r4w5-c3mj) CVE-2026-6734 | >=7.23.0 <7.28.0 | 7.24.8 | 7.28.0 | 8.13.1 | npm |
| undici | high | [GHSA-qrxm-fqhp-jwvm](https://github.com/advisories/GHSA-qrxm-fqhp-jwvm) CVE-2026-87018 | >=7.0.0 <7.30.1 | 7.24.8 | 7.30.1 | 8.13.1 | npm |
| undici | high | [GHSA-rfgv-xxqx-mfg5](https://github.com/advisories/GHSA-rfgv-xxqx-mfg5) CVE-2026-19534 | >=7.0.0 <7.29.1 | 7.24.8 | 7.29.1 | 8.13.1 | npm |
| undici | high | [GHSA-vmh5-mc38-953g](https://github.com/advisories/GHSA-vmh5-mc38-953g) CVE-2026-9697 | >=7.23.0 <7.28.0 | 7.24.8 | 7.28.0 | 8.13.1 | npm |
| undici | high | [GHSA-vxpw-j846-p89q](https://github.com/advisories/GHSA-vxpw-j846-p89q) CVE-2026-12151 | >=7.0.0 <7.28.0 | 7.24.8 | 7.28.0 | 8.13.1 | npm |
| undici | high | [GHSA-w293-vg96-wgc3](https://github.com/advisories/GHSA-w293-vg96-wgc3) CVE-2026-84961 | >=7.24.1 <7.29.1 | 7.24.8 | 7.29.1 | 8.13.1 | npm |
| undici | high | [GHSA-xjj6-f33q-929c](https://github.com/advisories/GHSA-xjj6-f33q-929c) CVE-2026-109869 | >=7.18.0 <7.30.1 | 7.24.8 | 7.30.1 | 8.13.1 | npm |
| undici | low | [GHSA-2gqq-gqf2-x968](https://github.com/advisories/GHSA-2gqq-gqf2-x968) CVE-2026-84947 | >=7.1.0 <7.29.1 | 7.24.8 | 7.29.1 | 8.13.1 | npm |
| undici | low | [GHSA-35p6-xmwp-9g52](https://github.com/advisories/GHSA-35p6-xmwp-9g52) CVE-2026-6733 | >=7.0.0 <7.28.0 | 7.24.8 | 7.28.0 | 8.13.1 | npm |
| undici | low | [GHSA-8436-99hf-9mmv](https://github.com/advisories/GHSA-8436-99hf-9mmv) CVE-2026-85008 | >=7.0.0 <7.29.1 | 7.24.8 | 7.29.1 | 8.13.1 | npm |
| undici | low | [GHSA-g8m3-5g58-fq7m](https://github.com/advisories/GHSA-g8m3-5g58-fq7m) CVE-2026-11525 | >=7.0.0 <7.28.0 | 7.24.8 | 7.28.0 | 8.13.1 | npm |
| undici | low | [GHSA-r53p-7pc4-xj5r](https://github.com/advisories/GHSA-r53p-7pc4-xj5r) CVE-2026-18540 | >=7.0.0 <7.29.1 | 7.24.8 | 7.29.1 | 8.13.1 | npm |
| undici | moderate | [GHSA-2jfj-6hjv-fm6j](https://github.com/advisories/GHSA-2jfj-6hjv-fm6j) CVE-2026-84933 | >=7.0.0 <7.29.1 | 7.24.8 | 7.29.1 | 8.13.1 | npm |
| undici | moderate | [GHSA-3xpg-4rpp-hhhm](https://github.com/advisories/GHSA-3xpg-4rpp-hhhm) CVE-2026-84890 | >=7.15.0 <7.29.1 | 7.24.8 | 7.29.1 | 8.13.1 | npm |
| undici | moderate | [GHSA-4qv8-2p9j-2685](https://github.com/advisories/GHSA-4qv8-2p9j-2685) CVE-2026-109924 | >=7.0.0 <7.30.1 | 7.24.8 | 7.30.1 | 8.13.1 | npm |
| undici | moderate | [GHSA-55wc-3pg8-jfw6](https://github.com/advisories/GHSA-55wc-3pg8-jfw6) CVE-2026-87029 | >=7.15.0 <7.30.1 | 7.24.8 | 7.30.1 | 8.13.1 | npm |
| undici | moderate | [GHSA-8xcm-r25x-g524](https://github.com/advisories/GHSA-8xcm-r25x-g524) CVE-2026-16728 | >=7.0.0 <7.29.0 | 7.24.8 | 7.29.0 | 8.13.1 | npm |
| undici | moderate | [GHSA-9fm3-97px-rjf6](https://github.com/advisories/GHSA-9fm3-97px-rjf6) CVE-2026-109932 | >=7.0.0 <7.30.1 | 7.24.8 | 7.30.1 | 8.13.1 | npm |
| undici | moderate | [GHSA-f72v-6w45-q472](https://github.com/advisories/GHSA-f72v-6w45-q472) CVE-2026-109841 | >=7.15.0 <7.30.1 | 7.24.8 | 7.30.1 | 8.13.1 | npm |
| undici | moderate | [GHSA-jr45-8vmc-qm54](https://github.com/advisories/GHSA-jr45-8vmc-qm54) CVE-2026-14643 | >=7.0.0 <7.29.0 | 7.24.8 | 7.29.0 | 8.13.1 | npm |
| undici | moderate | [GHSA-m8rv-5g2x-5cg5](https://github.com/advisories/GHSA-m8rv-5g2x-5cg5) CVE-2026-15157 | >=7.0.0 <7.29.0 | 7.24.8 | 7.29.0 | 8.13.1 | npm |
| undici | moderate | [GHSA-p88m-4jfj-68fv](https://github.com/advisories/GHSA-p88m-4jfj-68fv) CVE-2026-9679 | >=7.0.0 <7.28.0 | 7.24.8 | 7.28.0 | 8.13.1 | npm |
| undici | moderate | [GHSA-pmjh-fq2x-6v4x](https://github.com/advisories/GHSA-pmjh-fq2x-6v4x) CVE-2026-18149 | >=7.11.0 <7.29.1 | 7.24.8 | 7.29.1 | 8.13.1 | npm |
| undici | moderate | [GHSA-pr7r-676h-xcf6](https://github.com/advisories/GHSA-pr7r-676h-xcf6) CVE-2026-9678 | >=7.0.0 <7.28.0 | 7.24.8 | 7.28.0 | 8.13.1 | npm |
| undici | moderate | [GHSA-rx4f-c7p8-82vq](https://github.com/advisories/GHSA-rx4f-c7p8-82vq) CVE-2026-85014 | >=7.0.0 <7.29.1 | 7.24.8 | 7.29.1 | 8.13.1 | npm |
| undici | moderate | [GHSA-v3r7-h72x-cjcm](https://github.com/advisories/GHSA-v3r7-h72x-cjcm) CVE-2026-16729 | >=7.0.0 <7.29.0 | 7.24.8 | 7.29.0 | 8.13.1 | npm |
| vinext | high | [GHSA-8969-277p-8rrm](https://github.com/cloudflare/vinext/security/advisories/GHSA-8969-277p-8rrm)  | < 1.2.0 | 0.0.50 | 1.2.0 | 1.4.9 | 上游 |
| vinext | medium | [GHSA-2956-r8mj-w5c4](https://github.com/cloudflare/vinext/security/advisories/GHSA-2956-r8mj-w5c4)  | < 1.2.0 | 0.0.50 | 1.2.0 | 1.4.9 | 上游 |
| vite | critical | [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) CVE-2026-140097 | >=8.0.0 <8.1.7 | 8.0.13 | 8.1.7 | 8.4.5 | npm |
| vite | high | [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm) CVE-2026-112942 | >=8.0.0 <=8.1.5 | 8.0.13 | 8.1.6 | 8.4.5 | npm |
| vite | low | [GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw) CVE-2026-112945 | >=8.0.0 <=8.1.5 | 8.0.13 | 8.1.6 | 8.4.5 | npm |
| vite | moderate | [GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv) CVE-2026-112943 | >=8.0.0 <=8.1.5 | 8.0.13 | 8.1.6 | 8.4.5 | npm |
| vite | moderate | [GHSA-fx2h-pf6j-xcff](https://github.com/advisories/GHSA-fx2h-pf6j-xcff) CVE-2026-53571 | >=8.0.0 <=8.0.15 | 8.0.13 | 8.0.16 | 8.4.5 | npm |
| vite | moderate | [GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw) CVE-2026-112944 | >=8.0.0 <=8.1.5 | 8.0.13 | 8.1.6 | 8.4.5 | npm |
| vite | moderate | [GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22) CVE-2026-112946 | >=8.0.0 <=8.1.5 | 8.0.13 | 8.1.6 | 8.4.5 | npm |
| vite | moderate | [GHSA-v6wh-96g9-6wx3](https://github.com/advisories/GHSA-v6wh-96g9-6wx3) CVE-2026-53632 | >=8.0.0 <=8.0.15 | 8.0.13 | 8.0.16 | 8.4.5 | npm |
| ws | high | [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) CVE-2026-140009 | >=8.0.0 <8.23.0 | 8.18.0 | 8.23.0 | 8.23.1 | npm |
| ws | high | [GHSA-96hv-2xvq-fx4p](https://github.com/advisories/GHSA-96hv-2xvq-fx4p) CVE-2026-48779 | >=8.0.0 <8.21.0 | 8.18.0 | 8.21.0 | 8.23.1 | npm |
| ws | moderate | [GHSA-58qx-3vcg-4xpx](https://github.com/advisories/GHSA-58qx-3vcg-4xpx) CVE-2026-45736 | >=8.0.0 <8.20.1 | 8.18.0 | 8.20.1 | 8.23.1 | npm |
| zod | high | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) CVE-2023-54404 | <4.6.6 | 4.4.3 | 4.6.6 | 4.6.6 | npm |

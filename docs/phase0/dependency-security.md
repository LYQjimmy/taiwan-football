# Phase 0 — Dependency Security Baseline

盤點日期：2026-12-08（Asia/Taipei）

## 範圍與方法

- 使用鎖定檔 `package-lock.json`、`npm audit --json`，並以 `npm audit --omit=dev --json` 區分 production 依賴樹。未執行 `npm audit fix`、未改 `package.json`／lockfile，也未呼叫應用程式的外部 provider。
- 完整 audit metadata 回報 **37 個 vulnerable package entries**：3 critical、17 high、16 moderate、1 low，涉及 37 個套件名稱及 41 個安裝節點。這不是 37 個不同 GHSA；單一套件可能對應多個 advisory。
- `--omit=dev` 回報 6 個 production-tree entries：1 critical、4 high、1 moderate。其餘主要由 build、lint、Cloudflare 本機模擬與測試工具帶入。`postcss` 同時出現在 production 與 dev 樹。
- 版本與告警範圍是此日 registry audit 回應的快照；升級前須重新取得當時 advisory 與兼容性資訊。npm audit 的 aggregate `fixAvailable` 不等同可安全直接套用；部分建議會更換主要建置工具或跳 major。

## 分級與依賴範圍

| Audit severity | Entries | Production tree | Dev-only／工具樹（含直接與傳遞依賴） |
|---|---:|---|---|
| Critical | 3 | `next@16.2.6`（直接依賴） | `react-server-dom-webpack@19.2.6`（直接）、`cross-spawn@7.0.6`（傳遞） |
| High | 17 | `nanoid@3.3.12`、`postcss@8.4.31`、`sharp@0.34.5`、`source-map-js@1.2.1`（均為傳遞） | `@cloudflare/vite-plugin@1.37.1`（直接）；`brace-expansion@1.1.14, 5.0.6`、`browserslist@4.28.2`、`fast-uri@3.1.2`、`image-size@2.0.2`、`js-yaml@4.1.1`、`miniflare@4.20260515.0`、`undici@7.24.8`、`vinext@0.0.50`（直接）、`vite@8.0.13`（直接）、`wrangler@4.92.0`（直接）、`ws@8.18.0`、`zod@4.4.3` |
| Moderate | 16 | `baseline-browser-mapping@2.10.30`（傳遞） | `@esbuild-kit/core-utils@3.3.2`、`@esbuild-kit/esm-loader@2.6.5`、`@typescript-eslint/eslint-plugin@8.59.3`、`@typescript-eslint/parser@8.59.3`、`@typescript-eslint/type-utils@8.59.3`、`@typescript-eslint/typescript-estree@8.59.3`、`@typescript-eslint/utils@8.59.3`、`@vercel/og@0.8.6`、`drizzle-kit@0.31.10`（直接）、`esbuild@0.18.20, 0.27.3, 0.28.0`、`fflate@0.7.4`、`minimatch@10.2.5`、`satori@0.16.0`、`terser@5.47.1`、`typescript-eslint@8.59.3` |
| Low | 1 | — | `@babel/core@7.29.0` |

Audit 的 production-tree 輸出顯示 `next` 的最高等級為 critical；各 advisory 有不同 affected range。以下版本／條件用來排序風險，不宣稱應用程式已可被利用。

## 漏洞類型、受影響範圍與利用前提

| 套件／鎖定版本 | 範圍與告警 | 受影響功能及必要條件 | 對本 repo 的判斷 |
|---|---|---|---|
| `next@16.2.6`（prod、直接） | GHSA 多項；受影響範圍涵蓋此版本，包含 `<16.2.11`、`<16.3.3`、`<16.3.6` 及 `<=16.4.4` 等修補界線 | Critical RCE advisories 涉及 Windows-hosted server、AVIF／SVG image optimizer、`next/og`、`use cache`；另有 Server Actions／rewrites/image optimizer SSRF、middleware bypass、cache disclosure/poisoning 等。須部署並暴露相應 Next.js server feature；不同 GHSA 的前提不同。[RCE：Windows](https://github.com/advisories/GHSA-p293-qw3h-jr36)、[AVIF](https://github.com/advisories/GHSA-2xp9-vwfh-vxw4)、[`next/og`](https://github.com/advisories/GHSA-vcvr-r3jv-pc5j)、[`use cache`](https://github.com/advisories/GHSA-673q-mjm6-r5xr)、[rewrites SSRF](https://github.com/advisories/GHSA-p9j2-gv94-2wf4) | `next` 是 production 直接依賴，但本 repo 的正式入口為 vinext/Cloudflare Worker，不是 `next start`。Next advisory 對實際部署 Worker 是否可達尚未確認；列為最高優先驗證，不等同確認遠端 RCE。 |
| `react-server-dom-webpack@19.2.6`（dev、直接） | `19.2.0–19.2.8`；RSC RCE 及 Server Functions DoS | RSC decoder 處理攻擊者可控請求時可能觸發 RCE；DoS 需相關 Server Functions 入口可達。[RCE](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3)、[DoS](https://github.com/advisories/GHSA-wx67-qw84-cm4g) | 雖列作 dev dependency，React Server Components 是 vinext 架構一部分；此套件是否進入部署 Worker bundle、其可達 request path 未經 bundle/部署驗證。不可僅依 dev 標籤排除。 |
| `cross-spawn@7.0.6`（dev、傳遞） | Windows command／argument injection | 需 Windows 上呼叫 batch file 或帶可控 command/argument 的受影響 spawn path；上游工作流須讓攻擊者影響該輸入。[GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)、[GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh)、[GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) | dev tool tree；CI 使用 Ubuntu runner 可降低 Windows 專屬路徑暴露，但開發者 Windows 環境仍須修補上游 ESLint/toolchain dependency。 |
| `nanoid@3.3.12`（prod、傳遞） | `<=3.3.17`；不安全 generator 負長度或 custom generator 零長度可無限迴圈 | 需應用程式將攻擊者可控 size 傳進受影響 generator。[GHSA-28wg-ghj8-5hjv](https://github.com/advisories/GHSA-28wg-ghj8-5hjv)、[GHSA-2v37-7h3g-55p8](https://github.com/advisories/GHSA-2v37-7h3g-55p8) | production tree 有此版本；是否使用受影響 generator／可控 size 尚未證實。 |
| `postcss@8.4.31`（prod）、`8.5.14`（dev） | `<=8.5.22`；CSS stringify XSS、attacker-controlled sourceMappingURL 的檔案讀取／source-map disclosure | 需將不可信 CSS／source map 內容送入相關 PostCSS 處理或將含危險輸出的 CSS 發布。[XSS](https://github.com/advisories/GHSA-qx2v-qp2m-jg93)、[source map disclosure](https://github.com/advisories/GHSA-6g55-p6wh-862q) | 主要是 build/toolchain 處理樣式；production tree 亦包含舊版。確認實際執行／bundle 路徑及 source-map 發佈設定後安排升級。 |
| `sharp@0.34.5`（prod optional/transitive） | 多項 libvips/libheif/librsvg 影響 | 解析特製圖片時可能觸發底層 decoder 漏洞；需要受影響 Sharp 路徑及攻擊者可控 image input。[libvips](https://github.com/advisories/GHSA-f88m-g3jw-g9cj)、[libheif](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c)、[librsvg](https://github.com/advisories/GHSA-wq5f-xc86-pv6w) | Worker 圖片最佳化使用 Cloudflare `IMAGES` binding；repo 未證明 Sharp 位於部署路徑，仍需檢查 bundle/build。 |
| `source-map-js@1.2.1`（prod、傳遞） | `1.0.0–1.2.1`；indexed source-map offsets 可造成 event-loop DoS | 需解析攻擊者可控／惡意 source map。[GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) | production dependency tree 有此套件；面向公網的 source map parsing path 未確認。 |
| `baseline-browser-mapping@2.10.30`（prod、傳遞） | `>=2.0.0 <2.11.0`；invalid input 導致 process termination | 需錯誤輸入進入此資料解析程式。[GHSA-w5vr-8v7q-w6rv](https://github.com/advisories/GHSA-w5vr-8v7q-w6rv) | 通常作為 browser baseline/build 資料工具；是否於 production request path 使用未確認。 |
| `@cloudflare/vite-plugin@1.37.1`（dev、直接）、`miniflare@4.20260515.0`、`wrangler@4.92.0`（dev） | audit 透過依賴鏈彙總 Miniflare、Wrangler、Sharp、Undici、ws 與 esbuild 告警 | 本機 Worker simulator／dev server／proxy/websocket path 被使用且可達、或不可信輸入觸發相關 parser/transport bug 時才相關。 | CI 不啟動公開 dev server；應以相容版本更新 Cloudflare 工具鏈並在本機/CI 驗證，勿以寬鬆 overrides 掩蓋相依性。 |
| `vite@8.0.13`（dev、直接） | `8.0.0–8.1.5`；dev server middleware／檔案限制繞過，以及 `launch-editor` Windows issues | Vite dev server 可被不可信網站/用戶端觸及，或 Windows editor launch path 接收可控路徑/參數時才具相關性。[Vite middleware](https://github.com/advisories/GHSA-9jrq-w75r-8gcw)、[Windows fs deny](https://github.com/advisories/GHSA-fx2h-pf6j-xcff)、[launch-editor](https://github.com/advisories/GHSA-587h-7wmj-h5pm) | CI 僅執行 build，不啟動可公開連線的 dev server。 |
| `esbuild@0.18.20, 0.27.3, 0.28.0`（dev、傳遞） | `<=0.24.2`、`0.27.3–0.28.0`；dev server 跨來源請求讀取及 Windows 任意檔案讀取 | 需啟動受影響 esbuild server 並讓攻擊者連線／觸發 Windows 路徑。[GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99)、[GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr) | dev build dependency；CI runner 不暴露 server。透過 parent toolchain 升級，而非直接 force 一個版本。 |
| `brace-expansion@1.1.14, 5.0.6`（dev、傳遞） | ReDoS／CPU、記憶體或 stack exhaustion | 需將特製 brace pattern 傳入匹配器。[advisory family](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp) | 12 個 entries 涵蓋重複依賴路徑及多項同類 DoS；CI 使用受信任 checkout pattern，非 app 對外輸入。 |
| `browserslist@4.28.2`（dev、傳遞） | 高記憶體成長；不可信 custom stats JSON 可造成 crash／prototype write | 需工具處理攻擊者可控的 browserslist-stats JSON。[DoS](https://github.com/advisories/GHSA-c83g-rgw3-j3cx)、[stats parsing](https://github.com/advisories/GHSA-73wf-gq98-2v4g) | build tool dependency；未確認應用程式資料路徑。 |
| `fast-uri@3.1.2`（dev、傳遞） | SSRF／URI authority、host、scheme 正規化混淆 | 當未驗證的 URI 被用於安全 allowlist 或 server-side fetch 決策時可影響安全判斷。[SSRF](https://github.com/advisories/GHSA-f65p-4m7j-42xc)、[authority injection](https://github.com/advisories/GHSA-qw65-cvwx-89v3) | dev dependency tree；未確認產品程式有使用此套件處理外部 URL。 |
| `image-size@2.0.2`（dev、傳遞） | JXL／HEIF／ICNS parser 無限迴圈 DoS | 需傳入受影響格式的特製圖片。[JXL/HEIF](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq)、[ICNS](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr) | 由 vinext/tooling 帶入；公開圖片路徑實際採 Cloudflare IMAGES，未證明部署 bundle 使用它。 |
| `js-yaml@4.1.1`（dev、傳遞） | YAML merge aliases/keys 與 `!!omap` 的 CPU DoS | 需不可信 YAML 傳入 parser。[GHSA-h67p-54hq-rp68](https://github.com/advisories/GHSA-h67p-54hq-rp68)、[GHSA-5p4m-2wfm-xmqj](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj) | 開發工具鏈；未發現 repo 將公網使用者輸入交給此 parser。 |
| `undici@7.24.8`（dev、傳遞） | 29 個 advisory entries 涉及代理 TLS 驗證、header/cookie/cache、response parsing 與 DoS | 需使用受影響 ProxyAgent/SOCKS、共用 cache、interceptor、WebSocket/EventSource 或處理攻擊者控制的 HTTP 訊息；不同 advisory 前提不同。[TLS proxy](https://github.com/advisories/GHSA-vmh5-mc38-953g)、[cross-user cache](https://github.com/advisories/GHSA-pr7r-676h-xcf6)、[decompression DoS](https://github.com/advisories/GHSA-3xpg-4rpp-hhhm) | 由 Miniflare 帶入 dev tree；Cloudflare Worker 使用平台 runtime，不代表這份套件在正式流量路徑。 |
| `ws@8.18.0`（dev、傳遞） | memory disclosure／memory exhaustion DoS | 需攻擊者連入使用該 ws 版本的 websocket server 並送特製 frame。[memory disclosure](https://github.com/advisories/GHSA-58qx-3vcg-4xpx)、[DoS](https://github.com/advisories/GHSA-96hv-2xvq-fx4p) | Miniflare tool tree；沒有公開 ws listener 證據。 |
| `zod@4.4.3`（dev、傳遞） | `<4.6.6`；受約束集合驗證可能耗盡記憶體 | 需向該 validator 提供超大 collection；[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)。 | dev tree；確認產品 request path 未使用受影響版本前不推斷可遠端觸發。 |
| `vinext@0.0.50`（dev、直接）、`@vercel/og@0.8.6`、`satori@0.16.0`（dev、傳遞） | Vinext audit chain 含 `image-size` 與 Satori SVG escaping issue | Satori XSS 需要攻擊者可控字串進入生成 SVG 並將結果以可執行內容提供；影響 image generation/serving path。[GHSA-wx4j-mvgx-mqwp](https://github.com/advisories/GHSA-wx4j-mvgx-mqwp) | 生成圖像的公開輸入/輸出路徑未確認；Vinext 為主要建置架構，升級需評估兼容性，不直接採 major upgrade。 |
| `minimatch@10.2.5`（dev、傳遞） | globparts amplification DoS；`escape()` 可能改變 literal matching | 需不可信 pattern，或將 `escape()` 用於安全敏感 allowlist/glob。[DoS](https://github.com/advisories/GHSA-g3hv-75wg-m249)、[escape](https://github.com/advisories/GHSA-c859-jr93-m5j4) | audit 經 ESLint/TypeScript tooling 帶入；未確認 app 使用。 |
| `fflate@0.7.4`（dev、傳遞） | ZIP64 parser malformed archive infinite loop | 需將不可信 ZIP64 archive 傳給 `unzipSync`。[GHSA-px8p-9vwx-vf98](https://github.com/advisories/GHSA-px8p-9vwx-vf98) | dev dependency；repo 未查得對外 ZIP upload path。 |
| `terser@5.47.1`（dev、傳遞） | source map `sourcesContent` 可能洩露來源碼 | 需產生並公開含敏感內容的 source map。[GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44) | 建置 tooling；本專案不得放秘密於原始碼，仍應確定部署產物未公開不必要 source maps。 |
| `@babel/core@7.29.0`（dev、傳遞） | attacker-controlled `sourceMappingURL` 可任意讀檔 | 需處理惡意 source comment 的 Babel transform。[GHSA-4x5r-pxfx-6jf8](https://github.com/advisories/GHSA-4x5r-pxfx-6jf8) | dev transform；主要風險是 CI/build 來源受污染，不代表面向使用者 API 可觸發。 |
| `@typescript-eslint/*@8.59.3`、`typescript-eslint@8.59.3`（dev、傳遞） | audit chain 由 `minimatch`／type-utils 等依賴彙總；moderate | 需要受影響 glob/path matching 輸入；audit 未顯示這些套件是產品 production 依賴。 | 以 eslint/typescript-eslint 相容版本更新整組工具，不拆開升級 peer family。 |
| `drizzle-kit@0.31.10`、`@esbuild-kit/core-utils@3.3.2`、`@esbuild-kit/esm-loader@2.6.5`（dev） | audit chain 經已棄用 esbuild-kit loader 到 vulnerable esbuild；無獨立 app request path | 風險限於執行受影響建置工具／本機 loader 與其 esbuild 路徑。[esbuild dev server](https://github.com/advisories/GHSA-67mh-4wv8-2f99) | Drizzle Kit 直接 dev dependency；更新前核對 drizzle-kit 版本、schema generation 相容性。不要接受 audit 的 major-fix 推薦而未先驗證。 |

## 修復次序與風險

1. **先確認 production/RSC reachability，再修 Critical**：檢查 production Worker bundle 與 RSC/Next handler 暴露面；將 `next` 與 React RSC 套件按上游相容版本一起驗證。audit 建議的 Next `16.5.1`、React Server DOM `19.3.1` 不代表與目前 React/Vinext/Cloudflare 組合相容；不做單獨強制 override。
2. **修 production tree 的 High/Moderate**：優先 `postcss`、`nanoid`、`sharp`、`source-map-js`、`baseline-browser-mapping`；先確認實際 runtime 使用路徑，測試產物與 DTO/API，確認 source map 不含敏感內容。Sharp/Next image optimizer 路徑尚未被證實進入 Worker。
3. **更新直接 dev toolchain 及其傳遞依賴**：Cloudflare Vite plugin、Vite、Vinext、Wrangler、Drizzle Kit、ESLint/TypeScript ESLint，依官方相容矩陣分批升級，重新跑 portable runner/typecheck；避免 broad npm overrides。
4. **處理其餘 dev-only advisory**：評估 Windows command injection、dev server 可達性、惡意 parser input 等開發環境條件；固定 CI 不暴露 dev server，減少來自不可信 PR 的權限與 secrets。不要把 severity 直接當成產品可利用性。

本 PR 不做依賴更新。版本修補須獨立變更、重跑 audit 與本地測試、檢查 production bundle，再經審查後決定是否發布。

## CI 使用額度策略與尚未確認事項

Workflow 僅在目標為 `development`／`main` 且影響程式、測試、lockfile、workflow 或本安全文件的 PR 執行；單一 Ubuntu job、Node 24、25 分鐘 timeout、同 PR 新提交取消舊 run、npm cache、不上傳 artifacts、不做 matrix、不觸發 push/cron、無部署／provider 請求／Secrets 權限。preview SEO case 直接以 `SEO_TEST_MODE=preview`、`VERCEL=1` 執行既有 build output，避免第二次 site build。這是降低使用量的方法，不是零費用保證。

Repository 為 private；GitHub 文件指出私有 repo 的 hosted-runner 分鐘額度依帳戶方案而異，超額會計費。本次無法查看 repo owner 的方案、當期剩餘分鐘、Actions billing cap 或 runner policy；因此無法保證 CI 實際跑在免費額度內。啟用／重跑 PR workflow 前，repository owner 應確認預算與帳戶額度；若未確認，將 CI run 視為財務使用阻塞。

## 參考

- [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
- [GitHub Actions workflow syntax](https://docs.github.com/actions/reference/workflow-syntax-for-github-actions)
- [npm audit documentation](https://docs.npmjs.com/cli/commands/npm-audit/)
- 詳細 GHSA 來源依各列連結；npm advisory 回應時間點為 2026-12-08。

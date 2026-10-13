# SEO 路由與索引規則

最後盤點：2026-08-07  
正式網址：<https://football-competition-guide-tw.jimmy484002.chatgpt.site>

## Repository 現況

- 實際公開路由有 `/`、`/leagues`、`/matches` 與 `/transfer-news`。
- `/matches` 與 `/transfer-news` 目前只有功能預告，因此設為 `noindex` 且不加入 sitemap。
- `app/sitemap.ts` 與 `app/robots.ts` 是 Next.js metadata routes，不是內容頁。
- `examples/d1/app/api/notes/route.ts` 位於 `examples/`，沒有掛載到正式 `app/` 路由樹，因此不是線上 API。
- `/about`、`/guide`、登入、後台、新聞、比賽、球隊與球員資料頁目前都不存在。
- Repository 實際採用 vinext 與 Cloudflare Worker 相容輸出；SEO 環境判斷同時支援 Vercel 的 `VERCEL_ENV` / `VERCEL_TARGET_ENV`。

## Indexable routes

| Route | 類型 | Canonical | Sitemap | JSON-LD |
| --- | --- | --- | --- | --- |
| `/` | 足球賽制入門首頁 | `/` | 是 | `Organization`、`WebSite` |
| `/leagues` | 歐洲五大聯賽內容頁 | `/leagues` | 是 | `Article`、`Organization` |

上述兩頁都是 Server Components，主要文字會直接出現在伺服器回傳的 HTML。兩頁互相有可爬取的 HTML 連結，且各自只有一個 `h1`。

## Noindex / blocked routes

目前下列路由未實作，但已列為保留且不可索引的路徑。Production robots.txt 會禁止爬取；若未來真的建立 HTML 頁面，該頁仍必須額外輸出 `noindex`，敏感頁面也必須使用身分驗證，不能只依賴 robots.txt。

- `/admin/*`
- `/api/*`
- `/login`
- `/register`
- `/preview/*`
- `/draft/*`
- `/test/*`
- `/signin-with-chatgpt`
- `/signout-with-chatgpt`
- `/callback`
- `/matches`（功能預告頁，內容完成前維持 `noindex`）
- `/transfer-news`（功能預告頁，內容完成前維持 `noindex`）

Preview 與 development 環境預設輸出 `noindex, nofollow`，robots.txt 也會使用 `Disallow: /`。Production 才允許索引公開內容。

## Unknown / ignored routes

- `/about`、`/guide`、`/what-is-football`：目前不存在，不得加入 sitemap。
- `/robots.txt`、`/sitemap.xml`：機器讀取端點，不是內容頁，不加入 sitemap。
- `examples/d1/**`：程式範例，不是正式路由。
- `public/**`、`/_next/**`、`/_vinext/**`：靜態資源或框架資源，不加入 sitemap。
- 404 與 error responses：不得加入 sitemap；404 由 Next.js 回傳 `noindex`。

## URL 與 canonical 規範

- Canonical 一律使用 `NEXT_PUBLIC_SITE_URL` 所指定的 HTTPS 正式網址；未設定時使用目前正式網址。
- `localhost`、HTTP 網址、preview host 與 request host 不會被拿來產生 canonical。
- `/` 使用根網址；其他內容頁使用不帶尾斜線的路徑，例如 `/leagues`。
- Query string 不會出現在 canonical 或 sitemap；例如 `/leagues?utm_source=x` 的 canonical 仍是 `/leagues`。
- Sitemap 只列出 canonical URL，不含參數、草稿、測試或未來功能路由。
- 沒有可靠的內容發布／更新日期，因此 sitemap 省略 `lastModified`，也不輸出 `priority` 或 `changefreq`。

## 新增路由時的必要檢查

1. 確認頁面存在、公開、不需登入且內容充足。
2. 加入唯一 title、description、self-referencing canonical、Open Graph、Twitter card 與 robots metadata。
3. 內容頁加入與頁面一致的 `Article` JSON-LD；不得捏造作者、日期或圖片。
4. 只有確定可索引的路由才能加入 `INDEXABLE_ROUTES`。
5. 更新本文件與 SEO 測試。

## 參考資料

- [Next.js sitemap metadata route](https://nextjs.org/docs/app/api-reference/file-conventions/metadata/sitemap)
- [Next.js Metadata API](https://nextjs.org/docs/app/getting-started/metadata-and-og-images)
- [Google：建立與提交 Sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap)
- [Google：Canonical URL 規範](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls)
- [Google：robots.txt 的用途與限制](https://developers.google.com/search/docs/crawling-indexing/robots/intro)
- [Google：使用 noindex 阻止索引](https://developers.google.com/search/docs/crawling-indexing/block-indexing)
- [Vercel 系統環境變數](https://examples.vercel.com/docs/environment-variables/system-environment-variables)

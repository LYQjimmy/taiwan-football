# Google Search Console 驗證與除錯清單

正式網址：<https://football-competition-guide-tw.jimmy484002.chatgpt.site>  
Sitemap：<https://football-competition-guide-tw.jimmy484002.chatgpt.site/sitemap.xml>

本文件只描述需要網站擁有者手動完成的步驟。程式不會自行操作 DNS、Search Console 或 Google Indexing API。

## 1. 上線前檢查

- 確認 production 的 `NEXT_PUBLIC_SITE_URL` 是正式 HTTPS 網址，不是 localhost 或 preview URL。
- 開啟首頁、`/leagues`、`/robots.txt` 與 `/sitemap.xml`，確認都能匿名讀取。
- 查看頁面原始碼，確認主要正文、title、description、canonical、robots 與 JSON-LD 已在伺服器 HTML 中。
- 確認 preview deployment 的頁面含 `noindex, nofollow`，且 preview robots.txt 為 `Disallow: /`。
- 使用 [Rich Results Test](https://search.google.com/test/rich-results) 檢查首頁與 `/leagues` 的 JSON-LD。

## 2. 加入 Search Console

1. 前往 [Google Search Console](https://search.google.com/search-console/)。
2. 若你能管理正式網域 DNS，優先新增 **Domain property**；它會涵蓋 HTTP、HTTPS 與所有子網域。
3. Domain property 必須依 Google 顯示的內容加入 DNS TXT 驗證紀錄。這一步需要你或 DNS 管理員手動完成。
4. 如果目前的 `chatgpt.site` 子網域無法自行修改 DNS，改用 **URL-prefix property**，完整輸入 `https://football-competition-guide-tw.jimmy484002.chatgpt.site/`。
5. URL-prefix property 可依 Search Console 提供的方法使用 HTML 檔、HTML meta tag、Google Analytics 或 Google Tag Manager 驗證。不要自行猜測 verification token。

Google 官方說明：[驗證網站擁有權](https://support.google.com/webmasters/answer/9008080)

## 3. 提交 Sitemap

1. 在 Search Console 選取正確的 property。
2. 開啟「Sitemaps」報表。
3. 在「Add a new sitemap」輸入 `sitemap.xml`。
4. 送出後確認狀態為 **Success**，並確認 discovered URLs 只有 2 個。
5. Sitemap 目前應只包含：
   - `https://football-competition-guide-tw.jimmy484002.chatgpt.site/`
   - `https://football-competition-guide-tw.jimmy484002.chatgpt.site/leagues`

Google 官方說明：[Sitemaps report](https://support.google.com/webmasters/answer/7451001)

## 4. 使用 URL Inspection

依序檢查以下兩頁：

1. `https://football-competition-guide-tw.jimmy484002.chatgpt.site/`
2. `https://football-competition-guide-tw.jimmy484002.chatgpt.site/leagues`

每頁檢查：

- Page fetch 為 Successful。
- Indexing allowed 為 Yes。
- User-declared canonical 與正式 URL 相同。
- Google-selected canonical 沒有選到 preview、query string 或其他網址。
- Live Test 能讀到主要正文與 JSON-LD。
- 首次提交或內容更新後，可按「Request indexing」。不要對同一頁重複大量提交。

Google官方說明：[URL Inspection 與 Request indexing](https://support.google.com/webmasters/answer/12482179)

## 5. 不應索引的頁面

以下路徑不應出現在 sitemap，也不應成為有效的 Google 索引結果：

- `/admin/*`
- `/api/*`
- `/login`
- `/register`
- `/preview/*`
- `/draft/*`
- `/test/*`
- ChatGPT 登入／登出／callback 保留路徑
- Preview 或 staging deployment URL
- 404、error、空白、重複或測試頁

若這些頁面未來真的建立，除了 robots 控制外，HTML 頁還必須加入 `noindex`；敏感內容必須要求登入或直接回傳 401/403/404。Google 明確指出 robots.txt 是爬取控制，不等於 noindex。

## 6. 常見錯誤排查

### Sitemap couldn't fetch

- 直接匿名開啟 `/sitemap.xml`，確認 HTTP 200 與合法 XML。
- 確認 robots.txt 沒有封鎖 sitemap。
- 確認 sitemap 內全部是正式 HTTPS absolute URLs。

### Duplicate without user-selected canonical

- 查看原始碼是否有 self-referencing canonical。
- 確認 sitemap URL 與 canonical 完全一致。
- 檢查尾斜線、HTTP/HTTPS、preview host 與 query string 版本。

### Crawled - currently not indexed

- 確認正文不是空白或只靠 client-side API 才出現。
- 檢查 title、description、H1 與正文是否真正描述頁面主題。
- 確保首頁可透過 HTML 連結到內容頁。
- MVP 網站內容仍少時，Google 可能延後索引；先強化現有頁面品質，不要建立大量薄內容頁。

### Excluded by noindex

- Production 應使用 `VERCEL_ENV=production`，且 `NODE_ENV=production`。
- Preview / development 出現 noindex 是預期行為。
- 用 URL Inspection 的 Live Test 確認 Google 實際收到的 robots meta。

### Blocked by robots.txt

- Production robots.txt 不得出現全站 `Disallow: /`。
- Preview robots.txt 的全站禁止爬取是預期行為。
- 不要用 robots.txt 代替 HTML `noindex` 或存取控制。

## 7. 每次內容更新後

- 重新執行 lint、type check、build 與 SEO tests。
- 確認 sitemap 沒有加入不存在或 noindex 的路由。
- 用 URL Inspection 檢查被修改的 canonical page。
- 只有重要內容更新才使用 Request indexing；多頁更新交由 sitemap 發現。

## 官方參考資料

- [Search Console 入門](https://support.google.com/webmasters/answer/10267942)
- [Search Console 功能概覽](https://support.google.com/webmasters/answer/9128668)
- [Sitemaps report](https://support.google.com/webmasters/answer/7451001)
- [URL Inspection](https://support.google.com/webmasters/answer/12482179)
- [Google 結構化資料簡介](https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data)
- [Google Article structured data](https://developers.google.com/search/docs/appearance/structured-data/article)
- [Google Organization structured data](https://developers.google.com/search/docs/appearance/structured-data/organization)


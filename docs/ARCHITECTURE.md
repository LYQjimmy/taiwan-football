# 台灣足球人架構入口

本頁整合閱讀路徑，不另造一套架構。React/Next相容App Router由vinext/Vite建置，worker/index.ts使用Cloudflare DB/ASSETS/IMAGES。db/schema.ts與drizzle/三份既有migration保存結構，不含正式資料。

lib/matches與matches-sidecar提供賽事資料流程；lib/news、lib/ai、Meta adapter與sidecar提供新聞處理/排程。具體功能與資料流依 [README](../README.md) 和 [跨平台規範](cross-platform-development.md)，不擅改provider/排程、D1或平台身份。GitHub保存來源，Sites是現行發布層；五維可移植性與正式切換另案驗證。

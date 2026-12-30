/**
 * Static-only PWA Service Worker served from the audited Worker bundle at `/sw.js`.
 *
 * Serving from TypeScript keeps every byte covered by `build/rsc-audit.ts`
 * without introducing untracked JS files into `dist/client/`.
 *
 * Strict compliance invariants (P1-02 & P1-02-R1 hardened):
 * 1. Install precache verifies HTTP 200, no `no-store`/`private`, and expected
 *    static `Content-Type` before calling `cache.put` (never blind `cache.addAll`).
 * 2. Explicitly bypasses `_rsc` query parameter, `RSC: 1` header, `.rsc` suffix,
 *    `/api/*`, `/admin*`, `/assets/*`, non-GET requests, and HTML navigations.
 * 3. Validates `Content-Type` on every response before caching; explicitly rejects
 *    `text/html`, `text/x-component`, `application/xhtml+xml`, and non-manifest JSON.
 * 4. ZERO prefix-based `cache-first` locking: `/assets/*` is never cached at all,
 *    and all controlled static shell assets (`/manifest.webmanifest`, `/favicon.svg`,
 *    `/pwa-icon.svg`, `/_next/static/*`) use revalidated `network-first` with
 *    `fetch(request, { cache: "no-cache" })`. Whenever upstream returns non-200,
 *    `no-store`/`private`, or disallowed `Content-Type`, stale cache entries are
 *    immediately purged via `cache.delete(request)` and never re-cached.
 */
export const SERVICE_WORKER_SOURCE = `const STATIC_CACHE = "tf-static-v3";
const PRECACHE_URLS = [
  "/favicon.svg",
  "/pwa-icon.svg",
  "/manifest.webmanifest",
];

const REVALIDATED_STATIC_ASSET_RE =
  /^\\/(?:favicon|pwa-icon)\\.svg$|^\\/manifest\\.webmanifest$|^\\/_next\\/static\\/[a-zA-Z0-9_./-]+$/;
const NEVER_CACHE_RE =
  /^\\/(?:api|admin|assets|_vinext\\/image)(?:\\/|$)|\\.rsc$/i;

const FORBIDDEN_CONTENT_TYPES = new Set([
  "text/html",
  "text/x-component",
  "application/xhtml+xml",
]);

function normalizeContentType(headerValue) {
  return String(headerValue || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
}

function isAllowedStaticContentType(pathname, contentType) {
  if (!contentType || FORBIDDEN_CONTENT_TYPES.has(contentType)) {
    return false;
  }
  if (pathname === "/manifest.webmanifest") {
    return contentType === "application/manifest+json";
  }
  if (/\\.svg$/i.test(pathname)) {
    return contentType === "image/svg+xml";
  }
  if (/\\.css$/i.test(pathname)) {
    return contentType === "text/css";
  }
  if (/\\.[mc]?js$/i.test(pathname)) {
    return (
      contentType === "application/javascript" ||
      contentType === "text/javascript"
    );
  }
  if (/\\.(?:png|webp|jpg|jpeg|avif|ico|gif)$/i.test(pathname)) {
    return contentType.startsWith("image/");
  }
  if (/\\.woff2?$/i.test(pathname)) {
    return (
      contentType.startsWith("font/") ||
      contentType === "application/font-woff" ||
      contentType === "application/font-woff2"
    );
  }
  return false;
}

function isSafeStaticResponse(response, pathname) {
  if (!response || !response.ok || response.status !== 200) {
    return false;
  }
  if (response.type && response.type !== "basic" && response.type !== "default") {
    return false;
  }
  const cacheControl = String(response.headers.get("cache-control") || "").toLowerCase();
  if (cacheControl.includes("no-store") || cacheControl.includes("private")) {
    return false;
  }
  const contentType = normalizeContentType(response.headers.get("content-type"));
  return isAllowedStaticContentType(pathname, contentType);
}

const OFFLINE_HTML = \`<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>目前離線｜FOOTBALL 101</title>
<style>
  body{margin:0;min-height:100svh;display:grid;place-items:center;padding:1.5rem;background:#0b2019;color:#f7f5ef;font-family:system-ui,-apple-system,"Noto Sans TC",sans-serif}
  main{max-width:28rem;padding:2rem;border:1px solid rgba(255,255,255,.22);background:#102a21;line-height:1.7}
  h1{margin:0 0 .75rem;font-size:1.35rem}
  p{margin:0 0 1.25rem;color:#d7e3dc;font-size:.95rem}
  button{padding:.65rem 1.2rem;border:1px solid #8ec2a7;background:#173f31;color:#fff;font:inherit;font-weight:700;cursor:pointer}
</style>
</head>
<body>
<main>
  <h1>目前處於離線狀態</h1>
  <p>台灣足球人（FOOTBALL 101）為確保賽程與新聞狀態即時一致，不快取動態資料頁。請於恢復網路連線後重新整理。</p>
  <button type="button" onclick="location.reload()">重新連線載入</button>
</main>
</body>
</html>\`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then(async (cache) => {
        for (const assetPath of PRECACHE_URLS) {
          try {
            const response = await fetch(assetPath, { cache: "no-cache" });
            if (isSafeStaticResponse(response, assetPath)) {
              await cache.put(assetPath, response.clone());
            } else {
              await cache.delete(assetPath);
            }
          } catch {
            // Skip failed precache entry without aborting install
          }
        }
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== STATIC_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Explicitly bypass RSC requests (?_rsc=, RSC: 1 header, .rsc), API, admin,
  // image transforms, and all /assets/* paths.
  if (
    url.searchParams.has("_rsc") ||
    (request.headers && request.headers.get("rsc") === "1") ||
    NEVER_CACHE_RE.test(url.pathname)
  ) {
    return;
  }

  // Navigation requests: strictly network-first, never stored in cache.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(OFFLINE_HTML, {
            status: 503,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "private, no-store",
            },
          }),
      ),
    );
    return;
  }

  // Controlled static shell assets only: revalidated network-first (zero cache-first locking).
  if (!REVALIDATED_STATIC_ASSET_RE.test(url.pathname)) return;

  event.respondWith(
    fetch(request, { cache: "no-cache" })
      .then(async (response) => {
        try {
          const cache = await caches.open(STATIC_CACHE);
          if (isSafeStaticResponse(response, url.pathname)) {
            await cache.put(request, response.clone());
          } else {
            await cache.delete(request);
          }
        } catch {
          // Ignore cache storage errors
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        return new Response(null, {
          status: 503,
          headers: { "Cache-Control": "private, no-store" },
        });
      }),
  );
});
`;

export function serveServiceWorkerResponse(method: string): Response {
  const headers = {
    "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": "no-cache",
    "Service-Worker-Allowed": "/",
    "X-Content-Type-Options": "nosniff",
  };
  return new Response(method === "HEAD" ? null : SERVICE_WORKER_SOURCE, {
    status: 200,
    headers,
  });
}

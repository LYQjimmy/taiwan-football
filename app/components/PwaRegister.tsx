"use client";

import { useEffect } from "react";

/**
 * Registers the static-only PWA service worker (`/sw.js`) on secure origins.
 * Fails silently when unsupported or unavailable so SSR/RSC and no-store
 * pages are never blocked.
 */
export function PwaRegister() {
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      !("serviceWorker" in navigator) ||
      !window.isSecureContext
    ) {
      return;
    }
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => undefined);
  }, []);

  return null;
}

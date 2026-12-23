import { Miniflare, convertV4MiniflareOptions } from "miniflare";

// Use Miniflare's supported converter to keep the existing isolated D1,
// loopback, service binding and outbound policy across the v5 API change.
export function localRuntime(options) {
  return new Miniflare(convertV4MiniflareOptions(options));
}

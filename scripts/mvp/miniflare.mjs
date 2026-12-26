import { Miniflare, convertV4MiniflareOptions } from "miniflare";

// Use Miniflare's supported converter to keep the existing isolated D1,
// loopback, service binding and outbound policy across the v5 API change.
export function localRuntime(options) {
  // The v5 converter drops d1Persist. Explicitly preserve local recovery
  // directories across restarts, leaving all other tests ephemeral.
  const { d1Persist, ...rest } = options;
  const config = convertV4MiniflareOptions(rest);
  if (typeof d1Persist === "string") config.resourcePersistencePath = d1Persist;
  return new Miniflare(config);
}

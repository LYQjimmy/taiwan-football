// Pure, shared rules for the opt-in RPL-02 single-source protocol.
// No server-only import: the scheduled sidecar Worker and the site validate
// the same environment policy and agreement headers before any provider call.
export const NEWS_DUAL_PROTOCOL = 2 as const;
export const NEWS_SINGLE_SOURCE_PROTOCOL = 3 as const;
export type NewsProtocol = typeof NEWS_DUAL_PROTOCOL | typeof NEWS_SINGLE_SOURCE_PROTOCOL;

export const NEWS_PROTOCOL_HEADER = "x-news-protocol";
export const NEWS_GRANT_REF_HEADER = "x-news-grant-ref";
export const NEWS_GRANT_UNTIL_HEADER = "x-news-grant-until";

export const NEWS_SINGLE_SOURCE_MODE = "433" as const;
export const NEWS_SINGLE_SOURCE_ENV_KEYS = [
  "NEWS_SINGLE_SOURCE_MODE",
  "NEWS_SINGLE_SOURCE_GRANT_REF",
  "NEWS_SINGLE_SOURCE_GRANT_UNTIL",
] as const;

export const DUAL_NEWS_SOURCES = ["433", "fabriziorom"] as const;
export const SINGLE_NEWS_SOURCES = ["433"] as const;
export type NewsSource = (typeof DUAL_NEWS_SOURCES)[number];

export type SingleSourcePolicy = {
  mode: typeof NEWS_SINGLE_SOURCE_MODE;
  grantRef: string;
  grantUntil: string;
};

export type SingleSourceEnv = {
  NEWS_SINGLE_SOURCE_MODE?: string;
  NEWS_SINGLE_SOURCE_GRANT_REF?: string;
  NEWS_SINGLE_SOURCE_GRANT_UNTIL?: string;
};

export type SingleSourcePolicyResult =
  | { status: "disabled" }
  | { status: "invalid"; reason: "partial_configuration" | "mode_invalid" | "grant_ref_invalid" | "grant_until_invalid" | "grant_expired" }
  | { status: "active"; policy: SingleSourcePolicy };

// Any configured single-source variable opts the process into this policy.
// A partial, malformed or expired policy fails closed; it never falls back to
// the legacy dual-source protocol. No variables at all keeps protocol 2.
export function singleSourcePolicy(
  env: SingleSourceEnv | Record<string, unknown> | undefined,
  now = Date.now(),
): SingleSourcePolicyResult {
  const scoped = env ?? {};
  const configured = NEWS_SINGLE_SOURCE_ENV_KEYS.filter((key) => scoped[key] !== undefined).length;
  if (!configured) return { status: "disabled" };
  if (configured !== NEWS_SINGLE_SOURCE_ENV_KEYS.length) {
    return { status: "invalid", reason: "partial_configuration" };
  }
  if (scoped.NEWS_SINGLE_SOURCE_MODE !== NEWS_SINGLE_SOURCE_MODE) {
    return { status: "invalid", reason: "mode_invalid" };
  }
  const grantRef = scoped.NEWS_SINGLE_SOURCE_GRANT_REF;
  if (typeof grantRef !== "string" || !/^[A-Za-z0-9_-]{6,80}$/.test(grantRef)) {
    return { status: "invalid", reason: "grant_ref_invalid" };
  }
  const grantUntil = scoped.NEWS_SINGLE_SOURCE_GRANT_UNTIL;
  if (typeof grantUntil !== "string") return { status: "invalid", reason: "grant_until_invalid" };
  const end = Date.parse(grantUntil);
  if (!Number.isFinite(end) || new Date(end).toISOString() !== grantUntil) {
    return { status: "invalid", reason: "grant_until_invalid" };
  }
  if (end <= now) return { status: "invalid", reason: "grant_expired" };
  return { status: "active", policy: { mode: NEWS_SINGLE_SOURCE_MODE, grantRef, grantUntil } };
}

export function sourcesForProtocol(protocol: NewsProtocol): readonly NewsSource[] {
  return protocol === NEWS_SINGLE_SOURCE_PROTOCOL ? SINGLE_NEWS_SOURCES : DUAL_NEWS_SOURCES;
}

export type ProtocolResolution =
  | { ok: true; protocol: typeof NEWS_DUAL_PROTOCOL }
  | { ok: true; protocol: typeof NEWS_SINGLE_SOURCE_PROTOCOL; policy: SingleSourcePolicy }
  | { ok: false; status: 400 | 403; error: "protocol_required" | "single_source_policy_invalid" | "grant_required" };

// State and ingest endpoints share this exact agreement gate. The sidecar
// must send the same grant reference and expiry as the site configuration.
export function protocolForRequest(
  headers: Headers,
  env: SingleSourceEnv | Record<string, unknown> | undefined,
  now = Date.now(),
): ProtocolResolution {
  const resolved = singleSourcePolicy(env, now);
  if (resolved.status === "invalid") {
    return { ok: false, status: 403, error: "single_source_policy_invalid" };
  }
  const header = headers.get(NEWS_PROTOCOL_HEADER);
  if (resolved.status === "active") {
    if (header !== String(NEWS_SINGLE_SOURCE_PROTOCOL)) {
      return { ok: false, status: 400, error: "protocol_required" };
    }
    if (headers.get(NEWS_GRANT_REF_HEADER) !== resolved.policy.grantRef ||
        headers.get(NEWS_GRANT_UNTIL_HEADER) !== resolved.policy.grantUntil) {
      return { ok: false, status: 403, error: "grant_required" };
    }
    return { ok: true, protocol: NEWS_SINGLE_SOURCE_PROTOCOL, policy: resolved.policy };
  }
  if (header !== String(NEWS_DUAL_PROTOCOL)) {
    return { ok: false, status: 400, error: "protocol_required" };
  }
  return { ok: true, protocol: NEWS_DUAL_PROTOCOL };
}

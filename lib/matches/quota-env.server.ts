import "server-only";

type QuotaRuntimeEnv = Record<string, string | undefined>;

/**
 * Read the deployment environment at request time. Cloudflare exposes bindings
 * and vars through `cloudflare:workers`; the local/Node path falls back to
 * `process.env` exactly like the existing auth and news modules. Values are
 * never cached across requests: governance can be enabled or disabled by the
 * deployment without a code change.
 */
export async function quotaRuntimeEnv(): Promise<QuotaRuntimeEnv> {
  try {
    const { env } = await import("cloudflare:workers");
    return env as QuotaRuntimeEnv;
  } catch {
    return process.env as QuotaRuntimeEnv;
  }
}

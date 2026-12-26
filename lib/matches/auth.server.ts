import {
  matchGrantProvider,
  type MatchRelease,
  type MatchSyncProvider,
} from "../mvp-release";
import { withinBudget, type BudgetEnv } from "./mvp-budget";
import "server-only";

type MatchEnv = MatchRelease & BudgetEnv & {
  MATCHES_SIDECAR_TOKEN?: string;
};

async function expectedToken(expectedProvider?: MatchSyncProvider) {
  try {
    const { env } = await import("cloudflare:workers");
    const matchEnv = env as MatchEnv & { DB?: D1Database };
    const granted = matchGrantProvider(matchEnv);
    if (!granted) return null;
    if (expectedProvider && granted !== expectedProvider) return null;
    if (granted === "api-football" && !withinBudget(matchEnv)) return null;
    if (matchEnv.DB) {
      const revoked = await matchEnv.DB.prepare(`
        SELECT 1 AS revoked
        FROM pipeline_leases
        WHERE lease_name = ? AND (expires_at IS NULL OR expires_at > ?)
        LIMIT 1
      `).bind(`matches-grant-revoked:${granted}`, new Date().toISOString()).first<{ revoked: number }>();
      if (revoked) return null;
    }
    return matchEnv.MATCHES_SIDECAR_TOKEN?.trim() || null;
  } catch {
    return process.env.MATCHES_SIDECAR_TOKEN?.trim() || null;
  }
}

export async function activeProductionMatchGrantProvider(): Promise<MatchSyncProvider | null | undefined> {
  try {
    const { env } = await import("cloudflare:workers");
    const matchEnv = env as MatchEnv;
    if (matchEnv.MVP_STAGE !== "production") return undefined;
    return matchGrantProvider(matchEnv);
  } catch {
    return undefined;
  }
}

async function digest(value: string) {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
}

export async function isAuthorizedMatchSidecar(
  request: Request,
  expectedProvider?: MatchSyncProvider,
) {
  const token = await expectedToken(expectedProvider);
  const authorization = request.headers.get("authorization");
  if (!token || !authorization?.startsWith("Bearer ")) return false;

  const supplied = authorization.slice("Bearer ".length).trim();
  if (!supplied) return false;
  const [expectedDigest, suppliedDigest] = await Promise.all([
    digest(token),
    digest(supplied),
  ]);

  let difference = expectedDigest.length ^ suppliedDigest.length;
  for (let index = 0; index < expectedDigest.length; index += 1) {
    difference |= expectedDigest[index] ^ (suppliedDigest[index] ?? 0);
  }
  return difference === 0;
}


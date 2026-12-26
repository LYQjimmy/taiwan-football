import {
  matchGrantProvider,
  type MatchRelease,
  type MatchSyncProvider,
} from "../mvp-release";
import { withinBudget, type BudgetEnv } from "./mvp-budget";
import "server-only";

type MatchEnv = MatchRelease & BudgetEnv & {
  MATCHES_SIDECAR_TOKEN?: string;
  DB?: D1Database;
};

async function loadWorkerEnv(): Promise<MatchEnv | null> {
  try {
    const { env } = await import("cloudflare:workers");
    return env as MatchEnv;
  } catch {
    return null;
  }
}

export async function resolveExpectedMatchSidecarToken(
  matchEnv: MatchEnv,
  expectedProvider?: MatchSyncProvider,
  nowIso: string = new Date().toISOString(),
): Promise<string | null> {
  const granted = matchGrantProvider(matchEnv, Date.parse(nowIso));
  if (!granted) return null;
  if (expectedProvider && granted !== expectedProvider) return null;
  if (granted === "api-football" && !withinBudget(matchEnv)) return null;
  // Fail closed when the D1 binding is absent: never skip revocation checks.
  if (!matchEnv.DB) return null;
  try {
    const revoked = await matchEnv.DB.prepare(`
      SELECT 1 AS revoked
      FROM pipeline_leases
      WHERE lease_name = ? AND (expires_at IS NULL OR expires_at > ?)
      LIMIT 1
    `).bind(`matches-grant-revoked:${granted}`, nowIso).first<{ revoked: number }>();
    if (revoked) return null;
  } catch {
    // Fail closed on any D1 error: never fall back to process.env.
    return null;
  }
  return matchEnv.MATCHES_SIDECAR_TOKEN?.trim() || null;
}

async function expectedToken(expectedProvider?: MatchSyncProvider) {
  const matchEnv = await loadWorkerEnv();
  if (!matchEnv) {
    return process.env.MATCHES_SIDECAR_TOKEN?.trim() || null;
  }
  return resolveExpectedMatchSidecarToken(matchEnv, expectedProvider);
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


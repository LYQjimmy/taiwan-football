import "server-only";

type MatchEnv = {
  MATCHES_SIDECAR_TOKEN?: string;
};

async function expectedToken() {
  try {
    const { env } = await import("cloudflare:workers");
    return (env as MatchEnv).MATCHES_SIDECAR_TOKEN?.trim() || null;
  } catch {
    return process.env.MATCHES_SIDECAR_TOKEN?.trim() || null;
  }
}

async function digest(value: string) {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
}

export async function isAuthorizedMatchSidecar(request: Request) {
  const token = await expectedToken();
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


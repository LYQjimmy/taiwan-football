import "server-only";
import { liveExpiry, sqlNow } from "../news/observation-sql";
import type { Lease } from "../news/write-fence.server";

export type AdminEnv = {
  DB: D1Database;
  MVP_STAGE?: string;
  REL_ADMIN_ORIGIN?: string;
  REL_ADMIN_ISSUER?: string;
  REL_ADMIN_AUD?: string;
  REL_ADMIN_JWKS?: string;
  REL_ADMIN_SUBJECTS?: string;
};

function bytes(segment: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw Error("invalid_identity");
  return Uint8Array.from(atob(segment.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
}
const parse = (segment: string) => JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes(segment)));

// Locally pinned Access public keys only. Never follow a token-supplied URL.
async function identity(request: Request, env: AdminEnv) {
  const { REL_ADMIN_ORIGIN: origin, REL_ADMIN_ISSUER: issuer, REL_ADMIN_AUD: aud } = env;
  if (env.MVP_STAGE !== "production" || !origin || !issuer || !aud ||
      !/^https:\/\/[a-z0-9.-]+$/.test(origin) || new URL(request.url).origin !== origin ||
      !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) || !/^[a-f0-9]{64}$/.test(aud)) return null;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || token.length > 8192) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const h = parse(header);
  if (h.alg !== "RS256" || h.typ !== "JWT" || typeof h.kid !== "string" || !h.kid || h.crit) return null;
  const keys = JSON.parse(env.REL_ADMIN_JWKS ?? "{}").keys;
  if (!Array.isArray(keys)) return null;
  const matching = keys.filter(k => k.kid === h.kid && k.kty === "RSA" && k.alg === "RS256" && !k.d);
  if (matching.length !== 1) return null;
  const key = await crypto.subtle.importKey("jwk", matching[0],
    {name:"RSASSA-PKCS1-v1_5", hash:"SHA-256"}, false, ["verify"]);
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, bytes(signature),
    new TextEncoder().encode(header + "." + payload))) return null;
  const c = parse(payload);
  const now = Math.floor(Date.now()/1000);
  if (c.iss !== issuer || c.type !== "app" || !Array.isArray(c.aud) || !c.aud.includes(aud) ||
      typeof c.email !== "string" || !c.email || typeof c.identity_nonce !== "string" || !c.identity_nonce ||
      typeof c.sub !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(c.sub) ||
      !env.REL_ADMIN_SUBJECTS?.split(",").includes(c.sub) ||
      ![c.exp,c.iat,c.nbf].every(Number.isSafeInteger) || c.iat > now || c.nbf > now ||
      c.exp <= now || c.exp - c.iat > 3600) return null;
  return {subject:c.sub as string, expiry:new Date(c.exp*1000).toISOString()};
}

// Each request owns a new, short lease. Only a separately provisioned live
// D1 grant can mint it. A replaced grant cannot complete the old operation.
export async function acquireAdmin(request: Request, env: AdminEnv): Promise<Lease | null> {
  const proof = await identity(request, env).catch(() => null);
  if (!proof) return null;
  const principalName = "rel-admin:" + proof.subject;
  const owner = crypto.randomUUID();
  const result = await env.DB.prepare(`INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at)
    SELECT 'news-admin',?,${sqlNow},min(expires_at,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 seconds'))
    FROM pipeline_leases WHERE lease_name=? AND length(owner_token)>=32 AND ${liveExpiry()} AND ?>${sqlNow}
    ON CONFLICT(lease_name) DO UPDATE SET owner_token=excluded.owner_token,
      acquired_at=excluded.acquired_at,expires_at=excluded.expires_at WHERE NOT ${liveExpiry("pipeline_leases")}
    RETURNING (SELECT owner_token FROM pipeline_leases WHERE lease_name=?) AS generation`)
    .bind(owner,proof.expiry,principalName,proof.expiry,principalName).first<{generation:string}>();
  if (!result?.generation) return null;
  return {name:"news-admin",owner,principal:{name:principalName,owner:result.generation}};
}

export async function stillAdmin(db: D1Database, lease: Lease) {
  if (!lease.principal) return false;
  return !!await db.prepare(`SELECT 1 FROM pipeline_leases a JOIN pipeline_leases p
    ON p.lease_name=? AND p.owner_token=? AND ${liveExpiry("p")}
    WHERE a.lease_name='news-admin' AND a.owner_token=? AND ${liveExpiry("a")}`)
    .bind(lease.principal.name,lease.principal.owner,lease.owner).first();
}

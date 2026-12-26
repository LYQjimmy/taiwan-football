import {
  activeProductionMatchGrantProvider,
  isAuthorizedMatchSidecar,
} from "../../../../../lib/matches/auth.server";
import { liveMatchesNowIso } from "../../../../../lib/matches/clock.server";
import {
  MatchIngestError,
  ingestMatchSync,
} from "../../../../../lib/matches/ingest.server";
import { parseMatchSyncPayload } from "../../../../../lib/matches/normalize";
import { resolveQuotaGovernanceSettings } from "../../../../../lib/matches/quota-config";
import { quotaRuntimeEnv } from "../../../../../lib/matches/quota-env.server";

const noStoreHeaders = { "cache-control": "no-store" };

export async function POST(request: Request) {
  if (!(await isAuthorizedMatchSidecar(request))) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: noStoreHeaders });
  }
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > 2_000_000) {
    return Response.json({ error: "payload_too_large" }, { status: 413, headers: noStoreHeaders });
  }

  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > 2_000_000) {
      return Response.json({ error: "payload_too_large" }, { status: 413, headers: noStoreHeaders });
    }
    const payload = parseMatchSyncPayload(JSON.parse(text));
    const grantedProvider = await activeProductionMatchGrantProvider();
    if (grantedProvider === null) {
      return Response.json({ error: "source_grant_expired" }, { status: 403, headers: noStoreHeaders });
    }
    if (grantedProvider === "football-data") {
      const hasApiFootball =
        payload.requestCounts.apiFootball > 0 ||
        payload.results.some((result) => result.provider === "api_football");
      if (hasApiFootball) {
        return Response.json({ error: "provider_not_granted" }, { status: 403, headers: noStoreHeaders });
      }
    } else if (grantedProvider === "api-football") {
      const hasFootballData =
        payload.requestCounts.footballData > 0 ||
        payload.results.some((result) => result.provider === "football_data" && result.supported);
      if (hasFootballData) {
        return Response.json({ error: "provider_not_granted" }, { status: 403, headers: noStoreHeaders });
      }
    }
    // Governance is resolved server-side per request; a caller can never turn
    // it on or off through the payload.
    const governance = resolveQuotaGovernanceSettings(await quotaRuntimeEnv());
    const result = await ingestMatchSync(payload, {
      governance,
      // G-06: read the live clock inside the operation, not at request start.
      now: () => liveMatchesNowIso(),
    });
    return Response.json({ ok: true, ...result }, { headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof MatchIngestError) {
      return Response.json(
        { error: error.code },
        { status: error.status, headers: noStoreHeaders },
      );
    }
    const status = error instanceof SyntaxError ||
      (error instanceof Error && error.message === "invalid_sync_payload")
      ? 400
      : 500;
    return Response.json(
      { error: status === 400 ? "invalid_sync_payload" : "ingest_failed" },
      { status, headers: noStoreHeaders },
    );
  }
}

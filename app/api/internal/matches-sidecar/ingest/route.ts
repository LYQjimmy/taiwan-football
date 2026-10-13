import { isAuthorizedMatchSidecar } from "../../../../../lib/matches/auth.server";
import { ingestMatchSync } from "../../../../../lib/matches/ingest.server";
import { parseMatchSyncPayload } from "../../../../../lib/matches/normalize";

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
    const result = await ingestMatchSync(payload);
    return Response.json({ ok: true, ...result }, { headers: noStoreHeaders });
  } catch (error) {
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

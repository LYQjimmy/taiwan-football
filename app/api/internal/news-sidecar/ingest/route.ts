import { getD1 } from "../../../../../db";
import { authorizeDispatch, authorizeSidecar, authorizeSidecarProtocol, prepareArticleEvidence, finishSidecarCycle, prepareSidecarCycle, readSidecarJson } from "../../../../../lib/news/sidecar.server";

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

function failure(error: unknown): Response {
  const code = error instanceof Error ? error.message : "invalid_request";
  if (code === "payload_too_large") return Response.json({ error: code }, { status: 413, headers: HEADERS });
  if (code === "content_type_invalid") return Response.json({ error: code }, { status: 415, headers: HEADERS });
  if (code === "single_source_policy_invalid") return Response.json({ error: code }, { status: 403, headers: HEADERS });
  if (code === "lease_invalid" || code === "run_not_claimed") return Response.json({ error: code }, { status: 409, headers: HEADERS });
  return Response.json({ error: ["json_invalid", "schema_invalid"].includes(code) ? code : "invalid_request" }, { status: 400, headers: HEADERS });
}

export async function POST(request: Request) {
  const auth = await authorizeSidecar(request);
  if (auth) return Response.json({ error: auth === 401 ? "unauthorized" : "forbidden" }, { status: auth, headers: HEADERS });
  const protocol = await authorizeSidecarProtocol(request);
  if (!protocol.ok) return Response.json({ error: protocol.error }, { status: protocol.status, headers: HEADERS });
  try {
    const body = await readSidecarJson(request);
    const action = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).action : null;
    let result;
    switch (action) {
      case "authorize": result = await authorizeDispatch(body, await getD1()); break;
      case "prepare": result = await prepareSidecarCycle(body, await getD1()); break;
      case "evidence": result = await prepareArticleEvidence(body, await getD1()); break;
      case "results": result = await finishSidecarCycle(body, await getD1()); break;
      default: throw new Error("schema_invalid");
    }
    return Response.json({ status: "ok", result }, { status: 200, headers: HEADERS });
  } catch (error) {
    return failure(error);
  }
}

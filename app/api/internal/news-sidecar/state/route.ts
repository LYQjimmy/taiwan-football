import { getD1 } from "../../../../../db";
import { acquireSidecarState, authorizeSidecar, authorizeSidecarProtocol } from "../../../../../lib/news/sidecar.server";

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

export async function GET(request: Request) {
  const auth = await authorizeSidecar(request);
  if (auth) return Response.json({ error: auth === 401 ? "unauthorized" : "forbidden" }, { status: auth, headers: HEADERS });
  if (new URL(request.url).search) return Response.json({ error: "query_not_allowed" }, { status: 400, headers: HEADERS });
  const protocol = await authorizeSidecarProtocol(request);
  if (!protocol.ok) return Response.json({ error: protocol.error }, { status: protocol.status, headers: HEADERS });
  const state = await acquireSidecarState(await getD1(), protocol);
  if (!state) return Response.json({ status: "busy" }, { status: 409, headers: HEADERS });
  return Response.json({ status: "ok", ...state }, { status: 200, headers: HEADERS });
}

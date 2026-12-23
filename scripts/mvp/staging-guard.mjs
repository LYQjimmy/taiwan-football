import { createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const workers = Object.freeze({
  site: "tw-football-mvp-staging",
  matches: "tw-football-mvp-staging-matches",
  news: "tw-football-mvp-staging-news",
});
export const databaseName = "tw-football-mvp-staging-db";
export const localId = "00000000-0000-4000-8000-000000000000";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const roles = Object.keys(workers);
const minute = 60_000;

function requireCheck(ok, reason) {
  if (!ok) throw new Error("Staging refused: " + reason);
}

export function checkBuild(build, ref, now) {
  requireCheck(build?.commit === ref.commit && /^[a-f0-9]{40}$/.test(ref.commit)
    && build.branch === ref.branch && !!ref.branch, "commit or branch");
  requireCheck(Number.isSafeInteger(build.builtAt) && build.builtAt <= now
    && now - build.builtAt < 60 * minute, "build age");
  requireCheck(hex.test(build.digest), "package digest");
}

export function checkPins(pins) {
  requireCheck(typeof pins?.accountId==="string" && /^[a-f0-9]{32}$/.test(pins.accountId)
    && typeof pins.databaseId==="string" && uuid.test(pins.databaseId)
    && pins.databaseId !== localId && !!pins.approvalKeySpki, "missing trusted identity");
}

export function checkApproval({ pins, request, build, ref, envelope }, now) {
  checkPins(pins);
  checkBuild(build, ref, now);
  requireCheck(ref.branch !== "HEAD", "detached remote release");
  const { action, target, version } = request;
  requireCheck(roles.includes(target) && ["deploy","rollback","migrate"].includes(action)
    && (action !== "migrate" || target === "site")
    && (action === "rollback" ? uuid.test(version) : version === null), "command");
  const key = createPublicKey({key:Buffer.from(pins.approvalKeySpki,"base64"),type:"spki",format:"der"});
  requireCheck(key.asymmetricKeyType === "ed25519" && typeof envelope?.payload === "string"
    && verify(null,Buffer.from(envelope.payload),key,Buffer.from(envelope.signature,"base64")), "signature");
  const approval = JSON.parse(envelope.payload);
  const { issuedAt, expiresAt, versions } = approval;
  requireCheck(approval.repository === "LYQjimmy/taiwan-football" && approval.stage === "staging"
    && isDeepStrictEqual(approval.request,request) && isDeepStrictEqual(approval.build,build), "approval mismatch");
  requireCheck(approval.accountId === pins.accountId && approval.databaseId === pins.databaseId
    && approval.databaseName === databaseName && isDeepStrictEqual(approval.workers,workers), "identity mismatch");
  requireCheck(Number.isSafeInteger(issuedAt) && Number.isSafeInteger(expiresAt)
    && build.builtAt <= issuedAt && issuedAt <= now && now < expiresAt
    && expiresAt - issuedAt <= 10 * minute, "approval time");
  requireCheck(roles.every(role=>typeof versions?.[role]==="string" && uuid.test(versions[role])) && Object.keys(versions).length === roles.length
    && version !== versions[target], "approved versions");
  // A Workers API response alone cannot establish zero incremental charges.
  // Require an explicit, time-bounded human attestation in the signed payload.
  requireCheck(isDeepStrictEqual(approval.budget, {
    workersFree:true, d1Free:true, headroomConfirmed:true, noPaidExtras:true, maxAdditionalTwd:0
  }), "free conditions");
  return versions;
}

// Only account-scoped GETs. No URL supplied by a response or by the CLI is followed.
export async function readOwnership(pins, versions, request, get) {
  const root = "/accounts/" + pins.accountId;
  const account = await get(root);
  requireCheck(account?.id === pins.accountId, "account ownership");
  const database = await get(root + "/d1/database/" + pins.databaseId);
  requireCheck(database?.uuid === pins.databaseId && database.name === databaseName, "D1 ownership");

  for (const role of roles) {
    const path = root + "/workers/scripts/" + workers[role];
    const { deployments } = await get(path + "/deployments");
    requireCheck(Array.isArray(deployments) && deployments.length > 0, "missing deployment");
    const dates = deployments.map(d=>Date.parse(d.created_on));
    const latest = Math.max(...dates);
    requireCheck(Number.isFinite(latest) && dates.filter(t=>t===latest).length === 1, "ambiguous deployment");
    const active = deployments[dates.indexOf(latest)].versions;
    requireCheck(active?.length === 1 && active[0].percentage === 100
      && active[0].version_id === versions[role], "active Worker version");
    const domain = await get(path + "/subdomain");
    requireCheck(domain?.enabled === false && domain.previews_enabled === false, "public Worker");
    requireCheck(isDeepStrictEqual((await get(path + "/schedules"))?.schedules,[]), "Cron");
    const ids = [versions[role]];
    if (request.action === "rollback" && request.target === role) ids.push(request.version);
    for (const id of ids) {
      const version = await get(path + "/versions/" + id);
      requireCheck(version?.id === id && Array.isArray(version.resources?.bindings), "Worker ownership");
      const bindings = version.resources.bindings;
      const db = bindings.filter(b=>b.type === "d1");
      requireCheck(role === "site" ? db.length === 1 && db[0].name === "DB" && db[0].id === pins.databaseId
        : db.length === 0, "Worker D1 binding");
      requireCheck(bindings.every(b=>["plain_text","d1","images","assets"].includes(b.type)), "unexpected binding");
    }
  }
}

export function readOnlyClient(token, transport = fetch) {
  requireCheck(!!token, "missing read-only credential");
  return async path => {
    const response = await transport("https://api.cloudflare.com/client/v4" + path,{
      method:"GET",redirect:"error",signal:AbortSignal.timeout(10_000),
      headers:{Authorization:"Bearer " + token},
    });
    requireCheck(response.status === 200, "resource lookup");
    const body = await response.json();
    requireCheck(body?.success === true && body.result && !body.errors?.length, "resource lookup");
    return body.result;
  };
}

// No CLI mock switch. Tests inject an in-memory reader and a recording callback.
export async function guardedRun(input, { get, recheck, invoke, clock = Date.now }) {
  const versions = checkApproval(input,clock());
  await readOwnership(input.pins,versions,input.request,get);
  const fresh = await recheck();
  checkApproval({...input,...fresh},clock());
  return invoke();
}

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PROHIBITED_RE = /\bfabrizio[\s_-]*romano\b|\bfabriziorom\b/i;
const STRICT_HTTPS_RAW_RE = /^https:\/\/[^/?#@\\]+(?:[/?#]|$)/;
const FORBIDDEN_TEST_KEYS = new Set([
  "mockPayload",
  "simulateGemini429",
  "nowMs",
  "fakeNow",
  "overrideTime",
  "allowMockPayload",
]);

function isStrictHttpsUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) return false;
  if (raw !== raw.trim() || /\s/.test(raw)) return false;
  if (!STRICT_HTTPS_RAW_RE.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === "https:" &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.hostname.includes(".") &&
      !parsed.hostname.startsWith(".") &&
      !parsed.hostname.endsWith(".") &&
      !parsed.hostname.includes("..")
    );
  } catch {
    return false;
  }
}

function containsProhibitedOrForbidden(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return null;
  if (typeof value === "string") {
    return PROHIBITED_RE.test(value) ? "prohibited_source_fabrizio_romano" : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = containsProhibitedOrForbidden(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_TEST_KEYS.has(k)) {
        return `forbidden_test_field:${k}`;
      }
      const hit = containsProhibitedOrForbidden(v, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export function parseAndValidateNewsSyncJobs(rawJson) {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    throw new Error("missing_news_sync_jobs_json");
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("invalid_news_sync_jobs_json");
  }
  const jobs = Array.isArray(parsed) ? parsed : parsed?.jobs;
  if (!Array.isArray(jobs) || jobs.length === 0 || jobs.length > 20) {
    throw new Error("invalid_news_sync_jobs_count");
  }
  const normalized = [];
  for (const job of jobs) {
    if (!job || typeof job !== "object" || Array.isArray(job)) {
      throw new Error("invalid_news_sync_job_entry");
    }
    const violation = containsProhibitedOrForbidden(job);
    if (violation) {
      throw new Error(violation);
    }
    if (typeof job.sourceId !== "string" || !/^[a-z0-9_-]{2,64}$/.test(job.sourceId)) {
      throw new Error(`invalid_source_id:${String(job.sourceId ?? "")}`);
    }
    if (!job.request || typeof job.request !== "object" || Array.isArray(job.request)) {
      throw new Error(`missing_job_request:${job.sourceId}`);
    }
    normalized.push({
      sourceId: job.sourceId,
      request: {
        ...job.request,
        sourceId: job.sourceId,
      },
    });
  }
  return normalized;
}

/**
 * Strictly evaluates the HTTP response from `/api/internal/news-intel/ingest`
 * to eliminate false-green runs where HTTP 200 masks partial or total provider
 * fetch failures or Gemini quota halts.
 */
export function evaluateNewsSyncResponse({ status, body, requestedCount }) {
  const providerResults = Array.isArray(body?.providerResults)
    ? body.providerResults
    : [];
  const succeeded = providerResults.filter((r) => r && r.ok === true);
  const failed = providerResults.filter((r) => !r || r.ok !== true);
  const quotaHalted = body?.quotaHalted === true;
  const reasons = [];

  if (status !== 200) reasons.push(`http_status_${status}`);
  if (body?.ok !== true) reasons.push("body_ok_not_true");
  if (requestedCount <= 0) reasons.push("zero_requested_jobs");
  if (providerResults.length !== requestedCount) {
    reasons.push(`provider_result_count_mismatch:${providerResults.length}/${requestedCount}`);
  }
  if (failed.length > 0) {
    reasons.push(
      `provider_failures:${failed
        .map((f) => `${f?.sourceId ?? "unknown"}:${f?.error ?? "failed"}`)
        .join(",")}`,
    );
  }
  if (quotaHalted) reasons.push("quota_halted");

  return {
    passed: reasons.length === 0,
    summary: {
      httpStatus: status,
      ok: body?.ok === true,
      requestedJobs: requestedCount,
      succeededProviders: succeeded.length,
      failedProviders: failed.length,
      persistedCount: Number(body?.persistedCount ?? 0),
      rejectedCount: Number(body?.rejectedCount ?? 0),
      quotaHalted,
      reasons,
    },
  };
}

export async function runNewsSync(env = process.env, fetchImpl = fetch) {
  if (env.NEWS_SYNC_ENABLED !== "true") {
    return {
      skipped: true,
      passed: true,
      summary: {
        skipped: true,
        reason: "NEWS_SYNC_ENABLED is not 'true'",
      },
    };
  }

  const baseUrl = env.SITES_INTERNAL_BASE_URL ?? "";
  if (!isStrictHttpsUrl(baseUrl)) {
    throw new Error("invalid_sites_internal_base_url");
  }
  const token = env.NEWS_SIDECAR_TOKEN ?? "";
  if (typeof token !== "string" || token.length < 16) {
    throw new Error("invalid_news_sidecar_token");
  }

  const jobs = parseAndValidateNewsSyncJobs(env.NEWS_SYNC_JOBS_JSON);
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/api/internal/news-intel/ingest`;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jobs }),
    redirect: "error",
  });

  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  const verdict = evaluateNewsSyncResponse({
    status: response.status,
    body,
    requestedCount: jobs.length,
  });

  return {
    skipped: false,
    passed: verdict.passed,
    summary: verdict.summary,
  };
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runNewsSync()
    .then((result) => {
      console.log(JSON.stringify(result.summary));
      if (!result.passed) {
        process.exitCode = 1;
      }
    })
    .catch((error) => {
      console.error(
        JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      process.exitCode = 1;
    });
}

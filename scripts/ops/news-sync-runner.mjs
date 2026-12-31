import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PROHIBITED_RE = /\bfabrizio[\s_-]*romano\b|\bfabriziorom\b/i;
const STRICT_HTTPS_RAW_RE = /^https:\/\/[^/?#@\\]+(?:[/?#]|$)/;
const SOURCE_ID_RE = /^[a-z0-9_-]{2,64}$/;
const FORBIDDEN_TEST_KEYS = new Set([
  "mockPayload",
  "simulateGemini429",
  "nowMs",
  "fakeNow",
  "overrideTime",
  "allowMockPayload",
]);

/**
 * P2-05: Strict closed allowlist of CI-safe error reason codes.
 * Raw upstream error strings are NEVER written directly to CI logs.
 */
export const CONTROLLED_SUMMARIZER_ERROR_CODES = Object.freeze([
  "missing_api_key",
  "invalid_model",
  "gemini_429",
  "gemini_http_5xx",
  "gemini_http_4xx",
  "gemini_network_error",
  "gemini_timeout",
  "gemini_payload_too_large",
  "gemini_invalid_output",
  "quota_exhausted",
]);

const SUMMARIZER_ERROR_CODE_SET = new Set(CONTROLLED_SUMMARIZER_ERROR_CODES);

export const CONTROLLED_ERROR_CODES = Object.freeze([
  "network_error",
  "http_4xx",
  "http_5xx",
  "http_unexpected",
  "invalid_json",
  "body_not_ok",
  "zero_jobs",
  "count_mismatch",
  "partial_failure",
  "quota_halted",
  "source_unknown",
  "adapter_missing",
  "upstream_error",
  "config_error",
  "prohibited_source",
  "summarizer_failed",
  ...CONTROLLED_SUMMARIZER_ERROR_CODES,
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
    return PROHIBITED_RE.test(value) ? "prohibited_source" : null;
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
        return "config_error";
      }
      const hit = containsProhibitedOrForbidden(v, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export function classifyHttpStatusCode(status) {
  if (typeof status !== "number" || !Number.isFinite(status)) return "http_unexpected";
  if (status >= 400 && status < 500) return "http_4xx";
  if (status >= 500 && status < 600) return "http_5xx";
  return "http_unexpected";
}

export function classifyProviderErrorCode(providerResult) {
  if (!providerResult || typeof providerResult !== "object") {
    return "upstream_error";
  }
  const httpStatus = providerResult.httpStatus;
  if (typeof httpStatus === "number" && httpStatus >= 400) {
    return classifyHttpStatusCode(httpStatus);
  }
  const rawErr =
    typeof providerResult.error === "string"
      ? providerResult.error.trim().toLowerCase()
      : "";
  if (rawErr === "source_unknown") return "source_unknown";
  if (rawErr === "adapter_missing") return "adapter_missing";
  if (rawErr.includes("quota") || rawErr.includes("429")) return "quota_halted";
  if (rawErr.includes("network") || rawErr.includes("timeout") || rawErr.includes("fetch")) {
    return "network_error";
  }
  if (rawErr.includes("json") || rawErr.includes("parse")) return "invalid_json";
  if (/4\d\d/.test(rawErr)) return "http_4xx";
  if (/5\d\d/.test(rawErr)) return "http_5xx";
  return "upstream_error";
}

export function classifyRunnerErrorCode(error) {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  if (msg === "prohibited_source" || msg.includes("prohibited_source")) {
    return "prohibited_source";
  }
  if (
    msg.startsWith("missing_") ||
    msg.startsWith("invalid_") ||
    msg.startsWith("forbidden_") ||
    msg === "config_error"
  ) {
    return "config_error";
  }
  if (msg === "network_error") return "network_error";
  return "network_error";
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
    if (typeof job.sourceId !== "string" || !SOURCE_ID_RE.test(job.sourceId)) {
      throw new Error("invalid_source_id");
    }
    if (!job.request || typeof job.request !== "object" || Array.isArray(job.request)) {
      throw new Error("missing_job_request");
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
 * P2-05: Emits ONLY controlled error codes in `reasons` and `failedProviderCodes`.
 */
export function evaluateNewsSyncResponse({
  status,
  body,
  requestedCount,
  invalidJson = false,
}) {
  const providerResults = Array.isArray(body?.providerResults)
    ? body.providerResults
    : [];
  const succeeded = providerResults.filter((r) => r && r.ok === true);
  const failed = providerResults.filter((r) => !r || r.ok !== true);
  const quotaHalted = body?.quotaHalted === true;
  const reasons = [];

  const summarizerFailedCount = Math.max(
    0,
    Number.isFinite(Number(body?.summarizerFailedCount))
      ? Number(body.summarizerFailedCount)
      : 0,
  );
  const rawSummarizerCodes = Array.isArray(body?.summarizerErrorCodes)
    ? body.summarizerErrorCodes
    : [];
  const summarizerErrorCodes = [
    ...new Set(
      rawSummarizerCodes.map((code) =>
        typeof code === "string" && SUMMARIZER_ERROR_CODE_SET.has(code)
          ? code
          : "upstream_error",
      ),
    ),
  ];

  if (status !== 200) reasons.push(classifyHttpStatusCode(status));
  if (invalidJson) reasons.push("invalid_json");
  if (!invalidJson && body?.ok !== true) reasons.push("body_not_ok");
  if (requestedCount <= 0) reasons.push("zero_jobs");
  if (!invalidJson && providerResults.length !== requestedCount) {
    reasons.push("count_mismatch");
  }
  if (failed.length > 0) {
    reasons.push("partial_failure");
  }
  if (quotaHalted) reasons.push("quota_halted");
  if (summarizerFailedCount > 0 || summarizerErrorCodes.length > 0) {
    reasons.push("summarizer_failed");
    for (const code of summarizerErrorCodes) {
      reasons.push(code);
    }
  }

  const failedProviderCodes = failed.map((f) => ({
    sourceId:
      typeof f?.sourceId === "string" && SOURCE_ID_RE.test(f.sourceId)
        ? f.sourceId
        : "unknown",
    code: classifyProviderErrorCode(f),
  }));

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
      summarizedCount: Number(body?.summarizedCount ?? 0),
      skippedAlreadySummarized: Number(body?.skippedAlreadySummarized ?? 0),
      pendingSummaryCount: Number(body?.pendingSummaryCount ?? 0),
      summarizerFailedCount,
      summarizerErrorCodes,
      quotaHalted,
      reasons: [...new Set(reasons)],
      failedProviderCodes,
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
        reason: "disabled",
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
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jobs }),
      redirect: "error",
    });
  } catch {
    return {
      skipped: false,
      passed: false,
      summary: {
        httpStatus: 0,
        ok: false,
        requestedJobs: jobs.length,
        succeededProviders: 0,
        failedProviders: jobs.length,
        persistedCount: 0,
        rejectedCount: 0,
        summarizedCount: 0,
        skippedAlreadySummarized: 0,
        pendingSummaryCount: 0,
        summarizerFailedCount: 0,
        summarizerErrorCodes: [],
        quotaHalted: false,
        reasons: ["network_error"],
        failedProviderCodes: [],
      },
    };
  }

  let body = null;
  let invalidJson = false;
  try {
    body = await response.json();
  } catch {
    body = null;
    invalidJson = true;
  }

  const verdict = evaluateNewsSyncResponse({
    status: response.status,
    body,
    requestedCount: jobs.length,
    invalidJson,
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
          errorCode: classifyRunnerErrorCode(error),
        }),
      );
      process.exitCode = 1;
    });
}

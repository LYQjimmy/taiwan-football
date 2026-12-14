export type GeminiErrorClass =
  | "request_invalid"
  | "authentication"
  | "permission"
  | "model_not_found"
  | "rate_limit"
  | "quota_exhausted"
  | "timeout"
  | "network"
  | "upstream_5xx"
  | "http_error"
  | "schema_invalid";

export type GeminiErrorMetadata = {
  httpStatus: number | null;
  googleCode: number | null;
  googleStatus: string | null;
  outputField?: import("../news/validation").NewsField;
  outputFailure?: import("./gemini-contract").OutputFailure;
};

export function safeGoogleStatus(value: unknown): string | null {
  return typeof value === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : null;
}

export function safeGoogleCode(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 999 ? value : null;
}

export function classifyGeminiHttpError(status: number, rateLimitReason: string | null): {
  errorClass: GeminiErrorClass;
  retryable: boolean;
} {
  if (status === 400) return { errorClass: "request_invalid", retryable: false };
  if (status === 401) return { errorClass: "authentication", retryable: false };
  if (status === 403) return { errorClass: "permission", retryable: false };
  if (status === 404) return { errorClass: "model_not_found", retryable: false };
  if (status === 408) return { errorClass: "timeout", retryable: true };
  if (status === 429) {
    return { errorClass: rateLimitReason === "quota" ? "quota_exhausted" : "rate_limit", retryable: true };
  }
  if (status >= 500 && status <= 599) return { errorClass: "upstream_5xx", retryable: true };
  return { errorClass: "http_error", retryable: false };
}

export function persistedGeminiError(errorClass: GeminiErrorClass, metadata: GeminiErrorMetadata): string {
  const fields: string[] = [errorClass];
  if (metadata.httpStatus !== null) fields.push(`http_${metadata.httpStatus}`);
  if (metadata.googleCode !== null) fields.push(`google_${metadata.googleCode}`);
  if (metadata.googleStatus !== null) fields.push(metadata.googleStatus);
  if (metadata.outputFailure) fields.push(metadata.outputFailure);
  if (metadata.outputField) fields.push(metadata.outputField);
  return fields.join(":");
}

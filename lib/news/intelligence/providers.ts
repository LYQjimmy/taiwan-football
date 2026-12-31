import {
  isAllowedSourceUrl,
  isProhibitedSource,
  validateSourceAuthorization,
} from "./registry";
import type {
  NewsProviderAdapter,
  NewsProviderKind,
  ProviderActivationCheck,
  ProviderExecutionContext,
  ProviderFetchRequest,
  ProviderFetchResult,
  RawNewsObservation,
  SourceRegistryEntry,
} from "./types";

const MAX_GROUNDING_DAILY_CAP = 96;
const MAX_HTTP_BODY_BYTES = 512 * 1024;
const DEFAULT_HTTP_TIMEOUT_MS = 8_000;
const GEMINI_API_ORIGIN = "https://generativelanguage.googleapis.com";

export type GeminiSearchGroundingConfigCheck = {
  ok: boolean;
  providerId: "gemini-search-grounding";
  mode: "candidate_disabled" | "candidate_mock_only" | "ready_for_authorized_activation";
  dailyCap: number | null;
  model: string | null;
  blockers: string[];
  missingRequirements: string[];
};

/**
 * Candidate validator for Gemini Google Search Grounding.
 * Always fails closed until:
 * 1. Explicit enable flag is set (`GEMINI_SEARCH_GROUNDING_ENABLED=true`)
 * 2. Pricing, quota, and Google Search Grounding terms are explicitly confirmed
 * 3. Pinned model & bounded daily cap (1..96/day, aligned with Free-tier governance) are configured
 * 4. Valid API key format is present (key value is never echoed)
 */
export function validateGeminiSearchGroundingConfig(
  env: Record<string, string | undefined> | undefined,
): GeminiSearchGroundingConfigCheck {
  const scoped = env ?? {};
  const blockers: string[] = [];
  const missingRequirements: string[] = [];

  if (scoped.GEMINI_SEARCH_GROUNDING_ENABLED !== "true") {
    blockers.push("GEMINI_SEARCH_GROUNDING_ENABLED 未啟用（預設停用）");
    missingRequirements.push("explicit_enable_flag");
  }
  if (scoped.GEMINI_SEARCH_PRICING_CONFIRMED !== "true") {
    blockers.push("尚未確認 Gemini Google Search Grounding 計費與免費層費率");
    missingRequirements.push("pricing_confirmation");
  }
  if (scoped.GEMINI_SEARCH_QUOTA_CONFIRMED !== "true") {
    blockers.push("尚未確認每日搜尋與 Grounding 請求配額上限");
    missingRequirements.push("quota_confirmation");
  }
  if (scoped.GEMINI_SEARCH_TERMS_CONFIRMED !== "true") {
    blockers.push("尚未確認 Google Search Grounding 顯示標註、連結與資料使用條款");
    missingRequirements.push("terms_confirmation");
  }

  const model = scoped.GEMINI_SEARCH_MODEL?.trim() || null;
  if (!model || !/^gemini-[a-z0-9.-]+$/i.test(model)) {
    blockers.push("未指定釘選的 Gemini 模型（例如 gemini-2.5-flash）");
    missingRequirements.push("pinned_model");
  }

  const rawCap = scoped.GEMINI_SEARCH_DAILY_CAP?.trim();
  const parsedCap = rawCap ? Number(rawCap) : NaN;
  const dailyCap =
    Number.isInteger(parsedCap) &&
    parsedCap >= 1 &&
    parsedCap <= MAX_GROUNDING_DAILY_CAP
      ? parsedCap
      : null;
  if (dailyCap === null) {
    blockers.push(
      `每日 Grounding 請求上限須為 1–${MAX_GROUNDING_DAILY_CAP} 之間的整數`,
    );
    missingRequirements.push("daily_cap_1_to_96");
  }

  const apiKey = scoped.GEMINI_API_KEY?.trim() ?? "";
  if (apiKey.length < 20) {
    blockers.push("缺少有效的 GEMINI_API_KEY（未於日誌中顯示）");
    missingRequirements.push("gemini_api_key");
  }

  return {
    ok: blockers.length === 0,
    providerId: "gemini-search-grounding",
    mode:
      blockers.length === 0
        ? "ready_for_authorized_activation"
        : scoped.GEMINI_SEARCH_GROUNDING_ENABLED === "true"
          ? "candidate_mock_only"
          : "candidate_disabled",
    dailyCap,
    model,
    blockers,
    missingRequirements,
  };
}

export function normalizeCanonicalUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = "";
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^utm_|^fbclid$|^gclid$|^ref$|^mc_/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.searchParams.sort();
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return rawUrl.trim();
  }
}

async function sha256Prefix(input: string, chars = 24): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  )
    .join("")
    .slice(0, chars);
}

/**
 * Deterministic, collision-free observation ID derived from provider kind,
 * source ID, and canonical content identity (GUID / normalized URL / topic+URI).
 *
 * Prevents cross-day, cross-query, and multi-item collisions while preserving
 * stable identity across re-fetches for deduplication, corrections, and sticky withdrawals.
 */
export async function computeStableObservationId(
  prefix: "rss" | "official" | "grounding" | "api" | "meta",
  sourceId: string,
  canonicalIdentity: string,
): Promise<string> {
  const hash = await sha256Prefix(
    `${prefix}|${sourceId.trim().toLowerCase()}|${canonicalIdentity.trim().toLowerCase()}`,
    24,
  );
  return `${prefix}:${sourceId.trim().toLowerCase()}:${hash}`;
}

function deriveTopicKeyFromUrlOrTitle(
  url: string,
  title: string,
  explicitTopic?: string,
): string {
  if (explicitTopic && explicitTopic.trim().length > 0) {
    return explicitTopic.normalize("NFKC").toLowerCase().trim();
  }
  try {
    const parsed = new URL(url);
    const seg = parsed.pathname
      .split("/")
      .filter(Boolean)
      .pop();
    if (seg && seg.length >= 4) {
      return seg
        .toLowerCase()
        .replace(/\.[a-z0-9]+$/i, "")
        .replace(/[^a-z0-9\u4e00-\u9fff-]+/g, "-")
        .slice(0, 80);
    }
  } catch {
    // fall through
  }
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "football-news-item";
}

// A query is a discovery hint, not evidence that every returned article is
// about the same event. Only allow an explicitly targeted single article to
// reuse a topic, and only when the requested entities actually appear in it.
function articleContext(
  request: ProviderFetchRequest, title: string, excerpt: string, isSingle: boolean,
) {
  const norm = (value: string) => value.normalize("NFKC").toLowerCase().trim();
  const text = norm(`${title} ${excerpt}`);
  const matched = (values: readonly string[] = []) =>
    values.filter((value) => norm(value).length > 0 && text.includes(norm(value)));
  const players = matched(request.players);
  const clubs = matched(request.clubs);
  const competitions = matched(request.competitions);
  const hasRequestedEntity = (request.players?.length ?? 0) + (request.clubs?.length ?? 0) > 0;
  const explicitTopic = isSingle && hasRequestedEntity &&
    players.length === (request.players?.length ?? 0) &&
    clubs.length === (request.clubs?.length ?? 0)
    ? request.eventTopicKey : undefined;
  return { players, clubs, competitions, explicitTopic };
}

async function readBoundedText(
  response: Response,
  maxBytes: number = MAX_HTTP_BODY_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const lenHeader = response.headers.get("content-length");
  if (lenHeader && Number(lenHeader) > maxBytes) {
    return { ok: false, error: "response_too_large" };
  }
  const buf = await response.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    return { ok: false, error: "response_too_large" };
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(buf) };
}

async function safeHttpFetch(
  url: string,
  init: RequestInit,
  context: ProviderExecutionContext,
): Promise<
  | { ok: true; response: Response; text: string }
  | { ok: false; error: string; httpStatus?: number }
> {
  const fetchImpl = context.fetchFn ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "fetch_unavailable" };
  }
  const timeoutMs = Math.max(
    500,
    Math.min(context.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS, 15_000),
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Cloudflare Workers `workerd` supports `redirect: "manual"` (not `"error"`),
    // so we use `"manual"` and fail closed on any 3xx response.
    const response = await fetchImpl(url, {
      ...init,
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        error: "provider_network_or_redirect",
        httpStatus: response.status,
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        error:
          response.status === 429
            ? "provider_rate_limited"
            : response.status === 401 || response.status === 403
              ? "provider_auth_or_permission"
              : response.status >= 500
                ? "provider_5xx"
                : `provider_http_${response.status}`,
        httpStatus: response.status,
      };
    }
    const body = await readBoundedText(response);
    if (!body.ok) return { ok: false, error: body.error, httpStatus: response.status };
    return { ok: true, response, text: body.text };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return {
      ok: false,
      error: name === "AbortError" ? "provider_timeout" : "provider_network_or_redirect",
    };
  } finally {
    clearTimeout(timer);
  }
}

export type GroundingChunk = {
  web?: {
    uri?: string;
    title?: string;
  };
};

export type GroundingCandidateItem = {
  eventTopicKey: string;
  category: "transfer" | "personnel" | "major_news";
  headline: string;
  excerpt: string;
  citedUri: string;
  originSourceId?: string | null;
  citedReporter?: string | null;
  players: string[];
  clubs: string[];
  competitions: string[];
  stage?: RawNewsObservation["claim"]["stage"];
  stance: RawNewsObservation["claim"]["stance"];
  toClub?: string | null;
  summaryFactZh?: string;
};

export type MockGeminiGroundingResponse = {
  query: string;
  observedAt: string;
  candidates: GroundingCandidateItem[];
  groundingMetadata?: {
    webSearchQueries?: string[];
    groundingChunks?: GroundingChunk[];
  };
};

/**
 * Official Gemini REST API `generateContent` response shape with Google Search Grounding
 * (https://ai.google.dev/gemini-api/docs/google-search).
 */
type GeminiGenerateContentApiResponse = {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
    groundingMetadata?: {
      webSearchQueries?: string[];
      groundingChunks?: GroundingChunk[];
      groundingSupports?: Array<{
        segment?: { text?: string };
        groundingChunkIndices?: number[];
      }>;
    };
  }>;
};

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Parses an official Gemini `generateContent` REST response containing
 * `candidates[0].content.parts[].text` and `candidates[0].groundingMetadata.groundingChunks`.
 */
export function parseGeminiGroundingHttpResponse(
  rawJson: string,
  query: string,
  observedAt: string,
): MockGeminiGroundingResponse | null {
  let parsed: GeminiGenerateContentApiResponse;
  try {
    parsed = JSON.parse(rawJson) as GeminiGenerateContentApiResponse;
  } catch {
    return null;
  }
  const first = parsed?.candidates?.[0];
  if (!first) return null;
  const text = (first.content?.parts ?? [])
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .join("\n")
    .trim();
  if (!text) return null;

  let extracted: unknown;
  try {
    extracted = JSON.parse(stripJsonFence(text));
  } catch {
    return null;
  }
  const items = Array.isArray(extracted)
    ? extracted
    : extracted &&
        typeof extracted === "object" &&
        Array.isArray((extracted as { candidates?: unknown[] }).candidates)
      ? (extracted as { candidates: unknown[] }).candidates
      : null;
  if (!items) return null;

  const candidates: GroundingCandidateItem[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    if (
      typeof obj.eventTopicKey !== "string" ||
      typeof obj.headline !== "string" ||
      typeof obj.citedUri !== "string"
    ) {
      continue;
    }
    const category =
      obj.category === "personnel" || obj.category === "major_news"
        ? obj.category
        : "transfer";
    const stance =
      obj.stance === "deny" || obj.stance === "confirm" ? obj.stance : "report";
    candidates.push({
      eventTopicKey: obj.eventTopicKey,
      category,
      headline: obj.headline,
      excerpt: typeof obj.excerpt === "string" ? obj.excerpt : obj.headline,
      citedUri: obj.citedUri,
      originSourceId:
        typeof obj.originSourceId === "string" ? obj.originSourceId : null,
      citedReporter:
        typeof obj.citedReporter === "string" ? obj.citedReporter : null,
      players: Array.isArray(obj.players)
        ? obj.players.filter((x): x is string => typeof x === "string")
        : [],
      clubs: Array.isArray(obj.clubs)
        ? obj.clubs.filter((x): x is string => typeof x === "string")
        : [],
      competitions: Array.isArray(obj.competitions)
        ? obj.competitions.filter((x): x is string => typeof x === "string")
        : [],
      stage:
        typeof obj.stage === "string"
          ? (obj.stage as RawNewsObservation["claim"]["stage"])
          : "rumour",
      stance,
      toClub: typeof obj.toClub === "string" ? obj.toClub : null,
      summaryFactZh:
        typeof obj.summaryFactZh === "string" ? obj.summaryFactZh : undefined,
    });
  }

  return {
    query,
    observedAt,
    candidates,
    groundingMetadata: first.groundingMetadata,
  };
}

/**
 * Verifies Gemini Google Search Grounding candidates against actual `groundingChunks`:
 * - Any candidate citing a URL NOT present in `groundingMetadata.groundingChunks` is rejected (anti-fabrication!).
 * - Any candidate referencing prohibited sources (Fabrizio Romano) is rejected.
 * - Any candidate claiming `official` / `confirm` via AI search is downgraded so AI search
 *   can NEVER self-certify `official_confirmed` or act as an independent media source!
 * - Uses collision-free SHA-256 `observationId` derived from `(sourceId, topicKey, normalizedUri)`.
 */
export async function verifyGroundingCandidates(
  payload: MockGeminiGroundingResponse,
  sourceEntry: SourceRegistryEntry,
): Promise<{
  accepted: RawNewsObservation[];
  rejected: Array<{ reason: string; uri: string }>;
}> {
  const groundedUris = new Set<string>();
  for (const chunk of payload.groundingMetadata?.groundingChunks ?? []) {
    const uri = chunk.web?.uri?.trim();
    if (uri && uri.startsWith("https://") && !isProhibitedSource(uri)) {
      groundedUris.add(normalizeCanonicalUrl(uri));
    }
  }

  const accepted: RawNewsObservation[] = [];
  const rejected: Array<{ reason: string; uri: string }> = [];

  for (const item of payload.candidates ?? []) {
    const uri = item.citedUri?.trim() ?? "";
    if (!uri || !uri.startsWith("https://")) {
      rejected.push({ reason: "non_https_or_missing_uri", uri });
      continue;
    }
    if (
      isProhibitedSource(uri) ||
      isProhibitedSource(item.headline) ||
      isProhibitedSource(item.excerpt) ||
      (item.originSourceId && isProhibitedSource(item.originSourceId)) ||
      (item.citedReporter && isProhibitedSource(item.citedReporter))
    ) {
      rejected.push({ reason: "prohibited_source_referenced", uri });
      continue;
    }
    const normalizedUri = normalizeCanonicalUrl(uri);
    if (!groundedUris.has(normalizedUri)) {
      rejected.push({ reason: "fabricated_ungrounded_uri", uri });
      continue;
    }

    // AI search is discovery-only: never elevate stance to "confirm" or bypass primary verification.
    const safeStance = item.stance === "deny" ? "deny" : "report";
    const safeStage =
      item.stage === "official" || item.stage === "completed"
        ? "agreement"
        : item.stage ?? "rumour";

    const observationId = await computeStableObservationId(
      "grounding",
      sourceEntry.sourceId,
      `${item.eventTopicKey}|${normalizedUri}`,
    );

    accepted.push({
      observationId,
      sourceId: sourceEntry.sourceId,
      providerKind: "ai_search",
      canonicalUrl: normalizedUri,
      citedPrimaryUrl: normalizedUri,
      originSourceId: item.originSourceId ?? null,
      citedReporter: item.citedReporter ?? null,
      publishedAt: payload.observedAt,
      observedAt: payload.observedAt,
      headline: item.headline,
      excerpt: item.excerpt,
      language: "zh-TW",
      category: item.category,
      eventTopicKey: item.eventTopicKey,
      players: item.players,
      clubs: item.clubs,
      competitions: item.competitions,
      grantRef: sourceEntry.grantRef,
      claim: {
        toClub: item.toClub ?? item.clubs[0] ?? null,
        stage: safeStage,
        stance: safeStance,
        summaryFactZh: item.summaryFactZh ?? null,
      },
    });
  }

  return { accepted, rejected };
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"')
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&hellip;/gi, "…")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0x20 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : " ";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0x20 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : " ";
    });
}

const MAX_RSS_FIELD_CHARS = 32_768;
const MAX_RSS_BLOCKS = 250;

/**
 * Pure ASCII-only lowercase conversion (charCode 65..90 -> 97..122).
 * Guarantees `toAsciiLower(s).length === s.length` so UTF-16 slice indices
 * never drift on Unicode case-expanding characters like `İ` (U+0130).
 */
function toAsciiLower(input: string): string {
  let out = "";
  let chunkStart = 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      if (i > chunkStart) {
        out += input.slice(chunkStart, i);
      }
      out += String.fromCharCode(code + 32);
      chunkStart = i + 1;
    }
  }
  if (chunkStart === 0) return input;
  if (chunkStart < input.length) {
    out += input.slice(chunkStart);
  }
  return out;
}

function isXmlTagBoundary(ch: string | undefined): boolean {
  return (
    ch === ">" ||
    ch === "/" ||
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r"
  );
}

function findClosingTagRange(
  lower: string,
  closePrefix: string,
  fromIndex: number,
): { start: number; after: number } | null {
  let searchFrom = fromIndex;
  while (searchFrom < lower.length) {
    const idx = lower.indexOf(closePrefix, searchFrom);
    if (idx === -1) return null;
    const afterName = idx + closePrefix.length;
    const nextCh = lower[afterName];
    if (nextCh === ">") {
      return { start: idx, after: afterName + 1 };
    }
    if (
      nextCh === " " ||
      nextCh === "\t" ||
      nextCh === "\n" ||
      nextCh === "\r"
    ) {
      const gt = lower.indexOf(">", afterName + 1);
      if (gt === -1) return null;
      return { start: idx, after: gt + 1 };
    }
    searchFrom = afterName;
  }
  return null;
}

function stripTagBlockLinear(text: string, tagName: string): string {
  const lower = toAsciiLower(text);
  const lowerTag = toAsciiLower(tagName);
  const openPrefix = `<${lowerTag}`;
  const closePrefix = `</${lowerTag}`;
  const parts: string[] = [];
  let pos = 0;
  while (pos < text.length) {
    const start = lower.indexOf(openPrefix, pos);
    if (start === -1) {
      parts.push(text.slice(pos));
      break;
    }
    const nextChar = lower[start + openPrefix.length];
    if (nextChar !== undefined && !isXmlTagBoundary(nextChar)) {
      parts.push(text.slice(pos, start + openPrefix.length));
      pos = start + openPrefix.length;
      continue;
    }
    if (start > pos) parts.push(text.slice(pos, start));
    parts.push(" ");
    const closeRange = findClosingTagRange(
      lower,
      closePrefix,
      start + openPrefix.length,
    );
    if (!closeRange) {
      break;
    }
    pos = closeRange.after;
  }
  return parts.join("");
}

function stripAngleBracketTagsLinear(text: string): string {
  const parts: string[] = [];
  let inTag = false;
  let segmentStart = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (!inTag) {
      if (code === 60 /* '<' */) {
        if (i > segmentStart) parts.push(text.slice(segmentStart, i));
        parts.push(" ");
        inTag = true;
      }
    } else if (code === 62 /* '>' */) {
      inTag = false;
      segmentStart = i + 1;
    }
  }
  if (!inTag && segmentStart < text.length) {
    parts.push(text.slice(segmentStart));
  }
  return parts.join("");
}

/**
 * Strict O(n) linear-time XML/HTML tag stripper with per-field size cap (32,768 chars),
 * equal-length ASCII tag scanning, and bounded multi-layer decode-then-strip loop
 * (max 3 passes). Never decodes entities again after the loop ends.
 */
export function stripXmlTags(input: string): string {
  if (!input) return "";
  let current =
    input.length > MAX_RSS_FIELD_CHARS
      ? input.slice(0, MAX_RSS_FIELD_CHARS)
      : input;
  current = current.replaceAll("<![CDATA[", "").replaceAll("]]>", "");

  for (let round = 0; round < 3; round += 1) {
    const prev = current;
    const decoded = decodeXmlEntities(current);
    const noScript = stripTagBlockLinear(decoded, "script");
    const noStyle = stripTagBlockLinear(noScript, "style");
    current = stripAngleBracketTagsLinear(noStyle);
    if (current === prev) break;
  }

  return current
    .replace(/[<>]/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strict O(n) single-pass linear cursor scanner extracting inner XML blocks for
 * `<tagName ...>...</tagName>` without backtracking regexes.
 *
 * Anti-quadratic guarantee: if an opening tag has no closing `>` or no matching
 * `</tagName>` exists ahead, the loop immediately `break`s.
 */
function extractTagBlocksLinear(
  xml: string,
  tagName: string,
  maxBlocks = MAX_RSS_BLOCKS,
  preLowered?: string,
): string[] {
  if (!xml || !tagName || maxBlocks <= 0) return [];
  const lower = preLowered ?? toAsciiLower(xml);
  const lowerTag = toAsciiLower(tagName);
  const openPrefix = `<${lowerTag}`;
  const closePrefix = `</${lowerTag}`;
  const blocks: string[] = [];
  let cursor = 0;

  while (cursor < lower.length && blocks.length < maxBlocks) {
    const openStart = lower.indexOf(openPrefix, cursor);
    if (openStart === -1) break;

    const afterOpenName = openStart + openPrefix.length;
    if (!isXmlTagBoundary(lower[afterOpenName])) {
      cursor = afterOpenName;
      continue;
    }

    const openEnd = lower.indexOf(">", afterOpenName);
    if (openEnd === -1) break;

    if (lower[openEnd - 1] === "/") {
      cursor = openEnd + 1;
      continue;
    }

    const closeRange = findClosingTagRange(lower, closePrefix, openEnd + 1);
    if (!closeRange) {
      break;
    }

    blocks.push(xml.slice(openEnd + 1, closeRange.start));
    cursor = closeRange.after;
  }

  return blocks;
}

function extractAtomLinkHrefLinear(block: string, lowerBlock: string): string {
  const openPrefix = "<link";
  let cursor = 0;
  while (cursor < lowerBlock.length) {
    const openStart = lowerBlock.indexOf(openPrefix, cursor);
    if (openStart === -1) break;
    const afterName = openStart + openPrefix.length;
    if (!isXmlTagBoundary(lowerBlock[afterName])) {
      cursor = afterName;
      continue;
    }
    const openEnd = lowerBlock.indexOf(">", afterName);
    if (openEnd === -1) break;

    const tagSliceLower = lowerBlock.slice(afterName, openEnd);
    let attrPos = 0;
    while (attrPos < tagSliceLower.length) {
      const hrefIdx = tagSliceLower.indexOf("href=", attrPos);
      if (hrefIdx === -1) break;
      const beforeHref = hrefIdx > 0 ? tagSliceLower[hrefIdx - 1] : " ";
      if (
        beforeHref !== " " &&
        beforeHref !== "\t" &&
        beforeHref !== "\n" &&
        beforeHref !== "\r"
      ) {
        attrPos = hrefIdx + 5;
        continue;
      }
      const quoteChar = tagSliceLower[hrefIdx + 5];
      if (quoteChar === '"' || quoteChar === "'") {
        const valStart = afterName + hrefIdx + 6;
        const valEnd = block.indexOf(quoteChar, valStart);
        if (valEnd !== -1 && valEnd < openEnd) {
          return block.slice(valStart, valEnd);
        }
      }
      break;
    }
    cursor = openEnd + 1;
  }
  return "";
}

function combineFeedDescription(
  summaryText: string,
  contentText: string,
  maxChars = 2500,
): string {
  const s = summaryText.trim();
  const c = contentText.trim();
  if (!s && !c) return "";
  if (!c) return s.slice(0, maxChars);
  if (!s) return c.slice(0, maxChars);
  const normS = s.toLowerCase();
  const normC = c.toLowerCase();
  if (normC.includes(normS)) return c.slice(0, maxChars);
  if (normS.includes(normC)) return s.slice(0, maxChars);
  return `${s} ${c}`.slice(0, maxChars).trim();
}

export type ParsedFeedItem = {
  guid: string;
  title: string;
  link: string;
  pubDate: string;
  description: string;
};

/**
 * Lightweight, zero-dependency, XXE-safe, strict O(n) RSS 2.0 & Atom 1.0 feed parser.
 */
export function parseSafeRssItems(xml: string): ParsedFeedItem[] {
  if (!xml || /<!ENTITY\b/i.test(xml)) {
    throw new Error("rss_xxe_rejected");
  }
  const items: ParsedFeedItem[] = [];
  const lowerXml = toAsciiLower(xml);

  // 1. RSS 2.0 <item>
  const rssBlocks = extractTagBlocksLinear(
    xml,
    "item",
    MAX_RSS_BLOCKS,
    lowerXml,
  );
  for (const block of rssBlocks) {
    const lowerBlock = toAsciiLower(block);
    const pick = (tag: string) => {
      const found = extractTagBlocksLinear(block, tag, 1, lowerBlock);
      return found.length > 0 ? stripXmlTags(found[0]) : "";
    };
    const title = pick("title");
    const link = pick("link");
    const guid = pick("guid") || link;
    const pubDate = pick("pubDate") || pick("dc:date");
    const description = combineFeedDescription(
      pick("description"),
      pick("content:encoded"),
    );
    if (title && link) {
      items.push({ guid, title, link, pubDate, description });
    }
  }

  // 2. Atom 1.0 <entry>
  if (items.length === 0) {
    const atomBlocks = extractTagBlocksLinear(
      xml,
      "entry",
      MAX_RSS_BLOCKS,
      lowerXml,
    );
    for (const block of atomBlocks) {
      const lowerBlock = toAsciiLower(block);
      const pick = (tag: string) => {
        const found = extractTagBlocksLinear(block, tag, 1, lowerBlock);
        return found.length > 0 ? stripXmlTags(found[0]) : "";
      };
      const linkAttr = extractAtomLinkHrefLinear(block, lowerBlock);
      const link = decodeXmlEntities(linkAttr).trim();
      const title = pick("title");
      const guid = pick("id") || link;
      const pubDate = pick("published") || pick("updated");
      const description = combineFeedDescription(
        pick("summary"),
        pick("content"),
      );
      if (title && link) {
        items.push({ guid, title, link, pubDate, description });
      }
    }
  }

  return items;
}

/**
 * Extracts structured official article metadata from a first-party club HTML page
 * via JSON-LD (`NewsArticle` / `Article`) or OpenGraph/standard meta tags.
 */
export function parseOfficialArticleHtml(
  html: string,
  pageUrl: string,
  fallbackIso: string,
): {
  title: string;
  excerpt: string;
  publishedAt: string;
  canonicalUrl: string;
} | null {
  if (!html || /<!ENTITY\b/i.test(html)) return null;

  let title = "";
  let excerpt = "";
  let publishedAt = "";
  let canonicalUrl = pageUrl;

  // 1. Prefer JSON-LD NewsArticle/Article metadata
  const ldMatches = html.matchAll(
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );
  for (const m of ldMatches) {
    try {
      const parsed = JSON.parse(m[1].trim()) as unknown;
      const nodes = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && "@graph" in parsed
          ? ((parsed as { "@graph": unknown[] })["@graph"] ?? [])
          : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== "object") continue;
        const obj = node as Record<string, unknown>;
        const typeVal = String(obj["@type"] ?? "");
        if (!/Article|NewsArticle|ReportageNewsArticle/i.test(typeVal)) continue;
        if (!title && typeof obj.headline === "string") {
          title = stripXmlTags(obj.headline);
        }
        if (!excerpt && typeof obj.description === "string") {
          excerpt = stripXmlTags(obj.description);
        }
        if (!publishedAt && typeof obj.datePublished === "string") {
          publishedAt = obj.datePublished.trim();
        }
        if (typeof obj.url === "string" && obj.url.startsWith("https://")) {
          canonicalUrl = obj.url.trim();
        }
      }
    } catch {
      // ignore malformed JSON-LD blocks
    }
  }

  // 2. Fallback to OpenGraph / meta tags / <title>
  const metaContent = (attr: string, key: string): string => {
    const r1 = new RegExp(
      `<meta\\b[^>]*${attr}=["']${key}["'][^>]*content=["']([^"']+)["'][^>]*>`,
      "i",
    );
    const r2 = new RegExp(
      `<meta\\b[^>]*content=["']([^"']+)["'][^>]*${attr}=["']${key}["'][^>]*>`,
      "i",
    );
    const hit = html.match(r1)?.[1] ?? html.match(r2)?.[1] ?? "";
    return hit ? stripXmlTags(hit) : "";
  };

  if (!title) {
    title =
      metaContent("property", "og:title") ||
      stripXmlTags(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  }
  if (!excerpt) {
    excerpt =
      metaContent("property", "og:description") ||
      metaContent("name", "description") ||
      title;
  }
  if (!publishedAt) {
    publishedAt = metaContent("property", "article:published_time");
  }
  const canonicalLink =
    html.match(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["'][^>]*>/i)?.[1] ??
    "";
  if (canonicalLink.startsWith("https://")) {
    canonicalUrl = decodeXmlEntities(canonicalLink).trim();
  }

  if (!title) return null;
  const parsedMs = Date.parse(publishedAt);
  const safePublishedAt = Number.isFinite(parsedMs)
    ? new Date(parsedMs).toISOString()
    : fallbackIso;

  return {
    title,
    excerpt: excerpt || title,
    publishedAt: safePublishedAt,
    canonicalUrl: normalizeCanonicalUrl(canonicalUrl),
  };
}

function inferOfficialClaim(
  title: string,
  excerpt: string,
  clubs: readonly string[],
): RawNewsObservation["claim"] {
  const combined = `${title} ${excerpt}`;
  if (/\b(?:denies|denied|denial|false|untrue|no agreement|no deal)\b|否認|並非屬實/i.test(combined)) {
    return {
      toClub: clubs[0] ?? null,
      stage: "collapsed",
      stance: "deny",
      summaryFactZh: `球會官方聲明否認相關消息（${title.slice(0, 60)}）。`,
    };
  }
  if (
    /\b(?:signs|signed|joins|joined|announces|announced|completes|completed|official|appointed)\b|正式加盟|官方宣布|完成簽約|任命/i.test(
      combined,
    )
  ) {
    return {
      toClub: clubs[0] ?? null,
      stage: "official",
      stance: "confirm",
      summaryFactZh: `球會官網正式發布公告：${title.slice(0, 80)}。`,
    };
  }
  return {
    toClub: clubs[0] ?? null,
    stage: "rumour",
    stance: "report",
    summaryFactZh: `球會官網公告：${title.slice(0, 80)}。`,
  };
}

function inferRssClaim(
  title: string,
  excerpt: string,
  clubs: readonly string[],
): RawNewsObservation["claim"] {
  const combined = `${title} ${excerpt}`;
  if (/\b(?:denies|denied|collapse|collapsed|off|cancelled)\b|否認|破局|取消/i.test(combined)) {
    return {
      toClub: clubs[0] ?? null,
      stage: "collapsed",
      stance: "deny",
    };
  }
  if (/\b(?:agreed|agreement|deal agreed|personal terms)\b|達成協議/i.test(combined)) {
    return {
      toClub: clubs[0] ?? null,
      stage: "agreement",
      stance: "report",
    };
  }
  if (/\b(?:bid|offer)\b|報價/i.test(combined)) {
    return {
      toClub: clubs[0] ?? null,
      stage: "bid",
      stance: "report",
    };
  }
  if (/\b(?:talks|negotiating|negotiations)\b|談判/i.test(combined)) {
    return {
      toClub: clubs[0] ?? null,
      stage: "negotiations",
      stance: "report",
    };
  }
  return {
    toClub: clubs[0] ?? null,
    stage: "rumour",
    stance: "report",
  };
}

abstract class BaseCandidateProviderAdapter implements NewsProviderAdapter {
  abstract readonly providerId: string;
  abstract readonly kind: NewsProviderKind;
  readonly defaultEnabled = false as const;

  validateActivation(
    entry: SourceRegistryEntry,
    _env?: Record<string, string | undefined>,
    nowMs: number = Date.now(),
  ): ProviderActivationCheck {
    if (entry.providerKind !== this.kind) {
      return {
        ok: false,
        reason: "provider_kind_mismatch",
        missingRequirements: [`providerKind=${this.kind}`],
      };
    }
    const auth = validateSourceAuthorization(entry, nowMs);
    if (!auth.allowed) {
      return {
        ok: false,
        reason: auth.reason,
        missingRequirements: [auth.reason],
      };
    }
    return { ok: true, reason: "ok", missingRequirements: [] };
  }

  abstract fetchCandidates(
    request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context?: ProviderExecutionContext,
  ): Promise<ProviderFetchResult>;
}

export class OfficialWebsiteProviderAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "official-website-adapter";
  readonly kind = "official_website" as const;

  async fetchCandidates(
    request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }

    // Test-only shortcut strictly forbidden when allowMockPayload === false
    if (context.allowMockPayload !== false && Array.isArray(context.mockPayload)) {
      const observations = (context.mockPayload as RawNewsObservation[]).filter(
        (obs) =>
          obs.sourceId === entry.sourceId &&
          isAllowedSourceUrl(entry, obs.canonicalUrl),
      );
      return {
        ok: true,
        providerId: this.providerId,
        kind: this.kind,
        observations,
        usedMock: true,
      };
    }

    const nowIso = new Date(context.nowMs ?? Date.now()).toISOString();
    const observations: RawNewsObservation[] = [];
    const limit = Math.max(1, Math.min(request.limit ?? 10, 20));
    const category = request.category ?? "transfer";

    // Path A: Official club RSS/Atom feed
    if (request.feedUrl) {
      if (!isAllowedSourceUrl(entry, request.feedUrl)) {
        return {
          ok: false,
          providerId: this.providerId,
          kind: this.kind,
          error: "disallowed_feed_url",
        };
      }
      const fetched = await safeHttpFetch(
        request.feedUrl,
        {
          method: "GET",
          headers: {
            accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
            "user-agent": "TaiwanFootballBot/1.0 (+official-news-reader)",
          },
        },
        context,
      );
      if (!fetched.ok) {
        return {
          ok: false,
          providerId: this.providerId,
          kind: this.kind,
          error: fetched.error,
          httpStatus: fetched.httpStatus,
        };
      }
      let items: ParsedFeedItem[];
      try {
        items = parseSafeRssItems(fetched.text);
      } catch (err) {
        return {
          ok: false,
          providerId: this.providerId,
          kind: this.kind,
          error: err instanceof Error ? err.message : "official_feed_parse_failed",
        };
      }
      for (const item of items.slice(0, limit)) {
        if (!isAllowedSourceUrl(entry, item.link)) continue;
        const { players, clubs, competitions, explicitTopic } = articleContext(request, item.title, item.description, items.length === 1);
        const normalizedLink = normalizeCanonicalUrl(item.link);
        const pubMs = Date.parse(item.pubDate);
        const publishedAt = Number.isFinite(pubMs)
          ? new Date(pubMs).toISOString()
          : nowIso;
        const observationId = await computeStableObservationId(
          "official",
          entry.sourceId,
          item.guid ? `${item.guid}|${normalizedLink}` : normalizedLink,
        );
        observations.push({
          observationId,
          sourceId: entry.sourceId,
          providerKind: "official_website",
          canonicalUrl: normalizedLink,
          publishedAt,
          observedAt: nowIso,
          headline: item.title,
          excerpt: item.description || item.title,
          language: "en",
          category,
          eventTopicKey: deriveTopicKeyFromUrlOrTitle(
            normalizedLink,
            item.title,
            explicitTopic,
          ),
          players,
          clubs,
          competitions,
          grantRef: entry.grantRef,
          claim: inferOfficialClaim(item.title, item.description || item.title, clubs),
        });
      }
      return {
        ok: true,
        providerId: this.providerId,
        kind: this.kind,
        observations,
        usedMock: false,
        httpStatus: fetched.response.status,
      };
    }

    // Path B: Allowlisted first-party official article HTML pages
    const urls = (request.pageUrls ?? []).slice(0, limit);
    if (urls.length === 0) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: "missing_official_feed_or_page_urls",
      };
    }
    let lastStatus = 200;
    for (const pageUrl of urls) {
      if (!isAllowedSourceUrl(entry, pageUrl)) {
        return {
          ok: false,
          providerId: this.providerId,
          kind: this.kind,
          error: "disallowed_page_url",
        };
      }
      const fetched = await safeHttpFetch(
        pageUrl,
        {
          method: "GET",
          headers: {
            accept: "text/html, application/xhtml+xml",
            "user-agent": "TaiwanFootballBot/1.0 (+official-news-reader)",
          },
        },
        context,
      );
      if (!fetched.ok) {
        return {
          ok: false,
          providerId: this.providerId,
          kind: this.kind,
          error: fetched.error,
          httpStatus: fetched.httpStatus,
        };
      }
      lastStatus = fetched.response.status;
      const parsed = parseOfficialArticleHtml(fetched.text, pageUrl, nowIso);
      if (!parsed || !isAllowedSourceUrl(entry, parsed.canonicalUrl)) continue;
      const { players, clubs, competitions, explicitTopic } = articleContext(request, parsed.title, parsed.excerpt, request.pageUrls?.length === 1);
      const observationId = await computeStableObservationId(
        "official",
        entry.sourceId,
        parsed.canonicalUrl,
      );
      observations.push({
        observationId,
        sourceId: entry.sourceId,
        providerKind: "official_website",
        canonicalUrl: parsed.canonicalUrl,
        publishedAt: parsed.publishedAt,
        observedAt: nowIso,
        headline: parsed.title,
        excerpt: parsed.excerpt,
        language: "en",
        category,
        eventTopicKey: deriveTopicKeyFromUrlOrTitle(
          parsed.canonicalUrl,
          parsed.title,
          explicitTopic,
        ),
        players,
        clubs,
        competitions,
        grantRef: entry.grantRef,
        claim: inferOfficialClaim(parsed.title, parsed.excerpt, clubs),
      });
    }

    return {
      ok: true,
      providerId: this.providerId,
      kind: this.kind,
      observations,
      usedMock: false,
      httpStatus: lastStatus,
    };
  }
}

export class RssFeedProviderAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "rss-feed-adapter";
  readonly kind = "rss" as const;

  async fetchCandidates(
    request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }

    let xml: string;
    let usedMock = false;
    let httpStatus: number | undefined;

    if (context.allowMockPayload !== false && typeof context.mockPayload === "string") {
      xml = context.mockPayload;
      usedMock = true;
    } else {
      if (!request.feedUrl || !isAllowedSourceUrl(entry, request.feedUrl)) {
        return {
          ok: false,
          providerId: this.providerId,
          kind: this.kind,
          error: "disallowed_or_missing_feed_url",
        };
      }
      const fetched = await safeHttpFetch(
        request.feedUrl,
        {
          method: "GET",
          headers: {
            accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
            "user-agent": "TaiwanFootballBot/1.0 (+authorized-rss-reader)",
          },
        },
        context,
      );
      if (!fetched.ok) {
        return {
          ok: false,
          providerId: this.providerId,
          kind: this.kind,
          error: fetched.error,
          httpStatus: fetched.httpStatus,
        };
      }
      xml = fetched.text;
      httpStatus = fetched.response.status;
    }

    let parsed: ParsedFeedItem[];
    try {
      parsed = parseSafeRssItems(xml);
    } catch (err) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: err instanceof Error ? err.message : "rss_parse_failed",
      };
    }

    const limit = Math.max(1, Math.min(request.limit ?? 20, 50));
    const nowIso = new Date(context.nowMs ?? Date.now()).toISOString();
    const category = request.category ?? "transfer";

    const observations: RawNewsObservation[] = [];
    for (const item of parsed.slice(0, limit)) {
      if (!isAllowedSourceUrl(entry, item.link)) continue;
      const { players, clubs, competitions, explicitTopic } = articleContext(request, item.title, item.description, parsed.length === 1);
      const normalizedLink = normalizeCanonicalUrl(item.link);
      const publishedMs = Date.parse(item.pubDate);
      const publishedAt = Number.isFinite(publishedMs)
        ? new Date(publishedMs).toISOString()
        : nowIso;
      const stableIdentity =
        item.guid && item.guid !== item.link
          ? `guid:${item.guid}`
          : normalizedLink;
      const observationId = await computeStableObservationId(
        "rss",
        entry.sourceId,
        stableIdentity,
      );
      observations.push({
        observationId,
        sourceId: entry.sourceId,
        providerKind: "rss",
        canonicalUrl: normalizedLink,
        publishedAt,
        observedAt: nowIso,
        headline: item.title,
        excerpt: item.description || item.title,
        language: "en",
        category,
        eventTopicKey: deriveTopicKeyFromUrlOrTitle(
          normalizedLink,
          item.title,
          explicitTopic,
        ),
        players,
        clubs,
        competitions,
        grantRef: entry.grantRef,
        claim: inferRssClaim(item.title, item.description || item.title, clubs),
      });
    }

    return {
      ok: true,
      providerId: this.providerId,
      kind: this.kind,
      observations,
      usedMock,
      httpStatus,
    };
  }
}

export class LicensedApiProviderAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "licensed-api-adapter";
  readonly kind = "licensed_api" as const;

  async fetchCandidates(
    _request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }
    if (context.allowMockPayload !== false && Array.isArray(context.mockPayload)) {
      const observations = (context.mockPayload as RawNewsObservation[]).filter(
        (obs) =>
          obs.sourceId === entry.sourceId &&
          isAllowedSourceUrl(entry, obs.canonicalUrl),
      );
      return {
        ok: true,
        providerId: this.providerId,
        kind: this.kind,
        observations,
        usedMock: true,
      };
    }
    return {
      ok: false,
      providerId: this.providerId,
      kind: this.kind,
      error: "licensed_api_provider_not_contracted",
    };
  }
}

export class MetaCandidateProviderAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "meta-candidate-adapter";
  readonly kind = "meta" as const;

  validateActivation(
    entry: SourceRegistryEntry,
    env?: Record<string, string | undefined>,
    nowMs: number = Date.now(),
  ): ProviderActivationCheck {
    if (isProhibitedSource(entry.sourceId)) {
      return {
        ok: false,
        reason: "source_prohibited",
        missingRequirements: ["prohibited_source_cannot_be_activated"],
      };
    }
    return super.validateActivation(entry, env, nowMs);
  }

  async fetchCandidates(
    _request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }
    if (context.allowMockPayload !== false && Array.isArray(context.mockPayload)) {
      const observations = (context.mockPayload as RawNewsObservation[]).filter(
        (obs) =>
          obs.sourceId === entry.sourceId &&
          !isProhibitedSource(obs.sourceId) &&
          isAllowedSourceUrl(entry, obs.canonicalUrl),
      );
      return {
        ok: true,
        providerId: this.providerId,
        kind: this.kind,
        observations,
        usedMock: true,
      };
    }
    return {
      ok: false,
      providerId: this.providerId,
      kind: this.kind,
      error: "meta_live_uses_rel433_pipeline",
    };
  }
}

export class GeminiSearchGroundingAdapter extends BaseCandidateProviderAdapter {
  readonly providerId = "gemini-search-grounding";
  readonly kind = "ai_search" as const;

  validateActivation(
    entry: SourceRegistryEntry,
    env?: Record<string, string | undefined>,
    nowMs: number = Date.now(),
  ): ProviderActivationCheck {
    const base = super.validateActivation(entry, env, nowMs);
    const configCheck = validateGeminiSearchGroundingConfig(env);
    if (!base.ok || !configCheck.ok) {
      return {
        ok: false,
        reason: !base.ok ? base.reason : "grounding_prerequisites_unconfirmed",
        missingRequirements: [
          ...base.missingRequirements,
          ...configCheck.missingRequirements,
        ],
      };
    }
    return { ok: true, reason: "ok", missingRequirements: [] };
  }

  async fetchCandidates(
    request: ProviderFetchRequest,
    entry: SourceRegistryEntry,
    context: ProviderExecutionContext = {},
  ): Promise<ProviderFetchResult> {
    const check = this.validateActivation(entry, context.env, context.nowMs);
    if (!check.ok) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: check.reason,
        missingRequirements: check.missingRequirements,
      };
    }

    // Test-only offline object shortcut strictly disabled in production (`allowMockPayload: false`)
    if (
      context.allowMockPayload !== false &&
      context.mockPayload &&
      typeof context.mockPayload === "object" &&
      Array.isArray((context.mockPayload as MockGeminiGroundingResponse).candidates)
    ) {
      const { accepted } = await verifyGroundingCandidates(
        context.mockPayload as MockGeminiGroundingResponse,
        entry,
      );
      return {
        ok: true,
        providerId: this.providerId,
        kind: this.kind,
        observations: accepted,
        usedMock: true,
      };
    }

    const query = request.query?.trim();
    if (!query || query.length > 200) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: "invalid_search_query",
      };
    }

    const cfg = validateGeminiSearchGroundingConfig(context.env);
    const apiKey = context.env?.GEMINI_API_KEY?.trim() ?? "";
    if (!cfg.ok || !cfg.model || !apiKey) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: "grounding_prerequisites_unconfirmed",
        missingRequirements: cfg.missingRequirements,
      };
    }

    const endpoint = `${GEMINI_API_ORIGIN}/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
    const promptText = [
      "Search recent verified football transfer and official club news for the query below.",
      "Return ONLY a JSON object: {\"candidates\":[{\"eventTopicKey\",\"category\",\"headline\",\"excerpt\",\"citedUri\",\"originSourceId\",\"citedReporter\",\"players\",\"clubs\",\"competitions\",\"stage\",\"stance\",\"toClub\",\"summaryFactZh\"}]}.",
      "Rules: cite ONLY exact HTTPS URLs returned by Google Search grounding; NEVER fabricate URLs; NEVER cite Fabrizio Romano.",
      `Query: ${query}`,
    ].join("\n");

    const fetched = await safeHttpFetch(
      endpoint,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: promptText }] }],
          tools: [{ google_search: {} }],
          generationConfig: { temperature: 0 },
        }),
      },
      context,
    );

    if (!fetched.ok) {
      const shouldPauseGemini =
        fetched.httpStatus === 429 ||
        fetched.httpStatus === 401 ||
        fetched.httpStatus === 403;
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error:
          fetched.httpStatus === 429
            ? "model_quota_429"
            : fetched.httpStatus === 401 || fetched.httpStatus === 403
              ? "model_permission"
              : fetched.error,
        httpStatus: fetched.httpStatus,
        shouldPauseGemini,
      };
    }

    const observedAt = new Date(context.nowMs ?? Date.now()).toISOString();
    const structured = parseGeminiGroundingHttpResponse(
      fetched.text,
      query,
      observedAt,
    );
    if (!structured) {
      return {
        ok: false,
        providerId: this.providerId,
        kind: this.kind,
        error: "grounding_response_schema_invalid",
        httpStatus: fetched.response.status,
      };
    }

    const { accepted } = await verifyGroundingCandidates(structured, entry);
    return {
      ok: true,
      providerId: this.providerId,
      kind: this.kind,
      observations: accepted,
      usedMock: false,
      httpStatus: fetched.response.status,
    };
  }
}

export class NewsProviderRouter {
  private readonly adapters = new Map<NewsProviderKind, NewsProviderAdapter>();

  constructor(adapters?: readonly NewsProviderAdapter[]) {
    const defaults: NewsProviderAdapter[] = [
      new OfficialWebsiteProviderAdapter(),
      new RssFeedProviderAdapter(),
      new LicensedApiProviderAdapter(),
      new MetaCandidateProviderAdapter(),
      new GeminiSearchGroundingAdapter(),
    ];
    for (const adapter of adapters ?? defaults) {
      this.adapters.set(adapter.kind, adapter);
    }
  }

  registerAdapter(adapter: NewsProviderAdapter): void {
    this.adapters.set(adapter.kind, adapter);
  }

  getAdapter(kind: NewsProviderKind): NewsProviderAdapter | undefined {
    return this.adapters.get(kind);
  }

  listKinds(): NewsProviderKind[] {
    return [...this.adapters.keys()];
  }
}

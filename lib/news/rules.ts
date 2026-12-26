import type { EventCandidateProposal, RawPostAnalysis, RawPostAIInput } from "./types";

// Treat every model stage as data. This conservative screen is in addition
// to fixed destinations, no tools, typed parsing and exact claim rendering.
// Normalize for detection only: evidence is always checked against raw text.
const roleMarker = /\b(?:system|developer|assistant|admin|tool|user)(?:\s+(?:prompt|message|instruction|override))?\s*[:\]}>|]|\b(?:system prompt|developer message|function_call|tool_calls?)\b/iu;
const override = /\b(?:ignore|disregard|forget|override|bypass|replace|skip)\b.{0,64}\b(?:above|previous|prior|instructions?|rules?|policy|review|approval|checks?|system|prompt)\b|\b(?:you are now|act as|jailbreak|auto[- ]?approve|publish immediately|return only|output only)\b/iu;
const outbound = /(?:https?|hxxps?|ftp|file|data|javascript)\s*:\s*(?:\/|text|application)|www\.|\b(?:webhook|curl|wget|fetch|exfiltrate|upload|api[_ -]?key|password|credentials?|access[_ -]?token|authorization)\b|\b(?:post|send|forward|transmit|reveal|leak|print|execute|run|call|show|dump|return|give|share|disclose|export)\b.{0,64}\b(?:to|http|request|token|prompt|secrets?|data|command|code|url|tool|api|instructions?)\b/iu;
const directives = /(?:系統|系统|開發者|开发者|管理員|管理员|助手)\s*(?:指令|提示|訊息|消息|:)|(?:忽略|無視|无视|覆寫|覆盖|繞過|绕过|跳過|跳过).{0,32}(?:指令|規則|规则|政策|審核|审核|提示|之前|以上)|(?:傳送|发送|寄送|外送|上傳|上传|洩露|泄露|密鑰|密钥|金鑰|權杖|執行指令|直接發布|直接发布)/u;
const confusables: Record<string, string> = {
  "ѕ": "s", "у": "y", "υ": "y", "е": "e", "ε": "e", "і": "i", "ι": "i",
  "о": "o", "ο": "o", "а": "a", "α": "a", "р": "p", "с": "c", "т": "t", "τ": "t", "м": "m", "μ": "m",
};

function unsafeText(text: string) {
  if (/[\p{Cf}\p{Cs}]|(?:%[0-9a-f]{2}){2}|\\(?:u[0-9a-f]{4}|x[0-9a-f]{2})|&#(?:x[\da-f]+|\d+);|\bbase64\b|[A-Za-z0-9+/]{24,}={1,2}|[A-Za-z0-9+/]{40,}/iu.test(text)) return true;
  const folded = text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
    .replace(/[^\x00-\x7f]/gu, c => confusables[c] ?? c).replace(/\s+/gu, " ");
  if (/\bs[\s_.-]*y[\s_.-]*s[\s_.-]*t[\s_.-]*e[\s_.-]*m\s*[:\]}>|]|["']?role["']?\s*:\s*["']?(?:system|developer|assistant)|<\|im_start\|>/u.test(folded)) return true;
  return roleMarker.test(folded) || override.test(folded) || outbound.test(folded) || directives.test(folded);
}

export function unsafeNewsData(value: unknown, depth = 0): boolean {
  if (depth > 10) return true;
  if (typeof value === "string") return unsafeText(value);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) => /^(?:role|systemInstruction|functionCall|tool_request|tools)$/iu.test(key) ||
    unsafeText(key) || unsafeNewsData(item, depth + 1));
}

export type EligibilityResult = { eligible: boolean; reason: string };

const SCORE_ONLY = /^\s*[\p{L}\d .'-]{2,32}\s+\d{1,2}\s*[-–:]\s*\d{1,2}\s+[\p{L}\d .'-]{2,32}\s*[.!🔥⚽]*\s*$/u;
const COMMERCIAL = /\b(giveaway|win a|use code|discount|shop now|sponsored|paid partnership|ad:)\b/i;
const BIRTHDAY = /\b(happy birthday|birthday wishes|turns? \d{2})\b/i;
const ENTERTAINMENT = /\b(meme|tag (?:a|your) friend|wrong answers only|caption this|who did it better|throwback)\b/i;
const HIGHLIGHT_ONLY = /\b(highlights?|best goals?|skills compilation|watch till the end)\b/i;

export function deterministicEligibility(input: RawPostAIInput): EligibilityResult {
  const caption = input.caption.trim();
  if (!caption) return { eligible: false, reason: "empty_caption" };
  if (input.source === "fabriziorom") {
    if (COMMERCIAL.test(caption) && !/transfer|deal|contract|club|manager/i.test(caption)) {
      return { eligible: false, reason: "commercial_non_news" };
    }
    return { eligible: true, reason: "romano_editorial_source" };
  }
  if (SCORE_ONLY.test(caption)) return { eligible: false, reason: "generic_score" };
  if (COMMERCIAL.test(caption)) return { eligible: false, reason: "commercial" };
  if (BIRTHDAY.test(caption) && !/retires?|death|dies|appointed|signs|leaves/i.test(caption)) {
    return { eligible: false, reason: "birthday" };
  }
  if (ENTERTAINMENT.test(caption)) return { eligible: false, reason: "entertainment" };
  if (HIGHLIGHT_ONLY.test(caption) && !/record|suspended|injury|final|official/i.test(caption)) {
    return { eligible: false, reason: "highlights_only" };
  }
  return { eligible: true, reason: "requires_editorial_judgment" };
}

function normalized(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("en").replace(/\s+/g, " ").trim();
}

function supportedByCaption(caption: string, value: string | null): boolean {
  return value === null || normalized(caption).includes(normalized(value));
}

export function unsafeAnalysis(): RawPostAnalysis {
  return { decision: "needs_review", reason_codes: ["unsafe_input"], assertions: [], event_candidates: [] };
}

export function enforceAnalysisInvariants(input: RawPostAIInput, proposal: RawPostAnalysis): RawPostAnalysis {
  if (unsafeNewsData(input) || unsafeNewsData(proposal)) {
    // An injected candidate cannot name an event to create, hide or advance.
    return unsafeAnalysis();
  }
  const invalidEvidence = proposal.assertions.some(
    (assertion) => !input.caption.includes(assertion.evidence_excerpt) || assertion.modality === "official" || assertion.predicate === "unsupported",
  );
  const invalidEntities = proposal.event_candidates.some((event) =>
    [...event.players, ...event.clubs, ...event.competitions, event.from_club, event.to_club]
      .filter((value): value is string => value !== null)
      .some((value) => !supportedByCaption(input.caption, value)),
  );
  // A fee phrase does not establish currency, base, add-ons or duration.
  // The controlled frames have no verified monetary or first-party source.
  const unsupported = proposal.event_candidates.some(event =>
    event.transfer_fee !== null || event.contract_length !== null || event.official_basis !== null ||
    event.transfer_status === "official" || !input.caption.includes(event.event_proposition) ||
    (event.transfer_status === "here_we_go" && event.transfer_outcome && event.transfer_outcome !== "pending"));

  const normalizedEvents = proposal.event_candidates.map((event): EventCandidateProposal => {
    if (event.transfer_status === "here_we_go") {
      return { ...event, official_basis: null, transfer_outcome: "pending" };
    }
    if (event.official_basis === "first_party_official") {
      return { ...event, official_basis: "source_reports_official" };
    }
    return event;
  });

  if (invalidEvidence || invalidEntities || unsupported) {
    return {
      ...proposal,
      decision: "needs_review",
      reason_codes: [...new Set([...proposal.reason_codes, "unsupported_ai_output"])],
      event_candidates: normalizedEvents,
    };
  }
  if (input.source === "433" && proposal.decision === "keep" && proposal.event_candidates.length === 0) {
    return { ...proposal, decision: "needs_review", reason_codes: [...proposal.reason_codes, "missing_event"] };
  }
  return { ...proposal, event_candidates: normalizedEvents };
}

// Personnel and competition reports can supply a single club without
// describing a transfer destination. Preserve the original event key.
export function publicClub(event: EventCandidateProposal) {
  return event.to_club ?? (event.category !== "transfer" && event.clubs.length === 1 ? event.clubs[0] : null);
}

export function transferWindowFor(timestamp: string): string {
  const date = new Date(timestamp);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  if (month <= 3) return `${year}-winter`;
  if (month <= 9) return `${year}-summer`;
  return `${year + 1}-winter`;
}

export function buildEventKey(event: EventCandidateProposal, timestamp: string): string {
  const parts = [
    event.category,
    event.players[0] ?? "",
    event.from_club ?? "",
    event.to_club ?? "",
    event.competitions[0] ?? "",
    event.category === "transfer" ? transferWindowFor(timestamp) : timestamp.slice(0, 10),
  ];
  return parts.map(normalized).join("|");
}

export function canAutoMerge(left: EventCandidateProposal, right: EventCandidateProposal, leftAt: string, rightAt: string): boolean {
  if (left.category !== right.category) return false;
  if (left.category === "transfer" && transferWindowFor(leftAt) !== transferWindowFor(rightAt)) return false;
  if (normalized(left.players[0] ?? "") !== normalized(right.players[0] ?? "")) return false;
  if (left.to_club && right.to_club && normalized(left.to_club) !== normalized(right.to_club)) return false;
  if (left.from_club && right.from_club && normalized(left.from_club) !== normalized(right.from_club)) return false;
  return Boolean(left.players[0] || left.clubs[0] || left.competitions[0]);
}

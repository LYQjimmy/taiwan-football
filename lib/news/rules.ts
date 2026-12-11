import type { EventCandidateProposal, RawPostAnalysis, RawPostAIInput } from "./types";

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

export function enforceAnalysisInvariants(input: RawPostAIInput, proposal: RawPostAnalysis): RawPostAnalysis {
  const invalidEvidence = proposal.assertions.some(
    (assertion) => !supportedByCaption(input.caption, assertion.evidence_excerpt),
  );
  const invalidEntities = proposal.event_candidates.some((event) =>
    [...event.players, ...event.clubs, ...event.competitions, event.from_club, event.to_club]
      .filter((value): value is string => value !== null)
      .some((value) => !supportedByCaption(input.caption, value)),
  );
  const invalidFee = proposal.event_candidates.some((event) => {
    if (!event.transfer_fee) return false;
    return !supportedByCaption(input.caption, event.transfer_fee.wording);
  });

  const normalizedEvents = proposal.event_candidates.map((event): EventCandidateProposal => {
    if (event.transfer_status === "here_we_go") {
      // Revalidating an already normalized sidecar candidate preserves its identity.
      if (event.official_basis === null && event.transfer_outcome !== null) return event;
      return { ...event, official_basis: null, transfer_outcome: event.transfer_outcome ?? "pending" };
    }
    if (event.official_basis === "first_party_official") {
      return { ...event, official_basis: "source_reports_official" };
    }
    return event;
  });

  if (invalidEvidence || invalidEntities || invalidFee) {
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

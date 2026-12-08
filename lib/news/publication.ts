import type { AssertionForArticle, EventCandidateProposal } from "./types";

// Use the same predicate before pagination and inside the publication batch.
// A later keep cannot clear a review or silently resolve a conflicting source.
export const PUBLIC_EVENT = `e.review_state = 'auto_approved' AND e.merged_into_event_id IS NULL
  AND (e.transfer_status IS NULL OR e.transfer_status <> 'official')
  AND NOT EXISTS (
    SELECT 1 FROM event_sources disputed
    JOIN source_assertions claim ON claim.assertion_id = disputed.assertion_id
    WHERE disputed.event_id = e.event_id AND (
      claim.assertion_status = 'needs_review' OR
      (disputed.source_role = 'contradicting' AND claim.assertion_status NOT IN ('contradicted','retracted','superseded'))
    )
  )`;

export type ExistingEvent = Pick<EventCandidateProposal,
  "transfer_status" | "transfer_outcome" | "bid_status" | "agreement_scope"> & {
  event_id: string;
  last_source_published_at: string;
  publishable: number;
};

const progress = ["rumour", "interest", "contact", "negotiations", "bid", "agreement", "here_we_go", "official"];
const bids: Record<string, readonly string[]> = {
  preparing: ["submitted", "withdrawn"],
  submitted: ["accepted", "rejected", "withdrawn"],
  accepted: [], rejected: [], withdrawn: [],
};

const terminal = {
  completed: /\b(?:has (?:completed|finalised|finalized) (?:his |her |the )?(?:transfer|move|deal)|(?:transfer|move|deal) (?:is |has been )?completed|has (?:joined|signed for))\b|已完成轉會/u,
  collapsed: /\b(?:talks|negotiations|deal|move|transfer)\b[^.!?;]*\b(?:collapsed|fallen through|broken down|is off)\b|(?:談判|交易|轉會)(?:已經|已)?破裂/u,
  cancelled: /\b(?:transfer|move|deal)\b[^.!?;]*\b(?:cancelled|canceled|called off)\b|(?:交易|轉會)(?:已經|已)?取消/u,
  staying: /\b(?:is staying|will stay|will remain)\b|確定留隊/u,
};

// A clipped excerpt can omit a negation or condition. Limit automatic terminal
// transitions to explicit wording in both the caption and the selected evidence.
const uncertain = /\b(?:no|not|never|may|might|could|would|if|unless|expected|unlikely|denied|denies|almost|possibly|rumou?red|false|untrue|fake)\b|n['’]t\b|[?未否或疑]/u;
const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

function supportsOutcome(event: EventCandidateProposal, evidence: AssertionForArticle[], caption: string) {
  const outcome = event.transfer_outcome;
  const signals = Object.entries(terminal).filter(([, pattern]) => pattern.test(caption));
  if (!outcome || outcome === "pending") return signals.length === 0;
  if (signals.length !== 1 || signals[0][0] !== outcome || uncertain.test(caption)) return false;
  return evidence.some(({ modality, evidence_excerpt }) => {
    const excerpt = normalize(evidence_excerpt);
    return (modality === "reported" || modality === "official") && caption.includes(excerpt) &&
      Boolean(event.players[0] && excerpt.includes(normalize(event.players[0]))) &&
      (!event.to_club || outcome === "staying" || excerpt.includes(normalize(event.to_club))) &&
      terminal[outcome].test(excerpt);
  });
}

export function transition(previous: ExistingEvent | null, event: EventCandidateProposal,
  publishedAt: string, evidence: AssertionForArticle[], rawCaption: string) {
  if (event.category !== "transfer") return previous && !previous.publishable ? "review" : "publish";
  const caption = normalize(rawCaption);
  const old = previous?.transfer_outcome;
  const next = event.transfer_outcome;
  const oldFinal = old && old !== "pending";
  const nextFinal = next && next !== "pending";
  const bid = previous?.bid_status;
  const incoming = event.bid_status;
  const finalBids = ["accepted", "rejected", "withdrawn"];

  // Opposite final reports are material even when the losing report arrived late.
  if (oldFinal && nextFinal && old !== next) return "conflict";
  if (bid && incoming && bid !== incoming && finalBids.includes(bid) && finalBids.includes(incoming)) return "conflict";
  if (/\b(?:denies|denied|denial|no agreement|no deal|talks? (?:are )?off|not agreed|not true)\b|否認|未達成協議/u.test(caption)) return "conflict";
  if (previous && !previous.publishable) return "review";
  if (!Number.isFinite(Date.parse(publishedAt))) return "review";
  if (previous && !Number.isFinite(Date.parse(previous.last_source_published_at))) return "review";
  if (previous && Date.parse(publishedAt) < Date.parse(previous.last_source_published_at)) {
    return nextFinal && !oldFinal ? "review" : "ignore";
  }
  if (event.agreement_scope === "full_agreement" && (uncertain.test(caption) ||
      !evidence.some(item => /\b(?:full|complete|total) agreement\b|全面協議/u.test(normalize(item.evidence_excerpt))))) return "review";
  if (!evidence.length || event.transfer_status === "official" ||
      (event.transfer_status === "here_we_go" && next === "completed") ||
      !supportsOutcome(event, evidence, caption)) return "review";
  if (!previous) return "publish";
  if (oldFinal && next !== old) return next === "pending" ? "conflict" : "ignore";
  if (bid && bid !== "none" && incoming && incoming !== "none" && bid !== incoming &&
      !bids[bid]?.includes(incoming)) return "conflict";
  const scope = previous.agreement_scope;
  if (scope && scope !== "unknown" && event.agreement_scope && event.agreement_scope !== "unknown" &&
      scope !== event.agreement_scope && event.agreement_scope !== "full_agreement") return "review";

  if (previous.transfer_status && !event.transfer_status && !nextFinal && (!incoming || incoming === "none")) return "ignore";
  if (previous.transfer_status && event.transfer_status &&
      progress.indexOf(event.transfer_status) < progress.indexOf(previous.transfer_status) && !nextFinal) return "ignore";
  return "publish";
}

export function retainedProgress(previous: ExistingEvent | null, event: EventCandidateProposal) {
  const old = previous?.transfer_status;
  return old && (!event.transfer_status || progress.indexOf(old) > progress.indexOf(event.transfer_status))
    ? old : event.transfer_status;
}

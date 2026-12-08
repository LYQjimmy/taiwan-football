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
// transitions to explicit wording in the selected evidence and its context.
const uncertain = /\b(?:no|not|never|may|might|could|would|if|unless|expected|unlikely|denied|denies|almost|possibly|rumou?red|false|untrue|fake)\b|n['’]t\b|[?未否或疑]/u;
const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

function supportsOutcome(event: EventCandidateProposal, evidence: AssertionForArticle[], caption: string,
  outcome = event.transfer_outcome) {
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

// Keep the sentence around a clipped quote (including any negation), but
// never borrow another report's wording from a multi-sentence excerpt.
function scopedEvidence(event: EventCandidateProposal, evidence: AssertionForArticle[], rawCaption: string) {
  const player = normalize(event.players[0] ?? "");
  const parties = [...event.players, ...event.clubs, event.from_club ?? "", event.to_club ?? ""].map(normalize);
  const caption = normalize(rawCaption);
  const sentences = caption.split(/(?<=[.!?。！？;；])\s*/u).filter(Boolean);
  return evidence.flatMap(assertion => {
    const excerpt = normalize(assertion.evidence_excerpt);
    const subject = normalize(assertion.subject_text);
    const matches = caption.includes(excerpt)
      ? sentences.filter(sentence => sentence.includes(excerpt) || excerpt.includes(sentence))
      : [];
    const relevant = matches.filter(sentence => player && sentence.includes(player));
    if (player && !relevant.length && subject && !parties.includes(subject) && excerpt.includes(subject)) return [];
    const parts = relevant.length ? relevant : matches;
    const context = parts.join(" ");
    const quote = parts.map(part => part.includes(excerpt) ? excerpt : part).join(" ");
    return [{ assertion, context, local: { ...assertion, evidence_excerpt: quote } }];
  });
}

const denial = /\b(?:denies|denied|denial|no agreement|no deal|talks? (?:are )?off|not agreed|not true)\b|否認|未達成協議/u;
const pendingTalks = /\bno (?:deal|agreement) yet\b/u;

// Only a direct denial by a named party can label an agreement assertion
// contradictory. Other negative wording can trigger review without that label.
function deniesAgreement(event: EventCandidateProposal, quote: string, context: string) {
  if (!event.players[0] || !event.to_club) return false;
  const direct = /^(.+?) (?:denies|denied) (?:any |an |the )?(?:agreement|deal) with (.+?)[.!]?$/u.exec(quote);
  if (!direct || uncertain.test(context.replace(/\b(?:denies|denied)\b/u, ""))) return false;
  const player = normalize(event.players[0]);
  const club = normalize(event.to_club);
  return (direct[1] === player && direct[2] === club) || (direct[1] === club && direct[2] === player);
}

export function transition(previous: ExistingEvent | null, event: EventCandidateProposal,
  publishedAt: string, evidence: AssertionForArticle[], rawCaption: string) {
  return assessPublication(previous, event, publishedAt, evidence, rawCaption).action;
}

export function assessPublication(previous: ExistingEvent | null, event: EventCandidateProposal,
  publishedAt: string, selected: AssertionForArticle[], rawCaption: string) {
  const conflicts = new Set<string>();
  if (event.category !== "transfer") {
    return { action: previous && !previous.publishable ? "review" : "publish", selected, conflicts };
  }
  const scoped = scopedEvidence(event, selected, rawCaption);
  const evidence = scoped.map(item => item.assertion);
  if (selected.length && !scoped.length && previous) return { action: "ignore", selected: evidence, conflicts };

  const agreed = previous?.transfer_status === "agreement" || previous?.transfer_status === "here_we_go" ||
    previous?.transfer_outcome === "completed";
  const old = previous?.transfer_outcome;
  const outcomes = Object.keys(terminal) as (keyof typeof terminal)[];
  for (const { local, context } of scoped) {
    const opposite = old && old !== "pending" && outcomes.some(outcome =>
      outcome !== old && supportsOutcome(event, [local], context, outcome));
    if (opposite || (agreed && (local.modality === "reported" || local.modality === "official") &&
        deniesAgreement(event, local.evidence_excerpt, context))) {
      conflicts.add(local.assertion_id);
    }
  }
  const action = conflicts.size ? "conflict" : scopedTransition(previous, event, publishedAt,
    scoped.map(item => item.local), scoped.map(item => item.context).join(" "));
  return { action, selected: evidence, conflicts };
}

function scopedTransition(previous: ExistingEvent | null, event: EventCandidateProposal,
  publishedAt: string, evidence: AssertionForArticle[], caption: string) {
  const old = previous?.transfer_outcome;
  const next = event.transfer_outcome;
  const oldFinal = old && old !== "pending";
  const nextFinal = next && next !== "pending";
  const bid = previous?.bid_status;
  const incoming = event.bid_status;
  const finalBids = ["accepted", "rejected", "withdrawn"];

  // Incompatible proposals alone warrant review, not a claim of contradictory evidence.
  if (bid && incoming && bid !== incoming && finalBids.includes(bid) && finalBids.includes(incoming)) return "review";
  if (previous && !previous.publishable) return "review";
  if (!Number.isFinite(Date.parse(publishedAt))) return "review";
  if (previous && !Number.isFinite(Date.parse(previous.last_source_published_at))) return "review";
  if (previous && Date.parse(publishedAt) < Date.parse(previous.last_source_published_at)) {
    // A denial that names the same parties but cannot be classified safely
    // still requires review. An older "no deal yet" describes the earlier stage.
    if (event.players[0] && caption.includes(normalize(event.players[0])) &&
        (!event.to_club || caption.includes(normalize(event.to_club))) &&
        denial.test(caption.replace(pendingTalks, ""))) return "review";
    return nextFinal && !oldFinal && supportsOutcome(event, evidence, caption) ? "review" : "ignore";
  }
  if (oldFinal && nextFinal && old !== next) return "review";
  if (!caption) return "review";
  const negotiating = (!next || next === "pending") && !oldFinal &&
    [previous?.transfer_status, event.transfer_status].every(status => !status || progress.indexOf(status) < progress.indexOf("agreement"));
  if (denial.test(negotiating ? caption.replace(pendingTalks, "") : caption)) return "review";
  if (event.agreement_scope === "full_agreement" && (uncertain.test(caption) ||
      !evidence.some(item => /\b(?:full|complete|total) agreement\b|全面協議/u.test(normalize(item.evidence_excerpt))))) return "review";
  if (!evidence.length || event.transfer_status === "official" ||
      (event.transfer_status === "here_we_go" && next === "completed") ||
      !supportsOutcome(event, evidence, caption)) return "review";
  if (!previous) return "publish";
  if (oldFinal && next !== old) return next === "pending" ? "review" : "ignore";
  if (bid && bid !== "none" && incoming && incoming !== "none" && bid !== incoming &&
      !bids[bid]?.includes(incoming)) return "review";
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

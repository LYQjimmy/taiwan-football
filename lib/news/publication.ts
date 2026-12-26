import type { AssertionForArticle, EventCandidateProposal } from "./types";

// Use the same predicate before pagination and inside the publication batch.
// A later keep cannot clear a review or silently resolve a conflicting source.
export const UNDISPUTED = `e.merged_into_event_id IS NULL
  AND (e.transfer_status IS NULL OR e.transfer_status <> 'official')
  AND NOT EXISTS (
    SELECT 1 FROM event_sources disputed
    LEFT JOIN source_assertions claim ON claim.assertion_id = disputed.assertion_id
    WHERE disputed.event_id = e.event_id AND (
      claim.assertion_id IS NULL OR claim.raw_post_id IS NOT disputed.raw_post_id
      OR claim.assertion_status = 'needs_review'
      OR disputed.source_role IN ('contradicting','needs_review')
    )
  )`;

export const PUBLIC_EVENT = `e.review_state = 'auto_approved' AND ${UNDISPUTED}`;

// A reviewed decision applies to this immutable revision only. Never use it
// as blanket authorization for the next machine-generated edition.
export const READABLE_EVENT = `${UNDISPUTED} AND (e.review_state='auto_approved' OR EXISTS (
  SELECT 1 FROM assertion_status_history audit JOIN article_evidence used ON used.assertion_id=audit.assertion_id
  JOIN source_assertions approved ON approved.assertion_id=used.assertion_id
  WHERE e.review_state='reviewed:'||audit.history_id AND used.article_revision_id=r.article_revision_id
    AND audit.cause_observation_id=approved.observation_id AND audit.next_status='active'
    AND CASE WHEN json_valid(audit.reason) THEN
      json_extract(audit.reason,'$.decision')='approve'
      AND json_extract(audit.reason,'$.eventId')=e.event_id
      AND json_extract(audit.reason,'$.revision')=r.article_revision_id
      AND length(json_extract(audit.reason,'$.actor'))=64
      AND length(json_extract(audit.reason,'$.version'))=64
    ELSE 0 END))`;

// Only an exact, live and cited observation may complete its own hold.
export const PENDING_ARTICLE = `SELECT 1 FROM event_sources pending
  LEFT JOIN source_assertions held ON held.assertion_id = pending.assertion_id AND held.raw_post_id=pending.raw_post_id
  WHERE pending.event_id = e.event_id AND pending.source_role = 'pending_revision'`;

export type ExistingEvent = Pick<EventCandidateProposal,
  "transfer_status" | "transfer_outcome" | "bid_status" | "agreement_scope"> & {
  event_id: string;
  last_source_published_at: string;
  publishable: number;
  bidEvidence?: (AssertionForArticle & { caption_raw: string })[];
};

const progress = ["rumour", "interest", "contact", "negotiations", "bid", "agreement", "here_we_go", "official"];
const bids: Record<string, readonly string[]> = {
  preparing: ["submitted", "withdrawn"],
  submitted: ["accepted", "rejected", "withdrawn"],
  accepted: [], rejected: [], withdrawn: [],
};

const terminal = {
  completed: /\b(?:has (?:completed|finalised|finalized) (?:his |her |the )?(?:transfer|move|deal)|(?:transfer|move|deal) (?:is |has been )?completed|has (?:joined|signed for))\b|已完成轉會/u,
  collapsed: /\b(?:talks|negotiations|deal|move|transfer)\b[^.!?;]*\b(?:collapsed|fell through|fallen through|broken down|is off)\b|(?:談判|交易|轉會)(?:已經|已)?破裂/u,
  cancelled: /\b(?:transfer|move|deal)\b[^.!?;]*\b(?:cancelled|canceled|called off)\b|(?:交易|轉會)(?:已經|已)?取消/u,
  staying: /\b(?:is staying|will stay|will remain)\b|確定留隊/u,
};

// A clipped excerpt can omit a negation or condition. Limit automatic terminal
// transitions to explicit wording in the selected evidence and its context.
const uncertain = /\b(?:no|not|never|may|might|could|would|if|unless|expected|unlikely|denied|denies|almost|possibly|rumou?red|false|untrue|fake)\b|n['’]t\b|[?未否或疑]|不實|有誤|incorrect/u;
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
    const context = sentences.filter((sentence, i) => parts.includes(sentence) ||
      (parts.includes(sentences[i - 1]) && /^(?:(?:this|that|the|these|those) (?:reports?|claims?|news|rumou?rs?)|this|that|it) (?:is|are|was|were) (?:false|untrue|incorrect|not true)\b|^(?:該|此|這則)(?:消息|報導|傳聞)(?:並非屬實|不實|有誤)/u.test(sentence)) ||
      (parts.includes(sentences[i + 1]) && /^(?:false report|correction|更正|不實消息)[:：]/u.test(sentence))
    ).join(" ");
    // An immediately following anonymous bid update can refer to the named
    // deal ("The opening bid was rejected"). Keep only a self-contained clause.
    const continuation = sentences.filter((part, i) => parts.includes(sentences[i - 1]) &&
      excerpt.includes(part) && /^the (?:opening |initial |first |second )?(?:bid|offer) was (?:accepted|rejected|withdrawn)[.!]?$/u.test(part));
    const quote = [...new Set([...parts.map(part => part.includes(excerpt) ? excerpt : part), ...continuation])].join(" ");
    return [{ assertion, context: [context, ...continuation].join(" ").trim(), local: { ...assertion, evidence_excerpt: quote } }];
  });
}

const finalBids = new Set(["accepted", "rejected", "withdrawn"]);

export function differingFinalBids(current: ExistingEvent["bid_status"], incoming: EventCandidateProposal["bid_status"]) {
  return current !== incoming && finalBids.has(current ?? "") && finalBids.has(incoming ?? "");
}

// Each claim here was rendered against the same player and club. Compare
// only explicit rounds from the matched sentences, never their input order.
export function compatibleBidDecisions(event: EventCandidateProposal, claims: readonly {
  facts: Partial<Pick<EventCandidateProposal, "bid_status">>;
  bidRound: number | null;
}[]) {
  const decisions = claims.filter(c => finalBids.has(c.facts.bid_status ?? ""));
  if (new Set(decisions.map(c => c.facts.bid_status)).size < 2) return true;
  const rounds = new Map<number, EventCandidateProposal["bid_status"]>();
  for (const { bidRound, facts } of decisions) {
    if (bidRound === null || !facts.bid_status) return false;
    if (rounds.has(bidRound) && rounds.get(bidRound) !== facts.bid_status) return false;
    rounds.set(bidRound, facts.bid_status);
  }
  return rounds.get(Math.max(...rounds.keys())) === event.bid_status;
}

// A status label is not evidence. Require a contextualized statement about
// these parties. A supported result can still have an unknown round.
// Match the action to a bid, including "the bid for Player A was accepted".
const bidAction: Record<string, RegExp> = {
  preparing: /\b(?:prepar(?:e|es|ing)|readying) (?:an? |the )?(?:\w+ ){0,2}(?:bid|offer)\b|準備(?:提出)?報價/u,
  submitted: /\b(?:submitted|made|tabled|lodged) (?:an? |the )?(?:\w+ ){0,2}(?:bid|offer)\b|\b(?:bid|offer)(?: for @player)? (?:was |has been )?submitted\b|(?:提交|提出)報價/u,
  accepted: /\baccepted (?:an? |the |their |his |her )?(?:\w+ ){0,2}(?:bid|offer)\b|\b(?:bid|offer)(?: for @player)? (?:was |has been )?accepted\b|接受報價|報價獲(?:得)?接受/u,
  rejected: /\brejected (?:an? |the |their |his |her )?(?:\w+ ){0,2}(?:bid|offer)\b|\b(?:bid|offer)(?: for @player)? (?:was |has been )?rejected\b|拒絕報價|報價遭(?:到)?拒絕/u,
  withdrawn: /\bwithdr(?:ew|awn) (?:an? |the |their |his |her )?(?:\w+ ){0,2}(?:bid|offer)\b|\b(?:bid|offer)(?: for @player)? (?:was |has been )?withdrawn\b|撤回報價|報價已撤回/u,
};

function bidReports(event: EventCandidateProposal, status: EventCandidateProposal["bid_status"],
  scoped: ReturnType<typeof scopedEvidence>) {
  const player = normalize(event.players[0] ?? "");
  const club = normalize(event.to_club ?? "");
  const ordinals: Record<string, number> = { opening: 1, initial: 1, first: 1, second: 2, third: 3, fourth: 4 };
  return scoped.flatMap(({ local, context }) => {
    const quote = local.evidence_excerpt;
    if (!player || !club || !quote.includes(player) || !quote.includes(club) ||
        !["reported", "official"].includes(local.modality) || uncertain.test(context)) return [];
    const mentions = context.match(/\b(?:bid|offer)\b|報價/gu) ?? [];
    const results = context.match(/\b(?:accepted|rejected|withdrawn)\b|接受|拒絕|撤回/gu) ?? [];
    if (!mentions.length || !status || !bidAction[status]?.test(quote.replaceAll(player, "@player"))) return [];
    // Several bids or decisions in the same context cannot be paired by position.
    const ordinal = mentions.length === 1 && results.length === 1
      ? /\b(opening|initial|first|second|third|fourth|\d+(?:st|nd|rd|th))\s+(?:bid|offer)\b/u.exec(quote)?.[1] ?? ""
      : "";
    const round = ordinals[ordinal] ?? (Number.parseInt(ordinal, 10) || null);
    return [{ id: local.assertion_id, round, singleAction: results.length <= 1 && mentions.length === 1 }];
  });
}

function compareBids(previous: ExistingEvent, event: EventCandidateProposal,
  scoped: ReturnType<typeof scopedEvidence>, conflicts: Set<string>) {
  const incoming = bidReports(event, event.bid_status, scoped);
  if (!incoming.length) return "unsupported";
  const prior = (previous.bidEvidence ?? []).flatMap(item =>
    bidReports(event, previous.bid_status, scopedEvidence(event, [item], item.caption_raw)));
  const round = prior[0]?.round;
  const next = incoming[0].round;
  if (!round || !next || prior.some(item => item.round !== round) || incoming.some(item => item.round !== next)) {
    return "unknown";
  }
  if (round !== next) return next > round ? "later" : "earlier";
  for (const item of incoming) conflicts.add(item.id);
  return "same";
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
  const bidRound = previous && differingFinalBids(previous.bid_status, event.bid_status)
    ? compareBids(previous, event, scoped, conflicts) : null;
  const bidSupported = !event.bid_status || event.bid_status === "none" || event.bid_status === previous?.bid_status ||
    bidReports(event, event.bid_status, scoped).some(report => report.singleAction);
  const action = conflicts.size ? "conflict" : scopedTransition(previous, event, publishedAt,
    scoped.map(item => item.local), scoped.map(item => item.context).join(" "), bidRound, bidSupported);
  return { action, selected: evidence, conflicts };
}

function scopedTransition(previous: ExistingEvent | null, event: EventCandidateProposal,
  publishedAt: string, evidence: AssertionForArticle[], caption: string, bidRound: ReturnType<typeof compareBids> | null, bidSupported: boolean) {
  const old = previous?.transfer_outcome;
  const next = event.transfer_outcome;
  const oldFinal = old && old !== "pending";
  const nextFinal = next && next !== "pending";
  const bid = previous?.bid_status;
  const incoming = event.bid_status;
  if (previous && !previous.publishable) return "review";
  if (!Number.isFinite(Date.parse(publishedAt))) return "review";
  if (previous && !Number.isFinite(Date.parse(previous.last_source_published_at))) return "review";
  const order = previous ? Date.parse(publishedAt) - Date.parse(previous.last_source_published_at) : 0;
  // Do not infer a round from arrival time. Only advance when both the
  // explicit sequence and the source timestamps agree.
  if (bidRound === "unknown" || (bidRound === "later" && order <= 0) || (bidRound === "earlier" && order >= 0)) return "review";
  if (order < 0) {
    // A denial that names the same parties but cannot be classified safely
    // still requires review. An older "no deal yet" describes the earlier stage.
    if (event.players[0] && caption.includes(normalize(event.players[0])) &&
        (!event.to_club || caption.includes(normalize(event.to_club))) &&
        denial.test(caption.replace(pendingTalks, ""))) return "review";
    const destination = normalize(event.to_club ?? "");
    if (nextFinal && old !== next && event.players[0] && destination &&
        evidence.some(item => {
          const quote = normalize(item.evidence_excerpt);
          return ["reported", "official"].includes(item.modality) &&
            quote.includes(normalize(event.players[0])) && quote.includes(destination) &&
            /\b(?:transfer|move|deal|negotiations)\b|轉會|交易/u.test(quote) && !uncertain.test(caption) &&
            !/\b(?:interested|interest|in talks|considering)\b/u.test(quote);
        })) return "review";
    return nextFinal && !oldFinal && supportsOutcome(event, evidence, caption) ? "review" : "ignore";
  }
  if (oldFinal && nextFinal && old !== next) return "review";
  if (!caption || !bidSupported) return "review";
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
  if (bidRound !== "later" && bid && bid !== "none" && incoming && incoming !== "none" && bid !== incoming &&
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

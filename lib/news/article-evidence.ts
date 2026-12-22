import { currentObservation, granted } from "./observation-sql";
import { publicClub, unsafeNewsData } from "./rules";
import type { NewsEnum } from "./vocabulary";
import type { NewsField } from "./validation";
import { compatibleBidDecisions } from "./publication";
import type { AssertionForArticle, EventCandidateProposal, RawPostAnalysis } from "./types";

// Reused by the drafting snapshot, the final publication batch and public reads.
export const evidenceRelations = `FROM event_sources es
  JOIN source_assertions s ON s.assertion_id = es.assertion_id AND s.raw_post_id = es.raw_post_id
  JOIN raw_posts p ON p.raw_post_id = s.raw_post_id AND p.source = s.source
  JOIN raw_post_revisions v ON v.raw_post_id = p.raw_post_id AND v.revision_id = s.revision_id
    AND p.current_revision_id = v.revision_id AND v.content_hash = p.content_hash
  ${currentObservation} AND o.observation_id=s.observation_id`;

export const eligibleEvidence = `${granted('p.source')} AND s.assertion_status = 'active' AND es.source_role IN ('primary','corroborating','pending_revision')
  AND p.unavailable_at IS NULL AND v.unavailable_at IS NULL AND s.source IN ('433','fabriziorom')
  AND length(trim(s.evidence_excerpt)) > 0 AND instr(v.caption_raw,s.evidence_excerpt) > 0
  AND (v.source_permalink LIKE 'https://www.instagram.com/%' OR v.source_permalink LIKE 'https://instagram.com/%')`;


// Keep the same renderer limits on both paths. A hold describes evidence
// we cannot render, not an invalid Gemini response. Never alter the event.
export function renderingBlocker(event: EventCandidateProposal) {
  if (event.transfer_fee) return "transfer_fee";
  if (event.contract_length) return "contract_length";
  if (event.official_basis) return "official_basis";
  if (event.subcategory) return "subcategory";
  if (event.from_club) return "from_club";
  if (event.players.length > 1) return "players";
  if (event.competitions.length > 1) return "competitions";
  if (event.clubs.some(club => club !== publicClub(event))) return "clubs";
  return null;
}

export class PublicationHold extends Error {
  readonly reason = "publication_hold";
  readonly field: NewsField;
  constructor(event: EventCandidateProposal) {
    super("publication_hold");
    this.field = renderingBlocker(event) ?? "assertions";
  }
}

// A renderer must recognize the entire assertion in context. Its Chinese output
// is also the exact span that can be attributed to this assertion in a revision.
type Facts = Pick<EventCandidateProposal, "transfer_status" | "transfer_outcome" | "bid_status" | "agreement_scope">;
type Identity = Pick<EventCandidateProposal, "category" | "players" | "to_club" | "competitions">;
type Frame = readonly [RegExp, string, Partial<Facts> | Exclude<NewsEnum<"predicate">, "unsupported">];
const transferFrames: Frame[] = [
  [/^@p negotiates with @c$/iu, "@p 與 @c 正在談判。", { transfer_status: "negotiations" }],
  [/^@p (?:has )?(?:completed (?:the|his|her) (?:transfer|move) to|joined|signed for) @c$/iu, "@p 已完成轉會，加盟 @c。", { transfer_outcome: "completed" }],
  [/^@p and @c (?:have )?reached an agreement$/iu, "@p 與 @c 已達成協議。", { transfer_status: "agreement" }],
  [/^@p (?:has )?agreed personal terms with @c$/iu, "@p 與 @c 已就個人條件達成協議。", { transfer_status: "agreement", agreement_scope: "personal_terms" }],
  [/^@p['’]s (?:transfer|move) to @c (?:has collapsed|fell through)$/iu, "@p 轉會至 @c 的交易破局。", { transfer_outcome: "collapsed" }],
  [/^@p and @c are negotiating, no deal yet$/iu, "@p 與 @c 仍在談判，尚未成交。", { transfer_status: "negotiations" }],
  [/^@p to @c, here we go$/iu, "@p 與 @c 的轉會出現「Here we go」報導。", { transfer_status: "here_we_go" }],
  [/^@c (?:has )?(?:submitted|made|tabled) (?:a|an) (?:bid|offer) for @p$/iu, "@c 已為 @p 提出報價。", { transfer_status: "bid", bid_status: "submitted" }],
  [/^@c is preparing (?:a|an) (?:bid|offer) for @p$/iu, "@c 正準備為 @p 報價。", { transfer_status: "bid", bid_status: "preparing" }],
  [/^@c (?:has withdrawn|withdrew) its (?:bid|offer) for @p$/iu, "@c 已撤回對 @p 的報價。", { transfer_status: "bid", bid_status: "withdrawn" }],
];
const personnelFrames: Frame[] = [
  [/^@c (?:has |have )?appointed @p as (?:their |its )?(?:head coach|manager)$/iu, "@c 已任命 @p 為主教練。", "appointed"],
  [/^@p (?:has )?resigned as (?:head coach|manager) of @c$/iu, "@p 已辭去 @c 主教練職務。", "resigned"],
];
const majorNewsFrames: Frame[] = [
  [/^@c (?:has |have )?won (?:the )?@t$/iu, "@c 已贏得 @t 冠軍。", "won"],
];
// A model must not absorb a qualifier, a direction or an entire clause into
// an entity name and thereby manufacture a match for a stronger frame.
function plausibleName(value: string) {
  const name = value.normalize("NFKC");
  return name === value.trim() && /^[\p{L}\p{M}\d][\p{L}\p{M}\d '’.-]*$/u.test(name) &&
    !/\b(?:no|not|never|neither|nor|denies|denied|false|may|might|would|could|will|if|unless|expected|rumou?r|reportedly|officially|unlikely|possibly|allegedly|and|or|from|to|for|on|loan|until|contract|join|joined|signed|bid|accepted|rejected|years?|million|eur|usd|gbp)\b|n['’]t\b|未曾|否認|並未|不會|可能|據報/iu.test(name);
}

const denial = /\b(?:false|untrue|incorrect|inaccurate|fake|denied|denies|deny|disputes|disputed|refutes|refuted|retracts|retracted|withdrawn|unconfirmed|unverified|premature|debunked|not true|not correct|not confirmed|no truth|not the case|not accurate|not happening|not done|not agreed|did not|never happened|never agreed|isn['’]t true|didn['’]t|no agreement|no deal)\b|不實|有誤|否認|並非屬實|尚未證實/iu;
const reference = /^(?:(?:this|that|the|these|those|such) (?:reports?|claims?|news|rumou?rs?|story|transfer|deal|agreement|move|bid)|this|that|it|they|he|she|both (?:clubs|parties)|sources?|correction|update|false|incorrect|no|not true|no deal|no agreement|no truth)\b|^(?:該|此|這則|上述|更正|不實)/iu;

// A matched sentence can be the example being discussed, not a report.
// Keep the quoted span and its neighbouring context, including a trailing
// disclaimer. Do not let an unrelated passage elsewhere qualify every event.
const nonReport = /\b(?:hypothetic(?:al(?:ly)?)?|counterfactual|fiction(?:al)?|fictitious|imaginary|imagine|suppose|what if|alternate universe|made[- ]up|simulation|satire|parody|for (?:example|illustration)|(?:mock|example|sample) (?:sentence|headline|report|scenario|announcement)|quote[ds]?|quoting|quotation|not (?:real|actual|a real report))\b|假設|假想|虛構|虚构|純屬示例|舉例|引用|模擬|模拟|並非事實/iu;

export function qualifiedExcerpt(caption: string, excerpt: string) {
  const start = caption.indexOf(excerpt);
  if (start < 0 || !excerpt.trim()) return false;
  const before = caption.slice(0, start).trim().split(/(?<=[.!?。！？])\s*/u).at(-1) ?? "";
  const after = caption.slice(start + excerpt.length).replace(/^[.!?。！？\s]+/u, "").split(/[.!?。！？]/u, 1)[0];
  return nonReport.test([before, excerpt, after].join(" ").normalize("NFKC"));
}

function disputedContext(parts: string[], index: number, parties: string[]) {
  const preceding = parts[index - 1] ?? "";
  if (/^(?:false report|fake news|unconfirmed|rumou?r only|correction|not true|更正|不實消息)[.!。！]?$/iu.test(preceding)) return true;
  return parts.some((part, i) => {
    if (i === index || !denial.test(part)) return false;
    const lower = part.toLowerCase();
    if (i === index + 1) {
      if (reference.test(part)) return true;
      // "Club B denies it" refers to the preceding claim. A denial
      // naming a different player or deal does not have that scope.
      if (parties.some(name => lower.startsWith(name.toLowerCase() + " ") &&
          /^(?:(?:has|have) )?(?:denies|denied|deny|disputes|disputed|refutes|refuted|retracts|retracted) (?:it|this|that|(?:this|the|that) (?:claim|report|deal|agreement|rumou?r))[.!]?$/u.test(lower.slice(name.length + 1)))) return true;
    }
    return parties.every(name => lower.includes(name.toLowerCase()));
  });
}

// Predicate text cannot override the matched frame. Accept only labels
// consistent with its action (including V1's generic pending outcome).
function matchesPredicate(predicate: string, facts: Partial<Facts>) {
  const label = predicate.toLowerCase().replace(/[ -]+/gu, "_");
  if (label === "pending") return !facts.transfer_outcome;
  if ([facts.bid_status, facts.agreement_scope, facts.transfer_status, facts.transfer_outcome].some(value => value === label)) return true;
  if (facts.transfer_status === "rumour") return label === "could_join";
  if (facts.transfer_status === "negotiations") return label === "negotiates";
  if (facts.transfer_status === "agreement") return ["agreed", "reached_agreement", "agreed_personal_terms"].includes(label) &&
    (label !== "agreed_personal_terms" || facts.agreement_scope === "personal_terms");
  if (facts.transfer_outcome === "completed") return ["joined", "signed_for", "completed_transfer"].includes(label);
  return false;
}

const reported = new Set(["agreed", "reported"]);
const clean = (s: string) => s.trim().replace(/[.!。！]+$/u, "");

type QuotedAssertion = Pick<AssertionForArticle, "subject_text" | "predicate" | "object_text" | "modality" | "evidence_excerpt">;

export function supportedClaim(event: Identity, assertion: QuotedAssertion, caption: string) {
  const player = event.players[0], club = event.to_club, competition = event.competitions[0];
  if (!club || (event.category === "major_news" ? !competition || player : !player || competition)) return null;
  const parties = [player, club, competition].filter(Boolean);
  if (assertion.modality === "official" || unsafeNewsData(caption) ||
      unsafeNewsData([assertion.subject_text, assertion.predicate, assertion.object_text, assertion.evidence_excerpt]) ||
      !parties.every(plausibleName)) return null;
  if (assertion.object_text && (!parties.includes(assertion.object_text) || assertion.object_text === assertion.subject_text)) return null;
  const excerpt = assertion.evidence_excerpt.trim();
  if (!excerpt || caption.indexOf(excerpt) < 0 || caption.indexOf(excerpt) !== caption.lastIndexOf(excerpt) ||
      qualifiedExcerpt(caption, excerpt)) return null;
  const parts = caption.split(/(?<=[.!?。！？])\s*/u).filter(Boolean);
  const names = new Map([["@p", player], ["@c", club], ["@t", competition]].filter((pair): pair is [string, string] => !!pair[1]));
  if (new Set(names.values()).size !== names.size || [...names.values()].some(n => /[@\r\n]/u.test(n))) return null;
  for (const [index, sentence] of parts.entries()) {
    const statement = clean(sentence);
    if (!statement || !excerpt.includes(statement) || !statement.includes(assertion.subject_text) ||
      (assertion.object_text && !statement.includes(assertion.object_text))) continue;
    if (disputedContext(parts, index, parties)) continue;
    if (/[@]/u.test(statement)) continue;
    let frame = statement;
    for (const [token, name] of [...names].sort((a, b) => b[1].length - a[1].length)) frame = frame.replaceAll(name, () => token);
    // A single coordinated assertion can name both players as subjects.
    if (!parties.includes(assertion.subject_text) &&
        ![player + " and " + assertion.subject_text, assertion.subject_text + " and " + player]
          .some(pair => statement === pair + " could join " + club)) continue;
    if (event.category === "transfer" && frame.startsWith("@p ") && assertion.subject_text === club &&
        !frame.startsWith("@p and @c ")) continue;
    const frames = event.category === "transfer" ? transferFrames : event.category === "personnel" ? personnelFrames : majorNewsFrames;
    const match = reported.has(assertion.modality) ? frames.find(([pattern]) => pattern.test(frame)) : undefined;
    let template = match?.[1];
    let bidRound: number | null = null;
    const relation = match?.[2];
    if (typeof relation === "string" && assertion.predicate !== relation) continue;
    let facts: Partial<Facts> = typeof relation === "object" ? relation : {};
    if (event.category === "transfer" && player && club) {
      // A coordinated subject can independently support either named player.
      if (/^(?:@p|@p and [\p{Lu}][\p{L} '.-]*|[\p{Lu}][\p{L} '.-]* and @p) could join @c$/u.test(frame)) {
        if (assertion.modality !== "possible" && assertion.modality !== "reported") continue;
        template = "@p 可能加盟 @c。";
        facts = { transfer_status: "rumour" };
      }
      const bid = /^@c['’]s (?:(first|second|third|fourth|reported) )?(?:bid|offer) for @p was (accepted|rejected)$/iu.exec(frame);
      if (bid && reported.has(assertion.modality)) {
        facts = { transfer_status: "bid", bid_status: bid[2].toLowerCase() === "accepted" ? "accepted" : "rejected" };
        const ordinal = ["first", "second", "third", "fourth"].indexOf(bid[1]?.toLowerCase());
        const label = ["第一輪", "第二輪", "第三輪", "第四輪"][ordinal] ?? "";
        if (ordinal >= 0) bidRound = ordinal + 1;
        template = "@c 對 @p 的" + label + "報價已被" + (bid[2].toLowerCase() === "accepted" ? "接受。" : "拒絕。");
      }
      if (template && frame === "@p agreed personal terms with @c" && excerpt.includes(parts[index + 1]) &&
        /^the (?:opening|first) bid was rejected[.!]?$/iu.test(parts[index + 1] ?? "")) {
        // Preserve the actual separator in the archived two-sentence quote.
        const next = parts[index + 1];
        const start = excerpt.indexOf(sentence);
        const end = excerpt.indexOf(next, start + sentence.length);
        if (start < 0 || end < 0 || !matchesPredicate(assertion.predicate, { ...facts, bid_status: "rejected" })) return null;
        return { bidRound: 1, facts: { ...facts, bid_status: "rejected" as const }, text: player + " 與 " + club + " 已就個人條件達成協議，首輪報價遭拒。", excerpt: excerpt.slice(start, end + next.length) };
      }
    }
    if (event.category === "transfer" && !matchesPredicate(assertion.predicate, facts)) continue;
    if (template) return { facts, bidRound, text: template.replace(/@[pct]/gu, token => names.get(token)!), excerpt: sentence };
  }
  return null;
}

// Check every candidate before the first draft. Matching against the current
// caption and this candidate's player/club excludes unrelated reports. An
// unselected assertion can veto publication but never supplies a citation.
export function conflictingRevisionBid(analysis: RawPostAnalysis, caption: string) {
  if (analysis.decision !== "keep" || analysis.assertions.length < 2) return;
  return analysis.event_candidates.find(event => {
    if (event.category !== "transfer") return false;
    const decisions = analysis.assertions.flatMap(assertion => {
      const claim = supportedClaim(event, assertion, caption);
      return claim?.facts.bid_status ? [claim] : [];
    });
    return !compatibleBidDecisions(event, decisions);
  });
}

// A fact must come from the same matched frame as the cited sentence.
// Incompatible frames cannot be resolved by citation order or source priority.
export function citedFacts(category: Identity["category"], claims: Partial<Facts>[]): Facts | null {
  if (!claims.length) return null;
  const merged: Facts = { transfer_status: null, transfer_outcome: null, bid_status: null, agreement_scope: null };
  for (const claim of claims) {
    for (const field of Object.keys(merged) as (keyof Facts)[]) {
      if (claim[field] && merged[field] && claim[field] !== merged[field]) return null;
    }
    Object.assign(merged, claim);
  }
  if (category === "transfer") {
    if (!merged.transfer_outcome) merged.transfer_outcome = "pending";
  }
  return merged;
}

// The event may retain an earlier progress milestone for transition checks.
// Bind it to the revision, but only expose milestones supported by this edition.
export function claimBinding(text: string, position: number, headline: boolean, progress: Facts["transfer_status"],
  retained: { bid?: string; scope?: string } = {}) {
  // Internal continuity markers never add a citation or a public claim.
  return JSON.stringify({
    field: "summary", text, position, headline, progress,
    retained: retained.bid || retained.scope ? retained : undefined,
  });
}

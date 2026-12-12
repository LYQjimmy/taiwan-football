import type { AssertionForArticle, EventCandidateProposal } from "./types";

// Reused by the drafting snapshot, the final publication batch and public reads.
export const evidenceRelations = `FROM event_sources es
  JOIN source_assertions s ON s.assertion_id = es.assertion_id AND s.raw_post_id = es.raw_post_id
  JOIN raw_posts p ON p.raw_post_id = s.raw_post_id AND p.source = s.source
  JOIN raw_post_revisions v ON v.raw_post_id = p.raw_post_id AND v.revision_id = s.revision_id
    AND p.current_revision_id = v.revision_id AND v.content_hash = p.content_hash`;

export const eligibleEvidence = `s.assertion_status = 'active' AND es.source_role IN ('primary','corroborating','pending_revision')
  AND p.unavailable_at IS NULL AND v.unavailable_at IS NULL AND s.source IN ('433','fabriziorom')
  AND length(trim(s.evidence_excerpt)) > 0 AND instr(v.caption_raw,s.evidence_excerpt) > 0
  AND (v.source_permalink LIKE 'https://www.instagram.com/%' OR v.source_permalink LIKE 'https://instagram.com/%')`;


// A renderer must recognize the entire assertion in context. Its Chinese output
// is also the exact span that can be attributed to this assertion in a revision.
type Facts = Pick<EventCandidateProposal, "transfer_status" | "transfer_outcome" | "bid_status" | "agreement_scope">;
type Identity = Pick<EventCandidateProposal, "category" | "players" | "to_club" | "competitions">;
type Frame = readonly [RegExp, string, Partial<Facts>?];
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
  [/^@c (?:has |have )?appointed @p as (?:their |its )?(?:head coach|manager)$/iu, "@c 已任命 @p 為主教練。"],
  [/^@p (?:has )?resigned as (?:head coach|manager) of @c$/iu, "@p 已辭去 @c 主教練職務。"],
];
const majorNewsFrames: Frame[] = [
  [/^@c (?:has |have )?won (?:the )?@t$/iu, "@c 已贏得 @t 冠軍。"],
];
const reported = new Set(["agreed", "reported", "official"]);
const clean = (s: string) => s.trim().replace(/[.!。！]+$/u, "");

export function supportedClaim(event: Identity, assertion: AssertionForArticle, caption: string) {
  const player = event.players[0], club = event.to_club, competition = event.competitions[0];
  if (!club || (event.category === "major_news" ? !competition || player : !player || competition)) return null;
  const parties = [player, club, competition].filter(Boolean);
  if (assertion.object_text && (!parties.includes(assertion.object_text) || assertion.object_text === assertion.subject_text)) return null;
  const excerpt = assertion.evidence_excerpt.trim();
  if (!excerpt || caption.indexOf(excerpt) < 0 || caption.indexOf(excerpt) !== caption.lastIndexOf(excerpt)) return null;
  const parts = caption.split(/(?<=[.!?。！？])\s*/u).filter(Boolean);
  const names = new Map([["@p", player], ["@c", club], ["@t", competition]].filter((pair): pair is [string, string] => !!pair[1]));
  if (new Set(names.values()).size !== names.size || [...names.values()].some(n => /[@\r\n]/u.test(n))) return null;
  for (const [index, sentence] of parts.entries()) {
    const statement = clean(sentence);
    if (!statement || !excerpt.includes(statement) || !statement.includes(assertion.subject_text) ||
      (assertion.object_text && !statement.includes(assertion.object_text))) continue;
    if (/^(?:(?:this|that|the) (?:claim|report|rumou?r)|this|it) (?:is|was) (?:false|untrue|incorrect|not true)\b|^(?:該|此|這則)(?:消息|報導)(?:不實|有誤)/iu.test(parts[index + 1] ?? "")) continue;
    if (/[@]/u.test(statement)) continue;
    let frame = statement;
    for (const [token, name] of [...names].sort((a, b) => b[1].length - a[1].length)) frame = frame.replaceAll(name, () => token);
    // A single coordinated assertion can name both players as subjects.
    if (!parties.includes(assertion.subject_text) &&
        ![player + " and " + assertion.subject_text, assertion.subject_text + " and " + player]
          .some(pair => statement === pair + " could join " + club)) continue;
    const frames = event.category === "transfer" ? transferFrames : event.category === "personnel" ? personnelFrames : majorNewsFrames;
    const match = reported.has(assertion.modality) ? frames.find(([pattern]) => pattern.test(frame)) : undefined;
    let template = match?.[1];
    let facts = match?.[2] ?? {};
    if (event.category === "transfer" && player && club) {
      // A coordinated subject can independently support either named player.
      if (/^(?:@p|@p and [\p{Lu}][\p{L} '.-]*|[\p{Lu}][\p{L} '.-]* and @p) could join @c$/u.test(frame)) {
        template = "@p 可能加盟 @c。";
        facts = { transfer_status: "rumour" };
      }
      const bid = /^@c['’]s (?:(first|second|third|fourth|reported) )?(?:bid|offer) for @p was (accepted|rejected)$/iu.exec(frame);
      if (bid && reported.has(assertion.modality)) {
        facts = { transfer_status: "bid", bid_status: bid[2].toLowerCase() === "accepted" ? "accepted" : "rejected" };
        const rounds: Record<string, string> = { first: "第一輪", second: "第二輪", third: "第三輪", fourth: "第四輪" };
        template = "@c 對 @p 的" + (rounds[(bid[1] ?? "").toLowerCase()] ?? "") + "報價已被" + (bid[2].toLowerCase() === "accepted" ? "接受。" : "拒絕。");
      }
      if (template && frame === "@p agreed personal terms with @c" && excerpt.includes(parts[index + 1]) &&
        /^the (?:opening|first) bid was rejected[.!]?$/iu.test(parts[index + 1] ?? "")) {
        // Preserve the actual separator in the archived two-sentence quote.
        const next = parts[index + 1];
        const start = excerpt.indexOf(sentence);
        const end = excerpt.indexOf(next, start + sentence.length);
        if (start < 0 || end < 0) return null;
        return { facts: { ...facts, bid_status: "rejected" as const }, text: player + " 與 " + club + " 已就個人條件達成協議，首輪報價遭拒。", excerpt: excerpt.slice(start, end + next.length) };
      }
    }
    if (template) return { facts, text: template.replace(/@[pct]/gu, token => names.get(token)!), excerpt: sentence };
  }
  return null;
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

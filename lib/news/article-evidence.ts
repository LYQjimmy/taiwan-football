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
type Frame = readonly [RegExp, string];
const transferFrames: Frame[] = [
  [/^@p (?:has )?(?:completed (?:the|his|her) (?:transfer|move) to|joined|signed for) @c$/iu, "@p 已完成轉會，加盟 @c。"],
  [/^@p and @c (?:have )?reached an agreement$/iu, "@p 與 @c 已達成協議。"],
  [/^@p (?:has )?agreed personal terms with @c$/iu, "@p 與 @c 已就個人條件達成協議。"],
  [/^@p['’]s (?:transfer|move) to @c (?:has collapsed|fell through)$/iu, "@p 轉會至 @c 的交易破局。"],
  [/^@p and @c are negotiating, no deal yet$/iu, "@p 與 @c 仍在談判，尚未成交。"],
  [/^@p to @c, here we go$/iu, "@p 與 @c 的轉會出現「Here we go」報導。"],
  [/^@c (?:has )?(?:submitted|made|tabled) (?:a|an) (?:bid|offer) for @p$/iu, "@c 已為 @p 提出報價。"],
  [/^@c is preparing (?:a|an) (?:bid|offer) for @p$/iu, "@c 正準備為 @p 報價。"],
  [/^@c (?:has withdrawn|withdrew) its (?:bid|offer) for @p$/iu, "@c 已撤回對 @p 的報價。"],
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

export function supportedClaim(event: EventCandidateProposal, assertion: AssertionForArticle, caption: string) {
  const player = event.players[0], club = event.to_club ?? event.clubs[0], competition = event.competitions[0];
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
    const frames = event.category === "transfer" ? transferFrames : event.category === "personnel" ? personnelFrames : majorNewsFrames;
    let template = reported.has(assertion.modality) ? frames.find(([pattern]) => pattern.test(frame))?.[1] : undefined;
    if (event.category === "transfer" && player && club) {
      // A coordinated subject can independently support either named player.
      if (/^(?:@p|@p and [\p{Lu}][\p{L} '.-]*|[\p{Lu}][\p{L} '.-]* and @p) could join @c$/u.test(frame))
        template = "@p 可能加盟 @c。";
      const bid = /^@c['’]s (?:(first|second|third|fourth|reported) )?(?:bid|offer) for @p was (accepted|rejected)$/iu.exec(frame);
      if (bid && reported.has(assertion.modality)) {
        const rounds: Record<string, string> = { first: "第一輪", second: "第二輪", third: "第三輪", fourth: "第四輪" };
        template = "@c 對 @p 的" + (rounds[(bid[1] ?? "").toLowerCase()] ?? "") + "報價已被" + (bid[2].toLowerCase() === "accepted" ? "接受。" : "拒絕。");
      }
      if (template && frame === "@p agreed personal terms with @c" && excerpt.includes(parts[index + 1]) &&
        /^the (?:opening|first) bid was rejected[.!]?$/iu.test(parts[index + 1] ?? "")) {
        return { text: player + " 與 " + club + " 已就個人條件達成協議，首輪報價遭拒。", excerpt: sentence + " " + parts[index + 1] };
      }
    }
    if (template) return { text: template.replace(/@[pct]/gu, token => names.get(token)!), excerpt: sentence };
  }
  return null;
}

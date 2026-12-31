import type { NewsProviderKind } from "./types";

export type HotnessObservationInput = {
  sourceId: string;
  providerKind?: NewsProviderKind;
  headline: string;
  excerpt?: string;
  publishedAt: string;
  category?: "transfer" | "personnel" | "major_news";
  clubs?: readonly string[];
  players?: readonly string[];
  competitions?: readonly string[];
};

export type TopicHotnessScore = {
  topicKey: string;
  score: number;
  independentMediaCount: number;
  latestPublishedAt: string;
  matchedClubs: string[];
  matchedSignals: string[];
};

type EntityRule = {
  slug: string;
  pattern: RegExp;
  weight: number;
};

/**
 * Tier-A clubs with highest Taiwanese football fan interest (Premier League Big 6 + La Liga Big 3).
 */
const TIER_A_CLUBS: readonly EntityRule[] = [
  { slug: "arsenal", pattern: /\barsenal\b|兵工廠|阿森納|阿仙奴/i, weight: 22 },
  {
    slug: "man-utd",
    pattern: /\bman(?:chester)?\s*(?:utd|united)\b|曼聯|曼徹斯特聯/i,
    weight: 22,
  },
  { slug: "liverpool", pattern: /\bliverpool\b|利物浦/i, weight: 22 },
  {
    slug: "man-city",
    pattern: /\bman(?:chester)?\s*city\b|曼城|曼徹斯特城/i,
    weight: 22,
  },
  { slug: "chelsea", pattern: /\bchelsea\b|切爾西|車路士/i, weight: 22 },
  {
    slug: "tottenham",
    pattern: /\btottenham\b|\bspurs\b|熱刺|托特納姆/i,
    weight: 20,
  },
  {
    slug: "real-madrid",
    pattern: /\breal\s*madrid\b|皇家馬德里|皇馬/i,
    weight: 24,
  },
  {
    slug: "barcelona",
    pattern: /\bbarcelona\b|\bbarca\b|\bbarça\b|巴塞隆納|巴塞羅那|巴薩/i,
    weight: 24,
  },
  {
    slug: "atletico-madrid",
    pattern: /\batl[eé]tico(?:\s*madrid)?\b|馬德里競技|馬競/i,
    weight: 18,
  },
];

/**
 * Tier-B European giants closely followed by Taiwanese fans.
 */
const TIER_B_CLUBS: readonly EntityRule[] = [
  {
    slug: "bayern-munich",
    pattern: /\bbayern(?:\s*munich)?\b|拜仁慕尼黑|拜仁/i,
    weight: 18,
  },
  {
    slug: "borussia-dortmund",
    pattern: /\bdortmund\b|\bbvb\b|多特蒙德|多蒙特/i,
    weight: 16,
  },
  {
    slug: "inter-milan",
    pattern: /\binter\s*milan\b|\binternazionale\b|\binter\b(?=.*\b(?:serie a|milan|champions|scudetto|san siro|inzaghi|lautaro)\b)|國際米蘭|國米/i,
    weight: 18,
  },
  {
    slug: "ac-milan",
    pattern: /\bac\s*milan\b|\brossoneri\b|AC米蘭/i,
    weight: 18,
  },
  {
    slug: "juventus",
    pattern: /\bjuventus\b|\bjuve\b|尤文圖斯|祖雲達斯/i,
    weight: 18,
  },
  { slug: "napoli", pattern: /\bnapoli\b|拿坡里|那不勒斯/i, weight: 16 },
  {
    slug: "psg",
    pattern: /\bpsg\b|\bparis\s*saint[- ]germain\b|巴黎聖日耳曼|大巴黎/i,
    weight: 18,
  },
];

const ALL_MAJOR_CLUBS: readonly EntityRule[] = [...TIER_A_CLUBS, ...TIER_B_CLUBS];

const COMPETITION_RULES: readonly EntityRule[] = [
  {
    slug: "ucl",
    pattern: /\bchampions\s*league\b|\bucl\b|歐冠|歐洲冠軍聯賽/i,
    weight: 20,
  },
  {
    slug: "world-cup",
    pattern: /\bworld\s*cup\b|\bfifa\s*world\s*cup\b|世界盃/i,
    weight: 20,
  },
  {
    slug: "national-teams",
    pattern:
      /\b(?:england|france|argentina|brazil|spain|germany|portugal|italy|netherlands|japan)\s*(?:squad|boss|manager|national team|call-up|qualifier|nations league|euro)\b|英格蘭隊|法國隊|阿根廷隊|巴西隊|西班牙隊|德國隊|葡萄牙隊|日本隊|中華隊|台灣男足/i,
    weight: 12,
  },
  {
    slug: "premier-league",
    pattern: /\bpremier\s*league\b|\bepl\b|英超/i,
    weight: 10,
  },
  { slug: "la-liga", pattern: /\bla\s*liga\b|西甲/i, weight: 8 },
  { slug: "serie-a", pattern: /\bserie\s*a\b|義甲/i, weight: 8 },
  { slug: "bundesliga", pattern: /\bbundesliga\b|德甲/i, weight: 8 },
  { slug: "europa-league", pattern: /\beuropa\s*league\b|歐霸/i, weight: 6 },
];

const STAR_PEOPLE_RULES: readonly EntityRule[] = [
  { slug: "mbappe", pattern: /\bmbapp[eé]\b|姆巴佩|麥巴比/i, weight: 14 },
  { slug: "haaland", pattern: /\bhaaland\b|哈蘭德|夏蘭特/i, weight: 14 },
  { slug: "bellingham", pattern: /\bbellingham\b|貝林漢姆|貝林厄姆/i, weight: 12 },
  { slug: "vinicius", pattern: /\bvin[ií]cius\b|維尼修斯/i, weight: 12 },
  { slug: "yamal", pattern: /\byamal\b|亞馬爾/i, weight: 14 },
  { slug: "messi", pattern: /\bmessi\b|梅西|美斯/i, weight: 14 },
  { slug: "ronaldo", pattern: /\bcristiano\s*ronaldo\b|\bronaldo\b|C羅/i, weight: 14 },
  { slug: "salah", pattern: /\bsalah\b|薩拉赫|沙拿/i, weight: 12 },
  { slug: "kane", pattern: /\bharry\s*kane\b|\bkane\b|凱恩/i, weight: 12 },
  { slug: "saka", pattern: /\bsaka\b|薩卡/i, weight: 12 },
  { slug: "palmer", pattern: /\bcole\s*palmer\b|\bpalmer\b|帕爾默/i, weight: 10 },
  { slug: "son", pattern: /\bson\s*heung[- ]min\b|\bheung[- ]min\s*son\b|孫興慜/i, weight: 12 },
  { slug: "mitoma", pattern: /\bmitoma\b|三笘薰/i, weight: 12 },
  { slug: "wirtz", pattern: /\bwirtz\b|維爾茨/i, weight: 10 },
  { slug: "musiala", pattern: /\bmusiala\b|穆西亞拉/i, weight: 10 },
  { slug: "zubimendi", pattern: /\bzubimendi\b|蘇比門迪/i, weight: 10 },
  { slug: "gyokeres", pattern: /\bgy[oö]keres\b|約克雷斯/i, weight: 10 },
  { slug: "osimhen", pattern: /\bosimhen\b|奧斯梅恩/i, weight: 10 },
  { slug: "isak", pattern: /\bisak\b|伊薩克/i, weight: 10 },
  { slug: "rodri", pattern: /\brodri\b|羅德里/i, weight: 10 },
  { slug: "pedri", pattern: /\bpedri\b|佩德里/i, weight: 10 },
  { slug: "van-dijk", pattern: /\bvan\s*dijk\b|范戴克/i, weight: 10 },
  { slug: "de-bruyne", pattern: /\bde\s*bruyne\b|德布勞內/i, weight: 10 },
  { slug: "rice", pattern: /\bdeclan\s*rice\b|賴斯/i, weight: 10 },
  { slug: "fernandes", pattern: /\bbruno\s*fernandes\b|布魯諾費南德斯/i, weight: 10 },
  { slug: "guardiola", pattern: /\bguardiola\b|瓜迪奧拉/i, weight: 12 },
  { slug: "arteta", pattern: /\barteta\b|阿爾特塔|阿特塔/i, weight: 10 },
  { slug: "slot", pattern: /\barne\s*slot\b|\bslot\b(?=.*liverpool)|斯洛特/i, weight: 10 },
  { slug: "ancelotti", pattern: /\bancelotti\b|安切洛蒂/i, weight: 10 },
  { slug: "alonso", pattern: /\bxabi\s*alonso\b|阿隆索/i, weight: 12 },
  { slug: "amorim", pattern: /\bamorim\b|阿莫林/i, weight: 10 },
  { slug: "klopp", pattern: /\bklopp\b|克洛普/i, weight: 12 },
  { slug: "flick", pattern: /\bhansi\s*flick\b|\bflick\b(?=.*barcelona)|弗里克/i, weight: 10 },
  { slug: "mourinho", pattern: /\bmourinho\b|穆里尼奧/i, weight: 10 },
  { slug: "tuchel", pattern: /\btuchel\b|圖赫爾/i, weight: 10 },
  { slug: "maresca", pattern: /\bmaresca\b|馬雷斯卡/i, weight: 8 },
  { slug: "conte", pattern: /\bantonio\s*conte\b|\bconte\b(?=.*napoli)|孔蒂/i, weight: 8 },
];

const HIGH_CLICK_TRANSFER_RE =
  /\b(?:transfer|sign(?:s|ed|ing)?|loan|bid|offer|deal|fee|release\s*clause|agreed|agreement|talks|medical|target|shortlist|swap|move|hijack|approach)\b|轉會|簽約|租借|報價|達成協議|談判|體檢|買斷/i;
const HIGH_CLICK_INJURY_RE =
  /\b(?:injur(?:y|ed|ies)|ruled\s*out|sidelined|acl|hamstring|surgery|months?\s*out|fitness\s*blow|setback)\b|傷病|重傷|缺陣|手術|傷停/i;
const HIGH_CLICK_MANAGER_RE =
  /\b(?:sacked|fired|dismissed|appointed|head\s*coach|new\s*manager|contract\s*extension|new\s*deal|resign(?:s|ed)?|steps?\s*down|part\s*ways)\b|下課|解僱|上任|續約|主帥|總教練/i;
const HIGH_CLICK_BIG_MATCH_RE =
  /\b(?:title\s*race|top\s*of\s*the\s*table|quarter-final|semi-final|final|derby|clasico|cl[aá]sico|thriller|comeback|hat-trick|knockout|draw)\b|爭冠|德比|國家德比|關鍵戰|逆轉|帽子戲法|淘汰賽/i;

const LOW_INTEREST_CHATTER_RE =
  /\b(?:podcast|quiz|poll|predict(?:ion|ions)?|fantasy|fpl|betting|odds|mailbag|power\s*rankings?|gossip\s*column|transfer\s*gossip|paper\s*talk|on\s*this\s*day|throwback|listen:|watch\s*live|how\s*to\s*watch|ticket\s*news|crossword|letters\s*to\s*the\s*editor|knowledge)\b|專欄雜談|投票|測驗|預測投票|播客/i;
const OBSCURE_LOWER_LEAGUE_RE =
  /\b(?:league\s*one|league\s*two|national\s*league|scottish\s*championship|scottish\s*league|wsl2|women'?s\s*championship|non-league|u18|u21|youth\s*cup|efl\s*trophy|vanarama|conference\s*north|conference\s*south)\b|低層級聯賽/i;

/**
 * Extracts a deterministic cross-source cluster key (`evt:YYYY-MM-DD:club:person`
 * or `evt:YYYY-MM-DD:clubA:clubB`) when a headline clearly identifies a major
 * European club alongside a specific star player/manager (or a second major club)
 * on the same UTC calendar day. Returns `null` when entities are insufficient so
 * unrelated stories are never falsely merged.
 */
export function extractCrossSourceClusterSignature(obs: {
  headline: string;
  excerpt?: string;
  publishedAt: string;
  clubs?: readonly string[];
  players?: readonly string[];
}): string | null {
  const pubMs = Date.parse(obs.publishedAt);
  const utcDay = Number.isFinite(pubMs)
    ? new Date(pubMs).toISOString().slice(0, 10)
    : obs.publishedAt.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) return null;

  const headlineAndEntities = [
    obs.headline,
    ...(obs.clubs ?? []),
    ...(obs.players ?? []),
  ].join(" ");

  const matchedClubs: string[] = [];
  for (const club of ALL_MAJOR_CLUBS) {
    if (club.pattern.test(headlineAndEntities)) {
      matchedClubs.push(club.slug);
    }
  }
  const matchedPeople: string[] = [];
  for (const person of STAR_PEOPLE_RULES) {
    if (person.pattern.test(headlineAndEntities)) {
      matchedPeople.push(person.slug);
    }
  }

  if (matchedClubs.length >= 1 && matchedPeople.length >= 1) {
    const clubSlug = [...matchedClubs].sort()[0];
    const personSlug = [...matchedPeople].sort()[0];
    return `evt:${utcDay}:${clubSlug}:${personSlug}`;
  }

  if (matchedClubs.length >= 2) {
    const [c1, c2] = [...matchedClubs].sort();
    const kind = HIGH_CLICK_TRANSFER_RE.test(obs.headline)
      ? "transfer"
      : "match";
    return `evt:${utcDay}:${c1}:${c2}:${kind}`;
  }

  return null;
}

/**
 * Deterministic, zero-API-cost Taiwan football fan hotness scorer.
 * Prioritizes:
 * 1. Cross-source convergence (>= 2 independent media outlets)
 * 2. Premier League Big 6, La Liga Big 3, European giants, UCL, World Cup & star players
 * 3. High-click topics (transfers, major injuries, managerial changes, title/UCL clashes)
 * Demotes:
 * - Podcasts, quizzes, polls, predictions, gossip columns, and obscure lower-tier leagues.
 */
export function scoreNewsTopicHotness(
  topicKey: string,
  observations: readonly HotnessObservationInput[],
  nowMs: number = Date.now(),
): TopicHotnessScore {
  const independentSources = new Set<string>();
  let hasOfficial = false;
  let latestPublishedAt = "";

  const textParts: string[] = [];
  for (const obs of observations) {
    if (obs.providerKind !== "ai_search") {
      independentSources.add(obs.sourceId.trim().toLowerCase());
    }
    if (obs.providerKind === "official_website") {
      hasOfficial = true;
    }
    if (obs.publishedAt && obs.publishedAt > latestPublishedAt) {
      latestPublishedAt = obs.publishedAt;
    }
    textParts.push(
      obs.headline,
      (obs.excerpt ?? "").slice(0, 600),
      ...(obs.clubs ?? []),
      ...(obs.players ?? []),
      ...(obs.competitions ?? []),
    );
  }

  const combinedText = textParts.join(" ");
  const headlineText = observations.map((o) => o.headline).join(" ");
  const matchedSignals: string[] = [];
  const matchedClubs: string[] = [];
  let score = 0;

  // 1. Cross-source convergence (highest priority signal)
  const independentMediaCount = independentSources.size;
  if (independentMediaCount >= 2) {
    score += 60 + (independentMediaCount - 2) * 25;
    matchedSignals.push(`multi_source:${independentMediaCount}`);
  }
  if (hasOfficial) {
    score += 25;
    matchedSignals.push("official_source");
  }

  // 2. Taiwan high-interest clubs
  const clubWeights: number[] = [];
  for (const club of ALL_MAJOR_CLUBS) {
    if (club.pattern.test(combinedText)) {
      matchedClubs.push(club.slug);
      clubWeights.push(club.weight);
    }
  }
  if (clubWeights.length > 0) {
    clubWeights.sort((a, b) => b - a);
    const clubBonus = Math.min(
      44,
      clubWeights[0] +
        (clubWeights[1] ? Math.round(clubWeights[1] * 0.65) : 0),
    );
    score += clubBonus;
    matchedSignals.push(`clubs:${matchedClubs.slice(0, 3).join(",")}`);
  }

  // 3. Major competitions & national teams
  let compBonus = 0;
  for (const comp of COMPETITION_RULES) {
    if (comp.pattern.test(combinedText)) {
      compBonus += comp.weight;
      matchedSignals.push(`comp:${comp.slug}`);
    }
  }
  score += Math.min(28, compBonus);

  // 4. Star players & top managers
  let starBonus = 0;
  for (const person of STAR_PEOPLE_RULES) {
    if (person.pattern.test(combinedText)) {
      starBonus += person.weight;
      matchedSignals.push(`star:${person.slug}`);
    }
  }
  score += Math.min(20, starBonus);

  // 5. High-click news topics
  if (HIGH_CLICK_TRANSFER_RE.test(headlineText)) {
    score += 18;
    matchedSignals.push("topic:transfer");
  }
  if (HIGH_CLICK_MANAGER_RE.test(headlineText)) {
    score += 16;
    matchedSignals.push("topic:manager");
  }
  if (HIGH_CLICK_INJURY_RE.test(headlineText)) {
    score += 14;
    matchedSignals.push("topic:injury");
  }
  if (HIGH_CLICK_BIG_MATCH_RE.test(headlineText)) {
    score += 12;
    matchedSignals.push("topic:big_match");
  }

  // 6. Low-interest chatter & lower-tier league demotion
  if (LOW_INTEREST_CHATTER_RE.test(headlineText)) {
    score -= 45;
    matchedSignals.push("demote:chatter");
  }
  if (OBSCURE_LOWER_LEAGUE_RE.test(combinedText)) {
    score -= 30;
    matchedSignals.push("demote:lower_tier");
  }

  // 7. Recency tie-breaker (0..10)
  const latestMs = Date.parse(latestPublishedAt);
  if (Number.isFinite(latestMs)) {
    const ageHours = Math.max(0, (nowMs - latestMs) / 3_600_000);
    if (ageHours <= 6) {
      score += 10;
    } else if (ageHours <= 24) {
      score += 6;
    } else if (ageHours <= 72) {
      score += 2;
    }
  }

  return {
    topicKey,
    score,
    independentMediaCount,
    latestPublishedAt,
    matchedClubs,
    matchedSignals,
  };
}

/**
 * Deterministically ranks topic entries from hottest to coldest for
 * Taiwan football fans, breaking ties by latest publication time then topicKey.
 */
export function rankTopicsByHotness(
  entries: readonly {
    topicKey: string;
    observations: readonly HotnessObservationInput[];
  }[],
  nowMs: number = Date.now(),
): TopicHotnessScore[] {
  return entries
    .map((entry) =>
      scoreNewsTopicHotness(entry.topicKey, entry.observations, nowMs),
    )
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const timeCmp = b.latestPublishedAt.localeCompare(a.latestPublishedAt);
      if (timeCmp !== 0) return timeCmp;
      return a.topicKey.localeCompare(b.topicKey);
    });
}

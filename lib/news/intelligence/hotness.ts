import { isProhibitedSource } from "./registry";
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
  prohibited?: boolean;
};

export type TopicHotnessScore = {
  topicKey: string;
  score: number;
  independentMediaCount: number;
  latestPublishedAt: string;
  matchedClubs: string[];
  matchedSignals: string[];
};

export type ClusterIntent =
  | "injury"
  | "contract"
  | "transfer"
  | "manager"
  | "match";

const MAX_HOTNESS_TEXT_CHARS = 2048;
const MAX_CLUSTER_HEADLINE_CHARS = 512;

type TextIndex = {
  /** Lowercased, length-bounded original text (for CJK substring checks). */
  lower: string;
  /** ASCII-normalized text with non-[a-z0-9] collapsed to single space, padded with spaces on both ends. */
  paddedAscii: string;
  /** Single-pass set of ASCII alphanumeric tokens for O(1) exact token checks. */
  tokens: Set<string>;
};

function stripBasicDiacritics(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ø/gi, "o")
    .replace(/đ/gi, "d")
    .replace(/ł/gi, "l");
}

/**
 * Strict O(n) single-pass text indexer with hard length cap (`maxChars`).
 * Eliminates all regex lookaheads and backtracking risk (ReDoS-proof).
 */
function buildTextIndex(
  raw: string,
  maxChars: number = MAX_HOTNESS_TEXT_CHARS,
): TextIndex {
  const bounded = raw.length > maxChars ? raw.slice(0, maxChars) : raw;
  const lower = stripBasicDiacritics(bounded).toLowerCase();
  const tokens = new Set<string>();
  const asciiParts: string[] = [];

  let tokenStart = -1;
  for (let i = 0; i <= lower.length; i += 1) {
    const code = i < lower.length ? lower.charCodeAt(i) : 0;
    const isAlnum =
      (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    if (isAlnum) {
      if (tokenStart === -1) tokenStart = i;
    } else if (tokenStart !== -1) {
      const tok = lower.slice(tokenStart, i);
      tokens.add(tok);
      asciiParts.push(tok);
      tokenStart = -1;
    }
  }

  return {
    lower,
    paddedAscii: asciiParts.length > 0 ? ` ${asciiParts.join(" ")} ` : " ",
    tokens,
  };
}

function hasToken(ctx: TextIndex, token: string): boolean {
  return ctx.tokens.has(token);
}

function hasAsciiPhrase(ctx: TextIndex, phrase: string): boolean {
  return ctx.paddedAscii.includes(` ${phrase} `);
}

function hasAnyAsciiPhrase(ctx: TextIndex, phrases: readonly string[]): boolean {
  for (const phrase of phrases) {
    if (phrase.includes(" ")) {
      if (ctx.paddedAscii.includes(` ${phrase} `)) return true;
    } else if (ctx.tokens.has(phrase)) {
      return true;
    }
  }
  return false;
}

function hasAnyCjk(ctx: TextIndex, terms: readonly string[]): boolean {
  for (const term of terms) {
    if (ctx.lower.includes(term)) return true;
  }
  return false;
}

type LinearEntityRule = {
  slug: string;
  weight: number;
  matches: (ctx: TextIndex) => boolean;
};

/**
 * Tier-A clubs with highest Taiwanese football fan interest (Premier League Big 6 + La Liga Big 3).
 * Strictly O(n) / O(1) matching with zero backtracking regexes.
 */
const TIER_A_CLUBS: readonly LinearEntityRule[] = [
  {
    slug: "arsenal",
    weight: 22,
    matches: (c) =>
      hasToken(c, "arsenal") || hasAnyCjk(c, ["兵工廠", "阿森納", "阿仙奴"]),
  },
  {
    slug: "man-utd",
    weight: 22,
    matches: (c) =>
      hasAnyAsciiPhrase(c, [
        "man utd",
        "man united",
        "manchester utd",
        "manchester united",
      ]) || hasAnyCjk(c, ["曼聯", "曼徹斯特聯"]),
  },
  {
    slug: "liverpool",
    weight: 22,
    matches: (c) => hasToken(c, "liverpool") || hasAnyCjk(c, ["利物浦"]),
  },
  {
    slug: "man-city",
    weight: 22,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["man city", "manchester city"]) ||
      hasAnyCjk(c, ["曼城", "曼徹斯特城"]),
  },
  {
    slug: "chelsea",
    weight: 22,
    matches: (c) =>
      hasToken(c, "chelsea") || hasAnyCjk(c, ["切爾西", "車路士"]),
  },
  {
    slug: "tottenham",
    weight: 20,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["tottenham", "spurs"]) ||
      hasAnyCjk(c, ["熱刺", "托特納姆"]),
  },
  {
    slug: "real-madrid",
    weight: 24,
    matches: (c) =>
      hasAsciiPhrase(c, "real madrid") || hasAnyCjk(c, ["皇家馬德里", "皇馬"]),
  },
  {
    slug: "barcelona",
    weight: 24,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["barcelona", "barca"]) ||
      hasAnyCjk(c, ["巴塞隆納", "巴塞羅那", "巴薩"]),
  },
  {
    slug: "atletico-madrid",
    weight: 18,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["atletico", "atletico madrid"]) ||
      hasAnyCjk(c, ["馬德里競技", "馬競"]),
  },
];

/**
 * Tier-B European giants closely followed by Taiwanese fans.
 */
const TIER_B_CLUBS: readonly LinearEntityRule[] = [
  {
    slug: "bayern-munich",
    weight: 18,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["bayern", "bayern munich"]) ||
      hasAnyCjk(c, ["拜仁慕尼黑", "拜仁"]),
  },
  {
    slug: "borussia-dortmund",
    weight: 16,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["dortmund", "bvb"]) ||
      hasAnyCjk(c, ["多特蒙德", "多蒙特"]),
  },
  {
    slug: "inter-milan",
    weight: 18,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["inter milan", "internazionale"]) ||
      (hasToken(c, "inter") &&
        hasAnyAsciiPhrase(c, [
          "serie a",
          "milan",
          "champions",
          "scudetto",
          "san siro",
          "inzaghi",
          "lautaro",
        ])) ||
      hasAnyCjk(c, ["國際米蘭", "國米"]),
  },
  {
    slug: "ac-milan",
    weight: 18,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["ac milan", "rossoneri"]) ||
      hasAnyCjk(c, ["ac米蘭"]),
  },
  {
    slug: "juventus",
    weight: 18,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["juventus", "juve"]) ||
      hasAnyCjk(c, ["尤文圖斯", "祖雲達斯"]),
  },
  {
    slug: "napoli",
    weight: 16,
    matches: (c) =>
      hasToken(c, "napoli") || hasAnyCjk(c, ["拿坡里", "那不勒斯"]),
  },
  {
    slug: "psg",
    weight: 18,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["psg", "paris saint germain"]) ||
      hasAnyCjk(c, ["巴黎聖日耳曼", "大巴黎"]),
  },
];

const ALL_MAJOR_CLUBS: readonly LinearEntityRule[] = [
  ...TIER_A_CLUBS,
  ...TIER_B_CLUBS,
];

const NATIONAL_TEAM_NAMES = [
  "england",
  "france",
  "argentina",
  "brazil",
  "spain",
  "germany",
  "portugal",
  "italy",
  "netherlands",
  "japan",
] as const;

const NATIONAL_TEAM_CONTEXT = [
  "squad",
  "boss",
  "manager",
  "national team",
  "call up",
  "qualifier",
  "nations league",
  "euro",
] as const;

const COMPETITION_RULES: readonly LinearEntityRule[] = [
  {
    slug: "ucl",
    weight: 20,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["champions league", "ucl"]) ||
      hasAnyCjk(c, ["歐冠", "歐洲冠軍聯賽"]),
  },
  {
    slug: "world-cup",
    weight: 20,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["world cup", "fifa world cup"]) ||
      hasAnyCjk(c, ["世界盃"]),
  },
  {
    slug: "national-teams",
    weight: 12,
    matches: (c) =>
      (hasAnyAsciiPhrase(c, NATIONAL_TEAM_NAMES) &&
        hasAnyAsciiPhrase(c, NATIONAL_TEAM_CONTEXT)) ||
      hasAnyCjk(c, [
        "英格蘭隊",
        "法國隊",
        "阿根廷隊",
        "巴西隊",
        "西班牙隊",
        "德國隊",
        "葡萄牙隊",
        "日本隊",
        "中華隊",
        "台灣男足",
      ]),
  },
  {
    slug: "premier-league",
    weight: 10,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["premier league", "epl"]) || hasAnyCjk(c, ["英超"]),
  },
  {
    slug: "la-liga",
    weight: 8,
    matches: (c) => hasAsciiPhrase(c, "la liga") || hasAnyCjk(c, ["西甲"]),
  },
  {
    slug: "serie-a",
    weight: 8,
    matches: (c) => hasAsciiPhrase(c, "serie a") || hasAnyCjk(c, ["義甲"]),
  },
  {
    slug: "bundesliga",
    weight: 8,
    matches: (c) => hasToken(c, "bundesliga") || hasAnyCjk(c, ["德甲"]),
  },
  {
    slug: "europa-league",
    weight: 6,
    matches: (c) =>
      hasAsciiPhrase(c, "europa league") || hasAnyCjk(c, ["歐霸"]),
  },
];

const STAR_PEOPLE_RULES: readonly LinearEntityRule[] = [
  {
    slug: "mbappe",
    weight: 14,
    matches: (c) => hasToken(c, "mbappe") || hasAnyCjk(c, ["姆巴佩", "麥巴比"]),
  },
  {
    slug: "haaland",
    weight: 14,
    matches: (c) =>
      hasToken(c, "haaland") || hasAnyCjk(c, ["哈蘭德", "夏蘭特"]),
  },
  {
    slug: "bellingham",
    weight: 12,
    matches: (c) =>
      hasToken(c, "bellingham") || hasAnyCjk(c, ["貝林漢姆", "貝林厄姆"]),
  },
  {
    slug: "vinicius",
    weight: 12,
    matches: (c) => hasToken(c, "vinicius") || hasAnyCjk(c, ["維尼修斯"]),
  },
  {
    slug: "yamal",
    weight: 14,
    matches: (c) => hasToken(c, "yamal") || hasAnyCjk(c, ["亞馬爾"]),
  },
  {
    slug: "messi",
    weight: 14,
    matches: (c) => hasToken(c, "messi") || hasAnyCjk(c, ["梅西", "美斯"]),
  },
  {
    slug: "ronaldo",
    weight: 14,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["cristiano ronaldo", "ronaldo"]) ||
      hasAnyCjk(c, ["c羅"]),
  },
  {
    slug: "salah",
    weight: 12,
    matches: (c) => hasToken(c, "salah") || hasAnyCjk(c, ["薩拉赫", "沙拿"]),
  },
  {
    slug: "kane",
    weight: 12,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["harry kane", "kane"]) || hasAnyCjk(c, ["凱恩"]),
  },
  {
    slug: "saka",
    weight: 12,
    matches: (c) => hasToken(c, "saka") || hasAnyCjk(c, ["薩卡"]),
  },
  {
    slug: "palmer",
    weight: 10,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["cole palmer", "palmer"]) ||
      hasAnyCjk(c, ["帕爾默"]),
  },
  {
    slug: "son",
    weight: 12,
    matches: (c) =>
      hasAnyAsciiPhrase(c, ["son heung min", "heung min son"]) ||
      hasAnyCjk(c, ["孫興慜"]),
  },
  {
    slug: "mitoma",
    weight: 12,
    matches: (c) => hasToken(c, "mitoma") || hasAnyCjk(c, ["三笘薰"]),
  },
  {
    slug: "wirtz",
    weight: 10,
    matches: (c) => hasToken(c, "wirtz") || hasAnyCjk(c, ["維爾茨"]),
  },
  {
    slug: "musiala",
    weight: 10,
    matches: (c) => hasToken(c, "musiala") || hasAnyCjk(c, ["穆西亞拉"]),
  },
  {
    slug: "zubimendi",
    weight: 10,
    matches: (c) => hasToken(c, "zubimendi") || hasAnyCjk(c, ["蘇比門迪"]),
  },
  {
    slug: "gyokeres",
    weight: 10,
    matches: (c) => hasToken(c, "gyokeres") || hasAnyCjk(c, ["約克雷斯"]),
  },
  {
    slug: "osimhen",
    weight: 10,
    matches: (c) => hasToken(c, "osimhen") || hasAnyCjk(c, ["奧斯梅恩"]),
  },
  {
    slug: "isak",
    weight: 10,
    matches: (c) => hasToken(c, "isak") || hasAnyCjk(c, ["伊薩克"]),
  },
  {
    slug: "rodri",
    weight: 10,
    matches: (c) => hasToken(c, "rodri") || hasAnyCjk(c, ["羅德里"]),
  },
  {
    slug: "pedri",
    weight: 10,
    matches: (c) => hasToken(c, "pedri") || hasAnyCjk(c, ["佩德里"]),
  },
  {
    slug: "van-dijk",
    weight: 10,
    matches: (c) => hasAsciiPhrase(c, "van dijk") || hasAnyCjk(c, ["范戴克"]),
  },
  {
    slug: "de-bruyne",
    weight: 10,
    matches: (c) =>
      hasAsciiPhrase(c, "de bruyne") || hasAnyCjk(c, ["德布勞內"]),
  },
  {
    slug: "rice",
    weight: 10,
    matches: (c) => hasAsciiPhrase(c, "declan rice") || hasAnyCjk(c, ["賴斯"]),
  },
  {
    slug: "fernandes",
    weight: 10,
    matches: (c) =>
      hasAsciiPhrase(c, "bruno fernandes") || hasAnyCjk(c, ["布魯諾費南德斯"]),
  },
  {
    slug: "guardiola",
    weight: 12,
    matches: (c) => hasToken(c, "guardiola") || hasAnyCjk(c, ["瓜迪奧拉"]),
  },
  {
    slug: "arteta",
    weight: 10,
    matches: (c) =>
      hasToken(c, "arteta") || hasAnyCjk(c, ["阿爾特塔", "阿特塔"]),
  },
  {
    slug: "slot",
    weight: 10,
    matches: (c) =>
      hasAsciiPhrase(c, "arne slot") ||
      (hasToken(c, "slot") && hasToken(c, "liverpool")) ||
      hasAnyCjk(c, ["斯洛特"]),
  },
  {
    slug: "ancelotti",
    weight: 10,
    matches: (c) => hasToken(c, "ancelotti") || hasAnyCjk(c, ["安切洛蒂"]),
  },
  {
    slug: "alonso",
    weight: 12,
    matches: (c) =>
      hasAsciiPhrase(c, "xabi alonso") || hasAnyCjk(c, ["阿隆索"]),
  },
  {
    slug: "amorim",
    weight: 10,
    matches: (c) => hasToken(c, "amorim") || hasAnyCjk(c, ["阿莫林"]),
  },
  {
    slug: "klopp",
    weight: 12,
    matches: (c) => hasToken(c, "klopp") || hasAnyCjk(c, ["克洛普"]),
  },
  {
    slug: "flick",
    weight: 10,
    matches: (c) =>
      hasAsciiPhrase(c, "hansi flick") ||
      (hasToken(c, "flick") && hasAnyAsciiPhrase(c, ["barcelona", "barca"])) ||
      hasAnyCjk(c, ["弗里克"]),
  },
  {
    slug: "mourinho",
    weight: 10,
    matches: (c) => hasToken(c, "mourinho") || hasAnyCjk(c, ["穆里尼奧"]),
  },
  {
    slug: "tuchel",
    weight: 10,
    matches: (c) => hasToken(c, "tuchel") || hasAnyCjk(c, ["圖赫爾"]),
  },
  {
    slug: "maresca",
    weight: 8,
    matches: (c) => hasToken(c, "maresca") || hasAnyCjk(c, ["馬雷斯卡"]),
  },
  {
    slug: "conte",
    weight: 8,
    matches: (c) =>
      hasAsciiPhrase(c, "antonio conte") ||
      (hasToken(c, "conte") && hasToken(c, "napoli")) ||
      hasAnyCjk(c, ["孔蒂"]),
  },
];

// Commercial, off-field, and chatter terms explicitly EXCLUDED from cross-source clustering
const CLUSTER_EXCLUDED_ASCII = [
  "ticket",
  "tickets",
  "ticket price",
  "ticket prices",
  "jersey",
  "kit",
  "kits",
  "merchandise",
  "merch",
  "broadcast",
  "tv rights",
  "stadium tour",
  "podcast",
  "quiz",
  "poll",
  "prediction",
  "predictions",
  "betting",
  "odds",
  "fantasy",
  "fpl",
  "mailbag",
  "gossip column",
  "transfer gossip",
  "paper talk",
  "power rankings",
  "on this day",
  "throwback",
  "how to watch",
  "sponsor",
  "sponsorship",
  "documentary",
] as const;

const CLUSTER_EXCLUDED_CJK = [
  "票價",
  "門票",
  "球衣",
  "周邊",
  "商品",
  "轉播權",
  "播客",
  "測驗",
  "投票",
  "預測投票",
  "專欄雜談",
] as const;

const INTENT_INJURY_ASCII = [
  "hamstring",
  "knee",
  "acl",
  "ankle",
  "groin",
  "calf",
  "thigh",
  "ruled out",
  "sidelined",
  "injury",
  "injured",
  "injuries",
  "scan",
  "surgery",
  "months out",
  "weeks out",
  "fitness blow",
] as const;
const INTENT_INJURY_CJK = [
  "傷病",
  "受傷",
  "缺陣",
  "手術",
  "傷停",
  "重傷",
] as const;

const INTENT_CONTRACT_ASCII = [
  "new contract",
  "contract extension",
  "contract talks",
  "new deal",
  "renews",
  "renewed",
  "renewal",
  "extends contract",
  "extension talks",
  "contract offer",
] as const;
const INTENT_CONTRACT_CJK = ["續約", "新約", "延長合約"] as const;

const INTENT_TRANSFER_ASCII = [
  "transfer",
  "transfers",
  "bid",
  "bids",
  "loan",
  "release clause",
  "signing",
  "signs for",
  "deal agreed",
  "transfer talks",
  "personal terms",
  "medical",
  "hijack",
  "swap deal",
] as const;
const INTENT_TRANSFER_CJK = [
  "轉會",
  "報價",
  "租借",
  "簽約",
  "加盟",
  "引援",
  "買斷",
  "體檢",
] as const;

const INTENT_MANAGER_ASCII = [
  "sacked",
  "fired",
  "dismissed",
  "appointed",
  "head coach",
  "new manager",
  "resigns",
  "resigned",
  "steps down",
  "part ways",
] as const;
const INTENT_MANAGER_CJK = [
  "下課",
  "解僱",
  "接任",
  "上任",
  "主帥",
  "總教練",
  "辭職",
] as const;

const INTENT_MATCH_ASCII = [
  "clash",
  "beats",
  "beat",
  "defeats",
  "defeat",
  "thrash",
  "thrashes",
  "draw",
  "draws",
  "goals",
  "lineup",
  "lineups",
  "match preview",
  "kick off",
  "derby",
  "final",
  "semi final",
  "quarter final",
  "clasico",
  "comeback",
  "hat trick",
] as const;
const INTENT_MATCH_CJK = [
  "大戰",
  "擊敗",
  "戰平",
  "交手",
  "先發",
  "德比",
  "決賽",
  "準決賽",
  "逆轉",
] as const;

// Hotness scoring keyword lists (strictly linear)
const HIGH_CLICK_TRANSFER_ASCII = [
  ...INTENT_TRANSFER_ASCII,
  "sign",
  "signs",
  "signed",
  "offer",
  "offers",
  "deal",
  "fee",
  "agreed",
  "agreement",
  "talks",
  "target",
  "shortlist",
  "swap",
  "move",
  "approach",
] as const;
const HIGH_CLICK_TRANSFER_CJK = [
  ...INTENT_TRANSFER_CJK,
  "達成協議",
  "談判",
] as const;

const HIGH_CLICK_MANAGER_ASCII = [
  ...INTENT_MANAGER_ASCII,
  "contract extension",
  "new deal",
] as const;
const HIGH_CLICK_MANAGER_CJK = [...INTENT_MANAGER_CJK, "續約"] as const;

const HIGH_CLICK_INJURY_ASCII = [...INTENT_INJURY_ASCII, "setback"] as const;

const HIGH_CLICK_BIG_MATCH_ASCII = [
  "title race",
  "top of the table",
  "quarter final",
  "semi final",
  "final",
  "derby",
  "clasico",
  "thriller",
  "comeback",
  "hat trick",
  "knockout",
  "draw",
  "clash",
] as const;
const HIGH_CLICK_BIG_MATCH_CJK = [
  "爭冠",
  "德比",
  "國家德比",
  "關鍵戰",
  "逆轉",
  "帽子戲法",
  "淘汰賽",
] as const;

const LOW_INTEREST_CHATTER_ASCII = [
  "podcast",
  "quiz",
  "poll",
  "prediction",
  "predictions",
  "fantasy",
  "fpl",
  "betting",
  "odds",
  "mailbag",
  "power ranking",
  "power rankings",
  "gossip column",
  "transfer gossip",
  "paper talk",
  "on this day",
  "throwback",
  "listen",
  "watch live",
  "how to watch",
  "ticket news",
  "crossword",
  "letters to the editor",
  "knowledge",
] as const;
const LOW_INTEREST_CHATTER_CJK = [
  "專欄雜談",
  "投票",
  "測驗",
  "預測投票",
  "播客",
] as const;

const OBSCURE_LOWER_LEAGUE_ASCII = [
  "league one",
  "league two",
  "national league",
  "scottish championship",
  "scottish league",
  "wsl2",
  "womens championship",
  "women s championship",
  "non league",
  "u18",
  "u21",
  "youth cup",
  "efl trophy",
  "vanarama",
  "conference north",
  "conference south",
] as const;
const OBSCURE_LOWER_LEAGUE_CJK = ["低層級聯賽"] as const;

function detectExclusiveClusterIntent(headlineCtx: TextIndex): ClusterIntent | null {
  const intents: ClusterIntent[] = [];

  const isInjury =
    hasAnyAsciiPhrase(headlineCtx, INTENT_INJURY_ASCII) ||
    hasAnyCjk(headlineCtx, INTENT_INJURY_CJK);
  if (isInjury) intents.push("injury");

  const isContract =
    hasAnyAsciiPhrase(headlineCtx, INTENT_CONTRACT_ASCII) ||
    hasAnyCjk(headlineCtx, INTENT_CONTRACT_CJK);
  if (isContract) intents.push("contract");

  const isTransferOffer =
    !isContract &&
    (hasAnyAsciiPhrase(headlineCtx, ["offer", "offers"]) ||
      hasAsciiPhrase(headlineCtx, "to sign"));
  const isTransfer =
    hasAnyAsciiPhrase(headlineCtx, INTENT_TRANSFER_ASCII) ||
    isTransferOffer ||
    hasAnyCjk(headlineCtx, INTENT_TRANSFER_CJK);
  if (isTransfer) intents.push("transfer");

  const isManager =
    hasAnyAsciiPhrase(headlineCtx, INTENT_MANAGER_ASCII) ||
    hasAnyCjk(headlineCtx, INTENT_MANAGER_CJK);
  if (isManager) intents.push("manager");

  const isMatch =
    hasAnyAsciiPhrase(headlineCtx, INTENT_MATCH_ASCII) ||
    hasAnyCjk(headlineCtx, INTENT_MATCH_CJK);
  if (isMatch) intents.push("match");

  // Strictly require a single, unambiguous, mutually exclusive intent
  if (intents.length !== 1) {
    return null;
  }
  return intents[0];
}

function isObservationProhibited(obs: HotnessObservationInput): boolean {
  if (obs.prohibited === true) return true;
  if (isProhibitedSource(obs.sourceId)) return true;
  if (isProhibitedSource(obs.headline)) return true;
  if (obs.excerpt && isProhibitedSource(obs.excerpt)) return true;
  if (obs.clubs?.some(isProhibitedSource)) return true;
  if (obs.players?.some(isProhibitedSource)) return true;
  return false;
}

/**
 * Extracts a strict, intent-scoped deterministic cross-source cluster key
 * ONLY when:
 * 1. The story is NOT prohibited and NOT off-field/commercial/chatter (tickets, kits, polls, etc.)
 * 2. Exactly ONE mutually exclusive event intent is detected (`injury`, `contract`, `transfer`, `manager`, `match`)
 * 3. Recognized entities satisfy the intent's strict uniqueness threshold WITHOUT silently
 *    dropping opponent clubs or extra players:
 *    - `match`: exact 2 distinct clubs (`evt:YYYY-MM-DD:match:clubA:clubB`)
 *    - `transfer`: exact 1 player + 1..2 clubs (`evt:YYYY-MM-DD:transfer:clubs:player`)
 *    - `injury` / `contract`: exact 1 club + exact 1 player (`evt:YYYY-MM-DD:intent:club:player`)
 *    - `manager`: exact 1 club + 0..1 person (`evt:YYYY-MM-DD:manager:club[:person]`)
 *
 * Returns `null` whenever intent or entities are ambiguous so distinct stories
 * or distinct fixtures can NEVER be falsely merged.
 */
export function extractCrossSourceClusterSignature(obs: {
  headline: string;
  excerpt?: string;
  publishedAt: string;
  clubs?: readonly string[];
  players?: readonly string[];
  sourceId?: string;
  prohibited?: boolean;
}): string | null {
  if (
    obs.prohibited === true ||
    (obs.sourceId && isProhibitedSource(obs.sourceId)) ||
    isProhibitedSource(obs.headline) ||
    (obs.excerpt && isProhibitedSource(obs.excerpt))
  ) {
    return null;
  }

  const pubMs = Date.parse(obs.publishedAt);
  const utcDay = Number.isFinite(pubMs)
    ? new Date(pubMs).toISOString().slice(0, 10)
    : obs.publishedAt.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) return null;

  const headlineCtx = buildTextIndex(obs.headline, MAX_CLUSTER_HEADLINE_CHARS);
  if (
    hasAnyAsciiPhrase(headlineCtx, CLUSTER_EXCLUDED_ASCII) ||
    hasAnyCjk(headlineCtx, CLUSTER_EXCLUDED_CJK)
  ) {
    return null;
  }

  const intent = detectExclusiveClusterIntent(headlineCtx);
  if (!intent) return null;

  const entityCtx = buildTextIndex(
    [
      obs.headline.slice(0, MAX_CLUSTER_HEADLINE_CHARS),
      ...(obs.clubs ?? []),
      ...(obs.players ?? []),
    ].join(" "),
    MAX_HOTNESS_TEXT_CHARS,
  );

  const matchedClubs: string[] = [];
  for (const club of ALL_MAJOR_CLUBS) {
    if (club.matches(entityCtx)) {
      matchedClubs.push(club.slug);
    }
  }
  const matchedPeople: string[] = [];
  for (const person of STAR_PEOPLE_RULES) {
    if (person.matches(entityCtx)) {
      matchedPeople.push(person.slug);
    }
  }

  const clubs = [...new Set(matchedClubs)].sort();
  const players = [...new Set(matchedPeople)].sort();

  if (intent === "match") {
    if (clubs.length !== 2) return null;
    return `evt:${utcDay}:match:${clubs[0]}:${clubs[1]}`;
  }

  if (intent === "transfer") {
    if (players.length !== 1 || clubs.length < 1 || clubs.length > 2) {
      return null;
    }
    return `evt:${utcDay}:transfer:${clubs.join("+")}:${players[0]}`;
  }

  if (intent === "injury" || intent === "contract") {
    if (clubs.length !== 1 || players.length !== 1) {
      return null;
    }
    return `evt:${utcDay}:${intent}:${clubs[0]}:${players[0]}`;
  }

  if (intent === "manager") {
    if (clubs.length !== 1 || players.length > 1) {
      return null;
    }
    return players.length === 1
      ? `evt:${utcDay}:manager:${clubs[0]}:${players[0]}`
      : `evt:${utcDay}:manager:${clubs[0]}`;
  }

  return null;
}

/**
 * Deterministic, strict O(n), zero-API-cost Taiwan football fan hotness scorer.
 * Enforces hard defense-in-depth against prohibited sources (Fabrizio Romano).
 */
export function scoreNewsTopicHotness(
  topicKey: string,
  observations: readonly HotnessObservationInput[],
  nowMs: number = Date.now(),
): TopicHotnessScore {
  const eligible = observations.filter((obs) => !isObservationProhibited(obs));
  const independentSources = new Set<string>();
  let hasOfficial = false;
  let latestPublishedAt = "";

  const textParts: string[] = [];
  const headlineParts: string[] = [];
  for (const obs of eligible) {
    if (obs.providerKind !== "ai_search") {
      independentSources.add(obs.sourceId.trim().toLowerCase());
    }
    if (obs.providerKind === "official_website") {
      hasOfficial = true;
    }
    if (obs.publishedAt && obs.publishedAt > latestPublishedAt) {
      latestPublishedAt = obs.publishedAt;
    }
    const safeHeadline = obs.headline.slice(0, MAX_CLUSTER_HEADLINE_CHARS);
    headlineParts.push(safeHeadline);
    textParts.push(
      safeHeadline,
      (obs.excerpt ?? "").slice(0, 600),
      ...(obs.clubs ?? []),
      ...(obs.players ?? []),
      ...(obs.competitions ?? []),
    );
  }

  if (eligible.length === 0) {
    return {
      topicKey,
      score: 0,
      independentMediaCount: 0,
      latestPublishedAt: "",
      matchedClubs: [],
      matchedSignals: [],
    };
  }

  const combinedCtx = buildTextIndex(textParts.join(" "), MAX_HOTNESS_TEXT_CHARS);
  const headlineCtx = buildTextIndex(
    headlineParts.join(" "),
    MAX_HOTNESS_TEXT_CHARS,
  );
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
    if (club.matches(combinedCtx)) {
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
    if (comp.matches(combinedCtx)) {
      compBonus += comp.weight;
      matchedSignals.push(`comp:${comp.slug}`);
    }
  }
  score += Math.min(28, compBonus);

  // 4. Star players & top managers
  let starBonus = 0;
  for (const person of STAR_PEOPLE_RULES) {
    if (person.matches(combinedCtx)) {
      starBonus += person.weight;
      matchedSignals.push(`star:${person.slug}`);
    }
  }
  score += Math.min(20, starBonus);

  // 5. High-click news topics
  if (
    hasAnyAsciiPhrase(headlineCtx, HIGH_CLICK_TRANSFER_ASCII) ||
    hasAnyCjk(headlineCtx, HIGH_CLICK_TRANSFER_CJK)
  ) {
    score += 18;
    matchedSignals.push("topic:transfer");
  }
  if (
    hasAnyAsciiPhrase(headlineCtx, HIGH_CLICK_MANAGER_ASCII) ||
    hasAnyCjk(headlineCtx, HIGH_CLICK_MANAGER_CJK)
  ) {
    score += 16;
    matchedSignals.push("topic:manager");
  }
  if (
    hasAnyAsciiPhrase(headlineCtx, HIGH_CLICK_INJURY_ASCII) ||
    hasAnyCjk(headlineCtx, INTENT_INJURY_CJK)
  ) {
    score += 14;
    matchedSignals.push("topic:injury");
  }
  if (
    hasAnyAsciiPhrase(headlineCtx, HIGH_CLICK_BIG_MATCH_ASCII) ||
    hasAnyCjk(headlineCtx, HIGH_CLICK_BIG_MATCH_CJK)
  ) {
    score += 12;
    matchedSignals.push("topic:big_match");
  }

  // 6. Low-interest chatter & lower-tier league demotion
  if (
    hasAnyAsciiPhrase(headlineCtx, LOW_INTEREST_CHATTER_ASCII) ||
    hasAnyCjk(headlineCtx, LOW_INTEREST_CHATTER_CJK)
  ) {
    score -= 45;
    matchedSignals.push("demote:chatter");
  }
  if (
    hasAnyAsciiPhrase(combinedCtx, OBSCURE_LOWER_LEAGUE_ASCII) ||
    hasAnyCjk(combinedCtx, OBSCURE_LOWER_LEAGUE_CJK)
  ) {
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

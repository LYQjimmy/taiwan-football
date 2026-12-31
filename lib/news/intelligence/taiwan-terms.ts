import { resolveChineseTeamName } from "../../matches/team-names";
import { canonicalTeamKey } from "../../matches/normalize";

/**
 * Mainland / Hong Kong / variant Chinese club names normalized to Taiwan zh-TW
 * football conventions.
 */
const CLUB_VARIANT_TO_TW: Record<string, string> = {
  阿森納: "兵工廠",
  阿仙奴: "兵工廠",
  槍手: "兵工廠",
  巴塞羅那: "巴塞隆納",
  巴薩: "巴塞隆納",
  皇家馬德里: "皇家馬德里",
  皇馬: "皇家馬德里",
  馬德里體育會: "馬德里競技",
  馬競: "馬德里競技",
  曼徹斯特聯: "曼聯",
  曼徹斯特城: "曼城",
  車路士: "切爾西",
  切爾西: "切爾西",
  托特納姆熱刺: "托特納姆熱刺",
  熱刺: "托特納姆熱刺",
  紐卡斯爾聯: "紐卡索聯",
  紐卡素: "紐卡索聯",
  阿士東維拉: "阿斯頓維拉",
  布萊頓: "布萊頓",
  白禮頓: "布萊頓",
  埃弗頓: "艾佛頓",
  愛華頓: "艾佛頓",
  利茲聯: "里茲聯",
  列斯聯: "里茲聯",
  萊斯特城: "萊斯特城",
  李斯特城: "萊斯特城",
  南安普敦: "南安普頓",
  修咸頓: "南安普頓",
  西漢姆聯: "西漢姆聯",
  韋斯咸: "西漢姆聯",
  狼隊: "狼隊",
  國際米蘭: "國際米蘭",
  國米: "國際米蘭",
  米蘭: "AC米蘭",
  尤文圖斯: "尤文圖斯",
  祖雲達斯: "尤文圖斯",
  那不勒斯: "拿坡里",
  拿玻里: "拿坡里",
  佛羅倫薩: "佛倫提那",
  費倫天拿: "佛倫提那",
  拉齊奧: "拉齊歐",
  拉素: "拉齊歐",
  亞特蘭大: "亞特蘭大",
  阿特蘭大: "亞特蘭大",
  拜仁慕尼黑: "拜仁慕尼黑",
  拜仁: "拜仁慕尼黑",
  多特蒙德: "多特蒙德",
  多蒙特: "多特蒙德",
  勒沃庫森: "勒沃庫森",
  利華古遜: "勒沃庫森",
  法蘭克福: "法蘭克福",
  巴黎聖日耳曼: "巴黎聖日耳曼",
  巴黎聖日耳門: "巴黎聖日耳曼",
  大巴黎: "巴黎聖日耳曼",
  馬賽: "馬賽",
  里昂: "里昂",
  摩納哥: "摩納哥",
  里斯本競技: "葡萄牙體育",
  士砵亭: "葡萄牙體育",
  阿賈克斯: "阿賈克斯",
  阿積士: "阿賈克斯",
  本菲卡: "本菲卡",
  賓菲加: "本菲卡",
  邁阿密國際: "邁阿密國際",
  國際邁阿密: "邁阿密國際",
};

/**
 * Taiwan zh-TW canonical player name table mapping English, Mainland, and HK
 * variants to consistent Taiwanese football usage.
 */
const PLAYER_VARIANT_TO_TW: Record<string, string> = {
  "kylian mbappe": "姆巴佩",
  "kylian mbappé": "姆巴佩",
  mbappe: "姆巴佩",
  mbappé: "姆巴佩",
  麥巴比: "姆巴佩",
  基利安姆巴佩: "姆巴佩",
  姆巴佩: "姆巴佩",

  "erling haaland": "哈蘭德",
  haaland: "哈蘭德",
  夏蘭特: "哈蘭德",
  哈蘭德: "哈蘭德",

  "jude bellingham": "貝林漢姆",
  bellingham: "貝林漢姆",
  貝林厄姆: "貝林漢姆",
  比寧咸: "貝林漢姆",
  貝林漢姆: "貝林漢姆",

  "vinicius junior": "維尼修斯",
  "vinícius júnior": "維尼修斯",
  "vinicius jr": "維尼修斯",
  威尼修斯: "維尼修斯",
  雲尼斯奧斯: "維尼修斯",
  維尼修斯: "維尼修斯",

  "lamine yamal": "亞馬爾",
  yamal: "亞馬爾",
  拉明亞馬爾: "亞馬爾",
  耶馬: "亞馬爾",
  亞馬爾: "亞馬爾",

  "lionel messi": "梅西",
  messi: "梅西",
  美斯: "梅西",
  梅西: "梅西",

  "cristiano ronaldo": "C羅",
  "c 羅": "C羅",
  "c羅": "C羅",
  克里斯蒂亞諾羅納度: "C羅",

  "mohamed salah": "薩拉赫",
  salah: "薩拉赫",
  沙拿: "薩拉赫",
  薩拉赫: "薩拉赫",

  "harry kane": "凱恩",
  kane: "凱恩",
  哈里簡尼: "凱恩",
  哈利凱恩: "凱恩",
  凱恩: "凱恩",

  "bukayo saka": "薩卡",
  saka: "薩卡",
  沙卡: "薩卡",
  薩卡: "薩卡",

  "cole palmer": "帕爾默",
  palmer: "帕爾默",
  高爾彭馬: "帕爾默",
  帕爾默: "帕爾默",

  "martin odegaard": "厄德高",
  "martin ødegaard": "厄德高",
  odegaard: "厄德高",
  奧迪加特: "厄德高",
  厄德高: "厄德高",

  "declan rice": "賴斯",
  rice: "賴斯",
  迪格蘭懷斯: "賴斯",
  懷斯: "賴斯",
  賴斯: "賴斯",

  "kevin de bruyne": "德布勞內",
  "de bruyne": "德布勞內",
  迪布尼: "德布勞內",
  德布勞內: "德布勞內",

  rodri: "羅德里",
  洛迪: "羅德里",
  羅德里: "羅德里",

  pedri: "佩德里",
  柏迪: "佩德里",
  佩德里: "佩德里",

  "robert lewandowski": "萊萬多夫斯基",
  lewandowski: "萊萬多夫斯基",
  利雲度夫斯基: "萊萬多夫斯基",
  萊萬: "萊萬多夫斯基",
  萊萬多夫斯基: "萊萬多夫斯基",

  "luka modric": "莫德里奇",
  "luka modrić": "莫德里奇",
  摩迪: "莫德里奇",
  莫德里奇: "莫德里奇",

  "virgil van dijk": "范戴克",
  "van dijk": "范戴克",
  雲迪克: "范戴克",
  范迪克: "范戴克",
  范戴克: "范戴克",

  "heung-min son": "孫興慜",
  "son heung-min": "孫興慜",
  孫興慜: "孫興慜",

  "kaoru mitoma": "三笘薰",
  三笘薫: "三笘薰",
  三笘薰: "三笘薰",

  "florian wirtz": "維爾茨",
  wirtz: "維爾茨",
  華迪斯: "維爾茨",
  維爾茨: "維爾茨",

  "jamal musiala": "穆西亞拉",
  musiala: "穆西亞拉",
  梅斯亞拿: "穆西亞拉",
  穆西亞拉: "穆西亞拉",

  "lautaro martinez": "勞塔羅",
  "lautaro martínez": "勞塔羅",
  拿達路馬天尼斯: "勞塔羅",
  勞塔羅: "勞塔羅",

  "antoine griezmann": "格里茲曼",
  griezmann: "格里茲曼",
  基沙文: "格里茲曼",
  格列茲曼: "格里茲曼",
  格里茲曼: "格里茲曼",

  "bruno fernandes": "布魯諾費南德斯",
  般奴費南迪斯: "布魯諾費南德斯",
  布魯諾費南德斯: "布魯諾費南德斯",

  "victor osimhen": "奧斯梅恩",
  osimhen: "奧斯梅恩",
  奧森漢: "奧斯梅恩",
  奧斯梅恩: "奧斯梅恩",

  "viktor gyokeres": "約克雷斯",
  "viktor gyökeres": "約克雷斯",
  gyokeres: "約克雷斯",
  哲凱賴什: "約克雷斯",
  約克雷斯: "約克雷斯",
};

function cleanLookup(raw: string): string {
  return raw
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function stripDiacritics(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ø/gi, "o")
    .replace(/đ/gi, "d")
    .replace(/ł/gi, "l");
}

/**
 * Normalizes a club name (English, Mainland Chinese, HK, or alias) to Taiwan zh-TW
 * football convention when known, falling back to cleaned input.
 */
export function normalizeTaiwanClubName(raw: string): string {
  const trimmed = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!trimmed) return "";

  const compactZh = trimmed.replace(/\s+/g, "");
  if (CLUB_VARIANT_TO_TW[compactZh]) {
    return CLUB_VARIANT_TO_TW[compactZh];
  }

  const fromMatchDict = resolveChineseTeamName(trimmed);
  if (fromMatchDict) {
    return fromMatchDict;
  }

  return trimmed;
}

/**
 * Normalizes a player name (English, Mainland Chinese, HK, or alias) to Taiwan zh-TW
 * football convention when known, falling back to cleaned input.
 */
export function normalizeTaiwanPlayerName(raw: string): string {
  const trimmed = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!trimmed) return "";

  const lower = cleanLookup(trimmed);
  if (PLAYER_VARIANT_TO_TW[lower]) {
    return PLAYER_VARIANT_TO_TW[lower];
  }

  const noSpaces = lower.replace(/\s+/g, "");
  if (PLAYER_VARIANT_TO_TW[noSpaces]) {
    return PLAYER_VARIANT_TO_TW[noSpaces];
  }

  const ascii = cleanLookup(stripDiacritics(trimmed));
  if (PLAYER_VARIANT_TO_TW[ascii]) {
    return PLAYER_VARIANT_TO_TW[ascii];
  }

  return trimmed;
}

/**
 * Canonical deduplication key for comparing clubs or players across languages
 * and regional Chinese variants (e.g. "Arsenal", "Arsenal FC", "阿森納", "兵工廠").
 */
export function canonicalTaiwanEntityKey(
  raw: string,
  kind: "player" | "club",
): string {
  const normalized =
    kind === "club"
      ? normalizeTaiwanClubName(raw)
      : normalizeTaiwanPlayerName(raw);
  if (!normalized) return "";
  if (kind === "club" && !/[\u4e00-\u9fff]/.test(normalized)) {
    return canonicalTeamKey(normalized) || cleanLookup(normalized);
  }
  return cleanLookup(stripDiacritics(normalized));
}

/**
 * Normalizes and deduplicates an entity list using Taiwan zh-TW canonical names.
 */
export function normalizeTaiwanEntities(
  values: readonly string[],
  kind: "player" | "club",
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const display =
      kind === "club"
        ? normalizeTaiwanClubName(raw)
        : normalizeTaiwanPlayerName(raw);
    if (!display) continue;
    const key = canonicalTaiwanEntityKey(display, kind);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(display);
  }
  return result;
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "have", "has", "are",
  "was", "were", "will", "would", "could", "about", "into", "over", "after",
  "their", "they", "been", "said", "says", "report", "reports", "news",
  "football", "soccer", "transfer", "club", "player", "deal", "talks",
]);

function extractContentShingles(text: string): Set<string> {
  const clean = stripDiacritics(text.normalize("NFKC").toLowerCase())
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const shingles = new Set<string>();
  if (!clean) return shingles;

  // Word tokens (Latin/alphanumeric >= 3 chars)
  for (const word of clean.split(" ")) {
    if (/^[a-z0-9]{3,}$/.test(word) && !STOPWORDS.has(word)) {
      shingles.add(`w:${word}`);
    }
  }

  // CJK character bigrams for Traditional/Simplified Chinese wash-rewrite detection
  const cjk = clean.replace(/[^\u4e00-\u9fff]+/g, "");
  for (let i = 0; i < cjk.length - 1; i += 1) {
    shingles.add(`c:${cjk.slice(i, i + 2)}`);
  }

  return shingles;
}

/**
 * Computes overlap coefficient (Szymkiewicz-Simpson) and Jaccard similarity
 * between two news snippets to detect low-effort wash-rewrites (洗稿).
 */
export function computeTextOverlapRatio(textA: string, textB: string): number {
  const setA = extractContentShingles(textA);
  const setB = extractContentShingles(textB);
  if (setA.size < 3 || setB.size < 3) return 0;

  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  const minSize = Math.min(setA.size, setB.size);
  const union = setA.size + setB.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const containment = minSize > 0 ? intersection / minSize : 0;
  // Weighted blend catches both near-identical copies and shortened aggregator summaries
  return Math.max(jaccard, containment * 0.85);
}

/**
 * Returns true when a secondary/aggregator snippet is likely a wash-rewrite (洗稿)
 * of an earlier primary report on the same event.
 */
export function isLikelyRehash(
  candidateText: string,
  primaryText: string,
  threshold = 0.62,
): boolean {
  return computeTextOverlapRatio(candidateText, primaryText) >= threshold;
}

/**
 * Unambiguous Mainland/HK football club & player variants replaced inside
 * Traditional Chinese prose to ensure consistent Taiwan zh-TW conventions.
 */
const PROSE_VARIANT_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ["阿森納", "兵工廠"],
  ["阿仙奴", "兵工廠"],
  ["巴塞羅那", "巴塞隆納"],
  ["馬德里體育會", "馬德里競技"],
  ["車路士", "切爾西"],
  ["紐卡斯爾聯", "紐卡索聯"],
  ["紐卡素", "紐卡索聯"],
  ["阿士東維拉", "阿斯頓維拉"],
  ["白禮頓", "布萊頓"],
  ["埃弗頓", "艾佛頓"],
  ["愛華頓", "艾佛頓"],
  ["利茲聯", "里茲聯"],
  ["列斯聯", "里茲聯"],
  ["李斯特城", "萊斯特城"],
  ["南安普敦", "南安普頓"],
  ["修咸頓", "南安普頓"],
  ["韋斯咸", "西漢姆聯"],
  ["祖雲達斯", "尤文圖斯"],
  ["那不勒斯", "拿坡里"],
  ["拿玻里", "拿坡里"],
  ["佛羅倫薩", "佛倫提那"],
  ["費倫天拿", "佛倫提那"],
  ["拉齊奧", "拉齊歐"],
  ["阿特蘭大", "亞特蘭大"],
  ["多蒙特", "多特蒙德"],
  ["利華古遜", "勒沃庫森"],
  ["巴黎聖日耳門", "巴黎聖日耳曼"],
  ["里斯本競技", "葡萄牙體育"],
  ["士砵亭", "葡萄牙體育"],
  ["阿積士", "阿賈克斯"],
  ["賓菲加", "本菲卡"],
  ["國際邁阿密", "邁阿密國際"],
  ["麥巴比", "姆巴佩"],
  ["基利安姆巴佩", "姆巴佩"],
  ["夏蘭特", "哈蘭德"],
  ["貝林厄姆", "貝林漢姆"],
  ["比寧咸", "貝林漢姆"],
  ["威尼修斯", "維尼修斯"],
  ["雲尼斯奧斯", "維尼修斯"],
  ["美斯", "梅西"],
  ["沙拿", "薩拉赫"],
  ["哈里簡尼", "凱恩"],
  ["高爾彭馬", "帕爾默"],
  ["奧迪加特", "厄德高"],
  ["迪格蘭懷斯", "賴斯"],
  ["迪布尼", "德布勞內"],
  ["利雲度夫斯基", "萊萬多夫斯基"],
  ["雲迪克", "范戴克"],
  ["范迪克", "范戴克"],
  ["三笘薫", "三笘薰"],
  ["華迪斯", "維爾茨"],
  ["梅斯亞拿", "穆西亞拉"],
  ["拿達路馬天尼斯", "勞塔羅"],
  ["基沙文", "格里茲曼"],
  ["格列茲曼", "格里茲曼"],
  ["般奴費南迪斯", "布魯諾費南德斯"],
  ["奧森漢", "奧斯梅恩"],
  ["哲凱賴什", "約克雷斯"],
];

/**
 * Normalizes unambiguous Mainland/HK club and player terminology inside
 * Traditional Chinese news titles, summaries, bullet points, and body text.
 */
export function normalizeTaiwanTermsInText(text: string): string {
  // Use NFC (not NFKC) to preserve Traditional Chinese fullwidth punctuation (，：（）！？).
  let out = text.normalize("NFC");
  for (const [variant, tw] of PROSE_VARIANT_REPLACEMENTS) {
    if (out.includes(variant)) {
      out = out.replaceAll(variant, tw);
    }
  }
  return out;
}

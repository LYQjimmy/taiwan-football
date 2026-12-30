export type EditorialStatus = "draft" | "published" | "archived";

export type EditorialCategory = "match_preview" | "late_night_guide" | "column";

export type EditorialGuide = {
  slug: string;
  title: string;
  subtitle: string;
  summary: string;
  category: EditorialCategory;
  status: EditorialStatus;
  competitionSlugs: readonly string[];
  teamKeys: readonly string[];
  publishedAt: string;
  updatedAt: string;
  readingMinutes: number;
  tags: readonly string[];
  keyTakeaways: readonly string[];
  markdownBody: string;
};

export type MarkdownBlock =
  | { type: "h2"; text: string }
  | { type: "h3"; text: string }
  | { type: "ul"; items: string[] }
  | { type: "quote"; text: string }
  | { type: "p"; text: string };

export const EDITORIAL_CATEGORY_LABELS_ZH: Record<EditorialCategory, string> = {
  match_preview: "焦點戰看點",
  late_night_guide: "熬夜看球指南",
  column: "台灣看球專欄",
};

/**
 * Curated structured Markdown editorial guides aligned with `docs/v13-editorial-d1-draft.sql`.
 * Explicitly separates `published` and `draft` statuses so drafts never leak onto public routes.
 */
export const EDITORIAL_GUIDES: readonly EditorialGuide[] = [
  {
    slug: "taiwan-late-night-football-guide",
    title: "台灣球迷熬夜看球指南：五大聯賽與歐冠時差、開球帶與護肝節奏",
    subtitle: "一次搞懂夏令／冬令時間切換、黃金時段場次挑選與凌晨觀賽準備",
    summary:
      "歐洲主要職業足球賽季橫跨夏令與冬令時間，台灣開球時間會差一小時。本指南整理英超、西甲、德甲、義甲、法甲與歐冠的台灣常見開球時段與熬夜分級建議。",
    category: "late_night_guide",
    status: "published",
    competitionSlugs: [
      "premier-league",
      "laliga",
      "bundesliga",
      "serie-a",
      "ligue-1",
      "champions-league",
    ],
    teamKeys: [],
    publishedAt: "2026-12-20T04:00:00.000Z",
    updatedAt: "2026-12-28T04:00:00.000Z",
    readingMinutes: 4,
    tags: ["熬夜看球", "台灣時間", "五大聯賽", "歐冠"],
    keyTakeaways: [
      "英超與德甲週末早場常落在台灣晚間 19:30–22:30，最適合新球迷免熬夜追球。",
      "歐冠主力場次多在台灣凌晨 03:00（夏令）或 04:00（冬令），建議先匯出球隊 .ics 行事曆提醒。",
      "十月底歐洲切回冬令時間後，台灣開球時間普遍延後 1 小時，請以比賽中心即時換算為準。",
    ],
    markdownBody: `## 為什麼歐洲開球時間常會變動一小時？

歐洲多數聯賽在每年 3 月底至 10 月底採用夏令時間（英國 BST UTC+1、中歐 CEST UTC+2），10 月底至隔年 3 月底切回冬令時間（GMT UTC+0、CET UTC+1）。台灣全年固定 UTC+8，沒有夏令時間，因此同樣是歐洲當地晚間 20:00 開踢，台灣時間在夏令是凌晨 02:00/03:00，進入冬令則會變成凌晨 03:00/04:00。

## 各聯賽台灣常見開球時段（免熬夜 vs 凌晨場）

- 英超（Premier League）：週末早場常在 19:30／20:30（黃金時段），主時段落在 22:00–23:00，晚場約 00:30–04:00。
- 德甲（Bundesliga）：週六主時段多在台灣晚間 21:30／22:30，是台灣球迷最友善的晚間聯賽之一。
- 西甲（LaLiga）與義甲（Serie A）：午場常落在 20:00–22:00，但強強對話與主焦點戰多排在台灣凌晨 02:45–04:00。
- 歐冠（Champions League）：週三、週四凌晨為主，早場約 00:45／01:45，主力場次多在 03:00／04:00。

> 實用小技巧：在「比賽中心」或「My Football」點選單場或單一球隊的「.ics 匯出」，系統已自動處理 Asia/Taipei 跨日與跨年換算，匯入手機行事曆後即可提前設定鬧鐘。

## 熬夜觀賽的務實安排

- 若隔天仍需上班上課，優先挑選「黃金時段」或「深夜場」直播；凌晨 04:00 焦點戰可先睡足前段睡眠再起床看球，避免硬撐整晚。
- 比賽延期或改期時，請留意比賽中心的「延期」「取消」狀態標記，避免白熬一場。`,
  },
  {
    slug: "focus-match-preview-checklist",
    title: "焦點戰看點指南：5 分鐘看懂強強對話、積分影響與歐戰門票",
    subtitle: "不只看進球，掌握賽前三大脈絡讓每場大戰更有臨場感",
    summary:
      "面對雙紅會、西班牙國家德比或歐冠淘汰賽，新球迷該從哪裡切入？本文用賽制積分、賽程密集度與對戰歷史三個面向，建立可重複套用的看球筆記框架。",
    category: "match_preview",
    status: "published",
    competitionSlugs: ["premier-league", "laliga", "champions-league"],
    teamKeys: ["barcelona", "real madrid", "arsenal", "liverpool", "manchester city"],
    publishedAt: "2026-12-22T04:00:00.000Z",
    updatedAt: "2026-12-28T04:00:00.000Z",
    readingMinutes: 5,
    tags: ["焦點戰", "賽前看點", "積分制度", "歐冠淘汰賽"],
    keyTakeaways: [
      "聯賽同分時，英超與德甲優先比較淨勝球，西甲則優先比較兩隊對賽成績，因此直接交鋒形同「六分大戰」。",
      "週中踢完歐冠客場的球隊，週末聯賽往往面臨輪換壓力，從賽程密度即可觀察戰局變數。",
      "歐冠淘汰賽為兩回合總比分制，首回合客隊守住平手或小負往往會在次回合主場反撲。",
    ],
    markdownBody: `## 賽前 5 分鐘必看三個問題

- 這場比賽在積分榜代表什麼？是爭冠六分戰、歐冠席次卡位（前四／前五），還是保級關鍵戰？
- 兩隊近 7 天是否剛踢完週中歐戰或國內盃賽？連續一週雙賽常左右下半場體能與換人節奏。
- 聯賽排名規則差異：西甲同分先比對賽成績，因此在西甲焦點戰中，進球差距不只影響當場勝負，也可能在賽季尾聲決定冠軍歸屬。

## 歐冠與聯賽焦點戰的不同節奏

2026/27 賽季主流國內聯賽中，英超、西甲與義甲採 20 隊、38 輪長跑制，德甲與法甲皆採 18 隊、34 輪長跑制，強隊有時在客場能接受帶走 1 分；但歐冠淘汰賽採主客場兩回合總比分制，次回合最後 20 分鐘常出現孤注一擲的攻防轉換。

> 建議搭配「My Football」收藏你關注的 2–3 支球隊，一次展開他們跨聯賽與歐戰的完整賽程，就能一眼看出是否遇上魔鬼賽程週。`,
  },
  {
    slug: "taiwan-legal-broadcast-guide",
    title: "台灣合法足球轉播平台對照與追球工具完整指南",
    subtitle: "整理 2026/27 賽季愛爾達 ELTA.tv、中華電信 MOD、Hami Video 與 DAZN Taiwan 的轉播歸屬與注意事項",
    summary:
      "支持合法授權轉播能獲得穩定畫質與中文講評。本專欄彙整 2026/27 賽季台灣主要職業足球轉播平台與各聯賽對應事實，並說明如何搭配行事曆匯出不錯過關鍵場次。",
    category: "column",
    status: "published",
    competitionSlugs: [
      "premier-league",
      "laliga",
      "bundesliga",
      "serie-a",
      "ligue-1",
      "champions-league",
      "europa-league",
      "conference-league",
    ],
    teamKeys: [],
    publishedAt: "2026-12-24T04:00:00.000Z",
    updatedAt: "2026-12-31T04:00:00.000Z",
    readingMinutes: 4,
    tags: ["台灣轉播", "愛爾達", "DAZN", "合法觀賽"],
    keyTakeaways: [
      "2026/27 賽季英超由 ELTA.tv 提供每輪精選場次、MOD 提供精選轉播，歐冠亦由愛爾達體育台（ELTA.tv）與中華電信 MOD 播映，Hami Video 無授權播出。",
      "2026/27 賽季西甲由 DAZN Taiwan 全台獨家轉播（全季 38 輪 380 場），愛爾達無播映西甲。",
      "德甲、義甲、法甲、歐霸、歐會（歐協聯）與歐國聯由愛爾達體育台（ELTA.tv）、中華電信 MOD 及 Hami Video（精選場次）播映；國際盃賽則依當屆台灣官方轉播公告為準。",
    ],
    markdownBody: `## 2026/27 賽季台灣主要合法足球轉播平台

- 愛爾達體育台（ELTA.tv）與中華電信 MOD：英超由 ELTA.tv 提供每輪精選場次、MOD 提供精選轉播，歐冠亦由愛爾達與 MOD 播映（此兩項賽事 Hami Video 無授權播出）；另涵蓋德甲、義甲、法甲、歐霸、歐會（歐協聯）與歐國聯的精選轉播，提供繁體中文主播與球評。
- Hami Video（精選場次）：同步提供愛爾達播映之德甲、義甲、法甲、歐霸、歐會與歐國聯精選場次；但請留意英超與歐冠並無授權於 Hami Video 播出。
- DAZN Taiwan：2026/27 賽季西甲（LaLiga）全台獨家合法轉播平台，完整提供全季 38 輪共 380 場賽事直播與隨選重播。
- 國際大賽（歐國盃、美洲盃、亞洲盃、世界盃資格賽）：轉播權按屆另行授權，請依當屆台灣官方轉播公告為準。

## 為什麼比賽中心仍提醒對照官方節目表？

即使聯賽總代理已確認，單一輪次中同時開踢的多場比賽，電視頻道與 OTT 平台（特別是 Hami Video 精選場次）仍可能採取精選直播或分流排播。因此本站採零外部 API 額度的 2026/27 規則對照加上可覆寫表，清楚標示授權歸屬並提醒以各平台官方節目表為準。

> 支持合法轉播不僅畫質穩定、延遲低且無惡意廣告風險，也是讓台灣持續有繁體中文足球轉播與專業講評的關鍵。`,
  },
  {
    slug: "internal-draft-preview-not-public",
    title: "[內部草稿] 尚未公開之賽季前瞻草稿",
    subtitle: "僅供草稿隔離驗證使用",
    summary: "此筆紀錄為 draft 狀態，不得出現在公開專欄列表、詳情頁或 sitemap。",
    category: "column",
    status: "draft",
    competitionSlugs: ["premier-league"],
    teamKeys: [],
    publishedAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    readingMinutes: 1,
    tags: ["draft"],
    keyTakeaways: ["DRAFT_ONLY_NEVER_LEAK"],
    markdownBody: "## 草稿區塊\n\nDRAFT_ONLY_NEVER_LEAK",
  },
];

/**
 * Safe structured Markdown parser supporting headings (## / ###), unordered
 * bullet lists (- / *), blockquotes (>), and paragraphs. Produces pure data
 * structures so React renders without `dangerouslySetInnerHTML`.
 */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let listBuffer: string[] = [];
  let paragraphBuffer: string[] = [];

  const flushList = () => {
    if (listBuffer.length > 0) {
      blocks.push({ type: "ul", items: listBuffer });
      listBuffer = [];
    }
  };
  const flushParagraph = () => {
    if (paragraphBuffer.length > 0) {
      blocks.push({ type: "p", text: paragraphBuffer.join(" ").trim() });
      paragraphBuffer = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      flushParagraph();
      continue;
    }
    if (line.startsWith("### ")) {
      flushList();
      flushParagraph();
      blocks.push({ type: "h3", text: line.slice(4).trim() });
      continue;
    }
    if (line.startsWith("## ")) {
      flushList();
      flushParagraph();
      blocks.push({ type: "h2", text: line.slice(3).trim() });
      continue;
    }
    if (line.startsWith("> ")) {
      flushList();
      flushParagraph();
      blocks.push({ type: "quote", text: line.slice(2).trim() });
      continue;
    }
    if (line.startsWith("- ") || line.startsWith("* ")) {
      flushParagraph();
      listBuffer.push(line.slice(2).trim());
      continue;
    }
    flushList();
    paragraphBuffer.push(line);
  }

  flushList();
  flushParagraph();
  return blocks;
}

export function listPublishedGuides(options?: {
  category?: EditorialCategory;
  competitionSlug?: string;
}): EditorialGuide[] {
  return EDITORIAL_GUIDES.filter((guide) => {
    if (guide.status !== "published") return false;
    if (options?.category && guide.category !== options.category) return false;
    if (
      options?.competitionSlug &&
      !guide.competitionSlugs.includes(options.competitionSlug)
    ) {
      return false;
    }
    return true;
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getPublishedGuideBySlug(slug: string): EditorialGuide | null {
  const clean = slug.trim().toLowerCase();
  if (!/^[a-z0-9-]{2,80}$/.test(clean)) return null;
  return (
    EDITORIAL_GUIDES.find(
      (guide) => guide.status === "published" && guide.slug === clean,
    ) ?? null
  );
}

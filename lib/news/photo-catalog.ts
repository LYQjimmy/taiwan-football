export type NewsPhotoEntry = {
  id: string;
  filename: string;
  /** Strictly local static path under `/images/news/...` (never external hotlink). */
  path: string;
  width: number;
  height: number;
  altZh: string;
  themeZh: string;
  artist: string;
  licenseName: string;
  licenseUrl: string;
  commonsUrl: string;
  clubs: readonly string[];
  leagues: readonly string[];
  categories: readonly ("transfer" | "personnel" | "major_news")[];
};

export type ArticlePhotoInput = {
  id: string;
  title: string;
  summary?: string;
  body?: string | null;
  category: "transfer" | "personnel" | "major_news";
  clubs?: readonly string[];
  competitions?: readonly string[];
};

/**
 * 100% free-license (CC BY / CC BY-SA) real European football photography catalog
 * sourced from Wikimedia Commons and hosted locally under `public/images/news/`.
 */
export const NEWS_PHOTO_CATALOG: readonly NewsPhotoEntry[] = [
  {
    id: "emirates-stadium",
    filename: "emirates-stadium.jpg",
    path: "/images/news/emirates-stadium.jpg",
    width: 1100,
    height: 825,
    altZh: "倫敦兵工廠主場酋長球場實景",
    themeZh: "英超豪門主場：酋長球場（兵工廠）",
    artist: "Murphyweb",
    licenseName: "CC BY-SA 3.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/3.0/",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:Emirates_Stadium_Interior_June_2006_2.jpg",
    clubs: ["arsenal", "兵工廠", "阿森納", "阿仙奴"],
    leagues: ["premier league", "英超"],
    categories: ["transfer", "personnel", "major_news"],
  },
  {
    id: "old-trafford",
    filename: "old-trafford.jpg",
    path: "/images/news/old-trafford.jpg",
    width: 960,
    height: 720,
    altZh: "曼徹斯特曼聯主場老特拉福德球場實景",
    themeZh: "英超豪門主場：老特拉福德球場（曼聯）",
    artist: "Tom Morrison",
    licenseName: "CC BY-SA 2.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/2.0",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:Inside_Old_Trafford,_MUFC_Stadium_-_geograph.org.uk_-_2798053.jpg",
    clubs: ["manchester united", "man utd", "曼聯", "曼徹斯特聯"],
    leagues: ["premier league", "英超"],
    categories: ["transfer", "personnel", "major_news"],
  },
  {
    id: "anfield-stadium",
    filename: "anfield-stadium.jpg",
    path: "/images/news/anfield-stadium.jpg",
    width: 960,
    height: 640,
    altZh: "利物浦主場安菲爾德球場實景",
    themeZh: "英超豪門主場：安菲爾德球場（利物浦）",
    artist: "David Dixon",
    licenseName: "CC BY-SA 2.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/2.0",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:Anfield_Stadium_-_The_%27Kop%27_End_-_geograph.org.uk_-_7321093.jpg",
    clubs: ["liverpool", "利物浦"],
    leagues: ["premier league", "英超"],
    categories: ["transfer", "personnel", "major_news"],
  },
  {
    id: "stamford-bridge",
    filename: "stamford-bridge.jpg",
    path: "/images/news/stamford-bridge.jpg",
    width: 960,
    height: 720,
    altZh: "倫敦切爾西主場史丹佛橋球場實景",
    themeZh: "英超豪門主場：史丹佛橋球場（切爾西）",
    artist: "Ank kumar",
    licenseName: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:Chelsea_Football_Club,_Stamford_Bridge_(Ank_kumar)_06.jpg",
    clubs: ["chelsea", "切爾西", "車路士"],
    leagues: ["premier league", "英超"],
    categories: ["transfer", "personnel", "major_news"],
  },
  {
    id: "etihad-stadium",
    filename: "etihad-stadium.jpg",
    path: "/images/news/etihad-stadium.jpg",
    width: 1100,
    height: 618,
    altZh: "曼徹斯特曼城主場伊蒂哈德球場實景",
    themeZh: "英超豪門主場：伊蒂哈德球場（曼城）",
    artist: "Steven Haslington",
    licenseName: "CC BY-SA 2.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/2.0",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:City_of_Manchester_Stadium_-_geograph.org.uk_-_2479821.jpg",
    clubs: ["manchester city", "man city", "曼城", "曼徹斯特城"],
    leagues: ["premier league", "英超"],
    categories: ["transfer", "personnel", "major_news"],
  },
  {
    id: "santiago-bernabeu",
    filename: "santiago-bernabeu.jpg",
    path: "/images/news/santiago-bernabeu.jpg",
    width: 960,
    height: 498,
    altZh: "馬德里皇家馬德里主場伯納烏球場實景",
    themeZh: "西甲豪門主場：伯納烏球場（皇家馬德里）",
    artist: "Валерий Дед",
    licenseName: "CC BY 3.0",
    licenseUrl: "https://creativecommons.org/licenses/by/3.0",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:Madrid_Santiago_Bernab%C3%A9u_Stadium_3.jpg",
    clubs: ["real madrid", "皇家馬德里", "皇馬"],
    leagues: ["la liga", "西甲"],
    categories: ["transfer", "personnel", "major_news"],
  },
  {
    id: "camp-nou",
    filename: "camp-nou.jpg",
    path: "/images/news/camp-nou.jpg",
    width: 1100,
    height: 733,
    altZh: "巴塞隆納主場諾坎普球場實景",
    themeZh: "西甲豪門主場：諾坎普球場（巴塞隆納）",
    artist: "Ank Kumar",
    licenseName: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:FC_Barcelona,_Camp_Nou_09.jpg",
    clubs: ["barcelona", "barca", "巴塞隆納", "巴塞羅那", "巴薩"],
    leagues: ["la liga", "西甲"],
    categories: ["transfer", "personnel", "major_news"],
  },
  {
    id: "san-siro",
    filename: "san-siro.jpg",
    path: "/images/news/san-siro.jpg",
    width: 960,
    height: 540,
    altZh: "米蘭聖西羅球場實景",
    themeZh: "義甲豪門主場：聖西羅球場（米蘭雙雄）",
    artist: "Zakarie Faibis",
    licenseName: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
    commonsUrl: "https://commons.wikimedia.org/wiki/File:San_Siro_Stadium_13.jpg",
    clubs: [
      "inter milan",
      "internazionale",
      "ac milan",
      "國際米蘭",
      "國米",
      "ac米蘭",
    ],
    leagues: ["serie a", "義甲"],
    categories: ["transfer", "personnel", "major_news"],
  },
  {
    id: "allianz-arena",
    filename: "allianz-arena.jpg",
    path: "/images/news/allianz-arena.jpg",
    width: 960,
    height: 720,
    altZh: "慕尼黑拜仁慕尼黑主場安聯球場實景",
    themeZh: "德甲豪門主場：安聯球場（拜仁慕尼黑）",
    artist: "Ralph",
    licenseName: "CC BY 2.0",
    licenseUrl: "https://creativecommons.org/licenses/by/2.0",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:Allianz_Arena_at_Night_(168589194).jpg",
    clubs: ["bayern munich", "bayern", "拜仁慕尼黑", "拜仁"],
    leagues: ["bundesliga", "德甲"],
    categories: ["transfer", "personnel", "major_news"],
  },
  {
    id: "european-night-stadium",
    filename: "european-night-stadium.jpg",
    path: "/images/news/european-night-stadium.jpg",
    width: 960,
    height: 454,
    altZh: "歐洲足球賽事夜間球場燈光實景",
    themeZh: "歐冠與歐洲夜間球場燈光氛圍",
    artist: "Chin tin tin",
    licenseName: "CC BY-SA 3.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/3.0/",
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Sip_nachts.JPG",
    clubs: ["borussia dortmund", "dortmund", "多特蒙德"],
    leagues: ["champions league", "ucl", "europa league", "歐冠", "歐霸"],
    categories: ["major_news", "transfer"],
  },
  {
    id: "football-pitch-match",
    filename: "football-pitch-match.jpg",
    path: "/images/news/football-pitch-match.jpg",
    width: 1100,
    height: 825,
    altZh: "歐洲職業足球賽場草皮與比賽氛圍實景",
    themeZh: "通用賽事：足球場草皮與比賽日氛圍",
    artist: "David Brown",
    licenseName: "CC BY-SA 2.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/2.0",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:Match_day_at_the_KC_Stadium_-_geograph.org.uk_-_1497910.jpg",
    clubs: [],
    leagues: ["premier league", "英超", "world cup", "世界盃"],
    categories: ["major_news", "personnel"],
  },
  {
    id: "football-press-transfer",
    filename: "football-press-transfer.jpg",
    path: "/images/news/football-press-transfer.jpg",
    width: 1100,
    height: 825,
    altZh: "職業足球場媒體發布與賽前氛圍實景",
    themeZh: "通用新聞：新聞發佈廳與轉會／人事主題",
    artist: "Nate Loper from Flagstaff, AZ, USA",
    licenseName: "CC BY 2.0",
    licenseUrl: "https://creativecommons.org/licenses/by/2.0",
    commonsUrl:
      "https://commons.wikimedia.org/wiki/File:Chelsea_Football_Club_Press_Room_(43494446092).jpg",
    clubs: [],
    leagues: [],
    categories: ["transfer", "personnel"],
  },
];

const PHOTO_BY_ID = new Map<string, NewsPhotoEntry>(
  NEWS_PHOTO_CATALOG.map((p) => [p.id, p]),
);

const CLUB_MATCHERS: ReadonlyArray<{ photoId: string; pattern: RegExp }> = [
  { photoId: "emirates-stadium", pattern: /\barsenal\b|兵工廠|阿森納|阿仙奴/i },
  {
    photoId: "old-trafford",
    pattern: /\bman(?:chester)?\s*(?:utd|united)\b|曼聯|曼徹斯特聯/i,
  },
  { photoId: "anfield-stadium", pattern: /\bliverpool\b|利物浦/i },
  { photoId: "stamford-bridge", pattern: /\bchelsea\b|切爾西|車路士/i },
  {
    photoId: "etihad-stadium",
    pattern: /\bman(?:chester)?\s*city\b|曼城|曼徹斯特城/i,
  },
  { photoId: "santiago-bernabeu", pattern: /\breal\s*madrid\b|皇家馬德里|皇馬/i },
  {
    photoId: "camp-nou",
    pattern: /\bbarcelona\b|\bbarca\b|\bbarça\b|巴塞隆納|巴塞羅那|巴薩/i,
  },
  {
    photoId: "san-siro",
    pattern: /\binter\s*milan\b|\binternazionale\b|\bac\s*milan\b|國際米蘭|國米|AC米蘭/i,
  },
  { photoId: "allianz-arena", pattern: /\bbayern(?:\s*munich)?\b|拜仁慕尼黑|拜仁/i },
  {
    photoId: "european-night-stadium",
    pattern: /\bdortmund\b|\bbvb\b|多特蒙德|多蒙特/i,
  },
];

const LEAGUE_MATCHERS: ReadonlyArray<{
  photoIds: readonly string[];
  pattern: RegExp;
}> = [
  {
    photoIds: ["european-night-stadium", "allianz-arena", "santiago-bernabeu"],
    pattern: /\bchampions\s*league\b|\bucl\b|\beuropa\s*league\b|歐冠|歐霸/i,
  },
  {
    photoIds: ["santiago-bernabeu", "camp-nou"],
    pattern: /\bla\s*liga\b|西甲|馬德里競技|馬競|皇家社會/i,
  },
  {
    photoIds: ["san-siro"],
    pattern: /\bserie\s*a\b|義甲|尤文圖斯|拿坡里|羅馬/i,
  },
  {
    photoIds: ["allianz-arena", "european-night-stadium"],
    pattern: /\bbundesliga\b|德甲|勒沃庫森/i,
  },
  {
    photoIds: [
      "emirates-stadium",
      "old-trafford",
      "anfield-stadium",
      "stamford-bridge",
      "etihad-stadium",
      "football-pitch-match",
    ],
    pattern: /\bpremier\s*league\b|\bepl\b|英超|熱刺|托特納姆|紐卡索|阿斯頓維拉/i,
  },
];

const GENERAL_POOL_BY_CATEGORY: Record<
  ArticlePhotoInput["category"],
  readonly string[]
> = {
  transfer: [
    "football-press-transfer",
    "european-night-stadium",
    "football-pitch-match",
  ],
  personnel: [
    "football-press-transfer",
    "football-pitch-match",
    "european-night-stadium",
  ],
  major_news: [
    "football-pitch-match",
    "european-night-stadium",
    "football-press-transfer",
  ],
};

function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickFromPool(
  poolIds: readonly string[],
  seed: string,
  avoidPhotoId?: string,
): NewsPhotoEntry {
  const candidates = poolIds
    .map((id) => PHOTO_BY_ID.get(id))
    .filter((entry): entry is NewsPhotoEntry => Boolean(entry));
  if (candidates.length === 0) {
    return NEWS_PHOTO_CATALOG[NEWS_PHOTO_CATALOG.length - 1];
  }
  const idx = stableHash(seed) % candidates.length;
  const primary = candidates[idx];
  if (avoidPhotoId && primary.id === avoidPhotoId && candidates.length > 1) {
    return candidates[(idx + 1) % candidates.length];
  }
  return primary;
}

/**
 * Resolves a 100% local, legally licensed European football photo for an article.
 * Priority:
 * 1. Explicit `involvedClubsZh` / `clubs` array
 * 2. Club keywords in title/summary
 * 3. League/competition match
 * 4. Deterministic category-aware rotation across general football photos
 */
export function resolveArticlePhoto(
  article: ArticlePhotoInput,
  options?: { avoidPhotoId?: string },
): NewsPhotoEntry {
  const clubsText = (article.clubs ?? []).join(" ");
  if (clubsText) {
    for (const matcher of CLUB_MATCHERS) {
      if (matcher.pattern.test(clubsText)) {
        const hit = PHOTO_BY_ID.get(matcher.photoId);
        if (hit) return hit;
      }
    }
  }

  const titleAndSummary = `${article.title} ${article.summary ?? ""}`;
  for (const matcher of CLUB_MATCHERS) {
    if (matcher.pattern.test(titleAndSummary)) {
      const hit = PHOTO_BY_ID.get(matcher.photoId);
      if (hit) return hit;
    }
  }

  const compText = [
    ...(article.competitions ?? []),
    article.title,
    article.summary ?? "",
  ].join(" ");
  for (const matcher of LEAGUE_MATCHERS) {
    if (matcher.pattern.test(compText)) {
      return pickFromPool(
        matcher.photoIds,
        article.id || article.title,
        options?.avoidPhotoId,
      );
    }
  }

  const fallbackPool =
    GENERAL_POOL_BY_CATEGORY[article.category] ??
    GENERAL_POOL_BY_CATEGORY.major_news;
  return pickFromPool(
    fallbackPool,
    article.id || article.title,
    options?.avoidPhotoId,
  );
}

/**
 * Assigns photos for an ordered list of articles so adjacent cards avoid
 * repeating the exact same generic/league fallback photo.
 */
export function assignArticlePhotos<T extends ArticlePhotoInput>(
  articles: readonly T[],
): Map<string, NewsPhotoEntry> {
  const assigned = new Map<string, NewsPhotoEntry>();
  let prevPhotoId: string | undefined;
  for (const article of articles) {
    const photo = resolveArticlePhoto(article, { avoidPhotoId: prevPhotoId });
    assigned.set(article.id, photo);
    prevPhotoId = photo.id;
  }
  return assigned;
}

export function formatPhotoAttributionZh(photo: NewsPhotoEntry): string {
  return `照片來源：${photo.artist}（${photo.licenseName}，Wikimedia Commons）`;
}

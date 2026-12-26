export const TEAM_NAMES_ZH: Readonly<Record<string, string>> = {
  "arsenal": "兵工廠",
  "aston villa": "阿斯頓維拉",
  "barcelona": "巴塞隆納",
  "bayern munich": "拜仁慕尼黑",
  "borussia dortmund": "多特蒙德",
  "chelsea": "切爾西",
  "inter milan": "國際米蘭",
  "juventus": "尤文圖斯",
  "liverpool": "利物浦",
  "manchester city": "曼城",
  "manchester united": "曼聯",
  "milan": "AC米蘭",
  "napoli": "拿坡里",
  "newcastle united": "紐卡索聯",
  "paris saint germain": "巴黎聖日耳曼",
  "real madrid": "皇家馬德里",
  "roma": "羅馬",
  "tottenham hotspur": "托特納姆熱刺",
  "atletico madrid": "馬德里競技",
  "athletic bilbao": "畢爾包競技",
  "real betis": "皇家貝提斯",
  "real sociedad": "皇家社會",
  "villarreal": "比利亞雷阿爾",
  "bayer leverkusen": "勒沃庫森",
  "rb leipzig": "RB萊比錫",
  "eintracht frankfurt": "法蘭克福",
  "marseille": "馬賽",
  "monaco": "摩納哥",
  "lyon": "里昂",
  "lille": "里爾",
  "benfica": "本菲卡",
  "porto": "波爾圖",
  "sporting lisbon": "葡萄牙體育會",
  "ajax": "阿賈克斯",
  "psv": "PSV恩荷芬",
  "feyenoord": "飛燕諾",
};

export type KnownTeamCatalogEntry = {
  canonicalKey: string;
  name: string;
  nameZh: string;
  competitionSlug: string;
  aliases: readonly string[];
};

export const KNOWN_TEAMS: readonly KnownTeamCatalogEntry[] = [
  { canonicalKey: "arsenal", name: "Arsenal", nameZh: "兵工廠", competitionSlug: "premier-league", aliases: ["阿森納", "槍手", "gunners"] },
  { canonicalKey: "manchester city", name: "Manchester City", nameZh: "曼城", competitionSlug: "premier-league", aliases: ["藍月亮", "man city", "mcfc"] },
  { canonicalKey: "liverpool", name: "Liverpool", nameZh: "利物浦", competitionSlug: "premier-league", aliases: ["紅軍", "lfc"] },
  { canonicalKey: "manchester united", name: "Manchester United", nameZh: "曼聯", competitionSlug: "premier-league", aliases: ["紅魔", "man utd", "mufc"] },
  { canonicalKey: "chelsea", name: "Chelsea", nameZh: "切爾西", competitionSlug: "premier-league", aliases: ["藍軍", "車路士"] },
  { canonicalKey: "tottenham hotspur", name: "Tottenham Hotspur", nameZh: "托特納姆熱刺", competitionSlug: "premier-league", aliases: ["熱刺", "spurs"] },
  { canonicalKey: "aston villa", name: "Aston Villa", nameZh: "阿斯頓維拉", competitionSlug: "premier-league", aliases: ["維拉", "villa"] },
  { canonicalKey: "newcastle united", name: "Newcastle United", nameZh: "紐卡索聯", competitionSlug: "premier-league", aliases: ["紐卡索", "喜鵲", "newcastle"] },
  { canonicalKey: "barcelona", name: "FC Barcelona", nameZh: "巴塞隆納", competitionSlug: "laliga", aliases: ["巴薩", "barca", "fcb"] },
  { canonicalKey: "real madrid", name: "Real Madrid", nameZh: "皇家馬德里", competitionSlug: "laliga", aliases: ["皇馬", "銀河戰艦", "rmcf"] },
  { canonicalKey: "atletico madrid", name: "Atlético Madrid", nameZh: "馬德里競技", competitionSlug: "laliga", aliases: ["馬競", "床單軍團", "atleti"] },
  { canonicalKey: "athletic bilbao", name: "Athletic Club", nameZh: "畢爾包競技", competitionSlug: "laliga", aliases: ["畢爾包", "bilbao"] },
  { canonicalKey: "real betis", name: "Real Betis", nameZh: "皇家貝提斯", competitionSlug: "laliga", aliases: ["貝提斯", "betis"] },
  { canonicalKey: "real sociedad", name: "Real Sociedad", nameZh: "皇家社會", competitionSlug: "laliga", aliases: ["皇社", "sociedad"] },
  { canonicalKey: "villarreal", name: "Villarreal", nameZh: "比利亞雷阿爾", competitionSlug: "laliga", aliases: ["比亞雷亞爾", "黃潛"] },
  { canonicalKey: "bayern munich", name: "Bayern Munich", nameZh: "拜仁慕尼黑", competitionSlug: "bundesliga", aliases: ["拜仁", "南大王", "bayern"] },
  { canonicalKey: "borussia dortmund", name: "Borussia Dortmund", nameZh: "多特蒙德", competitionSlug: "bundesliga", aliases: ["多特", "大黃蜂", "bvb"] },
  { canonicalKey: "bayer leverkusen", name: "Bayer Leverkusen", nameZh: "勒沃庫森", competitionSlug: "bundesliga", aliases: ["藥廠", "leverkusen"] },
  { canonicalKey: "rb leipzig", name: "RB Leipzig", nameZh: "RB萊比錫", competitionSlug: "bundesliga", aliases: ["萊比錫", "leipzig"] },
  { canonicalKey: "eintracht frankfurt", name: "Eintracht Frankfurt", nameZh: "法蘭克福", competitionSlug: "bundesliga", aliases: ["frankfurt"] },
  { canonicalKey: "inter milan", name: "Inter Milan", nameZh: "國際米蘭", competitionSlug: "serie-a", aliases: ["國米", "藍黑軍團", "inter"] },
  { canonicalKey: "milan", name: "AC Milan", nameZh: "AC米蘭", competitionSlug: "serie-a", aliases: ["米蘭", "紅黑軍團"] },
  { canonicalKey: "juventus", name: "Juventus", nameZh: "尤文圖斯", competitionSlug: "serie-a", aliases: ["尤文", "老婦人", "juve"] },
  { canonicalKey: "napoli", name: "Napoli", nameZh: "拿坡里", competitionSlug: "serie-a", aliases: ["拿波里", "那不勒斯"] },
  { canonicalKey: "roma", name: "AS Roma", nameZh: "羅馬", competitionSlug: "serie-a", aliases: ["紅狼"] },
  { canonicalKey: "paris saint germain", name: "Paris Saint-Germain", nameZh: "巴黎聖日耳曼", competitionSlug: "ligue-1", aliases: ["大巴黎", "巴黎", "psg"] },
  { canonicalKey: "marseille", name: "Olympique de Marseille", nameZh: "馬賽", competitionSlug: "ligue-1", aliases: ["om"] },
  { canonicalKey: "monaco", name: "AS Monaco", nameZh: "摩納哥", competitionSlug: "ligue-1", aliases: [] },
  { canonicalKey: "lyon", name: "Olympique Lyonnais", nameZh: "里昂", competitionSlug: "ligue-1", aliases: ["ol"] },
  { canonicalKey: "lille", name: "Lille OSC", nameZh: "里爾", competitionSlug: "ligue-1", aliases: ["losc"] },
  { canonicalKey: "benfica", name: "SL Benfica", nameZh: "本菲卡", competitionSlug: "champions-league", aliases: [] },
  { canonicalKey: "porto", name: "FC Porto", nameZh: "波爾圖", competitionSlug: "champions-league", aliases: ["波圖"] },
  { canonicalKey: "sporting lisbon", name: "Sporting CP", nameZh: "葡萄牙體育會", competitionSlug: "champions-league", aliases: ["里斯本競技", "sporting"] },
  { canonicalKey: "ajax", name: "AFC Ajax", nameZh: "阿賈克斯", competitionSlug: "champions-league", aliases: [] },
  { canonicalKey: "psv", name: "PSV Eindhoven", nameZh: "PSV恩荷芬", competitionSlug: "champions-league", aliases: ["恩荷芬"] },
  { canonicalKey: "feyenoord", name: "Feyenoord", nameZh: "飛燕諾", competitionSlug: "champions-league", aliases: [] },
];

export function controlledChineseTeamName(canonicalKey: string) {
  return TEAM_NAMES_ZH[canonicalKey] ?? null;
}


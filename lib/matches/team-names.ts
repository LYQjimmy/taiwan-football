import { canonicalTeamKey } from "./normalize";

/**
 * Full Traditional Chinese (Taiwan usage) dictionary keyed by `canonicalTeamKey`.
 * Covers all 6 core football-data.org competitions (PL, PD, SA, BL1, FL1, CL)
 * across the 2025/26 and 2026/27 seasons including promoted/relegated clubs
 * and frequent non-Big-5 Champions League participants.
 */
export const TEAM_NAMES_ZH: Readonly<Record<string, string>> = {
  // ===== Premier League (England) + recent promoted/relegated =====
  "arsenal": "兵工廠",
  "aston villa": "阿斯頓維拉",
  "birmingham city": "伯明罕城",
  "blackburn rovers": "布萊克本流浪者",
  "bournemouth": "伯恩茅斯",
  "brentford": "布倫特福德",
  "brighton": "布萊頓",
  "bristol city": "布里斯托城",
  "burnley": "伯恩利",
  "cardiff city": "卡地夫城",
  "chelsea": "切爾西",
  "coventry city": "科芬特里",
  "crystal palace": "水晶宮",
  "derby county": "德比郡",
  "everton": "艾佛頓",
  "fulham": "富勒姆",
  "hull city": "赫爾城",
  "ipswich town": "伊普斯維奇",
  "leeds united": "里茲聯",
  "leicester city": "萊斯特城",
  "liverpool": "利物浦",
  "luton town": "盧頓",
  "manchester city": "曼城",
  "manchester united": "曼聯",
  "middlesbrough": "米德斯堡",
  "millwall": "米爾沃",
  "newcastle united": "紐卡索聯",
  "norwich city": "諾里奇城",
  "nottingham forest": "諾丁漢森林",
  "queens park rangers": "女王公園巡遊者",
  "sheffield united": "雪菲爾聯",
  "sheffield wednesday": "雪菲爾星期三",
  "southampton": "南安普頓",
  "stoke city": "斯托克城",
  "sunderland": "桑德蘭",
  "swansea city": "斯旺西",
  "tottenham hotspur": "托特納姆熱刺",
  "watford": "沃特福德",
  "west bromwich albion": "西布朗",
  "west ham united": "西漢姆聯",
  "wolves": "狼隊",

  // ===== LaLiga (Spain) + recent promoted/relegated =====
  "alaves": "阿拉維斯",
  "almeria": "阿爾梅里亞",
  "athletic bilbao": "畢爾包競技",
  "atletico madrid": "馬德里競技",
  "barcelona": "巴塞隆納",
  "burgos": "布爾戈斯",
  "cadiz": "加的斯",
  "celta vigo": "塞爾塔維戈",
  "deportivo la coruna": "拉科魯尼亞",
  "eibar": "埃瓦爾",
  "elche": "埃爾切",
  "espanyol": "西班牙人",
  "getafe": "赫塔菲",
  "girona": "吉羅納",
  "granada": "格拉納達",
  "las palmas": "拉斯帕馬斯",
  "leganes": "萊加內斯",
  "levante": "萊萬特",
  "malaga": "馬拉加",
  "mallorca": "馬略卡",
  "osasuna": "奧薩蘇納",
  "oviedo": "奧維耶多",
  "racing santander": "桑坦德競技",
  "rayo vallecano": "巴列卡諾",
  "real betis": "皇家貝提斯",
  "real madrid": "皇家馬德里",
  "real sociedad": "皇家社會",
  "real zaragoza": "薩拉戈薩",
  "sevilla": "塞維利亞",
  "sporting gijon": "希洪競技",
  "valencia": "瓦倫西亞",
  "valladolid": "巴拉多利德",
  "villarreal": "比利亞雷阿爾",

  // ===== Serie A (Italy) + recent promoted/relegated =====
  "atalanta": "亞特蘭大",
  "bologna": "波隆那",
  "cagliari": "卡利亞里",
  "como": "科莫",
  "cremonese": "克雷莫納",
  "empoli": "恩波利",
  "fiorentina": "佛倫提那",
  "frosinone": "弗洛西諾內",
  "genoa": "熱那亞",
  "inter milan": "國際米蘭",
  "juventus": "尤文圖斯",
  "lazio": "拉齊奧",
  "lecce": "萊切",
  "milan": "AC米蘭",
  "monza": "蒙扎",
  "napoli": "拿坡里",
  "palermo": "巴勒莫",
  "parma": "帕爾馬",
  "pisa": "比薩",
  "roma": "羅馬",
  "salernitana": "薩勒尼塔納",
  "sampdoria": "桑普多利亞",
  "sassuolo": "薩斯索羅",
  "spezia": "斯佩齊亞",
  "torino": "杜林",
  "udinese": "烏迪內斯",
  "venezia": "威尼斯",
  "verona": "維羅納",

  // ===== Bundesliga (Germany) + recent promoted/relegated =====
  "augsburg": "奧格斯堡",
  "bayer leverkusen": "勒沃庫森",
  "bayern munich": "拜仁慕尼黑",
  "bochum": "波鴻",
  "borussia dortmund": "多特蒙德",
  "darmstadt": "達姆施塔特",
  "eintracht frankfurt": "法蘭克福",
  "elversberg": "艾費斯堡",
  "fortuna dusseldorf": "杜塞道夫",
  "freiburg": "佛萊堡",
  "hamburger sv": "漢堡",
  "hannover": "漢諾威96",
  "heidenheim": "海登海姆",
  "hertha berlin": "柏林赫塔",
  "hoffenheim": "霍芬海姆",
  "holstein kiel": "霍爾斯坦基爾",
  "karlsruher": "卡爾斯魯厄",
  "koln": "科隆",
  "mainz": "美因茨",
  "monchengladbach": "門興格拉德巴赫",
  "paderborn": "帕德博恩",
  "rb leipzig": "RB萊比錫",
  "schalke": "沙爾克04",
  "st pauli": "聖保利",
  "stuttgart": "斯圖加特",
  "union berlin": "柏林聯",
  "werder bremen": "文達不來梅",
  "wolfsburg": "狼堡",

  // ===== Ligue 1 (France) + recent promoted/relegated =====
  "angers": "昂熱",
  "auxerre": "歐塞爾",
  "bordeaux": "波爾多",
  "brest": "布雷斯特",
  "clermont foot": "克萊蒙",
  "grenoble": "格勒諾布爾",
  "le havre": "勒阿弗爾",
  "le mans": "勒芒",
  "lens": "朗斯",
  "lille": "里爾",
  "lorient": "洛里昂",
  "lyon": "里昂",
  "marseille": "馬賽",
  "metz": "梅斯",
  "monaco": "摩納哥",
  "montpellier": "蒙彼利埃",
  "nantes": "南特",
  "nice": "尼斯",
  "paris fc": "巴黎FC",
  "paris saint germain": "巴黎聖日耳曼",
  "reims": "蘭斯",
  "rennes": "雷恩",
  "saint etienne": "聖艾蒂安",
  "strasbourg": "史特拉斯堡",
  "toulouse": "土魯斯",
  "troyes": "特魯瓦",

  // ===== Champions League common non-Big-5 clubs =====
  // Portugal
  "benfica": "本菲卡",
  "braga": "布拉加",
  "porto": "波爾圖",
  "sporting lisbon": "葡萄牙體育會",
  "vitoria guimaraes": "吉馬良斯",
  // Netherlands
  "ajax": "阿賈克斯",
  "az alkmaar": "阿爾克馬爾",
  "feyenoord": "飛燕諾",
  "psv": "PSV恩荷芬",
  "twente": "特溫特",
  // Belgium
  "anderlecht": "安德萊赫特",
  "antwerp": "安特衛普",
  "club brugge": "布魯日",
  "genk": "亨克",
  "union saint gilloise": "聖基萊斯聯",
  // Scotland
  "celtic": "賽爾提克",
  "rangers": "格拉斯哥流浪者",
  // Austria
  "lask": "林茨",
  "rapid vienna": "維也納迅速",
  "salzburg": "薩爾斯堡紅牛",
  "sturm graz": "格拉茲風暴",
  // Switzerland
  "basel": "巴塞爾",
  "young boys": "伯爾尼年輕人",
  "zurich": "蘇黎世",
  // Turkey
  "basaksehir": "伊斯坦堡巴薩克賽爾",
  "besiktas": "貝西克塔斯",
  "fenerbahce": "費內巴切",
  "galatasaray": "加拉塔薩雷",
  "trabzonspor": "特拉布宗體育",
  // Czechia
  "slavia prague": "布拉格斯拉維亞",
  "sparta prague": "布拉格斯巴達",
  "viktoria plzen": "比爾森勝利",
  // Croatia
  "dinamo zagreb": "札格瑞布迪納摩",
  "hajduk split": "史普利特海杜克",
  // Greece
  "aek athens": "AEK雅典",
  "olympiacos": "奧林匹亞科斯",
  "panathinaikos": "帕納辛奈科斯",
  "paok": "PAOK",
  // Norway / Denmark / Sweden
  "bodo glimt": "博德閃耀",
  "brondby": "布隆德比",
  "copenhagen": "哥本哈根",
  "malmo ff": "馬爾默",
  "midtjylland": "米德蘭",
  "molde": "莫爾德",
  "rosenborg": "羅森堡",
  "viking": "維京",
  // Serbia / Ukraine / Poland / Slovakia / Hungary / Others
  "apoel nicosia": "阿波爾",
  "cfr cluj": "克盧日",
  "dynamo kyiv": "基輔迪納摩",
  "fcsb": "布加勒斯特星隊",
  "ferencvaros": "費倫茨瓦羅斯",
  "kairat": "阿拉木圖凱拉特",
  "lech poznan": "波茲南萊赫",
  "legia warsaw": "華沙萊吉亞",
  "ludogorets": "盧多戈雷茨",
  "maccabi haifa": "海法馬卡比",
  "maccabi tel aviv": "特拉維夫馬卡比",
  "pafos": "帕福斯",
  "partizan": "貝爾格勒游擊",
  "qarabag": "卡拉巴克",
  "red star belgrade": "貝爾格勒紅星",
  "sabah": "薩巴赫",
  "shakhtar donetsk": "頓內茨克礦工",
  "sheriff tiraspol": "謝里夫",
  "slovan bratislava": "布拉提斯拉瓦斯拉夫人",
};

export type KnownTeamCatalogEntry = {
  canonicalKey: string;
  name: string;
  nameZh: string;
  competitionSlug: string;
  tla?: string;
  aliases: readonly string[];
};

export const KNOWN_TEAMS: readonly KnownTeamCatalogEntry[] = [
  // Premier League
  { canonicalKey: "arsenal", name: "Arsenal", nameZh: "兵工廠", competitionSlug: "premier-league", tla: "ARS", aliases: ["阿森納", "槍手", "gunners"] },
  { canonicalKey: "aston villa", name: "Aston Villa", nameZh: "阿斯頓維拉", competitionSlug: "premier-league", tla: "AVL", aliases: ["維拉", "villa"] },
  { canonicalKey: "bournemouth", name: "AFC Bournemouth", nameZh: "伯恩茅斯", competitionSlug: "premier-league", tla: "BOU", aliases: ["櫻桃"] },
  { canonicalKey: "brentford", name: "Brentford", nameZh: "布倫特福德", competitionSlug: "premier-league", tla: "BRE", aliases: ["小蜜蜂"] },
  { canonicalKey: "brighton", name: "Brighton & Hove Albion", nameZh: "布萊頓", competitionSlug: "premier-league", tla: "BHA", aliases: ["海鷗", "布萊頓霍夫", "seagulls"] },
  { canonicalKey: "burnley", name: "Burnley", nameZh: "伯恩利", competitionSlug: "premier-league", tla: "BUR", aliases: ["紅酒軍團"] },
  { canonicalKey: "chelsea", name: "Chelsea", nameZh: "切爾西", competitionSlug: "premier-league", tla: "CHE", aliases: ["藍軍", "車路士"] },
  { canonicalKey: "coventry city", name: "Coventry City", nameZh: "科芬特里", competitionSlug: "premier-league", tla: "COV", aliases: ["考文垂", "天藍"] },
  { canonicalKey: "crystal palace", name: "Crystal Palace", nameZh: "水晶宮", competitionSlug: "premier-league", tla: "CRY", aliases: ["老鷹", "palace"] },
  { canonicalKey: "everton", name: "Everton", nameZh: "艾佛頓", competitionSlug: "premier-league", tla: "EVE", aliases: ["埃弗頓", "太妃糖"] },
  { canonicalKey: "fulham", name: "Fulham", nameZh: "富勒姆", competitionSlug: "premier-league", tla: "FUL", aliases: ["農場主"] },
  { canonicalKey: "hull city", name: "Hull City", nameZh: "赫爾城", competitionSlug: "premier-league", tla: "HUL", aliases: ["老虎", "荷城"] },
  { canonicalKey: "ipswich town", name: "Ipswich Town", nameZh: "伊普斯維奇", competitionSlug: "premier-league", tla: "IPS", aliases: ["拖拉機男孩"] },
  { canonicalKey: "leeds united", name: "Leeds United", nameZh: "里茲聯", competitionSlug: "premier-league", tla: "LEE", aliases: ["利茲聯", "利茲", "白玫瑰"] },
  { canonicalKey: "leicester city", name: "Leicester City", nameZh: "萊斯特城", competitionSlug: "premier-league", tla: "LEI", aliases: ["狐狸城", "藍狐"] },
  { canonicalKey: "liverpool", name: "Liverpool", nameZh: "利物浦", competitionSlug: "premier-league", tla: "LIV", aliases: ["紅軍", "lfc"] },
  { canonicalKey: "luton town", name: "Luton Town", nameZh: "盧頓", competitionSlug: "premier-league", tla: "LUT", aliases: ["帽匠"] },
  { canonicalKey: "manchester city", name: "Manchester City", nameZh: "曼城", competitionSlug: "premier-league", tla: "MCI", aliases: ["藍月亮", "man city", "mcfc"] },
  { canonicalKey: "manchester united", name: "Manchester United", nameZh: "曼聯", competitionSlug: "premier-league", tla: "MUN", aliases: ["紅魔", "man utd", "mufc"] },
  { canonicalKey: "middlesbrough", name: "Middlesbrough", nameZh: "米德斯堡", competitionSlug: "premier-league", tla: "MID", aliases: ["米堡", "boro"] },
  { canonicalKey: "newcastle united", name: "Newcastle United", nameZh: "紐卡索聯", competitionSlug: "premier-league", tla: "NEW", aliases: ["紐卡索", "喜鵲", "newcastle"] },
  { canonicalKey: "nottingham forest", name: "Nottingham Forest", nameZh: "諾丁漢森林", competitionSlug: "premier-league", tla: "NFO", aliases: ["森林", "forest"] },
  { canonicalKey: "sheffield united", name: "Sheffield United", nameZh: "雪菲爾聯", competitionSlug: "premier-league", tla: "SHU", aliases: ["謝菲聯", "刀鋒"] },
  { canonicalKey: "southampton", name: "Southampton", nameZh: "南安普頓", competitionSlug: "premier-league", tla: "SOU", aliases: ["聖徒"] },
  { canonicalKey: "sunderland", name: "Sunderland", nameZh: "桑德蘭", competitionSlug: "premier-league", tla: "SUN", aliases: ["黑貓"] },
  { canonicalKey: "tottenham hotspur", name: "Tottenham Hotspur", nameZh: "托特納姆熱刺", competitionSlug: "premier-league", tla: "TOT", aliases: ["熱刺", "spurs"] },
  { canonicalKey: "west ham united", name: "West Ham United", nameZh: "西漢姆聯", competitionSlug: "premier-league", tla: "WHU", aliases: ["鐵鎚幫", "西漢姆", "hammers"] },
  { canonicalKey: "wolves", name: "Wolverhampton Wanderers", nameZh: "狼隊", competitionSlug: "premier-league", tla: "WOL", aliases: ["wolverhampton"] },

  // LaLiga
  { canonicalKey: "alaves", name: "Deportivo Alavés", nameZh: "阿拉維斯", competitionSlug: "laliga", tla: "ALA", aliases: [] },
  { canonicalKey: "athletic bilbao", name: "Athletic Club", nameZh: "畢爾包競技", competitionSlug: "laliga", tla: "ATH", aliases: ["畢爾包", "bilbao"] },
  { canonicalKey: "atletico madrid", name: "Atlético Madrid", nameZh: "馬德里競技", competitionSlug: "laliga", tla: "ATM", aliases: ["馬競", "床單軍團", "atleti"] },
  { canonicalKey: "barcelona", name: "FC Barcelona", nameZh: "巴塞隆納", competitionSlug: "laliga", tla: "BAR", aliases: ["巴薩", "barca"] },
  { canonicalKey: "celta vigo", name: "RC Celta de Vigo", nameZh: "塞爾塔維戈", competitionSlug: "laliga", tla: "CEL", aliases: ["塞爾塔"] },
  { canonicalKey: "deportivo la coruna", name: "Deportivo de La Coruña", nameZh: "拉科魯尼亞", competitionSlug: "laliga", tla: "DEP", aliases: ["拉科", "deportivo"] },
  { canonicalKey: "elche", name: "Elche CF", nameZh: "埃爾切", competitionSlug: "laliga", tla: "ELC", aliases: [] },
  { canonicalKey: "espanyol", name: "RCD Espanyol", nameZh: "西班牙人", competitionSlug: "laliga", tla: "ESP", aliases: ["鸚鵡"] },
  { canonicalKey: "getafe", name: "Getafe CF", nameZh: "赫塔菲", competitionSlug: "laliga", tla: "GET", aliases: [] },
  { canonicalKey: "girona", name: "Girona FC", nameZh: "吉羅納", competitionSlug: "laliga", tla: "GIR", aliases: ["赫羅納"] },
  { canonicalKey: "las palmas", name: "UD Las Palmas", nameZh: "拉斯帕馬斯", competitionSlug: "laliga", tla: "LPA", aliases: [] },
  { canonicalKey: "leganes", name: "CD Leganés", nameZh: "萊加內斯", competitionSlug: "laliga", tla: "LEG", aliases: [] },
  { canonicalKey: "levante", name: "Levante UD", nameZh: "萊萬特", competitionSlug: "laliga", tla: "LEV", aliases: ["萊萬特", "levante"] },
  { canonicalKey: "malaga", name: "Málaga CF", nameZh: "馬拉加", competitionSlug: "laliga", tla: "MAL", aliases: ["馬拉加", "malaga"] },
  { canonicalKey: "mallorca", name: "RCD Mallorca", nameZh: "馬略卡", competitionSlug: "laliga", tla: "MLL", aliases: ["馬約卡"] },
  { canonicalKey: "osasuna", name: "CA Osasuna", nameZh: "奧薩蘇納", competitionSlug: "laliga", tla: "OSA", aliases: [] },
  { canonicalKey: "oviedo", name: "Real Oviedo", nameZh: "奧維耶多", competitionSlug: "laliga", tla: "OVI", aliases: [] },
  { canonicalKey: "racing santander", name: "Real Racing Club de Santander", nameZh: "桑坦德競技", competitionSlug: "laliga", tla: "RAC", aliases: ["桑坦德", "桑坦德競技", "racing santander"] },
  { canonicalKey: "rayo vallecano", name: "Rayo Vallecano", nameZh: "巴列卡諾", competitionSlug: "laliga", tla: "RAY", aliases: ["閃電"] },
  { canonicalKey: "real betis", name: "Real Betis", nameZh: "皇家貝提斯", competitionSlug: "laliga", tla: "BET", aliases: ["貝提斯", "betis"] },
  { canonicalKey: "real madrid", name: "Real Madrid", nameZh: "皇家馬德里", competitionSlug: "laliga", tla: "RMA", aliases: ["皇馬", "銀河戰艦", "rmcf"] },
  { canonicalKey: "real sociedad", name: "Real Sociedad", nameZh: "皇家社會", competitionSlug: "laliga", tla: "RSO", aliases: ["皇社", "sociedad"] },
  { canonicalKey: "sevilla", name: "Sevilla FC", nameZh: "塞維利亞", competitionSlug: "laliga", tla: "SEV", aliases: ["塞維亞"] },
  { canonicalKey: "valencia", name: "Valencia CF", nameZh: "瓦倫西亞", competitionSlug: "laliga", tla: "VAL", aliases: ["蝙蝠軍團"] },
  { canonicalKey: "valladolid", name: "Real Valladolid", nameZh: "巴拉多利德", competitionSlug: "laliga", tla: "VLL", aliases: [] },
  { canonicalKey: "villarreal", name: "Villarreal", nameZh: "比利亞雷阿爾", competitionSlug: "laliga", tla: "VIL", aliases: ["比亞雷亞爾", "黃潛"] },

  // Bundesliga
  { canonicalKey: "augsburg", name: "FC Augsburg", nameZh: "奧格斯堡", competitionSlug: "bundesliga", tla: "FCA", aliases: [] },
  { canonicalKey: "bayer leverkusen", name: "Bayer Leverkusen", nameZh: "勒沃庫森", competitionSlug: "bundesliga", tla: "B04", aliases: ["藥廠", "leverkusen"] },
  { canonicalKey: "bayern munich", name: "Bayern Munich", nameZh: "拜仁慕尼黑", competitionSlug: "bundesliga", tla: "BAY", aliases: ["拜仁", "南大王", "bayern", "munchen"] },
  { canonicalKey: "bochum", name: "VfL Bochum", nameZh: "波鴻", competitionSlug: "bundesliga", tla: "BOC", aliases: [] },
  { canonicalKey: "borussia dortmund", name: "Borussia Dortmund", nameZh: "多特蒙德", competitionSlug: "bundesliga", tla: "BVB", aliases: ["多特", "大黃蜂", "dortmund"] },
  { canonicalKey: "eintracht frankfurt", name: "Eintracht Frankfurt", nameZh: "法蘭克福", competitionSlug: "bundesliga", tla: "SGE", aliases: ["frankfurt"] },
  { canonicalKey: "elversberg", name: "SV 07 Elversberg", nameZh: "艾費斯堡", competitionSlug: "bundesliga", tla: "ELV", aliases: ["艾費斯堡", "埃爾弗斯貝格", "elversberg"] },
  { canonicalKey: "freiburg", name: "SC Freiburg", nameZh: "佛萊堡", competitionSlug: "bundesliga", tla: "SCF", aliases: ["弗賴堡"] },
  { canonicalKey: "hamburger sv", name: "Hamburger SV", nameZh: "漢堡", competitionSlug: "bundesliga", tla: "HSV", aliases: [] },
  { canonicalKey: "heidenheim", name: "1. FC Heidenheim", nameZh: "海登海姆", competitionSlug: "bundesliga", tla: "HDH", aliases: [] },
  { canonicalKey: "hoffenheim", name: "TSG 1899 Hoffenheim", nameZh: "霍芬海姆", competitionSlug: "bundesliga", tla: "TSG", aliases: [] },
  { canonicalKey: "holstein kiel", name: "Holstein Kiel", nameZh: "霍爾斯坦基爾", competitionSlug: "bundesliga", tla: "KIE", aliases: ["基爾"] },
  { canonicalKey: "koln", name: "1. FC Köln", nameZh: "科隆", competitionSlug: "bundesliga", tla: "KOE", aliases: ["cologne"] },
  { canonicalKey: "mainz", name: "1. FSV Mainz 05", nameZh: "美因茨", competitionSlug: "bundesliga", tla: "M05", aliases: [] },
  { canonicalKey: "monchengladbach", name: "Borussia Mönchengladbach", nameZh: "門興格拉德巴赫", competitionSlug: "bundesliga", tla: "BMG", aliases: ["門興"] },
  { canonicalKey: "rb leipzig", name: "RB Leipzig", nameZh: "RB萊比錫", competitionSlug: "bundesliga", tla: "RBL", aliases: ["萊比錫", "leipzig"] },
  { canonicalKey: "st pauli", name: "FC St. Pauli", nameZh: "聖保利", competitionSlug: "bundesliga", tla: "STP", aliases: [] },
  { canonicalKey: "stuttgart", name: "VfB Stuttgart", nameZh: "斯圖加特", competitionSlug: "bundesliga", tla: "VFB", aliases: [] },
  { canonicalKey: "union berlin", name: "1. FC Union Berlin", nameZh: "柏林聯", competitionSlug: "bundesliga", tla: "FCU", aliases: [] },
  { canonicalKey: "werder bremen", name: "SV Werder Bremen", nameZh: "文達不來梅", competitionSlug: "bundesliga", tla: "SVW", aliases: ["不來梅", "bremen"] },
  { canonicalKey: "wolfsburg", name: "VfL Wolfsburg", nameZh: "狼堡", competitionSlug: "bundesliga", tla: "WOB", aliases: ["沃爾夫斯堡"] },

  // Serie A
  { canonicalKey: "atalanta", name: "Atalanta BC", nameZh: "亞特蘭大", competitionSlug: "serie-a", tla: "ATA", aliases: ["真藍黑", "女神"] },
  { canonicalKey: "bologna", name: "Bologna FC 1909", nameZh: "波隆那", competitionSlug: "serie-a", tla: "BOL", aliases: ["波隆納", "博洛尼亞", "bologna"] },
  { canonicalKey: "cagliari", name: "Cagliari Calcio", nameZh: "卡利亞里", competitionSlug: "serie-a", tla: "CAG", aliases: [] },
  { canonicalKey: "como", name: "Como 1907", nameZh: "科莫", competitionSlug: "serie-a", tla: "COM", aliases: [] },
  { canonicalKey: "cremonese", name: "US Cremonese", nameZh: "克雷莫納", competitionSlug: "serie-a", tla: "CRE", aliases: [] },
  { canonicalKey: "empoli", name: "Empoli FC", nameZh: "恩波利", competitionSlug: "serie-a", tla: "EMP", aliases: [] },
  { canonicalKey: "fiorentina", name: "ACF Fiorentina", nameZh: "佛倫提那", competitionSlug: "serie-a", tla: "FIO", aliases: ["紫百合", "佛羅倫薩"] },
  { canonicalKey: "genoa", name: "Genoa CFC", nameZh: "熱那亞", competitionSlug: "serie-a", tla: "GEN", aliases: [] },
  { canonicalKey: "inter milan", name: "Inter Milan", nameZh: "國際米蘭", competitionSlug: "serie-a", tla: "INT", aliases: ["國米", "藍黑軍團", "inter"] },
  { canonicalKey: "juventus", name: "Juventus", nameZh: "尤文圖斯", competitionSlug: "serie-a", tla: "JUV", aliases: ["尤文", "老婦人", "juve"] },
  { canonicalKey: "lazio", name: "SS Lazio", nameZh: "拉齊奧", competitionSlug: "serie-a", tla: "LAZ", aliases: ["藍鷹"] },
  { canonicalKey: "lecce", name: "US Lecce", nameZh: "萊切", competitionSlug: "serie-a", tla: "LEC", aliases: [] },
  { canonicalKey: "milan", name: "AC Milan", nameZh: "AC米蘭", competitionSlug: "serie-a", tla: "MIL", aliases: ["米蘭", "紅黑軍團"] },
  { canonicalKey: "monza", name: "AC Monza", nameZh: "蒙扎", competitionSlug: "serie-a", tla: "MON", aliases: [] },
  { canonicalKey: "napoli", name: "Napoli", nameZh: "拿坡里", competitionSlug: "serie-a", tla: "NAP", aliases: ["拿波里", "那不勒斯"] },
  { canonicalKey: "parma", name: "Parma Calcio", nameZh: "帕爾馬", competitionSlug: "serie-a", tla: "PAR", aliases: [] },
  { canonicalKey: "pisa", name: "Pisa SC", nameZh: "比薩", competitionSlug: "serie-a", tla: "PIS", aliases: [] },
  { canonicalKey: "roma", name: "AS Roma", nameZh: "羅馬", competitionSlug: "serie-a", tla: "ROM", aliases: ["紅狼"] },
  { canonicalKey: "sassuolo", name: "US Sassuolo", nameZh: "薩斯索羅", competitionSlug: "serie-a", tla: "SAS", aliases: [] },
  { canonicalKey: "torino", name: "Torino FC", nameZh: "杜林", competitionSlug: "serie-a", tla: "TOR", aliases: ["都靈"] },
  { canonicalKey: "udinese", name: "Udinese Calcio", nameZh: "烏迪內斯", competitionSlug: "serie-a", tla: "UDI", aliases: [] },
  { canonicalKey: "venezia", name: "Venezia FC", nameZh: "威尼斯", competitionSlug: "serie-a", tla: "VEN", aliases: [] },
  { canonicalKey: "verona", name: "Hellas Verona", nameZh: "維羅納", competitionSlug: "serie-a", tla: "VER", aliases: [] },

  // Ligue 1
  { canonicalKey: "angers", name: "Angers SCO", nameZh: "昂熱", competitionSlug: "ligue-1", tla: "ANG", aliases: [] },
  { canonicalKey: "auxerre", name: "AJ Auxerre", nameZh: "歐塞爾", competitionSlug: "ligue-1", tla: "AUX", aliases: [] },
  { canonicalKey: "brest", name: "Stade Brestois 29", nameZh: "布雷斯特", competitionSlug: "ligue-1", tla: "BST", aliases: [] },
  { canonicalKey: "le havre", name: "Le Havre AC", nameZh: "勒阿弗爾", competitionSlug: "ligue-1", tla: "HAC", aliases: [] },
  { canonicalKey: "le mans", name: "Le Mans FC", nameZh: "勒芒", competitionSlug: "ligue-1", tla: "LEM", aliases: ["勒芒", "le mans"] },
  { canonicalKey: "lens", name: "Racing Club de Lens", nameZh: "朗斯", competitionSlug: "ligue-1", tla: "LEN", aliases: ["朗斯", "rc lens", "lens"] },
  { canonicalKey: "lille", name: "Lille OSC", nameZh: "里爾", competitionSlug: "ligue-1", tla: "LIL", aliases: ["losc"] },
  { canonicalKey: "lorient", name: "FC Lorient", nameZh: "洛里昂", competitionSlug: "ligue-1", tla: "LOR", aliases: [] },
  { canonicalKey: "lyon", name: "Olympique Lyonnais", nameZh: "里昂", competitionSlug: "ligue-1", tla: "LYO", aliases: ["lyon"] },
  { canonicalKey: "marseille", name: "Olympique de Marseille", nameZh: "馬賽", competitionSlug: "ligue-1", tla: "MAR", aliases: ["marseille"] },
  { canonicalKey: "metz", name: "FC Metz", nameZh: "梅斯", competitionSlug: "ligue-1", tla: "MET", aliases: [] },
  { canonicalKey: "monaco", name: "AS Monaco", nameZh: "摩納哥", competitionSlug: "ligue-1", tla: "MON", aliases: [] },
  { canonicalKey: "montpellier", name: "Montpellier HSC", nameZh: "蒙彼利埃", competitionSlug: "ligue-1", tla: "MHS", aliases: [] },
  { canonicalKey: "nantes", name: "FC Nantes", nameZh: "南特", competitionSlug: "ligue-1", tla: "NAN", aliases: [] },
  { canonicalKey: "nice", name: "OGC Nice", nameZh: "尼斯", competitionSlug: "ligue-1", tla: "NIC", aliases: [] },
  { canonicalKey: "paris fc", name: "Paris FC", nameZh: "巴黎FC", competitionSlug: "ligue-1", tla: "PFC", aliases: [] },
  { canonicalKey: "paris saint germain", name: "Paris Saint-Germain", nameZh: "巴黎聖日耳曼", competitionSlug: "ligue-1", tla: "PSG", aliases: ["大巴黎", "巴黎", "psg"] },
  { canonicalKey: "reims", name: "Stade de Reims", nameZh: "蘭斯", competitionSlug: "ligue-1", tla: "REI", aliases: [] },
  { canonicalKey: "rennes", name: "Stade Rennais FC 1901", nameZh: "雷恩", competitionSlug: "ligue-1", tla: "REN", aliases: ["雷恩", "rennes", "stade rennais"] },
  { canonicalKey: "saint etienne", name: "AS Saint-Étienne", nameZh: "聖艾蒂安", competitionSlug: "ligue-1", tla: "STE", aliases: [] },
  { canonicalKey: "strasbourg", name: "RC Strasbourg Alsace", nameZh: "史特拉斯堡", competitionSlug: "ligue-1", tla: "STR", aliases: [] },
  { canonicalKey: "toulouse", name: "Toulouse FC", nameZh: "土魯斯", competitionSlug: "ligue-1", tla: "TOU", aliases: [] },
  { canonicalKey: "troyes", name: "ES Troyes AC", nameZh: "特魯瓦", competitionSlug: "ligue-1", tla: "TRO", aliases: ["特魯瓦", "troyes"] },

  // Champions League regulars (non-Big-5)
  { canonicalKey: "aek athens", name: "PAE AEK", nameZh: "AEK雅典", competitionSlug: "champions-league", tla: "AEK", aliases: ["AEK雅典", "雅典AEK", "aek athens"] },
  { canonicalKey: "benfica", name: "SL Benfica", nameZh: "本菲卡", competitionSlug: "champions-league", tla: "BEN", aliases: ["賓菲加"] },
  { canonicalKey: "porto", name: "FC Porto", nameZh: "波爾圖", competitionSlug: "champions-league", tla: "POR", aliases: ["波圖"] },
  { canonicalKey: "sporting lisbon", name: "Sporting CP", nameZh: "葡萄牙體育會", competitionSlug: "champions-league", tla: "SCP", aliases: ["里斯本競技", "sporting"] },
  { canonicalKey: "ajax", name: "AFC Ajax", nameZh: "阿賈克斯", competitionSlug: "champions-league", tla: "AJA", aliases: [] },
  { canonicalKey: "psv", name: "PSV Eindhoven", nameZh: "PSV恩荷芬", competitionSlug: "champions-league", tla: "PSV", aliases: ["恩荷芬"] },
  { canonicalKey: "feyenoord", name: "Feyenoord", nameZh: "飛燕諾", competitionSlug: "champions-league", tla: "FEY", aliases: [] },
  { canonicalKey: "club brugge", name: "Club Brugge KV", nameZh: "布魯日", competitionSlug: "champions-league", tla: "CLU", aliases: ["布魯日", "club brugge"] },
  { canonicalKey: "union saint gilloise", name: "Royale Union Saint-Gilloise", nameZh: "聖基萊斯聯", competitionSlug: "champions-league", tla: "USG", aliases: ["聖吉羅斯"] },
  { canonicalKey: "celtic", name: "Celtic FC", nameZh: "賽爾提克", competitionSlug: "champions-league", tla: "CEL", aliases: ["凱爾特人"] },
  { canonicalKey: "rangers", name: "Rangers FC", nameZh: "格拉斯哥流浪者", competitionSlug: "champions-league", tla: "RAN", aliases: [] },
  { canonicalKey: "salzburg", name: "FC Red Bull Salzburg", nameZh: "薩爾斯堡紅牛", competitionSlug: "champions-league", tla: "SAL", aliases: ["薩爾茨堡"] },
  { canonicalKey: "sturm graz", name: "SK Sturm Graz", nameZh: "格拉茲風暴", competitionSlug: "champions-league", tla: "STG", aliases: [] },
  { canonicalKey: "young boys", name: "BSC Young Boys", nameZh: "伯爾尼年輕人", competitionSlug: "champions-league", tla: "YBO", aliases: ["年輕人"] },
  { canonicalKey: "galatasaray", name: "Galatasaray", nameZh: "加拉塔薩雷", competitionSlug: "champions-league", tla: "GAL", aliases: [] },
  { canonicalKey: "fenerbahce", name: "Fenerbahçe", nameZh: "費內巴切", competitionSlug: "champions-league", tla: "FEN", aliases: [] },
  { canonicalKey: "besiktas", name: "Beşiktaş", nameZh: "貝西克塔斯", competitionSlug: "champions-league", tla: "BJK", aliases: [] },
  { canonicalKey: "sparta prague", name: "AC Sparta Praha", nameZh: "布拉格斯巴達", competitionSlug: "champions-league", tla: "SPA", aliases: [] },
  { canonicalKey: "slavia prague", name: "SK Slavia Praha", nameZh: "布拉格斯拉維亞", competitionSlug: "champions-league", tla: "SLA", aliases: [] },
  { canonicalKey: "dinamo zagreb", name: "GNK Dinamo Zagreb", nameZh: "札格瑞布迪納摩", competitionSlug: "champions-league", tla: "DIN", aliases: [] },
  { canonicalKey: "olympiacos", name: "Olympiacos", nameZh: "奧林匹亞科斯", competitionSlug: "champions-league", tla: "OLY", aliases: [] },
  { canonicalKey: "bodo glimt", name: "FK Bodø/Glimt", nameZh: "博德閃耀", competitionSlug: "champions-league", tla: "BOD", aliases: [] },
  { canonicalKey: "red star belgrade", name: "FK Crvena zvezda", nameZh: "貝爾格勒紅星", competitionSlug: "champions-league", tla: "CRV", aliases: ["紅星"] },
  { canonicalKey: "sabah", name: "Sabah FK", nameZh: "薩巴赫", competitionSlug: "champions-league", tla: "SAB", aliases: ["薩巴赫", "sabah"] },
  { canonicalKey: "shakhtar donetsk", name: "FC Shakhtar Donetsk", nameZh: "頓內茨克礦工", competitionSlug: "champions-league", tla: "SHA", aliases: ["礦工"] },
  { canonicalKey: "copenhagen", name: "FC København", nameZh: "哥本哈根", competitionSlug: "champions-league", tla: "FCK", aliases: [] },
  { canonicalKey: "slovan bratislava", name: "ŠK Slovan Bratislava", nameZh: "布拉提斯拉瓦斯拉夫人", competitionSlug: "champions-league", tla: "SLV", aliases: [] },
  { canonicalKey: "qarabag", name: "Qarabağ FK", nameZh: "卡拉巴克", competitionSlug: "champions-league", tla: "QAR", aliases: [] },
  { canonicalKey: "pafos", name: "Pafos FC", nameZh: "帕福斯", competitionSlug: "champions-league", tla: "PAF", aliases: [] },
  { canonicalKey: "kairat", name: "Kairat Almaty", nameZh: "阿拉木圖凱拉特", competitionSlug: "champions-league", tla: "KAI", aliases: [] },
  { canonicalKey: "viking", name: "Viking FK", nameZh: "維京", competitionSlug: "champions-league", tla: "VIK", aliases: ["維京", "viking"] },
];

const KNOWN_TEAM_BY_TLA = new Map<string, KnownTeamCatalogEntry>();
for (const entry of KNOWN_TEAMS) {
  if (entry.tla) {
    const code = entry.tla.toUpperCase();
    // Keep the first registered entry if two clubs share a 3-letter TLA (e.g. FCB/BRE).
    if (!KNOWN_TEAM_BY_TLA.has(code)) {
      KNOWN_TEAM_BY_TLA.set(code, entry);
    }
  }
}

export function controlledChineseTeamName(canonicalKey: string) {
  return TEAM_NAMES_ZH[canonicalKey] ?? null;
}

/**
 * Resolves a Traditional Chinese team name from an official name, shortName,
 * or 3-letter TLA using accent-folding and club-affix normalization.
 */
export function resolveChineseTeamName(
  name: string,
  shortName?: string | null,
  tla?: string | null,
): string | null {
  const fromName = controlledChineseTeamName(canonicalTeamKey(name));
  if (fromName) return fromName;
  if (shortName) {
    const fromShort = controlledChineseTeamName(canonicalTeamKey(shortName));
    if (fromShort) return fromShort;
  }
  if (tla) {
    const matched = KNOWN_TEAM_BY_TLA.get(tla.trim().toUpperCase());
    if (matched) return matched.nameZh;
  }
  return null;
}

/**
 * Returns the best user-facing team label (Traditional Chinese when known,
 * respecting provider-scoped duplicate keys that carry "#").
 */
export function displayTeamName(team: {
  name: string;
  nameZh?: string | null;
  canonicalKey?: string | null;
}): string {
  if (team.canonicalKey && team.canonicalKey.includes("#")) {
    return team.nameZh ?? team.name;
  }
  return team.nameZh ?? resolveChineseTeamName(team.name) ?? team.name;
}

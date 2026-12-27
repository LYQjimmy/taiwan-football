import { canonicalTeamKey } from "./normalize";
import { KNOWN_TEAMS } from "./team-names";

export type TeamBadgePattern = "solid" | "stripes" | "halves" | "sash" | "hoops";
export type TeamBadgeShape = "shield" | "circle";

export type TeamBadgeVisual = {
  primary: string;
  secondary: string;
  accent?: string;
  text: string;
  /** True when monogram sits across contrasting stripes/halves and benefits from a crisp plate/stroke. */
  needsPlate?: boolean;
  pattern: TeamBadgePattern;
  shape: TeamBadgeShape;
  monogram: string;
};

type PaletteEntry = Omit<TeamBadgeVisual, "monogram"> & { monogram?: string };

const KNOWN_TLA_BY_KEY = new Map<string, string>(
  KNOWN_TEAMS.flatMap((team) => (team.tla ? [[team.canonicalKey, team.tla] as const] : [])),
);

/**
 * Curated geometric kit-color palettes (zero trademarked emblems or external URLs).
 * Designed for legibility on the cream editorial background (#f5f4ef / #fcfbf7).
 */
export const TEAM_BADGE_COLORS: Readonly<Record<string, PaletteEntry>> = {
  // ===== Premier League =====
  "arsenal": { primary: "#C8102E", secondary: "#FFFFFF", accent: "#063672", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "ARS", needsPlate: true },
  "aston villa": { primary: "#670E36", secondary: "#95BFE5", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "AVL", needsPlate: true },
  "bournemouth": { primary: "#B50E12", secondary: "#151515", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "BOU", needsPlate: true },
  "brentford": { primary: "#D20000", secondary: "#FFFFFF", text: "#111111", pattern: "stripes", shape: "circle", monogram: "BRE", needsPlate: true },
  "brighton": { primary: "#0057B8", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "circle", monogram: "BHA", needsPlate: true },
  "burnley": { primary: "#6C1D45", secondary: "#99D6EA", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "BUR" },
  "chelsea": { primary: "#034694", secondary: "#FFFFFF", accent: "#DBA111", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "CHE" },
  "coventry city": { primary: "#69B3E7", secondary: "#0B2D4F", text: "#0B2D4F", pattern: "solid", shape: "shield", monogram: "COV" },
  "crystal palace": { primary: "#1B458F", secondary: "#C4122E", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "CRY", needsPlate: true },
  "everton": { primary: "#003399", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "EVE" },
  "fulham": { primary: "#FFFFFF", secondary: "#171717", accent: "#CC0000", text: "#171717", pattern: "halves", shape: "shield", monogram: "FUL", needsPlate: true },
  "hull city": { primary: "#F5A12D", secondary: "#171717", text: "#171717", pattern: "stripes", shape: "shield", monogram: "HUL", needsPlate: true },
  "ipswich town": { primary: "#0044A9", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "IPS" },
  "leeds united": { primary: "#FFFFFF", secondary: "#1D428A", accent: "#FFCD00", text: "#1D428A", pattern: "sash", shape: "shield", monogram: "LEE", needsPlate: true },
  "leicester city": { primary: "#003090", secondary: "#FDBE11", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "LEI" },
  "liverpool": { primary: "#C8102E", secondary: "#00B2A9", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "LIV" },
  "luton town": { primary: "#F78F1E", secondary: "#002D62", text: "#002D62", pattern: "sash", shape: "circle", monogram: "LUT", needsPlate: true },
  "manchester city": { primary: "#6CABDD", secondary: "#1C2C5B", text: "#1C2C5B", pattern: "solid", shape: "circle", monogram: "MCI" },
  "manchester united": { primary: "#DA291C", secondary: "#FBE122", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "MUN" },
  "middlesbrough": { primary: "#D51C24", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "hoops", shape: "shield", monogram: "MID", needsPlate: true },
  "newcastle united": { primary: "#171717", secondary: "#FFFFFF", accent: "#41B6E6", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "NEW", needsPlate: true },
  "nottingham forest": { primary: "#DD0000", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "NFO" },
  "sheffield united": { primary: "#EE2737", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "SHU", needsPlate: true },
  "southampton": { primary: "#D71920", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "SOU", needsPlate: true },
  "sunderland": { primary: "#EB172B", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "SUN", needsPlate: true },
  "tottenham hotspur": { primary: "#FFFFFF", secondary: "#132257", text: "#132257", pattern: "solid", shape: "shield", monogram: "TOT" },
  "west ham united": { primary: "#7A263A", secondary: "#1BB1E7", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "WHU" },
  "wolves": { primary: "#FDB913", secondary: "#231F20", text: "#231F20", pattern: "solid", shape: "shield", monogram: "WOL" },

  // ===== LaLiga =====
  "alaves": { primary: "#0052A5", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "ALA", needsPlate: true },
  "athletic bilbao": { primary: "#EE2523", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "ATH", needsPlate: true },
  "atletico madrid": { primary: "#CB3524", secondary: "#FFFFFF", accent: "#272E61", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "ATM", needsPlate: true },
  "barcelona": { primary: "#004D98", secondary: "#A50044", accent: "#EDBB00", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "BAR", needsPlate: true },
  "celta vigo": { primary: "#8AC3EE", secondary: "#D4002A", text: "#0F2B46", pattern: "solid", shape: "shield", monogram: "CEL" },
  "elche": { primary: "#FFFFFF", secondary: "#007A33", text: "#007A33", pattern: "hoops", shape: "shield", monogram: "ELC", needsPlate: true },
  "espanyol": { primary: "#007FC8", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "circle", monogram: "ESP", needsPlate: true },
  "getafe": { primary: "#005999", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "GET" },
  "girona": { primary: "#CD2534", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "circle", monogram: "GIR", needsPlate: true },
  "las palmas": { primary: "#FFE400", secondary: "#005CA9", text: "#005CA9", pattern: "solid", shape: "shield", monogram: "LPA" },
  "leganes": { primary: "#0055A4", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "LEG", needsPlate: true },
  "levante": { primary: "#004A94", secondary: "#B22234", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "LEV", needsPlate: true },
  "mallorca": { primary: "#E20613", secondary: "#171717", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "MLL" },
  "osasuna": { primary: "#0A346F", secondary: "#D91A21", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "OSA", needsPlate: true },
  "oviedo": { primary: "#004C99", secondary: "#F2C744", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "OVI" },
  "rayo vallecano": { primary: "#FFFFFF", secondary: "#E53027", text: "#171717", pattern: "sash", shape: "shield", monogram: "RAY", needsPlate: true },
  "real betis": { primary: "#00954C", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "BET", needsPlate: true },
  "real madrid": { primary: "#FFFFFF", secondary: "#C8A44D", accent: "#00529F", text: "#1C2434", pattern: "sash", shape: "circle", monogram: "RMA", needsPlate: true },
  "real sociedad": { primary: "#0067B1", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "circle", monogram: "RSO", needsPlate: true },
  "sevilla": { primary: "#FFFFFF", secondary: "#D40026", text: "#D40026", pattern: "sash", shape: "shield", monogram: "SEV", needsPlate: true },
  "valencia": { primary: "#FFFFFF", secondary: "#171717", accent: "#F57C00", text: "#171717", pattern: "halves", shape: "shield", monogram: "VAL", needsPlate: true },
  "valladolid": { primary: "#5B2C82", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "VLL", needsPlate: true },
  "villarreal": { primary: "#FFE600", secondary: "#005187", text: "#005187", pattern: "solid", shape: "shield", monogram: "VIL" },

  // ===== Serie A =====
  "atalanta": { primary: "#1E71B8", secondary: "#151515", text: "#FFFFFF", pattern: "stripes", shape: "circle", monogram: "ATA", needsPlate: true },
  "bologna": { primary: "#1A2F48", secondary: "#A21C26", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "BOL", needsPlate: true },
  "cagliari": { primary: "#002B5C", secondary: "#A51C30", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "CAG", needsPlate: true },
  "como": { primary: "#0050A0", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "COM" },
  "cremonese": { primary: "#A6192E", secondary: "#6E7781", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "CRE", needsPlate: true },
  "empoli": { primary: "#00579C", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "EMP" },
  "fiorentina": { primary: "#582C83", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "FIO" },
  "genoa": { primary: "#A51C30", secondary: "#002D5B", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "GEN", needsPlate: true },
  "inter milan": { primary: "#010E80", secondary: "#111111", accent: "#D4AF37", text: "#FFFFFF", pattern: "stripes", shape: "circle", monogram: "INT", needsPlate: true },
  "juventus": { primary: "#111111", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "JUV", needsPlate: true },
  "lazio": { primary: "#87D8F7", secondary: "#FFFFFF", text: "#0F2B46", pattern: "solid", shape: "shield", monogram: "LAZ" },
  "lecce": { primary: "#FFD200", secondary: "#D40026", text: "#111111", pattern: "stripes", shape: "shield", monogram: "LEC", needsPlate: true },
  "milan": { primary: "#FB090B", secondary: "#111111", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "MIL", needsPlate: true },
  "monza": { primary: "#D51C24", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "MON" },
  "napoli": { primary: "#12A0D7", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "NAP" },
  "parma": { primary: "#FFFFFF", secondary: "#111111", accent: "#FFCD00", text: "#111111", pattern: "sash", shape: "shield", monogram: "PAR", needsPlate: true },
  "pisa": { primary: "#003399", secondary: "#111111", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "PIS", needsPlate: true },
  "roma": { primary: "#8E1F2F", secondary: "#F0BC42", text: "#F0BC42", pattern: "solid", shape: "shield", monogram: "ROM" },
  "sassuolo": { primary: "#00A752", secondary: "#111111", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "SAS", needsPlate: true },
  "torino": { primary: "#8A1E03", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "TOR" },
  "udinese": { primary: "#111111", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "UDI", needsPlate: true },
  "venezia": { primary: "#151515", secondary: "#F26522", accent: "#007A53", text: "#FFFFFF", pattern: "hoops", shape: "shield", monogram: "VEN", needsPlate: true },
  "verona": { primary: "#003399", secondary: "#FFD200", text: "#FFD200", pattern: "solid", shape: "shield", monogram: "VER" },

  // ===== Bundesliga =====
  "augsburg": { primary: "#BA3733", secondary: "#FFFFFF", accent: "#46714D", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "FCA" },
  "bayer leverkusen": { primary: "#E32221", secondary: "#151515", text: "#FFFFFF", pattern: "sash", shape: "circle", monogram: "B04", needsPlate: true },
  "bayern munich": { primary: "#DC052D", secondary: "#FFFFFF", accent: "#0066B2", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "FCB" },
  "bochum": { primary: "#005CA9", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "BOC" },
  "borussia dortmund": { primary: "#FDE100", secondary: "#111111", text: "#111111", pattern: "solid", shape: "circle", monogram: "BVB" },
  "eintracht frankfurt": { primary: "#111111", secondary: "#E1000F", text: "#FFFFFF", pattern: "stripes", shape: "circle", monogram: "SGE", needsPlate: true },
  "freiburg": { primary: "#111111", secondary: "#D40026", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "SCF", needsPlate: true },
  "hamburger sv": { primary: "#005B9D", secondary: "#111111", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "HSV" },
  "heidenheim": { primary: "#E30613", secondary: "#003B71", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "HDH", needsPlate: true },
  "hoffenheim": { primary: "#1961B5", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "TSG" },
  "holstein kiel": { primary: "#005CA9", secondary: "#FFFFFF", accent: "#E30613", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "KSV" },
  "koln": { primary: "#ED1C24", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "halves", shape: "circle", monogram: "KOE", needsPlate: true },
  "mainz": { primary: "#C3141E", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "M05" },
  "monchengladbach": { primary: "#111111", secondary: "#FFFFFF", accent: "#008E46", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "BMG", needsPlate: true },
  "rb leipzig": { primary: "#FFFFFF", secondary: "#DD0741", accent: "#001F47", text: "#DD0741", pattern: "sash", shape: "circle", monogram: "RBL", needsPlate: true },
  "st pauli": { primary: "#624839", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "STP" },
  "stuttgart": { primary: "#FFFFFF", secondary: "#E32219", text: "#111111", pattern: "hoops", shape: "shield", monogram: "VFB", needsPlate: true },
  "union berlin": { primary: "#D4011D", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "hoops", shape: "shield", monogram: "FCU", needsPlate: true },
  "werder bremen": { primary: "#1D9053", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "SVW" },
  "wolfsburg": { primary: "#65B32E", secondary: "#FFFFFF", text: "#111111", pattern: "solid", shape: "circle", monogram: "WOB" },

  // ===== Ligue 1 =====
  "angers": { primary: "#111111", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "ANG", needsPlate: true },
  "auxerre": { primary: "#FFFFFF", secondary: "#0055A4", text: "#0055A4", pattern: "solid", shape: "shield", monogram: "AUX" },
  "brest": { primary: "#E30613", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "SB2" },
  "le havre": { primary: "#002B5C", secondary: "#84C3EA", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "HAC", needsPlate: true },
  "lens": { primary: "#F5D000", secondary: "#D40026", text: "#111111", pattern: "halves", shape: "shield", monogram: "RCL", needsPlate: true },
  "lille": { primary: "#E01E13", secondary: "#0A2240", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "LIL" },
  "lorient": { primary: "#F36E21", secondary: "#111111", text: "#111111", pattern: "solid", shape: "shield", monogram: "LOR" },
  "lyon": { primary: "#FFFFFF", secondary: "#0E3C8B", accent: "#DA291C", text: "#0E3C8B", pattern: "sash", shape: "shield", monogram: "OL", needsPlate: true },
  "marseille": { primary: "#FFFFFF", secondary: "#2FAEE0", text: "#0C6394", pattern: "solid", shape: "shield", monogram: "OM" },
  "metz": { primary: "#8B1D3B", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "MET" },
  "monaco": { primary: "#E2001A", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "sash", shape: "shield", monogram: "ASM", needsPlate: true },
  "montpellier": { primary: "#0B2E59", secondary: "#EC681C", text: "#FFFFFF", pattern: "halves", shape: "circle", monogram: "MPL", needsPlate: true },
  "nantes": { primary: "#FCE000", secondary: "#008E46", text: "#004D26", pattern: "solid", shape: "shield", monogram: "FCN" },
  "nice": { primary: "#D40026", secondary: "#111111", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "NIC", needsPlate: true },
  "paris fc": { primary: "#0B2D63", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "circle", monogram: "PFC" },
  "paris saint germain": { primary: "#004170", secondary: "#DA291C", accent: "#FFFFFF", text: "#FFFFFF", pattern: "sash", shape: "circle", monogram: "PSG", needsPlate: true },
  "reims": { primary: "#D71920", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "SDR" },
  "rennes": { primary: "#D40026", secondary: "#111111", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "REN", needsPlate: true },
  "saint etienne": { primary: "#00994E", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "STE" },
  "strasbourg": { primary: "#0081C6", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "STR" },
  "toulouse": { primary: "#5B2C82", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "TFC", needsPlate: true },

  // ===== Champions League regulars (non-Big-5) =====
  "ajax": { primary: "#FFFFFF", secondary: "#D2122E", text: "#111111", pattern: "stripes", shape: "circle", monogram: "AJX", needsPlate: true },
  "benfica": { primary: "#E30613", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "SLB" },
  "besiktas": { primary: "#111111", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "BJK", needsPlate: true },
  "bodo glimt": { primary: "#FFE600", secondary: "#111111", text: "#111111", pattern: "solid", shape: "shield", monogram: "BOD" },
  "celtic": { primary: "#018749", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "hoops", shape: "circle", monogram: "CEL", needsPlate: true },
  "club brugge": { primary: "#0055A4", secondary: "#111111", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "CLB", needsPlate: true },
  "copenhagen": { primary: "#FFFFFF", secondary: "#0055A4", text: "#0055A4", pattern: "solid", shape: "circle", monogram: "FCK" },
  "dinamo zagreb": { primary: "#0055A4", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "DZG" },
  "fenerbahce": { primary: "#002B5C", secondary: "#FFE600", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "FEN", needsPlate: true },
  "feyenoord": { primary: "#E30613", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "halves", shape: "circle", monogram: "FEY", needsPlate: true },
  "galatasaray": { primary: "#A32638", secondary: "#FCB514", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "GAL", needsPlate: true },
  "olympiacos": { primary: "#D40026", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "circle", monogram: "OLY", needsPlate: true },
  "porto": { primary: "#003893", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "FCP", needsPlate: true },
  "psv": { primary: "#ED1C24", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "PSV", needsPlate: true },
  "rangers": { primary: "#0044A9", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "RAN" },
  "red star belgrade": { primary: "#D40026", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "CZV", needsPlate: true },
  "salzburg": { primary: "#D40026", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "RBS", needsPlate: true },
  "shakhtar donetsk": { primary: "#F36E21", secondary: "#111111", text: "#FFFFFF", pattern: "stripes", shape: "shield", monogram: "SHK", needsPlate: true },
  "slavia prague": { primary: "#E30613", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "SLA", needsPlate: true },
  "slovan bratislava": { primary: "#0082C8", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "solid", shape: "shield", monogram: "SLV" },
  "sparta prague": { primary: "#8B1D3B", secondary: "#003399", accent: "#FFD200", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "SPA", needsPlate: true },
  "sporting lisbon": { primary: "#008057", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "hoops", shape: "shield", monogram: "SCP", needsPlate: true },
  "sturm graz": { primary: "#111111", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "halves", shape: "shield", monogram: "STU", needsPlate: true },
  "union saint gilloise": { primary: "#FFD200", secondary: "#003893", text: "#003893", pattern: "solid", shape: "shield", monogram: "USG" },
  "young boys": { primary: "#FFD200", secondary: "#111111", text: "#111111", pattern: "halves", shape: "circle", monogram: "YB", needsPlate: true },
};

const FALLBACK_PALETTES: ReadonlyArray<Omit<TeamBadgeVisual, "monogram">> = [
  { primary: "#1F6B4F", secondary: "#DCE9E1", text: "#FFFFFF", pattern: "solid", shape: "shield" },
  { primary: "#1D4E89", secondary: "#84B6E2", text: "#FFFFFF", pattern: "halves", shape: "shield", needsPlate: true },
  { primary: "#7C2D36", secondary: "#F2D5C4", text: "#FFFFFF", pattern: "sash", shape: "circle", needsPlate: true },
  { primary: "#2B3A42", secondary: "#D8E1E6", text: "#FFFFFF", pattern: "stripes", shape: "shield", needsPlate: true },
  { primary: "#B45309", secondary: "#FEF3C7", text: "#FFFFFF", pattern: "solid", shape: "circle" },
  { primary: "#4338CA", secondary: "#E0E7FF", text: "#FFFFFF", pattern: "halves", shape: "circle", needsPlate: true },
  { primary: "#0F766E", secondary: "#CCFBF1", text: "#FFFFFF", pattern: "stripes", shape: "circle", needsPlate: true },
  { primary: "#831843", secondary: "#FBCFE8", text: "#FFFFFF", pattern: "solid", shape: "shield" },
  { primary: "#334155", secondary: "#F59E0B", text: "#FFFFFF", pattern: "sash", shape: "shield", needsPlate: true },
  { primary: "#15803D", secondary: "#FFFFFF", text: "#FFFFFF", pattern: "hoops", shape: "circle", needsPlate: true },
  { primary: "#991B1B", secondary: "#FEE2E2", text: "#FFFFFF", pattern: "solid", shape: "shield" },
  { primary: "#0C4A6E", secondary: "#E0F2FE", text: "#FFFFFF", pattern: "halves", shape: "shield", needsPlate: true },
];

function hashTeamName(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function deriveTeamMonogram(
  name: string,
  nameZh?: string | null,
  canonicalKey?: string,
): string {
  const key = canonicalKey && !canonicalKey.includes("#")
    ? canonicalKey
    : canonicalTeamKey(name);
  const curated = TEAM_BADGE_COLORS[key]?.monogram ?? KNOWN_TLA_BY_KEY.get(key);
  if (curated) return curated;

  const trimmed = name.trim();
  const latinWords = trimmed
    .normalize("NFKD")
    .replace(/(?<=\p{Script=Latin})\p{M}+/gu, "")
    .replace(/[^\p{ASCII}]/gu, " ")
    .replace(/\b(?:fc|afc|cf|sc|sv|ac|as|ssc|rc|rcd|ud|cd|ca|sd|sk|fk|sl|tsg|vfb|vfl|rb|de|la|the|and|of|1)\b/gi, " ")
    .split(/\s+/)
    .map((word) => word.replace(/[^A-Za-z0-9]/g, ""))
    .filter(Boolean);

  if (latinWords.length >= 3) {
    return (latinWords[0][0] + latinWords[1][0] + latinWords[2][0]).toUpperCase();
  }
  if (latinWords.length === 2) {
    return (latinWords[0].slice(0, 2) + latinWords[1][0]).toUpperCase();
  }
  if (latinWords.length === 1 && latinWords[0].length >= 2) {
    return latinWords[0].slice(0, 3).toUpperCase();
  }
  if (nameZh) {
    return Array.from(nameZh.trim()).slice(0, 2).join("");
  }
  return Array.from(trimmed).slice(0, 2).join("").toUpperCase() || "FC";
}

export function resolveTeamBadgeVisual(
  name: string,
  nameZh?: string | null,
  canonicalKey?: string | null,
): TeamBadgeVisual {
  const isScoped = Boolean(canonicalKey && canonicalKey.includes("#"));
  const baseKey = canonicalKey && !isScoped
    ? canonicalKey
    : canonicalTeamKey(name);
  const palette = !isScoped ? TEAM_BADGE_COLORS[baseKey] : undefined;
  const monogram = deriveTeamMonogram(name, nameZh, isScoped ? canonicalKey ?? undefined : baseKey);

  if (palette) {
    return {
      primary: palette.primary,
      secondary: palette.secondary,
      accent: palette.accent,
      text: palette.text,
      needsPlate: palette.needsPlate,
      pattern: palette.pattern,
      shape: palette.shape,
      monogram,
    };
  }

  const fallback = FALLBACK_PALETTES[hashTeamName(canonicalKey ?? baseKey) % FALLBACK_PALETTES.length];
  return {
    ...fallback,
    monogram,
  };
}

export type CompetitionBadgePattern = "solid" | "bottomband" | "sash" | "side";

export type CompetitionBadgeVisual = {
  code: string;
  primary: string;
  accent?: string;
  border: string;
  text: string;
  pattern: CompetitionBadgePattern;
  /** True when the label sits across diagonal geometric bands and needs a solid primary backing plate. */
  needsPlate?: boolean;
};

/**
 * Pure geometric color badges for competitions (zero trademarked emblems or
 * external image URLs, Clause 9.2 compliant). Every `text` / `primary` pair
 * meets WCAG AA (>= 4.5:1) contrast.
 */
export const COMPETITION_BADGE_VISUALS: Readonly<Record<string, CompetitionBadgeVisual>> = {
  // ===== Big Five domestic leagues =====
  "premier-league": {
    code: "EPL",
    primary: "#38003C",
    accent: "#00FF85",
    border: "#00FF85",
    text: "#FFFFFF",
    pattern: "bottomband",
  },
  "laliga": {
    code: "LIGA",
    primary: "#D13830",
    border: "#9E251F",
    text: "#FFFFFF",
    pattern: "solid",
  },
  "bundesliga": {
    code: "BUN",
    primary: "#C8102E",
    border: "#111111",
    text: "#FFFFFF",
    pattern: "solid",
  },
  "serie-a": {
    code: "SER",
    primary: "#00449E",
    accent: "#3BB9F2",
    border: "#002F6C",
    text: "#FFFFFF",
    pattern: "sash",
    needsPlate: true,
  },
  "ligue-1": {
    code: "L1",
    primary: "#0065D1",
    border: "#091C3E",
    text: "#FFFFFF",
    pattern: "solid",
  },

  // ===== UEFA club competitions =====
  "champions-league": {
    code: "UCL",
    primary: "#0A1438",
    border: "#C0C8D4",
    text: "#FFFFFF",
    pattern: "solid",
  },
  "europa-league": {
    code: "UEL",
    primary: "#111111",
    accent: "#FF6B00",
    border: "#FF6B00",
    text: "#FFFFFF",
    pattern: "side",
  },
  "conference-league": {
    code: "UECL",
    primary: "#111111",
    accent: "#00C853",
    border: "#00C853",
    text: "#FFFFFF",
    pattern: "side",
  },

  // ===== National team competitions =====
  "nations-league": {
    code: "UNL",
    primary: "#1A2B4C",
    border: "#C8A44D",
    text: "#FFFFFF",
    pattern: "solid",
  },
  "euro": {
    code: "EURO",
    primary: "#005F73",
    accent: "#0A9396",
    border: "#0A9396",
    text: "#FFFFFF",
    pattern: "bottomband",
  },
  "copa-america": {
    code: "COPA",
    primary: "#0D3B66",
    accent: "#F4D35E",
    border: "#0A2B4A",
    text: "#FFFFFF",
    pattern: "bottomband",
  },
  "asian-cup": {
    code: "AFC",
    primary: "#7F1D2C",
    border: "#D4AF37",
    text: "#FFFFFF",
    pattern: "solid",
  },
  "world-cup-qualifiers": {
    code: "WCQ",
    primary: "#14453D",
    border: "#C8A44D",
    text: "#FFFFFF",
    pattern: "solid",
  },
};

export function getCompetitionBadgeTypography(code: string): {
  fontSize: number;
  letterSpacing: string;
} {
  const len = code.trim().length;
  if (len <= 2) {
    return { fontSize: 18.5, letterSpacing: "0.04em" };
  }
  if (len === 3) {
    return { fontSize: 13.5, letterSpacing: "0.05em" };
  }
  return { fontSize: 10.8, letterSpacing: "0.03em" };
}

export function resolveCompetitionBadgeVisual(
  slug: string,
  fallbackCode?: string | null,
): CompetitionBadgeVisual {
  const curated = COMPETITION_BADGE_VISUALS[slug];
  if (curated) return curated;
  const raw = (fallbackCode ?? slug.replace(/[^a-z0-9]/gi, "").slice(0, 3)).toUpperCase() || "CUP";
  return {
    code: raw.slice(0, 4),
    primary: "#1F4B3C",
    border: "#123026",
    text: "#FFFFFF",
    pattern: "solid",
  };
}

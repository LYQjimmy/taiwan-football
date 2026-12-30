import type { EditorialGuide } from "./editorial/guides";
import {
  resolveTaiwanBroadcast,
  type BroadcastOverrideTable,
} from "./matches/broadcast";
import { COMPETITIONS, type Competition } from "./matches/catalog";
import { KNOWN_TEAMS } from "./matches/team-names";
import { canonicalTeamKey } from "./matches/normalize";
import type { PublicOverviewFixture, PublicTeamSummary } from "./matches/types";
import type { PublicNewsArticle } from "./news/public.server";

export type SearchResultType =
  | "all"
  | "competitions"
  | "teams"
  | "fixtures"
  | "news"
  | "guides";

export type BroadcastPlatformFilter = "all" | "elta" | "mod" | "hami" | "dazn";

export const BROADCAST_FILTER_OPTIONS: ReadonlyArray<{
  id: BroadcastPlatformFilter;
  label: string;
}> = [
  { id: "all", label: "全部平台" },
  { id: "elta", label: "ELTA.tv" },
  { id: "mod", label: "MOD" },
  { id: "hami", label: "Hami Video" },
  { id: "dazn", label: "DAZN" },
];

export function sanitizeBroadcastFilter(
  raw: string | null | undefined,
): BroadcastPlatformFilter {
  if (typeof raw !== "string") return "all";
  const norm = raw.trim().toLowerCase();
  if (!norm || norm === "all") return "all";
  if (norm === "elta" || norm === "elta.tv" || norm === "愛爾達") return "elta";
  if (norm === "mod" || norm === "中華電信 mod") return "mod";
  if (norm === "hami" || norm === "hami video" || norm === "hamivideo") return "hami";
  if (norm === "dazn" || norm === "dazn taiwan") return "dazn";
  return "all";
}

export function isValidBroadcastFilterParam(raw: string): boolean {
  if (!raw) return true;
  const norm = raw.trim().toLowerCase();
  return [
    "all",
    "elta",
    "elta.tv",
    "愛爾達",
    "mod",
    "中華電信 mod",
    "hami",
    "hami video",
    "hamivideo",
    "dazn",
    "dazn taiwan",
  ].includes(norm);
}

export function fixtureMatchesBroadcastPlatform(
  fixture: PublicOverviewFixture,
  platform: BroadcastPlatformFilter,
  overrides?: BroadcastOverrideTable,
): boolean {
  if (platform === "all") return true;
  const resolved = resolveTaiwanBroadcast(
    { competitionSlug: fixture.competition.slug, fixtureId: fixture.id },
    overrides,
  );
  const joined = resolved.platformsZh.join(" ").toLowerCase();
  if (platform === "elta") return joined.includes("elta") || joined.includes("愛爾達");
  if (platform === "mod") return joined.includes("mod");
  if (platform === "hami") return joined.includes("hami");
  if (platform === "dazn") return joined.includes("dazn");
  return true;
}

export function filterFixturesByBroadcastPlatform(
  fixtures: readonly PublicOverviewFixture[],
  platform: BroadcastPlatformFilter,
  overrides?: BroadcastOverrideTable,
): PublicOverviewFixture[] {
  if (platform === "all") return [...fixtures];
  return fixtures.filter((fixture) =>
    fixtureMatchesBroadcastPlatform(fixture, platform, overrides),
  );
}

const COMPETITION_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "premier-league": ["epl", "pl", "england", "英格蘭", "五大聯賽"],
  "laliga": ["la liga", "pd", "spain", "西班牙", "五大聯賽"],
  "bundesliga": ["bl1", "germany", "德國", "五大聯賽"],
  "serie-a": ["sa", "italy", "義大利", "意甲", "五大聯賽"],
  "ligue-1": ["fl1", "france", "法國", "五大聯賽"],
  "champions-league": ["ucl", "cl", "歐戰", "大耳朵盃"],
  "europa-league": ["uel", "歐戰", "歐聯"],
  "conference-league": ["uecl", "歐會", "歐戰"],
  "nations-league": ["unl", "國家隊"],
  "euro": ["歐洲盃", "國家隊"],
  "copa-america": ["美洲杯", "國家隊"],
  "asian-cup": ["亞洲杯", "國家隊"],
  "world-cup-qualifiers": ["wcq", "世預賽", "世界盃", "國家隊"],
};

const KNOWN_TEAM_BY_KEY = new Map(
  KNOWN_TEAMS.map((entry) => [entry.canonicalKey, entry]),
);

export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/(?<=\p{Script=Latin})\p{M}+/gu, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .trim();
}

export function tokenizeSearchQuery(query: string): string[] {
  const normalized = normalizeSearchText(query);
  if (!normalized) return [];
  return normalized.split(" ").filter(Boolean).slice(0, 8);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsSearchTerm(haystack: string, term: string): boolean {
  if (!term) return false;
  if (/^[a-z0-9]{1,3}$/.test(term)) {
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(term)}(?:$|[^a-z0-9])`).test(haystack);
  }
  return haystack.includes(term);
}

/**
 * Expands a single token with known bilingual football equivalents so searching
 * e.g. "皇馬" also matches English-only news mentioning "Real Madrid", and
 * searching "barcelona" also matches Chinese-only text mentioning "巴塞隆納" / "巴薩".
 */
export function expandBilingualToken(token: string): string[] {
  const variants = new Set<string>([token]);

  for (const team of KNOWN_TEAMS) {
    // Only emit canonical names & unambiguous nicknames into the expansion bag.
    // Short 2-3 letter codes (TLAs like ARS, BAR, FCB, BRE, OM) are matched
    // directly against the raw user token so searching "巴薩" never expands
    // to "FCB" (Bayern) and searching "Arsenal" never expands to "ARS".
    const directBag = [
      team.canonicalKey,
      team.name,
      team.nameZh,
      ...(team.tla ? [team.tla] : []),
      ...team.aliases,
    ].map(normalizeSearchText);
    const expansionBag = [
      team.canonicalKey,
      team.name,
      team.nameZh,
      ...team.aliases,
    ]
      .map(normalizeSearchText)
      .filter((entry) => !/^[a-z0-9]{2,3}$/.test(entry));

    const isExact = directBag.some((entry) => entry === token);
    const isSubstring = token.length >= 2 &&
      !(/^[a-z0-9]{2,3}$/.test(token)) &&
      expansionBag.some((entry) => entry.includes(token));
    if (isExact || isSubstring) {
      for (const entry of expansionBag) {
        if (entry) variants.add(entry);
      }
    }
  }

  for (const competition of COMPETITIONS) {
    const aliases = COMPETITION_ALIASES[competition.slug] ?? [];
    const bag = [
      competition.shortName,
      competition.name,
      competition.nameZh,
      competition.slug,
      ...(competition.footballDataCode ? [competition.footballDataCode] : []),
      ...aliases,
    ].map(normalizeSearchText);
    if (bag.some((entry) => entry === token || (token.length >= 2 && !(/^[a-z0-9]{2,3}$/.test(token)) && entry.includes(token)))) {
      for (const entry of bag) {
        if (entry) variants.add(entry);
      }
    }
  }

  return [...variants];
}

function matchesTokens(haystackParts: readonly (string | null | undefined)[], tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  const haystack = haystackParts
    .filter((part): part is string => Boolean(part))
    .map(normalizeSearchText)
    .join(" | ");
  if (!haystack) return false;

  return tokens.every((token) => {
    if (containsSearchTerm(haystack, token)) return true;
    const expanded = expandBilingualToken(token);
    return expanded.some((variant) => variant.length >= 2 && containsSearchTerm(haystack, variant));
  });
}

export function searchCompetitions(query: string): Competition[] {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return [];
  return COMPETITIONS.filter((competition) => {
    const aliases = COMPETITION_ALIASES[competition.slug] ?? [];
    return matchesTokens(
      [
        competition.shortName,
        competition.name,
        competition.nameZh,
        competition.slug,
        competition.footballDataCode,
        ...aliases,
      ],
      tokens,
    );
  });
}

export function searchTeams(
  query: string,
  syncedTeams: readonly PublicTeamSummary[],
): PublicTeamSummary[] {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return [];

  const merged = new Map<string, PublicTeamSummary>();
  for (const team of syncedTeams) {
    merged.set(team.canonicalKey, team);
  }
  for (const catalogTeam of KNOWN_TEAMS) {
    if (!merged.has(catalogTeam.canonicalKey)) {
      merged.set(catalogTeam.canonicalKey, {
        id: null,
        canonicalKey: catalogTeam.canonicalKey,
        name: catalogTeam.name,
        nameZh: catalogTeam.nameZh,
        upcomingCount: 0,
        competitionSlugs: [catalogTeam.competitionSlug],
        source: "catalog",
      });
    }
  }

  const matched: PublicTeamSummary[] = [];
  for (const team of merged.values()) {
    const known = KNOWN_TEAM_BY_KEY.get(team.canonicalKey);
    const hit = matchesTokens(
      [
        team.name,
        team.nameZh,
        team.canonicalKey,
        ...(known ? [known.name, known.nameZh, known.tla, ...known.aliases] : []),
      ],
      tokens,
    );
    if (hit) matched.push(team);
  }

  return matched
    .sort((a, b) => {
      if (a.upcomingCount !== b.upcomingCount) return b.upcomingCount - a.upcomingCount;
      if (a.source !== b.source) return a.source === "database" ? -1 : 1;
      return (a.nameZh ?? a.name).localeCompare(b.nameZh ?? b.name, "zh-Hant-TW");
    })
    .slice(0, 24);
}

export function searchFixtures(
  query: string,
  fixtures: readonly PublicOverviewFixture[],
): PublicOverviewFixture[] {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return [];

  return fixtures
    .filter((fixture) => {
      const homeKey = canonicalTeamKey(fixture.homeTeam.name);
      const awayKey = canonicalTeamKey(fixture.awayTeam.name);
      const homeKnown = KNOWN_TEAM_BY_KEY.get(homeKey);
      const awayKnown = KNOWN_TEAM_BY_KEY.get(awayKey);
      const compAliases = COMPETITION_ALIASES[fixture.competition.slug] ?? [];
      return matchesTokens(
        [
          fixture.homeTeam.name,
          fixture.homeTeam.nameZh,
          ...(homeKnown ? [homeKnown.nameZh, homeKnown.tla, ...homeKnown.aliases] : []),
          fixture.awayTeam.name,
          fixture.awayTeam.nameZh,
          ...(awayKnown ? [awayKnown.nameZh, awayKnown.tla, ...awayKnown.aliases] : []),
          fixture.competition.shortName,
          fixture.competition.name,
          fixture.competition.nameZh,
          fixture.competition.slug,
          ...compAliases,
          fixture.round,
        ],
        tokens,
      );
    })
    .slice(0, 30);
}

export function searchNewsArticles(
  query: string,
  articles: readonly PublicNewsArticle[],
): PublicNewsArticle[] {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return [];

  return articles.filter((article) =>
    matchesTokens(
      [
        article.title,
        article.summary,
        ...article.clubs,
        ...article.players,
        ...article.competitions,
        article.transfer?.from_club,
        article.transfer?.to_club,
      ],
      tokens,
    ),
  );
}

export function searchEditorialGuides(
  query: string,
  guides: readonly EditorialGuide[],
): EditorialGuide[] {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return [];

  return guides.filter((guide) => {
    if (guide.status !== "published") return false;
    return matchesTokens(
      [
        guide.title,
        guide.subtitle,
        guide.summary,
        guide.slug,
        ...guide.tags,
        ...guide.keyTakeaways,
        ...guide.competitionSlugs,
        ...guide.teamKeys,
        guide.markdownBody,
      ],
      tokens,
    );
  });
}

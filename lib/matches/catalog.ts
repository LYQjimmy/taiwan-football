export type CompetitionCategory =
  | "domestic_league"
  | "uefa_club"
  | "national_team";

export type Competition = {
  id: string;
  slug: string;
  shortName: string;
  name: string;
  nameZh: string;
  category: CompetitionCategory;
  displayOrder: number;
  apiFootballId: number;
  apiFootballFixtureLeagueIds?: readonly number[];
  footballDataCode: string | null;
  logoUrl: string;
};

export const COMPETITIONS: readonly Competition[] = [
  {
    id: "cmp_premier_league",
    slug: "premier-league",
    shortName: "英超",
    name: "Premier League",
    nameZh: "英格蘭超級聯賽",
    category: "domestic_league",
    displayOrder: 1,
    apiFootballId: 39,
    footballDataCode: "PL",
    logoUrl: "https://media.api-sports.io/football/leagues/39.png",
  },
  {
    id: "cmp_laliga",
    slug: "laliga",
    shortName: "西甲",
    name: "LaLiga",
    nameZh: "西班牙甲級聯賽",
    category: "domestic_league",
    displayOrder: 2,
    apiFootballId: 140,
    footballDataCode: "PD",
    logoUrl: "https://media.api-sports.io/football/leagues/140.png",
  },
  {
    id: "cmp_bundesliga",
    slug: "bundesliga",
    shortName: "德甲",
    name: "Bundesliga",
    nameZh: "德國甲級聯賽",
    category: "domestic_league",
    displayOrder: 3,
    apiFootballId: 78,
    footballDataCode: "BL1",
    logoUrl: "https://media.api-sports.io/football/leagues/78.png",
  },
  {
    id: "cmp_serie_a",
    slug: "serie-a",
    shortName: "義甲",
    name: "Serie A",
    nameZh: "義大利甲級聯賽",
    category: "domestic_league",
    displayOrder: 4,
    apiFootballId: 135,
    footballDataCode: "SA",
    logoUrl: "https://media.api-sports.io/football/leagues/135.png",
  },
  {
    id: "cmp_ligue_1",
    slug: "ligue-1",
    shortName: "法甲",
    name: "Ligue 1",
    nameZh: "法國甲級聯賽",
    category: "domestic_league",
    displayOrder: 5,
    apiFootballId: 61,
    footballDataCode: "FL1",
    logoUrl: "https://media.api-sports.io/football/leagues/61.png",
  },
  {
    id: "cmp_champions_league",
    slug: "champions-league",
    shortName: "歐冠",
    name: "UEFA Champions League",
    nameZh: "歐洲冠軍聯賽",
    category: "uefa_club",
    displayOrder: 6,
    apiFootballId: 2,
    footballDataCode: "CL",
    logoUrl: "https://media.api-sports.io/football/leagues/2.png",
  },
  {
    id: "cmp_europa_league",
    slug: "europa-league",
    shortName: "歐霸",
    name: "UEFA Europa League",
    nameZh: "歐霸盃",
    category: "uefa_club",
    displayOrder: 7,
    apiFootballId: 3,
    footballDataCode: null,
    logoUrl: "https://media.api-sports.io/football/leagues/3.png",
  },
  {
    id: "cmp_conference_league",
    slug: "conference-league",
    shortName: "歐協聯",
    name: "UEFA Conference League",
    nameZh: "歐洲協會聯賽",
    category: "uefa_club",
    displayOrder: 8,
    apiFootballId: 848,
    footballDataCode: null,
    logoUrl: "https://media.api-sports.io/football/leagues/848.png",
  },
  {
    id: "cmp_nations_league",
    slug: "nations-league",
    shortName: "歐國聯",
    name: "UEFA Nations League",
    nameZh: "歐洲國家聯賽",
    category: "national_team",
    displayOrder: 9,
    apiFootballId: 5,
    footballDataCode: null,
    logoUrl: "https://media.api-sports.io/football/leagues/5.png",
  },
  {
    id: "cmp_euro_championship",
    slug: "euro",
    shortName: "歐國盃",
    name: "UEFA European Championship",
    nameZh: "歐洲國家盃",
    category: "national_team",
    displayOrder: 10,
    apiFootballId: 4,
    footballDataCode: null,
    logoUrl: "https://media.api-sports.io/football/leagues/4.png",
  },
  {
    id: "cmp_copa_america",
    slug: "copa-america",
    shortName: "美洲盃",
    name: "Copa América",
    nameZh: "美洲國家盃",
    category: "national_team",
    displayOrder: 11,
    apiFootballId: 9,
    footballDataCode: null,
    logoUrl: "https://media.api-sports.io/football/leagues/9.png",
  },
  {
    id: "cmp_asian_cup",
    slug: "asian-cup",
    shortName: "亞洲盃",
    name: "AFC Asian Cup",
    nameZh: "亞洲盃",
    category: "national_team",
    displayOrder: 12,
    apiFootballId: 7,
    footballDataCode: null,
    logoUrl: "https://media.api-sports.io/football/leagues/7.png",
  },
  {
    id: "cmp_world_cup_qualifiers",
    slug: "world-cup-qualifiers",
    shortName: "世界盃資格賽",
    name: "FIFA World Cup Qualifiers",
    nameZh: "世界盃資格賽",
    category: "national_team",
    displayOrder: 13,
    apiFootballId: 32,
    apiFootballFixtureLeagueIds: [29, 30, 31, 32, 33, 34, 37],
    footballDataCode: null,
    logoUrl: "https://media.api-sports.io/football/leagues/1.png",
  },
] as const;

export const COMPETITION_CATEGORIES: ReadonlyArray<{
  id: CompetitionCategory;
  label: string;
}> = [
  { id: "domestic_league", label: "五大聯賽" },
  { id: "uefa_club", label: "歐洲賽事" },
  { id: "national_team", label: "國家隊" },
];

export function getCompetitionBySlug(slug: string) {
  return COMPETITIONS.find((competition) => competition.slug === slug) ?? null;
}

export function getApiFootballFixtureLeagueIds(competition: Competition) {
  return competition.apiFootballFixtureLeagueIds ?? [competition.apiFootballId];
}


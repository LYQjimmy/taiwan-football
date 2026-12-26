import { COMPETITIONS } from "./matches/catalog";
import { canonicalTeamKey } from "./matches/normalize";
import type { PublicOverviewFixture } from "./matches/types";

export const FAVORITES_STORAGE_KEY = "tf_my_football_v1";
export const FAVORITES_UPDATED_EVENT = "tf-favorites-updated";

export type FavoriteTeam = {
  key: string;
  name: string;
  nameZh: string | null;
};

export type FavoritesState = {
  version: 1;
  competitions: string[];
  teams: FavoriteTeam[];
  updatedAt: string;
};

const VALID_COMPETITION_SLUGS = new Set(COMPETITIONS.map((c) => c.slug));

export const EMPTY_FAVORITES: FavoritesState = Object.freeze({
  version: 1,
  competitions: [],
  teams: [],
  updatedAt: "",
});

export function normalizeFavoriteTeam(input: {
  key?: string;
  name: string;
  nameZh?: string | null;
}): FavoriteTeam | null {
  const cleanName = input.name.trim().slice(0, 120);
  if (!cleanName) return null;
  const key = (input.key?.trim() || canonicalTeamKey(cleanName)).slice(0, 120);
  if (!key) return null;
  const cleanZh = input.nameZh?.trim().slice(0, 80) || null;
  return { key, name: cleanName, nameZh: cleanZh };
}

export function sanitizeFavoritesState(raw: unknown): FavoritesState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return EMPTY_FAVORITES;
  }
  const obj = raw as Record<string, unknown>;
  const competitions: string[] = [];
  if (Array.isArray(obj.competitions)) {
    const seen = new Set<string>();
    for (const item of obj.competitions) {
      if (
        typeof item === "string" &&
        VALID_COMPETITION_SLUGS.has(item) &&
        !seen.has(item)
      ) {
        seen.add(item);
        competitions.push(item);
      }
    }
  }

  const teams: FavoriteTeam[] = [];
  if (Array.isArray(obj.teams)) {
    const seen = new Set<string>();
    for (const entry of obj.teams) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.name !== "string") continue;
      const normalized = normalizeFavoriteTeam({
        key: typeof record.key === "string" ? record.key : undefined,
        name: record.name,
        nameZh: typeof record.nameZh === "string" ? record.nameZh : null,
      });
      if (normalized && !seen.has(normalized.key)) {
        seen.add(normalized.key);
        teams.push(normalized);
      }
      if (teams.length >= 60) break;
    }
  }

  return {
    version: 1,
    competitions,
    teams,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : "",
  };
}

export function parseFavoritesJson(raw: string | null): FavoritesState {
  if (!raw) return EMPTY_FAVORITES;
  try {
    return sanitizeFavoritesState(JSON.parse(raw));
  } catch {
    return EMPTY_FAVORITES;
  }
}

export function toggleFavoriteCompetitionInState(
  state: FavoritesState,
  slug: string,
  now: Date = new Date(),
): FavoritesState {
  if (!VALID_COMPETITION_SLUGS.has(slug)) return state;
  const exists = state.competitions.includes(slug);
  const competitions = exists
    ? state.competitions.filter((item) => item !== slug)
    : [...state.competitions, slug];
  return {
    version: 1,
    competitions,
    teams: state.teams,
    updatedAt: now.toISOString(),
  };
}

export function toggleFavoriteTeamInState(
  state: FavoritesState,
  teamInput: { key?: string; name: string; nameZh?: string | null },
  now: Date = new Date(),
): FavoritesState {
  const team = normalizeFavoriteTeam(teamInput);
  if (!team) return state;
  const exists = state.teams.some((item) => item.key === team.key);
  const teams = exists
    ? state.teams.filter((item) => item.key !== team.key)
    : [...state.teams, team].slice(0, 60);
  return {
    version: 1,
    competitions: state.competitions,
    teams,
    updatedAt: now.toISOString(),
  };
}

export function fixtureMatchReasons(
  fixture: PublicOverviewFixture,
  favorites: FavoritesState,
): { matchedCompetition: boolean; matchedTeams: string[] } {
  const matchedCompetition = favorites.competitions.includes(
    fixture.competition.slug,
  );
  const favoriteKeys = new Set(favorites.teams.map((t) => t.key));
  const matchedTeams: string[] = [];

  const homeKey = canonicalTeamKey(fixture.homeTeam.name);
  if (favoriteKeys.has(homeKey)) {
    matchedTeams.push(fixture.homeTeam.nameZh ?? fixture.homeTeam.name);
  }
  const awayKey = canonicalTeamKey(fixture.awayTeam.name);
  if (favoriteKeys.has(awayKey)) {
    matchedTeams.push(fixture.awayTeam.nameZh ?? fixture.awayTeam.name);
  }
  return { matchedCompetition, matchedTeams };
}

export function readFavoritesFromStorage(): FavoritesState {
  if (typeof window === "undefined") return EMPTY_FAVORITES;
  try {
    return parseFavoritesJson(window.localStorage.getItem(FAVORITES_STORAGE_KEY));
  } catch {
    return EMPTY_FAVORITES;
  }
}

export function writeFavoritesToStorage(state: FavoritesState): boolean {
  if (typeof window === "undefined") return false;
  try {
    const clean = sanitizeFavoritesState(state);
    window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(clean));
    window.dispatchEvent(new Event(FAVORITES_UPDATED_EVENT));
    return true;
  } catch {
    return false;
  }
}

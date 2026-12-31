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

export const FAVORITES_IMPORT_MAX_BYTES = 16_384;

function containsDangerousObjectKey(value: unknown, depth = 0): boolean {
  if (depth > 6 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsDangerousObjectKey(item, depth + 1));
  }
  const obj = value as Record<string, unknown>;
  if (
    Object.prototype.hasOwnProperty.call(obj, "__proto__") ||
    Object.prototype.hasOwnProperty.call(obj, "constructor") ||
    Object.prototype.hasOwnProperty.call(obj, "prototype")
  ) {
    return true;
  }
  return Object.values(obj).some((child) =>
    containsDangerousObjectKey(child, depth + 1),
  );
}

/**
 * Exports the user's local favorites state as a structured JSON backup string.
 */
export function exportFavoritesBackupJson(
  state: FavoritesState,
  now: Date = new Date(),
): string {
  const clean = sanitizeFavoritesState(state);
  return (
    JSON.stringify(
      {
        format: "taiwan-football-favorites-v1",
        version: 1,
        exportedAt: now.toISOString(),
        competitions: clean.competitions,
        teams: clean.teams,
      },
      null,
      2,
    ) + "\n"
  );
}

/**
 * Strictly validates an imported favorites JSON backup string with byte-size
 * limit, prototype-pollution guard, and explicit schema checking.
 */
export function parseAndValidateFavoritesImport(
  rawText: string,
  now: Date = new Date(),
): { ok: true; state: FavoritesState } | { ok: false; error: string } {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, error: "匯入內容為空，請選擇有效的 JSON 備份檔。" };
  }
  const byteLength = new TextEncoder().encode(rawText).length;
  if (byteLength > FAVORITES_IMPORT_MAX_BYTES) {
    return {
      ok: false,
      error: `備份檔大小超過上限（最多 ${FAVORITES_IMPORT_MAX_BYTES} bytes）。`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "JSON 格式錯誤，無法解析備份檔。" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "備份檔格式無效，最外層必須為 JSON 物件。" };
  }
  if (containsDangerousObjectKey(parsed)) {
    return { ok: false, error: "備份檔包含不安全欄位，已拒絕匯入。" };
  }

  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) {
    return { ok: false, error: "不支援的備份檔版本（僅支援 version: 1）。" };
  }
  if (
    record.format !== undefined &&
    record.format !== "taiwan-football-favorites-v1"
  ) {
    return { ok: false, error: "備份檔格式識別碼不相符。" };
  }
  if (!Array.isArray(record.competitions) || record.competitions.length > 20) {
    return { ok: false, error: "competitions 欄位格式無效或超過上限。" };
  }
  for (const slug of record.competitions) {
    if (typeof slug !== "string" || !VALID_COMPETITION_SLUGS.has(slug)) {
      return {
        ok: false,
        error: `備份檔包含未知的聯賽代碼：${String(slug).slice(0, 40)}`,
      };
    }
  }
  if (!Array.isArray(record.teams) || record.teams.length > 60) {
    return { ok: false, error: "teams 欄位格式無效或超過上限（最多 60 隊）。" };
  }
  for (const entry of record.teams) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, error: "teams 陣列包含無效項目。" };
    }
    const item = entry as Record<string, unknown>;
    if (
      typeof item.name !== "string" ||
      !item.name.trim() ||
      item.name.trim().length > 120
    ) {
      return { ok: false, error: "teams 項目缺少合法球隊名稱。" };
    }
    if (
      item.key !== undefined &&
      (typeof item.key !== "string" || item.key.trim().length > 120)
    ) {
      return { ok: false, error: "teams 項目包含無效的球隊鍵值。" };
    }
    if (
      item.nameZh !== undefined &&
      item.nameZh !== null &&
      (typeof item.nameZh !== "string" || item.nameZh.trim().length > 80)
    ) {
      return { ok: false, error: "teams 項目包含無效的中文隊名。" };
    }
  }

  const sanitized = sanitizeFavoritesState({
    version: 1,
    competitions: record.competitions,
    teams: record.teams,
    updatedAt: now.toISOString(),
  });
  return { ok: true, state: sanitized };
}

/**
 * P2-01: Pre-checks `file.size` BEFORE calling `file.text()` so oversized
 * files are rejected immediately without reading them into memory.
 */
export async function readAndValidateFavoritesBackupFile(
  file: { size: number; text: () => Promise<string> },
  now: Date = new Date(),
): Promise<{ ok: true; state: FavoritesState } | { ok: false; error: string }> {
  if (
    typeof file.size === "number" &&
    Number.isFinite(file.size) &&
    file.size > FAVORITES_IMPORT_MAX_BYTES
  ) {
    return {
      ok: false,
      error: `備份檔大小超過上限（最多 ${FAVORITES_IMPORT_MAX_BYTES} bytes）。`,
    };
  }
  const text = await file.text();
  return parseAndValidateFavoritesImport(text, now);
}

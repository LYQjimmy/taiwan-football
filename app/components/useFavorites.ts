"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  EMPTY_FAVORITES,
  FAVORITES_STORAGE_KEY,
  FAVORITES_UPDATED_EVENT,
  parseFavoritesJson,
  toggleFavoriteCompetitionInState,
  toggleFavoriteTeamInState,
  writeFavoritesToStorage,
  type FavoritesState,
} from "../../lib/favorites";

let cachedRaw: string | null = null;
let cachedState: FavoritesState = EMPTY_FAVORITES;

function getClientSnapshot(): FavoritesState {
  if (typeof window === "undefined") return EMPTY_FAVORITES;
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (raw === cachedRaw) return cachedState;
    cachedRaw = raw;
    cachedState = parseFavoritesJson(raw);
    return cachedState;
  } catch {
    return EMPTY_FAVORITES;
  }
}

function getServerSnapshot(): FavoritesState {
  return EMPTY_FAVORITES;
}

function subscribe(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === FAVORITES_STORAGE_KEY) {
      callback();
    }
  };
  const handleLocalUpdate = () => callback();
  window.addEventListener("storage", handleStorage);
  window.addEventListener(FAVORITES_UPDATED_EVENT, handleLocalUpdate);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(FAVORITES_UPDATED_EVENT, handleLocalUpdate);
  };
}

export function useFavorites() {
  const favorites = useSyncExternalStore(
    subscribe,
    getClientSnapshot,
    getServerSnapshot,
  );

  const toggleCompetition = useCallback((slug: string) => {
    const current = getClientSnapshot();
    const next = toggleFavoriteCompetitionInState(current, slug);
    writeFavoritesToStorage(next);
  }, []);

  const toggleTeam = useCallback(
    (team: { key?: string; name: string; nameZh?: string | null }) => {
      const current = getClientSnapshot();
      const next = toggleFavoriteTeamInState(current, team);
      writeFavoritesToStorage(next);
    },
    [],
  );

  const clearAll = useCallback(() => {
    writeFavoritesToStorage({
      version: 1,
      competitions: [],
      teams: [],
      updatedAt: new Date().toISOString(),
    });
  }, []);

  const replaceFavorites = useCallback((next: FavoritesState) => {
    writeFavoritesToStorage({
      ...next,
      updatedAt: new Date().toISOString(),
    });
  }, []);

  return {
    favorites,
    toggleCompetition,
    toggleTeam,
    clearAll,
    replaceFavorites,
    totalCount: favorites.competitions.length + favorites.teams.length,
  };
}

import { createStore } from '../../utils/runtime/createStore';
import { getCanAccessNsfw, type NsfwAccessReason } from '../../hooks/ui/useCanAccessNsfw';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
} from '../../services/system/requestContext';
import {
  searchAirspaceDirectory,
  type PublicServerListing,
} from '../../services/directory/airspaceApi';
import type { AirspaceSort } from '../../services/directory/directoryValidation';

export const AIRSPACE_NSFW_FILTER_STORAGE_KEY = 'concord.airspace.includeNsfw';

function readPersistedIncludeNsfw(): boolean {
  try {
    return globalThis.localStorage?.getItem(AIRSPACE_NSFW_FILTER_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writePersistedIncludeNsfw(value: boolean): void {
  try {
    if (value) {
      globalThis.localStorage?.setItem(AIRSPACE_NSFW_FILTER_STORAGE_KEY, 'true');
    } else {
      globalThis.localStorage?.removeItem(AIRSPACE_NSFW_FILTER_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

interface AirspaceState {
  q: string;
  tags: string[];
  language: string;
  serverTag: string;
  sort: AirspaceSort;
  includeNsfw: boolean;
  items: PublicServerListing[];
  nextCursor: string | null;
  isLoading: boolean;
  isLoadingMore: boolean;
  hasLoadedOnce: boolean;
  error: string | null;

  setQuery: (q: string) => void;
  toggleTag: (slug: string) => void;
  setLanguage: (language: string) => void;
  setServerTag: (serverTag: string) => void;
  setSort: (sort: AirspaceSort) => void;
  setIncludeNsfw: (include: boolean) => void;
  syncNsfwEligibility: (reason: NsfwAccessReason) => void;
  clearFilters: () => void;
  search: () => Promise<void>;
  loadMore: () => Promise<void>;
  reset: () => void;
}

let searchGeneration = 0;

export const useAirspaceStore = createStore<AirspaceState>()((set, get) => ({
  q: '',
  tags: [],
  language: '',
  serverTag: '',
  sort: 'newest',
  includeNsfw: readPersistedIncludeNsfw(),
  items: [],
  nextCursor: null,
  isLoading: false,
  isLoadingMore: false,
  hasLoadedOnce: false,
  error: null,

  setQuery: (q) => set({ q }),

  toggleTag: (slug) =>
    set((state) => ({
      tags: state.tags.includes(slug)
        ? state.tags.filter((t) => t !== slug)
        : [...state.tags, slug],
    })),

  setLanguage: (language) => set({ language }),

  setServerTag: (serverTag) => set({ serverTag }),

  setSort: (sort) => set({ sort }),

  setIncludeNsfw: (include) => {
    const allowed = include && getCanAccessNsfw().canAccess;
    writePersistedIncludeNsfw(allowed);
    set({ includeNsfw: allowed });
  },

  syncNsfwEligibility: (reason) => {
    if (reason === 'loading') return;
    if (reason === 'allowed') return;
    searchGeneration += 1;
    writePersistedIncludeNsfw(false);
    set((state) => ({
      includeNsfw: false,
      items: state.items.filter((item) => !item.effective_nsfw),
      ...(state.includeNsfw ? { nextCursor: null } : {}),
    }));
  },

  clearFilters: () => {
    writePersistedIncludeNsfw(false);
    set({
      q: '',
      tags: [],
      language: '',
      serverTag: '',
      sort: 'newest',
      includeNsfw: false,
    });
  },

  search: async () => {
    const gen = ++searchGeneration;
    const context = captureApiRequestContext();
    const { q, tags, language, serverTag, sort, includeNsfw } = get();
    const nsfw = includeNsfw && getCanAccessNsfw().canAccess ? 'include' : 'exclude';

    set({ isLoading: true, isLoadingMore: false, error: null });

    try {
      const result = await searchAirspaceDirectory(
        { q, tags, language, serverTag, sort, nsfw },
        context
      );
      if (gen !== searchGeneration || !apiRequestContextIsCurrent(context)) return;
      set({
        items: result.servers,
        nextCursor: result.nextCursor,
        isLoading: false,
        hasLoadedOnce: true,
        error: null,
      });
    } catch (err) {
      if (gen !== searchGeneration || !apiRequestContextIsCurrent(context)) return;
      set({
        // The old cursor belongs to the previous query; replaying it under the
        // new filters would mix two result sets.
        nextCursor: null,
        isLoading: false,
        hasLoadedOnce: true,
        error: err instanceof Error ? err.message : 'Failed to search Airspace directory',
      });
    }
  },

  loadMore: async () => {
    const state = get();
    if (!state.nextCursor || state.isLoading || state.isLoadingMore) return;

    const gen = ++searchGeneration;
    const context = captureApiRequestContext();
    const nsfw = state.includeNsfw && getCanAccessNsfw().canAccess ? 'include' : 'exclude';

    set({ isLoadingMore: true, error: null });

    try {
      const result = await searchAirspaceDirectory(
        {
          q: state.q,
          tags: state.tags,
          language: state.language,
          serverTag: state.serverTag,
          sort: state.sort,
          nsfw,
          cursor: state.nextCursor,
        },
        context
      );
      if (gen !== searchGeneration || !apiRequestContextIsCurrent(context)) return;
      set((prev) => ({
        items: [...prev.items, ...result.servers],
        nextCursor: result.nextCursor,
        isLoadingMore: false,
        error: null,
      }));
    } catch (err) {
      if (gen !== searchGeneration || !apiRequestContextIsCurrent(context)) return;
      set({
        isLoadingMore: false,
        error: err instanceof Error ? err.message : 'Failed to load more servers',
      });
    }
  },

  reset: () => {
    searchGeneration += 1;
    writePersistedIncludeNsfw(false);
    set({
      q: '',
      tags: [],
      language: '',
      serverTag: '',
      sort: 'newest',
      includeNsfw: false,
      items: [],
      nextCursor: null,
      isLoading: false,
      isLoadingMore: false,
      hasLoadedOnce: false,
      error: null,
    });
  },
}));

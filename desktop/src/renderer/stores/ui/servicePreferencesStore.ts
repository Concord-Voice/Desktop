import { create } from 'zustand';
import {
  DEFAULT_SERVICE_PREFERENCES_V1,
  type ServicePreferencesDocumentV1,
  type ServicePreferencesValuesV1,
} from '../../../shared/settingsOwnershipRegistry';

export interface ServicePreferencesState {
  ownerKey: string | null;
  ownerGeneration: number;
  revision: number;
  updatedAt: string | null;
  preferences: ServicePreferencesValuesV1;
  loading: boolean;
  error: string | null;

  beginOwnerSwitch: () => number;
  applyDocument: (doc: ServicePreferencesDocumentV1, expectedGeneration: number) => boolean;
  setLoading: (loading: boolean, expectedGeneration: number) => void;
  setError: (error: string | null, expectedGeneration: number) => void;
  reset: () => void;
}

const INITIAL_STATE = {
  ownerKey: null as string | null,
  ownerGeneration: 0,
  revision: 0,
  updatedAt: null as string | null,
  preferences: DEFAULT_SERVICE_PREFERENCES_V1,
  loading: false,
  error: null as string | null,
};

/**
 * Holds the active connection's independent `(serviceId, accountKey)` preferences.
 * Every async write/read carries `ownerGeneration` so switching connections cancels
 * or ignores stale responses before they can mutate the successor profile.
 */
export const useServicePreferencesStore = create<ServicePreferencesState>()((set, get) => ({
  ...INITIAL_STATE,

  beginOwnerSwitch: () => {
    const nextGen = get().ownerGeneration + 1;
    set({
      ...INITIAL_STATE,
      ownerGeneration: nextGen,
    });
    return nextGen;
  },

  applyDocument: (doc, expectedGeneration) => {
    const current = get();
    if (current.ownerGeneration !== expectedGeneration) return false;
    const nextOwnerKey = `${doc.serviceId}:${doc.accountKey}`;
    if (current.ownerKey === nextOwnerKey && doc.revision < current.revision) return false;
    set({
      ownerKey: nextOwnerKey,
      revision: doc.revision,
      updatedAt: doc.updatedAt,
      preferences: doc.preferences,
      loading: false,
      error: null,
    });
    return true;
  },

  setLoading: (loading, expectedGeneration) => {
    if (get().ownerGeneration !== expectedGeneration) return;
    set({ loading });
  },

  setError: (error, expectedGeneration) => {
    if (get().ownerGeneration !== expectedGeneration) return;
    set({ error, loading: false });
  },

  reset: () =>
    set((state) => ({
      ...INITIAL_STATE,
      ownerGeneration: state.ownerGeneration + 1,
    })),
}));

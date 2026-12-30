import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { wrapStore } from '../../utils/runtime/createStore';
import { e2eeService } from '../../services/e2ee/e2eeService';

export interface DraftContent {
  text: string;
  replyToId?: string;
  replyToUserId?: string;
  replyToUsername?: string;
  updatedAt: number;
}

interface DraftMessageState {
  drafts: Record<string, DraftContent>; // keyed by channelId or conversationId

  setDraft: (targetId: string, content: DraftContent) => void;
  clearDraft: (targetId: string) => void;
  getDraft: (targetId: string) => DraftContent | undefined;
  hasDraft: (targetId: string) => boolean;
  clearAllDrafts: () => void;
  clearStaleDrafts: (maxAgeMs?: number) => void;
}

interface EncryptedDraftEnvelope {
  v: 1;
  ciphertext: string;
}

interface DecryptedDraftPayload {
  v: 1;
  drafts: Record<string, DraftContent>;
}

const DRAFT_STORAGE_KEY = 'concord:draft-messages';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const FORBIDDEN_DRAFT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

let persistenceGeneration = 0;
let resetGeneration = 0;
let pendingPersistPromise: Promise<void> | null = null;
// The reset generation whose stored entry is already merged into memory. Until
// it matches, writing or removing the entry could lose drafts not yet read.
let loadedGeneration: number | null = null;
// Drafts cleared in this session. A stored copy must not bring them back.
const clearedDraftIds = new Set<string>();

function removePersistedDrafts(): void {
  try {
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors during teardown or restricted contexts.
  }
}

function canEncryptDrafts(): boolean {
  return e2eeService.isInitialized && typeof e2eeService.encryptPreferences === 'function';
}

function canDecryptDrafts(): boolean {
  return e2eeService.isInitialized && typeof e2eeService.decryptPreferences === 'function';
}

function trackPending(work: Promise<void>): void {
  const task = work.finally(() => {
    if (pendingPersistPromise === task) {
      pendingPersistPromise = null;
    }
  });
  pendingPersistPromise = task;
}

function scheduleEncryptedPersist(): void {
  const gen = ++persistenceGeneration;
  // Drafts stay memory-only while E2EE is locked so plaintext never hits disk.
  if (!canEncryptDrafts()) {
    pendingPersistPromise = null;
    return;
  }
  if (loadedGeneration !== resetGeneration) {
    // Merge the stored drafts first. The load then persists the merged map.
    trackPending(rehydrateEncryptedDrafts());
    return;
  }
  const { drafts } = useDraftMessageStore.getState();
  if (Object.keys(drafts).length === 0) {
    pendingPersistPromise = null;
    removePersistedDrafts();
    return;
  }
  const snapshot: DecryptedDraftPayload = { v: 1, drafts: { ...drafts } };
  const write = e2eeService
    .encryptPreferences(snapshot)
    .then((ciphertext) => {
      if (gen !== persistenceGeneration || !canEncryptDrafts()) return;
      const envelope: EncryptedDraftEnvelope = { v: 1, ciphertext };
      try {
        localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(envelope));
      } catch {
        // Ignore quota errors so drafting continues in memory.
      }
    })
    .catch(() => {
      // Never fall back to plaintext persistence if encryption fails.
    });
  trackPending(write);
}

/** Changes on each account reset, so a caller can drop text typed before it. */
export function getDraftResetGeneration(): number {
  return resetGeneration;
}

/** Await the latest queued encrypted draft write, if any. */
export async function flushDraftPersistence(): Promise<void> {
  if (pendingPersistPromise) {
    await pendingPersistPromise;
  }
}

/**
 * Encrypt the stored drafts again after the preferences key changed. The next
 * launch deletes a draft blob that it cannot decrypt.
 */
export async function repersistDraftsUnderLiveKey(): Promise<void> {
  const { drafts } = useDraftMessageStore.getState();
  // An empty map would delete the stored blob.
  if (Object.keys(drafts).length === 0) return;
  scheduleEncryptedPersist();
  await flushDraftPersistence();
}

function parseEncryptedEnvelope(raw: string): EncryptedDraftEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).v === 1 &&
      typeof (parsed as Record<string, unknown>).ciphertext === 'string' &&
      ((parsed as Record<string, unknown>).ciphertext as string).length > 0
    ) {
      return parsed as EncryptedDraftEnvelope;
    }
    return null;
  } catch {
    return null;
  }
}

function isValidDraftContent(value: unknown, now: number): value is DraftContent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  if (typeof entry.text !== 'string') return false;
  if (typeof entry.updatedAt !== 'number' || !Number.isFinite(entry.updatedAt)) return false;
  return now - entry.updatedAt < THIRTY_DAYS_MS;
}

function sanitizeDecryptedDrafts(payload: unknown): Record<string, DraftContent> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const record = payload as Record<string, unknown>;
  if (
    record.v !== 1 ||
    !record.drafts ||
    typeof record.drafts !== 'object' ||
    Array.isArray(record.drafts)
  ) {
    return {};
  }
  const now = Date.now();
  const clean: Record<string, DraftContent> = {};
  for (const [key, value] of Object.entries(record.drafts as Record<string, unknown>)) {
    if (!FORBIDDEN_DRAFT_KEYS.has(key) && isValidDraftContent(value, now)) {
      clean[key] = value;
    }
  }
  return clean;
}

function mergeDraftMaps(
  persisted: Record<string, DraftContent>,
  current: Record<string, DraftContent>
): Record<string, DraftContent> {
  const merged: Record<string, DraftContent> = { ...persisted };
  for (const id of clearedDraftIds) {
    delete merged[id];
  }
  for (const [key, value] of Object.entries(current)) {
    const existing = merged[key];
    if (!existing || value.updatedAt >= existing.updatedAt) {
      merged[key] = value;
    }
  }
  return merged;
}

function canApplyRehydrate(
  capturedResetGen: number,
  guard?: { isCurrent: () => boolean }
): boolean {
  return (
    capturedResetGen === resetGeneration && canDecryptDrafts() && (!guard || guard.isCurrent())
  );
}

/** Merge stored drafts into memory, then persist the merged map. */
async function completeLoad(restored: Record<string, DraftContent>): Promise<void> {
  const current = useDraftMessageStore.getState().drafts;
  useDraftMessageStore.setState({ drafts: mergeDraftMaps(restored, current) });
  loadedGeneration = resetGeneration;
  scheduleEncryptedPersist();
  await flushDraftPersistence();
}

/**
 * Decrypt and restore persisted drafts for the currently unlocked session.
 * Any legacy plaintext or corrupt envelope is removed immediately.
 */
export async function rehydrateEncryptedDrafts(guard?: {
  isCurrent: () => boolean;
}): Promise<void> {
  if (guard && !guard.isCurrent()) return;
  const capturedResetGen = resetGeneration;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(DRAFT_STORAGE_KEY);
  } catch {
    return;
  }

  const envelope = raw ? parseEncryptedEnvelope(raw) : null;
  if (raw && !envelope) removePersistedDrafts();
  if (!canDecryptDrafts()) return;
  if (!envelope) {
    await completeLoad({});
    return;
  }

  let restored: Record<string, DraftContent> = {};
  try {
    restored = sanitizeDecryptedDrafts(
      await e2eeService.decryptPreferences<DecryptedDraftPayload>(envelope.ciphertext)
    );
  } catch {
    if (!canApplyRehydrate(capturedResetGen, guard)) return;
    removePersistedDrafts();
  }

  if (!canApplyRehydrate(capturedResetGen, guard)) return;
  await completeLoad(restored);
}

export const useDraftMessageStore = wrapStore(
  create<DraftMessageState>()(
    devtools(
      (set, get) => ({
        drafts: {},

        setDraft: (targetId: string, content: DraftContent) => {
          if (FORBIDDEN_DRAFT_KEYS.has(targetId)) return;
          clearedDraftIds.delete(targetId);
          set({ drafts: { ...get().drafts, [targetId]: content } });
          scheduleEncryptedPersist();
        },

        clearDraft: (targetId: string) => {
          const { [targetId]: _, ...rest } = get().drafts;
          clearedDraftIds.add(targetId);
          set({ drafts: rest });
          scheduleEncryptedPersist();
        },

        getDraft: (targetId: string) => {
          return get().drafts[targetId];
        },

        hasDraft: (targetId: string) => {
          return targetId in get().drafts;
        },

        clearAllDrafts: () => {
          persistenceGeneration += 1;
          resetGeneration += 1;
          pendingPersistPromise = null;
          clearedDraftIds.clear();
          set({ drafts: {} });
          removePersistedDrafts();
        },

        clearStaleDrafts: (maxAgeMs: number = THIRTY_DAYS_MS) => {
          const now = Date.now();
          const drafts = get().drafts;
          const fresh: Record<string, DraftContent> = {};
          for (const [key, draft] of Object.entries(drafts)) {
            if (now - draft.updatedAt < maxAgeMs) {
              fresh[key] = draft;
            } else {
              clearedDraftIds.add(key);
            }
          }
          set({ drafts: fresh });
          scheduleEncryptedPersist();
        },
      }),
      { name: 'DraftMessageStore' }
    )
  )
);

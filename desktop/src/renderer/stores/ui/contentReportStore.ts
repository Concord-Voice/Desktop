/**
 * Non-persisted UI store hosting the Content Report modal & initiation-time
 * decrypted message snapshot (#605).
 *
 * Cleared immediately on close, submit, cancel, and logout (`resetService`) so
 * decrypted plaintext evidence never lingers in renderer memory.
 */

import { createStore } from '../../utils/runtime/createStore';
import { isContentReportingSupported, useClientConfigStore } from './clientConfigStore';
import type { ReportContextType } from '../../services/system/reporting/canonicalReport';
import type { SnapshottedMessage } from '../../services/system/reporting/reportSnapshot';

export interface ReportTarget {
  contextType: ReportContextType;
  contextId: string;
  targetUserId?: string;
  initialMessageId?: string;
  label?: string;
}

export type SnapshotStatus = 'idle' | 'loading' | 'ready' | 'error';

interface ContentReportState {
  isOpen: boolean;
  target: ReportTarget | null;
  snapshotStatus: SnapshotStatus;
  snapshots: ReadonlyArray<SnapshottedMessage>;
  skippedCount: number;
  preselectedIds: ReadonlyArray<string>;
  initialMessageMissing: boolean;
  snapshotError: string | null;
  generation: number;
  openReport: (target: ReportTarget) => void;
  clearSnapshot: () => void;
  closeReport: () => void;
  reset: () => void;
}

let activeAbortController: AbortController | null = null;

function cancelActiveSnapshot(): void {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
}

export const useContentReportStore = createStore<ContentReportState>()((set, get) => ({
  isOpen: false,
  target: null,
  snapshotStatus: 'idle',
  snapshots: [],
  skippedCount: 0,
  preselectedIds: [],
  initialMessageMissing: false,
  snapshotError: null,
  generation: 0,

  openReport: (target) => {
    if (!isContentReportingSupported(useClientConfigStore.getState().serverCapabilities)) {
      return;
    }

    cancelActiveSnapshot();
    const nextGeneration = get().generation + 1;
    const messageContextType =
      target.contextType === 'channel' || target.contextType === 'dm' ? target.contextType : null;

    set({
      isOpen: true,
      target,
      snapshotStatus: messageContextType ? 'loading' : 'ready',
      snapshots: [],
      skippedCount: 0,
      preselectedIds: [],
      initialMessageMissing: false,
      snapshotError: null,
      generation: nextGeneration,
    });

    if (!messageContextType) {
      return;
    }

    const controller = new AbortController();
    activeAbortController = controller;

    const loadInitiationSnapshot = async (): Promise<void> => {
      try {
        const { captureInitiationSnapshot } =
          await import('../../services/system/reporting/reportSnapshot');
        if (controller.signal.aborted || get().generation !== nextGeneration) {
          return;
        }
        const result = await captureInitiationSnapshot({
          contextType: messageContextType,
          contextId: target.contextId,
          initialMessageId: target.initialMessageId,
          signal: controller.signal,
        });
        if (controller.signal.aborted || get().generation !== nextGeneration) {
          return;
        }
        if (activeAbortController === controller) {
          activeAbortController = null;
        }
        if (!result.ok) {
          set({
            snapshotStatus: 'error',
            snapshots: [],
            skippedCount: 0,
            preselectedIds: [],
            initialMessageMissing: false,
            snapshotError: result.message,
          });
          return;
        }
        set({
          snapshotStatus: 'ready',
          snapshots: result.items,
          skippedCount: result.skippedCount,
          preselectedIds: result.preselectedIds,
          initialMessageMissing: result.initialMessageMissing,
          snapshotError: null,
        });
      } catch {
        if (controller.signal.aborted || get().generation !== nextGeneration) {
          return;
        }
        if (activeAbortController === controller) {
          activeAbortController = null;
        }
        set({
          snapshotStatus: 'error',
          snapshots: [],
          skippedCount: 0,
          preselectedIds: [],
          initialMessageMissing: false,
          snapshotError: 'Could not load messages for this report.',
        });
      }
    };

    void loadInitiationSnapshot();
  },

  clearSnapshot: () => {
    cancelActiveSnapshot();
    set((state) => ({
      snapshotStatus: 'idle',
      snapshots: [],
      skippedCount: 0,
      preselectedIds: [],
      initialMessageMissing: false,
      snapshotError: null,
      generation: state.generation + 1,
    }));
  },

  closeReport: () => {
    cancelActiveSnapshot();
    set((state) => ({
      isOpen: false,
      target: null,
      snapshotStatus: 'idle',
      snapshots: [],
      skippedCount: 0,
      preselectedIds: [],
      initialMessageMissing: false,
      snapshotError: null,
      generation: state.generation + 1,
    }));
  },

  reset: () => {
    cancelActiveSnapshot();
    set((state) => ({
      isOpen: false,
      target: null,
      snapshotStatus: 'idle',
      snapshots: [],
      skippedCount: 0,
      preselectedIds: [],
      initialMessageMissing: false,
      snapshotError: null,
      generation: state.generation + 1,
    }));
  },
}));

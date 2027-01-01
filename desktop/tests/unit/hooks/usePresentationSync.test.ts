import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionId, Generation, ServiceId } from '../../../src/shared/connectionIdentity';
import type {
  PresentationNavigateEvent,
  PresentationSnapshot,
} from '../../../src/shared/presentationIndex';
import { _resetBootConnectionForTesting } from '@/renderer/services/system/bootConnection';
import { usePresentationSync } from '@/renderer/hooks/ui/usePresentationSync';
import { usePresentationStore } from '@/renderer/stores/ui/presentationStore';
import { useNotificationNavigationStore } from '@/renderer/stores/ui/notificationNavigationStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useConnectionStore } from '@/renderer/stores/ui/connectionStore';
import { resetAllStores } from '../../helpers/store-helpers';

const SAAS = 'saas' as ServiceId;
const HOST_A = 'selfhost-aaaaaaaaaaaaaaaa' as ServiceId;
const CONN_SAAS = 'aaaaaaaaaaaaaaaaaaaaaa' as ConnectionId;
const GEN_1 = 1 as Generation;

function makeSnapshot(label: string): PresentationSnapshot {
  return {
    v: 1,
    services: [
      { serviceId: HOST_A, kind: 'selfhost', label, state: 'online', isForeground: false },
    ],
    communities: [],
    dms: [],
  };
}

describe('usePresentationSync', () => {
  const originalElectron = globalThis.electron;

  beforeEach(() => {
    vi.useFakeTimers();
    resetAllStores();
    usePresentationStore.getState().reset();
    useNotificationNavigationStore.getState().clearPendingNavigation();
    _resetBootConnectionForTesting();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.electron = originalElectron;
    _resetBootConnectionForTesting();
    vi.restoreAllMocks();
  });

  it('no-ops cleanly when electron.presentation is absent', () => {
    globalThis.electron = {
      ...originalElectron,
      presentation: undefined,
    } as typeof globalThis.electron;

    const { unmount } = renderHook(() => usePresentationSync());
    expect(usePresentationStore.getState().snapshot.services).toEqual([]);
    unmount();
  });

  it('hydrates snapshot, debounces publishes, and filters onNavigate to local serviceId', async () => {
    let onUpdatedCb: ((s: PresentationSnapshot) => void) | null = null;
    let onNavigateCb: ((e: PresentationNavigateEvent) => void) | null = null;
    const publish = vi.fn().mockResolvedValue(true);
    const getSnapshot = vi.fn().mockResolvedValue(makeSnapshot('Guild A'));

    globalThis.electron = {
      ...originalElectron,
      connection: {
        whoAmI: () => ({
          connectionId: CONN_SAAS,
          generation: GEN_1,
          serviceId: SAAS,
          kind: 'saas',
          apiOrigin: 'https://api.concordvoice.chat',
        }),
        create: vi.fn(),
        activate: vi.fn(),
        onGenerationChanged: vi.fn(() => () => {}),
        preferenceScope: vi.fn(),
      },
      presentation: {
        publish,
        getSnapshot,
        activateTarget: vi.fn().mockResolvedValue(true),
        notify: vi.fn().mockResolvedValue(true),
        onUpdated: vi.fn((cb) => {
          onUpdatedCb = cb;
          return () => {
            onUpdatedCb = null;
          };
        }),
        onNavigate: vi.fn((cb) => {
          onNavigateCb = cb;
          return () => {
            onNavigateCb = null;
          };
        }),
      },
    } as unknown as typeof globalThis.electron;

    const { unmount } = renderHook(() => usePresentationSync());

    expect(publish).toHaveBeenCalledTimes(1);
    expect(getSnapshot).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
    await waitFor(() => {
      expect(usePresentationStore.getState().snapshot.services[0]?.label).toBe('Guild A');
    });
    vi.useFakeTimers();

    act(() => {
      onUpdatedCb?.(makeSnapshot('Guild Updated'));
    });
    expect(usePresentationStore.getState().snapshot.services[0]?.label).toBe('Guild Updated');

    // Mismatched serviceId must be ignored
    act(() => {
      onNavigateCb?.({ serviceId: HOST_A, kind: 'dm', entityId: 'dm-foreign' });
    });
    expect(useNotificationNavigationStore.getState().pendingNavigation).toBeNull();

    // Matching serviceId schedules local navigation
    act(() => {
      onNavigateCb?.({ serviceId: SAAS, kind: 'community', entityId: 'srv-local' });
    });
    expect(useServerStore.getState().activeServerId).toBe('srv-local');
    expect(useNotificationNavigationStore.getState().pendingNavigation).toEqual({
      type: 'channel',
      targetId: '',
      serverId: 'srv-local',
    });

    // Store change triggers debounced publish
    act(() => {
      useConnectionStore.setState({ phase: 'fatal' });
    });
    expect(publish).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls[1][0].state).toBe('offline');

    unmount();
    expect(usePresentationStore.getState().snapshot.services).toEqual([]);
  });
});

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionId, Generation, ServiceId } from '../../../src/shared/connectionIdentity';
import type {
  PresentationNavigateEvent,
  PresentationSnapshot,
} from '../../../src/shared/presentationIndex';
import { _resetBootConnectionForTesting } from '@/renderer/services/system/bootConnection';
import {
  buildPresentationPublishPayload,
  usePresentationSync,
} from '@/renderer/hooks/ui/usePresentationSync';
import { usePresentationStore } from '@/renderer/stores/ui/presentationStore';
import { useNotificationNavigationStore } from '@/renderer/stores/ui/notificationNavigationStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useUnreadStore } from '@/renderer/stores/chat/unreadStore';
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
    useAuthStore.setState({ accessToken: 'test-access-token' });
    let onUpdatedCb: ((s: PresentationSnapshot) => void) | null = null;
    let onNavigateCb: ((e: PresentationNavigateEvent) => void) | null = null;
    const publish = vi.fn().mockResolvedValue(true);
    const clear = vi.fn().mockResolvedValue(true);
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
        clear,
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

    // Matching serviceId schedules local navigation (community)
    act(() => {
      onNavigateCb?.({ serviceId: SAAS, kind: 'community', entityId: 'srv-local' });
    });
    expect(useServerStore.getState().activeServerId).toBe('srv-local');
    expect(useNotificationNavigationStore.getState().pendingNavigation).toEqual({
      type: 'channel',
      targetId: '',
      serverId: 'srv-local',
    });

    // Matching serviceId schedules local navigation (community with channelId)
    act(() => {
      onNavigateCb?.({
        serviceId: SAAS,
        kind: 'community',
        entityId: 'srv-local',
        channelId: 'ch-42',
      });
    });
    expect(useServerStore.getState().activeServerId).toBe('srv-local');
    expect(useNotificationNavigationStore.getState().pendingNavigation).toEqual({
      type: 'channel',
      targetId: 'ch-42',
      serverId: 'srv-local',
    });

    // Matching serviceId schedules local navigation (dm)
    act(() => {
      onNavigateCb?.({ serviceId: SAAS, kind: 'dm', entityId: 'dm-local' });
    });
    expect(useNotificationNavigationStore.getState().pendingNavigation).toEqual({
      type: 'dm',
      targetId: 'dm-local',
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
    expect(clear).not.toHaveBeenCalled();
    expect(usePresentationStore.getState().snapshot.services).toEqual([]);
  });

  it('calls bridge.clear on unmount when accessToken is cleared and cancels pending publish', () => {
    useAuthStore.setState({ accessToken: 'test-access-token' });
    const publish = vi.fn().mockResolvedValue(true);
    const clear = vi.fn().mockResolvedValue(true);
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
        clear,
        getSnapshot,
        activateTarget: vi.fn().mockResolvedValue(true),
        notify: vi.fn().mockResolvedValue(true),
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn(() => () => {}),
      },
    } as unknown as typeof globalThis.electron;

    const { unmount } = renderHook(() => usePresentationSync());
    expect(publish).toHaveBeenCalledTimes(1);

    act(() => {
      useServerStore.setState({ servers: [] });
      useAuthStore.setState({ accessToken: null });
    });

    unmount();
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(publish).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('does not publish on mount when accessToken is null', () => {
    useAuthStore.setState({ accessToken: null });
    const publish = vi.fn().mockResolvedValue(true);
    const clear = vi.fn().mockResolvedValue(true);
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
        clear,
        getSnapshot,
        activateTarget: vi.fn().mockResolvedValue(true),
        notify: vi.fn().mockResolvedValue(true),
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn(() => () => {}),
      },
    } as unknown as typeof globalThis.electron;

    const { unmount } = renderHook(() => usePresentationSync());
    expect(publish).not.toHaveBeenCalled();
    unmount();
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('unmounts cleanly without throwing when bridge.clear is absent (pre-v58 shell)', () => {
    useAuthStore.setState({ accessToken: null });
    const unsubUpdated = vi.fn();
    const unsubNavigate = vi.fn();
    const unsubAction = vi.fn();
    usePresentationStore.getState().setSnapshot(makeSnapshot('Stale Guild'));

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
        publish: vi.fn().mockResolvedValue(true),
        getSnapshot: vi.fn().mockResolvedValue(makeSnapshot('Guild A')),
        activateTarget: vi.fn().mockResolvedValue(true),
        notify: vi.fn().mockResolvedValue(true),
        onUpdated: vi.fn(() => unsubUpdated),
        onNavigate: vi.fn(() => unsubNavigate),
        onAction: vi.fn(() => unsubAction),
      },
    } as unknown as typeof globalThis.electron;

    const { unmount } = renderHook(() => usePresentationSync());
    expect(() => unmount()).not.toThrow();
    expect(unsubUpdated).toHaveBeenCalledTimes(1);
    expect(unsubNavigate).toHaveBeenCalledTimes(1);
    expect(unsubAction).toHaveBeenCalledTimes(1);
    expect(usePresentationStore.getState().snapshot.services).toEqual([]);
  });

  it('cancels a pending debounced publish on credential-end generation event', () => {
    useAuthStore.setState({ accessToken: 'test-access-token' });
    useConnectionStore.setState({ phase: 'stable' });
    let onGenCb: ((event: { reason: string }) => void) | null = null;
    const publish = vi.fn().mockResolvedValue(true);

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
        onGenerationChanged: vi.fn((cb) => {
          onGenCb = cb;
          return () => {
            onGenCb = null;
          };
        }),
        preferenceScope: vi.fn(),
      },
      presentation: {
        publish,
        clear: vi.fn().mockResolvedValue(true),
        getSnapshot: vi.fn().mockResolvedValue(makeSnapshot('Guild A')),
        activateTarget: vi.fn().mockResolvedValue(true),
        notify: vi.fn().mockResolvedValue(true),
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn(() => () => {}),
      },
    } as unknown as typeof globalThis.electron;

    const { unmount } = renderHook(() => usePresentationSync());
    expect(publish).toHaveBeenCalledTimes(1);

    act(() => {
      useConnectionStore.setState({ phase: 'fatal' });
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    act(() => {
      onGenCb?.({ reason: 'credential-end' });
    });
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(publish).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('buildPresentationPublishPayload maps servers, 1:1 DMs, group DMs, and clamps counts', () => {
    useUserStore.setState({ user: { id: 'me', username: 'me' } as never });
    useConnectionStore.setState({ phase: 'stable' });
    useServerStore.setState({
      servers: [{ id: 's1', name: 'General\u202e' } as never],
    });
    useUnreadStore.setState({
      serverUnreadSet: new Set(['s1']),
      serverMentionSet: new Set(['s1']),
    });
    useDMStore.setState({
      conversations: [
        {
          id: 'dm-1',
          isGroup: false,
          isPersonal: false,
          name: null,
          participants: [
            { userId: 'me', username: 'me' },
            { userId: 'u2', username: 'alice', displayName: 'Alice' },
          ],
          lastMessage: { createdAt: '2027-01-01T00:00:05.000Z' },
          unreadCount: 99999,
          createdAt: '2027-01-01T00:00:00.000Z',
        } as never,
        {
          id: 'dm-personal',
          isGroup: false,
          isPersonal: true,
          name: null,
          participants: [{ userId: 'me', username: 'me' }],
          lastMessage: null,
          unreadCount: 1,
          createdAt: '2027-01-01T00:00:00.000Z',
        } as never,
        {
          id: 'dm-2',
          isGroup: true,
          isPersonal: false,
          name: '',
          participants: [
            { userId: 'me', username: 'me', displayName: 'Me' },
            { userId: 'u3', username: 'bob' },
          ],
          lastMessage: null,
          unreadCount: -5,
          createdAt: '',
        } as never,
      ],
    });

    const payload = buildPresentationPublishPayload();
    expect(payload.state).toBe('online');
    expect(payload.communities).toEqual([
      { id: 's1', name: 'General', unreadCount: 1, hasMention: true, muted: false },
    ]);
    expect(payload.dms).toEqual([
      {
        id: 'dm-1',
        name: 'Alice',
        unreadCount: 9999,
        hasMention: false,
        muted: false,
        lastActivityMs: Date.parse('2027-01-01T00:00:05.000Z'),
        isGroup: false,
      },
      {
        id: 'dm-2',
        name: 'Me, bob',
        unreadCount: 0,
        hasMention: false,
        muted: false,
        lastActivityMs: 0,
        isGroup: true,
      },
    ]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { desktopNotificationService } from '../../../src/renderer/services/system/desktopNotificationService';
import { useNotificationStore } from '../../../src/renderer/stores/ui/notificationStore';
import { usePresentationStore } from '../../../src/renderer/stores/ui/presentationStore';
import { useNotificationNavigationStore } from '../../../src/renderer/stores/ui/notificationNavigationStore';
import { useServerStore } from '../../../src/renderer/stores/chat/serverStore';
import { useChannelStore } from '../../../src/renderer/stores/chat/channelStore';
import { usePresentationSync } from '../../../src/renderer/hooks/ui/usePresentationSync';
import { _resetBootConnectionForTesting } from '../../../src/renderer/services/system/bootConnection';
import {
  validatePresentationNavigateEvent,
  validatePresentationNotify,
  type PresentationNavigateEvent,
} from '../../../src/shared/presentationIndex';
import type { ConnectionId, Generation, ServiceId } from '../../../src/shared/connectionIdentity';

const HOST_A = 'selfhost-aaaaaaaaaaaaaaaa' as ServiceId;
const CONN_A = 'aaaaaaaaaaaaaaaaaaaaaa' as ConnectionId;
const GEN_1 = 1 as Generation;

describe('desktopNotificationService presentation bridge', () => {
  const originalElectron = globalThis.electron;

  beforeEach(() => {
    useNotificationStore.setState({ notificationContent: 'full' });
  });

  afterEach(() => {
    globalThis.electron = originalElectron;
    usePresentationStore.getState().reset();
    useNotificationNavigationStore.getState().clearPendingNavigation();
    useServerStore.setState({ activeServerId: null });
    useChannelStore.setState({ activeChannelId: null });
    _resetBootConnectionForTesting();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('delegates to electron.presentation.notify with dm target when available', () => {
    const notify = vi.fn().mockResolvedValue(true);
    globalThis.electron = {
      ...originalElectron,
      presentation: {
        publish: vi.fn(),
        getSnapshot: vi.fn(),
        activateTarget: vi.fn(),
        notify,
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn(() => () => {}),
      },
    } as typeof globalThis.electron;

    desktopNotificationService.notify({
      title: 'Alice',
      senderDisplayName: 'Alice',
      body: 'Hello world',
      targetType: 'dm',
      targetId: 'dm-42',
      senderId: 'user-1',
    });

    expect(notify).toHaveBeenCalledWith({
      v: 1,
      title: 'Alice',
      body: 'Hello world',
      tag: 'dm:dm-42',
      target: { kind: 'dm', entityId: 'dm-42' },
    });
  });

  it('maps channel notifications to community target with channelId', () => {
    const notify = vi.fn().mockResolvedValue(true);
    globalThis.electron = {
      ...originalElectron,
      presentation: {
        publish: vi.fn(),
        getSnapshot: vi.fn(),
        activateTarget: vi.fn(),
        notify,
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn(() => () => {}),
      },
    } as typeof globalThis.electron;

    desktopNotificationService.notify({
      title: '#general',
      senderDisplayName: 'Bob',
      body: 'Hi',
      targetType: 'channel',
      targetId: 'ch-1',
      serverId: 'srv-9',
      senderId: 'user-2',
    });

    expect(notify).toHaveBeenCalledWith({
      v: 1,
      title: '#general',
      body: 'Hi',
      tag: 'channel:ch-1',
      target: { kind: 'community', entityId: 'srv-9', channelId: 'ch-1' },
    });
  });

  it('omits channelId on channel notifications when targetId is empty', () => {
    const notify = vi.fn().mockResolvedValue(true);
    globalThis.electron = {
      ...originalElectron,
      presentation: {
        publish: vi.fn(),
        getSnapshot: vi.fn(),
        activateTarget: vi.fn(),
        notify,
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn(() => () => {}),
      },
    } as typeof globalThis.electron;

    desktopNotificationService.notify({
      title: '#general',
      senderDisplayName: 'Bob',
      body: 'Hi',
      targetType: 'channel',
      targetId: '',
      serverId: 'srv-9',
      senderId: 'user-2',
    });

    expect(notify).toHaveBeenCalledWith({
      v: 1,
      title: '#general',
      body: 'Hi',
      tag: 'channel:',
      target: { kind: 'community', entityId: 'srv-9' },
    });
  });

  it('retries once without channelId when a v55/v56 shell returns false', async () => {
    const notify = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    globalThis.electron = {
      ...originalElectron,
      presentation: {
        publish: vi.fn(),
        getSnapshot: vi.fn(),
        activateTarget: vi.fn(),
        notify,
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn(() => () => {}),
      },
    } as typeof globalThis.electron;

    desktopNotificationService.notify({
      title: '#general',
      senderDisplayName: 'Bob',
      body: 'Hi',
      targetType: 'channel',
      targetId: 'ch-1',
      serverId: 'srv-9',
      senderId: 'user-2',
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenNthCalledWith(1, {
      v: 1,
      title: '#general',
      body: 'Hi',
      tag: 'channel:ch-1',
      target: { kind: 'community', entityId: 'srv-9', channelId: 'ch-1' },
    });
    expect(notify).toHaveBeenNthCalledWith(2, {
      v: 1,
      title: '#general',
      body: 'Hi',
      tag: 'channel:ch-1',
      target: { kind: 'community', entityId: 'srv-9' },
    });
  });

  it('does not retry when notify returns false for a dm notification', async () => {
    const notify = vi.fn().mockResolvedValue(false);
    globalThis.electron = {
      ...originalElectron,
      presentation: {
        publish: vi.fn(),
        getSnapshot: vi.fn(),
        activateTarget: vi.fn(),
        notify,
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn(() => () => {}),
      },
    } as typeof globalThis.electron;

    desktopNotificationService.notify({
      title: 'Alice',
      senderDisplayName: 'Alice',
      body: 'Hello world',
      targetType: 'dm',
      targetId: 'dm-42',
      senderId: 'user-1',
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('opens the notified channel when clicking a channel notification', () => {
    let onNavigateCb: ((event: PresentationNavigateEvent) => void) | null = null;
    let capturedPayload: unknown;
    const notify = vi.fn((payload: unknown) => {
      capturedPayload = payload;
      return Promise.resolve(true);
    });

    globalThis.electron = {
      ...originalElectron,
      connection: {
        whoAmI: () => ({
          connectionId: CONN_A,
          generation: GEN_1,
          serviceId: HOST_A,
          kind: 'selfhost',
          apiOrigin: 'https://alpha.example.com',
        }),
        create: vi.fn(),
        activate: vi.fn(),
        onGenerationChanged: vi.fn(() => () => {}),
        preferenceScope: vi.fn(),
      },
      presentation: {
        publish: vi.fn().mockResolvedValue(true),
        getSnapshot: vi.fn().mockResolvedValue({
          v: 1,
          services: [],
          communities: [],
          dms: [],
        }),
        activateTarget: vi.fn().mockResolvedValue(true),
        notify,
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn((cb: (event: PresentationNavigateEvent) => void) => {
          onNavigateCb = cb;
          return () => {
            onNavigateCb = null;
          };
        }),
      },
    } as unknown as typeof globalThis.electron;

    const { unmount } = renderHook(() => usePresentationSync());

    desktopNotificationService.notify({
      title: '#general',
      senderDisplayName: 'Bob',
      body: 'Hi',
      targetType: 'channel',
      targetId: 'ch-1',
      serverId: 'srv-9',
      senderId: 'user-2',
    });

    const validatedNotify = validatePresentationNotify(capturedPayload);
    expect(validatedNotify?.target).toEqual({
      kind: 'community',
      entityId: 'srv-9',
      channelId: 'ch-1',
    });

    const validatedNav = validatePresentationNavigateEvent({
      serviceId: HOST_A,
      kind: validatedNotify!.target!.kind,
      entityId: validatedNotify!.target!.entityId,
      ...(validatedNotify!.target!.channelId !== undefined
        ? { channelId: validatedNotify!.target!.channelId }
        : {}),
    });
    expect(validatedNav).not.toBeNull();

    act(() => {
      onNavigateCb?.(validatedNav!);
    });

    const nav = useNotificationNavigationStore.getState().pendingNavigation;
    expect(useServerStore.getState().activeServerId).toBe('srv-9');
    expect(nav).toEqual({
      type: 'channel',
      targetId: 'ch-1',
      serverId: 'srv-9',
    });

    // Simulate App.tsx consuming pendingNavigation
    if (nav?.type === 'channel' && nav.serverId && nav.targetId) {
      useChannelStore.getState().setActiveChannel(nav.targetId);
    }
    expect(useChannelStore.getState().activeChannelId).toBe('ch-1');

    unmount();
  });

  it('prefixes Web Notification fallback titles with self-hosted service label', () => {
    const MockNotification = vi.fn();
    vi.stubGlobal('Notification', MockNotification);
    _resetBootConnectionForTesting();
    globalThis.electron = {
      ...originalElectron,
      presentation: undefined,
      connection: {
        whoAmI: () => ({
          connectionId: CONN_A,
          generation: GEN_1,
          serviceId: HOST_A,
          kind: 'selfhost',
          apiOrigin: 'https://alpha.example.com',
        }),
        create: vi.fn(),
        activate: vi.fn(),
        onGenerationChanged: vi.fn(() => () => {}),
        preferenceScope: vi.fn(),
      },
    } as unknown as typeof globalThis.electron;

    usePresentationStore.getState().setSnapshot({
      v: 1,
      services: [
        {
          serviceId: HOST_A,
          kind: 'selfhost',
          label: 'Guild A',
          state: 'online',
          isForeground: true,
        },
      ],
      communities: [],
      dms: [],
    });

    desktopNotificationService.notify({
      title: 'Alice',
      senderDisplayName: 'Alice',
      body: 'Hello',
      targetType: 'dm',
      targetId: 'dm-1',
      senderId: 'u-1',
    });

    expect(MockNotification).toHaveBeenCalledWith('[Guild A] Alice', {
      body: 'Hello',
      silent: true,
    });
  });
});

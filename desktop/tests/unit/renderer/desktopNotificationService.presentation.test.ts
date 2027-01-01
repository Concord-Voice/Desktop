import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopNotificationService } from '../../../src/renderer/services/system/desktopNotificationService';
import { useNotificationStore } from '../../../src/renderer/stores/ui/notificationStore';
import { usePresentationStore } from '../../../src/renderer/stores/ui/presentationStore';
import { _resetBootConnectionForTesting } from '../../../src/renderer/services/system/bootConnection';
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

  it('maps channel notifications to community target', () => {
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
      target: { kind: 'community', entityId: 'srv-9' },
    });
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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopNotificationService } from '../../../src/renderer/services/system/desktopNotificationService';
import { useNotificationStore } from '../../../src/renderer/stores/ui/notificationStore';

describe('desktopNotificationService presentation bridge', () => {
  const originalElectron = globalThis.electron;

  beforeEach(() => {
    useNotificationStore.setState({ notificationContent: 'full' });
  });

  afterEach(() => {
    globalThis.electron = originalElectron;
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
});

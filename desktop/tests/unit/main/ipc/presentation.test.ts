// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent, WebContents } from 'electron';

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const notificationInstances: Array<{
    options: Record<string, unknown>;
    listeners: Map<string, Array<() => void>>;
    show: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    emit: (event: string) => void;
  }> = [];

  class MockNotification {
    static isSupported = () => true;
    options: Record<string, unknown>;
    listeners = new Map<string, Array<() => void>>();
    show = vi.fn();
    on = vi.fn((event: string, cb: () => void) => {
      const list = this.listeners.get(event) ?? [];
      list.push(cb);
      this.listeners.set(event, list);
      return this;
    });
    constructor(options: Record<string, unknown>) {
      this.options = options;
      notificationInstances.push(this);
    }
    emit(event: string) {
      for (const cb of this.listeners.get(event) ?? []) cb();
    }
  }

  return { handlers, notificationInstances, MockNotification };
});

vi.mock('electron', () => ({
  Notification: mocks.MockNotification,
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    }),
    handleOnce: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
  },
}));

import {
  _resetConnectionRegistryForTesting,
  advanceGeneration,
  bindSender,
  openConnection,
  registerService,
  setForeground,
} from '../../../../src/main/connectionRegistry';
import { _resetIpcRegistryForTesting } from '../../../../src/main/ipc/registry';
import {
  registerPresentationIpc,
  resetPresentationIpcForTesting,
} from '../../../../src/main/ipc/presentation';
import {
  PRESENTATION_ACTION,
  PRESENTATION_ACTIVATE_TARGET,
  PRESENTATION_GET_SNAPSHOT,
  PRESENTATION_NAVIGATE,
  PRESENTATION_NOTIFY,
  PRESENTATION_PUBLISH,
  PRESENTATION_ROUTE_ACTION,
  PRESENTATION_UPDATED,
  type PresentationSnapshot,
} from '../../../../src/shared/presentationIndex';

function makeWebContents(url = 'app://concord/index.html'): WebContents {
  const frame = { url, parent: null, isDestroyed: () => false };
  return {
    isDestroyed: () => false,
    mainFrame: frame,
    getURL: () => url,
    send: vi.fn(),
  } as unknown as WebContents;
}

function eventFor(wc: WebContents): IpcMainInvokeEvent {
  return {
    sender: wc,
    senderFrame: wc.mainFrame,
  } as unknown as IpcMainInvokeEvent;
}

describe('main/ipc/presentation', () => {
  const activateConnection = vi.fn(() => true);
  const focusShellWindow = vi.fn();
  const sendToConnection = vi.fn(() => true);
  const broadcast = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.notificationInstances.length = 0;
    _resetIpcRegistryForTesting();
    _resetConnectionRegistryForTesting();
    resetPresentationIpcForTesting();

    registerPresentationIpc({
      activateConnection,
      focusShellWindow,
      readServiceLabel: (service) => (service.kind === 'saas' ? 'Concord Voice' : 'Guild Alpha'),
      sendToConnection,
      broadcast,
    });
  });

  function setupTwoConnections() {
    const makeSession = () => ({}) as Electron.Session;
    const makeCustody = () => ({}) as never;
    const saasSvc = registerService('https://api.concordvoice.chat', {
      makeSession,
      makeCustody,
      isValidatedSelfHostedApiBase: () => true,
    });
    const hostSvc = registerService('https://alpha.example.com', {
      makeSession,
      makeCustody,
      isValidatedSelfHostedApiBase: () => true,
    });
    if (!saasSvc.ok || !hostSvc.ok) throw new Error('register failed');
    const saasWc = makeWebContents();
    const hostWc = makeWebContents();
    const saasConn = openConnection(saasSvc.service.serviceId, saasWc, null);
    const hostConn = openConnection(hostSvc.service.serviceId, hostWc, null);
    if (!saasConn.ok || !hostConn.ok) throw new Error('open failed');
    bindSender(saasWc, saasConn.record.connectionId, 'primary');
    bindSender(hostWc, hostConn.record.connectionId, 'primary');
    saasConn.record.state = 'ready';
    hostConn.record.state = 'ready';
    setForeground(saasConn.record.connectionId);
    return {
      saasSvc: saasSvc.service,
      hostSvc: hostSvc.service,
      saasWc,
      hostWc,
      hostConn: hostConn.record,
    };
  }

  it('accepts background publish, broadcasts snapshot, and refuses background activateTarget', () => {
    const { saasWc, hostWc, hostSvc, hostConn } = setupTwoConnections();
    const publish = mocks.handlers.get(PRESENTATION_PUBLISH)!;
    const getSnapshot = mocks.handlers.get(PRESENTATION_GET_SNAPSHOT)!;
    const activateTarget = mocks.handlers.get(PRESENTATION_ACTIVATE_TARGET)!;

    expect(
      publish(eventFor(hostWc), {
        v: 1,
        state: 'online',
        communities: [{ id: 'c1', name: 'Ops', unreadCount: 1, hasMention: false, muted: false }],
        dms: [],
      })
    ).toBe(true);
    expect(broadcast).toHaveBeenCalledWith(PRESENTATION_UPDATED, expect.anything());

    const snapshot = getSnapshot(eventFor(saasWc)) as PresentationSnapshot;
    expect(snapshot.communities).toHaveLength(1);
    expect(snapshot.communities[0].serviceId).toBe(hostSvc.serviceId);
    expect(snapshot.communities[0].serviceLabel).toBe('Guild Alpha');

    // Background view cannot call activateTarget.
    expect(
      activateTarget(eventFor(hostWc), {
        serviceId: hostSvc.serviceId,
        kind: 'community',
        entityId: 'c1',
      })
    ).toBe(false);
    expect(activateConnection).not.toHaveBeenCalled();

    // Foreground view can activate and route navigate to the owning connection.
    expect(
      activateTarget(eventFor(saasWc), {
        serviceId: hostSvc.serviceId,
        kind: 'community',
        entityId: 'c1',
      })
    ).toBe(true);
    expect(activateConnection).toHaveBeenCalledWith(hostSvc.serviceId);
    expect(sendToConnection).toHaveBeenCalledWith(
      { connectionId: hostConn.connectionId, generation: hostConn.generation },
      PRESENTATION_NAVIGATE,
      { serviceId: hostSvc.serviceId, kind: 'community', entityId: 'c1' }
    );
  });

  it('prefixes self-hosted notification titles and only activates on OS click', () => {
    const { hostWc, hostSvc, hostConn } = setupTwoConnections();
    const notify = mocks.handlers.get(PRESENTATION_NOTIFY)!;

    expect(
      notify(eventFor(hostWc), {
        v: 1,
        title: 'Alice',
        body: 'Ping',
        tag: 'dm:42',
        target: { kind: 'dm', entityId: '42' },
      })
    ).toBe(true);
    expect(mocks.notificationInstances).toHaveLength(1);
    const notif = mocks.notificationInstances[0];
    expect(notif.options.title).toBe('[Guild Alpha] Alice');
    expect(focusShellWindow).not.toHaveBeenCalled();
    expect(activateConnection).not.toHaveBeenCalled();

    notif.emit('click');
    expect(focusShellWindow).toHaveBeenCalledTimes(1);
    expect(activateConnection).toHaveBeenCalledWith(hostSvc.serviceId);
    expect(sendToConnection).toHaveBeenCalledWith(
      { connectionId: hostConn.connectionId, generation: hostConn.generation },
      PRESENTATION_NAVIGATE,
      { serviceId: hostSvc.serviceId, kind: 'dm', entityId: '42' }
    );
  });

  it('ignores a stale notification click after the owning connection generation advances', () => {
    const { hostWc, hostConn } = setupTwoConnections();
    const notify = mocks.handlers.get(PRESENTATION_NOTIFY)!;

    expect(
      notify(eventFor(hostWc), {
        v: 1,
        title: 'Alice',
        body: 'Old ping',
        tag: 'dm:42',
        target: { kind: 'dm', entityId: '42' },
      })
    ).toBe(true);
    const notif = mocks.notificationInstances[0];
    advanceGeneration(hostConn.connectionId, 'document');

    notif.emit('click');
    expect(focusShellWindow).not.toHaveBeenCalled();
    expect(activateConnection).not.toHaveBeenCalled();
    expect(sendToConnection).not.toHaveBeenCalled();
  });

  it('forwards optional channelId for community notification clicks and refuses dm channelId', () => {
    const { hostWc, hostSvc, hostConn } = setupTwoConnections();
    const notify = mocks.handlers.get(PRESENTATION_NOTIFY)!;

    // Community notification with channelId forwards it on OS click.
    expect(
      notify(eventFor(hostWc), {
        v: 1,
        title: '#general',
        body: 'Hi',
        tag: 'channel:ch-1',
        target: { kind: 'community', entityId: 'srv-9', channelId: 'ch-1' },
      })
    ).toBe(true);
    mocks.notificationInstances[0].emit('click');
    expect(sendToConnection).toHaveBeenCalledWith(
      { connectionId: hostConn.connectionId, generation: hostConn.generation },
      PRESENTATION_NAVIGATE,
      { serviceId: hostSvc.serviceId, kind: 'community', entityId: 'srv-9', channelId: 'ch-1' }
    );

    // Community notification without channelId omits channelId.
    sendToConnection.mockClear();
    expect(
      notify(eventFor(hostWc), {
        v: 1,
        title: 'Guild',
        body: 'Ping',
        tag: 'channel:srv-9',
        target: { kind: 'community', entityId: 'srv-9' },
      })
    ).toBe(true);
    mocks.notificationInstances[1].emit('click');
    const emitted = sendToConnection.mock.calls[0][2] as Record<string, unknown>;
    expect(emitted).toEqual({ serviceId: hostSvc.serviceId, kind: 'community', entityId: 'srv-9' });
    expect('channelId' in emitted).toBe(false);

    // DM notification with channelId is refused with no Notification created.
    expect(
      notify(eventFor(hostWc), {
        v: 1,
        title: 'Alice',
        body: 'Bad',
        tag: 'dm:42',
        target: { kind: 'dm', entityId: '42', channelId: 'ch-1' },
      })
    ).toBe(false);
    expect(mocks.notificationInstances).toHaveLength(2);
  });

  it('routes presentation:routeAction from foreground to a live target with optional code', () => {
    const { saasWc, hostWc, hostSvc, hostConn } = setupTwoConnections();
    const routeAction = mocks.handlers.get(PRESENTATION_ROUTE_ACTION)!;

    // Background view is refused.
    expect(
      routeAction(eventFor(hostWc), {
        serviceId: hostSvc.serviceId,
        action: 'create-server',
      })
    ).toBe(false);
    expect(activateConnection).not.toHaveBeenCalled();

    // Invalid payload is refused.
    expect(
      routeAction(eventFor(saasWc), {
        serviceId: hostSvc.serviceId,
        action: 'not-an-action',
      })
    ).toBe(false);
    expect(activateConnection).not.toHaveBeenCalled();

    // `code` is rejected for `create-server`.
    expect(
      routeAction(eventFor(saasWc), {
        serviceId: hostSvc.serviceId,
        action: 'create-server',
        code: 'AbCd2345',
      })
    ).toBe(false);
    expect(activateConnection).not.toHaveBeenCalled();

    // Valid target activates and sends presentation:action with code prefill.
    expect(
      routeAction(eventFor(saasWc), {
        serviceId: hostSvc.serviceId,
        action: 'join-server',
        code: 'cvci1.11111111-1111-4111-8111-111111111111.my-guild',
      })
    ).toBe(true);
    expect(activateConnection).toHaveBeenCalledWith(hostSvc.serviceId);
    expect(sendToConnection).toHaveBeenCalledWith(
      { connectionId: hostConn.connectionId, generation: hostConn.generation },
      PRESENTATION_ACTION,
      {
        serviceId: hostSvc.serviceId,
        action: 'join-server',
        code: 'cvci1.11111111-1111-4111-8111-111111111111.my-guild',
      }
    );

    // Disposed target is refused.
    sendToConnection.mockClear();
    activateConnection.mockClear();
    hostConn.state = 'disposed';
    expect(
      routeAction(eventFor(saasWc), {
        serviceId: hostSvc.serviceId,
        action: 'create-server',
      })
    ).toBe(false);
    expect(activateConnection).not.toHaveBeenCalled();
    expect(sendToConnection).not.toHaveBeenCalled();
  });
});

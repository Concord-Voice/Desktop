// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent, WebContents } from 'electron';

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const notificationInstances: Array<{
    options: Record<string, unknown>;
    listeners: Map<string, Array<() => void>>;
    show: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    emit: (event: string) => void;
  }> = [];

  class MockNotification {
    static isSupported = () => true;
    options: Record<string, unknown>;
    listeners = new Map<string, Array<() => void>>();
    show = vi.fn();
    close = vi.fn();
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
  clearPresentationForConnection,
  registerPresentationIpc,
  resetPresentationIpcForTesting,
} from '../../../../src/main/ipc/presentation';
import {
  PRESENTATION_ACTION,
  PRESENTATION_ACTIVATE_TARGET,
  PRESENTATION_CLEAR,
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
    const custodyStateByOrigin = new Map<
      string,
      { credentialOwner: number | null; pendingE2EEUnlock: boolean }
    >();
    const makeCustody = (serviceId: string) => {
      const state = { credentialOwner: 1 as number | null, pendingE2EEUnlock: false };
      custodyStateByOrigin.set(serviceId, state);
      return {
        getCredentialCustodyState: () => state,
      } as never;
    };
    const saasSvc = registerService('https://api.concordvoice.chat', {
      makeSession,
      makeCustody: () => makeCustody('saas'),
      isValidatedSelfHostedApiBase: () => true,
    });
    const hostSvc = registerService('https://alpha.example.com', {
      makeSession,
      makeCustody: () => makeCustody('host'),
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
      saasConn: saasConn.record,
      hostConn: hostConn.record,
      setCredentialOwner: (which: 'saas' | 'host', owner: number | null) => {
        const state = custodyStateByOrigin.get(which);
        if (state) state.credentialOwner = owner;
      },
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

  it('clears connection A entries and broadcasts when connection A signs out (credential-end)', () => {
    const { saasSvc, hostSvc, saasWc, hostWc, saasConn } = setupTwoConnections();
    const publish = mocks.handlers.get(PRESENTATION_PUBLISH)!;
    const getSnapshot = mocks.handlers.get(PRESENTATION_GET_SNAPSHOT)!;

    expect(
      publish(eventFor(saasWc), {
        v: 1,
        state: 'online',
        communities: [
          { id: 'a-c1', name: 'SaaS Guild', unreadCount: 1, hasMention: false, muted: false },
        ],
        dms: [
          {
            id: 'a-dm1',
            name: 'Alice',
            unreadCount: 2,
            hasMention: false,
            muted: false,
            lastActivityMs: 200,
            isGroup: false,
          },
        ],
      })
    ).toBe(true);
    expect(
      publish(eventFor(hostWc), {
        v: 1,
        state: 'online',
        communities: [
          { id: 'b-c1', name: 'Host Guild', unreadCount: 0, hasMention: false, muted: false },
        ],
        dms: [
          {
            id: 'b-dm1',
            name: 'Bob',
            unreadCount: 1,
            hasMention: false,
            muted: false,
            lastActivityMs: 100,
            isGroup: false,
          },
        ],
      })
    ).toBe(true);

    const before = getSnapshot(eventFor(hostWc)) as PresentationSnapshot;
    expect(before.services.map((s) => s.serviceId)).toContain(saasSvc.serviceId);
    expect(before.services.map((s) => s.serviceId)).toContain(hostSvc.serviceId);
    expect(before.communities.map((c) => c.serviceId)).toContain(saasSvc.serviceId);
    expect(before.dms.map((d) => d.serviceId)).toContain(saasSvc.serviceId);

    broadcast.mockClear();
    advanceGeneration(saasConn.connectionId, 'credential-end');

    expect(broadcast).toHaveBeenCalledWith(
      PRESENTATION_UPDATED,
      expect.objectContaining({
        services: [expect.objectContaining({ serviceId: hostSvc.serviceId })],
        communities: [expect.objectContaining({ serviceId: hostSvc.serviceId, id: 'b-c1' })],
        dms: [expect.objectContaining({ serviceId: hostSvc.serviceId, id: 'b-dm1' })],
      })
    );

    const after = getSnapshot(eventFor(hostWc)) as PresentationSnapshot;
    expect(after.services.filter((s) => s.serviceId === saasSvc.serviceId)).toEqual([]);
    expect(after.communities.filter((c) => c.serviceId === saasSvc.serviceId)).toEqual([]);
    expect(after.dms.filter((d) => d.serviceId === saasSvc.serviceId)).toEqual([]);
    expect(after.services.map((s) => s.serviceId)).toEqual([hostSvc.serviceId]);
    expect(after.communities.map((c) => c.id)).toEqual(['b-c1']);
    expect(after.dms.map((d) => d.id)).toEqual(['b-dm1']);
  });

  it('closes active notifications on credential-end without resetting publish rate limits', () => {
    const { saasWc, saasConn } = setupTwoConnections();
    const notify = mocks.handlers.get(PRESENTATION_NOTIFY)!;
    const publish = mocks.handlers.get(PRESENTATION_PUBLISH)!;

    expect(
      notify(eventFor(saasWc), {
        v: 1,
        title: 'Alice',
        body: 'Ping',
        tag: 'dm:1',
        target: { kind: 'dm', entityId: '1' },
      })
    ).toBe(true);
    const notif = mocks.notificationInstances[0];

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
      const payload = { v: 1, state: 'online', communities: [], dms: [] };
      let allowedBefore = 0;
      for (let i = 0; i < 25; i++) {
        if (publish(eventFor(saasWc), payload) === true) allowedBefore++;
      }
      expect(allowedBefore).toBe(20);

      advanceGeneration(saasConn.connectionId, 'credential-end');
      expect(notif.close).toHaveBeenCalledTimes(1);

      // Rate-limit bucket must persist across sign-out so a live view cannot reset it.
      expect(publish(eventFor(saasWc), payload)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles presentation:clear strictly for the calling connection and suppresses duplicate broadcasts', () => {
    const { saasSvc, hostSvc, saasWc, hostWc } = setupTwoConnections();
    const publish = mocks.handlers.get(PRESENTATION_PUBLISH)!;
    const clear = mocks.handlers.get(PRESENTATION_CLEAR)!;
    const getSnapshot = mocks.handlers.get(PRESENTATION_GET_SNAPSHOT)!;
    const notify = mocks.handlers.get(PRESENTATION_NOTIFY)!;

    publish(eventFor(saasWc), {
      v: 1,
      state: 'online',
      communities: [
        { id: 'a-c1', name: 'SaaS Guild', unreadCount: 0, hasMention: false, muted: false },
      ],
      dms: [],
    });
    publish(eventFor(hostWc), {
      v: 1,
      state: 'online',
      communities: [
        { id: 'b-c1', name: 'Host Guild', unreadCount: 0, hasMention: false, muted: false },
      ],
      dms: [],
    });
    notify(eventFor(hostWc), {
      v: 1,
      title: 'Bob',
      body: 'Hello',
      tag: 'dm:2',
    });
    const hostNotif = mocks.notificationInstances[0];

    broadcast.mockClear();
    expect(clear(eventFor(hostWc))).toBe(true);
    expect(hostNotif.close).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledTimes(1);

    const after = getSnapshot(eventFor(saasWc)) as PresentationSnapshot;
    expect(after.services.map((s) => s.serviceId)).toEqual([saasSvc.serviceId]);
    expect(after.services.filter((s) => s.serviceId === hostSvc.serviceId)).toEqual([]);

    // Repeated clear must not emit a duplicate broadcast.
    broadcast.mockClear();
    expect(clear(eventFor(hostWc))).toBe(true);
    expect(broadcast).not.toHaveBeenCalled();

    // Clicking a notification after presentation:clear must be ignored even if generation did not advance.
    hostNotif.emit('click');
    expect(focusShellWindow).not.toHaveBeenCalled();
    expect(activateConnection).not.toHaveBeenCalled();
    expect(sendToConnection).not.toHaveBeenCalled();
  });

  it('clearPresentationForConnection removes entries and broadcasts idempotently', () => {
    const { saasSvc, hostSvc, saasWc, hostWc, saasConn } = setupTwoConnections();
    const publish = mocks.handlers.get(PRESENTATION_PUBLISH)!;
    const getSnapshot = mocks.handlers.get(PRESENTATION_GET_SNAPSHOT)!;

    publish(eventFor(saasWc), {
      v: 1,
      state: 'online',
      communities: [
        { id: 'a-c1', name: 'SaaS Guild', unreadCount: 1, hasMention: false, muted: false },
      ],
      dms: [],
    });
    publish(eventFor(hostWc), {
      v: 1,
      state: 'online',
      communities: [
        { id: 'b-c1', name: 'Host Guild', unreadCount: 0, hasMention: false, muted: false },
      ],
      dms: [],
    });

    broadcast.mockClear();
    expect(clearPresentationForConnection(saasConn.connectionId)).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);
    const snap = getSnapshot(eventFor(hostWc)) as PresentationSnapshot;
    expect(snap.services.map((s) => s.serviceId)).toEqual([hostSvc.serviceId]);
    expect(snap.services.filter((s) => s.serviceId === saasSvc.serviceId)).toEqual([]);

    broadcast.mockClear();
    expect(clearPresentationForConnection(saasConn.connectionId)).toBe(false);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('keeps connection A entries across token refresh and cancelled navigation', () => {
    const { saasSvc, hostWc, saasWc, saasConn } = setupTwoConnections();
    const publish = mocks.handlers.get(PRESENTATION_PUBLISH)!;
    const getSnapshot = mocks.handlers.get(PRESENTATION_GET_SNAPSHOT)!;

    publish(eventFor(saasWc), {
      v: 1,
      state: 'online',
      communities: [
        { id: 'a-c1', name: 'SaaS Guild', unreadCount: 1, hasMention: false, muted: false },
      ],
      dms: [],
    });

    broadcast.mockClear();
    // Cancelled navigation emits `document` (or nothing); credential-start precedes new auth.
    advanceGeneration(saasConn.connectionId, 'document');
    advanceGeneration(saasConn.connectionId, 'credential-start');
    // Token refresh rotates in-place and emits no credential-end event.
    expect(broadcast).not.toHaveBeenCalled();

    const snap = getSnapshot(eventFor(hostWc)) as PresentationSnapshot;
    expect(snap.services.map((s) => s.serviceId)).toEqual([saasSvc.serviceId]);
    expect(snap.communities.map((c) => c.id)).toEqual(['a-c1']);
  });

  it('refuses presentation:publish when the sender has no live credential in custody', () => {
    const { saasSvc, hostSvc, saasWc, hostWc, setCredentialOwner } = setupTwoConnections();
    const publish = mocks.handlers.get(PRESENTATION_PUBLISH)!;
    const getSnapshot = mocks.handlers.get(PRESENTATION_GET_SNAPSHOT)!;

    expect(
      publish(eventFor(saasWc), {
        v: 1,
        state: 'online',
        communities: [
          { id: 'a-c1', name: 'SaaS Guild', unreadCount: 0, hasMention: false, muted: false },
        ],
        dms: [],
      })
    ).toBe(true);

    setCredentialOwner('host', null);
    broadcast.mockClear();

    expect(
      publish(eventFor(hostWc), {
        v: 1,
        state: 'offline',
        communities: [
          { id: 'b-c1', name: 'Host Guild', unreadCount: 0, hasMention: false, muted: false },
        ],
        dms: [],
      })
    ).toBe(false);
    expect(broadcast).not.toHaveBeenCalled();

    const snap = getSnapshot(eventFor(saasWc)) as PresentationSnapshot;
    expect(snap.services.map((s) => s.serviceId)).toEqual([saasSvc.serviceId]);
    expect(snap.services.filter((s) => s.serviceId === hostSvc.serviceId)).toEqual([]);
  });
});

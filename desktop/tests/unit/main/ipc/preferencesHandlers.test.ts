import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConnectionId,
  Generation,
  ServiceId,
} from '../../../../src/shared/connectionIdentity';

const registered = new Map<
  string,
  { cls: string; handler: (sender: unknown, event: unknown, ...args: unknown[]) => unknown }
>();

vi.mock('../../../../src/main/ipc/registry', () => ({
  registerIpc: (
    channel: string,
    cls: string,
    handler: (sender: unknown, event: unknown, ...args: unknown[]) => unknown
  ) => {
    registered.set(channel, { cls, handler });
  },
}));

vi.mock('../../../../src/main/connectionRegistry', () => ({
  liveConnections: () => [
    {
      connectionId: 'conn-1' as ConnectionId,
      serviceId: 'saas' as ServiceId,
      generation: 1 as Generation,
      state: 'live',
    },
    {
      connectionId: 'conn-2' as ConnectionId,
      serviceId: 'selfhost-1111111111111111' as ServiceId,
      generation: 2 as Generation,
      state: 'live',
    },
  ],
  refOf: (r: { connectionId: ConnectionId; generation: Generation }) => ({
    connectionId: r.connectionId,
    generation: r.generation,
  }),
}));

vi.mock('../../../../src/main/preferencesStore', () => ({
  getClientGlobalPreferences: () => ({ schemaVersion: 1, revision: 1, updatedAt: null, patch: {} }),
  updateClientGlobalPreferences: vi.fn(() => ({
    status: 'ok',
    snapshot: { schemaVersion: 1, revision: 2, updatedAt: null, patch: {} },
  })),
  readServicePreferences: vi.fn(() => ({ status: 'default', document: { revision: 0 } })),
  writeServicePreferences: vi.fn(() => ({ status: 'ok', document: { revision: 1 } })),
  previewServicePreferenceCopy: vi.fn(() => ({ status: 'ok', preview: { direction: 'a -> b' } })),
  applyServicePreferenceCopy: vi.fn(() => ({ status: 'ok', document: { revision: 1 } })),
}));

import {
  PREFERENCES_GLOBAL_UPDATED,
  PREFERENCES_OPEN_SECTION,
  registerPreferencesHandlers,
} from '../../../../src/main/ipc/preferencesHandlers';
import { CHANNEL_CLASSES } from '../../../../src/main/ipc/channelClassification';

describe('preferencesHandlers (Self-Hosted#113, contract v59)', () => {
  const broadcast = vi.fn();
  const sendToConnection = vi.fn(() => true);
  const activateConnection = vi.fn(() => true);

  beforeEach(() => {
    registered.clear();
    vi.clearAllMocks();
    const saasService = {
      serviceId: 'saas' as ServiceId,
      kind: 'saas' as const,
      origin: 'https://api.concordvoice.chat',
      dirKey: '',
      custody: { getAccountKey: () => '1111111111111111' },
    };
    const hostService = {
      serviceId: 'selfhost-1111111111111111' as ServiceId,
      kind: 'selfhost' as const,
      origin: 'https://host.example.org',
      dirKey: '1111111111111111111111111111111111111111111111111111111111111111',
      custody: { getAccountKey: () => '2222222222222222' },
    };
    registerPreferencesHandlers({
      userDataRoot: () => '/tmp/unused',
      dirKeyForService: (s) => s.dirKey,
      labelForService: (s) => (s.kind === 'saas' ? 'Concord Voice' : 'Host A'),
      activateConnection,
      openApproved: async () => ({ status: 'opened' }),
      sendToConnection,
      broadcast,
      getService: (id) => (id === 'saas' ? saasService : hostService) as never,
    });
  });

  it('registers every channel with its checked-in admission class', () => {
    for (const [channel, entry] of registered.entries()) {
      expect(CHANNEL_CLASSES[channel]).toBe(entry.cls);
    }
    expect(registered.size).toBe(8);
  });

  it('broadcasts global updates and switches Settings sections on live targets', async () => {
    const update = registered.get('preferences:updateGlobal')!.handler;
    update({}, {}, { 'settingsStore.appearance': { theme: 'dark' } });
    expect(broadcast).toHaveBeenCalledWith(PREFERENCES_GLOBAL_UPDATED, expect.any(Object));

    const switcher = registered.get('preferences:switchSettingsConnection')!.handler;
    expect(
      await switcher({}, {}, { serviceId: 'selfhost-1111111111111111', section: 'privacy' })
    ).toBe(true);
    expect(activateConnection).toHaveBeenCalledWith('selfhost-1111111111111111');
    expect(sendToConnection).toHaveBeenCalledWith(
      { connectionId: 'conn-2', generation: 2 },
      PREFERENCES_OPEN_SECTION,
      { section: 'privacy', generation: 2 }
    );
    expect(
      await switcher({}, {}, { serviceId: 'selfhost-1111111111111111', section: 'bogus' })
    ).toBe(false);
  });

  it('refuses signed-out connection-bound service preference reads/writes', () => {
    const signedOutSender = {
      record: { connectionId: 'conn-1', serviceId: 'saas', generation: 1, state: 'live' },
      service: {
        serviceId: 'saas',
        dirKey: '',
        custody: { getAccountKey: () => null },
      },
    };
    expect(registered.get('preferences:readService')!.handler(signedOutSender, {})).toEqual({
      status: 'rejected',
      reason: 'signed-out',
    });
    expect(registered.get('preferences:writeService')!.handler(signedOutSender, {}, {})).toEqual({
      status: 'rejected',
      reason: 'signed-out',
    });
  });
});

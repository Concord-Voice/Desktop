// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  SAAS_SERVICE_ID,
  type ConnectionId,
  type Generation,
  type ServiceId,
} from '@/shared/connectionIdentity';

const registered = new Map<string, (...args: unknown[]) => unknown>();
let currentFgId: ConnectionId | null = 'saasconnabcdefghijklmn' as ConnectionId;
const saasConnId = 'saasconnabcdefghijklmn' as ConnectionId;
const selfConnId = 'selfconnabcdefghijklmn' as ConnectionId;
const SELF_ORIGIN = 'https://voice.example.com';
const SELF_ID = 'selfhost-0123456789abcdef' as ServiceId;

const mockService = {
  serviceId: SELF_ID,
  kind: 'selfhost' as const,
  origin: SELF_ORIGIN,
  dirKey: 'abc',
  session: {},
  custody: {
    getCredentialCustodyState: vi.fn(() => ({ credentialOwner: 7, pendingE2EEUnlock: false })),
    performLogout: vi.fn().mockResolvedValue(undefined),
    clearTokens: vi.fn(),
    stopProactiveRefresh: vi.fn(),
  },
};
const liveList = [
  {
    connectionId: saasConnId,
    serviceId: SAAS_SERVICE_ID,
    generation: 1 as Generation,
    state: 'ready' as const,
  },
  {
    connectionId: selfConnId,
    serviceId: SELF_ID,
    generation: 1 as Generation,
    state: 'ready' as const,
  },
];

const unregisterService = vi.fn();

vi.mock('@/main/ipc/registry', () => ({
  registerIpc: (channel: string, _cls: string, handler: (...args: unknown[]) => unknown) => {
    registered.set(channel, handler);
  },
}));
vi.mock('@/main/selfHostedProfile', () => ({
  serviceIdForApiBase: (origin: string) =>
    origin === 'https://api.concordvoice.chat' ? SAAS_SERVICE_ID : SELF_ID,
}));
vi.mock('@/main/connectionRegistry', () => ({
  MAX_LIVE_CONNECTIONS: 4,
  foreground: () => liveList.find((r) => r.connectionId === currentFgId) ?? null,
  liveConnections: () => liveList,
  getService: (id: ServiceId) => (id === SELF_ID ? mockService : undefined),
  unregisterService: (id: ServiceId) => unregisterService(id),
}));

import {
  registerConnectionCatalogHandlers,
  type ConnectionCatalogDeps,
} from '@/main/ipc/connectionCatalogHandlers';
import type { ConnectionSender } from '@/main/ipc/connectionSender';

const sender = {
  ref: { connectionId: saasConnId, generation: 1 as Generation },
  service: { serviceId: SAAS_SERVICE_ID, kind: 'saas', origin: 'https://api.concordvoice.chat' },
} as unknown as ConnectionSender;

function makeDeps(overrides: Partial<ConnectionCatalogDeps> = {}): ConnectionCatalogDeps {
  return {
    listApprovals: () => [
      {
        origin: SELF_ORIGIN,
        approvedAt: '2026-12-29T00:00:00.000Z',
        lastSeenAddress: '203.0.113.10',
        tierAtApproval: 'public',
        displayName: 'Example Voice',
      },
    ],
    isValidatedOrigin: () => true,
    firstPartyOrigin: () => 'https://api.concordvoice.chat',
    getPersistedConnections: () => [
      {
        serviceId: SELF_ID,
        origin: SELF_ORIGIN,
        addedAt: '2026-12-29T00:00:00.000Z',
        lastForegroundAt: null,
      },
    ],
    readProfileLabel: () => 'Home Lab',
    writeProfileLabel: vi.fn(() => true),
    hasPersistedRememberedSession: (origin) => origin === SELF_ORIGIN,
    clearProfileCustodyFiles: vi.fn(),
    evictCustody: vi.fn(),
    revokeApproval: vi.fn(() => true),
    removePersistedConnection: vi.fn().mockResolvedValue(undefined),
    clearActiveProfileIfOrigin: vi.fn(),
    removeProfileDir: vi.fn(),
    forgetAccounts: vi.fn(),
    disposeConnectionView: vi.fn(),
    activateConnection: vi.fn(() => true),
    openApproved: vi.fn().mockResolvedValue({ status: 'opened', serviceId: SELF_ID }),
    confirmForget: vi.fn().mockResolvedValue(true),
    checkReachability: vi.fn().mockResolvedValue({
      status: 'ok',
      serviceId: SELF_ID,
      cached: false,
      reachability: {
        status: 'reachable',
        checkedAt: '2026-12-29T00:00:00.000Z',
        nextAllowedAt: 0,
      },
    }),
    getCachedReachability: () => null,
    clearReachability: vi.fn(),
    isCreateInFlight: () => false,
    isOpenerCurrent: () => true,
    ...overrides,
  };
}

describe('connectionCatalogHandlers (Desktop#88)', () => {
  beforeEach(() => {
    registered.clear();
    vi.clearAllMocks();
    currentFgId = saasConnId;
  });

  it('lists SaaS plus approved self-hosted entries without tokens or PII', () => {
    registerConnectionCatalogHandlers(makeDeps());
    const result = registered.get('connection:list')!(sender, {}) as {
      status: string;
      entries: Array<Record<string, unknown>>;
    };
    expect(result.status).toBe('ok');
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({ serviceId: SAAS_SERVICE_ID, kind: 'saas' });
    expect(result.entries[1]).toMatchObject({
      serviceId: SELF_ID,
      origin: SELF_ORIGIN,
      label: 'Home Lab',
      persistence: 'remembered',
      hasActiveSession: true,
    });
    expect(Object.keys(result.entries[1]!)).not.toContain('accessToken');
    expect(Object.keys(result.entries[1]!)).not.toContain('accountKey');
  });

  it('refuses SaaS and invalid labels on connection:setLabel and sanitizes valid labels', () => {
    const deps = makeDeps();
    registerConnectionCatalogHandlers(deps);
    const setLabel = registered.get('connection:setLabel')!;

    expect(setLabel(sender, {}, { serviceId: SAAS_SERVICE_ID, label: 'Nope' })).toEqual({
      status: 'rejected',
      reason: 'not-approved',
    });
    expect(setLabel(sender, {}, { serviceId: SELF_ID, label: 123 })).toEqual({
      status: 'rejected',
      reason: 'invalid-label',
    });
    expect(setLabel(sender, {}, { serviceId: SELF_ID, label: '  Studio\u202e Voice  ' })).toEqual({
      status: 'ok',
      serviceId: SELF_ID,
    });
    expect(deps.writeProfileLabel).toHaveBeenCalledWith(SELF_ORIGIN, 'Studio Voice');
  });

  it('clears sign-in while keeping server approval on connection:clearSignIn', async () => {
    const deps = makeDeps();
    registerConnectionCatalogHandlers(deps);

    const res = await registered.get('connection:clearSignIn')!(sender, {}, SELF_ID);
    expect(res).toEqual({ status: 'ok', serviceId: SELF_ID });
    expect(mockService.custody.performLogout).toHaveBeenCalledTimes(1);
    expect(mockService.custody.clearTokens).toHaveBeenCalledTimes(1);
    expect(deps.clearProfileCustodyFiles).toHaveBeenCalledWith(SELF_ORIGIN);
    expect(deps.revokeApproval).not.toHaveBeenCalled();
  });

  it('enforces native confirmation and full teardown order on connection:forget', async () => {
    const cancelDeps = makeDeps({ confirmForget: vi.fn().mockResolvedValue(false) });
    registerConnectionCatalogHandlers(cancelDeps);
    const cancelled = await registered.get('connection:forget')!(sender, {}, SELF_ID);
    expect(cancelled).toEqual({ status: 'rejected', reason: 'cancelled' });
    expect(cancelDeps.revokeApproval).not.toHaveBeenCalled();

    currentFgId = selfConnId;
    const order: string[] = [];
    const deps = makeDeps({
      activateConnection: vi.fn(() => {
        order.push('activate-saas');
        return true;
      }),
      disposeConnectionView: vi.fn(() => order.push('dispose')),
      evictCustody: vi.fn(() => order.push('evict-custody')),
      clearProfileCustodyFiles: vi.fn(() => order.push('clear-files')),
      revokeApproval: vi.fn(() => {
        order.push('revoke');
        return true;
      }),
      forgetAccounts: vi.fn(() => order.push('forget-accounts')),
      removePersistedConnection: vi.fn(async () => {
        order.push('remove-persisted');
      }),
      clearReachability: vi.fn(() => order.push('clear-reachability')),
      clearActiveProfileIfOrigin: vi.fn(() => order.push('clear-active')),
      removeProfileDir: vi.fn(() => order.push('remove-dir')),
    });
    registerConnectionCatalogHandlers(deps);

    const res = await registered.get('connection:forget')!(sender, {}, SELF_ID);
    expect(res).toEqual({ status: 'ok', serviceId: SELF_ID });
    expect(order).toEqual([
      'activate-saas',
      'dispose',
      'evict-custody',
      'clear-files',
      'revoke',
      'forget-accounts',
      'remove-persisted',
      'clear-reachability',
      'clear-active',
      'remove-dir',
    ]);
    expect(unregisterService).toHaveBeenCalledWith(SELF_ID);
  });

  it('rejects invalid serviceId on connection:checkReachability', async () => {
    const deps = makeDeps();
    registerConnectionCatalogHandlers(deps);
    const res = await registered.get('connection:checkReachability')!(sender, {}, 'https://bad');
    expect(res).toEqual({ status: 'rejected', reason: 'invalid-service' });
    expect(deps.checkReachability).not.toHaveBeenCalled();
  });

  it('re-checks isCreateInFlight after forget confirmation dialog returns', async () => {
    let createInFlight = false;
    const deps = makeDeps({
      isCreateInFlight: vi.fn(() => createInFlight),
      confirmForget: vi.fn(async () => {
        createInFlight = true;
        return true;
      }),
    });
    registerConnectionCatalogHandlers(deps);
    const res = await registered.get('connection:forget')!(sender, {}, SELF_ID);
    expect(res).toEqual({ status: 'rejected', reason: 'busy' });
    expect(deps.revokeApproval).not.toHaveBeenCalled();
  });
});

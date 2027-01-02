import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  padVaultPlaintext,
  type ConnectionVaultDescriptor,
} from '../../../src/shared/connectionVault';

const SERVICE_UUID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const USER_B_ID = '33333333-3333-4333-8333-333333333333';
const NOW = '2027-01-01T12:00:00.000Z';

const { mockApiFetch, mockBootConnection } = vi.hoisted(() => ({
  mockApiFetch: vi.fn(),
  mockBootConnection: vi.fn(() => ({ mode: 'legacy' })),
}));
let mockInitialized = true;
let mockPrefsKey: CryptoKey;

vi.mock('../../../src/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

vi.mock('../../../src/renderer/services/system/bootConnection', () => ({
  bootConnection: () => mockBootConnection(),
}));

vi.mock('../../../src/renderer/services/e2ee/e2eeService', async () => {
  const { openNonmediaTextEnvelope, sealNonmediaTextEnvelope } =
    await import('../../../src/renderer/utils/crypto/nonmediaEnvelope');
  return {
    e2eeService: {
      get isInitialized() {
        return mockInitialized;
      },
      sealNonmediaBlob: (
        purpose: 'connection_vault',
        serviceUuid: string,
        userId: string,
        plaintext: Uint8Array,
        keyOverride?: CryptoKey
      ) =>
        sealNonmediaTextEnvelope('b1', plaintext, keyOverride ?? mockPrefsKey, {
          tag: 'blob-v1',
          fields: [serviceUuid, userId, purpose, 1],
        }),
      openNonmediaBlob: (
        purpose: 'connection_vault',
        serviceUuid: string,
        userId: string,
        envelope: string,
        keyOverride?: CryptoKey
      ) =>
        openNonmediaTextEnvelope('b1', envelope, keyOverride ?? mockPrefsKey, {
          tag: 'blob-v1',
          fields: [serviceUuid, userId, purpose, 1],
        }),
    },
  };
});

import {
  CONNECTION_VAULT_ENDPOINT,
  connectionVaultSyncService,
  resolveAuthorizedVaultContext,
  resolveVaultContext,
} from '../../../src/renderer/services/system/connectionVaultSync';
import { useUserStore } from '../../../src/renderer/stores/auth/userStore';
import { useClientConfigStore } from '../../../src/renderer/stores/ui/clientConfigStore';
import {
  DEVICE_MODE_STORAGE_PREFIX,
  LEGACY_OPT_IN_STORAGE_PREFIX,
  readDeviceVaultMode,
  useConnectionVaultStore,
  writeDeviceVaultMode,
} from '../../../src/renderer/stores/ui/connectionVaultStore';
import { sealNonmediaTextEnvelope } from '../../../src/renderer/utils/crypto/nonmediaEnvelope';

function entry(
  origin: string,
  label = 'Home',
  extras?: Partial<ConnectionVaultDescriptor>
): ConnectionVaultDescriptor {
  return {
    origin,
    displayName: 'Self Host',
    label,
    accountRef: null,
    addedAt: NOW,
    updatedAt: NOW,
    ...extras,
  };
}

function setEligibleState(
  instanceType: 'saas' | 'self-hosted' = 'saas',
  supported = true,
  userId = USER_ID
) {
  useUserStore.setState({
    user: { id: userId } as ReturnType<typeof useUserStore.getState>['user'],
  });
  useClientConfigStore.setState({
    serverCapabilities: {
      features: { connectionVaultSync: supported },
    } as ReturnType<typeof useClientConfigStore.getState>['serverCapabilities'],
    serviceDescriptor: {
      service: { id: SERVICE_UUID, instanceType },
      capabilities: {
        entitlementMode: instanceType === 'self-hosted' ? 'self-hosted-unlocked' : 'saas',
      },
    } as ReturnType<typeof useClientConfigStore.getState>['serviceDescriptor'],
  });
}

async function makeEnvelope(
  entries: ConnectionVaultDescriptor[],
  version: number,
  key = mockPrefsKey,
  userId = USER_ID
): Promise<string> {
  const padded = padVaultPlaintext({
    schemaVersion: 1,
    ownerUserId: userId,
    ownerServiceUuid: SERVICE_UUID,
    revision: version,
    updatedAt: NOW,
    entries,
  });
  return sealNonmediaTextEnvelope('b1', padded, key, {
    tag: 'blob-v1',
    fields: [SERVICE_UUID, userId, 'connection_vault', 1],
  });
}

describe('connectionVaultSyncService (Desktop#91 + Desktop#92)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    mockInitialized = true;
    mockPrefsKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    mockBootConnection.mockReturnValue({ mode: 'legacy' });
    connectionVaultSyncService.reset();
    setEligibleState('saas', true);
  });

  it('performs zero vault reads/writes/deletes in awaiting_choice and when ineligible', async () => {
    await connectionVaultSyncService.hydrateIfOptedIn();
    await connectionVaultSyncService.handleRemoteUpdate(3);
    expect(await connectionVaultSyncService.refreshFromCloud()).toBe(false);
    expect(await connectionVaultSyncService.syncNow([entry('https://a.example.org')])).toBe(false);
    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(false);
    await connectionVaultSyncService.resumeAfterRotation();
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(useConnectionVaultStore.getState().deviceMode).toBe('awaiting_choice');
    expect(useConnectionVaultStore.getState().status).toBe('awaiting_choice');
    expect(resolveAuthorizedVaultContext('read')).toBeNull();
    expect(resolveAuthorizedVaultContext('write')).toBeNull();
    expect(resolveAuthorizedVaultContext('delete')).toBeNull();

    // Corrupt persisted mode fails closed to awaiting_choice.
    localStorage.setItem(`${DEVICE_MODE_STORAGE_PREFIX}${SERVICE_UUID}:${USER_ID}`, 'bogus-mode');
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('awaiting_choice');

    // Self-hosted instances never touch the vault even if a local mode existed.
    writeDeviceVaultMode(SERVICE_UUID, USER_ID, 'restore_sync');
    setEligibleState('self-hosted', false);
    expect(resolveVaultContext()).toBeNull();
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(useConnectionVaultStore.getState().status).toBe('unavailable');
  });

  it('persists Start Fresh locally, survives restart, and blocks all vault operations', async () => {
    expect(connectionVaultSyncService.chooseStartFresh()).toBe(true);
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('start_fresh');
    expect(useConnectionVaultStore.getState().deviceMode).toBe('start_fresh');
    expect(useConnectionVaultStore.getState().status).toBe('start_fresh');

    // Simulate app restart: reset in-memory store, then re-hydrate.
    connectionVaultSyncService.reset();
    await connectionVaultSyncService.hydrateIfOptedIn();
    await connectionVaultSyncService.handleRemoteUpdate(10);
    expect(await connectionVaultSyncService.refreshFromCloud()).toBe(false);
    expect(await connectionVaultSyncService.syncNow([entry('https://local.example.org')])).toBe(
      false
    );
    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(false);
    await connectionVaultSyncService.resumeAfterRotation();

    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(useConnectionVaultStore.getState().deviceMode).toBe('start_fresh');
    expect(useConnectionVaultStore.getState().optedIn).toBe(false);
  });

  it('handles two-device Start Fresh -> explicit switch -> conflict/cancel -> non-destructive merge', async () => {
    const cloudEntries = [
      entry('https://server1.example.org', 'One'),
      entry('https://server2.example.org', 'Two'),
    ];
    const cloudEnvelope = await makeEnvelope(cloudEntries, 1);

    // Device B starts fresh with local Server 3.
    expect(connectionVaultSyncService.chooseStartFresh()).toBe(true);
    expect(mockApiFetch).not.toHaveBeenCalled();

    // Later explicit switch reads remote first; non-empty local library enters conflict with 0 PUTs.
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: cloudEnvelope, version: 1, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    const localThree = [entry('https://server3.example.org', 'Three')];
    expect(await connectionVaultSyncService.chooseRestoreExistingConnections(localThree)).toBe(
      false
    );
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(useConnectionVaultStore.getState().status).toBe('conflict');
    expect(useConnectionVaultStore.getState().pendingTransitionFrom).toBe('start_fresh');
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('start_fresh');

    // Cancel returns cleanly to Start Fresh with zero writes.
    connectionVaultSyncService.cancelPendingModeTransition();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(useConnectionVaultStore.getState().deviceMode).toBe('start_fresh');
    expect(useConnectionVaultStore.getState().status).toBe('start_fresh');
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('start_fresh');

    // Retry switch and merge all three non-destructively.
    mockApiFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            connection_vault: { encrypted_data: cloudEnvelope, version: 1, updated_at: NOW },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 2 }), { status: 200 }));
    expect(await connectionVaultSyncService.chooseRestoreExistingConnections(localThree)).toBe(
      false
    );
    expect(await connectionVaultSyncService.resolveConflict('merge', localThree)).toBe(true);
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('restore_sync');
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(2);
    expect(
      useConnectionVaultStore
        .getState()
        .entries.map((e) => e.origin)
        .sort()
    ).toEqual([
      'https://server1.example.org',
      'https://server2.example.org',
      'https://server3.example.org',
    ]);
  });

  it('restores onto an empty local library with zero PUTs and refuses empty overwrites', async () => {
    const cloudEntries = [entry('https://restored.example.org', 'Restored')];
    const cloudEnvelope = await makeEnvelope(cloudEntries, 3);
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: cloudEnvelope, version: 3, updated_at: NOW },
        }),
        { status: 200 }
      )
    );

    expect(await connectionVaultSyncService.chooseRestoreExistingConnections([])).toBe(true);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0][1].method).toBe('GET');
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('restore_sync');
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(3);
    expect(useConnectionVaultStore.getState().entries.map((e) => e.origin)).toEqual([
      'https://restored.example.org',
    ]);

    // Empty local library cannot overwrite cloud in conflict state.
    useConnectionVaultStore.getState().applyConflict(cloudEntries, 3);
    expect(await connectionVaultSyncService.resolveConflict('overwrite-remote', [])).toBe(false);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);

    // Absent remote on initial restore makes zero PUTs, and syncNow([]) makes zero PUTs.
    connectionVaultSyncService.reset();
    localStorage.clear();
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
    );
    expect(await connectionVaultSyncService.chooseRestoreExistingConnections([])).toBe(true);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('restore_sync');
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(0);
    expect(await connectionVaultSyncService.syncNow([])).toBe(false);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  it('isolates mode and vault data across CVNet account switches', async () => {
    const userAEnvelope = await makeEnvelope([entry('https://user-a.example.org')], 2);
    writeDeviceVaultMode(SERVICE_UUID, USER_ID, 'restore_sync');
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: userAEnvelope, version: 2, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(useConnectionVaultStore.getState().entries).toHaveLength(1);

    // Switch to User B: store resets and User B starts in awaiting_choice with zero reads.
    connectionVaultSyncService.reset();
    setEligibleState('saas', true, USER_B_ID);
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(useConnectionVaultStore.getState().deviceMode).toBe('awaiting_choice');
    expect(useConnectionVaultStore.getState().entries).toHaveLength(0);
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('restore_sync');
    expect(readDeviceVaultMode(SERVICE_UUID, USER_B_ID)).toBe('awaiting_choice');
  });

  it('migrates legacy #91 opt-in once and clears it when choosing Start Fresh', async () => {
    localStorage.setItem(`${LEGACY_OPT_IN_STORAGE_PREFIX}${USER_ID}`, '1');
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('restore_sync');

    expect(connectionVaultSyncService.chooseStartFresh()).toBe(true);
    expect(localStorage.getItem(`${LEGACY_OPT_IN_STORAGE_PREFIX}${USER_ID}`)).toBeNull();
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('start_fresh');
  });

  it('uploads opaque b1: ciphertext and transitions to start_fresh after CAS DELETE', async () => {
    mockApiFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 1 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ deleted: true }), { status: 200 }));

    expect(
      await connectionVaultSyncService.chooseRestoreExistingConnections([
        entry('https://alpha.example.org'),
      ])
    ).toBe(true);
    expect(await connectionVaultSyncService.syncNow([entry('https://alpha.example.org')])).toBe(
      true
    );
    const putCall = mockApiFetch.mock.calls[1] as [string, RequestInit];
    expect(putCall[0]).toBe(CONNECTION_VAULT_ENDPOINT);
    expect(putCall[1].method).toBe('PUT');
    expect(String(putCall[1].body)).not.toContain('alpha.example.org');
    expect(JSON.parse(String(putCall[1].body)).encrypted_data).toMatch(/^b1:/);

    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(true);
    const deleteCall = mockApiFetch.mock.calls[2] as [string, RequestInit, { query?: unknown }];
    expect(deleteCall[1].method).toBe('DELETE');
    expect(deleteCall[2]).toEqual({ query: { expected_version: 1 } });
    expect(useConnectionVaultStore.getState().deviceMode).toBe('start_fresh');
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('start_fresh');
  });

  it('preserves tombstones on stale-device 409 conflicts instead of resurrecting forgotten servers', async () => {
    writeDeviceVaultMode(SERVICE_UUID, USER_ID, 'restore_sync');
    useConnectionVaultStore.getState().setDeviceMode('restore_sync');
    useConnectionVaultStore.getState().applySynced([entry('https://gone.example.org')], 1, NOW);

    const tombstoneEnvelope = await makeEnvelope(
      [
        entry('https://gone.example.org', 'Gone', {
          updatedAt: '2027-01-01T13:00:00.000Z',
          deletedAt: '2027-01-01T13:00:00.000Z',
        }),
      ],
      2
    );
    mockApiFetch
      .mockResolvedValueOnce(new Response('conflict', { status: 409 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            connection_vault: { encrypted_data: tombstoneEnvelope, version: 2, updated_at: NOW },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 3 }), { status: 200 }));

    expect(await connectionVaultSyncService.syncNow([entry('https://gone.example.org')])).toBe(
      false
    );
    expect(useConnectionVaultStore.getState().status).toBe('conflict');
    expect(
      await connectionVaultSyncService.resolveConflict('merge', [entry('https://gone.example.org')])
    ).toBe(true);
    expect(useConnectionVaultStore.getState().entries[0].deletedAt).toBe(
      '2027-01-01T13:00:00.000Z'
    );
  });

  it('keeps existing opaque vault intact during password rotation even in start_fresh mode', async () => {
    connectionVaultSyncService.chooseStartFresh();
    const controller = new AbortController();
    const newKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);

    const goodEnvelope = await makeEnvelope([entry('https://vault.example.org')], 4);
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: goodEnvelope, version: 4, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    const rotated = await connectionVaultSyncService.prepareForPasswordRotation(
      newKey,
      controller.signal,
      () => true
    );
    expect(rotated?.expected_version).toBe(4);
    expect(rotated?.encrypted_data).toMatch(/^b1:/);
    expect(useConnectionVaultStore.getState().deviceMode).toBe('start_fresh');
    expect(useConnectionVaultStore.getState().entries).toHaveLength(0);

    // Resume after rotation still obeys start_fresh (zero additional fetches).
    await connectionVaultSyncService.resumeAfterRotation();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);

    // Absent, undecryptable preserve-only, decrypt-only re-seal failure, and server error paths.
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
    );
    expect(
      await connectionVaultSyncService.prepareForPasswordRotation(
        newKey,
        controller.signal,
        () => true
      )
    ).toEqual({ expected_version: 0 });

    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: 'b1:corrupt', version: 5, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    expect(
      await connectionVaultSyncService.prepareForPasswordRotation(
        newKey,
        controller.signal,
        () => true
      )
    ).toEqual({ expected_version: 5 });

    const decryptOnlyKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: goodEnvelope, version: 4, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    expect(
      await connectionVaultSyncService.prepareForPasswordRotation(
        decryptOnlyKey,
        controller.signal,
        () => true
      )
    ).toBeNull();

    mockApiFetch.mockResolvedValueOnce(new Response('fail', { status: 500 }));
    expect(
      await connectionVaultSyncService.prepareForPasswordRotation(
        newKey,
        controller.signal,
        () => true
      )
    ).toBeNull();
  });

  it('handles WS version 0 by clearing remote state while keeping restore_sync mode', async () => {
    writeDeviceVaultMode(SERVICE_UUID, USER_ID, 'restore_sync');
    useConnectionVaultStore.getState().setDeviceMode('restore_sync');
    useConnectionVaultStore.getState().applySynced([entry('https://a.example.org')], 2, NOW);

    await connectionVaultSyncService.handleRemoteUpdate(0);
    expect(useConnectionVaultStore.getState().deviceMode).toBe('restore_sync');
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(0);
    expect(useConnectionVaultStore.getState().entries).toHaveLength(0);
    expect(useConnectionVaultStore.getState().infoMessage).toMatch(/removed on another device/i);
  });

  it('handles hydrate errors, conflict keep-remote, remove 409-absent, and PUT failures cleanly', async () => {
    writeDeviceVaultMode(SERVICE_UUID, USER_ID, 'restore_sync');

    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: 'b1:invalid', version: 4, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(useConnectionVaultStore.getState().status).toBe('error');

    mockApiFetch.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(useConnectionVaultStore.getState().status).toBe('unavailable');

    mockApiFetch.mockRejectedValueOnce(new Error('network down'));
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(useConnectionVaultStore.getState().status).toBe('error');

    // Non-authoritative GET on conflict refresh + keep-remote transition from awaiting_choice
    connectionVaultSyncService.reset();
    localStorage.clear();
    useConnectionVaultStore
      .getState()
      .applyConflict([entry('https://cloud.example.org')], 2, undefined, 'awaiting_choice');
    expect(await connectionVaultSyncService.resolveConflict('keep-remote', [])).toBe(true);
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('restore_sync');
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(2);

    // removeCloudBackup: 409 -> absent transitions cleanly to start_fresh
    mockApiFetch
      .mockResolvedValueOnce(new Response('conflict', { status: 409 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
      );
    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(true);
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('start_fresh');
    expect(mockApiFetch.mock.calls[mockApiFetch.mock.calls.length - 1][2]).toEqual({
      authoritative: false,
    });

    // PUT 403 / 500 / invalid version / network error in restore_sync
    writeDeviceVaultMode(SERVICE_UUID, USER_ID, 'restore_sync');
    useConnectionVaultStore.getState().setDeviceMode('restore_sync');
    mockApiFetch.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    expect(await connectionVaultSyncService.syncNow([entry('https://x.example.org')])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('unavailable');

    mockApiFetch.mockResolvedValueOnce(new Response('err', { status: 500 }));
    expect(await connectionVaultSyncService.syncNow([entry('https://x.example.org')])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('error');

    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: 'bad' }), { status: 200 })
    );
    expect(await connectionVaultSyncService.syncNow([entry('https://x.example.org')])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('error');

    mockApiFetch.mockRejectedValueOnce(new Error('offline'));
    expect(await connectionVaultSyncService.syncNow([entry('https://x.example.org')])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('error');
  });

  it('returns error without mutating mode when explicit switch cannot reach or verify remote', async () => {
    connectionVaultSyncService.chooseStartFresh();
    mockApiFetch.mockResolvedValueOnce(new Response('err', { status: 500 }));
    expect(await connectionVaultSyncService.chooseRestoreExistingConnections([])).toBe(false);
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('start_fresh');
    expect(useConnectionVaultStore.getState().status).toBe('error');

    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: 'b1:corrupt', version: 1, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    expect(await connectionVaultSyncService.chooseRestoreExistingConnections([])).toBe(false);
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('start_fresh');
    expect(useConnectionVaultStore.getState().status).toBe('error');

    // awaiting_choice error preserves awaiting_choice mode, and cancel returns to awaiting_choice.
    connectionVaultSyncService.reset();
    localStorage.clear();
    mockApiFetch.mockResolvedValueOnce(new Response('err', { status: 500 }));
    expect(await connectionVaultSyncService.chooseRestoreExistingConnections([])).toBe(false);
    expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('awaiting_choice');
    useConnectionVaultStore
      .getState()
      .applyConflict([entry('https://c.example.org')], 1, undefined, 'awaiting_choice');
    connectionVaultSyncService.cancelPendingModeTransition();
    expect(useConnectionVaultStore.getState().deviceMode).toBe('awaiting_choice');

    // Paused guards block explicit transition, conflict resolution, and cloud removal.
    connectionVaultSyncService.pauseForRotation();
    expect(await connectionVaultSyncService.chooseRestoreExistingConnections([])).toBe(false);
    expect(await connectionVaultSyncService.resolveConflict('keep-remote', [])).toBe(false);
    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(false);
  });

  it('preserves pendingTransitionFrom on PUT 409 -> absent and fails closed when Start Fresh cannot persist', async () => {
    const cloudEnvelope = await makeEnvelope([entry('https://cloud.example.org')], 1);
    mockApiFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            connection_vault: { encrypted_data: cloudEnvelope, version: 1, updated_at: NOW },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response('conflict', { status: 409 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
      );

    expect(connectionVaultSyncService.chooseStartFresh()).toBe(true);
    expect(
      await connectionVaultSyncService.chooseRestoreExistingConnections([
        entry('https://local.example.org'),
      ])
    ).toBe(false);
    expect(
      await connectionVaultSyncService.resolveConflict('merge', [
        entry('https://local.example.org'),
      ])
    ).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('conflict');
    expect(useConnectionVaultStore.getState().pendingTransitionFrom).toBe('start_fresh');

    // If localStorage.setItem throws while legacy opt-in or stale restore_sync exists, fail closed across restart too.
    connectionVaultSyncService.reset();
    localStorage.clear();
    localStorage.setItem(`${DEVICE_MODE_STORAGE_PREFIX}${SERVICE_UUID}:${USER_ID}`, 'restore_sync');
    localStorage.setItem(`${LEGACY_OPT_IN_STORAGE_PREFIX}${USER_ID}`, '1');
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      expect(connectionVaultSyncService.chooseStartFresh()).toBe(false);
      expect(useConnectionVaultStore.getState().deviceMode).toBe('start_fresh');
      expect(useConnectionVaultStore.getState().status).toBe('error');
      expect(localStorage.getItem(`${LEGACY_OPT_IN_STORAGE_PREFIX}${USER_ID}`)).toBeNull();
      expect(readDeviceVaultMode(SERVICE_UUID, USER_ID)).toBe('awaiting_choice');
      expect(resolveAuthorizedVaultContext('read')).toBeNull();
    } finally {
      setItemSpy.mockRestore();
    }
  });
});

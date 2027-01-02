import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  padVaultPlaintext,
  type ConnectionVaultDescriptor,
} from '../../../src/shared/connectionVault';

const SERVICE_UUID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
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
  resolveVaultContext,
} from '../../../src/renderer/services/system/connectionVaultSync';
import { useUserStore } from '../../../src/renderer/stores/auth/userStore';
import { useClientConfigStore } from '../../../src/renderer/stores/ui/clientConfigStore';
import {
  useConnectionVaultStore,
  writeVaultOptInPreference,
} from '../../../src/renderer/stores/ui/connectionVaultStore';
import { sealNonmediaTextEnvelope } from '../../../src/renderer/utils/crypto/nonmediaEnvelope';

function entry(origin: string, label = 'Home'): ConnectionVaultDescriptor {
  return {
    origin,
    displayName: 'Self Host',
    label,
    accountRef: null,
    addedAt: NOW,
    updatedAt: NOW,
  };
}

function setEligibleState(instanceType: 'saas' | 'self-hosted' = 'saas', supported = true) {
  useUserStore.setState({
    user: { id: USER_ID } as ReturnType<typeof useUserStore.getState>['user'],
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
  key = mockPrefsKey
): Promise<string> {
  const padded = padVaultPlaintext({
    schemaVersion: 1,
    ownerUserId: USER_ID,
    ownerServiceUuid: SERVICE_UUID,
    revision: version,
    updatedAt: NOW,
    entries,
  });
  return sealNonmediaTextEnvelope('b1', padded, key, {
    tag: 'blob-v1',
    fields: [SERVICE_UUID, USER_ID, 'connection_vault', 1],
  });
}

describe('connectionVaultSyncService', () => {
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

  it('makes zero network calls when opted out or ineligible', async () => {
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(useConnectionVaultStore.getState().status).toBe('disabled');

    writeVaultOptInPreference(USER_ID, true);
    setEligibleState('self-hosted', false);
    expect(resolveVaultContext()).toBeNull();
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(useConnectionVaultStore.getState().status).toBe('unavailable');
  });

  it('enables backup, uploads opaque b1: ciphertext only, and removes cloud backup via CAS DELETE', async () => {
    mockApiFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 1 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ deleted: true }), { status: 200 }));

    const ok = await connectionVaultSyncService.enableBackup([entry('https://alpha.example.org')]);
    expect(ok).toBe(true);
    expect(useConnectionVaultStore.getState().status).toBe('synced');
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(1);

    const putCall = mockApiFetch.mock.calls[1] as [string, RequestInit];
    expect(putCall[0]).toBe(CONNECTION_VAULT_ENDPOINT);
    expect(putCall[1].method).toBe('PUT');
    const bodyText = String(putCall[1].body);
    expect(bodyText).not.toContain('alpha.example.org');
    expect(JSON.parse(bodyText).encrypted_data).toMatch(/^b1:/);

    const deleted = await connectionVaultSyncService.removeCloudBackup();
    expect(deleted).toBe(true);
    const deleteCall = mockApiFetch.mock.calls[2] as [string, RequestInit, { query?: unknown }];
    expect(deleteCall[0]).toBe(CONNECTION_VAULT_ENDPOINT);
    expect(deleteCall[1].method).toBe('DELETE');
    expect(deleteCall[2]).toEqual({ query: { expected_version: 1 } });
    expect(useConnectionVaultStore.getState().optedIn).toBe(false);
  });

  it('enters conflict state on 409 and merges cleanly on user resolution', async () => {
    writeVaultOptInPreference(USER_ID, true);
    useConnectionVaultStore.getState().setOptedIn(true);
    useConnectionVaultStore.getState().applySynced([entry('https://local.example.org')], 1, NOW);

    const remoteEnvelope = await makeEnvelope([entry('https://remote.example.org')], 2);
    mockApiFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'version_conflict', current_version: 2 }), {
          status: 409,
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            connection_vault: {
              encrypted_data: remoteEnvelope,
              version: 2,
              updated_at: NOW,
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 3 }), { status: 200 }));

    const saved = await connectionVaultSyncService.syncNow([entry('https://local.example.org')]);
    expect(saved).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('conflict');
    expect(useConnectionVaultStore.getState().conflictRemoteVersion).toBe(2);

    const resolved = await connectionVaultSyncService.resolveConflict('merge', [
      entry('https://local.example.org'),
    ]);
    expect(resolved).toBe(true);
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(3);
    expect(
      useConnectionVaultStore
        .getState()
        .entries.map((e) => e.origin)
        .sort()
    ).toEqual(['https://local.example.org', 'https://remote.example.org']);
  });

  it('rotates decryptable vault, preserves undecryptable vault, and returns 0 when absent', async () => {
    const controller = new AbortController();
    const newKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);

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

    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: 'b1:corrupt', version: 5, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    const preserved = await connectionVaultSyncService.prepareForPasswordRotation(
      newKey,
      controller.signal,
      () => true
    );
    expect(preserved).toEqual({ expected_version: 5 });

    mockApiFetch.mockResolvedValueOnce(new Response('fail', { status: 500 }));
    expect(
      await connectionVaultSyncService.prepareForPasswordRotation(
        newKey,
        controller.signal,
        () => true
      )
    ).toBeNull();
  });

  it('handles connection_vault_updated version 0 by clearing remote state only', async () => {
    writeVaultOptInPreference(USER_ID, true);
    useConnectionVaultStore.getState().setOptedIn(true);
    useConnectionVaultStore.getState().applySynced([entry('https://a.example.org')], 2, NOW);

    await connectionVaultSyncService.handleRemoteUpdate(0);
    expect(useConnectionVaultStore.getState().optedIn).toBe(false);
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(0);
    expect(useConnectionVaultStore.getState().entries).toHaveLength(0);
  });

  it('does not persist opt-in when initial enable fails', async () => {
    mockApiFetch.mockResolvedValueOnce(new Response('error', { status: 500 }));
    const ok = await connectionVaultSyncService.enableBackup([entry('https://fail.example.org')]);
    expect(ok).toBe(false);
    expect(useConnectionVaultStore.getState().optedIn).toBe(false);
    expect(localStorage.getItem(`cv_connection_vault_opt_in:${USER_ID}`)).toBeNull();
  });

  it('returns null when re-sealing fails after decrypting a readable vault', async () => {
    const controller = new AbortController();
    const goodEnvelope = await makeEnvelope([entry('https://vault.example.org')], 4);
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: goodEnvelope, version: 4, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    const decryptOnlyKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const rotated = await connectionVaultSyncService.prepareForPasswordRotation(
      decryptOnlyKey,
      controller.signal,
      () => true
    );
    expect(rotated).toBeNull();
  });

  it('hydrates absent, present, error, unavailable, and tampered remote states', async () => {
    writeVaultOptInPreference(USER_ID, true);

    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
    );
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(useConnectionVaultStore.getState().status).toBe('synced');
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(0);

    const validEnvelope = await makeEnvelope([entry('https://hydrated.example.org')], 3);
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: validEnvelope, version: 3, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    await connectionVaultSyncService.hydrateIfOptedIn();
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(3);
    expect(useConnectionVaultStore.getState().entries.map((e) => e.origin)).toEqual([
      'https://hydrated.example.org',
    ]);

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
  });

  it('covers keep-remote, overwrite-remote, enable merge, disable, remove errors, and WS updates', async () => {
    const existingEnvelope = await makeEnvelope([entry('https://existing.example.org')], 2);
    mockApiFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            connection_vault: { encrypted_data: existingEnvelope, version: 2, updated_at: NOW },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 3 }), { status: 200 }));
    expect(await connectionVaultSyncService.enableBackup([entry('https://new.example.org')])).toBe(
      true
    );
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(3);

    // WS update with stale version is a no-op; newer version refetches
    await connectionVaultSyncService.handleRemoteUpdate(2);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    const newerEnvelope = await makeEnvelope([entry('https://newer.example.org')], 4);
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: newerEnvelope, version: 4, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    await connectionVaultSyncService.handleRemoteUpdate(4);
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(4);

    // Conflict resolution: keep-remote & overwrite-remote
    useConnectionVaultStore.getState().applyConflict([entry('https://cloud.example.org')], 5);
    expect(await connectionVaultSyncService.resolveConflict('keep-remote', [])).toBe(true);
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(5);

    useConnectionVaultStore.getState().applyConflict([entry('https://cloud.example.org')], 5);
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: 6 }), { status: 200 })
    );
    expect(
      await connectionVaultSyncService.resolveConflict('overwrite-remote', [
        entry('https://local-win.example.org'),
      ])
    ).toBe(true);
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(6);

    // Remove cloud backup error and 409 paths
    mockApiFetch.mockResolvedValueOnce(new Response('err', { status: 500 }));
    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('error');

    // Remove cloud backup: 409 followed by absent clears cleanly (already deleted)
    mockApiFetch
      .mockResolvedValueOnce(new Response('conflict', { status: 409 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
      );
    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(true);
    expect(useConnectionVaultStore.getState().optedIn).toBe(false);
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(0);
    expect(useConnectionVaultStore.getState().status).toBe('disabled');

    // Remove cloud backup: 409 followed by newer remote row enters conflict
    const newerRemoveEnvelope = await makeEnvelope([entry('https://keep.example.org')], 7);
    useConnectionVaultStore.getState().setOptedIn(true);
    useConnectionVaultStore.getState().applySynced([entry('https://keep.example.org')], 6, NOW);
    mockApiFetch
      .mockResolvedValueOnce(new Response('conflict', { status: 409 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            connection_vault: {
              encrypted_data: newerRemoveEnvelope,
              version: 7,
              updated_at: NOW,
            },
          }),
          { status: 200 }
        )
      );
    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('conflict');

    // Enable-time conflict resolution persists opt-in for both merge and keep-remote
    connectionVaultSyncService.reset();
    localStorage.clear();
    useConnectionVaultStore.getState().applyConflict([entry('https://cloud.example.org')], 2);
    expect(await connectionVaultSyncService.resolveConflict('keep-remote', [])).toBe(true);
    expect(useConnectionVaultStore.getState().optedIn).toBe(true);
    expect(localStorage.getItem(`cv_connection_vault_opt_in:${USER_ID}`)).toBe('1');

    connectionVaultSyncService.reset();
    localStorage.clear();
    useConnectionVaultStore.getState().applyConflict([entry('https://cloud.example.org')], 2);
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: 3 }), { status: 200 })
    );
    expect(
      await connectionVaultSyncService.resolveConflict('merge', [
        entry('https://local.example.org'),
      ])
    ).toBe(true);
    expect(useConnectionVaultStore.getState().optedIn).toBe(true);
    expect(localStorage.getItem(`cv_connection_vault_opt_in:${USER_ID}`)).toBe('1');

    // pause/resume and disableLocalSyncOnly
    connectionVaultSyncService.pauseForRotation();
    expect(await connectionVaultSyncService.syncNow([entry('https://x.example.org')])).toBe(false);
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
    );
    await connectionVaultSyncService.resumeAfterRotation();
    expect(useConnectionVaultStore.getState().remoteVersion).toBe(0);

    connectionVaultSyncService.disableLocalSyncOnly();
    expect(useConnectionVaultStore.getState().optedIn).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('disabled');
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
    );
    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(true);
  });

  it('handles enable unavailable/unverifiable and PUT 403/500/invalid-version responses', async () => {
    mockApiFetch.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    expect(await connectionVaultSyncService.enableBackup([])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('unavailable');

    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: 'b1:corrupt', version: 1, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    expect(await connectionVaultSyncService.enableBackup([])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('error');

    writeVaultOptInPreference(USER_ID, true);
    useConnectionVaultStore.getState().setOptedIn(true);
    mockApiFetch.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    expect(await connectionVaultSyncService.syncNow([])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('unavailable');

    mockApiFetch.mockResolvedValueOnce(new Response('fail', { status: 500 }));
    expect(await connectionVaultSyncService.syncNow([])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('error');

    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: 'bad' }), { status: 200 })
    );
    expect(await connectionVaultSyncService.syncNow([])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('error');

    mockApiFetch.mockRejectedValueOnce(new Error('offline'));
    expect(await connectionVaultSyncService.syncNow([])).toBe(false);
    expect(useConnectionVaultStore.getState().status).toBe('error');
  });

  it('uses non-authoritative GET, keeps put 409-absent as conflict, and refreshes conflict on WS', async () => {
    writeVaultOptInPreference(USER_ID, true);
    useConnectionVaultStore.getState().setOptedIn(true);
    useConnectionVaultStore
      .getState()
      .applySynced([entry('https://cloud-only.example.org')], 1, NOW);

    // PUT 409 followed by absent must NOT report success or clear opt-in
    mockApiFetch
      .mockResolvedValueOnce(new Response('conflict', { status: 409 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ connection_vault: null }), { status: 200 })
      );
    expect(await connectionVaultSyncService.syncNow([entry('https://local.example.org')])).toBe(
      false
    );
    expect(useConnectionVaultStore.getState().status).toBe('conflict');
    expect(useConnectionVaultStore.getState().optedIn).toBe(true);
    const getOpts = (
      mockApiFetch.mock.calls[1] as [string, RequestInit, { authoritative?: boolean }]
    )[2];
    expect(getOpts).toEqual({ authoritative: false });

    // WS update while in conflict refreshes conflict instead of switching to synced
    const remoteConflictEnv = await makeEnvelope([entry('https://updated-cloud.example.org')], 3);
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          connection_vault: { encrypted_data: remoteConflictEnv, version: 3, updated_at: NOW },
        }),
        { status: 200 }
      )
    );
    await connectionVaultSyncService.handleRemoteUpdate(3);
    expect(useConnectionVaultStore.getState().status).toBe('conflict');
    expect(useConnectionVaultStore.getState().conflictRemoteVersion).toBe(3);

    // removeCloudBackup with remoteVersion === 0 verifies remote row and deletes it via CAS
    connectionVaultSyncService.reset();
    mockApiFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            connection_vault: { encrypted_data: 'b1:corrupt', version: 2, updated_at: NOW },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ deleted: true }), { status: 200 }));
    expect(await connectionVaultSyncService.removeCloudBackup()).toBe(true);
    const deleteCall = mockApiFetch.mock.calls[mockApiFetch.mock.calls.length - 1] as [
      string,
      RequestInit,
      { query?: unknown },
    ];
    expect(deleteCall[1].method).toBe('DELETE');
    expect(deleteCall[2]).toEqual({ query: { expected_version: 2 } });
  });
});

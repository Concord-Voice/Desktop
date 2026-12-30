import { beforeEach, describe, expect, it, vi } from 'vitest';

// Real WebCrypto on purpose. The main changePassword suite mocks the crypto module,
// which hid that the account key could not be wrapped again.
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn(),
  ensureMachineId: vi.fn().mockResolvedValue('test-machine-id'),
}));
vi.mock('@/renderer/services/system/preferencesSync', () => ({
  preferencesSyncService: {
    stopWatching: vi.fn(),
    startWatching: vi.fn(),
    resumeAfterPolicySync: vi.fn(),
  },
}));
vi.mock('@/renderer/services/e2ee/e2eeBlobTransport', () => ({
  fetchBlobRowForRotation: vi.fn().mockResolvedValue({ kind: 'absent' }),
  pushEncryptedBlob: vi.fn(),
}));
vi.mock('@/renderer/services/system/clientConfigService', () => ({
  clientConfigService: { refreshServerCapabilities: vi.fn().mockResolvedValue(undefined) },
}));

import { apiFetch } from '@/renderer/services/system/apiClient';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { e2eeService } from '@/renderer/services/e2ee/e2eeService';
import {
  flushDraftPersistence,
  rehydrateEncryptedDrafts,
  useDraftMessageStore,
} from '@/renderer/stores/chat/draftMessageStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  deriveKeyArgon2id,
  deriveKeyFromPassword,
  generateSalt,
  unwrapPrivateKey,
  wrapPrivateKey,
} from '@/renderer/utils/crypto/crypto';
import { mockUser } from '../../mocks/fixtures';

const mockApiFetch = vi.mocked(apiFetch);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('userStore - changePassword with real crypto', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUserStore.setState({ user: mockUser as never, isLoading: false, error: null });
    useAuthStore.getState().setAccessToken('mock-access');
    useClientConfigStore.getState().setServerCapabilities({
      auth: { oauthProviders: [] },
      features: { linkPreviewPolicySync: false },
    } as never);
  });

  it.each([
    ['argon2id', deriveKeyArgon2id],
    ['pbkdf2', deriveKeyFromPassword],
  ] as const)(
    'wraps the same account key under the new password (%s)',
    async (alg, derive) => {
      const pair = await crypto.subtle.generateKey(
        {
          name: 'RSA-OAEP',
          modulusLength: 4096,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        },
        true,
        ['encrypt', 'decrypt']
      );
      const oldSalt = generateSalt();
      const oldWrapped = await wrapPrivateKey(
        pair.privateKey,
        await derive('old password', oldSalt)
      );
      mockApiFetch
        .mockResolvedValueOnce(
          json(200, {
            e2ee_keys: {
              wrapped_private_key: arrayBufferToBase64(oldWrapped),
              key_derivation_salt: arrayBufferToBase64(oldSalt.buffer as ArrayBuffer),
              key_derivation_alg: alg,
            },
          })
        )
        // Stop after the request: this test is about what the client sends.
        .mockResolvedValueOnce(json(400, { error: 'stop here' }));

      const result = await useUserStore.getState().changePassword('old password', 'new password');

      expect(result).toEqual({
        success: false,
        error: 'stop here',
        refused: { status: 400, body: { error: 'stop here' } },
      });
      const body = JSON.parse(String(mockApiFetch.mock.calls[1]?.[1]?.body)) as Record<
        string,
        string
      >;
      expect(body).not.toHaveProperty('mfa_code');
      const newKey = await unwrapPrivateKey(
        base64ToArrayBuffer(body.wrapped_private_key),
        await deriveKeyArgon2id(
          'new password',
          new Uint8Array(base64ToArrayBuffer(body.key_derivation_salt))
        )
      );
      const message = new Uint8Array([1, 2, 3]);
      const sealed = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pair.publicKey, message);
      expect(
        new Uint8Array(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, newKey, sealed))
      ).toEqual(message);
    },
    30_000
  );

  it('keeps unsent drafts readable after the next launch', async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 4096,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt']
    );
    const oldSalt = generateSalt();
    const oldWrapped = arrayBufferToBase64(
      await wrapPrivateKey(pair.privateKey, await deriveKeyArgon2id('old password', oldSalt))
    );
    const oldSaltBase64 = arrayBufferToBase64(oldSalt.buffer as ArrayBuffer);
    await e2eeService.initialize('old password', oldWrapped, oldSaltBase64);
    const draft = { text: 'not sent yet', updatedAt: Date.now() };
    useDraftMessageStore.getState().setDraft('channel-1', draft);
    await flushDraftPersistence();
    // One draft is only on disk (not loaded yet), the other only in memory.
    const loaded = { text: 'typed since the start', updatedAt: Date.now() };
    useDraftMessageStore.setState({ drafts: { 'channel-2': loaded } });
    mockApiFetch
      .mockResolvedValueOnce(
        json(200, {
          e2ee_keys: {
            wrapped_private_key: oldWrapped,
            key_derivation_salt: oldSaltBase64,
            key_derivation_alg: 'argon2id',
          },
        })
      )
      .mockResolvedValueOnce(
        json(200, {
          presence_override_version: 1,
          sync_domain_versions: { preferences: 1, saved_gifs: 1, friend_organization: 1 },
          access_token: 'cont-at',
          refresh_token: 'cont-rt',
          session_id: 'cont-sid',
        })
      )
      .mockResolvedValue(json(200, {}));

    const result = await useUserStore
      .getState()
      .changePassword('old password', 'new password', '314159');

    expect(result).toEqual({ success: true });
    // The next launch: memory is empty and only the key of the new password is there.
    useDraftMessageStore.setState({ drafts: {} });
    const body = JSON.parse(String(mockApiFetch.mock.calls[1]?.[1]?.body)) as Record<
      string,
      string
    >;
    expect(body.mfa_code).toBe('314159');
    await e2eeService.initialize(
      'new password',
      body.wrapped_private_key,
      body.key_derivation_salt
    );
    await rehydrateEncryptedDrafts();
    expect(useDraftMessageStore.getState().drafts).toEqual({
      'channel-1': draft,
      'channel-2': loaded,
    });
  }, 30_000);
});

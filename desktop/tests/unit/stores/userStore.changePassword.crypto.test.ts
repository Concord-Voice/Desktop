import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  generateKeyPair,
  unwrapPrivateKey,
  wrapPrivateKey,
} from '@/renderer/utils/crypto/crypto';
import {
  deriveSplitCredential,
  formatDescriptor,
  newDescriptor,
  parseDescriptor,
} from '@/renderer/utils/crypto/splitCredential';
import { credentialBridge, REALM } from '../../helpers/splitServer';
import { mockUser } from '../../mocks/fixtures';

const OLD = 'Old-password-1'; // pragma: allowlist secret
const NEW = 'New-password-2'; // pragma: allowlist secret
const mockApiFetch = vi.mocked(apiFetch);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const sentBody = (call: number) =>
  JSON.parse(String(mockApiFetch.mock.calls[call]?.[1]?.body)) as Record<string, string>;

/** A signed-in split account, and the server's answer to the key request. */
async function signedIn() {
  const descriptor = newDescriptor(REALM, 1);
  const text = formatDescriptor(descriptor);
  const credential = await deriveSplitCredential(OLD, descriptor);
  const pair = await generateKeyPair();
  const wrapped = arrayBufferToBase64(await wrapPrivateKey(pair.privateKey, credential.wrap));
  await e2eeService.initializeFromDerivedKeys({ ...credential, descriptor: text }, wrapped);
  const keyAnswer = {
    credential: {
      protocol: 'split-auth-wrap-v1',
      descriptor: text,
      realm: REALM,
      next_generation: 2,
      account_key_generation: 1,
    },
    e2ee_keys: {
      wrapped_private_key: wrapped,
      key_derivation_salt: arrayBufferToBase64(descriptor.salt.buffer),
      key_derivation_alg: 'split-auth-wrap-v1',
    },
  };
  return { credential, keyAnswer, publicKey: pair.publicKey };
}

describe('userStore - changePassword with real crypto', () => {
  const bridge = credentialBridge();

  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(globalThis.electron!, { credential: bridge });
    e2eeService.clearKeys();
    useUserStore.setState({ user: mockUser as never, isLoading: false, error: null });
    useAuthStore.getState().setAccessToken('mock-access');
    useClientConfigStore.getState().setServerCapabilities({
      auth: { oauthProviders: [] },
      features: { linkPreviewPolicySync: false },
    } as never);
  });

  afterEach(() => void Object.assign(globalThis.electron!, { credential: undefined }));

  it('wraps the same account key under the new password, and sends neither password', async () => {
    const { credential, keyAnswer, publicKey } = await signedIn();
    mockApiFetch
      .mockResolvedValueOnce(json(200, keyAnswer))
      // Stop after the request: this test is about what the client sends.
      .mockResolvedValueOnce(json(400, { error: 'stop here' }));

    const result = await useUserStore.getState().changePassword(OLD, NEW);

    expect(result).toEqual({
      success: false,
      error: 'stop here',
      refused: { status: 400, body: { error: 'stop here' } },
    });
    expect(sentBody(0)).toEqual({ current_password: credential.auth });
    const body = sentBody(1);
    expect(body).not.toHaveProperty('mfa_code');
    const descriptor = parseDescriptor(body.credential_descriptor, REALM);
    expect(descriptor.generation).toBe(2);
    const next = await deriveSplitCredential(NEW, descriptor);
    expect(body).toMatchObject({
      current_password: credential.auth,
      new_password: next.auth,
      key_derivation_alg: 'split-auth-wrap-v1',
      key_derivation_salt: arrayBufferToBase64(descriptor.salt.buffer),
      account_key_generation: 1,
    });
    expect(JSON.stringify(mockApiFetch.mock.calls)).not.toMatch(new RegExp(`${OLD}|${NEW}`));
    const newKey = await unwrapPrivateKey(base64ToArrayBuffer(body.wrapped_private_key), next.wrap);
    const message = new Uint8Array([1, 2, 3]);
    const sealed = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, message);
    expect(
      new Uint8Array(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, newKey, sealed))
    ).toEqual(message);
  }, 30_000);

  it.each([
    ['the same password', OLD, /must be different/],
    ['a weak password', 'new password', /./],
  ])('refuses %s before it asks for anything', async (_case, password, error) => {
    const result = await useUserStore.getState().changePassword(OLD, password);
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(error) });
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('stops when the key answer names another credential than this session has', async () => {
    const { keyAnswer } = await signedIn();
    const other = formatDescriptor(newDescriptor(REALM, 1));
    mockApiFetch.mockResolvedValueOnce(
      json(200, { ...keyAnswer, credential: { ...keyAnswer.credential, descriptor: other } })
    );
    const result = await useUserStore.getState().changePassword(OLD, NEW);
    expect(result.success).toBe(false);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('keeps unsent drafts readable after the next launch', async () => {
    const { keyAnswer } = await signedIn();
    const draft = { text: 'not sent yet', updatedAt: Date.now() };
    useDraftMessageStore.getState().setDraft('channel-1', draft);
    await flushDraftPersistence();
    // One draft is only on disk (not loaded yet), the other only in memory.
    const loaded = { text: 'typed since the start', updatedAt: Date.now() };
    useDraftMessageStore.setState({ drafts: { 'channel-2': loaded } });
    mockApiFetch
      .mockResolvedValueOnce(json(200, keyAnswer))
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

    const result = await useUserStore.getState().changePassword(OLD, NEW, '314159');

    expect(result).toEqual({ success: true });
    // The next launch: memory is empty and only the key of the new password is there.
    useDraftMessageStore.setState({ drafts: {} });
    const body = sentBody(1);
    expect(body.mfa_code).toBe('314159');
    const next = await deriveSplitCredential(
      NEW,
      parseDescriptor(body.credential_descriptor, REALM)
    );
    await e2eeService.initializeFromDerivedKeys(
      { ...next, descriptor: body.credential_descriptor },
      body.wrapped_private_key
    );
    await rehydrateEncryptedDrafts();
    expect(useDraftMessageStore.getState().drafts).toEqual({
      'channel-1': draft,
      'channel-2': loaded,
    });
  }, 30_000);
});

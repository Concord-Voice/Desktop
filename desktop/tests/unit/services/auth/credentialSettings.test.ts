// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RATE_LIMITED,
  SERVER_TOO_OLD,
  fetchCredentialSettings,
  signInName,
} from '@/renderer/services/auth/credentialSettings';
import {
  captureRuntimeServerSelection,
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import { credentialBridge, json, REALM, splitServer } from '../../../helpers/splitServer';

const server = () => splitServer({ salt: new Uint8Array(16) } as never);
const NAME = { email: 'Me@Example.com' };

describe('credentialSettings', () => {
  let bridge: ReturnType<typeof credentialBridge>;
  beforeEach(() => {
    bridge = credentialBridge();
    vi.stubGlobal('electron', { credential: bridge });
    setRuntimeServerBase('https://chat.example');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    resetRuntimeServerBase();
  });
  const ask = () => fetchCredentialSettings(NAME, captureRuntimeServerSelection());

  it('puts the name in the field that the sign-in policy reads, trimmed', () => {
    expect(signInName(' Me@Example.com ', 'required')).toEqual({ email: 'Me@Example.com' });
    expect(signInName(' me ', 'optional')).toEqual({ identifier: 'me' });
    expect(signInName('me', 'disabled')).toEqual({ identifier: 'me' });
  });

  it('returns the checked values and claims the realm for this address', async () => {
    const s = server();
    vi.stubGlobal('fetch', s.fetch);
    const settings = await ask();
    expect(settings.descriptorText).toBe(s.state.descriptor);
    expect(settings.descriptor.realm).toBe(REALM);
    expect(settings.legacySalt).toHaveLength(16);
    expect(settings.nonce).toHaveLength(32);
    expect(JSON.parse(s.sent('/api/v1/auth/credential-settings')[0])).toEqual(NAME);
    expect(bridge.claimRealm).toHaveBeenCalledWith(REALM, 'https://chat.example');
  });

  it.each([
    ['an old server', 404, SERVER_TOO_OLD],
    ['the rate limit', 429, RATE_LIMITED],
    ['a server error', 500, /Could not reach the server/],
  ])('stops at %s', async (_case, status, message) => {
    vi.stubGlobal('fetch', async () => json({}, status));
    await expect(ask()).rejects.toThrow(message);
    expect(bridge.claimRealm).not.toHaveBeenCalled();
  });

  it('stops when the request fails', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('offline')));
    await expect(ask()).rejects.toThrow(/Could not reach the server/);
  });

  const kdf = { alg: 'argon2id', memory_kib: 65536, iterations: 3, parallelism: 4 };
  it.each([
    ['less memory', { legacy_kdf: { ...kdf, memory_kib: 8 } }],
    ['fewer iterations', { legacy_kdf: { ...kdf, iterations: 1 } }],
    ['another algorithm', { legacy_kdf: { ...kdf, alg: 'argon2i' } }],
    ['an unknown field', { hint: 'x' }],
    ['a short salt', { legacy_salt: 'AAAA' }],
    ['a short nonce', { nonce: 'AAAA' }],
    ['a descriptor that is not JSON', { credential_descriptor: 'x' }],
    ['an oversized descriptor', { credential_descriptor: `["${'a'.repeat(5000)}"]` }],
  ])('refuses %s before it claims the realm', async (_case, settings) => {
    const s = server();
    s.state.settings = settings;
    vi.stubGlobal('fetch', s.fetch);
    await expect(ask()).rejects.toMatchObject({ name: 'CredentialError' });
    expect(bridge.claimRealm).not.toHaveBeenCalled();
  });

  it('refuses a realm in uppercase', async () => {
    const s = server();
    const upper = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    s.state.descriptor = s.state.descriptor.replace(REALM, upper);
    vi.stubGlobal('fetch', s.fetch);
    await expect(ask()).rejects.toMatchObject({ name: 'CredentialError' });
  });

  it.each([
    [{ status: 'rejected', reason: 'declined' }, /not confirmed/],
    [{ status: 'rejected', reason: 'busy' }, /Another question/],
    [{ status: 'rejected', reason: 'not-foreground' }, /Switch to this server/],
    [{ status: 'rejected', reason: 'write-failed' }, /could not check the identity/],
    [null, /could not check the identity/],
  ])('stops when the claim answers %j', async (answer, message) => {
    vi.stubGlobal('fetch', server().fetch);
    bridge.claimRealm.mockResolvedValue(answer);
    await expect(ask()).rejects.toThrow(message);
  });

  it('stops without the channel, and when the channel fails', async () => {
    vi.stubGlobal('fetch', server().fetch);
    bridge.claimRealm.mockRejectedValue(new Error('no handler'));
    await expect(ask()).rejects.toThrow(/could not check the identity/);
    vi.stubGlobal('electron', {});
    await expect(ask()).rejects.toThrow(/could not check the identity/);
  });

  it('stops when the server changes during the request or the question', async () => {
    const s = server();
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      setRuntimeServerBase('https://other.example');
      return s.fetch(url, init);
    });
    await expect(ask()).rejects.toThrow(/Server selection changed/);
    expect(bridge.claimRealm).not.toHaveBeenCalled();

    vi.stubGlobal('fetch', s.fetch);
    bridge.claimRealm.mockImplementation(async () => {
      setRuntimeServerBase('https://third.example');
      return { status: 'ok' };
    });
    await expect(ask()).rejects.toThrow(/Server selection changed/);
  });
});

// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  explainRefusal,
  isUpgradeOffer,
  prepareSignIn,
  rememberAccount,
  requireSplitKeys,
  settleRestoredSession,
  signInFields,
  unlockCredential,
  upgradeSignedInAccount,
  upgradeAccount,
} from '@/renderer/services/auth/credentialSession';
import type { E2EESessionKeys } from '@/renderer/services/e2ee/e2eeService';
import {
  apiFetchInContext,
  type ApiRequestContext,
} from '@/renderer/services/system/requestContext';
import type * as RequestContext from '@/renderer/services/system/requestContext';
import {
  captureRuntimeServerSelection,
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import {
  base64ToArrayBuffer,
  decryptBlob,
  exportRecoveryAccountKey,
  publicKeyOfAccountKey,
} from '@/renderer/utils/crypto/crypto';
import {
  SPLIT_PROTOCOL,
  formatDescriptor,
  newDescriptor,
} from '@/renderer/utils/crypto/splitCredential';
import {
  credentialBridge,
  json,
  legacyAccount,
  PASSWORD,
  REALM,
  splitServer,
  USER_ID,
  type LegacyAccount,
} from '../../../helpers/splitServer';

vi.mock('@/renderer/services/system/requestContext', async (orig) => ({
  ...(await orig<typeof RequestContext>()),
  apiFetchInContext: vi.fn(),
}));

const EMAIL = 'me@example.com';
const UPGRADE = '/api/v1/auth/credential-upgrade';
const SETTINGS = '/api/v1/auth/credential-settings';
const b64 = (bytes: Uint8Array | ArrayBuffer) =>
  Buffer.from(new Uint8Array(bytes)).toString('base64');

describe('credentialSession', () => {
  let account: LegacyAccount;
  let other: LegacyAccount;
  let server: ReturnType<typeof splitServer>;
  let bridge: ReturnType<typeof credentialBridge>;

  beforeAll(async () => {
    [account, other] = [await legacyAccount(), await legacyAccount()];
  }, 60_000);
  beforeEach(() => {
    server = splitServer(account);
    bridge = credentialBridge();
    vi.stubGlobal('electron', { credential: bridge });
    vi.stubGlobal('fetch', server.fetch);
    setRuntimeServerBase('https://chat.example');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetRuntimeServerBase();
  });

  const selection = () => captureRuntimeServerSelection();
  const prepare = (name = EMAIL) => prepareSignIn({ email: name }, PASSWORD, selection());
  const known = (split: boolean, ...publicKeys: string[]) => ({
    status: 'ok',
    split,
    publicKeys,
    serverKeys: publicKeys,
  });

  describe('sign-in', () => {
    it('sends no password, and a proof only for an account that may be legacy', async () => {
      const unknown = await prepare();
      expect(unknown.decoy).toBe(false);
      const fields = signInFields(unknown);
      expect(Object.keys(fields).sort()).toEqual(['auth', 'email', 'legacy_proof', 'nonce']);
      expect(JSON.stringify(server.state.requests) + JSON.stringify(fields)).not.toContain(
        PASSWORD
      );

      bridge.recallAccount.mockResolvedValue(known(true));
      const derive = vi.spyOn(crypto.subtle, 'sign');
      const split = await prepare();
      expect(split.decoy).toBe(true);
      // A key reset at sign-in makes a new credential from it.
      expect(split.password).toBe(PASSWORD);
      expect(Buffer.from(split.legacyProof, 'base64')).toHaveLength(32);
      // The proof is computed all the same, and not sent.
      const computed = await Promise.all(derive.mock.results.map((r) => r.value as ArrayBuffer));
      expect(computed.length).toBeGreaterThan(0);
      expect(computed.map(b64)).not.toContain(split.legacyProof);
    });

    it.each([
      ['a damaged file', async () => ({ status: 'rejected', reason: 'damaged' }), 'damaged'],
      ['a read error', async () => ({ status: 'rejected', reason: 'read-failed' }), 'failed'],
      ['a failed call', async () => Promise.reject(new Error('ipc')), 'failed'],
    ])('sends random bytes after %s', async (_case, answer, problem) => {
      bridge.recallAccount.mockImplementation(answer);
      expect(await prepare()).toMatchObject({ decoy: true, problem });
    });

    it('stops when the server changes while it derives', async () => {
      bridge.recallAccount.mockImplementation(async () => {
        setRuntimeServerBase('https://other.example');
        return known(false);
      });
      await expect(prepare()).rejects.toThrow(/Server selection changed/);
    });

    it('accepts only keys of the credential that signed in', async () => {
      const attempt = await prepare();
      const salt = b64(attempt.settings.descriptor.salt);
      const check =
        (alg: string | undefined, text = salt) =>
        () =>
          requireSplitKeys(attempt, { key_derivation_alg: alg, key_derivation_salt: text });
      expect(check(SPLIT_PROTOCOL)).not.toThrow();
      for (const alg of ['argon2id', 'pbkdf2', undefined]) expect(check(alg)).toThrow();
      expect(check(SPLIT_PROTOCOL, b64(randomBytes(16)))).toThrow();
    });

    it('explains a refusal that random bytes can cause', async () => {
      const attempt = await prepare();
      expect(await explainRefusal(attempt)).toBe('');
      expect(await explainRefusal({ ...attempt, decoy: true })).toBe('');
      expect(await explainRefusal({ ...attempt, decoy: true, name: { identifier: 'me' } })).toMatch(
        /email address/
      );
      expect(await explainRefusal({ ...attempt, problem: 'failed' })).toMatch(/Restart the app/);
      expect(await explainRefusal({ ...attempt, problem: 'damaged' })).toMatch(/was reset/);
      bridge.resetAccountMemory.mockResolvedValue(false);
      expect(await explainRefusal({ ...attempt, problem: 'damaged' })).toMatch(
        /until you reset it/
      );
    });
  });

  describe('memory', () => {
    const legacyKeys = async (from = account): Promise<E2EESessionKeys> => ({
      wrappingKeyBase64: b64(await crypto.subtle.exportKey('raw', from.wrap)),
      preferencesKeyBase64: 'unused',
      wrappedPrivateKeyBase64: from.wrapped,
    });
    const user = { id: USER_ID, email: EMAIL, username: 'me' };

    it('stores the public key that the opened key has, and the mark only for a split one', async () => {
      const keys = await legacyKeys();
      await rememberAccount([USER_ID, EMAIL, EMAIL, undefined, ' '], keys, selection());
      const request = { names: [USER_ID, EMAIL], publicKey: account.publicKey, split: false };
      expect(bridge.rememberAccount).toHaveBeenLastCalledWith(request, 'https://chat.example');
      await rememberAccount([USER_ID], { ...keys, credentialDescriptor: 'd' }, selection());
      expect(bridge.rememberAccount).toHaveBeenLastCalledWith(
        { ...request, names: [USER_ID], split: true },
        'https://chat.example'
      );
    });

    it('stores nothing when the key does not open, and never throws', async () => {
      const keys = await legacyKeys();
      const wrong = { ...keys, wrappedPrivateKeyBase64: other.wrapped };
      await rememberAccount([USER_ID], wrong, selection());
      expect(bridge.rememberAccount).not.toHaveBeenCalled();
      bridge.rememberAccount.mockResolvedValue({ status: 'rejected', reason: 'write-failed' });
      await rememberAccount([USER_ID], keys, selection());
      expect(console.warn).toHaveBeenLastCalledWith(expect.any(String), 'write-failed');
    });

    it('claims the server for a restored session only when it has no identity yet', async () => {
      await settleRestoredSession(user, await legacyKeys(), 'required', selection());
      expect(server.state.requests).toEqual([]);
      expect(bridge.rememberAccount).toHaveBeenCalledTimes(1);

      bridge.recallAccount.mockResolvedValue({ status: 'rejected', reason: 'no-realm' });
      await settleRestoredSession(user, await legacyKeys(), 'required', selection());
      expect(bridge.claimRealm).toHaveBeenCalledWith(REALM, 'https://chat.example');
      expect(server.sent(SETTINGS)).toEqual([JSON.stringify({ email: EMAIL })]);
    });

    it('asks for an account without an email address by its username', async () => {
      bridge.recallAccount.mockResolvedValue({ status: 'rejected', reason: 'no-realm' });
      const keys = await legacyKeys();
      await settleRestoredSession({ ...user, email: '' }, keys, 'disabled', selection());
      expect(bridge.recallAccount).toHaveBeenCalledWith([USER_ID, 'me'], 'https://chat.example');
      expect(server.sent(SETTINGS)).toEqual([JSON.stringify({ identifier: 'me' })]);
    });

    it('keeps the session and the key when the server is refused', async () => {
      bridge.recallAccount.mockResolvedValue({ status: 'rejected', reason: 'no-realm' });
      bridge.claimRealm.mockResolvedValue({ status: 'rejected', reason: 'declined' });
      await settleRestoredSession(user, await legacyKeys(), 'required', selection());
      expect(bridge.rememberAccount).toHaveBeenCalledTimes(1);
    });
  });

  describe('unlock of a session made without the password', () => {
    const descriptor = newDescriptor(REALM, 2);
    const text = formatDescriptor(descriptor);
    const splitAnswer = (change: object = {}, keys: object = {}) => ({
      credential: { protocol: SPLIT_PROTOCOL, descriptor: text, realm: REALM, ...change },
      e2ee_keys: {
        wrapped_private_key: 'x',
        key_derivation_salt: b64(descriptor.salt),
        key_derivation_alg: SPLIT_PROTOCOL,
        ...keys,
      },
    });
    const unlock = (body: unknown) =>
      unlockCredential(body, PASSWORD, [USER_ID, undefined, EMAIL], selection());

    it('derives the credential of a split account, after the claim of its server', async () => {
      const opened = await unlock(splitAnswer());
      expect(opened).toMatchObject({ descriptor: text, auth: expect.any(String) });
      expect(bridge.claimRealm).toHaveBeenCalledWith(REALM, 'https://chat.example');
      bridge.claimRealm.mockResolvedValue({ status: 'rejected', reason: 'refused' });
      await expect(unlock(splitAnswer())).rejects.toMatchObject({ name: 'SignInStoppedError' });
    });

    it.each([
      ['another realm', splitAnswer({ realm: '22222222-2222-4222-8222-222222222222' })],
      ['no descriptor', splitAnswer({ descriptor: undefined })],
      ['another salt', splitAnswer({}, { key_derivation_salt: b64(new Uint8Array(16)) })],
      ['the legacy algorithm', splitAnswer({}, { key_derivation_alg: 'argon2id' })],
      ['no keys', { credential: { protocol: 'legacy' } }],
    ])('refuses an answer with %s', async (_case, body) => {
      await expect(unlock(body)).rejects.toMatchObject({ name: 'CredentialError' });
    });

    it('returns null for a legacy account, but never for one that was split', async () => {
      const body = splitAnswer({ protocol: 'legacy' }, { key_derivation_alg: 'argon2id' });
      expect(await unlock(body)).toBeNull();
      expect(bridge.recallAccount).toHaveBeenCalledWith([USER_ID, EMAIL], 'https://chat.example');
      expect(bridge.claimRealm).toHaveBeenCalledWith(REALM, 'https://chat.example');
      bridge.recallAccount.mockResolvedValue(known(true));
      await expect(unlock(body)).rejects.toMatchObject({ name: 'CredentialError' });
    });

    it.each(['damaged', 'unreadable', 'invalid-args', 'no-realm'])(
      'opens no legacy key when the memory answers "%s"',
      async (reason) => {
        bridge.recallAccount.mockResolvedValue({ status: 'rejected', reason });
        const body = splitAnswer({ protocol: 'legacy' }, { key_derivation_alg: 'argon2id' });
        await expect(unlock(body)).rejects.toMatchObject({ name: 'SignInStoppedError' });
      }
    );

    it('stops at a server from before the split', async () => {
      const body = { e2ee_keys: { key_derivation_salt: b64(descriptor.salt) } };
      await expect(unlock(body)).rejects.toThrow(/server needs an update/);
      expect(bridge.recallAccount).not.toHaveBeenCalled();
    });
  });

  describe('upgrade of a session made with a provider', () => {
    const TICKET = '/api/v1/users/me/credential-upgrade/ticket';
    const run = (mfaCode?: string, userId = USER_ID, typed = ' Me@Example.com ') =>
      upgradeSignedInAccount(typed, { userId, name: { email: EMAIL } }, PASSWORD, mfaCode, {
        serverSelection: selection(),
      } as ApiRequestContext);
    let answer: () => Response;
    beforeEach(() => {
      answer = () => json(server.offer());
      vi.mocked(apiFetchInContext)
        .mockReset()
        .mockImplementation(async () => answer());
    });

    it('proves the old password, then upgrades the account', async () => {
      expect(await run('123456')).toEqual({ kind: 'ok' });
      const [path, init] = vi.mocked(apiFetchInContext).mock.calls[0];
      expect(path).toBe(TICKET);
      expect(JSON.parse(String(init.body))).toEqual({
        legacy_proof: expect.any(String),
        nonce: expect.any(String),
        mfa_code: '123456',
      });
      expect(String(init.body)).not.toContain(PASSWORD);
      expect(server.sent(UPGRADE)).toHaveLength(1);
      // The stored spelling, because the server checks the proof over that. And no sign-in
      // follows here, so nothing after the upgrade can turn it into a failure.
      expect(server.sent(SETTINGS)).toEqual([JSON.stringify({ email: EMAIL })]);
    });

    it('hands on what the server refused', async () => {
      answer = () => json({ mfa_required: true }, 403);
      expect(await run()).toEqual({ kind: 'refused', status: 403, body: { mfa_required: true } });
    });

    it.each(['a marked account', 'a memory that cannot be read'])(
      'sends no proof for %s',
      async (which) => {
        bridge.recallAccount.mockResolvedValue(
          which === 'a marked account' ? known(true) : { status: 'rejected', reason: 'unreadable' }
        );
        expect(await run()).toMatchObject({ kind: 'refused', status: 0 });
        expect(apiFetchInContext).not.toHaveBeenCalled();
      }
    );

    it('looks the typed name up before it compares it with the name of the session', async () => {
      const typed = 'other@example.com';
      expect(await run(undefined, USER_ID, typed)).toMatchObject({
        body: { error: expect.not.stringContaining(EMAIL), code: undefined },
      });
      bridge.recallAccount.mockResolvedValue(known(true));
      expect(await run(undefined, USER_ID, typed)).toMatchObject({
        body: { code: 'sign_in_again' },
      });
      expect(server.sent(SETTINGS)).toEqual([]);
      expect(apiFetchInContext).not.toHaveBeenCalled();
    });

    it('upgrades no other account than the one of the session', async () => {
      expect(await run(undefined, 'user-2')).toMatchObject({ kind: 'refused', status: 0 });
      expect(server.sent(UPGRADE)).toEqual([]);
    });

    it('asks to try again when the account changed meanwhile', async () => {
      server.state.upgradeAnswers.push(() => json({ code: 'conflict' }, 409));
      expect(await run()).toMatchObject({ status: 0, body: { error: expect.any(String) } });
    });
  });

  describe('upgrade', () => {
    it('moves the same key and every readable document, then signs in without a proof', async () => {
      await server.store('preferences', { theme: 'dark' }, '7');
      server.state.documents.saved_gifs = { version: '2', encrypted_data: b64(randomBytes(64)) };
      const attempt = await prepare();
      const offer = server.offer();
      expect(isUpgradeOffer(offer)).toBe(true);
      const next = await upgradeAccount(offer, attempt);

      const [body] = server.sent(UPGRADE);
      expect(body).not.toContain(PASSWORD);
      const sent = JSON.parse(body);
      const key = await exportRecoveryAccountKey(
        sent.wrapped_private_key,
        next.credential.wrap,
        () => {}
      );
      expect(await publicKeyOfAccountKey(key)).toBe(account.publicKey);
      expect(sent.preferences.expected_version).toBe('7');
      expect(await decryptBlob(sent.preferences.encrypted_data, next.credential.prefs)).toEqual({
        theme: 'dark',
      });
      // Unreadable before: keeps its row. No row: asserts that there is none.
      expect(sent.saved_gifs).toEqual({ expected_version: '2', encrypted_data: '' });
      expect(sent.friend_organization).toEqual({ expected_version: '0', encrypted_data: '' });

      expect(next).toMatchObject({ decoy: true, upgraded: true, password: PASSWORD });
      expect(next.settings.descriptorText).toBe(sent.credential_descriptor);
      expect(next.credential.auth).toBe(sent.auth);
      expect(bridge.rememberAccount).not.toHaveBeenCalled();
      // The second sign-in must not be offered another upgrade.
      await expect(upgradeAccount(server.offer(), next)).rejects.toMatchObject({
        name: 'CredentialError',
      });
    });

    it('moves a document that is not JSON byte for byte', async () => {
      const iv = randomBytes(12);
      const plain = randomBytes(40);
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, account.prefs, plain);
      server.state.documents.preferences = {
        version: '1',
        encrypted_data: b64(Buffer.concat([iv, Buffer.from(data)])),
      };
      const next = await upgradeAccount(server.offer(), await prepare());
      const sent = JSON.parse(server.sent(UPGRADE)[0]);
      const sealed = new Uint8Array(base64ToArrayBuffer(sent.preferences.encrypted_data));
      const opened = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: sealed.slice(0, 12) },
        next.credential.prefs,
        sealed.slice(12)
      );
      expect(b64(opened)).toBe(b64(plain));
    });

    it.each([
      ['another realm', { credential_realm: '22222222-2222-4222-8222-222222222222' }],
      ['generation 2', { next_generation: 2 }],
      ['another algorithm', { key_derivation_alg: 'pbkdf2' }],
      ['a version with a leading zero', { preferences: { version: '01', encrypted_data: '' } }],
      ['a numeric version', { preferences: { version: 1, encrypted_data: '' } }],
    ])('refuses an offer with %s', async (_case, offer) => {
      server.state.offer = offer;
      await expect(upgradeAccount(server.offer(), await prepare())).rejects.toMatchObject({
        name: 'CredentialError',
      });
      expect(server.sent(UPGRADE)).toEqual([]);
    });

    it('refuses the legacy salt of the settings as the salt of the old key', async () => {
      server.state.legacySalt = new Uint8Array(account.salt);
      await expect(upgradeAccount(server.offer(), await prepare())).rejects.toMatchObject({
        name: 'CredentialError',
      });
    });

    it('refuses an offer after random bytes', async () => {
      const attempt = await prepare();
      await expect(
        upgradeAccount(server.offer(), { ...attempt, decoy: true })
      ).rejects.toMatchObject({ name: 'CredentialError' });
    });

    it('stops at a public key that is not the one of the opened key', async () => {
      server.state.offer = { public_key: other.publicKey };
      await expect(upgradeAccount(server.offer(), await prepare())).rejects.toThrow(
        /not the one that this device knows/
      );
      expect(server.sent(UPGRADE)).toEqual([]);
    });

    it('stops when this device remembers another key, found by the typed name or the id', async () => {
      const attempt = await prepare();
      bridge.recallAccount.mockResolvedValue(known(false, other.publicKey));
      await expect(upgradeAccount(server.offer(), attempt)).rejects.toThrow(
        /not the one that this device knows/
      );
      expect(bridge.recallAccount).toHaveBeenLastCalledWith(
        [EMAIL, USER_ID],
        'https://chat.example'
      );
      expect(server.sent(UPGRADE)).toEqual([]);
    });

    it('asks when the server is known and neither the names nor the key are', async () => {
      const attempt = await prepare();
      const strange = { ...known(false), serverKeys: [other.publicKey] };
      bridge.recallAccount.mockResolvedValue(strange);
      await expect(upgradeAccount(server.offer(), attempt)).rejects.toThrow(
        /stopped before it changed anything/
      );
      expect(bridge.confirmNewAccount).toHaveBeenCalledWith('https://chat.example');
      bridge.confirmNewAccount.mockRejectedValueOnce(new Error('gone'));
      await expect(upgradeAccount(server.offer(), attempt)).rejects.toThrow(/stopped before/);
      expect(server.sent(UPGRADE)).toEqual([]);

      bridge.confirmNewAccount.mockResolvedValueOnce(true);
      await upgradeAccount(server.offer(), attempt);
      expect(server.sent(UPGRADE)).toHaveLength(1);
    });

    it('does not ask when a saved session had this key', async () => {
      const attempt = await prepare();
      bridge.recallAccount.mockResolvedValue({
        ...known(false),
        serverKeys: [other.publicKey, account.publicKey],
      });
      await upgradeAccount(server.offer(), attempt);
      expect(bridge.confirmNewAccount).not.toHaveBeenCalled();
    });

    it.each(['not base64!', 'AAAA', 'A'.repeat(41)])(
      'leaves a document alone that was never encrypted: %s',
      async (text) => {
        server.state.documents.preferences = { version: '3', encrypted_data: text };
        await upgradeAccount(server.offer(), await prepare());
        expect(JSON.parse(server.sent(UPGRADE)[0]).preferences).toEqual({
          expected_version: '3',
          encrypted_data: '',
        });
      }
    );

    it('stops when the memory fails, or says that the account is split', async () => {
      const attempt = await prepare();
      bridge.recallAccount.mockResolvedValue({ status: 'rejected', reason: 'read-failed' });
      await expect(upgradeAccount(server.offer(), attempt)).rejects.toThrow(/could not read/);
      bridge.recallAccount.mockResolvedValue(known(true));
      await expect(upgradeAccount(server.offer(), attempt)).rejects.toMatchObject({
        name: 'CredentialError',
      });
      expect(server.sent(UPGRADE)).toEqual([]);
    });

    it('leads to recovery when the password does not open the old key', async () => {
      server.state.offer = { wrapped_private_key: other.wrapped };
      await expect(upgradeAccount(server.offer(), await prepare())).rejects.toThrow(
        /does not open the encryption key/
      );
    });

    const lost = () => Promise.reject(new TypeError('offline'));
    const instantly = () =>
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void) => {
        queueMicrotask(run);
        return 0;
      }) as never);

    it('sends identical bytes after a lost answer and a server error', async () => {
      const attempt = await prepare();
      server.state.upgradeAnswers = [lost, () => json({}, 503)];
      instantly();
      expect(await upgradeAccount(server.offer(), attempt)).toMatchObject({ upgraded: true });
      const bodies = server.sent(UPGRADE);
      expect(bodies).toHaveLength(3);
      expect(new Set(bodies).size).toBe(1);
    });

    it('says that the result is unknown after the last try', async () => {
      const attempt = await prepare();
      server.state.upgradeAnswers = [lost, lost, lost, lost];
      instantly();
      await expect(upgradeAccount(server.offer(), attempt)).rejects.toThrow(/could not confirm/);
      expect(server.sent(UPGRADE)).toHaveLength(4);
    });

    it.each([
      ['a refusal', 401, { code: 'upgrade_refused' }],
      ['a conflict', 409, { code: 'not_legacy' }],
    ])('starts the sign-in again after %s', async (_case, status, body) => {
      const attempt = await prepare();
      server.state.upgradeAnswers = [() => json(body, status)];
      const next = await upgradeAccount(server.offer(), attempt);
      expect(next).toMatchObject({ upgraded: false, decoy: false });
      expect(next.settings.nonceText).not.toBe(attempt.settings.nonceText);
      expect(server.sent(UPGRADE)).toHaveLength(1);
    });

    it.each([
      ['a pending enrolment', 409, { code: 'key_enrollment_pending' }, /on another device/],
      ['the rate limit', 429, {}, /Too many/],
      ['a bad request', 400, {}, /did not accept/],
    ])('stops at %s', async (_case, status, body, message) => {
      const attempt = await prepare();
      server.state.upgradeAnswers = [() => json(body, status)];
      await expect(upgradeAccount(server.offer(), attempt)).rejects.toThrow(message);
      expect(server.sent(UPGRADE)).toHaveLength(1);
    });

    it('refuses a second settings answer with another descriptor', async () => {
      const attempt = await prepare();
      server.state.upgradeAnswers = [() => json({ status: 'completed' })];
      server.state.descriptor = formatDescriptor(newDescriptor(REALM, 1));
      await expect(upgradeAccount(server.offer(), attempt)).rejects.toMatchObject({
        name: 'CredentialError',
      });
    });
  });
});

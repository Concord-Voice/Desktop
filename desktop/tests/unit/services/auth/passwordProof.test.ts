// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/renderer/services/system/apiClient', () => ({ apiFetch }));

import {
  newAccountKey,
  newKeyReplacement,
  passwordProblem,
  recoveredAccountFields,
} from '@/renderer/services/auth/passwordProof';
import { SERVER_TOO_OLD } from '@/renderer/services/auth/credentialSettings';
import {
  captureRuntimeServerSelection,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import type { SignInAttempt } from '@/renderer/services/auth/credentialSession';
import { exportRecoveryAccountKey, publicKeyOfAccountKey } from '@/renderer/utils/crypto/crypto';
import {
  deriveSplitCredential,
  formatDescriptor,
  newDescriptor,
  parseDescriptor,
} from '@/renderer/utils/crypto/splitCredential';
import {
  credentialBridge,
  json,
  legacyAccount,
  PASSWORD,
  REALM,
  type LegacyAccount,
} from '../../../helpers/splitServer';

const descriptor = newDescriptor(REALM, 4);
const attempt = {
  password: PASSWORD,
  settings: { descriptor, descriptorText: formatDescriptor(descriptor) },
  credential: { auth: 'current-auth' },
} as unknown as SignInAttempt;
const state = {
  protocol: 'split-auth-wrap-v1',
  descriptor: attempt.settings.descriptorText,
  realm: REALM,
  next_generation: 5,
  account_key_generation: 2,
};

describe('passwordProof', () => {
  beforeEach(() => void apiFetch.mockReset());

  it('makes a key that opens under the password and the descriptor it sends', async () => {
    const made = await newAccountKey(PASSWORD, REALM, 1);
    const parsed = parseDescriptor(made.fields.credential_descriptor, REALM);
    expect(parsed.generation).toBe(1);
    const { auth, wrap } = await deriveSplitCredential(PASSWORD, parsed);
    expect(auth).toBe(made.credential.auth);
    const key = await exportRecoveryAccountKey(made.fields.wrapped_private_key, wrap, () => {});
    expect(await publicKeyOfAccountKey(key)).toBe(made.fields.public_key);
    expect(Buffer.from(made.fields.key_derivation_salt, 'base64')).toEqual(
      Buffer.from(parsed.salt)
    );
  }, 60_000);

  it('makes no credential from an empty password', async () => {
    apiFetch.mockResolvedValue(json({ credential: state, e2ee_keys: {} }));
    await expect(newKeyReplacement({ ...attempt, password: '' })).rejects.toThrow(
      /needs a password/
    );
  });

  it('replaces the key at the next generation, and never sends the password', async () => {
    apiFetch.mockResolvedValue(json({ credential: state, e2ee_keys: {} }));
    const { body, credential, descriptorText } = await newKeyReplacement(attempt);
    expect(body).toMatchObject({
      current_password: 'current-auth', // pragma: allowlist secret
      new_password: credential.auth,
      credential_descriptor: descriptorText,
      account_key_generation: 2,
      acknowledge_data_loss: true,
    });
    expect(parseDescriptor(descriptorText, REALM).generation).toBe(5);
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
  }, 60_000);

  it.each([
    ['another descriptor', { descriptor: formatDescriptor(newDescriptor(REALM, 4)) }],
    ['another realm', { realm: '22222222-2222-4222-8222-222222222222' }],
    ['a skipped generation', { next_generation: 6 }],
    ['a legacy account', { protocol: 'legacy' }],
    ['a legacy account with a descriptor', { protocol: 'legacy', next_generation: 1 }],
  ])('refuses a key answer with %s', async (_case, change) => {
    apiFetch.mockResolvedValue(json({ credential: { ...state, ...change } }));
    await expect(newKeyReplacement(attempt)).rejects.toMatchObject({ name: 'CredentialError' });
  });

  it('stops when the key answer cannot be read', async () => {
    apiFetch.mockResolvedValue(json({}, 403));
    await expect(newKeyReplacement(attempt)).rejects.toThrow(/Could not read/);
  });

  it.each([
    ['Short-1', false],
    ['alllowercaseletters', false],
    ['lowercase-only-symbols', false],
    ['Lowercase-and-symbols', true],
    ['lowercase-and-digits-1', true],
    ['NoSymbolsHere12', true],
  ])('applies the strength rule of the server to %s', (password, accepted) => {
    expect(passwordProblem(password) === null).toBe(accepted);
  });

  describe('recovery', () => {
    const NEW = 'Recovered-password-9'; // pragma: allowlist secret
    const legacy = {
      protocol: 'legacy',
      realm: REALM,
      next_generation: 1,
      account_key_generation: 7,
    };
    let account: LegacyAccount;
    let bridge: ReturnType<typeof credentialBridge>;
    beforeAll(async () => {
      account = await legacyAccount();
    }, 60_000);
    beforeEach(() => {
      bridge = credentialBridge();
      vi.stubGlobal('electron', { credential: bridge });
      setRuntimeServerBase('https://chat.example');
    });
    const recoverWith = async (
      recovery: Parameters<typeof recoveredAccountFields>[0],
      withKey = true
    ) =>
      recoveredAccountFields(
        recovery,
        NEW,
        withKey ? await exportRecoveryAccountKey(account.wrapped, account.wrap, () => {}) : null,
        captureRuntimeServerSelection(),
        () => {}
      );

    it('wraps the same key under the new password', async () => {
      const fields = await recoverWith({ credential: legacy, public_key: account.publicKey });
      const next = parseDescriptor(String(fields.credential_descriptor), REALM);
      const { auth, wrap } = await deriveSplitCredential(NEW, next);
      expect(fields).toMatchObject({ new_password: auth, account_key_generation: 7 });
      expect(fields).not.toHaveProperty('public_key');
      const key = await exportRecoveryAccountKey(
        String(fields.wrapped_private_key),
        wrap,
        () => {}
      );
      expect(await publicKeyOfAccountKey(key)).toBe(account.publicKey);
      expect(JSON.stringify(fields)).not.toContain(NEW);
    }, 60_000);

    it('makes a new key when there is none to keep', async () => {
      const fields = await recoverWith({ credential: legacy }, false);
      expect(fields.public_key).toEqual(expect.any(String));
      expect(fields.public_key).not.toBe(account.publicKey);
    }, 60_000);

    it('refuses a recovered key that is not the one of the account', async () => {
      const other = await legacyAccount();
      await expect(
        recoverWith({ credential: legacy, public_key: other.publicKey })
      ).rejects.toThrow(/does not belong to this account/);
      await expect(recoverWith({ credential: legacy })).rejects.toMatchObject({
        name: 'CredentialError',
      });
    }, 60_000);

    it('stops at an old server and at a refused one', async () => {
      await expect(recoverWith({ public_key: account.publicKey })).rejects.toThrow(SERVER_TOO_OLD);
      bridge.claimRealm.mockResolvedValue({ status: 'rejected', reason: 'refused' });
      await expect(
        recoverWith({ credential: legacy, public_key: account.publicKey })
      ).rejects.toMatchObject({ name: 'SignInStoppedError' });
    });
  });
});

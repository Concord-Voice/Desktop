import { vi } from 'vitest';
import type * as CredentialSettingsModule from '@/renderer/services/auth/credentialSettings';
import type * as PasswordProofModule from '@/renderer/services/auth/passwordProof';
import type * as SplitCredentialModule from '@/renderer/utils/crypto/splitCredential';

/**
 * For the tests of the forms: `auth(<password>)` is the login secret of a password.
 * The real derivation has its tests in services/auth and utils/crypto.
 */
export const authOf = (password: string): string => `auth(${password})`;
export const REALM = '11111111-1111-4111-8111-111111111111';

export const newKeyFields = {
  wrapped_private_key: btoa('new-wrapped-key'),
  key_derivation_salt: btoa('new-salt'),
  key_derivation_alg: 'split-auth-wrap-v1',
  credential_descriptor: 'new-descriptor',
  public_key: 'bmV3LXB1YmxpYy1rZXk=',
};

export const newKey = (password: string) => ({
  descriptorText: newKeyFields.credential_descriptor,
  credential: { auth: authOf(password), wrap: 'new-wrap', prefs: 'new-prefs' },
  wrapped: newKeyFields.wrapped_private_key,
  fields: newKeyFields,
});

export const fakePasswordProof = async (original: () => Promise<typeof PasswordProofModule>) => ({
  ...(await original()),
  newAccountKey: vi.fn(async (password: string) => newKey(password)),
  recoveredAccountFields: vi.fn(async (_recovery: unknown, password: string) => ({
    ...newKeyFields,
    new_password: authOf(password),
    account_key_generation: 1,
  })),
});

export const fakeCredentialSettings = async (
  original: () => Promise<typeof CredentialSettingsModule>
) => ({
  ...(await original()),
  fetchCredentialSettings: vi.fn(async () => ({
    descriptor: { realm: REALM },
    descriptorText: 'server-descriptor',
  })),
});

export const fakeSplitCredential = async (
  original: () => Promise<typeof SplitCredentialModule>
) => ({
  ...(await original()),
  deriveSplitCredential: vi.fn(async (password: string) => ({ auth: authOf(password) })),
});

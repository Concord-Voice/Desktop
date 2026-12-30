import { vi } from 'vitest';
import type { SignInAttempt } from '@/renderer/services/auth/credentialSession';
import type { SignInName } from '@/renderer/services/auth/credentialSettings';
import type { RuntimeServerSelection } from '@/renderer/services/system/runtimeServerBase';

/** What WebCrypto reports when a key does not open: the only failure that may offer the reset. */
export const wrongKey = (): Error => new DOMException('does not open', 'OperationError');

export const fakeAttempt = (
  name: SignInName,
  password: string,
  selection: RuntimeServerSelection
): SignInAttempt =>
  ({
    name,
    password,
    selection,
    settings: { descriptorText: 'mock-descriptor' },
    credential: { auth: 'mock-auth' },
    legacyProof: 'mock-proof',
    decoy: false,
    upgraded: false,
  }) as unknown as SignInAttempt;

/** For the sign-in form's own tests. The protocol has its tests in services/auth. */
export const mockCredentialSession = () => ({
  prepareSignIn: vi.fn(async (...args: Parameters<typeof fakeAttempt>) => fakeAttempt(...args)),
  signInFields: (attempt: SignInAttempt) => ({
    ...attempt.name,
    auth: attempt.credential.auth,
    legacy_proof: attempt.legacyProof,
    nonce: 'mock-nonce',
  }),
  requireSplitKeys: vi.fn(),
  explainRefusal: vi.fn(async () => ''),
  rememberAccount: vi.fn(async () => {}),
  upgradeAccount: vi.fn(),
  isUpgradeOffer: (body: unknown) =>
    typeof body === 'object' && body !== null && 'credential_upgrade' in body,
  nameText: (name: SignInName) => ('identifier' in name ? name.identifier : name.email),
});

export const mockPasswordProof = () => ({
  newKeyReplacement: vi.fn(async (attempt: SignInAttempt) => ({
    descriptorText: 'new-descriptor',
    credential: { auth: 'new-auth' },
    wrapped: 'new-wrapped',
    body: {
      wrapped_private_key: 'new-wrapped', // pragma: allowlist secret
      current_password: attempt.credential.auth,
      new_password: 'new-auth', // pragma: allowlist secret
      acknowledge_data_loss: true,
    },
  })),
});

/**
 * Makes a new split credential for the flows that set one (ADR-0051; Desktop design,
 * section 8). Each opens its new wrap again before the caller submits it.
 */
import { z } from 'zod';
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  exportPublicKey,
  exportRecoveryAccountKey,
  generateKeyPair,
  importPublicKey,
  publicKeyOfAccountKey,
  rewrapRecoveryAccountKey,
  unwrapPrivateKey,
  wrapPrivateKey,
} from '../../utils/crypto/crypto';
import {
  CredentialError,
  SPLIT_PROTOCOL,
  deriveSplitCredential,
  formatDescriptor,
  newDescriptor,
  parseDescriptor,
  type CredentialDescriptor,
  type SplitCredential,
} from '../../utils/crypto/splitCredential';
import { apiFetch } from '../system/apiClient';
import type { RuntimeServerSelection } from '../system/runtimeServerBase';
import type { SignInAttempt } from './credentialSession';
import { SERVER_TOO_OLD, SignInStoppedError, claimRealm } from './credentialSettings';

const CHARACTER_TYPES = [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/];

/** The rule that the server cannot apply to a password it never sees. */
export function passwordProblem(password: string): string | null {
  if (password.length < 12) return 'Password must be at least 12 characters';
  return CHARACTER_TYPES.filter((type) => type.test(password)).length < 3
    ? 'Use at least three of these: uppercase letters, lowercase letters, numbers, special characters'
    : null;
}

/** The fields that carry a wrapped account key in every request. */
interface KeyFields {
  readonly wrapped_private_key: string;
  readonly key_derivation_salt: string;
  readonly key_derivation_alg: typeof SPLIT_PROTOCOL;
  readonly credential_descriptor: string;
}

export interface WrappedAccountKey {
  readonly descriptorText: string;
  readonly credential: SplitCredential;
  readonly wrapped: string;
  readonly fields: KeyFields;
}

export interface NewAccountKey extends WrappedAccountKey {
  readonly fields: KeyFields & { readonly public_key: string };
}

/** Where a new credential belongs. */
export interface CredentialPlace {
  readonly realm: string;
  readonly generation: number;
}

async function newCredential(password: string, { realm, generation }: CredentialPlace) {
  if (password === '') throw new TypeError('A new credential needs a password');
  const descriptor = newDescriptor(realm, generation);
  const descriptorText = formatDescriptor(descriptor);
  parseDescriptor(descriptorText, realm);
  const credential = await deriveSplitCredential(password, descriptor);
  return { descriptor, descriptorText, credential };
}

const keyFields = (
  descriptor: CredentialDescriptor,
  descriptorText: string,
  wrapped: string
): KeyFields => ({
  wrapped_private_key: wrapped,
  key_derivation_salt: arrayBufferToBase64(descriptor.salt.buffer),
  key_derivation_alg: SPLIT_PROTOCOL,
  credential_descriptor: descriptorText,
});

/** A new account key under a new credential. */
export async function newAccountKey(
  password: string,
  realm: string,
  generation: number
): Promise<NewAccountKey> {
  const { descriptor, descriptorText, credential } = await newCredential(password, {
    realm,
    generation,
  });
  const { privateKey, publicKey } = await generateKeyPair();
  const wrapped = arrayBufferToBase64(await wrapPrivateKey(privateKey, credential.wrap));
  await unwrapPrivateKey(base64ToArrayBuffer(wrapped), credential.wrap);
  return {
    descriptorText,
    credential,
    wrapped,
    fields: {
      ...keyFields(descriptor, descriptorText, wrapped),
      public_key: await exportPublicKey(publicKey),
    },
  };
}

/**
 * Wraps an existing account key under a new credential, and opens the result again: the
 * request overwrites the only copy under the password, and the server sees only its size.
 */
export async function rewrapAccountKey(
  pkcs8: ArrayBuffer,
  publicKey: string,
  password: string,
  place: CredentialPlace,
  assertCurrent: () => void
): Promise<WrappedAccountKey> {
  const { descriptor, descriptorText, credential } = await newCredential(password, place);
  const wrapped = await rewrapRecoveryAccountKey(pkcs8, credential.wrap, assertCurrent);
  const again = await exportRecoveryAccountKey(wrapped, credential.wrap, assertCurrent);
  const reopened = await publicKeyOfAccountKey(again).finally(() => new Uint8Array(again).fill(0));
  if (reopened !== publicKey) throw new Error('The new wrapped key does not open.');
  return {
    descriptorText,
    credential,
    wrapped,
    fields: keyFields(descriptor, descriptorText, wrapped),
  };
}

const CredentialStateSchema = z.object({
  credential: z.object({
    protocol: z.enum(['legacy', SPLIT_PROTOCOL]),
    descriptor: z.string().optional(),
    realm: z.string(),
    next_generation: z.number().int().positive(),
    account_key_generation: z.number().int().positive(),
  }),
});

/** Where the next credential of an account belongs, and the account key it is written for. */
export interface NextCredential extends CredentialPlace {
  readonly accountKeyGeneration: number;
}

/** Reads the `credential` part of an answer. `expected` is the descriptor of this session. */
export function nextCredential(body: unknown, expected?: string): NextCredential {
  const parsed = CredentialStateSchema.safeParse(body);
  if (!parsed.success) throw new CredentialError();
  const state = parsed.data.credential;
  if (
    expected !== undefined &&
    (state.protocol !== SPLIT_PROTOCOL || state.descriptor !== expected)
  ) {
    throw new CredentialError();
  }
  const current =
    state.protocol === SPLIT_PROTOCOL
      ? parseDescriptor(state.descriptor ?? '', state.realm).generation
      : 0;
  if (state.next_generation !== current + 1) throw new CredentialError();
  return {
    realm: state.realm,
    generation: state.next_generation,
    accountKeyGeneration: state.account_key_generation,
  };
}

export interface KeyReplacement extends NewAccountKey {
  /** The body of `PUT /users/me/keys`, without the MFA code. */
  readonly body: Readonly<Record<string, unknown>>;
}

/** A replacement for the account key of a session that `attempt` just made. */
export async function newKeyReplacement(attempt: SignInAttempt): Promise<KeyReplacement> {
  const response = await apiFetch('/api/v1/users/me/keys');
  if (!response.ok) throw new Error('Could not read the state of your encryption keys.');
  const { realm, generation, accountKeyGeneration } = nextCredential(
    await response.json().catch(() => null),
    attempt.settings.descriptorText
  );
  const next = await newAccountKey(attempt.password, realm, generation);
  return {
    ...next,
    body: {
      ...next.fields,
      current_password: attempt.credential.auth,
      new_password: next.credential.auth,
      account_key_generation: accountKeyGeneration,
      acknowledge_data_loss: true,
    },
  };
}

export class RecoveredOtherKeyError extends SignInStoppedError {
  constructor() {
    super(
      'The recovered key does not belong to this account any more. Reset the account without it.'
    );
    this.name = 'RecoveredOtherKeyError';
  }
}

/**
 * The key part of `/auth/recovery/reset-password` and `/auth/recovery/reset-account`.
 * `recovery` is the answer that carried the recovery token. With `pkcs8` the account keeps
 * its key, which must be the one that the account has now.
 */
export async function recoveredAccountFields(
  recovery: { readonly credential?: unknown; readonly public_key?: string },
  password: string,
  pkcs8: ArrayBuffer | null,
  selection: RuntimeServerSelection,
  assertCurrent: () => void
): Promise<Readonly<Record<string, unknown>>> {
  if (recovery.credential === undefined) throw new SignInStoppedError(SERVER_TOO_OLD);
  const next = nextCredential(recovery);
  await claimRealm(next.realm, selection);
  assertCurrent();
  let made: WrappedAccountKey;
  if (pkcs8) {
    if (!recovery.public_key) throw new CredentialError();
    const publicKey = await publicKeyOfAccountKey(pkcs8);
    if (publicKey !== (await exportPublicKey(await importPublicKey(recovery.public_key)))) {
      throw new RecoveredOtherKeyError();
    }
    made = await rewrapAccountKey(pkcs8, publicKey, password, next, assertCurrent);
  } else {
    made = await newAccountKey(password, next.realm, next.generation);
  }
  assertCurrent();
  return {
    ...made.fields,
    new_password: made.credential.auth,
    account_key_generation: next.accountKeyGeneration,
  };
}

/**
 * Sign-in with the split credential, and the upgrade of a legacy account (ADR-0051; Desktop
 * design, sections 4 to 6). The password never leaves this device.
 *
 * What breaks it: sending a legacy proof when this device cannot tell whether the account is
 * split; building a second submission for one upgrade ticket; remembering a key or a mark
 * before a key opened under the split credential.
 */
import { z } from 'zod';
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  deriveKeyArgon2id,
  derivePreferencesKeyArgon2id,
  exportPublicKey,
  exportRecoveryAccountKey,
  importPublicKey,
  importWrappingKey,
  publicKeyOfAccountKey,
  reencryptBlob,
  unwrapPrivateKey,
} from '../../utils/crypto/crypto';
import {
  CredentialError,
  SPLIT_PROTOCOL,
  decodeExact,
  decoyLegacyProof,
  deriveSplitCredential,
  legacyLoginProof,
  openUpgradeChallenge,
  parseDescriptor,
  upgradeProof,
  type SplitCredential,
  type UpgradeBlob,
  type UpgradeSubmission,
} from '../../utils/crypto/splitCredential';
import { errorMessage } from '../../utils/runtime/redactError';
import type { EmailPolicy } from '../../stores/ui/clientConfigStore';
import type { E2EESessionKeys } from '../e2ee/e2eeService';
import { apiFetchInContext, type ApiRequestContext } from '../system/requestContext';
import type { RuntimeServerSelection } from '../system/runtimeServerBase';
import {
  RATE_LIMITED,
  SERVER_TOO_OLD,
  SignInStoppedError,
  claimRealm,
  fetchCredentialSettings,
  requireCurrentServer,
  signInName,
  type CredentialSettings,
  type SignInName,
} from './credentialSettings';
import { rewrapAccountKey, type WrappedAccountKey } from './passwordProof';

/** Why this device cannot tell whether an account is split. */
type MemoryProblem = 'damaged' | 'failed';

interface Recalled {
  readonly split: boolean;
  readonly publicKeys: readonly string[];
  readonly serverKeys: readonly string[];
  readonly problem?: MemoryProblem;
}

/** One sign-in. A nonce works once, so each attempt starts at the settings request. */
export interface SignInAttempt {
  readonly name: SignInName;
  readonly selection: RuntimeServerSelection;
  readonly settings: CredentialSettings;
  readonly credential: SplitCredential;
  readonly legacyProof: string;
  /** `legacyProof` is random, so an honest server cannot offer an upgrade. */
  readonly decoy: boolean;
  readonly problem?: MemoryProblem;
  /**
   * For the upgrade: the salt of the old wrapping key arrives only in the offer. For the
   * key reset at sign-in, also of a split account: it makes a new credential.
   */
  readonly password: string;
  /** The second sign-in, after a completed upgrade. */
  readonly upgraded: boolean;
}

export const nameText = (name: SignInName): string =>
  'identifier' in name ? name.identifier : name.email;

/** Every failure counts as "split": the app must not send a legacy proof then. */
async function recall(
  names: readonly string[],
  selection: RuntimeServerSelection
): Promise<Recalled> {
  const answer = await globalThis.electron?.credential
    ?.recallAccount(names, selection.apiBase)
    .catch(() => null);
  requireCurrentServer(selection);
  if (answer?.status === 'ok') return answer;
  return {
    split: true,
    publicKeys: [],
    serverKeys: [],
    problem: answer?.reason === 'damaged' ? 'damaged' : 'failed',
  };
}

export async function prepareSignIn(
  name: SignInName,
  password: string,
  selection: RuntimeServerSelection
): Promise<SignInAttempt> {
  const settings = await fetchCredentialSettings(name, selection);
  const text = nameText(name);
  const { split, problem } = await recall([text], selection);
  const credential = await deriveSplitCredential(password, settings.descriptor);
  // Also for a split account: the time to the request must not show what the app knows.
  const proof = await legacyLoginProof(
    password,
    settings.legacySalt,
    settings.descriptor,
    text,
    settings.nonce
  );
  requireCurrentServer(selection);
  return {
    name,
    selection,
    settings,
    credential,
    legacyProof: split ? decoyLegacyProof() : proof,
    decoy: split,
    problem,
    password,
    upgraded: false,
  };
}

/** The fields that a sign-in request has in place of the password. */
export const signInFields = (attempt: SignInAttempt): Record<string, string> => ({
  ...attempt.name,
  auth: attempt.credential.auth,
  legacy_proof: attempt.legacyProof,
  nonce: attempt.settings.nonceText,
});

/** The keys of a session answer must belong to the descriptor that this attempt used. */
export function requireSplitKeys(
  attempt: SignInAttempt,
  keys: { readonly key_derivation_alg?: string; readonly key_derivation_salt: string }
): void {
  if (
    keys.key_derivation_alg !== SPLIT_PROTOCOL ||
    keys.key_derivation_salt !== arrayBufferToBase64(attempt.settings.descriptor.salt.buffer)
  ) {
    throw new CredentialError();
  }
}

const KeyAnswerSchema = z.object({
  // Absent on a server from before the split.
  credential: z
    .object({
      protocol: z.enum(['legacy', SPLIT_PROTOCOL]),
      descriptor: z.string().optional(),
      realm: z.string(),
    })
    .optional(),
  e2ee_keys: z.object({
    key_derivation_salt: z.string(),
    key_derivation_alg: z.string().optional(),
  }),
});

/**
 * The credential that opens the key answer of a session made without the password, or `null`
 * for a legacy account, which `upgradeSignedInAccount` must upgrade first. An account that
 * this device knows as split never becomes legacy again.
 */
export async function unlockCredential(
  body: unknown,
  password: string,
  names: readonly (string | undefined)[],
  selection: RuntimeServerSelection
): Promise<(SplitCredential & { readonly descriptor: string }) | null> {
  const parsed = KeyAnswerSchema.safeParse(body);
  if (!parsed.success) throw new CredentialError();
  const { credential: state, e2ee_keys: keys } = parsed.data;
  if (!state) throw new SignInStoppedError(SERVER_TOO_OLD);
  if (state.protocol !== SPLIT_PROTOCOL) {
    await claimRealm(state.realm, selection);
    const known = await recall(
      names.filter((name): name is string => !!name),
      selection
    );
    if (known.problem) throw new SignInStoppedError((await explainMemory(known.problem)).trim());
    if (known.split) throw new CredentialError();
    return null;
  }
  const text = state.descriptor ?? '';
  const descriptor = parseDescriptor(text, state.realm);
  if (
    keys.key_derivation_alg !== SPLIT_PROTOCOL ||
    keys.key_derivation_salt !== arrayBufferToBase64(descriptor.salt.buffer)
  ) {
    throw new CredentialError();
  }
  await claimRealm(descriptor.realm, selection);
  return { ...(await deriveSplitCredential(password, descriptor)), descriptor: text };
}

const REFUSED_USERNAME =
  ' If this username belonged to another account before, sign in with the email address.';
const REFUSED_MEMORY: Readonly<Record<MemoryProblem, string>> = {
  failed:
    ' The app could not read what this device knows about your account. An account that has not signed in since the last update cannot sign in until that works. Restart the app and try again.',
  damaged:
    ' What this device knew about your accounts was damaged. An account that has not signed in since the last update cannot sign in until you reset it. Try again to see the question.',
};

/** Offers to reset a damaged file. */
async function explainMemory(problem: MemoryProblem): Promise<string> {
  if (problem === 'failed') return REFUSED_MEMORY.failed;
  const reset = await globalThis.electron?.credential?.resetAccountMemory().catch(() => null);
  return reset === true
    ? ' The damaged account list on this device was reset. Try again.'
    : REFUSED_MEMORY.damaged;
}

/**
 * What to add to the server's "invalid credentials" when a random proof went out, because a
 * legacy account is refused then even with the right password.
 */
export async function explainRefusal(attempt: SignInAttempt): Promise<string> {
  if (attempt.problem) return explainMemory(attempt.problem);
  return attempt.decoy && !nameText(attempt.name).includes('@') ? REFUSED_USERNAME : '';
}

/**
 * Remembers the public key of the account key that `keys` opens, and that the account is
 * split when its credential is. A failure costs only the memory: the next sign-in tries again.
 */
export async function rememberAccount(
  names: readonly (string | undefined)[],
  keys: E2EESessionKeys,
  selection: RuntimeServerSelection
): Promise<void> {
  try {
    const known = [...new Set(names.filter((name): name is string => !!name?.trim()))];
    const pkcs8 = await exportRecoveryAccountKey(
      keys.wrappedPrivateKeyBase64,
      await importWrappingKey(keys.wrappingKeyBase64),
      () => requireCurrentServer(selection)
    );
    const publicKey = await publicKeyOfAccountKey(pkcs8).finally(() => wipe(pkcs8));
    requireCurrentServer(selection);
    const answer = await globalThis.electron?.credential?.rememberAccount(
      { names: known, publicKey, split: keys.credentialDescriptor !== undefined },
      selection.apiBase
    );
    if (answer?.status !== 'ok') console.warn('Could not remember this account:', answer?.reason);
  } catch (error) {
    console.warn('Could not remember this account:', errorMessage(error));
  }
}

/**
 * For a restored session: claims the server's identity when this device has none for the
 * address, and remembers the account's public key. An account that upgrades later then has a
 * key to compare with. Derives nothing, and never ends the session.
 */
export async function settleRestoredSession(
  user: { readonly id: string; readonly email?: string; readonly username: string },
  keys: E2EESessionKeys,
  emailPolicy: EmailPolicy,
  selection: RuntimeServerSelection
): Promise<void> {
  const names = [user.id, user.email, user.username].filter(
    (name): name is string => !!name?.trim()
  );
  try {
    const known = await globalThis.electron?.credential?.recallAccount(names, selection.apiBase);
    const text = user.email || (emailPolicy === 'required' ? '' : user.username);
    if (known?.status === 'rejected' && known.reason === 'no-realm' && text) {
      await fetchCredentialSettings(signInName(text, emailPolicy), selection);
    }
  } catch (error) {
    console.warn('Could not check the identity of this server:', errorMessage(error));
  }
  await rememberAccount(names, keys, selection);
}

const wipe = (bytes: ArrayBuffer) => new Uint8Array(bytes).fill(0);

// ---- Upgrade -------------------------------------------------------------------------------

/** In the order that the proof binds them. */
const DOCUMENTS = [
  'preferences',
  'saved_gifs',
  'friend_organization',
  'link_preview_policy',
  'presence_overrides',
] as const;

const StoredBlobSchema = z.object({
  version: z
    .string()
    .regex(/^(?:0|[1-9]\d{0,15})$/)
    .transform(Number)
    .refine(Number.isSafeInteger),
  encrypted_data: z.string(),
});

const OfferSchema = z.object({
  credential_upgrade: z.object({
    ticket: z.string(),
    challenge: z.string(),
    account_id: z.string().min(1),
    public_key: z.string().min(1),
    wrapped_private_key: z.string().min(1),
    key_derivation_salt: z.string(),
    key_derivation_alg: z.literal('argon2id'),
    credential_realm: z.string(),
    next_generation: z.literal(1),
    preferences: StoredBlobSchema,
    saved_gifs: StoredBlobSchema,
    friend_organization: StoredBlobSchema,
    link_preview_policy: StoredBlobSchema,
    presence_overrides: StoredBlobSchema,
  }),
});
type UpgradeOffer = z.infer<typeof OfferSchema>['credential_upgrade'];

export const isUpgradeOffer = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && 'credential_upgrade' in body;

const OTHER_KEY =
  'The encryption key of this account is not the one that this device knows. Another device may have replaced it. The app stopped before it changed anything. Use "Forgot password?" to recover the account.';
const NOT_NEW =
  'The app stopped before it changed anything. If you used this account on this device before, another device or the server may have replaced its encryption key. Use "Forgot password?" to recover the account.';
const KEY_DOES_NOT_OPEN =
  'Your password is correct, but it does not open the encryption key of this account. Use "Forgot password?" to recover the account.';
const ENROLLMENT_PENDING =
  'This account is changing its encryption keys on another device. Finish that first, then sign in again.';
const RESULT_UNKNOWN =
  'The app could not confirm that your account was updated. Check your connection, then sign in again.';
const UPGRADE_FAILED =
  'The server did not accept the update of your account. Nothing was changed. Try again later.';

/** The checks that need no key. A failure is an error of the server, never of the user. */
function checkOffer(body: unknown, attempt: SignInAttempt): UpgradeOffer {
  const parsed = OfferSchema.safeParse(body);
  if (!parsed.success || attempt.decoy) throw new CredentialError();
  const offer = parsed.data.credential_upgrade;
  const salt = decodeExact(offer.key_derivation_salt, 16);
  if (
    offer.credential_realm !== attempt.settings.descriptor.realm ||
    salt.every((byte, i) => byte === attempt.settings.legacySalt[i])
  ) {
    throw new CredentialError();
  }
  return offer;
}

/** Opens the old account key and checks that it is the account's key as this device knows it. */
async function openLegacyKey(
  offer: UpgradeOffer,
  attempt: SignInAttempt
): Promise<{ pkcs8: ArrayBuffer; publicKey: string }> {
  const { selection } = attempt;
  const legacyWrap = await deriveKeyArgon2id(
    attempt.password,
    decodeExact(offer.key_derivation_salt, 16)
  );
  const pkcs8 = await exportRecoveryAccountKey(offer.wrapped_private_key, legacyWrap, () =>
    requireCurrentServer(selection)
  ).catch((error: unknown) => {
    throw error instanceof SignInStoppedError ? error : new SignInStoppedError(KEY_DOES_NOT_OPEN);
  });
  try {
    const publicKey = await publicKeyOfAccountKey(pkcs8);
    const offered = await exportPublicKey(await importPublicKey(offer.public_key));
    // The server supplies the id, so the typed name is looked up too.
    const known = await recall([nameText(attempt.name), offer.account_id], selection);
    if (known.problem) throw new SignInStoppedError(REFUSED_MEMORY[known.problem].trim());
    // A split account has no legacy key to offer.
    if (known.split) throw new CredentialError();
    if (publicKey !== offered || known.publicKeys.some((key) => key !== publicKey)) {
      throw new SignInStoppedError(OTHER_KEY);
    }
    // The server chose the id, and may have refused the saved session that knew the names.
    if (known.serverKeys.length > 0 && !known.serverKeys.includes(publicKey)) {
      const isNew = await globalThis.electron?.credential
        ?.confirmNewAccount(selection.apiBase)
        .catch(() => false);
      requireCurrentServer(selection);
      if (isNew !== true) throw new SignInStoppedError(NOT_NEW);
    }
    return { pkcs8, publicKey };
  } catch (error) {
    wipe(pkcs8);
    throw error;
  }
}

/** A nonce and a tag alone are 28 bytes, so anything shorter was never encrypted. */
const isCiphertext = (data: string): boolean =>
  data.length >= 40 && data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data);

async function buildSubmission(
  offer: UpgradeOffer,
  next: WrappedAccountKey,
  attempt: SignInAttempt
): Promise<string> {
  const oldPrefs = await derivePreferencesKeyArgon2id(
    attempt.password,
    decodeExact(offer.key_derivation_salt, 16)
  );
  const blobs: UpgradeBlob[] = [];
  for (const name of DOCUMENTS) {
    const { version, encrypted_data: data } = offer[name];
    blobs.push({
      version,
      data: !isCiphertext(data) ? '' : await reencryptBlob(data, oldPrefs, next.credential.prefs),
    });
  }
  const submission: UpgradeSubmission = {
    accountId: offer.account_id,
    descriptor: next.descriptorText,
    auth: next.credential.auth,
    wrappedPrivateKey: next.wrapped,
    blobs: blobs as unknown as UpgradeSubmission['blobs'],
  };
  const ticket = decodeExact(offer.ticket, 32);
  const secret = await openUpgradeChallenge(
    await unwrapPrivateKey(base64ToArrayBuffer(next.wrapped), next.credential.wrap),
    ticket,
    new Uint8Array(base64ToArrayBuffer(offer.challenge))
  );
  const proof = await upgradeProof(secret, ticket, submission).finally(() => secret.fill(0));
  return JSON.stringify({
    ticket: offer.ticket,
    account_id: submission.accountId,
    credential_descriptor: submission.descriptor,
    auth: submission.auth,
    wrapped_private_key: submission.wrappedPrivateKey,
    ...Object.fromEntries(
      DOCUMENTS.map((name, i) => [
        name,
        { expected_version: String(blobs[i].version), encrypted_data: blobs[i].data },
      ])
    ),
    upgrade_proof: proof,
  });
}

const RETRY_DELAYS_MS = [1_000, 3_000, 9_000];

/** `null` means that the server's answer decides nothing, so the same bytes may go out again. */
async function readUpgradeAnswer(
  response: Response | null
): Promise<'completed' | 'sign-in-again' | null> {
  if (!response) return null;
  const answer = (await response.json().catch(() => null)) as {
    status?: unknown;
    code?: unknown;
  } | null;
  if (response.ok) return answer?.status === 'completed' ? 'completed' : null;
  if (response.status === 409 && answer?.code === 'key_enrollment_pending') {
    throw new SignInStoppedError(ENROLLMENT_PENDING);
  }
  if (response.status === 401 || response.status === 409) return 'sign-in-again';
  if (response.status === 429) throw new SignInStoppedError(RATE_LIMITED);
  if (response.status < 500) throw new SignInStoppedError(UPGRADE_FAILED);
  return null;
}

/** Sends the same bytes until the server gives a clear answer. */
async function submitUpgrade(
  body: string,
  selection: RuntimeServerSelection
): Promise<'completed' | 'sign-in-again'> {
  for (const delay of [...RETRY_DELAYS_MS, null]) {
    requireCurrentServer(selection);
    const response = await fetch(`${selection.apiBase}/api/v1/auth/credential-upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body,
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    const answer = await readUpgradeAnswer(response);
    if (answer) return answer;
    if (delay !== null) await new Promise((resolve) => setTimeout(resolve, delay));
  }
  throw new SignInStoppedError(RESULT_UNKNOWN);
}

/** Moves the account that `body` offers. `null`: the server refused because something changed. */
async function moveAccount(
  body: unknown,
  attempt: SignInAttempt
): Promise<WrappedAccountKey | null> {
  const offer = checkOffer(body, attempt);
  const { pkcs8, publicKey } = await openLegacyKey(offer, attempt);
  const { password, selection, settings } = attempt;
  const place = { realm: settings.descriptor.realm, generation: 1 };
  const next = await rewrapAccountKey(pkcs8, publicKey, password, place, () =>
    requireCurrentServer(selection)
  ).finally(() => wipe(pkcs8));
  const submission = await buildSubmission(offer, next, attempt);
  return (await submitUpgrade(submission, selection)) === 'completed' ? next : null;
}

/**
 * Upgrades the account that `body` offers, and prepares the sign-in that must follow. That is
 * a second sign-in with the new credential, or a fresh one when the server refused because
 * something changed. Nothing is remembered here: the second sign-in does that.
 */
export async function upgradeAccount(
  body: unknown,
  attempt: SignInAttempt
): Promise<SignInAttempt> {
  const { name, password, selection } = attempt;
  const next = await moveAccount(body, attempt);
  if (!next) return prepareSignIn(name, password, selection);
  const settings = await fetchCredentialSettings(name, selection);
  if (settings.descriptorText !== next.descriptorText) throw new CredentialError();
  return {
    name,
    selection,
    settings,
    credential: next.credential,
    legacyProof: decoyLegacyProof(),
    decoy: true,
    password,
    upgraded: true,
  };
}

/** What came of a request for an upgrade. `status` 0: the app stopped, `body.error` says why. */
export type SignedInUpgrade =
  | { readonly kind: 'ok' }
  | { readonly kind: 'refused'; readonly status: number; readonly body: unknown };

/** The code of a stop after which only a new sign-in may go on. */
export const SIGN_IN_AGAIN = 'sign_in_again';
const OTHER_NAME =
  'This is not the sign-in name of the account that you are signed in to. If you are sure that it is right, do not continue.';
/** No second try under another name: the server called an account legacy that is split. */
const calledLegacy = (): SignedInUpgrade => ({
  kind: 'refused',
  status: 0,
  body: { error: new CredentialError().message, code: SIGN_IN_AGAIN },
});
const UPGRADE_CHANGED = 'Your account changed during the update. Try again.';

/**
 * Upgrades the legacy account of a session that a provider sign-in made (Desktop design,
 * section 6). The user types `typed`: every name in the session comes from the server, which
 * could otherwise hide an account that this device knows as split. So the typed name is looked
 * up before it is compared with the session's. Success ends the session.
 */
export async function upgradeSignedInAccount(
  typed: string,
  session: { readonly userId: string; readonly name: SignInName },
  password: string,
  mfaCode: string | undefined,
  context: ApiRequestContext
): Promise<SignedInUpgrade> {
  try {
    const known = await recall([typed.trim()], context.serverSelection);
    if (known.problem) throw new SignInStoppedError((await explainMemory(known.problem)).trim());
    if (known.split) return calledLegacy();
    if (typed.trim().toLowerCase() !== nameText(session.name).toLowerCase()) {
      throw new SignInStoppedError(OTHER_NAME);
    }
    // The server checks the proof over the name as it stores it, so not over the typed spelling.
    const attempt = await prepareSignIn(session.name, password, context.serverSelection);
    if (attempt.problem) {
      throw new SignInStoppedError((await explainMemory(attempt.problem)).trim());
    }
    if (attempt.decoy) return calledLegacy();
    const response = await apiFetchInContext(
      '/api/v1/users/me/credential-upgrade/ticket',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          legacy_proof: attempt.legacyProof,
          nonce: attempt.settings.nonceText,
          ...(mfaCode ? { mfa_code: mfaCode } : {}),
        }),
      },
      context
    );
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) return { kind: 'refused', status: response.status, body };
    if (checkOffer(body, attempt).account_id !== session.userId) throw new CredentialError();
    if (!(await moveAccount(body, attempt))) throw new SignInStoppedError(UPGRADE_CHANGED);
    return { kind: 'ok' };
  } catch (error) {
    if (!(error instanceof SignInStoppedError)) throw error;
    const code = error.message === RESULT_UNKNOWN ? SIGN_IN_AGAIN : undefined;
    return { kind: 'refused', status: 0, body: { error: error.message, code } };
  }
}

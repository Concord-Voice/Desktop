/**
 * The first request of every password sign-in (ADR-0051): the settings for a sign-in name,
 * then the check that this is the server this device knows. Nothing may be derived from the
 * password before `fetchCredentialSettings` returned.
 */
import { z } from 'zod';
import {
  CredentialError,
  decodeExact,
  parseDescriptor,
  type CredentialDescriptor,
} from '../../utils/crypto/splitCredential';
import type { EmailPolicy } from '../../stores/ui/clientConfigStore';
import {
  runtimeServerSelectionIsCurrent,
  type RuntimeServerSelection,
} from '../system/runtimeServerBase';

/** The sign-in name, in the one field that the server's sign-in policy reads. */
export type SignInName = { readonly identifier: string } | { readonly email: string };

/** Trimmed once: the settings, the sign-in and the proof must all use the same text. */
export const signInName = (text: string, emailPolicy: EmailPolicy): SignInName =>
  emailPolicy === 'required' ? { email: text.trim() } : { identifier: text.trim() };

export interface CredentialSettings {
  readonly descriptor: CredentialDescriptor;
  readonly descriptorText: string;
  readonly legacySalt: Uint8Array<ArrayBuffer>;
  readonly nonce: Uint8Array<ArrayBuffer>;
  readonly nonceText: string;
}

/** A sign-in that had to stop, with a message for the user. */
export class SignInStoppedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignInStoppedError';
  }
}

export const SERVER_TOO_OLD =
  'This server needs an update before this version of Concord Voice can sign in. Ask the person who runs the server to update it.';
export const RATE_LIMITED = 'Too many sign-in attempts. Wait 15 minutes, then try again.';
const UNAVAILABLE = 'Could not reach the server. Check your connection and try again.';
const SELECTION_CHANGED = 'Server selection changed. Please try again.';
const CLAIM_FAILED =
  'The app could not check the identity of this server on this device, so it did not sign in.';
const CLAIM_REFUSED: Readonly<Record<string, string>> = {
  declined: 'Sign-in stopped, because the identity of this server was not confirmed.',
  busy: 'Another question is open in the app. Answer it, then try again.',
  'not-foreground': 'Switch to this server, then try again.',
};

export function requireCurrentServer(selection: RuntimeServerSelection): void {
  if (!runtimeServerSelectionIsCurrent(selection)) throw new SignInStoppedError(SELECTION_CHANGED);
}

const SettingsSchema = z.strictObject({
  credential_descriptor: z.string(),
  legacy_salt: z.string(),
  // Literals: the app never uses cost values that a server chose.
  legacy_kdf: z.strictObject({
    alg: z.literal('argon2id'),
    memory_kib: z.literal(65536),
    iterations: z.literal(3),
    parallelism: z.literal(4),
  }),
  nonce: z.string(),
});

/** The realm that a descriptor names. `parseDescriptor` then checks the whole text. */
export function realmOf(descriptorText: string): string {
  try {
    const fields: unknown = JSON.parse(descriptorText);
    if (Array.isArray(fields) && typeof fields[1] === 'string') return fields[1];
  } catch {
    // Reported below.
  }
  throw new CredentialError();
}

function parseSettings(body: unknown): CredentialSettings {
  const parsed = SettingsSchema.safeParse(body);
  if (!parsed.success) throw new CredentialError();
  const { credential_descriptor: descriptorText, legacy_salt, nonce } = parsed.data;
  return {
    descriptor: parseDescriptor(descriptorText, realmOf(descriptorText)),
    descriptorText,
    legacySalt: decodeExact(legacy_salt, 16),
    nonce: decodeExact(nonce, 32),
    nonceText: nonce,
  };
}

/** The main process compares `realm` with the one it knows for this address, and may ask the user. */
export async function claimRealm(realm: string, selection: RuntimeServerSelection): Promise<void> {
  const answer = await globalThis.electron?.credential
    ?.claimRealm(realm, selection.apiBase)
    .catch(() => null);
  requireCurrentServer(selection);
  if (answer?.status === 'ok') return;
  throw new SignInStoppedError(CLAIM_REFUSED[answer?.reason ?? ''] ?? CLAIM_FAILED);
}

/** Asks for the settings, checks every value, and claims the server's realm. */
export async function fetchCredentialSettings(
  name: SignInName,
  selection: RuntimeServerSelection
): Promise<CredentialSettings> {
  const response = await fetch(`${selection.apiBase}/api/v1/auth/credential-settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(name),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  requireCurrentServer(selection);
  if (response?.status === 404) throw new SignInStoppedError(SERVER_TOO_OLD);
  if (response?.status === 429) throw new SignInStoppedError(RATE_LIMITED);
  if (!response?.ok) throw new SignInStoppedError(UNAVAILABLE);
  const settings = parseSettings(await response.json().catch(() => null));
  await claimRealm(settings.descriptor.realm, selection);
  return settings;
}

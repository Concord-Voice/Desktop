import { z } from 'zod';
import { base64urlToBuffer } from './crypto/base64url';
import { getCredential, refusalElapsedMs } from './webauthnCeremony';

// The server's `webauthn_options` for an MFA challenge. Sign-in, session
// refresh and SSO all send the same shape, so every screen that offers a
// security key parses it here. The object schemas strip unknown keys, so a
// server cannot add `extensions`, `hints` or anything else to the ceremony.
// The caps are generous: go-webauthn sends a 43-character challenge, and a
// credential id is at most 1023 bytes (1364 base64url characters).
//
// Every server shares one renderer origin, so the browser's own rpId check
// cannot tell them apart. The rpId is therefore bound to the server the proof
// goes to: it must be that API host exactly. Otherwise a server could name
// another server's relying party and relay the user's assertion there, and a
// parent domain is no exception, since a delegated or compromised subdomain
// could claim its parent's (#3663 review).
const AuthenticatorTransportSchema = z.enum([
  'ble',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
]);
const WebAuthnRequestSchema = z.object({
  challenge: z.string().min(1).max(1024),
  timeout: z.number().nonnegative().optional(),
  rpId: z.string().min(1).max(253),
  allowCredentials: z
    .array(
      z.object({
        type: z.literal('public-key'),
        id: z.string().min(1).max(1366),
        transports: z.array(AuthenticatorTransportSchema).max(6).optional(),
      })
    )
    .max(64)
    .optional(),
  userVerification: z.enum(['discouraged', 'preferred', 'required']).optional(),
});
const WebAuthnServerOptionsSchema = z.union([
  WebAuthnRequestSchema,
  z.object({ publicKey: WebAuthnRequestSchema }).transform(({ publicKey }) => publicKey),
]);

const MAX_CREDENTIAL_DESCRIPTORS = 64;

const WebAuthnCredentialDescriptorSchema = z.object({
  type: z.literal('public-key'),
  id: z.string().min(1).max(1366),
  transports: z.array(AuthenticatorTransportSchema).max(6).optional(),
});

const WebAuthnCreationRequestSchema = z.object({
  challenge: z.string().min(1).max(1024),
  timeout: z.number().nonnegative().optional(),
  rp: z.object({
    id: z.string().min(1).max(253),
    name: z.string().min(1).max(256),
  }),
  user: z.object({
    id: z.string().min(1).max(1024),
    name: z.string().min(1).max(256),
    displayName: z.string().min(1).max(256),
  }),
  pubKeyCredParams: z
    .array(
      z.object({
        type: z.literal('public-key'),
        alg: z.number().int(),
      })
    )
    .min(1)
    .max(16),
  excludeCredentials: z
    .array(WebAuthnCredentialDescriptorSchema)
    .max(MAX_CREDENTIAL_DESCRIPTORS)
    .optional(),
  authenticatorSelection: z
    .object({
      authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
      residentKey: z.enum(['discouraged', 'preferred', 'required']).optional(),
      requireResidentKey: z.boolean().optional(),
      userVerification: z.enum(['discouraged', 'preferred', 'required']).optional(),
    })
    .optional(),
  attestation: z.enum(['none', 'indirect', 'direct', 'enterprise']).optional(),
});

const WebAuthnCreationServerOptionsSchema = z.union([
  WebAuthnCreationRequestSchema,
  z.object({ publicKey: WebAuthnCreationRequestSchema }).transform(({ publicKey }) => publicKey),
]);

/** Parse and RP-bind server WebAuthn creation options, stripping extensions and unknown keys. */
export function parseCreationOptions(
  serverOptions: unknown,
  apiBase: string
): PublicKeyCredentialCreationOptions {
  const parsed = WebAuthnCreationServerOptionsSchema.safeParse(serverOptions);
  if (!parsed.success) throw new Error('Server returned invalid WebAuthn options.');
  const pk = parsed.data;
  if (!rpIdBelongsTo(pk.rp.id, apiBase)) {
    throw new Error('Server returned WebAuthn options for another server.');
  }
  const opts: PublicKeyCredentialCreationOptions = {
    challenge: base64urlToBuffer(pk.challenge),
    rp: { id: pk.rp.id, name: pk.rp.name },
    user: {
      id: base64urlToBuffer(pk.user.id),
      name: pk.user.name,
      displayName: pk.user.displayName,
    },
    pubKeyCredParams: pk.pubKeyCredParams.map(({ type, alg }) => ({ type, alg })),
  };
  if (pk.timeout !== undefined) opts.timeout = pk.timeout;
  if (pk.excludeCredentials) {
    opts.excludeCredentials = pk.excludeCredentials.map((cred) => ({
      type: cred.type,
      id: base64urlToBuffer(cred.id),
      transports: cred.transports?.map((transport) => transport as AuthenticatorTransport),
    }));
  }
  if (pk.authenticatorSelection) {
    opts.authenticatorSelection = { ...pk.authenticatorSelection };
  }
  if (pk.attestation) {
    opts.attestation = pk.attestation;
  }
  return opts;
}

/** Validate and strip already-decoded creation options before invoking `navigator.credentials.create`. */
export function sanitizeCreationOptions(
  options: PublicKeyCredentialCreationOptions,
  apiBase: string
): PublicKeyCredentialCreationOptions {
  if (typeof options.rp?.id !== 'string' || !rpIdBelongsTo(options.rp.id, apiBase)) {
    throw new Error('Server returned WebAuthn options for another server.');
  }
  if (
    options.excludeCredentials &&
    options.excludeCredentials.length > MAX_CREDENTIAL_DESCRIPTORS
  ) {
    throw new Error('Server returned invalid WebAuthn options.');
  }
  const safe: PublicKeyCredentialCreationOptions = {
    challenge: options.challenge,
    rp: { id: options.rp.id, name: options.rp.name },
    user: options.user,
    pubKeyCredParams: options.pubKeyCredParams,
  };
  if (options.timeout !== undefined) safe.timeout = options.timeout;
  if (options.excludeCredentials) safe.excludeCredentials = options.excludeCredentials;
  if (options.authenticatorSelection) safe.authenticatorSelection = options.authenticatorSelection;
  if (options.attestation) safe.attestation = options.attestation;
  return safe;
}

// The one known deployment whose relying party is not its API host: the
// official service, API `api.concordvoice.chat` (main's PRODUCTION_API_BASE)
// with rpId `concordvoice.chat`. A self-hosted server with that layout offers
// no security key until a server can prove such a mapping.
const OFFICIAL_RP_IDS = new Map([['api.concordvoice.chat', 'concordvoice.chat']]);

/** Whether `apiBase` is the official service. */
export function isOfficialService(apiBase: string): boolean {
  try {
    const { protocol, host } = new URL(apiBase);
    return protocol === 'https:' && OFFICIAL_RP_IDS.has(host);
  } catch {
    return false;
  }
}

/** Whether `rpId` is the relying party of `apiBase`: its host, or the official mapping. */
export function rpIdBelongsTo(rpId: string, apiBase: string): boolean {
  let host: string;
  try {
    host = new URL(apiBase).hostname.toLowerCase();
  } catch {
    return false;
  }
  // Exact, as in main (ipc/webauthn.ts): Chromium treats another spelling as another party.
  return rpId === host || OFFICIAL_RP_IDS.get(host) === rpId;
}

/** `apiBase` is the server the assertion will be sent to. */
export function parseWebAuthnOptions(
  serverOptions: unknown,
  apiBase: string
): PublicKeyCredentialRequestOptions {
  const parsed = WebAuthnServerOptionsSchema.safeParse(serverOptions);
  if (!parsed.success) throw new Error('Server returned invalid WebAuthn options.');
  const pk = parsed.data;
  if (!rpIdBelongsTo(pk.rpId, apiBase)) {
    throw new Error('Server returned WebAuthn options for another server.');
  }
  const opts: PublicKeyCredentialRequestOptions = {
    challenge: base64urlToBuffer(pk.challenge),
    timeout: pk.timeout,
    rpId: pk.rpId,
  };
  if (pk.allowCredentials) {
    opts.allowCredentials = pk.allowCredentials.map((cred) => ({
      type: cred.type,
      id: base64urlToBuffer(cred.id),
      // TypeScript's lib.dom omits WebAuthn Level 3's smart-card value. The
      // closed Zod enum above matches the backend's go-webauthn v0.17.4 contract.
      transports: cred.transports?.map((transport) => transport as AuthenticatorTransport),
    }));
  }
  if (pk.userVerification) {
    opts.userVerification = pk.userVerification;
  }
  return opts;
}

/** For every MFA challenge. Missing or malformed options, or options for
 *  another server, leave the security key unavailable; the challenge still
 *  opens with its other methods, where a throw would abort the sign-in. */
export function webauthnOptionsOrNull(
  serverOptions: unknown,
  apiBase: string
): PublicKeyCredentialRequestOptions | null {
  if (serverOptions == null) return null;
  try {
    return parseWebAuthnOptions(serverOptions, apiBase);
  } catch {
    // A fixed string: the payload carries the challenge, so it is never logged.
    console.warn('[MFA] server WebAuthn options failed validation');
    return null;
  }
}

/**
 * The methods a challenge can offer. `webauthn` with no usable options would
 * open on a security-key pane with nothing behind it (an older shell, or
 * options that failed validation), so it is dropped while another method is
 * left. Alone, it stays: dropping it would leave the challenge nothing to offer.
 */
export function methodsForOptions(
  methods: unknown,
  options: PublicKeyCredentialRequestOptions | null
): string[] {
  // An older shell passes the server's lists over IPC unchecked, so a value
  // that is not a string array becomes an empty one here (#3663 review).
  const listed = Array.isArray(methods)
    ? methods.filter((m): m is string => typeof m === 'string')
    : [];
  if (options !== null) return listed;
  const others = listed.filter((m) => m !== 'webauthn');
  return others.length > 0 ? others : listed;
}

/**
 * How fast a refusal must come for it to be Touch ID answering "no matching
 * credential" (about 13 ms) rather than a person dismissing a prompt. A very
 * fast Esc can also land under it; the retry then just shows the security-key
 * prompt, which the person can cancel again.
 */
export const TOUCH_ID_MISS_MS = 1000;
const ROAMING_TRANSPORTS: AuthenticatorTransport[] = ['usb', 'nfc', 'ble'];

/** A credential only Touch ID or a phone can hold (`internal`/`hybrid`), never a security key. */
function platformOnly(cred: PublicKeyCredentialDescriptor): boolean {
  const t = cred.transports;
  return !!t && t.length > 0 && t.every((x) => x === 'internal' || x === 'hybrid');
}

/** A credential Chromium would also send to Touch ID: no transports means any. */
function mayReachTouchId(cred: PublicKeyCredentialDescriptor): boolean {
  return !cred.transports || cred.transports.length === 0 || cred.transports.includes('internal');
}

/**
 * Runs every assertion ceremony. With Touch ID
 * enabled (`platformAuthenticator.ts`), Electron dispatches to it at once, and
 * when it holds no matching credential it fails the whole request within
 * milliseconds, before a security key can even blink. A refusal that fast is
 * retried once with the security keys alone, which Touch ID is not sent.
 * The retry runs on every platform; off signed macOS it costs at most one
 * extra prompt after a very fast cancel.
 *
 * ponytail: timing heuristic around an Electron gap (its Touch ID-only mode
 * skips the matching-credential check Chrome makes before dispatch). Delete
 * this retry once Electron makes that check.
 */
export async function getAssertion(
  publicKey: PublicKeyCredentialRequestOptions,
  signal?: AbortSignal
): Promise<Credential | null> {
  const started = Date.now();
  try {
    return await getCredential(publicKey, signal);
  } catch (err) {
    const fastRefusal =
      err instanceof DOMException &&
      err.name === 'NotAllowedError' &&
      refusalElapsedMs(err, Date.now() - started) < TOUCH_ID_MISS_MS;
    const creds = publicKey.allowCredentials ?? [];
    if (!fastRefusal || !creds.some(mayReachTouchId)) throw err;
    const roaming = creds
      .filter((cred) => !platformOnly(cred))
      .map((cred) => {
        const kept = cred.transports?.filter((x) => x !== 'internal') ?? [];
        return { ...cred, transports: kept.length > 0 ? kept : ROAMING_TRANSPORTS };
      });
    if (roaming.length === 0) throw err;
    return getCredential({ ...publicKey, allowCredentials: roaming }, signal);
  }
}

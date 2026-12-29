import type {
  CeremonyCredentialJSON,
  CeremonyDescriptorJSON,
  WebAuthnCeremonyRequest,
} from '../../shared/webauthnCeremony';
import { getApiBase } from '../services/system/runtimeServerBase';
import { base64urlToBuffer, bufferToBase64url } from './crypto/base64url';

// Every WebAuthn ceremony starts here. Chromium runs one only on an https or
// localhost page, so the bundled (`app://`) and cached (`spa-cache://`) renderers
// hand it to the shell's security-key window (main/webauthnCeremony.ts) instead.

/** A failure the security-key window reported. `elapsedMs` is null unless the authenticator call itself failed. */
type CeremonyError = DOMException & { elapsedMs: number | null };

/** How long the authenticator took to refuse, or `fallback` for a native ceremony's error. */
export function refusalElapsedMs(err: unknown, fallback: number): number {
  if (!(err instanceof DOMException) || !('elapsedMs' in err)) return fallback;
  return (err as CeremonyError).elapsedMs ?? Infinity;
}

function pageRunsWebAuthn(): boolean {
  const { protocol, hostname } = globalThis.location;
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  return (
    globalThis.isSecureContext && (protocol === 'https:' || (protocol === 'http:' && isLoopback))
  );
}

const isShellOrigin = (): boolean => ['app:', 'spa-cache:'].includes(globalThis.location.protocol);

/** The shell's security-key window, when this page needs it and the shell has it. */
function ceremonyWindow(): NonNullable<typeof globalThis.electron.webauthn> | null {
  return isShellOrigin() ? (globalThis.electron?.webauthn ?? null) : null;
}

/** Whether a ceremony can start from this page at all. The window refuses a plain-http server. */
export function canRunWebAuthn(): boolean {
  return pageRunsWebAuthn() || (ceremonyWindow() !== null && getApiBase().startsWith('https://'));
}

const encode = (value: BufferSource): string => bufferToBase64url(value as ArrayBuffer);

const encodeDescriptors = (
  list: PublicKeyCredentialDescriptor[] | undefined
): CeremonyDescriptorJSON[] | undefined =>
  list?.map(({ type, id, transports }) => ({ type, id: encode(id), transports }));

/** The shell's reply in the native shape: every consumer reads ArrayBuffers. */
function decodeCredential({ id, rawId, type, response }: CeremonyCredentialJSON): Credential {
  const decode = (value: string | undefined): ArrayBuffer | null =>
    value ? base64urlToBuffer(value) : null;
  return {
    id,
    type,
    rawId: base64urlToBuffer(rawId),
    response: {
      clientDataJSON: base64urlToBuffer(response.clientDataJSON),
      attestationObject: decode(response.attestationObject),
      authenticatorData: decode(response.authenticatorData),
      signature: decode(response.signature),
      userHandle: decode(response.userHandle),
    },
  } as Credential;
}

// One window at a time: a ceremony that replaces an aborted one waits for its window to go.
let lastCeremony: Promise<unknown> = Promise.resolve();

async function runInWindow(
  bridge: NonNullable<ReturnType<typeof ceremonyWindow>>,
  request: WebAuthnCeremonyRequest,
  signal?: AbortSignal
): Promise<Credential> {
  await lastCeremony;
  signal?.throwIfAborted();
  const cancel = (): void => void bridge.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  const reply = bridge.ceremony(request);
  lastCeremony = reply.catch(() => undefined);
  try {
    const result = await reply;
    signal?.throwIfAborted();
    if (result.status === 'ok') return decodeCredential(result.credential);
    const error = new DOMException(result.message, result.name);
    throw Object.assign(error, { elapsedMs: result.elapsedMs });
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

/** `navigator.credentials.create`, wherever this page has to run it. */
export function createCredential(
  publicKey: PublicKeyCredentialCreationOptions,
  signal?: AbortSignal
): Promise<Credential | null> {
  const bridge = ceremonyWindow();
  if (!bridge) return navigator.credentials.create({ publicKey, signal });
  const { rp, user, authenticatorSelection: selection } = publicKey;
  return runInWindow(
    bridge,
    {
      kind: 'create',
      options: {
        challenge: encode(publicKey.challenge),
        timeout: publicKey.timeout,
        // A server that names no relying party is refused by main.
        rp: { id: rp.id ?? '', name: rp.name },
        user: { id: encode(user.id), name: user.name, displayName: user.displayName },
        pubKeyCredParams: publicKey.pubKeyCredParams.map(({ type, alg }) => ({ type, alg })),
        excludeCredentials: encodeDescriptors(publicKey.excludeCredentials),
        authenticatorSelection: selection && {
          authenticatorAttachment: selection.authenticatorAttachment,
          residentKey: selection.residentKey,
          requireResidentKey: selection.requireResidentKey,
          userVerification: selection.userVerification,
        },
        attestation: publicKey.attestation,
      },
    },
    signal
  );
}

/** `navigator.credentials.get`, wherever this page has to run it. Use `getAssertion`. */
export function getCredential(
  publicKey: PublicKeyCredentialRequestOptions,
  signal?: AbortSignal
): Promise<Credential | null> {
  const bridge = ceremonyWindow();
  if (!bridge) return navigator.credentials.get({ publicKey, signal });
  return runInWindow(
    bridge,
    {
      kind: 'get',
      options: {
        challenge: encode(publicKey.challenge),
        timeout: publicKey.timeout,
        rpId: publicKey.rpId ?? '',
        allowCredentials: encodeDescriptors(publicKey.allowCredentials),
        userVerification: publicKey.userVerification,
      },
    },
    signal
  );
}

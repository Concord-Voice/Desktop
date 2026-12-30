/**
 * The client half of the split-auth-wrap-v1 credential (ADR-0051 in the server
 * repository). One password makes three independent values: `auth` proves the
 * sign-in, `wrap` protects the account key and `prefs` protects the settings.
 * Only `auth` ever leaves this device.
 */
import { argon2id } from 'hash-wasm';
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  decryptRsaOaep,
  expandCredentialRoot,
  hmacSha256,
  sha256,
} from './crypto';
import { bufferToBase64url } from './base64url';

type Bytes = Uint8Array<ArrayBuffer>;

export const SPLIT_PROTOCOL = 'split-auth-wrap-v1';

/** The only Argon2id settings the protocol admits, for a split and a legacy credential. */
const MEMORY_KIB = 65536;
const ITERATIONS = 3;
const PARALLELISM = 4;
const MAX_DESCRIPTOR_LENGTH = 256;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** A sign-in or confirmation that had to stop, with a message for the user. */
export class SignInStoppedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignInStoppedError';
  }
}

/** One error for every refused value: the server learns nothing from which check failed. */
export class CredentialError extends SignInStoppedError {
  constructor() {
    super('This server sent sign-in details that this app cannot use.');
    this.name = 'CredentialError';
  }
}

/** The password holds text that has no UTF-8 form, so no device could derive the same keys. */
export class PasswordEncodingError extends SignInStoppedError {
  constructor() {
    super('This password contains a character that cannot be used.');
    this.name = 'PasswordEncodingError';
  }
}

export interface CredentialDescriptor {
  readonly realm: string;
  readonly subject: Bytes;
  readonly generation: number;
  readonly salt: Bytes;
}

/**
 * The text sent wherever a legacy account sends its password. The server keeps
 * the field name `password` for it, so only the type tells the two apart.
 */
export type AuthText = string & { readonly __authText: unique symbol };

export interface SplitCredential {
  readonly auth: AuthText;
  /** Extractable, for the OS keychain only, like the legacy derivations. */
  readonly wrap: CryptoKey;
  readonly prefs: CryptoKey;
}

const utf8 = (text: string): Bytes => new TextEncoder().encode(text);

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const digestOf = async (data: Bytes): Promise<Bytes> => new Uint8Array(await sha256(data));

/** Decodes standard padded base64 of exactly `length` bytes, in its canonical form only. */
export function decodeExact(text: unknown, length: number): Bytes {
  if (typeof text !== 'string') throw new CredentialError();
  let bytes: Bytes;
  try {
    bytes = new Uint8Array(base64ToArrayBuffer(text));
  } catch {
    throw new CredentialError();
  }
  if (bytes.length !== length || encode(bytes) !== text) throw new CredentialError();
  return bytes;
}

const encode = (bytes: Bytes): string => arrayBufferToBase64(bytes.buffer);

/** The exact UTF-8 text of a password, without normalization. */
function passwordBytes(password: string): Bytes {
  // TextEncoder would silently replace a lone surrogate, and another client would not.
  if (LONE_SURROGATE.test(password)) throw new PasswordEncodingError();
  return utf8(password);
}

// Not copied, so that a caller who wipes the result leaves nothing behind.
const stretch = async (password: string, salt: Bytes): Promise<Bytes> =>
  (await argon2id({
    password: passwordBytes(password),
    salt,
    iterations: ITERATIONS,
    parallelism: PARALLELISM,
    memorySize: MEMORY_KIB,
    hashLength: 32,
    outputType: 'binary',
  })) as Bytes;

export function formatDescriptor(d: CredentialDescriptor): string {
  return JSON.stringify([
    SPLIT_PROTOCOL,
    d.realm,
    encode(d.subject),
    d.generation,
    encode(d.salt),
    MEMORY_KIB,
    ITERATIONS,
    PARALLELISM,
  ]);
}

/** Accepts only the canonical text of a descriptor for `realm`. */
export function parseDescriptor(raw: string, realm: string): CredentialDescriptor {
  if (raw.length > MAX_DESCRIPTOR_LENGTH || !UUID.test(realm)) throw new CredentialError();
  let fields: unknown;
  try {
    fields = JSON.parse(raw);
  } catch {
    throw new CredentialError();
  }
  if (!Array.isArray(fields)) throw new CredentialError();
  const generation: unknown = fields[3];
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
    throw new CredentialError();
  }
  const descriptor = {
    realm,
    subject: decodeExact(fields[2], 32),
    generation,
    salt: decodeExact(fields[4], 16),
  };
  // The text is canonical, so equality checks every other field too.
  if (formatDescriptor(descriptor) !== raw) throw new CredentialError();
  return descriptor;
}

/** A fresh descriptor. The server never proposes the subject or the salt. */
export function newDescriptor(realm: string, generation: number): CredentialDescriptor {
  const d = {
    realm,
    subject: crypto.getRandomValues(new Uint8Array(32)),
    generation,
    salt: crypto.getRandomValues(new Uint8Array(16)),
  };
  assertDescriptor(d);
  return d;
}

/** The separation from legacy hashes depends on the exact salt length. */
function assertDescriptor(d: CredentialDescriptor): void {
  if (
    !UUID.test(d.realm) ||
    d.subject.length !== 32 ||
    d.salt.length !== 16 ||
    !Number.isSafeInteger(d.generation) ||
    d.generation < 1
  ) {
    throw new CredentialError();
  }
}

export async function deriveSplitCredential(
  password: string,
  d: CredentialDescriptor
): Promise<SplitCredential> {
  assertDescriptor(d);
  // The fixed text keeps this output apart from every legacy one, whose salt has 16 bytes.
  const root = await stretch(password, concat(d.salt, utf8('concord-credential-root-v1\0')));
  const generation = new Uint8Array(8);
  new DataView(generation.buffer).setBigUint64(0, BigInt(d.generation));
  const salt = concat(utf8('concord-credential-bind-v1\0'), utf8(d.realm), d.subject, generation);
  const { auth, wrap, prefs } = await expandCredentialRoot(root, salt);
  return { auth: bufferToBase64url(auth) as AuthText, wrap, prefs };
}

/**
 * Proves a legacy account's password without sending it. `name` is the sign-in
 * name exactly as both requests send it.
 */
export async function legacyLoginProof(
  password: string,
  legacySalt: Bytes,
  d: CredentialDescriptor,
  name: string,
  nonce: Bytes
): Promise<string> {
  assertDescriptor(d);
  if (legacySalt.length !== 16 || nonce.length !== 32 || !name || LONE_SURROGATE.test(name)) {
    throw new CredentialError();
  }
  const nameDigest = await digestOf(utf8(name));
  const verifier = await stretch(password, legacySalt);
  try {
    return arrayBufferToBase64(
      await hmacSha256(
        verifier,
        concat(utf8('concord-legacy-login-v1\0'), utf8(d.realm), d.subject, nameDigest, nonce)
      )
    );
  } finally {
    verifier.fill(0);
  }
}

/** What a client that knows its account is split sends in place of `legacyLoginProof`. */
export const decoyLegacyProof = (): string => encode(crypto.getRandomValues(new Uint8Array(32)));

/** Opens the challenge of an upgrade ticket and returns the ticket's secret. */
export async function openUpgradeChallenge(
  privateKey: CryptoKey,
  ticket: Bytes,
  challenge: Bytes
): Promise<Bytes> {
  if (ticket.length !== 32) throw new CredentialError();
  let opened: Bytes;
  try {
    opened = new Uint8Array(await decryptRsaOaep(privateKey, challenge));
  } catch {
    throw new CredentialError();
  }
  const head = concat(utf8('concord-upgrade-challenge-v1\0'), await digestOf(ticket));
  try {
    if (opened.length !== head.length + 32 || !head.every((byte, i) => opened[i] === byte)) {
      throw new CredentialError();
    }
    return opened.slice(head.length);
  } finally {
    opened.fill(0);
  }
}

/** One settings ciphertext, with the row version that it replaces. */
export interface UpgradeBlob {
  /** 0 asserts that no row exists. Above 0 without data keeps the row as it is. */
  readonly version: number;
  readonly data: string;
}

export interface UpgradeSubmission {
  readonly accountId: string;
  readonly descriptor: string;
  readonly auth: AuthText;
  readonly wrappedPrivateKey: string;
  /** preferences, saved_gifs, friend_organization, link_preview_policy, presence_overrides. */
  readonly blobs: readonly [UpgradeBlob, UpgradeBlob, UpgradeBlob, UpgradeBlob, UpgradeBlob];
}

/** Binds the whole submission to whoever opened the ticket's challenge. */
export async function upgradeProof(
  secret: Bytes,
  ticket: Bytes,
  submission: UpgradeSubmission
): Promise<string> {
  if (secret.length !== 32 || ticket.length !== 32) throw new CredentialError();
  const fields = [
    submission.accountId,
    submission.descriptor,
    submission.auth,
    submission.wrappedPrivateKey,
  ];
  for (const { version, data } of submission.blobs) {
    if (!Number.isSafeInteger(version) || version < 0 || (version === 0 && data !== '')) {
      throw new CredentialError();
    }
    fields.push(String(version), data);
  }
  const framed = fields.flatMap((field) => {
    const bytes = utf8(field);
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, bytes.length);
    return [size, bytes];
  });
  const digest = await digestOf(concat(utf8('concord-upgrade-submission-v1\0'), ...framed));
  return arrayBufferToBase64(
    await hmacSha256(
      secret,
      concat(utf8('concord-upgrade-proof-v1\0'), await digestOf(ticket), digest)
    )
  );
}

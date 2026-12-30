// What this device knows about each account: that it uses the split credential (by realm),
// and its public key (by address). See ADR-0051 and the Desktop design, section 4.
//
// What breaks it: answering "not split" when the file cannot be read. The app would then
// send a legacy proof, which a hostile server can use to guess the password offline.
import { createDecipheriv, createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { isRealm, realmAt } from './credentialRealms';
import { isObject, readStrictJson, writeStrictJson } from './strictJsonFile';
import { isCanonicalHttpOrigin } from '../shared/connectionIdentity';
import type { E2EEKeyMaterial, ProfileCustody } from './tokenManager';
import type { AccountRecall, AccountMemoryRefusal } from '../shared/credentialMemory';

const FILE = 'account-memory.json';
const MAX_GROUPS = 256;
const MAX_NAMES_PER_GROUP = 1024;
const MAX_NAMES = 4;
const SHA256 = /^[0-9a-f]{64}$/;
/** A public key as the server sends it: base64 of an RSA-4096 SPKI is about 740 characters. */
const PUBLIC_KEY = /^[A-Za-z0-9+/]{64,2048}={0,2}$/;

type Names = Readonly<Record<string, string>>;

interface MemoryFile {
  readonly version: 1;
  /** realm -> names of the accounts that use the split credential. */
  readonly split: Readonly<Record<string, readonly string[]>>;
  /** address -> name -> public key. */
  readonly keys: Readonly<Record<string, Names>>;
}

const EMPTY: MemoryFile = { version: 1, split: {}, keys: {} };

const isHash = (v: unknown): v is string => typeof v === 'string' && SHA256.test(v);
export const isPublicKeyText = (v: unknown): v is string =>
  typeof v === 'string' && PUBLIC_KEY.test(v);

function isMemoryFile(v: unknown): v is MemoryFile {
  if (!isObject(v) || v.version !== 1 || !isObject(v.split) || !isObject(v.keys)) return false;
  const split = Object.entries(v.split);
  const keys = Object.entries(v.keys);
  return (
    split.length <= MAX_GROUPS &&
    keys.length <= MAX_GROUPS &&
    split.every(
      ([realm, names]) =>
        isRealm(realm) &&
        Array.isArray(names) &&
        names.length <= MAX_NAMES_PER_GROUP &&
        names.every(isHash)
    ) &&
    keys.every(([origin, names]) => {
      if (!isCanonicalHttpOrigin(origin) || !isObject(names)) return false;
      const entries = Object.entries(names);
      return (
        entries.length <= MAX_NAMES_PER_GROUP &&
        entries.every(([name, key]) => isHash(name) && isPublicKeyText(key))
      );
    })
  );
}

/** The same form for writing and looking up: trimmed and in lower case, as the server does it. */
function hashName(scope: string, name: string): string {
  return createHash('sha256').update(`${scope}\0${name.trim().toLowerCase()}`).digest('hex');
}

/**
 * Any length, and also none: most names come from the server, and one that it spoils must not
 * keep the app from remembering the others or the key. Only hashes are stored.
 */
export const isNameList = (v: unknown): v is readonly string[] =>
  Array.isArray(v) && v.length <= MAX_NAMES && v.every((n) => typeof n === 'string');

function load(): MemoryFile | 'unreadable' | 'damaged' {
  const file = readStrictJson(FILE, isMemoryFile);
  if (file.status === 'ok') return file.value;
  return file.status === 'missing' ? EMPTY : file.status;
}

function keysOf(
  memory: MemoryFile,
  origins: readonly string[],
  names: readonly string[]
): string[] {
  const keys = new Set<string>();
  for (const address of origins) {
    if (!Object.hasOwn(memory.keys, address)) continue;
    for (const name of names) {
      const key = memory.keys[address][hashName(address, name)];
      if (key !== undefined) keys.add(key);
    }
  }
  return [...keys];
}

/**
 * What is known about the account with one of `names` at `origin`: whether it is split, and
 * every remembered public key, here and at the other addresses of the same realm.
 * `serverKeys` are the keys of every account at those addresses, and at every address whose
 * realm is not known yet, because that can be the same server.
 */
export function recallAccount(origin: string, names: readonly string[]): AccountRecall {
  const memory = load();
  if (typeof memory === 'string') return { status: 'rejected', reason: memory };
  const at = realmAt(origin);
  if (at === null) return { status: 'rejected', reason: 'no-realm' };
  const marks = Object.hasOwn(memory.split, at.realm) ? memory.split[at.realm] : [];
  const serverKeys = new Set<string>();
  for (const [address, entries] of Object.entries(memory.keys)) {
    if ((realmAt(address)?.realm ?? at.realm) !== at.realm) continue;
    for (const key of Object.values(entries)) serverKeys.add(key);
  }
  return {
    status: 'ok',
    split: names.some((name) => marks.includes(hashName(at.realm, name))),
    publicKeys: keysOf(memory, at.origins, names),
    serverKeys: [...serverKeys],
  };
}

/**
 * Stores the public key of an account key that just opened. `split`: it opened under a split
 * descriptor, which also stores the mark and replaces an older key. A key that opened under
 * a legacy wrap only fills an empty entry: a hostile server may have chosen it.
 */
export function rememberAccount(
  origin: string,
  names: readonly string[],
  publicKey: string,
  split: boolean
): AccountMemoryRefusal | null {
  const memory = load();
  if (typeof memory === 'string') return memory;
  const known = Object.hasOwn(memory.keys, origin) ? memory.keys[origin] : {};
  // Without a name, the entry is named after the key: see rememberSavedKey.
  const entryNames = names.length > 0 ? names : [publicKey];
  const offered = Object.fromEntries(entryNames.map((name) => [hashName(origin, name), publicKey]));
  let next: MemoryFile = {
    ...memory,
    keys: { ...memory.keys, [origin]: split ? { ...known, ...offered } : { ...offered, ...known } },
  };
  if (split) {
    const at = realmAt(origin);
    if (at === null) return 'no-realm';
    const old = Object.hasOwn(memory.split, at.realm) ? memory.split[at.realm] : [];
    const marks = new Set([...old, ...names.map((name) => hashName(at.realm, name))]);
    next = { ...next, split: { ...memory.split, [at.realm]: [...marks] } };
  }
  return isMemoryFile(next) && writeStrictJson(FILE, next) ? null : 'failed';
}

/** The public key of the private key that `keys` holds, as the server would send it. */
function publicKeyOf(keys: E2EEKeyMaterial): string {
  const sealed = Buffer.from(keys.wrappedPrivateKeyBase64, 'base64');
  const wrap = Buffer.from(keys.wrappingKeyBase64, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', wrap, sealed.subarray(0, 12), {
    authTagLength: 16,
  });
  decipher.setAuthTag(sealed.subarray(-16));
  const pkcs8 = decipher.update(sealed.subarray(12, -16));
  try {
    // GCM has no last block: this only checks the tag, and throws when it is wrong.
    decipher.final();
    const privateKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
    return createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
  } finally {
    pkcs8.fill(0);
    wrap.fill(0);
  }
}

/**
 * Stores the public key of a saved session before the first request of that session. A server
 * that then refuses the session, or lies about the names of the account, cannot keep the app
 * from noticing another key. No name is known yet, so the entry is named after the key itself.
 * Never throws: a failure costs only the memory.
 */
export async function rememberSavedKey(
  custody: Pick<ProfileCustody, 'restoreE2EEKeys'>,
  origin: string
): Promise<void> {
  try {
    const keys = await custody.restoreE2EEKeys();
    if (!keys) return;
    const publicKey = publicKeyOf(keys);
    const refusal = rememberAccount(origin, [], publicKey, false);
    if (refusal !== null) console.warn(`Could not remember the saved account: ${refusal}`);
  } catch {
    console.warn('Could not remember the saved account');
  }
}

/**
 * "Forget connection": drops the keys of `origin`, and the marks of its realm unless another
 * saved address has the same realm. The realm entry itself stays (credentialRealms.ts).
 */
export function forgetAccounts(origin: string, saved: readonly string[]): boolean {
  const memory = load();
  if (typeof memory === 'string') return false;
  const { [origin]: _keys, ...keys } = memory.keys;
  const at = realmAt(origin);
  let split = memory.split;
  if (at !== null && !at.origins.some((other) => other !== origin && saved.includes(other))) {
    const { [at.realm]: _marks, ...rest } = split;
    split = rest;
  }
  return writeStrictJson(FILE, { version: 1, split, keys });
}

export const isMemoryDamaged = (): boolean => load() === 'damaged';

export const resetAccountMemory = (): boolean => writeStrictJson(FILE, EMPTY);

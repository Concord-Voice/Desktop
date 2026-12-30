// The credential realm (ADR-0051: a random id that a server keeps for life) of each server
// address, one file for all connections. Each connection has its own storage partition, so
// only main can see that a realm already belongs to another address.
//
// What breaks it: treating a file that cannot be read as an empty one. Then a server that
// copies another server's realm is new again, and nobody is asked.
import { isCanonicalHttpOrigin } from '../shared/connectionIdentity';
import { isObject, readStrictJson, writeStrictJson, type StrictRead } from './strictJsonFile';

const FILE = 'credential-realms.json';
const MAX_REALMS = 256;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface RealmsFile {
  readonly version: 1;
  /** Set after a damaged file: every address without an entry gets the question. */
  readonly mustAsk: boolean;
  readonly realms: Readonly<Record<string, string>>;
}

export type RealmQuestion =
  | { readonly kind: 'changed'; readonly known: string; readonly others: readonly string[] }
  | { readonly kind: 'elsewhere'; readonly others: readonly string[] }
  | { readonly kind: 'unproven'; readonly others: readonly string[] };

export type RealmDecision =
  | { readonly status: 'known' | 'new' | 'unreadable' | 'failed' }
  | { readonly status: 'ask'; readonly question: RealmQuestion };

export const isRealm = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

function isRealmsFile(v: unknown): v is RealmsFile {
  if (!isObject(v) || v.version !== 1 || typeof v.mustAsk !== 'boolean' || !isObject(v.realms)) {
    return false;
  }
  const entries = Object.entries(v.realms);
  return (
    entries.length <= MAX_REALMS &&
    entries.every(([o, r]) => isCanonicalHttpOrigin(o) && isRealm(r))
  );
}

const read = (): StrictRead<RealmsFile> => readStrictJson(FILE, isRealmsFile);

/**
 * What to do with `realm` at `origin`. `saved`: every address the app keeps a connection for, or
 * null when that is not known, which asks.
 */
export function decideRealm(
  origin: string,
  realm: string,
  saved: readonly string[] | null
): RealmDecision {
  const file = read();
  if (file.status === 'unreadable') return { status: 'unreadable' };
  if (
    file.status === 'damaged' &&
    !writeStrictJson(FILE, { version: 1, mustAsk: true, realms: {} })
  ) {
    return { status: 'failed' };
  }
  const realms = file.status === 'ok' ? file.value.realms : {};
  const mustAsk =
    saved === null || file.status === 'damaged' || (file.status === 'ok' && file.value.mustAsk);

  const elsewhere = originsOf(realms, realm);
  if (Object.hasOwn(realms, origin)) {
    const known = realms[origin];
    return known === realm
      ? { status: 'known' }
      : { status: 'ask', question: { kind: 'changed', known, others: elsewhere } };
  }
  if (elsewhere.length > 0) {
    return { status: 'ask', question: { kind: 'elsewhere', others: elsewhere } };
  }
  const unclaimed = (saved ?? []).filter(
    (other) => other !== origin && !Object.hasOwn(realms, other)
  );
  if (mustAsk || unclaimed.length > 0) {
    return { status: 'ask', question: { kind: 'unproven', others: unclaimed } };
  }
  return { status: 'new' };
}

/** Stores or replaces the entry of `origin`. False when it is not on disk afterwards. */
export function storeRealm(origin: string, realm: string): boolean {
  const file = read();
  if (file.status !== 'ok' && file.status !== 'missing') return false;
  const old = file.status === 'ok' ? file.value : { version: 1, mustAsk: false, realms: {} };
  const next = { ...old, realms: { ...old.realms, [origin]: realm } };
  return isRealmsFile(next) && writeStrictJson(FILE, next);
}

/** The realm of `origin`, with every address that has it (`origin` first), or null. */
export function realmAt(origin: string): { realm: string; origins: string[] } | null {
  const file = read();
  if (file.status !== 'ok' || !Object.hasOwn(file.value.realms, origin)) return null;
  const realm = file.value.realms[origin];
  const others = originsOf(file.value.realms, realm).filter((other) => other !== origin);
  return { realm, origins: [origin, ...others] };
}

function originsOf(realms: Readonly<Record<string, string>>, realm: string): string[] {
  return Object.keys(realms).filter((origin) => realms[origin] === realm);
}

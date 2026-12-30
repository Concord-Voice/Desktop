// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCipheriv, generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let dir: string;
vi.mock('electron', () => ({ app: { getPath: () => dir } }));

import {
  forgetAccounts,
  isMemoryDamaged,
  recallAccount,
  rememberAccount,
  rememberSavedKey,
  resetAccountMemory,
} from '@/main/accountMemory';
import { storeRealm } from '@/main/credentialRealms';
import { publicKeyOfAccountKey } from '@/renderer/utils/crypto/crypto';

const A = 'https://a.example';
const B = 'https://b.example';
const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
const K1 = 'A'.repeat(100);
const K2 = 'B'.repeat(100);
const NAMES = ['user-id', 'Me@Example.com', 'me'];
const file = () => path.join(dir, 'account-memory.json');
const known = (split: boolean, ...publicKeys: string[]) => ({
  status: 'ok',
  split,
  publicKeys,
  serverKeys: expect.any(Array),
});

describe('accountMemory', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-'));
    storeRealm(A, R1);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('knows nothing at first', () => {
    expect(recallAccount(A, NAMES)).toEqual(known(false));
  });

  it.each(['user-id', 'me@example.com', ' ME ', 'ME@EXAMPLE.COM'])(
    'finds a split account by any of its names: %s',
    (name) => {
      expect(rememberAccount(A, NAMES, K1, true)).toBeNull();
      expect(recallAccount(A, [name])).toEqual(known(true, K1));
      expect(recallAccount(A, ['somebody'])).toEqual(known(false));
    }
  );

  describe('a saved session', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 4096 });
    const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const wrap = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', wrap, iv);
    const pkcs8 = new Uint8Array(privateKey.export({ format: 'der', type: 'pkcs8' })).buffer;
    const body = cipher.update(Buffer.from(pkcs8));
    const sealed = Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]);
    const custody = (wrapped: Buffer) => ({
      restoreE2EEKeys: async () => ({
        wrappingKeyBase64: wrap.toString('base64'),
        preferencesKeyBase64: 'unused',
        wrappedPrivateKeyBase64: wrapped.toString('base64'),
      }),
    });

    it('makes its key known to the server address, under no name', async () => {
      await rememberSavedKey(custody(sealed), A);
      expect(recallAccount(A, NAMES)).toEqual({ ...known(false), serverKeys: [spki] });
      storeRealm(B, R2);
      expect(recallAccount(B, NAMES)).toMatchObject({ serverKeys: [] });
      expect(await publicKeyOfAccountKey(pkcs8)).toBe(spki);
      // A second account of the same server does not replace it.
      rememberAccount(A, ['else'], K1, false);
      expect(recallAccount(A, NAMES)).toMatchObject({
        serverKeys: expect.arrayContaining([spki, K1]),
      });
    });

    it('counts at another address while its own server is not known yet', async () => {
      await rememberSavedKey(custody(sealed), B);
      expect(recallAccount(A, NAMES)).toEqual({ ...known(false), serverKeys: [spki] });
      storeRealm(B, R2);
      expect(recallAccount(A, NAMES)).toMatchObject({ serverKeys: [] });
    });

    it('never throws, and stores nothing when there is no key or it does not open', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await rememberSavedKey({ restoreE2EEKeys: async () => null }, A);
      expect(warn).not.toHaveBeenCalled();
      await rememberSavedKey(custody(Buffer.from(sealed).fill(0, 20, 30)), A);
      await rememberSavedKey({ restoreE2EEKeys: () => Promise.reject(new Error('locked')) }, A);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(fs.existsSync(file())).toBe(false);
      fs.writeFileSync(file(), 'x');
      await rememberSavedKey(custody(sealed), A);
      expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('damaged'));
    });
  });

  it('a name of any length, and no name at all, still leave the key and the mark', () => {
    expect(rememberAccount(A, ['me', 'x'.repeat(5000)], K1, true)).toBeNull();
    expect(recallAccount(A, ['me'])).toEqual(known(true, K1));
    expect(rememberAccount(A, [], K2, true)).toBeNull();
    expect(recallAccount(A, ['else'])).toMatchObject({ serverKeys: [K1, K2] });
  });

  it('stores no names in clear text, mode 0600', () => {
    rememberAccount(A, NAMES, K1, true);
    expect(fs.readFileSync(file(), 'utf8')).not.toMatch(/example\.com|user-id/i);
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
  });

  it('a legacy key makes no mark and fills only empty entries', () => {
    expect(rememberAccount(A, ['me'], K1, false)).toBeNull();
    expect(rememberAccount(A, ['me', 'user-id'], K2, false)).toBeNull();
    expect(recallAccount(A, ['me'])).toEqual(known(false, K1));
    expect(recallAccount(A, ['me', 'user-id'])).toEqual(known(false, K1, K2));
  });

  it('a split key replaces the remembered one', () => {
    rememberAccount(A, ['me'], K1, false);
    rememberAccount(A, ['me'], K2, true);
    expect(recallAccount(A, ['me'])).toEqual(known(true, K2));
  });

  it('stores a legacy key before the realm is known, and no split key', () => {
    expect(rememberAccount(B, ['me'], K1, false)).toBeNull();
    expect(rememberAccount(B, ['me'], K1, true)).toBe('no-realm');
    expect(recallAccount(B, ['me'])).toEqual({ status: 'rejected', reason: 'no-realm' });
    storeRealm(B, R2);
    expect(recallAccount(B, ['me'])).toEqual(known(false, K1));
  });

  it('finds the mark and the key of the same realm at another address', () => {
    rememberAccount(A, ['me'], K1, true);
    storeRealm(B, R1);
    expect(recallAccount(B, ['me'])).toEqual(known(true, K1));
    storeRealm(B, R2);
    expect(recallAccount(B, ['me'])).toEqual(known(false));
  });

  it('"Forget connection" keeps the marks while another saved address has the realm', () => {
    rememberAccount(A, ['me'], K1, true);
    storeRealm(B, R1);
    expect(forgetAccounts(A, [B])).toBe(true);
    expect(recallAccount(A, ['me'])).toEqual(known(true));
    expect(forgetAccounts(A, [A])).toBe(true);
    expect(recallAccount(A, ['me'])).toEqual(known(false));
  });

  it.each([
    ['not JSON', 'x'],
    ['a short name hash', JSON.stringify({ version: 1, split: { [R1]: ['ab'] }, keys: {} })],
    [
      'a bad key',
      JSON.stringify({ version: 1, split: {}, keys: { [A]: { ['a'.repeat(64)]: '<' } } }),
    ],
    ['a bad realm', JSON.stringify({ version: 1, split: { x: [] }, keys: {} })],
    ['a bad address', JSON.stringify({ version: 1, split: {}, keys: { x: {} } })],
  ])('never answers "not split" from a damaged file: %s', (_name, text) => {
    fs.writeFileSync(file(), text);
    expect(recallAccount(A, ['me'])).toEqual({ status: 'rejected', reason: 'damaged' });
    expect(rememberAccount(A, ['me'], K1, true)).toBe('damaged');
    expect(forgetAccounts(A, [])).toBe(false);
    expect(isMemoryDamaged()).toBe(true);
    expect(fs.readFileSync(file(), 'utf8')).toBe(text);
    expect(resetAccountMemory()).toBe(true);
    expect(recallAccount(A, ['me'])).toEqual(known(false));
  });

  it('never answers "not split" when the file cannot be read', () => {
    fs.mkdirSync(file());
    expect(recallAccount(A, ['me'])).toEqual({ status: 'rejected', reason: 'unreadable' });
    expect(isMemoryDamaged()).toBe(false);
  });

  it('reports a failed write', () => {
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('disk');
    });
    expect(rememberAccount(A, ['me'], K1, true)).toBe('failed');
  });

  it('refuses more names than one address may hold', () => {
    const names = Array.from({ length: 1024 }, (_, i) => i.toString(16).padStart(64, '0'));
    const keys = { [A]: Object.fromEntries(names.map((n) => [n, K1])) };
    fs.writeFileSync(file(), JSON.stringify({ version: 1, split: {}, keys }));
    expect(rememberAccount(A, ['me'], K1, false)).toBe('failed');
  });
});

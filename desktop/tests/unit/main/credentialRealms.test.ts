// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let dir: string;
vi.mock('electron', () => ({ app: { getPath: () => dir } }));

import { decideRealm, realmAt, storeRealm } from '@/main/credentialRealms';

const HOSTED = 'https://api.concordvoice.chat';
const A = 'https://a.example';
const B = 'https://b.example';
const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
const file = () => path.join(dir, 'credential-realms.json');

describe('credentialRealms', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'realms-'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('continues for a new address when every other saved server is known', () => {
    expect(decideRealm(A, R1, [A])).toEqual({ status: 'new' });
    expect(storeRealm(HOSTED, R2)).toBe(true);
    expect(decideRealm(A, R1, [HOSTED, A])).toEqual({ status: 'new' });
  });

  it('asks for a new address while another saved server has no realm', () => {
    expect(decideRealm(A, R1, [HOSTED, A])).toEqual({
      status: 'ask',
      question: { kind: 'unproven', others: [HOSTED] },
    });
  });

  it('asks for a new address when the saved servers cannot be read', () => {
    expect(decideRealm(A, R1, null)).toEqual({
      status: 'ask',
      question: { kind: 'unproven', others: [] },
    });
  });

  it('continues for the same realm, whatever else is saved', () => {
    storeRealm(A, R1);
    storeRealm(B, R1);
    expect(decideRealm(A, R1, [HOSTED, A, B])).toEqual({ status: 'known' });
  });

  it('asks when the realm of an address changed, and replaces the entry after a yes', () => {
    storeRealm(A, R1);
    expect(decideRealm(A, R2, [A])).toEqual({
      status: 'ask',
      question: { kind: 'changed', known: R1, others: [] },
    });
    storeRealm(A, R2);
    expect(realmAt(A)).toEqual({ realm: R2, origins: [A] });
  });

  it('asks when a known realm appears at a new address, and keeps both after a yes', () => {
    storeRealm(A, R1);
    expect(decideRealm(B, R1, [A, B])).toEqual({
      status: 'ask',
      question: { kind: 'elsewhere', others: [A] },
    });
    storeRealm(B, R1);
    expect(realmAt(B)).toEqual({ realm: R1, origins: [B, A] });
  });

  it('writes the file with mode 0600 and leaves no temporary file', () => {
    storeRealm(A, R1);
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir)).toEqual(['credential-realms.json']);
  });

  it.each([
    ['not JSON', 'x'],
    ['empty', ''],
    ['another version', JSON.stringify({ version: 2, mustAsk: false, realms: {} })],
    ['no flag', JSON.stringify({ version: 1, realms: {} })],
    [
      'a realm in uppercase',
      JSON.stringify({ version: 1, mustAsk: false, realms: { [A]: R1.replace('8', 'A') } }),
    ],
    [
      'an address with a path',
      JSON.stringify({ version: 1, mustAsk: false, realms: { [`${A}/x`]: R1 } }),
    ],
    ['a prototype key', `{"version":1,"mustAsk":false,"realms":{"__proto__":"${R1}"}}`],
  ])('asks at every address after a damaged file: %s', (_name, text) => {
    fs.writeFileSync(file(), text);
    const ask = { status: 'ask', question: { kind: 'unproven', others: [] } };
    expect(decideRealm(A, R1, [A])).toEqual(ask);
    expect(storeRealm(A, R1)).toBe(true);
    expect(decideRealm(A, R1, [A])).toEqual({ status: 'known' });
    expect(decideRealm(B, R2, [A, B])).toEqual(ask);
  });

  it('leaves the file alone when it cannot be read', () => {
    fs.mkdirSync(file());
    expect(decideRealm(A, R1, [A])).toEqual({ status: 'unreadable' });
    expect(storeRealm(A, R1)).toBe(false);
    expect(realmAt(A)).toBeNull();
    expect(fs.statSync(file()).isDirectory()).toBe(true);
  });

  it('reports a failed write and removes its temporary file', () => {
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('disk');
    });
    expect(storeRealm(A, R1)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
    fs.writeFileSync(file(), 'x');
    expect(decideRealm(A, R1, [A])).toEqual({ status: 'failed' });
  });

  it('refuses entry 257', () => {
    const realms = Object.fromEntries(
      Array.from({ length: 256 }, (_, i) => [`https://s${i}.example`, R1])
    );
    fs.writeFileSync(file(), JSON.stringify({ version: 1, mustAsk: false, realms }));
    expect(storeRealm(A, R1)).toBe(false);
    expect(storeRealm('https://s0.example', R2)).toBe(true);
  });
});

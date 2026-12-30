// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let dir: string;
vi.mock('electron', () => ({
  app: { getPath: () => dir },
  dialog: { showMessageBox: vi.fn() },
  ipcMain: { handle: vi.fn() },
}));

import { dialog, ipcMain } from 'electron';
import { setForeground } from '@/main/connectionRegistry';
import { registerCredentialIpc } from '@/main/ipc/credential';
import { _resetModalMutexForTesting, modalInFlight, tryAcquireModal } from '@/main/modalMutex';
import { bindTestSender, SAAS_ORIGIN, type BoundSenderFixture } from './boundSenderFixture';

const box = vi.mocked(dialog.showMessageBox);
const handle = vi.mocked(ipcMain.handle);
const SELF = 'https://voice.example';
const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
const KEY = 'A'.repeat(100);
const rejected = (reason: string) => ({ status: 'rejected', reason });

let hosted: BoundSenderFixture;
let self: BoundSenderFixture;
let saved: string[];
const call = (channel: string, fx: BoundSenderFixture, ...args: unknown[]): Promise<unknown> => {
  const entry = handle.mock.calls.find(([name]) => name === channel);
  return Promise.resolve(entry![1](fx.event(), ...args));
};
const claim = (fx: BoundSenderFixture, realm: unknown, base: unknown) =>
  call('credential:claimRealm', fx, realm, base);
const answer = (response: number) => box.mockResolvedValueOnce({ response } as never);

describe('credential IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    _resetModalMutexForTesting();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'credential-'));
    hosted = bindTestSender();
    self = bindTestSender({ origin: SELF, id: 8, reset: false, foreground: false });
    saved = [SAAS_ORIGIN, SELF];
    registerCredentialIpc({ window: () => null, savedOrigins: () => saved });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('stores a first realm without a question and accepts it again', async () => {
    saved = [SAAS_ORIGIN];
    expect(await claim(hosted, R1, SAAS_ORIGIN)).toEqual({ status: 'ok' });
    expect(await claim(hosted, R1, SAAS_ORIGIN)).toEqual({ status: 'ok' });
    expect(box).not.toHaveBeenCalled();
  });

  it('asks with the safe button as default and cancel, and stores nothing on a refusal', async () => {
    answer(0);
    expect(await claim(hosted, R1, SAAS_ORIGIN)).toEqual(rejected('declined'));
    const options = box.mock.calls[0][0] as unknown as Electron.MessageBoxOptions;
    expect(options).toMatchObject({
      buttons: ['Do not continue', 'Continue'],
      defaultId: 0,
      cancelId: 0,
    });
    expect(options.detail).toContain(SELF);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(modalInFlight()).toBeNull();
  });

  it('shows both realms for a change, and both addresses for a second address', async () => {
    saved = [SAAS_ORIGIN];
    await claim(hosted, R1, SAAS_ORIGIN);
    answer(1);
    expect(await claim(hosted, R2, SAAS_ORIGIN)).toEqual({ status: 'ok' });
    const changed = box.mock.calls[0][0] as unknown as Electron.MessageBoxOptions;
    expect(changed.detail).toContain(R1);
    expect(changed.detail).toContain(R2);

    setForeground(self.connectionId as never);
    answer(1);
    expect(await claim(self, R2, SELF)).toEqual({ status: 'ok' });
    const second = box.mock.calls[1][0] as unknown as Electron.MessageBoxOptions;
    expect(second.message).toContain(SELF);
    expect(second.detail).toContain(SAAS_ORIGIN);
  });

  it('names the server that already has the new identity', async () => {
    saved = [SAAS_ORIGIN];
    await claim(hosted, R1, SAAS_ORIGIN);
    setForeground(self.connectionId as never);
    await claim(self, R2, SELF);
    answer(0);
    expect(await claim(self, R1, SELF)).toEqual(rejected('declined'));
    const options = box.mock.calls[0][0] as unknown as Electron.MessageBoxOptions;
    expect(options.message).toMatch(/new identity/);
    expect(options.detail).toContain(SAAS_ORIGIN);
  });

  it.each([undefined, null, 7, SELF, 'not a url'])(
    'takes the address from the sender and refuses the API base %s',
    async (base) => {
      expect(await claim(hosted, R1, base)).toEqual(rejected('wrong-owner'));
      expect(await call('credential:recallAccount', hosted, ['me'], base)).toEqual(
        rejected('wrong-owner')
      );
      const request = { names: ['me'], publicKey: KEY, split: false };
      expect(await call('credential:rememberAccount', hosted, request, base)).toEqual(
        rejected('wrong-owner')
      );
      expect(fs.readdirSync(dir)).toEqual([]);
    }
  );

  it('refuses a claim from the background, a bad realm and a busy modal slot', async () => {
    expect(await claim(self, R1, SELF)).toEqual(rejected('not-foreground'));
    expect(await claim(hosted, R1.toUpperCase().replace('4', 'A'), SAAS_ORIGIN)).toEqual(
      rejected('invalid-args')
    );
    const release = tryAcquireModal('billing')!;
    expect(await claim(hosted, R1, SAAS_ORIGIN)).toEqual(rejected('busy'));
    release();
    expect(box).not.toHaveBeenCalled();
  });

  it('runs one claim at a time, and drops an answer that comes after a switch', async () => {
    let respond!: (value: { response: number }) => void;
    box.mockReturnValueOnce(new Promise((resolve) => (respond = resolve)) as never);
    const first = claim(hosted, R1, SAAS_ORIGIN);
    setForeground(self.connectionId as never);
    expect(await claim(self, R2, SELF)).toEqual(rejected('busy'));
    respond({ response: 1 });
    expect(await first).toEqual(rejected('not-foreground'));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('treats a dialog that fails as a refusal and frees the slot', async () => {
    box.mockRejectedValueOnce(new Error('gone'));
    expect(await claim(hosted, R1, SAAS_ORIGIN)).toEqual(rejected('declined'));
    expect(modalInFlight()).toBeNull();
  });

  it('lets a connection in the background store and read only its own accounts', async () => {
    const request = { names: ['me'], publicKey: KEY, split: false };
    expect(await call('credential:rememberAccount', self, request, SELF)).toEqual({ status: 'ok' });
    saved = [SAAS_ORIGIN];
    await claim(hosted, R1, SAAS_ORIGIN);
    expect(await call('credential:recallAccount', hosted, ['me'], SAAS_ORIGIN)).toEqual({
      status: 'ok',
      split: false,
      publicKeys: [],
      // Its server is not known yet, so it can be this one.
      serverKeys: [KEY],
    });
  });

  it.each([
    null,
    { names: [], publicKey: KEY, split: true },
    { names: [' '], publicKey: KEY, split: true },
    { names: ['a', 'b', 'c', 'd', 'e'], publicKey: KEY, split: true },
    { names: ['x'.repeat(321)], publicKey: KEY, split: true },
    { names: ['me'], publicKey: 'not base64!', split: true },
    { names: ['me'], publicKey: KEY, split: 'yes' },
  ])('refuses a malformed request %#', async (request) => {
    expect(await call('credential:rememberAccount', hosted, request, SAAS_ORIGIN)).toEqual(
      rejected('invalid-args')
    );
  });

  it('refuses malformed names in a lookup', async () => {
    expect(await call('credential:recallAccount', hosted, 'me', SAAS_ORIGIN)).toEqual(
      rejected('invalid-args')
    );
  });

  it('asks whether an account is new, with "no" as the default', async () => {
    const confirm = (sender: typeof hosted, base: unknown) =>
      call('credential:confirmNewAccount', sender, base);
    answer(0);
    expect(await confirm(hosted, SAAS_ORIGIN)).toBe(false);
    expect(box.mock.calls[0][0]).toMatchObject({ defaultId: 0, cancelId: 0 });
    answer(1);
    expect(await confirm(hosted, SAAS_ORIGIN)).toBe(true);
    expect(await confirm(hosted, SELF)).toBe(false);
    expect(await confirm(self, SELF)).toBe(false);
    expect(box).toHaveBeenCalledTimes(2);
  });

  it('resets only a damaged memory, and only after a yes', async () => {
    const file = path.join(dir, 'account-memory.json');
    expect(await call('credential:resetAccountMemory', hosted)).toBe(false);
    fs.writeFileSync(file, 'x');
    answer(0);
    expect(await call('credential:resetAccountMemory', hosted)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('x');
    answer(1);
    expect(await call('credential:resetAccountMemory', hosted)).toBe(true);
    expect(box).toHaveBeenCalledTimes(2);
    expect(await call('credential:resetAccountMemory', self)).toBe(false);
  });
});

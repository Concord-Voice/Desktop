import type * as CeremonyModule from '@/main/webauthnCeremony';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true }, ipcMain: { handle: vi.fn() } }));
vi.mock('@/main/webauthnCeremony', async (importActual) => ({
  ...(await importActual<typeof CeremonyModule>()),
  runCeremony: vi.fn(),
  cancelCeremony: vi.fn(),
}));

import { ipcMain } from 'electron';
import { advanceGeneration, setForeground } from '@/main/connectionRegistry';
import { _resetWebAuthnBudgetForTesting, registerWebAuthnIpc } from '@/main/ipc/webauthn';
import { _resetModalMutexForTesting, modalInFlight, tryAcquireModal } from '@/main/modalMutex';
import { cancelCeremony, runCeremony } from '@/main/webauthnCeremony';
import { bindTestSender, type BoundSenderFixture } from './boundSenderFixture';

type Handler = (event: never, req?: unknown) => Promise<unknown>;
const run = vi.mocked(runCeremony);
const cancel = vi.mocked(cancelCeremony);
const get = (rpId: string) => ({ kind: 'get', options: { challenge: 'AQID', rpId } });
const PARENT = { id: 'main' };

let fx: BoundSenderFixture;
let ceremony: Handler;
let cancelHandler: Handler;

function register(origin?: string): void {
  fx = bindTestSender({ origin });
  registerWebAuthnIpc(() => PARENT as never);
  const handlers = new Map(vi.mocked(ipcMain.handle).mock.calls as unknown as [string, Handler][]);
  ceremony = handlers.get('webauthn:ceremony')!;
  cancelHandler = handlers.get('webauthn:cancel')!;
}

/** Starts a ceremony that stays open until the returned function ends it. */
function openCeremony(): () => Promise<unknown> {
  let end: (v: never) => void = () => undefined;
  run.mockReturnValueOnce(new Promise((r) => (end = r)));
  const reply = ceremony(fx.event(), get('concordvoice.chat'));
  return () => {
    end({ status: 'ok' } as never);
    return reply;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  _resetModalMutexForTesting();
  _resetWebAuthnBudgetForTesting();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  run.mockResolvedValue({ status: 'ok', credential: {} as never });
  register();
});

describe('webauthn:ceremony', () => {
  it('runs on the target main derives from the sender', async () => {
    await expect(ceremony(fx.event(), get('concordvoice.chat'))).resolves.toMatchObject({
      status: 'ok',
    });
    expect(run).toHaveBeenCalledWith(
      PARENT,
      expect.anything(),
      { origin: 'https://spa.concordvoice.chat', rpId: 'concordvoice.chat' },
      get('concordvoice.chat')
    );
  });

  it("refuses another server's relying party, for sign-in and registration", async () => {
    register('https://voice.example');
    const create = {
      kind: 'create',
      options: {
        challenge: 'AQID',
        rp: { id: 'concordvoice.chat', name: 'x' },
        user: { id: 'BAU', name: 'a', displayName: 'a' },
        pubKeyCredParams: [],
      },
    };
    for (const req of [get('concordvoice.chat'), get('example'), create]) {
      await expect(ceremony(fx.event(), req)).resolves.toMatchObject({ name: 'SecurityError' });
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses malformed options without logging them', async () => {
    await expect(
      ceremony(fx.event(), { kind: 'get', options: { challenge: 'secret!' } })
    ).resolves.toMatchObject({ name: 'TypeError' });
    expect(vi.mocked(console.warn).mock.calls.flat().join()).not.toContain('secret');
    expect(run).not.toHaveBeenCalled();
  });

  it('explains that a plain-http server cannot use security keys', async () => {
    register('http://voice.example');
    await expect(ceremony(fx.event(), get('voice.example'))).resolves.toMatchObject({
      name: 'NotSupportedError',
      message: 'Security keys need a server with an https address.',
    });
  });

  it('refuses an untrusted frame and a background connection', async () => {
    await expect(
      ceremony(fx.event('https://evil.example/'), get('concordvoice.chat'))
    ).resolves.toMatchObject({ name: 'NotAllowedError' });
    setForeground(null);
    await expect(ceremony(fx.event(), get('concordvoice.chat'))).resolves.toMatchObject({
      name: 'NotAllowedError',
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('runs one ceremony at a time, then the next', async () => {
    const end = openCeremony();
    await expect(ceremony(fx.event(), get('concordvoice.chat'))).resolves.toMatchObject({
      name: 'InvalidStateError',
    });
    expect(run).toHaveBeenCalledTimes(1);
    await end();
    await expect(ceremony(fx.event(), get('concordvoice.chat'))).resolves.toMatchObject({
      status: 'ok',
    });
  });

  it.each(['self-hosted-approval', 'capture', 'billing'] as const)(
    'never opens over the %s modal, whose buttons it could pass a click to',
    async (kind) => {
      const release = tryAcquireModal(kind);
      await expect(ceremony(fx.event(), get('concordvoice.chat'))).resolves.toMatchObject({
        name: 'InvalidStateError',
      });
      expect(run).not.toHaveBeenCalled();
      release?.();
      await expect(ceremony(fx.event(), get('concordvoice.chat'))).resolves.toMatchObject({
        status: 'ok',
      });
    }
  );

  it('keeps the consent dialogs closed while it is open, then frees the slot', async () => {
    const end = openCeremony();
    expect(tryAcquireModal('self-hosted-approval')).toBeNull();
    await end();
    expect(modalInFlight()).toBeNull();
  });

  it('stops a renderer that keeps reopening it, for a minute', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    const open = () => ceremony(fx.event(), get('concordvoice.chat'));
    for (let i = 0; i < 8; i++) await expect(open()).resolves.toMatchObject({ status: 'ok' });
    await expect(open()).resolves.toMatchObject({ name: 'InvalidStateError' });
    expect(run).toHaveBeenCalledTimes(8);
    expect(modalInFlight()).toBeNull();
    now.mockReturnValue(61_000);
    await expect(open()).resolves.toMatchObject({ status: 'ok' });
    now.mockRestore();
  });

  it('refuses a relying party in another case, which Chromium would look up online', async () => {
    await expect(ceremony(fx.event(), get('ConcordVoice.chat'))).resolves.toMatchObject({
      name: 'SecurityError',
    });
    expect(run).not.toHaveBeenCalled();
  });
});

describe('ending a ceremony early', () => {
  it('lets only the owner cancel', async () => {
    const end = openCeremony();
    const other = bindTestSender({
      origin: 'https://voice.example',
      id: 9,
      reset: false,
      foreground: false,
    });
    await cancelHandler(other.event());
    expect(cancel).not.toHaveBeenCalled();
    await cancelHandler(fx.event());
    expect(cancel).toHaveBeenCalledTimes(1);
    await end();
    await cancelHandler(fx.event());
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('closes when the document goes or the connection leaves the screen, not on a token change', async () => {
    const end = openCeremony();
    advanceGeneration(fx.connectionId as never, 'credential-start');
    expect(cancel).not.toHaveBeenCalled();
    advanceGeneration(fx.connectionId as never, 'document');
    expect(cancel).toHaveBeenCalledTimes(1);
    setForeground(null);
    expect(cancel).toHaveBeenCalledTimes(2);
    await end();
  });
});

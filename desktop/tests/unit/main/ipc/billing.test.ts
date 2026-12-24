import type * as BillingWindowModule from '@/main/billing/billingWindow';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// frameValidation is real (pure URL parsing): localhost:3001 is trusted, an arbitrary https
// origin is not. The billing window is mocked so no BaseWindow is built; validateBillingUrl
// stays real so the URL rule is the one production runs.
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));
vi.mock('@/main/billing/billingWindow', async (importActual) => {
  const actual = await importActual<typeof BillingWindowModule>();
  return { ...actual, openBillingWindow: vi.fn() };
});

import { ipcMain } from 'electron';
import { openBillingWindow } from '@/main/billing/billingWindow';
import { setForeground } from '@/main/connectionRegistry';
import { registerBillingIpc } from '@/main/ipc/billing';
import { _resetModalMutexForTesting, modalInFlight, tryAcquireModal } from '@/main/modalMutex';
import { bindTestSender, type BoundSenderFixture } from './boundSenderFixture';

const mockIpcMain = ipcMain as unknown as { handle: ReturnType<typeof vi.fn> };
const mockOpen = openBillingWindow as unknown as ReturnType<typeof vi.fn>;

interface FakeEvent {
  senderFrame: { url: string } | null;
}
type Handler = (event: FakeEvent, req: unknown) => Promise<{ result: string }>;

// #86 Task 7B: events come from a bound saas primary; only the frame URL varies.
let fx: BoundSenderFixture;
const trusted = (): FakeEvent => fx.event('http://localhost:3001');
const CHECKOUT = 'https://pay.concordvoice.com/c/pay/cs_test_a1';
const MAIN_WINDOW = { id: 'main' };

describe('billing:open IPC handler', () => {
  let handler: Handler;

  beforeEach(() => {
    vi.clearAllMocks();
    _resetModalMutexForTesting();
    mockOpen.mockResolvedValue('success');
    fx = bindTestSender();
    registerBillingIpc(() => MAIN_WINDOW as never);
    expect(mockIpcMain.handle).toHaveBeenCalledWith('billing:open', expect.any(Function));
    handler = mockIpcMain.handle.mock.calls[0][1];
  });

  it('rejects an untrusted sender frame, logs no part of its URL, and opens nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(
      handler(fx.event('https://evil.example/page?token=abc'), { kind: 'checkout', url: CHECKOUT })
    ).rejects.toThrow('billing:open rejected: untrusted sender');
    expect(mockOpen).not.toHaveBeenCalled();
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('untrusted sender');
    expect(logged).not.toContain('evil.example');
    warn.mockRestore();
  });

  it('refuses a bound self-hosted primary: billing is saas-only (#86 Task 7B)', async () => {
    const selfHosted = bindTestSender({ origin: 'https://voice.example', id: 9, reset: false });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(handler(selfHosted.event(), { kind: 'checkout', url: CHECKOUT })).rejects.toThrow(
      'billing:open rejected: untrusted sender'
    );
    expect(mockOpen).not.toHaveBeenCalled();
  });

  // #86 C10: the sheet is a modal child over the shared shell, so a hidden saas view must
  // not raise trusted-looking payment UI over the connection the user is looking at.
  it.each([
    ['a self-hosted connection is in front', 'self-hosted'],
    ['no connection is in front', 'none'],
  ])('refuses the saas primary while %s, and opens nothing', async (_label, front) => {
    if (front === 'self-hosted') {
      bindTestSender({ origin: 'https://voice.example', id: 9, reset: false });
    } else {
      setForeground(null);
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(handler(trusted(), { kind: 'checkout', url: CHECKOUT })).rejects.toThrow(
      'billing:open rejected: untrusted sender'
    );
    expect(mockOpen).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).not.toContain('pay.concordvoice.com');
    warn.mockRestore();
  });

  it('opens for the saas primary once it is back in front of a self-hosted connection', async () => {
    bindTestSender({ origin: 'https://voice.example', id: 9, reset: false });
    setForeground(fx.connectionId);
    await expect(handler(trusted(), { kind: 'checkout', url: CHECKOUT })).resolves.toEqual({
      result: 'success',
    });
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });

  it('refuses a call pop-out while saas is in front, then serves the saas primary', async () => {
    const popoutEvent = {
      sender: { id: 11, mainFrame: { frameTreeNodeId: 11 } },
      senderFrame: {
        url: 'app://concord/index.html',
        parent: null,
        frameTreeNodeId: 11,
        detached: false,
      },
    } as never;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(handler(popoutEvent, { kind: 'checkout', url: CHECKOUT })).rejects.toThrow(
      'billing:open rejected: untrusted sender'
    );
    expect(mockOpen).not.toHaveBeenCalled();

    await expect(
      handler(fx.event('app://concord/index.html'), { kind: 'checkout', url: CHECKOUT })
    ).resolves.toEqual({ result: 'success' });
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });

  it('rejects a missing sender frame and opens nothing', async () => {
    await expect(handler(fx.event(null), { kind: 'checkout', url: CHECKOUT })).rejects.toThrow(
      'billing:open rejected: untrusted sender'
    );
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it.each([
    ['a non-Stripe host', { kind: 'checkout', url: 'https://evil.example/pay' }],
    ['a stripe.com host', { kind: 'checkout', url: 'https://checkout.stripe.com/c/pay/x' }],
    ['an unknown kind', { kind: 'refund', url: CHECKOUT }],
    ['a null payload', null],
    ['a forged kind', { kind: 'x\nFAKE log line', url: CHECKOUT }],
  ])('rejects %s', async (_label, req) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(handler(trusted(), req)).rejects.toThrow('billing:open rejected: invalid url');
    expect(mockOpen).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).not.toContain('FAKE');
    warn.mockRestore();
  });

  it('answers busy while the security-key window is open, and holds the slot while it is', async () => {
    const release = tryAcquireModal('security-key');
    await expect(handler(trusted(), { kind: 'checkout', url: CHECKOUT })).resolves.toEqual({
      result: 'busy',
    });
    expect(mockOpen).not.toHaveBeenCalled();
    release?.();

    let end: (result: string) => void = () => undefined;
    mockOpen.mockReturnValueOnce(new Promise((resolve) => (end = resolve)));
    const first = handler(trusted(), { kind: 'checkout', url: CHECKOUT });
    expect(tryAcquireModal('security-key')).toBeNull();
    // A second launch still reaches the sheet, which focuses it.
    mockOpen.mockResolvedValueOnce('busy');
    await expect(handler(trusted(), { kind: 'checkout', url: CHECKOUT })).resolves.toEqual({
      result: 'busy',
    });
    expect(modalInFlight()).toBe('billing');
    end('success');
    await first;
    expect(modalInFlight()).toBeNull();
  });

  it('opens a valid Checkout URL over the main window and returns its result', async () => {
    await expect(handler(trusted(), { kind: 'checkout', url: CHECKOUT })).resolves.toEqual({
      result: 'success',
    });
    expect(mockOpen).toHaveBeenCalledTimes(1);
    const [parent, target] = mockOpen.mock.calls[0];
    expect(parent).toBe(MAIN_WINDOW);
    expect((target as URL).href).toBe(CHECKOUT);
  });
});

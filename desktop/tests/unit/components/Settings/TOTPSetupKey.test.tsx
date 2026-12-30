import { act, fireEvent, render, screen } from '../../../test-utils';
import { vi } from 'vitest';
import QRCode from 'qrcode';
import { TOTPSetupKey } from '@/renderer/components/Settings/TOTPSetupKey';
import { copyText, readText } from '@/renderer/utils/ui/clipboard';
import { deferred } from '../../../helpers/deferred';

vi.mock('qrcode', () => ({ default: { toCanvas: vi.fn() } }));
vi.mock('@/renderer/utils/ui/clipboard', () => ({ copyText: vi.fn(), readText: vi.fn() }));

const KEY = 'AAAABBBBCCCCDDDD'; // pragma: allowlist secret
const URL_VALUE = 'otpauth://totp/Concord:alice';
const HIDDEN = 'The setup key is hidden for your security.';

const mockCopy = vi.mocked(copyText);
const mockRead = vi.mocked(readText);
const mockToCanvas = vi.mocked(QRCode.toCanvas) as unknown as ReturnType<typeof vi.fn>;
const show = () =>
  render(<TOTPSetupKey secret={KEY} otpauthUrl={URL_VALUE} qrLabel="QR code for Work app" />);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const keyText = () => screen.getByTestId('totp-setup-key').textContent;

describe('TOTPSetupKey', () => {
  beforeEach(() => {
    mockCopy.mockReset().mockResolvedValue({ success: true });
    mockRead.mockReset().mockResolvedValue({ success: true, text: KEY });
    mockToCanvas.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('masks the key until Show, and masks it again on Hide', () => {
    show();
    expect(keyText()).toBe('••••••••••••DDDD');
    click('Show');
    expect(keyText()).toBe(KEY);
    click('Hide');
    expect(keyText()).not.toBe(KEY);
  });

  it('draws the setup link as a labelled QR code', () => {
    show();
    expect(screen.getByRole('figure', { name: 'QR code for Work app' })).toBeVisible();
    expect(mockToCanvas.mock.calls[0]?.[1]).toBe(URL_VALUE);
  });

  it('says when the QR code cannot be drawn, and recovers with a new value', () => {
    mockToCanvas.mockImplementation((_canvas, value: string, _options, done) =>
      done(value === URL_VALUE ? new Error('too long') : null)
    );
    const { rerender } = show();
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to render QR code.');
    rerender(<TOTPSetupKey secret={KEY} otpauthUrl="otpauth://totp/short" qrLabel="QR code" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('figure', { name: 'QR code' })).toBeVisible();
  });

  it('covers the key when the window loses focus, and masks it when shown again', () => {
    show();
    click('Show');
    fireEvent.blur(window);
    expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
    expect(screen.queryByRole('figure')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(HIDDEN);

    click('Show setup key');
    expect(keyText()).not.toBe(KEY);
  });

  it('covers the key when the page is hidden', () => {
    show();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
  });

  it('opens covered when another window is in front', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    show();
    expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show setup key' })).toBeInTheDocument();
  });

  it('covers the key after a minute', () => {
    vi.useFakeTimers();
    show();
    act(() => vi.advanceTimersByTime(59_999));
    expect(screen.getByTestId('totp-setup-key')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByTestId('totp-setup-key')).not.toBeInTheDocument();
  });

  it('keeps a copied key when the window loses focus, and clears it when the key goes away', async () => {
    const { unmount } = show();
    click('Copy');
    expect(await screen.findByText('Setup key copied.')).toBeInTheDocument();
    fireEvent.blur(window);
    expect(mockCopy.mock.calls).toEqual([[KEY]]);

    unmount();
    await act(async () => {});
    expect(mockCopy.mock.calls).toEqual([[KEY], ['']]);
  });

  it('leaves something else that was copied since', async () => {
    const { unmount } = show();
    click('Copy');
    await screen.findByText('Setup key copied.');
    mockRead.mockResolvedValue({ success: true, text: 'a shopping list' });
    unmount();
    await act(async () => {});
    expect(mockCopy.mock.calls).toEqual([[KEY]]);
  });

  it('clears the clipboard when it cannot be read', async () => {
    const { unmount } = show();
    click('Copy');
    await screen.findByText('Setup key copied.');
    mockRead.mockResolvedValue({ success: false, text: null });
    unmount();
    await act(async () => {});
    expect(mockCopy.mock.calls).toEqual([[KEY], ['']]);
  });

  it('keeps focus on the key while it is covered and shown again', () => {
    show();
    screen.getByRole('button', { name: 'Copy' }).focus();
    fireEvent.blur(window);
    expect(screen.getByRole('button', { name: 'Show setup key' })).toHaveFocus();
    click('Show setup key');
    expect(screen.getByRole('button', { name: 'Show' })).toHaveFocus();
  });

  it('takes no focus from another field when it is covered', () => {
    show();
    fireEvent.blur(window);
    expect(screen.getByRole('button', { name: 'Show setup key' })).not.toHaveFocus();
  });

  it('leaves the clipboard alone when nothing was copied', () => {
    show().unmount();
    expect(mockCopy).not.toHaveBeenCalled();
  });

  it('says when the copy fails, and clears nothing later', async () => {
    mockCopy.mockResolvedValue({ success: false });
    const { unmount } = show();
    click('Copy');
    expect(await screen.findByText('Could not copy the setup key.')).toBeInTheDocument();
    unmount();
    expect(mockCopy.mock.calls).toEqual([[KEY]]);
  });

  it('clears a copy that finishes after the key went away', async () => {
    const write = deferred<{ success: boolean }>();
    mockCopy.mockReturnValueOnce(write.promise);
    const { unmount } = show();
    click('Copy');
    unmount();
    await act(async () => write.resolve({ success: true }));
    expect(mockCopy.mock.calls).toEqual([[KEY], ['']]);
  });

  it('tries a refused clear again when the person returns', async () => {
    const { unmount } = show();
    click('Copy');
    await screen.findByText('Setup key copied.');
    mockCopy.mockResolvedValueOnce({ success: false });
    unmount();
    await act(async () => {});
    fireEvent.focus(window);
    await act(async () => {});
    expect(mockCopy.mock.calls).toEqual([[KEY], [''], ['']]);
  });
});

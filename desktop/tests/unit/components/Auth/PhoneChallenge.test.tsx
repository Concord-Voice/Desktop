import { act, fireEvent, render, screen } from '../../../test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhoneMfaOffer } from '@/shared/phoneMfaOffer';
import type { PhoneMfaCapability } from '@/renderer/stores/ui/clientConfigStore';
import { PhoneChallenge, eligiblePhoneOffer } from '@/renderer/components/Auth/PhoneChallenge';
import {
  captureRuntimeServerSelection,
  type RuntimeServerSelection,
} from '@/renderer/services/system/runtimeServerBase';
import {
  __resetChallengeIssuersForTests,
  recordChallengeIssuer,
} from '@/renderer/services/system/challengeIssuer';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../../helpers/store-helpers';

const NOW = new Date('2026-12-14T12:00:00Z').valueOf();
const offer: PhoneMfaOffer = { masked_destination: '+******1234', routes: ['whatsapp', 'text'] };
const capability: PhoneMfaCapability = {
  enabled: true,
  routes: ['whatsapp', 'text'],
  consentVersion: 'v1',
  consentRetentionDays: 30,
  termsUrl: 'https://operator.example/terms',
  privacyUrl: 'https://operator.example/privacy',
  recoverySupported: false,
};

function response(status = 202, body: unknown = { sent: true }, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}
function receipt(retryAfter = NOW + 30_000, expiresAt = NOW + 300_000, exhausted = false) {
  return {
    sent: true,
    retry_after: new Date(retryAfter).toISOString(),
    expires_at: new Date(expiresAt).toISOString(),
    resend_exhausted: exhausted,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function setCapability(value: PhoneMfaCapability | undefined = capability) {
  useClientConfigStore
    .getState()
    .setServerCapabilities(
      value
        ? { auth: { oauthProviders: [], phoneMfa: value }, features: {} }
        : { auth: { oauthProviders: [] }, features: {} }
    );
}
function mount(props: Partial<React.ComponentProps<typeof PhoneChallenge>> = {}) {
  const token = props.token ?? 'phone-challenge';
  const currentSelection = props.selection ?? captureRuntimeServerSelection();
  recordChallengeIssuer(token, currentSelection);
  return render(
    <PhoneChallenge
      token={token}
      offer={offer}
      selection={currentSelection}
      onSubmit={vi.fn()}
      disabled={false}
      error=""
      active
      {...props}
    />
  );
}
function sendButton() {
  return screen.getByRole('button', { name: 'Send code' });
}

describe('eligiblePhoneOffer', () => {
  it('rejects an invalid mask and never infers a phone destination', () => {
    expect(
      eligiblePhoneOffer(
        { masked_destination: '+15551234', routes: ['text'] },
        ['sms'],
        capability,
        false
      )
    ).toBeUndefined();
  });
  it('requires sms, an enabled non-recovery capability, and an intersecting route', () => {
    expect(eligiblePhoneOffer(offer, ['email'], capability, false)).toBeUndefined();
    expect(
      eligiblePhoneOffer(
        offer,
        ['sms'],
        { ...capability, enabled: false } as PhoneMfaCapability,
        false
      )
    ).toBeUndefined();
    expect(eligiblePhoneOffer(offer, ['sms'], capability, true)).toBeUndefined();
    expect(
      eligiblePhoneOffer(
        { ...offer, routes: ['whatsapp'] },
        ['sms'],
        { ...capability, routes: ['text'] },
        false
      )
    ).toBeUndefined();
    expect(eligiblePhoneOffer(offer, ['sms'], { ...capability, routes: ['text'] }, false)).toEqual({
      masked_destination: offer.masked_destination,
      routes: ['text'],
    });
  });
});

describe('PhoneChallenge', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    resetAllStores();
    __resetChallengeIssuersForTests();
    setCapability();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows only the server mask and sends only after explicit Send code', async () => {
    fetchMock.mockResolvedValue(response(202, receipt()));
    mount();
    expect(screen.getByText(offer.masked_destination)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(sendButton());
    await act(async () => {});
    const currentSelection = captureRuntimeServerSelection();
    expect(fetchMock).toHaveBeenCalledWith(
      `${currentSelection.apiBase}/api/v1/auth/mfa/phone/send`,
      expect.objectContaining({
        method: 'POST',
        credentials: 'omit',
        body: JSON.stringify({ mfa_challenge_token: 'phone-challenge', route: 'whatsapp' }),
      })
    );
  });
  it('locks route changes and duplicate sends while a request is pending', () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValue(pending.promise);
    mount();
    fireEvent.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('radio', { name: 'WhatsApp' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Text message (RCS when available)' })).toBeDisabled();
  });
  it('keeps a valid six-digit verification path available during send cooldown', async () => {
    const onSubmit = vi.fn();
    fetchMock.mockResolvedValue(response(202, receipt()));
    mount({ onSubmit });
    fireEvent.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    fireEvent.click(sendButton());
    await act(async () => {});
    expect(screen.getByRole('timer')).toBeInTheDocument();
    for (const [index, digit] of [...'012345'].entries())
      fireEvent.change(screen.getByRole('textbox', { name: `Digit ${index + 1}` }), {
        target: { value: digit },
      });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('012345');
  });
  it('shows a transient failure without replaying or silently switching routes', async () => {
    fetchMock.mockResolvedValue(response(503, { error: 'Delivery could not be confirmed' }));
    mount();
    fireEvent.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    fireEvent.click(sendButton());
    await act(async () => {});
    expect(screen.getByRole('alert')).toHaveTextContent(/confirm delivery/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('radio', { name: 'WhatsApp' })).toBeChecked();
  });
  it('explains a refused send and lets the user choose another route', async () => {
    fetchMock
      .mockResolvedValueOnce(
        response(422, { error: 'raw provider text', code: 'phone_route_unavailable' })
      )
      .mockResolvedValueOnce(response(202, receipt()));
    mount();
    fireEvent.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    fireEvent.click(sendButton());
    await act(async () => {});
    expect(screen.getByRole('alert')).toHaveTextContent(/isn’t available right now/i);
    expect(screen.queryByText(/raw provider text/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /text message/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(sendButton());
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ route: 'text' });
    expect(screen.getByText(/request accepted/i)).toBeInTheDocument();
  });
  it('mentions the text message fallback only when WhatsApp is offered', () => {
    const { unmount } = mount();
    expect(screen.getByText(/If WhatsApp cannot deliver a code/)).toBeInTheDocument();
    unmount();
    mount({ offer: { ...offer, routes: ['text'] } });
    expect(screen.queryByText(/If WhatsApp cannot deliver a code/)).not.toBeInTheDocument();
    expect(screen.getByText(/Message and data rates may apply/)).toBeInTheDocument();
  });
  it('uses a 429 Retry-After deadline without sending again before retry is available', async () => {
    fetchMock.mockResolvedValue(response(429, { error: 'Slow down' }, { 'Retry-After': '30' }));
    mount();
    fireEvent.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    fireEvent.click(sendButton());
    await act(async () => {});
    expect(screen.getByRole('timer')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(29_999));
    expect(
      screen.queryByRole('button', { name: 'Didn’t receive a code?' })
    ).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    fireEvent.click(screen.getByRole('button', { name: 'Didn’t receive a code?' }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('does not offer resend after exhausted budget or absolute expiry', async () => {
    fetchMock.mockResolvedValue(response(202, receipt(NOW + 300_000, NOW + 300_000, true)));
    mount();
    fireEvent.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    fireEvent.click(sendButton());
    await act(async () => {});
    expect(screen.getByText(/no more codes/i)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(300_000));
    expect(screen.getByRole('alert')).toHaveTextContent(/expired/i);
  });
  it('invalidates delayed results when cancelled, replaced, or made inactive', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValue(pending.promise);
    const view = mount();
    fireEvent.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    fireEvent.click(sendButton());
    view.rerender(
      <PhoneChallenge
        token="replacement"
        offer={offer}
        selection={captureRuntimeServerSelection()}
        onSubmit={vi.fn()}
        disabled={false}
        error=""
        active={false}
      />
    );
    await act(async () => pending.resolve(response(202, receipt())));
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('does not send while inactive, then permits a fresh explicit active action', async () => {
    fetchMock.mockResolvedValue(response(202, receipt()));
    const view = mount({ active: false });
    expect(screen.queryByRole('button', { name: 'Send code' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    view.rerender(
      <PhoneChallenge
        token="phone-challenge"
        offer={offer}
        selection={captureRuntimeServerSelection()}
        onSubmit={vi.fn()}
        disabled={false}
        error=""
        active
      />
    );
    fireEvent.click(screen.getByRole('radio', { name: 'WhatsApp' }));
    fireEvent.click(sendButton());
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

import { act, fireEvent, render, screen } from '../../../test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PhoneDisclosure,
  PhoneRetry,
  PhoneRoutePicker,
} from '@/renderer/components/Auth/PhoneDelivery';
import type { PhoneMfaCapability, PhoneRoute } from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../../helpers/store-helpers';

const NOW = new Date('2026-12-14T12:00:00Z').valueOf();

const capability: PhoneMfaCapability = {
  enabled: true,
  routes: ['whatsapp', 'text'],
  consentVersion: '2026-12-14',
  consentRetentionDays: 30,
  termsUrl: 'https://operator.example/terms',
  privacyUrl: 'https://operator.example/privacy',
  recoverySupported: false,
};

describe('PhoneRoutePicker', () => {
  const onChange = vi.fn<(route: PhoneRoute) => void>();

  beforeEach(() => {
    resetAllStores();
    onChange.mockReset();
  });

  it('renders only supported delivery routes without selecting or dispatching one', () => {
    render(<PhoneRoutePicker routes={['whatsapp', 'text']} value={null} onChange={onChange} />);

    expect(
      screen.getByRole('group', { name: 'How should we send your code?' })
    ).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'WhatsApp' })).not.toBeChecked();
    expect(
      screen.getByRole('radio', { name: 'Text message (RCS when available)' })
    ).not.toBeChecked();
    expect(screen.queryByText(/unsupported/i)).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('changes route only after an explicit radio selection', () => {
    render(<PhoneRoutePicker routes={['whatsapp', 'text']} value="whatsapp" onChange={onChange} />);

    expect(screen.getByRole('radio', { name: 'WhatsApp' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Text message (RCS when available)' }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith('text');
  });

  it('hides unavailable routes and disables available choices when requested', () => {
    render(<PhoneRoutePicker routes={['text']} value="text" onChange={onChange} disabled />);

    expect(screen.queryByRole('radio', { name: 'WhatsApp' })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Text message (RCS when available)' })).toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('PhoneDisclosure', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('explains rates, the first-attempt SMS, retention, withdrawal, and the operator policies', () => {
    render(<PhoneDisclosure capability={capability} />);

    expect(screen.getByText(/message and data rates may apply/i)).toBeInTheDocument();
    expect(screen.getByText(/SMS on the first attempt/i)).toBeInTheDocument();
    expect(screen.getByText(/30 days/i)).toBeInTheDocument();
    expect(screen.getByText(/withdraw/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /terms/i })).toHaveAttribute(
      'href',
      capability.termsUrl
    );
    expect(screen.getByRole('link', { name: /privacy/i })).toHaveAttribute(
      'href',
      capability.privacyUrl
    );
  });
});

describe('PhoneRetry', () => {
  const onRetry = vi.fn();

  beforeEach(() => {
    resetAllStores();
    onRetry.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for the absolute retry deadline, then exposes an explicit retry button', () => {
    render(<PhoneRetry retryAt={NOW + 30_000} expiresAt={NOW + 300_000} onRetry={onRetry} />);

    expect(screen.getByRole('timer')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Didn’t receive a code?' })
    ).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(29_999));
    expect(
      screen.queryByRole('button', { name: 'Didn’t receive a code?' })
    ).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1));
    fireEvent.click(screen.getByRole('button', { name: 'Didn’t receive a code?' }));

    expect(onRetry).toHaveBeenCalledExactlyOnceWith();
  });

  it('keeps the available retry action disabled without invoking it', () => {
    render(<PhoneRetry retryAt={NOW} expiresAt={NOW + 300_000} disabled onRetry={onRetry} />);

    const retry = screen.getByRole('button', { name: 'Didn’t receive a code?' });
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('uses the latest absolute retry deadline after a rerender', () => {
    const view = render(
      <PhoneRetry retryAt={NOW + 30_000} expiresAt={NOW + 300_000} onRetry={onRetry} />
    );

    view.rerender(
      <PhoneRetry retryAt={NOW + 60_000} expiresAt={NOW + 300_000} onRetry={onRetry} />
    );
    act(() => vi.advanceTimersByTime(30_000));
    expect(
      screen.queryByRole('button', { name: 'Didn’t receive a code?' })
    ).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByRole('button', { name: 'Didn’t receive a code?' })).toBeEnabled();
  });

  it.each([
    ['a malformed retry deadline', Number.POSITIVE_INFINITY, NOW + 300_000],
    ['an exhausted attempt', NOW + 300_000, NOW + 300_000],
  ])('does not offer a retry for %s', (_label, retryAt, expiresAt) => {
    render(<PhoneRetry retryAt={retryAt} expiresAt={expiresAt} onRetry={onRetry} />);

    expect(screen.getByRole('status')).toHaveTextContent(/no more codes/i);
    expect(
      screen.queryByRole('button', { name: 'Didn’t receive a code?' })
    ).not.toBeInTheDocument();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('does not retry after the absolute expiry deadline even if a stale button is clicked', () => {
    render(<PhoneRetry retryAt={NOW} expiresAt={NOW + 30_000} onRetry={onRetry} />);

    const retry = screen.getByRole('button', { name: 'Didn’t receive a code?' });
    vi.setSystemTime(NOW + 30_000);
    fireEvent.click(retry);

    expect(onRetry).not.toHaveBeenCalled();
  });
});

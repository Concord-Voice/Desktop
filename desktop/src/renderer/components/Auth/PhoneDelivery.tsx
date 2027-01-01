import { useEffect, useId, useState } from 'react';
import {
  DEFAULT_MOBILE_POLICY_URL,
  type PhoneMfaCapability,
  type PhoneRoute,
} from '../../stores/ui/clientConfigStore';
import { captureRuntimeServerSelection } from '../../services/system/runtimeServerBase';
import { isOfficialService } from '../../utils/webauthnOptions';
import SafeLink from '../Markdown/SafeLink';
import './PhoneDelivery.css';

export function phoneRouteLabel(route: PhoneRoute): string {
  return route === 'whatsapp' ? 'WhatsApp' : 'Text message (RCS when available)';
}

// The connected API host decides who the sender is. The server chooses its own
// terms link, so that link cannot make an operator look like Concord Voice.
function isConcordService(): boolean {
  return isOfficialService(captureRuntimeServerSelection().apiBase);
}

export function phoneSender(): string {
  return isConcordService() ? 'Concord Voice' : 'your server operator';
}

/** The consent the user gives for one delivery method. */
export function phoneConsentText(route: PhoneRoute): string {
  const sender = phoneSender();
  return route === 'whatsapp'
    ? `I agree to receive verification codes from ${sender} in WhatsApp at this number. If WhatsApp cannot deliver a code, ${sender} may send it by text message instead. Standard message and data rates may apply.`
    : `I agree to receive verification codes by text message from ${sender} at this number. One message per request. Standard message and data rates may apply. Reply STOP to opt out, HELP for help.`;
}

interface RoutePickerProps {
  routes: readonly PhoneRoute[];
  value: PhoneRoute | null;
  onChange: (route: PhoneRoute) => void;
  disabled?: boolean;
}

export function PhoneRoutePicker({
  routes,
  value,
  onChange,
  disabled,
}: Readonly<RoutePickerProps>) {
  const groupId = useId();
  if (!routes.length) return null;
  return (
    <fieldset className="phone-delivery-routes" disabled={disabled}>
      <legend>How should we send your code?</legend>
      {(['whatsapp', 'text'] as const)
        .filter((route) => routes.includes(route))
        .map((route) => (
          <label key={route} className="phone-delivery-route">
            <input
              type="radio"
              name={groupId}
              value={route}
              checked={value === route}
              onChange={() => onChange(route)}
            />
            {phoneRouteLabel(route)}
          </label>
        ))}
    </fieldset>
  );
}

export function PhoneDisclosure({ capability }: Readonly<{ capability: PhoneMfaCapability }>) {
  const days = capability.consentRetentionDays;
  const mobilePolicyUrl = capability.mobilePolicyUrl ?? DEFAULT_MOBILE_POLICY_URL;
  return (
    <div className="phone-delivery-disclosure">
      <p>
        These methods are optional and are less secure than an authenticator app, a security key or
        a passkey.
      </p>
      <p>
        Remove your phone in Security to withdraw consent. The server keeps a record of your consent
        for {days} {days === 1 ? 'day' : 'days'} after withdrawal.
      </p>
      <p>
        <SafeLink href={mobilePolicyUrl}>Mobile Verification Policy</SafeLink> ·{' '}
        <SafeLink href={capability.termsUrl}>
          {isConcordService() ? 'Mobile Verification Terms' : 'Terms'}
        </SafeLink>{' '}
        · <SafeLink href={capability.privacyUrl}>Privacy Policy</SafeLink>
      </p>
    </div>
  );
}

interface RetryProps {
  retryAt: number;
  expiresAt: number;
  disabled?: boolean;
  onRetry: () => void;
}

export function PhoneRetry({ retryAt, expiresAt, disabled, onRetry }: Readonly<RetryProps>) {
  const [now, setNow] = useState(Date.now);
  // Keep the exact boundary separate from the visual countdown. Re-read wall
  // time on wake and on click, without dispatching anything from an effect.
  const waiting = now < retryAt && retryAt < expiresAt;
  const expired = now >= expiresAt;
  useEffect(() => {
    if (expired || !Number.isFinite(expiresAt)) return;
    const tick = () => setNow(Date.now());
    const deadline = waiting ? retryAt : expiresAt;
    const boundary = setTimeout(tick, Math.max(0, deadline - Date.now()));
    const countdown = waiting ? setInterval(tick, 1000) : undefined;
    return () => {
      clearTimeout(boundary);
      clearInterval(countdown);
    };
  }, [retryAt, expiresAt, waiting, expired]);

  if (!Number.isFinite(expiresAt) || now >= expiresAt) {
    return (
      <p>
        <output>This request has expired. Start again to get a new code.</output>
      </p>
    );
  }
  if (!Number.isFinite(retryAt) || retryAt >= expiresAt) {
    return (
      <p>
        <output>No more codes can be requested for this attempt.</output>
      </p>
    );
  }
  if (now < retryAt) {
    const seconds = Math.ceil((retryAt - now) / 1000);
    return (
      <p role="timer">
        You can request another code in {seconds} {seconds === 1 ? 'second' : 'seconds'}.
      </p>
    );
  }
  return (
    <div>
      <output>You can request another code.</output>{' '}
      <button
        type="button"
        className="totp-backup-link"
        disabled={disabled}
        onClick={() => {
          const current = Date.now();
          if (current >= retryAt && current < expiresAt) onRetry();
        }}
      >
        Didn’t receive a code?
      </button>
    </div>
  );
}

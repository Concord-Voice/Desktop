import { useEffect, useRef, useState } from 'react';
import { parsePhoneMfaOffer, type PhoneMfaOffer } from '../../../shared/phoneMfaOffer';
import { CHALLENGE_TTL_MS } from '../../services/system/challengeIssuer';
import type { RuntimeServerSelection } from '../../services/system/runtimeServerBase';
import {
  usePhoneMfa,
  type PhoneMfaCapability,
  type PhoneRoute,
} from '../../stores/ui/clientConfigStore';
import { PhoneRoutePicker, PhoneRetry } from './PhoneDelivery';
import {
  currentPhoneChallenge,
  requestPhoneDelivery,
  type DeliveryResult,
} from './phoneChallengeDelivery';
import TOTPInput from './TOTPInput';

export function eligiblePhoneOffer(
  raw: unknown,
  methods: string[],
  capability: PhoneMfaCapability | undefined,
  recovery: boolean
): PhoneMfaOffer | undefined {
  if (
    !capability?.enabled ||
    !(methods.includes('sms') || methods.includes('email_phone')) ||
    (recovery && !capability.recoverySupported)
  )
    return;
  const offer = parsePhoneMfaOffer(raw);
  if (!offer) return;
  const routes = capability.routes.filter((route) => offer.routes.includes(route));
  return routes.length ? { masked_destination: offer.masked_destination, routes } : undefined;
}

export function useChallengePhoneOffer(raw: unknown, methods: string[], recovery: boolean) {
  return eligiblePhoneOffer(raw, methods, usePhoneMfa(), recovery);
}

interface Props {
  token: string;
  offer: PhoneMfaOffer;
  selection: RuntimeServerSelection;
  onSubmit: (code: string) => void;
  disabled: boolean;
  error: string;
  active: boolean;
}

interface Delivery {
  retryAt: number;
  expiresAt: number;
  accepted: boolean;
  message: string;
}

function afterSend(previous: Delivery, result: DeliveryResult): Delivery {
  switch (result.kind) {
    case 'accepted':
      return {
        retryAt: Math.max(previous.retryAt, result.retryAt),
        expiresAt: Math.min(previous.expiresAt, result.expiresAt),
        accepted: true,
        message: '',
      };
    case 'limited':
      return {
        ...previous,
        retryAt: Math.max(previous.retryAt, result.retryAt),
        message: 'Too many requests. Wait before requesting another code.',
      };
    case 'expired':
      return { ...previous, expiresAt: 0 };
    case 'refused':
      return { ...previous, message: result.message };
    case 'unconfirmed':
      return {
        ...previous,
        message: 'We couldn’t confirm delivery. Try again or choose another method.',
      };
  }
}

function PhoneAttempt({
  token,
  offer,
  selection,
  onSubmit,
  disabled,
  error,
  active,
}: Readonly<Props>) {
  const [route, setRoute] = useState<PhoneRoute | null>(null);
  const [sending, setSending] = useState(false);
  const pendingRef = useRef<AbortController | null>(null);
  const [delivery, setDelivery] = useState<Delivery>(() => ({
    retryAt: 0,
    expiresAt: Date.now() + CHALLENGE_TTL_MS,
    accepted: false,
    message: '',
  }));
  const [expired, setExpired] = useState(false);
  const [inputKey, setInputKey] = useState(0);
  useEffect(() => () => pendingRef.current?.abort(), []);
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, delivery.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [delivery.expiresAt]);

  const current = () => Date.now() < delivery.expiresAt && currentPhoneChallenge(token, selection);
  const send = async () => {
    if (
      !active ||
      !route ||
      !offer.routes.includes(route) ||
      disabled ||
      pendingRef.current ||
      !current() ||
      Date.now() < delivery.retryAt
    )
      return;
    const controller = new AbortController();
    pendingRef.current = controller;
    setSending(true);
    setDelivery((previous) => ({ ...previous, message: '' }));
    const result = await requestPhoneDelivery(token, selection, route, controller.signal);
    if (controller.signal.aborted) return;
    pendingRef.current = null;
    setSending(false);
    if (!current()) return;
    setDelivery((previous) => afterSend(previous, result));
    if (result.kind === 'accepted') setInputKey((key) => key + 1);
  };

  if (!active) return null;
  if (expired || !current()) {
    return <p role="alert">This challenge has expired. Start again to get a new code.</p>;
  }
  const busy = sending || disabled;
  const canRetry = delivery.retryAt < delivery.expiresAt;
  return (
    <div className="phone-challenge">
      <p>
        Send a code to <strong>{offer.masked_destination}</strong>
      </p>
      {canRetry && (
        <>
          <PhoneRoutePicker
            routes={offer.routes}
            value={route}
            onChange={(next) => {
              setRoute(next);
              setDelivery((previous) => ({ ...previous, message: '' }));
            }}
            disabled={busy}
          />
          <p className="phone-delivery-disclosure">
            {offer.routes.includes('whatsapp') &&
              'If WhatsApp cannot deliver a code, you may get it by text message instead. '}
            Message and data rates may apply.
          </p>
        </>
      )}
      {delivery.message && (
        <p className="totp-error" role="alert">
          {delivery.message}
        </p>
      )}
      {sending && (
        <p>
          <output>Requesting a code…</output>
        </p>
      )}
      {delivery.accepted && (
        <>
          <p>
            <output>Request accepted. Enter the six-digit code when it arrives.</output>
          </p>
          <TOTPInput
            key={inputKey}
            error={error}
            disabled={busy}
            onSubmit={(code) => {
              if (!busy && !pendingRef.current && current()) {
                setInputKey((key) => key + 1);
                onSubmit(code);
              }
            }}
          />
        </>
      )}
      {delivery.retryAt === 0 ? (
        <button
          className="login-submit-btn"
          type="button"
          disabled={!route || busy}
          onClick={() => void send()}
        >
          Send code
        </button>
      ) : (
        <PhoneRetry
          retryAt={delivery.retryAt}
          expiresAt={delivery.expiresAt}
          disabled={busy || !route}
          onRetry={() => void send()}
        />
      )}
    </div>
  );
}

export function PhoneChallenge(props: Readonly<Props>) {
  const capability = usePhoneMfa();
  const offer = eligiblePhoneOffer(props.offer, ['sms'], capability, false);
  if (!offer || !capability) return null;
  // Method navigation keeps the same attempt. A new issuer, challenge or
  // disclosure invalidates the old component and aborts its pending request.
  const key = JSON.stringify([props.token, props.selection, capability.consentVersion, offer]);
  return <PhoneAttempt key={key} {...props} offer={offer} />;
}

import React, { useState, useCallback, useMemo, useEffect, useId, useRef } from 'react';
import { z } from 'zod';
import { useMFAChallengeStore, type MFAVerifyResponse } from '../../stores/auth/mfaChallengeStore';
import { useModalStack } from '../ui/ModalContext';
// The challenge registers at the global overlays' depth, above any ui/Modal, so
// the modals under it go inert and their Escape and Tab handlers stand down.
import { TOP_LAYER_DEPTH } from '../../hooks/ui/useTopLayerDialog';
import { ensureMachineId, safeJson } from '../../services/system/apiClient';
import {
  runtimeServerSelectionIsCurrent,
  type RuntimeServerSelection,
} from '../../services/system/runtimeServerBase';
import { challengeIssuerFor } from '../../services/system/challengeIssuer';
import {
  completeSSOMFA,
  SSOServiceError,
  abandonSSOReservation,
} from '../../services/system/ssoService';
import TOTPInput from './TOTPInput';
import BackupCodeInput from './BackupCodeInput';
import WebAuthnPrompt from './WebAuthnPrompt';
import MFAMethodPicker, {
  getVerificationPanel,
  getAvailableCategories,
  getPreferredMethod,
  MFAMethodCategory,
} from './MFAMethodPicker';
import {
  EmailPhoneContinuationSchema,
  useSignInEmailCode,
  type SignInEmailCode,
} from './signInEmailCode';
import SendNewCodeButton from './SendNewCodeButton';
import { PhoneChallenge, eligiblePhoneOffer, useChallengePhoneOffer } from './PhoneChallenge';
import { responseIssuedSessionID, revokeMalformedLoginSession } from './loginSessionRevoke';
import { bufferToBase64url } from '../../utils/crypto/base64url';
import { usePhoneMfa, type PhoneMfaCapability } from '../../stores/ui/clientConfigStore';
import './TOTPInput.css';
// The challenge's own styles. MFA.css otherwise arrives only with the lazy
// Settings chunk, so a challenge raised before Settings was ever opened (login,
// SSO) rendered unstyled and in page flow.
import '../Settings/MFA.css';

// A proof in flight disables Cancel, and a close re-shows the dialog for it, so
// a request that never settles would leave the challenge with no way out.
const MFA_PROOF_TIMEOUT_MS = 30_000;

const GENERIC_PROOF_ERROR = 'Verification failed. Please try again.';
const TIMEOUT_PROOF_ERROR = 'Verification timed out. Please try again.';
// One line: the error slot centres only a message that does not wrap.
const ORIGIN_CHANGED_ERROR = 'The server changed. Cancel and try again.';

// The server selection moved on after the challenge arrived. Its token belongs
// to the server that issued it, so nothing more is sent for it, and a result
// that lands after the move is not acted on.
class ChallengeOriginChangedError extends Error {}

// Codes main's sso:completeMFA raises itself. The server's verify endpoint
// answers with readable `error` text instead, which is shown as it is.
const SSO_PROOF_ERRORS: Record<string, string> = {
  sso_mfa_verify_failed: "Couldn't check your code. Check your connection and try again.",
  sso_cancelled: 'This sign-in was cancelled. Please sign in again.',
  sso_session_rejected: "The sign-in couldn't be completed. Please sign in again.",
};

// Maps a verify failure to a user-facing message (#2424). A non-2xx SSO verify
// throws SSOServiceError carrying the server's text or main's own code; keep
// the modal open for retry and never show a bare code. `timedOut` is the
// request's own signal: a stall after the headers fails the body read with an
// AbortError, not a TimeoutError. Never log token/proof material — only the
// error `.message` per internal-reference
function resolveMfaProofError(err: unknown, timedOut: boolean): string {
  if (err instanceof ChallengeOriginChangedError) return ORIGIN_CHANGED_ERROR;
  if (timedOut || (err instanceof DOMException && err.name === 'TimeoutError')) {
    return TIMEOUT_PROOF_ERROR;
  }
  if (err instanceof SSOServiceError) {
    if (typeof err.body?.error === 'string' && err.body.error) return err.body.error;
    const code = typeof err.body?.error_code === 'string' ? err.body.error_code : '';
    // Own keys only: a server code such as `__proto__` must not select an inherited property.
    return Object.hasOwn(SSO_PROOF_ERRORS, code) ? SSO_PROOF_ERRORS[code] : GENERIC_PROOF_ERROR;
  }
  console.error('MFA verify failed:', (err as Error).message);
  return GENERIC_PROOF_ERROR;
}

// A send can outlive its challenge, as a proof can (see submitMfaProof).
const isLiveChallenge = (token: string) => useMFAChallengeStore.getState().challengeToken === token;

// The email panel for a challenge whose issuer is unknown: nothing is sent,
// and the panel says so. Its token has no server it may go to.
const NO_ISSUER_EMAIL_CODE: SignInEmailCode = {
  sendError: ORIGIN_CHANGED_ERROR,
  failed: false,
  retry: () => {},
};

/** The email panel's state: the refusal when a challenge offering email has no issuer. */
function emailCodeForIssuer(
  challengeToken: string | null,
  issuer: unknown,
  methods: readonly string[],
  sent: SignInEmailCode
): SignInEmailCode {
  const issuerUnknown = Boolean(challengeToken) && issuer === null;
  return issuerUnknown && (methods.includes('email') || methods.includes('email_phone'))
    ? NO_ISSUER_EMAIL_CODE
    : sent;
}

const WEBAUTHN_SPENT = 'This security key request can no longer be used. Cancel and try again.';

const RecoveryPartialResponseSchema = z.strictObject({
  verified: z.literal(true),
  purpose: z.literal('recovery_challenge'),
  mfa_required: z.literal(true),
  methods: z
    .array(z.enum(['totp', 'webauthn', 'sms']))
    .min(1)
    .refine((methods) => new Set(methods).size === methods.length),
  phone_mfa: z.unknown().optional(),
});

function recoveryContinuation(
  value: unknown,
  webauthnOptions: PublicKeyCredentialRequestOptions | null,
  capability: PhoneMfaCapability
): {
  methods: string[];
  phoneMfa: import('../../../shared/phoneMfaOffer').PhoneMfaOffer | null;
} | null {
  const parsed = RecoveryPartialResponseSchema.safeParse(value);
  if (!parsed.success) return null;
  const { methods, phone_mfa: rawPhoneMfa } = parsed.data;
  if (methods.includes('webauthn') && !webauthnOptions) return null;
  const phoneMfa = eligiblePhoneOffer(rawPhoneMfa, methods, capability, true);
  if (methods.includes('sms') ? !phoneMfa : rawPhoneMfa !== undefined) return null;
  return { methods, phoneMfa: phoneMfa ?? null };
}

function isPartialRecoveryResponse(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>).mfa_required === true
  );
}

/**
 * The security-key method. The prompt runs only with options for a ceremony
 * the server has not yet judged; a refused assertion consumed it, so the panel
 * shows why and how to get a new one instead of waiting forever (#3663 review).
 */
const WebAuthnPanel: React.FC<{
  options: PublicKeyCredentialRequestOptions | null;
  spent: boolean;
  error: string;
  onSuccess: (credential: Credential) => void;
  onError: (message: string) => void;
  onCancel: () => void;
}> = ({ options, spent, error, onSuccess, onError, onCancel }) => {
  if (options && !spent) {
    return (
      <WebAuthnPrompt
        requestOptions={options}
        onSuccess={onSuccess}
        onError={onError}
        onCancel={onCancel}
      />
    );
  }
  return (
    <div style={{ textAlign: 'center' }}>
      {error && <p className="totp-error">{error}</p>}
      <p className="mfa-modal-desc">
        {spent
          ? WEBAUTHN_SPENT
          : 'WebAuthn verification will be triggered by the server challenge.'}
      </p>
    </div>
  );
};

// A capability response can change the choices without changing the token or
// methods. Never open a fallback panel that the live challenge does not offer.
function activeChallengeMode(
  chosen: MFAMethodCategory | 'method-select',
  available: readonly MFAMethodCategory[],
  unavailable: boolean
): MFAMethodCategory | 'method-select' {
  if (chosen === 'method-select' || available.includes(chosen)) return chosen;
  // Legacy challenges without a method list keep their existing non-phone panel.
  if (!available.length && !unavailable && chosen !== 'phone') return chosen;
  return 'method-select';
}

function checkProofOrigin(
  selection: RuntimeServerSelection,
  res: Response,
  data: MFAVerifyResponse
): void {
  if (!runtimeServerSelectionIsCurrent(selection)) {
    // An answer accepted after the move is not acted on, so any session
    // it issued is revoked at the server that issued it. This branch's
    // only purpose today (suspicious_refresh) returns no tokens, so this
    // is defence in depth. Not awaited: revokeAbortedSession has no
    // timeout, and Cancel stays disabled while the proof is loading.
    if (res.ok) {
      void revokeMalformedLoginSession(data, selection.apiBase, responseIssuedSessionID(res));
    }
    throw new ChallengeOriginChangedError();
  }
}

function continuePairedSignIn(
  token: string,
  data: unknown,
  setVerified: (verified: boolean) => void
) {
  if (!EmailPhoneContinuationSchema.safeParse(data).success) {
    throw new Error('Email verification could not continue phone verification. Start again.');
  }
  if (isLiveChallenge(token)) setVerified(true);
}

function continueRecovery(
  token: string,
  data: unknown,
  options: PublicKeyCredentialRequestOptions | null,
  capability: PhoneMfaCapability | null | undefined,
  setError: (message: string) => void
): void {
  if (!isLiveChallenge(token)) return;
  const continuation =
    capability?.recoverySupported === true ? recoveryContinuation(data, options, capability) : null;
  if (!continuation) {
    setError('Recovery verification is incomplete. Cancel and start again.');
    return;
  }
  useMFAChallengeStore
    .getState()
    .continueRecoveryChallenge(continuation.methods, continuation.phoneMfa, token);
}

type ChallengeProof = { method: string; code?: string; assertion?: unknown };

async function postChallengeProof(
  selection: RuntimeServerSelection,
  challengeToken: string,
  proof: ChallengeProof,
  includeRemainingMethods: boolean,
  timeout: AbortSignal
) {
  const machineId = await ensureMachineId(selection.apiBase);
  if (!runtimeServerSelectionIsCurrent(selection)) throw new ChallengeOriginChangedError();
  const res = await fetch(`${selection.apiBase}/api/v1/auth/mfa/verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(machineId ? { 'X-Machine-Id': machineId } : {}),
    },
    credentials: 'include',
    body: JSON.stringify({
      mfa_challenge_token: challengeToken,
      ...proof,
      ...(includeRemainingMethods ? { include_remaining_methods: true } : {}),
    }),
    signal: timeout,
  });

  const data = await safeJson<MFAVerifyResponse & { error?: string }>(res);
  checkProofOrigin(selection, res, data);
  return { res, data };
}

const MFAChallengeModal: React.FC = () => {
  const challengeToken = useMFAChallengeStore((s) => s.challengeToken);
  const methods = useMFAChallengeStore((s) => s.methods);
  const recoveryOnlyMethods = useMFAChallengeStore((s) => s.recoveryOnlyMethods);
  const purpose = useMFAChallengeStore((s) => s.purpose);
  const ssoContext = useMFAChallengeStore((s) => s.ssoContext);
  const completeChallenge = useMFAChallengeStore((s) => s.completeChallenge);
  const clearChallenge = useMFAChallengeStore((s) => s.clearChallenge);
  const serverDefault = useMFAChallengeStore((s) => s.defaultMethod);
  const phoneMfa = useMFAChallengeStore((s) => s.phoneMfa);
  const phoneCapability = usePhoneMfa();
  const phoneOffer = useChallengePhoneOffer(phoneMfa, methods, purpose === 'recovery');

  // Phone delivery is available only for the sign-in and recovery owners. A
  // mid-session challenge retains the legacy SMS category and never gains a
  // phone send surface from challenge metadata.
  const phoneChallengePurpose = purpose === 'sso_login' || purpose === 'recovery';
  // A phone offer belongs to the issuer captured with this token. Do not show
  // a phone route after a server change, even though the offer itself parses.
  const challengeSelection = challengeIssuerFor(challengeToken);
  const phoneEligible = phoneChallengePurpose
    ? Boolean(
        phoneOffer && challengeSelection && runtimeServerSelectionIsCurrent(challengeSelection)
      )
    : undefined;

  const defaultMethod = useMemo(
    () =>
      methods.length > 0
        ? getPreferredMethod(methods, serverDefault, recoveryOnlyMethods, phoneEligible)
        : 'totp',
    [methods, recoveryOnlyMethods, serverDefault, phoneEligible]
  );

  const available = useMemo(
    () => getAvailableCategories(methods, recoveryOnlyMethods, phoneEligible),
    [methods, recoveryOnlyMethods, phoneEligible]
  );
  function initialChallengeChoice() {
    // Base the initial choice on the issued offer. A pending capability
    // lookup must never turn a mixed challenge into an automatic email send.
    // Only the live intersection can enable the actual phone controls.
    const mixed =
      phoneChallengePurpose &&
      Boolean(phoneMfa) &&
      methods.includes('sms') &&
      !recoveryOnlyMethods.includes('sms') &&
      available.includes('email-sms');
    const initialMode: MFAMethodCategory | 'method-select' =
      mixed &&
      serverDefault !== 'email' &&
      !(serverDefault === 'sms' && phoneEligible) &&
      available[0] !== 'totp' &&
      available[0] !== 'webauthn'
        ? 'method-select'
        : defaultMethod;
    return { mixed, initialMode };
  }

  const { mixed, initialMode } = initialChallengeChoice();
  const [chosenMode, setChosenMode] = useState<MFAMethodCategory | 'method-select'>(initialMode);
  const [emailPhoneVerified, setEmailPhoneVerified] = useState(false);
  const unavailable =
    phoneChallengePurpose &&
    (methods.includes('sms') || methods.includes('email_phone')) &&
    available.length === 0;
  const mode = activeChallengeMode(chosenMode, available, unavailable);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Bumped when a code is refused, remounting the code input empty: each code
  // is accepted once, so a refused code is either wrong or spent.
  const [inputKey, setInputKey] = useState(0);
  // The server consumes a ceremony when it judges the assertion, so after a
  // refused one the prompt cannot run again for this challenge (#3663 review).
  const [webauthnSpent, setWebauthnSpent] = useState(false);
  // The caller passes the challenge's parsed WebAuthn options to showChallenge,
  // which stores them with the token. WebAuthnPrompt restarts its ceremony
  // when they change.
  const webauthnOptions = useMFAChallengeStore((s) => s.webauthnOptions);

  // The modal stays mounted between challenges, so a new one starts clean: its
  // own default method, no error, and no spinner left from a proof that
  // belonged to the challenge before it.
  const prevTokenRef = React.useRef(challengeToken);
  const prevMethodsRef = React.useRef(methods);
  if (challengeToken !== prevTokenRef.current) {
    prevTokenRef.current = challengeToken;
    prevMethodsRef.current = methods;
    if (challengeToken) {
      if (methods.length > 0) setChosenMode(initialMode);
      setError('');
      setLoading(false);
      setWebauthnSpent(false);
      setEmailPhoneVerified(false);
    }
  } else if (methods !== prevMethodsRef.current) {
    // A valid recovery partial keeps its token and WebAuthn ceremony, but the
    // fulfilled method must disappear before the next proof can be entered.
    prevMethodsRef.current = methods;
    setChosenMode(defaultMethod);
    setError('');
    setWebauthnSpent(false);
  }

  const hasMultipleMethods = available.length > 1;

  // #2424: single verification path for both TOTP/backup and WebAuthn proofs.
  // For 'sso_login' it routes terminal proofs through the sso:completeMFA
  // MAIN handler (refresh token never reaches the renderer); every other purpose
  // keeps the existing renderer-side POST to /api/v1/auth/mfa/verify. The
  // completeChallenge `forToken` argument binds the result to this challenge so a
  // late proof cannot settle a superseding challenge (AC-11).
  const submitMfaProof = useCallback(
    async (proof: ChallengeProof): Promise<void> => {
      if (!challengeToken) return;
      // No recorded issuer means no server this token may go to.
      if (!challengeSelection) {
        setError(ORIGIN_CHANGED_ERROR);
        setInputKey((k) => k + 1);
        return;
      }
      // A proof can outlive its challenge (a replacement challenge supersedes
      // it in flight), so its result only touches the challenge it was sent for.
      const isCurrent = () => useMFAChallengeStore.getState().challengeToken === challengeToken;
      const selection = challengeSelection;
      const requireOrigin = () => {
        if (!runtimeServerSelectionIsCurrent(selection)) throw new ChallengeOriginChangedError();
      };
      setLoading(true);
      setError('');
      const timeout = AbortSignal.timeout(MFA_PROOF_TIMEOUT_MS);
      try {
        requireOrigin();
        // `proof` already carries exactly the fields for its method ({method,code}
        // or {method,assertion}), so it spreads directly into the payload/body.
        // Only the intermediate email step is renderer-direct for SSO.
        // The terminal phone step follows the existing main-process session flow.
        if (purpose === 'sso_login' && ssoContext && proof.method !== 'email_phone') {
          const completion = await completeSSOMFA(
            {
              provider: ssoContext.provider,
              mfaChallengeToken: challengeToken,
              credentialOwner: ssoContext.credentialOwner,
              ...proof,
            },
            selection
          );
          // No origin check here. Main has already stored this completion's
          // refresh credential and the server has issued its session, so it
          // must reach useSSOFlow even after a move: that fence, not this one,
          // clears the stored credential and revokes the session when the
          // selection has moved. Dropping it here would leave both alive.
          completeChallenge({ verified: true, ssoCompletion: completion }, challengeToken);
          return;
        }

        const { res, data } = await postChallengeProof(
          selection,
          challengeToken,
          proof,
          purpose === 'recovery' && phoneCapability?.recoverySupported === true,
          timeout
        );
        if (res.ok && proof.method === 'email_phone') {
          continuePairedSignIn(challengeToken, data, setEmailPhoneVerified);
          return;
        }
        if (res.ok && purpose === 'recovery' && isPartialRecoveryResponse(data)) {
          continueRecovery(challengeToken, data, webauthnOptions, phoneCapability, setError);
          return;
        }
        if (res.ok) {
          completeChallenge({ verified: true, payload: data }, challengeToken);
        } else if (isCurrent()) {
          setError(data.error || 'Verification failed');
          setInputKey((k) => k + 1);
        }
      } catch (err) {
        const message = resolveMfaProofError(err, timeout.aborted);
        if (isCurrent()) {
          setError(message);
          setInputKey((k) => k + 1);
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [
      challengeToken,
      challengeSelection,
      completeChallenge,
      phoneCapability,
      purpose,
      ssoContext,
      webauthnOptions,
    ]
  );

  const handleVerify = useCallback(
    (code: string, method: string) => submitMfaProof({ method, code }),
    [submitMfaProof]
  );

  const handleWebAuthnSuccess = useCallback(
    async (credential: Credential) => {
      const pkc = credential as PublicKeyCredential;
      const response = pkc.response as AuthenticatorAssertionResponse;
      // go-webauthn reads unpadded base64url, as Login sends it (#3663 review).
      const assertion = {
        id: pkc.id,
        rawId: bufferToBase64url(pkc.rawId),
        type: pkc.type,
        response: {
          authenticatorData: bufferToBase64url(response.authenticatorData),
          clientDataJSON: bufferToBase64url(response.clientDataJSON),
          signature: bufferToBase64url(response.signature),
          userHandle: response.userHandle ? bufferToBase64url(response.userHandle) : null,
        },
      };
      await submitMfaProof({ method: 'webauthn', assertion });
      // Still this challenge, so the server refused the assertion: a verified
      // one completes the challenge and clears the token.
      if (useMFAChallengeStore.getState().challengeToken === challengeToken) {
        setWebauthnSpent(true);
      }
    },
    [submitMfaProof, challengeToken]
  );

  const handleWebAuthnError = useCallback((errMsg: string) => {
    setError(errMsg);
  }, []);

  const cancelChallenge = useCallback(() => {
    // #2394: only the 'sso_login' purpose holds an SSO reservation.
    // The other purpose, 'suspicious_refresh', runs mid-session where a
    // published credential already makes the release a structural
    // no-op — the gate states that rather than relying on it.
    // Fire-and-forget: clearChallenge must not wait on an IPC round
    // trip, and the helper never throws.
    if (purpose === 'sso_login') void abandonSSOReservation();
    clearChallenge();
  }, [purpose, clearChallenge]);

  // The challenge can fire while any other overlay is open — including the
  // Settings dialog, which showModal() puts in the browser top layer, where no
  // z-index can reach above it. A request is waiting on this challenge, so it
  // must be the one reachable surface: open it with showModal() too (the last
  // modal dialog shown is topmost and blocks the rest), and register it as the
  // topmost ModalContext entry (el null: the top layer ignores z-index).
  const dialogRef = useRef<HTMLDialogElement>(null);
  const invokerRef = useRef<HTMLElement | null>(null);
  const stackId = useId();
  const { register, unregister } = useModalStack();
  // Keyed on the token, not on "is open": a replacement challenge must be shown
  // even when Escape closed the dialog while the previous proof was in flight,
  // and a token that turns empty unmounts the dialog, so this must clean up.
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    // Capture the focused element before register() inerts the background.
    // ??= keeps the first one across a replacement and StrictMode's replay.
    invokerRef.current ??= document.activeElement as HTMLElement | null;
    // The control the user was last in. Read at retake time, activeElement
    // already points into the burying dialog, whose showModal() focused it.
    let lastFocused: HTMLElement | null = null;
    const trackFocus = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement) lastFocused = e.target;
    };
    dlg.addEventListener('focusin', trackFocus);
    if (!dlg.open) dlg.showModal();
    register(stackId, TOP_LAYER_DEPTH, null);

    // The top layer is last-showModal()-wins, so a dialog shown after the
    // challenge (Settings from a shortcut, a network-driven attestation
    // failure) buries it again. close() + showModal() takes the top back. Only
    // the challenge does this: two dialogs doing it would trade places forever.
    // A non-modal show() does not enter the top layer, so it buries nothing.
    const observer = new MutationObserver((records) => {
      const buried = records.some(
        (r) =>
          r.target !== dlg && r.target instanceof HTMLDialogElement && r.target.matches(':modal')
      );
      if (buried && dlg.open) {
        // showModal() refocuses the first control; keep the user where they
        // were typing.
        const restore = lastFocused;
        dlg.close();
        dlg.showModal();
        if (restore && dlg.contains(restore)) restore.focus();
      }
    });
    observer.observe(document.body, { subtree: true, attributeFilter: ['open'] });

    return () => {
      observer.disconnect();
      dlg.removeEventListener('focusin', trackFocus);
      unregister(stackId);
      // Disconnected means the challenge really closed (StrictMode's replay
      // keeps the dialog mounted). unregister() has already lifted the inert
      // background, so focus can return to the element the user was on.
      if (!dlg.isConnected) {
        invokerRef.current?.focus?.();
        invokerRef.current = null;
      }
    };
  }, [challengeToken, stackId, register, unregister]);

  // A proof in flight disables the code inputs, and Chromium drops focus to
  // <body>. When the proof fails, put focus back on an input: otherwise the
  // next digits typed are lost, and Escape and Tab come from outside the
  // dialog, where page-wide listeners behind it can take them.
  const wasLoadingRef = useRef(false);
  useEffect(() => {
    const dlg = dialogRef.current;
    if (wasLoadingRef.current && !loading && dlg?.open && !dlg.contains(document.activeElement)) {
      dlg.querySelector<HTMLElement>('input:not([disabled])')?.focus();
    }
    wasLoadingRef.current = loading;
  }, [loading]);

  // Renderer-direct for every purpose, sso_login included: the route takes
  // only the challenge token. Like a proof, it goes to the server the
  // challenge was raised under, and only while that is still the selection.
  // The hook reads a null selection as no challenge open, so a challenge with
  // no issuer is refused here.
  const panel = getVerificationPanel(
    mode,
    emailPhoneVerified,
    unavailable,
    'Choose how to receive your phone verification code',
    'Step 2 of 2: choose how to receive your phone verification code'
  );
  const sendEmailCode = useSignInEmailCode({
    challengeToken,
    serverSelection: challengeSelection,
    mode: panel.emailMode,
    methods,
    originChangedError: ORIGIN_CHANGED_ERROR,
    isCurrent: isLiveChallenge,
  });
  const emailCode = emailCodeForIssuer(challengeToken, challengeSelection, methods, sendEmailCode);

  // Early return AFTER all hooks
  if (!challengeToken) return null;

  const handleMethodSelect = (method: MFAMethodCategory) => {
    setChosenMode(method);
    setError('');
  };

  // No portal: #root goes inert while a ui/Modal is open, but a showModal()
  // dialog escapes an inert ancestor (measured, Chromium 152).
  return (
    <dialog
      ref={dialogRef}
      className="mfa-challenge-dialog"
      aria-labelledby={`${stackId}-title`}
      aria-describedby={`${stackId}-desc`}
      onCancel={(e) => {
        // Escape = Cancel, except while a proof is in flight (the Cancel button
        // is disabled then too).
        e.preventDefault();
        if (!loading) cancelChallenge();
      }}
      onClose={(e) => {
        // The close event is queued. If the dialog is open again by the time
        // it runs (the top-layer retake above, or a replacement challenge),
        // it belonged to an earlier close.
        const dlg = e.currentTarget;
        if (dlg.open || !useMFAChallengeStore.getState().challengeToken) return;
        // Escape's `cancel` is cancelable only while the page has user
        // activation (measured both ways, Chromium 152), so preventDefault
        // above cannot always keep the dialog open. A proof in flight settles
        // the challenge itself, as the disabled Cancel button promises, so
        // re-show the dialog for it. Otherwise a closed dialog with a live
        // challenge is the original deadlock, so treat it as Cancel.
        if (loading && dlg.isConnected) {
          dlg.showModal();
          return;
        }
        cancelChallenge();
      }}
    >
      <div className="mfa-modal">
        <h3 id={`${stackId}-title`}>Verify Your Identity</h3>
        <p id={`${stackId}-desc`} className="mfa-modal-desc">
          {panel.subtitle}
        </p>

        {purpose === 'sso_login' && ssoContext?.existingAccountFallback && (
          <output className="mfa-modal-desc">
            You already have an account here. Signing you in instead.
          </output>
        )}

        {unavailable && (
          <p className="totp-error" role="alert">
            No available verification method. Cancel and start again.
          </p>
        )}
        {!unavailable && mode === 'method-select' && (
          <MFAMethodPicker
            methods={methods}
            excludeMethods={recoveryOnlyMethods}
            phoneEligible={phoneEligible}
            currentMethod={defaultMethod}
            onSelect={handleMethodSelect}
            onCancel={
              mixed
                ? undefined
                : () => {
                    setChosenMode(defaultMethod);
                    setError('');
                  }
            }
          />
        )}

        {mode === 'totp' && (
          <TOTPInput
            key={inputKey}
            onSubmit={(code) => handleVerify(code, 'totp')}
            disabled={loading}
            error={error}
          />
        )}

        {mode === 'backup' && (
          <BackupCodeInput
            key={inputKey}
            onSubmit={(code) => handleVerify(code, 'backup_code')}
            disabled={loading}
            error={error}
          />
        )}

        {mode === 'webauthn' && (
          <WebAuthnPanel
            options={webauthnOptions}
            spent={webauthnSpent}
            error={error}
            onSuccess={handleWebAuthnSuccess}
            onError={handleWebAuthnError}
            onCancel={() => {
              setChosenMode('method-select');
              setError('');
            }}
          />
        )}

        {mode === 'email-sms' && (
          <>
            <TOTPInput
              key={inputKey}
              onSubmit={(code) => handleVerify(code, methods.includes('email') ? 'email' : 'sms')}
              disabled={loading}
              error={error}
            />
            <SendNewCodeButton emailCode={emailCode} disabled={loading} />
          </>
        )}

        {panel.showPairedEmail && (
          <>
            <TOTPInput
              key={inputKey}
              onSubmit={(code) => handleVerify(code, 'email_phone')}
              disabled={loading}
              error={error}
            />
            <SendNewCodeButton emailCode={emailCode} disabled={loading} />
          </>
        )}

        {phoneOffer && challengeSelection && phoneEligible && (
          <PhoneChallenge
            token={challengeToken}
            offer={phoneOffer}
            selection={challengeSelection}
            onSubmit={(code) => handleVerify(code, 'sms')}
            disabled={loading}
            error={error}
            active={panel.phoneActive}
          />
        )}

        {mode !== 'method-select' && hasMultipleMethods && (
          <button
            type="button"
            className="mfa-choose-another"
            onClick={() => {
              setChosenMode('method-select');
              setError('');
            }}
            disabled={loading}
          >
            Choose another form of verification
          </button>
        )}

        <button
          type="button"
          className="btn btn-secondary mfa-modal-cancel"
          onClick={cancelChallenge}
          disabled={loading}
        >
          Cancel
        </button>
      </div>
    </dialog>
  );
};

export default MFAChallengeModal;

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import Modal from '../ui/Modal';
import ErrorBanner from '../Settings/ErrorBanner';
import { STEP_UP_RETRY_TEXT, stepUpBanner } from '../Settings/mfaStepUp';
import StepUpCredentials, { stepUpActivation } from './StepUpCredentials';
import type { PasswordStepUpPurpose, StepUpPurpose } from './stepUpPurpose';
import {
  FACTOR_ONLY_LEG,
  LEG_ONLY_WITHOUT_MFA,
  useStepUpFactor,
  type StepUpFactorRefusal,
  type StepUpPhase,
  type StepUpSubmit,
  type StepUpSubmitOutcome,
} from '../../hooks/auth/useStepUpFactor';
import {
  apiRequestContextIsCurrent,
  isAbortError,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import {
  adaptDangerousActionRefusal,
  adaptOwnRuleActionRefusal,
} from '../../services/system/stepUpRouteAdapters';
import {
  mintPasswordStepUpToken,
  passwordStepUpRefusalMessage,
} from '../../services/system/stepUpToken';
// ErrorBanner's rule lives there; Settings is lazy, and this dialog also opens from chat.
import '../Settings/MFA.css';
import './DangerousActionStepUpDialog.css';

/**
 * What the host's request came to. `refused` is any non-2xx, with its parsed
 * body (null when it did not parse). `aborted` is apiFetch's pre-dispatch
 * fence: nothing was sent.
 */
export type DangerousActionSendResult =
  | { kind: 'ok' }
  | { kind: 'refused'; status: number; body: unknown }
  | { kind: 'transport' }
  | { kind: 'aborted' };

export interface DangerousActionStepUpDialogProps {
  isOpen: boolean;
  /** The gated route's purpose: a security-key token is accepted only there. */
  purpose: StepUpPurpose;
  /**
   * The refusal of the code-less first send that opened the dialog, read once
   * when it opens (G2). Omitted, the dialog is proactive.
   */
  seed?: StepUpFactorRefusal | null;
  /** The sentence that names the action. It also describes the dialog. */
  intro: string;
  /** The primary's label, named for the action ("Delete Channel"). */
  primaryLabel: string;
  /** The primary's label while the request is out ("Deleting…"). */
  busyLabel: string;
  /**
   * Re-sends the request the host froze at its first send, plus `mfa_code`
   * when a factor was proven, admitted against `context`. Never re-reads the
   * host's form. Optional when `sendStepUp` is supplied.
   */
  send?: (
    mfaCode: string | undefined,
    context: ApiRequestContext
  ) => Promise<DangerousActionSendResult>;
  /**
   * Alternative sender for own-rule routes that accept either `mfa_code` or a
   * single-use password `step_up_token` minted before calling the target route.
   */
  sendStepUp?: (
    step: { mfaCode?: string; stepUpToken?: string },
    context: ApiRequestContext
  ) => Promise<DangerousActionSendResult>;
  /**
   * Enables the password leg when the account has no inline MFA method, minting
   * a single-use token bound to `purpose` and interpreting refusals with
   * `adaptOwnRuleActionRefusal`. Defaults to `false` (D1 factor-only gates).
   */
  allowPasswordMint?: boolean;
  /**
   * The account and server the host's first send went out as (C82). Given, the
   * re-send and "Set up verification" work against it and nothing later: a
   * refusal that asked one account for a code never re-sends its request as
   * another. Omitted (a proactive dialog), the dialog's own opening capture.
   */
  capture?: ApiRequestContext;
  /** The host's sentence for a refusal the dangerous-action adapter does not own. */
  describeFailure: (status: number, body: unknown) => string;
  /** The stage's sentence for an expired session or an account or server change. */
  sessionMessage?: string;
  /** The action succeeded for the account and server that are still current. */
  onSuccess: () => void;
  /** Cancel, Escape, the close button, and "Set up verification" all land here. */
  onClose: () => void;
  /**
   * Opens verification setup. Given, the enrolment state offers it. The dialog
   * does not close first: the host calls `openVerificationSetup` with its own
   * close as `closeHost`, which runs only after any discard guard has passed
   * (D-4), so a declined discard leaves this dialog as it was.
   */
  onSetUpVerification?: () => void;
  /**
   * Where focus goes on close when `ui/Modal` could not return it to whatever
   * opened the dialog (a swapped confirmation, a closed menu): the channel
   * list, the server rail, the role list. Never `<body>`.
   */
  focusFallback: () => HTMLElement | null;
}

/** Constant: `ui/Modal` binds the title to `aria-labelledby`. */
const TITLE = "Confirm it's you";
// `stepUpBanner`'s words, so a spent budget and a lost connection read the same
// on every step-up surface.
const RATE_LIMITED_TEXT = stepUpBanner({ kind: 'rateLimited' }) ?? '';
const NETWORK_TEXT = stepUpBanner({ kind: 'networkError' }) ?? '';

/** The `none` leg shows no password field; the stage still takes the props. */
const NO_PASSWORD = '';
function ignorePassword(): void {
  // Nothing to hold: the stage never renders a password field on this leg.
}

/** What one send came to: the hook's outcome, and the banner beside it ('' for none). */
interface Answer {
  outcome: StepUpSubmitOutcome;
  banner: string;
}

/**
 * The banner for a refusal the hook applies. A field refusal and the
 * enrolment state are the stage's; so is a dead session, which the stage's
 * terminal state words with `sessionMessage` (a banner would say it twice).
 */
function refusalBanner(refusal: StepUpFactorRefusal): string {
  switch (refusal.kind) {
    case 'rateLimited':
      return RATE_LIMITED_TEXT;
    case 'unavailable':
      return STEP_UP_RETRY_TEXT;
    default:
      return '';
  }
}

function answerFor(
  result: DangerousActionSendResult,
  describeFailure: DangerousActionStepUpDialogProps['describeFailure'],
  allowPasswordMint: boolean
): Answer {
  switch (result.kind) {
    case 'ok':
      return { outcome: { kind: 'success' }, banner: '' };
    case 'refused': {
      const refusal = allowPasswordMint
        ? adaptOwnRuleActionRefusal(result.status, result.body)
        : adaptDangerousActionRefusal(result.status, result.body);
      // Not a step-up answer: the host's own words, and the code may be spent.
      if (refusal === null) {
        return {
          outcome: { kind: 'answered' },
          banner: describeFailure(result.status, result.body),
        };
      }
      return { outcome: { kind: 'refusal', refusal }, banner: refusalBanner(refusal) };
    }
    case 'transport':
      return { outcome: { kind: 'transport' }, banner: NETWORK_TEXT };
    // Nothing was sent. Shown only while the context is current (the stale
    // case ends the stage), so the click never visibly does nothing.
    case 'aborted':
      return { outcome: { kind: 'aborted' }, banner: STEP_UP_RETRY_TEXT };
  }
}

/** `send`, with a throw read as the hook reads one: an abort sent nothing, anything else may have. */
async function sendOnce(
  send: DangerousActionStepUpDialogProps['send'],
  sendStepUp: DangerousActionStepUpDialogProps['sendStepUp'],
  step: { mfaCode?: string; stepUpToken?: string },
  context: ApiRequestContext
): Promise<DangerousActionSendResult> {
  try {
    if (sendStepUp) return await sendStepUp(step, context);
    if (!send) return { kind: 'aborted' };
    return await send(step.mfaCode, context);
  } catch (err) {
    return isAbortError(err) ? { kind: 'aborted' } : { kind: 'transport' };
  }
}

async function resolveOwnRuleStep(
  mfa: string | undefined,
  password: string,
  purpose: StepUpPurpose,
  context: ApiRequestContext
): Promise<{ step: { mfaCode?: string; stepUpToken?: string } } | { answer: Answer }> {
  if (mfa !== undefined) return { step: { mfaCode: mfa } };
  const minted = await mintPasswordStepUpToken(password, purpose as PasswordStepUpPurpose, context);
  if (minted.kind === 'minted') return { step: { stepUpToken: minted.token } };
  if (minted.unsent)
    return { answer: { outcome: { kind: 'aborted' }, banner: STEP_UP_RETRY_TEXT } };
  if (minted.reason === 'invalidPassword') {
    return {
      answer: { outcome: { kind: 'refusal', refusal: { kind: 'invalidPassword' } }, banner: '' },
    };
  }
  if (minted.reason === 'mfaRequired') {
    return {
      answer: {
        outcome: {
          kind: 'refusal',
          refusal: { kind: 'mfaRequired', methods: minted.methods ?? [] },
        },
        banner: '',
      },
    };
  }
  return {
    answer: {
      outcome: { kind: 'answered' },
      banner: passwordStepUpRefusalMessage(minted),
    },
  };
}

function primaryText(phase: StepUpPhase, primaryLabel: string, busyLabel: string): string {
  switch (phase) {
    case 'idle':
      return primaryLabel;
    case 'ceremony':
      return 'Waiting…';
    case 'submitting':
      return busyLabel;
  }
}

/**
 * A banner and the answer that set it: a repeat of the same words is still a
 * new answer. `locks` is a rate limit: no retry can pass until the budget
 * resets, so the primary stays down until the dialog is reopened (D-8,
 * `isStepUpLocked`'s rule) and focus goes to Cancel instead.
 */
interface Banner {
  text: string;
  id: number;
  locks: boolean;
}

type StageProps = Omit<DangerousActionStepUpDialogProps, 'isOpen' | 'focusFallback'>;

/**
 * The open dialog. Mounted only while open, so the factor instance, the code
 * and the banner die with each close.
 */
const Stage: React.FC<StageProps> = ({
  purpose,
  seed = null,
  intro,
  primaryLabel,
  busyLabel,
  send,
  sendStepUp,
  allowPasswordMint = false,
  capture,
  describeFailure,
  sessionMessage,
  onSuccess,
  onClose,
  onSetUpVerification,
}) => {
  const introId = useId();
  const primaryRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const bannerSeqRef = useRef(0);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [password, setPassword] = useState('');

  // D1 gates are factor-only (`FACTOR_ONLY_LEG`). Own-rule routes opt in to
  // `allowPasswordMint` so accounts without inline MFA can mint a single-use
  // password step-up token.
  const factor = useStepUpFactor({
    enabled: true,
    purpose,
    passwordLeg: allowPasswordMint ? LEG_ONLY_WITHOUT_MFA : FACTOR_ONLY_LEG,
    readFailure: 'passwordOnly',
    allowBackup: true,
    seed,
  });
  const submitting = factor.phase === 'submitting';
  // Once locked, the dialog stays locked: a later banner never lifts it.
  const [locked, setLocked] = useState(false);

  // After a banner the retry is one click away, so focus goes to the primary;
  // after a rate limit there is no retry, so it goes to Cancel (D-8). A dead
  // session sets no banner: the stage's terminal state places its own focus.
  useLayoutEffect(() => {
    if (banner === null) return;
    (banner.locks ? cancelRef : primaryRef).current?.focus();
  }, [banner]);

  // Cancel goes natively disabled while the request is out, and a security
  // key's ceremony leaves it reachable until then. Focus on it would drop to
  // <body>, so it moves to the primary, which `aria-disabled` keeps focusable.
  useLayoutEffect(() => {
    if (submitting && document.activeElement === cancelRef.current) primaryRef.current?.focus();
  }, [submitting]);

  const submit: StepUpSubmit = async (mfa, context) => {
    let answer: Answer;
    if (allowPasswordMint) {
      const resolved = await resolveOwnRuleStep(mfa, password, purpose, context);
      if ('answer' in resolved) {
        answer = resolved.answer;
      } else {
        answer = answerFor(
          await sendOnce(send, sendStepUp, resolved.step, context),
          describeFailure,
          true
        );
      }
      if (answer.outcome.kind !== 'aborted') setPassword('');
    } else {
      answer = answerFor(
        await sendOnce(send, sendStepUp, { mfaCode: mfa }, context),
        describeFailure,
        false
      );
    }
    const { outcome, banner: text } = answer;
    // An answer for an account or server that is no longer current belongs to
    // the old one: the hook ends the stage, and nothing here shows or acts on it.
    if (!apiRequestContextIsCurrent(context)) return outcome;
    bannerSeqRef.current += 1;
    const locks = outcome.kind === 'refusal' && outcome.refusal.kind === 'rateLimited';
    if (locks) setLocked(true);
    setBanner(text === '' ? null : { text, id: bannerSeqRef.current, locks });
    if (outcome.kind === 'success') onSuccess();
    return outcome;
  };
  const activePassword = allowPasswordMint ? password : NO_PASSWORD;
  const activation = stepUpActivation(factor, activePassword, submit, { capture });
  const ariaDisabled = locked || activation.ariaDisabled;
  const activate = () => {
    if (locked) return;
    // A banner speaks for the attempt that set it; a new attempt that ends
    // without reaching `submit` (a cancelled key) must not leave it standing.
    setBanner(null);
    activation.activate();
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={TITLE}
      width="small"
      dismissable={!submitting}
      describedById={introId}
    >
      <div className="dangerous-step-up">
        <p id={introId} className="dangerous-step-up__intro">
          {intro}
        </p>
        <StepUpCredentials
          factor={factor}
          password={activePassword}
          onPasswordChange={allowPasswordMint ? setPassword : ignorePassword}
          primaryRef={primaryRef}
          sessionMessage={sessionMessage}
          focusOnReady
          onSetUpVerification={onSetUpVerification}
          capture={capture}
        />
        {/* Keyed by answer, so a repeated sentence is announced again. */}
        {banner !== null && <ErrorBanner key={banner.id} error={banner.text} />}
        <div className="dangerous-step-up__actions">
          <button
            ref={cancelRef}
            type="button"
            className="dangerous-step-up__cancel"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </button>
          {/* aria-disabled, never native `disabled`: the guarded click names what
              is missing, and a natively disabled button would drop focus to <body>. */}
          <button
            ref={primaryRef}
            type="button"
            className="dangerous-step-up__confirm"
            aria-disabled={ariaDisabled || undefined}
            onClick={activate}
          >
            {primaryText(factor.phase, primaryLabel, busyLabel)}
          </button>
        </div>
      </div>
    </Modal>
  );
};

/**
 * The step-up for a dangerous action on an MFA-enforcing server, and for
 * turning that enforcement off (#3456 §3.3): one wrapper over the shared
 * `StepUpCredentials` stage for every gated host.
 *
 * The host owns the request. It freezes what it sent first and re-sends
 * exactly that through `send`; this dialog owns the factor, reads each refusal
 * through `adaptDangerousActionRefusal`, and words what is not about a field.
 * The code lives only in the factor hook, is never stored and never logged.
 */
const DangerousActionStepUpDialog: React.FC<DangerousActionStepUpDialogProps> = ({
  isOpen,
  focusFallback,
  ...stage
}) => {
  // On close, `ui/Modal`'s cleanup has already tried to return focus to what
  // opened the dialog; this setup runs after it in the same commit. When that
  // element has left the document, focus is on <body>, and the host's
  // fallback takes it instead.
  const wasOpenRef = useRef(isOpen);
  useEffect(() => {
    const closed = wasOpenRef.current && !isOpen;
    wasOpenRef.current = isOpen;
    if (!closed) return;
    const active = document.activeElement;
    if (active === null || active === document.body) focusFallback()?.focus();
  }, [isOpen, focusFallback]);

  return isOpen ? <Stage {...stage} /> : null;
};

export default DangerousActionStepUpDialog;

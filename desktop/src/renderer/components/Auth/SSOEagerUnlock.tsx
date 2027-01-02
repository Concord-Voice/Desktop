/**
 * SSOEagerUnlock — first-device passphrase prompt for SSO sign-in (#270, Task 19).
 *
 * Reached after a successful SSO `logged_in` callback when this device has no
 * cached unwrap key for the user's E2EE private key. SSO authenticates the
 * IdP identity but cannot itself derive the wrap-key (only the user's
 * passphrase can), so we block app entry until the user proves possession of
 * the passphrase by unwrapping the private key locally.
 *
 * A legacy account (ADR-0051) is upgraded first: the user also types the account's
 * sign-in name, and the upgrade ends the session, so the provider sign-in runs again.
 *
 * On success: `unlockCredential` derives the split credential. The service
 * unwraps the private key, and persists session keys in safeStorage through
 * the owner-scoped IPC bridge — the same credential-ownership boundary used
 * by the SSO callback. The `onUnlock` callback signals the parent (Task 21
 * AuthFlow wiring) to transition the user into the app.
 *
 * On 3 wrong attempts: surfaces a Social Recovery offer. Once the lock-out
 * branch renders, it stays rendered for this mount — the user can either
 * accept Social Recovery (parent resets the session via `onSocialRecovery`) or reload
 * the app to retry. We do NOT reset the counter mid-session even after Social
 * Recovery is shown; reverting back to the prompt would defeat the rate-limit.
 *
 * Privacy: the passphrase never leaves this component except into those two.
 * Errors are caught generically — we never log the passphrase, key material,
 * or the underlying decrypt error (which can sometimes carry a chunk of
 * ciphertext in the cause chain). The user-facing copy is fixed:
 * "Incorrect passphrase".
 */

import React, { useState } from 'react';
import {
  apiFetch,
  safeJson,
  revokeAbortedSession,
  captureAuthSession,
} from '../../services/system/apiClient';
import { errorMessage } from '../../utils/runtime/redactError';
import {
  SIGN_IN_AGAIN,
  rememberAccount,
  unlockCredential,
  upgradeSignedInAccount,
  type SignedInUpgrade,
} from '../../services/auth/credentialSession';
import { signInName } from '../../services/auth/credentialSettings';
import { e2eeService, type E2EEInitializationReceipt } from '../../services/e2ee/e2eeService';
import { E2EEInitTeardownError } from '../../services/e2ee/e2eeErrors';
import {
  captureRuntimeServerSelection,
  runtimeServerSelectionIsCurrent,
} from '../../services/system/runtimeServerBase';
import {
  captureApiRequestContext,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import {
  adaptDangerousActionRefusal,
  serverErrorText,
} from '../../services/system/stepUpRouteAdapters';
import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';
import { useAuthStore } from '../../stores/auth/authStore';
import { useE2EEStore } from '../../stores/auth/e2eeStore';
import { useUserStore, type UserProfile } from '../../stores/auth/userStore';
import { useRegistrationPolicy, type EmailPolicy } from '../../stores/ui/clientConfigStore';
import { persistE2EESessionKeys } from '../../utils/crypto/persistE2EESessionKeys';
import type { CredentialOwner } from '../../../main/ipcContract';
import DangerousActionStepUpDialog from './DangerousActionStepUpDialog';
import LoadingSpinner from './LoadingSpinner';
import './SSOEagerUnlock.css';

interface Props {
  onUnlock: () => void;
  onSocialRecovery: () => void;
}

interface KeysResponse {
  e2ee_keys: {
    wrapped_private_key: string;
  };
}

const MAX_ATTEMPTS = 3;
const SIGN_IN_AGAIN_ID = 'sso-unlock-sign-in-again';

/** A second factor that the upgrade asked for, and the session that asked. */
interface UpgradeStepUp {
  readonly seed: StepUpFactorRefusal;
  readonly context: ApiRequestContext;
}

const NO_PROFILE = 'Could not load your account. Please try again.';
const UPGRADED = 'Your account was updated. Sign in again to finish.';

const codeOf = (body: unknown): unknown => (body as { code?: unknown } | null)?.code;

function describeUpgradeRefusal(status: number, body: unknown): string {
  if (status === 429) return 'Too many attempts. Try again in a few minutes.';
  return serverErrorText(body) ?? 'Could not update your account. Please try again.';
}

/**
 * Whether a 403 is the fresh-sign-in refusal. Other 403s (a suspended account,
 * an attestation refusal) must not send the user round a sign-in that cannot
 * help them.
 */
async function isRecentAuthRequired(res: Response): Promise<boolean> {
  try {
    const body: unknown = await res.json();
    return (
      typeof body === 'object' &&
      body !== null &&
      (body as { code?: unknown }).code === 'recent_auth_required'
    );
  } catch {
    return false;
  }
}

/**
 * Wipe main-process/disk credentials that a pending persist IPC re-wrote
 * AFTER a teardown wiped them — but ONLY for a nuclear-class (!rememberMe)
 * teardown and only when no successor session owns the store: a rememberMe
 * (graceful) teardown deliberately PRESERVES disk credentials so the session
 * can restore next launch (#1768), and this account's re-persisted keys are
 * part of that restorable state — wiping would delete the preserved refresh
 * token with them (Codex P1, PR #2337). File-private so handleSubmit stays
 * under the S3776 cognitive-complexity ceiling.
 */
async function clearCredentialsIfOwner(credentialOwner: CredentialOwner | null): Promise<void> {
  if (credentialOwner === null) return;
  try {
    await globalThis.electron?.clearTokensIfOwner?.(credentialOwner);
  } catch {
    // Explicit server revocation is the cleanup backstop.
  }
}

async function wipeRepersistedCredentialsForNuclearTeardown(
  credentialOwner: CredentialOwner | null
): Promise<void> {
  const live = useAuthStore.getState();
  if (live.rememberMe) return;

  // SSO callbacks persist refresh credentials in the main process before this
  // gate mounts. Keep cleanup in that same ownership domain so a stale unlock
  // cannot erase a successor login that completed at an await boundary.
  await clearCredentialsIfOwner(credentialOwner);
}

/** User-facing outcome of a non-2xx `/users/me/keys` response. */
async function describeKeysFetchFailure(
  res: Response
): Promise<{ message: string; reauthRequired: boolean }> {
  if (res.status === 401) {
    return { message: 'Your session expired. Please sign in again.', reauthRequired: false };
  }
  // The server releases the wrapped key only to a fresh sign-in; a token
  // renewed by refresh gets recent_auth_required.
  if (res.status === 403 && (await isRecentAuthRequired(res))) {
    return {
      message: 'For your security, please sign in again to unlock your messages.',
      reauthRequired: true,
    };
  }
  return { message: "Couldn't load your encrypted keys. Please try again.", reauthRequired: false };
}

const readKeys = (res: Response): Promise<KeysResponse> =>
  safeJson<KeysResponse>(res).catch(() => {
    throw new Error("Couldn't read the server's response. Please try again.");
  });

/** The profile request at the app start can have failed, and nothing else repeats it here. */
async function loadProfile(): Promise<UserProfile | null> {
  if (!useUserStore.getState().user) await useUserStore.getState().fetchUser();
  return useUserStore.getState().user;
}

/** The name that the server checks a proof over. Without email addresses it is the username. */
const nameOf = (profile: UserProfile, emailPolicy: EmailPolicy): string =>
  (emailPolicy !== 'disabled' && profile.email) || profile.username;

function rememberUnlocked(
  names: readonly (string | undefined)[],
  receipt: E2EEInitializationReceipt | null,
  selection: ReturnType<typeof captureRuntimeServerSelection>
): void {
  if (receipt && names.some(Boolean)) void rememberAccount(names, receipt.sessionKeys, selection);
}

const SSOEagerUnlock: React.FC<Props> = ({ onUnlock, onSocialRecovery }) => {
  const [passphrase, setPassphrase] = useState('');
  const [attemptCount, setAttemptCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // A restored session renews its token by refresh, so it can never read the
  // wrapped key; only signing out and back in mints a token that can.
  const [reauthRequired, setReauthRequired] = useState(false);
  const ssoCredentialOwner = useE2EEStore((state) => state.ssoCredentialOwner);
  const ssoExistingAccountFallback = useE2EEStore((state) => state.ssoExistingAccountFallback);
  // Set once the server says that the account is a legacy one.
  const [mustUpgrade, setMustUpgrade] = useState(false);
  const [upgraded, setUpgraded] = useState(false);
  const [accountName, setAccountName] = useState('');
  const [upgradeStepUp, setUpgradeStepUp] = useState<UpgradeStepUp | null>(null);
  const { emailPolicy } = useRegistrationPolicy();
  const user = useUserStore((state) => state.user);

  const wrongPassphrase = () => {
    setAttemptCount((n) => n + 1);
    setError('Incorrect passphrase');
    setPassphrase('');
  };

  const sendUpgrade = async (
    mfaCode: string | undefined,
    context: ApiRequestContext
  ): Promise<SignedInUpgrade> => {
    const profile = await loadProfile();
    if (!profile) return { kind: 'refused', status: 0, body: { error: NO_PROFILE } };
    const answer = await upgradeSignedInAccount(
      accountName,
      { userId: profile.id, name: signInName(nameOf(profile, emailPolicy), emailPolicy) },
      passphrase,
      mfaCode,
      context
    );
    if (answer.kind === 'refused' && codeOf(answer.body) === SIGN_IN_AGAIN) {
      setUpgradeStepUp(null);
      setError(describeUpgradeRefusal(answer.status, answer.body));
      setReauthRequired(true);
    }
    return answer;
  };

  const finishUpgrade = () => {
    setUpgradeStepUp(null);
    setPassphrase('');
    setUpgraded(true);
    setReauthRequired(true);
  };

  const upgrade = async (): Promise<void> => {
    if (!mustUpgrade) {
      setMustUpgrade(true);
      return;
    }
    const context = captureApiRequestContext();
    try {
      const answer = await sendUpgrade(undefined, context);
      if (answer.kind === 'ok') {
        finishUpgrade();
        return;
      }
      const { status, body } = answer;
      const seed = adaptDangerousActionRefusal(status, body);
      if (seed?.kind === 'mfaRequired' || seed?.kind === 'enrollmentRequired') {
        setUpgradeStepUp({ seed, context });
      } else if (codeOf(body) === 'invalid_current_password') {
        wrongPassphrase();
      } else {
        setError(describeUpgradeRefusal(status, body));
      }
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    }
  };

  /** The answer with the wrapped key, or null after it showed why there is none. */
  const fetchKeys = async (): Promise<Response | null> => {
    if (!(await loadProfile())) {
      setError(NO_PROFILE);
      return null;
    }
    let res: Response;
    try {
      res = await apiFetch('/api/v1/users/me/keys');
    } catch {
      // Network failure — not a passphrase problem, do NOT increment counter.
      setError("Couldn't reach the server. Check your connection and try again.");
      return null;
    }
    if (res.ok) return res;
    const failure = await describeKeysFetchFailure(res);
    setError(failure.message);
    if (failure.reauthRequired) setReauthRequired(true);
    return null;
  };

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (submitting || reauthRequired || passphrase.length === 0) {
      return;
    }
    setSubmitting(true);
    setError(null);
    // One-shot ownership token installed by useSSOFlow alongside the auth
    // lifecycle. Capture it for this attempt so a later SSO flow cannot make
    // this continuation persist or clear credentials under the new owner.
    const credentialOwner = ssoCredentialOwner;
    const requestSelection = captureRuntimeServerSelection();

    // Teardown epoch for the whole unlock attempt (keys fetch + Argon2id):
    // a 401 -> nuclearReset landing anywhere in this span makes initialize()
    // reject with E2EEInitTeardownError instead of committing keys for a
    // dead session (PR #2337 P1-B analogue for the SSO unlock surface).
    const teardownEpoch = e2eeService.captureTeardownEpoch();
    // Bind the abort-revoke to the session this unlock belongs to (set by the
    // SSO callback before this gate mounted), so a concurrent newer login is
    // not revoked by mistake (Codex P1, #2337). `let`, not `const`: the keys
    // fetch below can transparently refresh a 401, rotating the token (and
    // installing a session ID the SSO bootstrap never had) — the snapshot is
    // re-captured after that refresh-capable call so the ownership gate and a
    // later revoke track the CURRENT identity, not the stale bearer.
    let abortedSession = captureAuthSession();
    const requestAuthGeneration = abortedSession.authGeneration;
    const requestIsCurrent = () =>
      requestAuthGeneration !== undefined &&
      useAuthStore.getState().authGeneration === requestAuthGeneration &&
      runtimeServerSelectionIsCurrent(requestSelection);
    let flowInitializationReceipt: E2EEInitializationReceipt | null = null;

    // Step-isolated error handling so we can distinguish six failure sources
    // and only count true "incorrect passphrase" against the lockout counter.
    // Previously every failure (network blip, JSON parse, IPC failure) bumped
    // the attempt counter and rendered "Incorrect passphrase", which would
    // lock a user out of their own account on a transient connectivity issue.
    //
    // Steps:
    //   1. fetch /users/me/keys (network → 401 → server)
    //   2. parse JSON, check the server and derive the keys, or upgrade a legacy account
    //   3. e2eeService.initializeFromDerivedKeys (passphrase decrypt — the ONLY counter-eligible step)
    //   4. (optional) storeE2EEKeys via IPC — failure should not block this session

    const res = await fetchKeys();
    if (!res) {
      setSubmitting(false);
      return;
    }

    // A server that this device refuses is not a wrong passphrase either.
    let data: KeysResponse;
    let credential: Awaited<ReturnType<typeof unlockCredential>>;
    const user = useUserStore.getState().user;
    const names = [user?.id, user?.email, user?.username];
    try {
      data = await readKeys(res);
      credential = await unlockCredential(data, passphrase, names, requestSelection);
    } catch (err) {
      setError(errorMessage(err));
      setSubmitting(false);
      return;
    }
    if (credential === null) {
      await upgrade();
      setSubmitting(false);
      return;
    }

    // Re-capture after the refresh-capable keys fetch (Codex P1, #2337): a
    // 401 that apiFetch recovered installed a rotated token + session ID for
    // the SAME session. Without this, the ownership gate below would reject
    // the valid refreshed session, and an abort would revoke the stale bearer.
    // Adopt the post-fetch identity ONLY when it is live: a token-only
    // teardown landing during the fetch/parse leaves an EMPTY store, and
    // adopting {null, null} would make the ownership gate vacuously pass
    // (null === null) and admit a dead session — keeping the pre-fetch owner
    // makes the gate fail closed instead (Codex P1, #2337).
    const postFetchSession = captureAuthSession();
    if (
      postFetchSession.accessToken !== null &&
      postFetchSession.authGeneration === requestAuthGeneration &&
      runtimeServerSelectionIsCurrent(requestSelection)
    ) {
      abortedSession = postFetchSession;
    }

    // The ONLY step that counts toward the wrong-passphrase lockout.
    try {
      // #2423: initialize() returns THIS invocation's commit receipt (or null if
      // its guard declined the commit), so the receipt records exactly the keys
      // this call committed — never a successor's ambient state. A later cleanup
      // via clearKeysIfInitializationCurrent therefore cannot clear a successor.
      const guard = { signal: new AbortController().signal, isCurrent: requestIsCurrent };
      flowInitializationReceipt = await e2eeService.initializeFromDerivedKeys(
        credential,
        data.e2ee_keys.wrapped_private_key,
        guard,
        teardownEpoch
      );
      if (!requestIsCurrent()) {
        await clearCredentialsIfOwner(credentialOwner);
        await revokeAbortedSession(abortedSession);
        setError('Your session expired. Please sign in again.');
        setSubmitting(false);
        return;
      }
    } catch (err) {
      // A teardown mid-unlock (401 -> nuclearReset) is a dead-session signal,
      // NOT a wrong passphrase — never charge it against the lockout counter
      // (contract on E2EEInitTeardownError; PR #2337). Mirrors the 401 branch
      // of the keys fetch above.
      if (err instanceof E2EEInitTeardownError) {
        await revokeAbortedSession(abortedSession);
        setError('Your session expired. Please sign in again.');
        setSubmitting(false);
        return;
      }
      // Never log the underlying error — its `cause` chain can carry
      // ciphertext fragments. AES-GCM authentication failure is the
      // intended signal for "wrong passphrase".
      wrongPassphrase();
      setSubmitting(false);
      return;
    }

    // Best-effort persist for restart-survival; the shared helper warns only on
    // failure and never clears the valid in-session keys (#1278/#1288). This does
    // NOT count toward the lockout, and is a no-op if getSessionKeys() is null.
    await persistE2EESessionKeys(
      flowInitializationReceipt?.sessionKeys ?? null,
      credentialOwner ?? undefined
    );

    // Pre-admit epoch check: a teardown landing after initialize() resolved
    // (e.g. during the persist await) must not admit the user (PR #2337).
    if (e2eeService.wasTornDownSince(teardownEpoch)) {
      // The persist above may have re-written E2EE keys to the main process /
      // safeStorage AFTER the teardown wiped them (Codex P1, #2337) — see the
      // helper for the rememberMe (#1768) and successor-identity guards.
      e2eeService.clearKeysIfInitializationCurrent(flowInitializationReceipt);
      await wipeRepersistedCredentialsForNuclearTeardown(credentialOwner);
      await revokeAbortedSession(abortedSession);
      setError('Your session expired. Please sign in again.');
      setSubmitting(false);
      return;
    }

    // Token-lifecycle admit gate (Codex P1, PR #2337): the epoch check proves
    // key custody only at that instant, so separately verify that the captured
    // session still owns the auth store before admitting.
    // authGeneration is the renderer-owned lifecycle identity: access tokens
    // and server session IDs can both rotate during a legitimate refresh, but
    // the generation stays stable. The token/session fallback only supports
    // legacy snapshots that predate generation tracking.
    const liveAuth = useAuthStore.getState();
    const stillOwnsStore = requestIsCurrent() && liveAuth.accessToken !== null;
    if (!stillOwnsStore) {
      e2eeService.clearKeysIfInitializationCurrent(flowInitializationReceipt);
      await clearCredentialsIfOwner(credentialOwner);
      await revokeAbortedSession(abortedSession);
      setError('Your session expired. Please sign in again.');
      setSubmitting(false);
      return;
    }

    rememberUnlocked(names, flowInitializationReceipt, requestSelection);
    onUnlock();
  };

  const handleSocialRecovery = () => {
    if (submitting) return;
    setSubmitting(true);
    // Both calls are bound to this session, so they can finish in the background.
    // The parent's reset is not bound: waiting for the network before it could
    // let it reach the next session.
    void clearCredentialsIfOwner(ssoCredentialOwner);
    void revokeAbortedSession(captureAuthSession());
    onSocialRecovery();
  };

  const handleSignInAgain = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await useUserStore.getState().logout();
    } catch {
      setError("Couldn't sign you out. Please try again.");
      setSubmitting(false);
    }
  };

  if (attemptCount >= MAX_ATTEMPTS) {
    return (
      <div className="sso-eager-unlock sso-eager-unlock--locked">
        <h2 className="sso-eager-unlock__title">Can&apos;t unlock encrypted messages</h2>
        <p className="sso-eager-unlock__intro">
          If you&apos;ve forgotten your passphrase, you can recover access through your trustees.
        </p>
        <div className="sso-eager-unlock__actions">
          <button
            type="button"
            className="sso-eager-unlock__submit"
            onClick={handleSocialRecovery}
            disabled={submitting}
          >
            Use Social Recovery
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <form className="sso-eager-unlock" onSubmit={handleSubmit} noValidate>
        <h2 className="sso-eager-unlock__title">Unlock your encrypted messages</h2>
        {ssoExistingAccountFallback && (
          <output className="sso-eager-unlock__intro">
            You already have an account here. Unlock it with your passphrase.
          </output>
        )}
        <p className="sso-eager-unlock__intro">
          {mustUpgrade
            ? 'Your account needs a one-time security update. Enter the sign-in name of this account and your Concord passphrase.'
            : 'Enter your Concord passphrase to decrypt your messages on this device.'}
        </p>

        {mustUpgrade && (
          <div className="sso-eager-unlock__field">
            <label htmlFor="sso-unlock-name" className="sso-eager-unlock__label">
              {user?.email && emailPolicy !== 'disabled' ? 'Email address' : 'Username'}
            </label>
            <input
              id="sso-unlock-name"
              type="text"
              className="sso-eager-unlock__input"
              value={accountName}
              onChange={(ev) => setAccountName(ev.target.value)}
              autoComplete="username"
              autoFocus
              disabled={submitting || reauthRequired}
            />
          </div>
        )}

        <div className="sso-eager-unlock__field">
          <label htmlFor="sso-unlock-passphrase" className="sso-eager-unlock__label">
            Passphrase
          </label>
          <input
            id="sso-unlock-passphrase"
            type="password"
            className="sso-eager-unlock__input"
            value={passphrase}
            onChange={(ev) => setPassphrase(ev.target.value)}
            autoComplete="current-password"
            autoFocus
            disabled={submitting || reauthRequired}
          />
        </div>

        {upgraded && <output className="sso-eager-unlock__intro">{UPGRADED}</output>}
        {error && (
          <div className="sso-eager-unlock__error" role="alert">
            {error}
          </div>
        )}

        {reauthRequired ? (
          <button
            type="button"
            id={SIGN_IN_AGAIN_ID}
            className="sso-eager-unlock__submit"
            onClick={() => void handleSignInAgain()}
            disabled={submitting}
          >
            Sign in again
          </button>
        ) : (
          <button
            type="submit"
            className="sso-eager-unlock__submit"
            disabled={
              submitting || passphrase.length === 0 || (mustUpgrade && accountName.trim() === '')
            }
          >
            {submitting ? (
              <>
                {mustUpgrade ? 'Updating…' : 'Unlocking…'}
                <LoadingSpinner size="small" inline />
              </>
            ) : (
              (mustUpgrade && 'Update account') || 'Unlock'
            )}
          </button>
        )}
      </form>
      <DangerousActionStepUpDialog
        isOpen={upgradeStepUp !== null}
        purpose="account.credential_upgrade"
        seed={upgradeStepUp?.seed}
        capture={upgradeStepUp?.context}
        intro="Confirm the security update of your account."
        primaryLabel="Update account"
        busyLabel="Updating…"
        send={sendUpgrade}
        describeFailure={describeUpgradeRefusal}
        onSuccess={finishUpgrade}
        onClose={() => setUpgradeStepUp(null)}
        focusFallback={() =>
          document.getElementById(SIGN_IN_AGAIN_ID) ??
          document.getElementById('sso-unlock-passphrase')
        }
      />
    </>
  );
};

export default SSOEagerUnlock;

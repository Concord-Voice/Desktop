import type { CredentialOwner } from '../../../main/ipcContract';
import { e2eeService } from '../../services/e2ee/e2eeService';
import type { ApiRequestContext } from '../../services/system/requestContext';
import {
  runtimeServerSelectionIsCurrent,
  type RuntimeServerSelection,
} from '../../services/system/runtimeServerBase';
import { useAuthStore } from '../../stores/auth/authStore';
import type { ContinuationPair } from '../crypto/continuationPair';
import { persistE2EESessionKeys } from '../crypto/persistE2EESessionKeys';

const EMAIL_CHANGE_REAUTH_NOTICE =
  'Your primary email was changed, but we could not keep you signed in. Please sign in again.';

interface AdoptionTarget {
  /** The auth generation captured BEFORE the rotating request. */
  expectedGeneration: number;
  /** The server that minted the pair. */
  selection: RuntimeServerSelection;
  userId: string;
}

export type ContinuationAdoptionResult =
  /** `owner` is null when there is no Electron bridge (web/dev shells). */
  | { status: 'adopted'; owner: CredentialOwner | null }
  /** A successor lifecycle is current. The caller must not tear anything down. */
  | { status: 'superseded' }
  /** The pair is in the auth store as `generation` but could not be persisted. */
  | { status: 'failed'; generation: number };

/**
 * Install a continuation pair as a new session and republish it to the main
 * process, so that the session also survives a restart (#2415).
 */
export async function adoptContinuationPair(
  pair: ContinuationPair,
  { expectedGeneration, selection, userId }: AdoptionTarget
): Promise<ContinuationAdoptionResult> {
  // A declined CAS is itself proof that a successor lifecycle became current:
  // that is the only reason it can decline.
  const generation = useAuthStore
    .getState()
    .beginAuthLifecycleIfCurrent(expectedGeneration, pair.accessToken, pair.sessionId);
  if (generation === null) return { status: 'superseded' };

  // Two SEPARATE conditions, deliberately not collapsed into
  // `!electron?.storeRefreshToken` — Login.tsx draws the same distinction:
  //   * no bridge at all (web/dev shell) -> nothing to persist, and there was no
  //     persistence before #2415 either, so continuing is correct;
  //   * bridge present but the method missing -> a preload regression. Silently
  //     continuing would leave the OLD, now-revoked token on the keychain and
  //     skip the E2EE re-persist, losing restart survival with no signal.
  const electron = globalThis.electron;
  if (!electron) return { status: 'adopted', owner: null };
  if (!electron.storeRefreshToken) return { status: 'failed', generation };
  // A self-hosted origin switch inside the change window would write this
  // server's credentials into the successor origin's per-origin profile. Login
  // fences every continuation the same way.
  if (!runtimeServerSelectionIsCurrent(selection)) return { status: 'failed', generation };
  // `ipcRenderer.invoke` REJECTS when the main handler throws or the bridge is
  // torn down mid-call. The change has already COMMITTED, so a rejection must
  // reach the caller as a failed adoption, not as a failed change.
  try {
    const owner = await electron.storeRefreshToken({
      refreshToken: pair.refreshToken,
      accessToken: pair.accessToken,
      // The client's OWN consent, never the server's forced `remember_me`:
      // persisted-token lifetime is a user decision and must not be silently
      // upgraded by a security operation (spec 2.6 SE-2).
      rememberMe: useAuthStore.getState().rememberMe,
      apiBase: selection.apiBase,
      // #86 T9: main derives this connection's preference account key from it.
      serverUserId: userId,
    });
    // A non-number means that main rejected the publish: restart-survival is gone
    // and the keychain owner is unknown.
    return typeof owner === 'number'
      ? { status: 'adopted', owner }
      : { status: 'failed', generation };
  } catch {
    return { status: 'failed', generation };
  }
}

/**
 * Keep the caller signed in after a committed primary email change, which ends
 * every session of the account. Returns true when the new session is in place.
 *
 * A null pair means that the server withheld it, or is too old to send one. The
 * old tokens are dead in both cases, so go to the login screen with a reason
 * instead of letting the next request fail.
 */
export async function keepSessionAfterEmailChange(
  pair: ContinuationPair | null,
  context: ApiRequestContext,
  userId: string
): Promise<boolean> {
  const expectedGeneration = context.authLifecycle.authGeneration;
  const result: ContinuationAdoptionResult =
    pair === null
      ? { status: 'failed', generation: expectedGeneration }
      : await adoptContinuationPair(pair, {
          expectedGeneration,
          selection: context.serverSelection,
          userId,
        });
  if (result.status === 'superseded') return false;
  if (result.status === 'adopted') {
    // The keys did not change, but the main process scopes them to an owner and
    // the republish made a new one.
    if (result.owner !== null) {
      await persistE2EESessionKeys(e2eeService.getSessionKeys(), result.owner);
    }
    return true;
  }
  const { nuclearReset } = await import('../../services/system/resetService');
  // Checked after the await: never tear down a session that replaced this one.
  if (useAuthStore.getState().authGeneration === result.generation) {
    nuclearReset();
    useAuthStore.getState().setLoginNotice(EMAIL_CHANGE_REAUTH_NOTICE);
  }
  return false;
}

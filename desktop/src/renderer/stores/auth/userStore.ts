import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { wrapStore } from '../../utils/runtime/createStore';
import { useAuthStore } from './authStore';
import { apiFetch, ensureMachineId } from '../../services/system/apiClient';
import { holdForCredentialChange } from '../../services/system/credentialChangeHold';
import { errorMessage } from '../../utils/runtime/redactError';
import { getWebSocketService } from '../../services/messaging/websocketService';
import { e2eeService, type E2EEInitializationGuard } from '../../services/e2ee/e2eeService';
import { E2EEInitTeardownError } from '../../services/e2ee/e2eeErrors';
import { clientConfigService } from '../../services/system/clientConfigService';
import {
  isEmailVerificationGateSatisfied,
  selectEffectiveRegistrationPolicy,
  useClientConfigStore,
} from '../ui/clientConfigStore';
import { isEmailGateUndecided } from '../../services/system/hostedService';
import {
  LINK_PREVIEW_POLICY_ENDPOINT,
  LINK_PREVIEW_POLICY_RESPONSE_KEY,
  linkPreviewPolicySyncService,
} from '../../services/system/linkPreviewPolicySync';
import { preferencesSyncService } from '../../services/system/preferencesSync';
import { savedGifsSyncService } from '../../services/system/savedGifsSync';
import { friendOrgSyncService } from '../../services/system/friendOrgSync';
import { presenceOverrideSyncService } from '../../services/system/presenceOverrideSync';
import { stopExpirySweep } from '../../services/system/notificationPrefsService';
import { useNotificationPrefsStore } from '../ui/notificationPrefsStore';
import { usePresenceOverrideStore } from '../ui/presenceOverrideStore';
import { rehydrateEncryptedDrafts, repersistDraftsUnderLiveKey } from '../chat/draftMessageStore';
import { fetchBlobRowForRotation } from '../../services/e2ee/e2eeBlobTransport';
import { setSyncSuppressed } from '../ui/colorSyncSuppression';
import {
  encryptBlob,
  exportRecoveryAccountKey,
  publicKeyOfAccountKey,
} from '../../utils/crypto/crypto';
import {
  deriveSplitCredential,
  type AuthText,
  type SplitCredential,
} from '../../utils/crypto/splitCredential';
import { sessionDescriptor } from '../../services/auth/confirmPassword';
import { rememberAccount } from '../../services/auth/credentialSession';
import {
  newAccountKey,
  nextCredential,
  passwordProblem,
  rewrapAccountKey,
  type NewAccountKey,
  type WrappedAccountKey,
} from '../../services/auth/passwordProof';
import {
  extractRefusalCode,
  parsePostRecoveryCooldown,
  parseSecondaryMfaRequired,
  type SecondaryMFARequiredBody,
} from '../../services/auth/accountRecoveryApi';
import { useAccountRecoveryStore } from './accountRecoveryStore';
import { parsePresenceOverrides } from '../../utils/policy/presenceOverrides';
import {
  captureAuthLifecycle,
  isHydrationLifecycleCurrent,
  isSameAuthLifecycle,
  resetPostLoginHydrationLifecycle,
  type AuthLifecycleSnapshot,
  type HydrationLifecycleGuard,
} from '../../services/system/postLoginHydrationLifecycle';
import { parseContinuationPair, type ContinuationPair } from '../../utils/crypto/continuationPair';
import { adoptContinuationPair } from '../../utils/auth/adoptContinuation';
import { persistE2EESessionKeys } from '../../utils/crypto/persistE2EESessionKeys';
import {
  captureApiRequestContext,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import {
  captureRuntimeServerSelection,
  runtimeServerSelectionIsCurrent,
  type RuntimeServerSelection,
} from '../../services/system/runtimeServerBase';
import type { CredentialOwner } from '../../../main/ipcContract';
import type { ServerTag } from '../../types/server';

export interface UserProfile {
  id: string;
  username: string;
  email?: string;
  has_email?: boolean;
  email_verified?: boolean;
  mfa_setup_required?: boolean;
  password_login_disabled?: boolean;
  display_name?: string;
  bio?: string;
  avatar_url?: string;
  header_image_url?: string;
  links?: string[];
  badge_server_id?: string | null;
  server_tag?: ServerTag | null;
  created_at?: string;
  username_changed_at?: string;
  username_change_eligible_at?: string;
}

export interface UpdateProfileData {
  username?: string;
  display_name?: string | null;
  bio?: string | null;
  avatar_url?: string | null;
  header_image_url?: string | null;
  color_scheme?: string | null;
  links?: string[];
  badge_server_id?: string | null;
}

interface UserState {
  user: UserProfile | null;
  isLoading: boolean;
  error: string | null;
  /**
   * How the last password change ended, for the account that made it. It is kept
   * here because a finished change starts a new sign-in lifecycle, which mounts
   * Settings again and discards the form that sent it.
   */
  passwordChangeOutcome: { userId: string | undefined; result: PasswordChangeResult } | null;

  fetchUser: (guard?: HydrationLifecycleGuard) => Promise<void>;
  setUser: (user: UserProfile) => void;
  setPasswordChangeOutcome: (outcome: UserState['passwordChangeOutcome']) => void;
  clearUser: () => void;
  logout: () => Promise<void>;
  updateProfile: (updates: UpdateProfileData) => Promise<void>;
  /** `mfaCode` is a typed code or a security-key token, once the server asked for one. */
  changePassword: (
    currentPassword: string,
    newPassword: string,
    mfaCode?: string,
    options?: ChangePasswordHardeningOptions
  ) => Promise<PasswordChangeResult>;
}

export interface ChangePasswordHardeningOptions {
  secondaryChallengeId?: string;
  secondaryMfa?: { method: 'totp' | 'webauthn' | 'backup_email' | 'phone'; code: string };
  forgotPassword?: boolean;
  e2eeReset?: boolean;
  acknowledgeDataLoss?: boolean;
  supplementalMfa?:
    | { method: 'email_code'; challenge_id: string; code: string }
    | { method: 'totp' | 'webauthn'; code: string }
    | { method: 'sso_reauth'; sso_reauth_token: string };
}

export interface PasswordChangeResult {
  success: boolean;
  error?: string;
  /** The server's own refusal of the change, for the caller that asks for verification. */
  refused?: { status: number; body: unknown };
  code?: string;
  secondaryMfaRequired?: SecondaryMFARequiredBody;
  postRecoveryCooldownUntil?: string;
}

interface PasswordChangeLifecycle {
  controller: AbortController;
  userId: string;
  unsubscribeAuth: () => void;
  // The credentials this change is running under. Held on the lifecycle rather
  // than captured in the subscription closure so #2415 continuation adoption can
  // re-point them in place: adoption installs a NEW server session for the SAME
  // logical operation, and the watcher below must not read that as a switch to a
  // different session (which would abort the change it just re-secured).
  watchedAccessToken: string | null;
  watchedSessionId: string | null;
}

interface UserFetchGuardEntry {
  guard: HydrationLifecycleGuard;
  detach: () => void;
}

interface UserFetchLifecycle {
  controller: AbortController;
  authSnapshot: AuthLifecycleSnapshot;
  promise: Promise<void> | null;
  unguardedWaiters: number;
  activeGuards: Set<UserFetchGuardEntry>;
  unsubscribeAuth: () => void;
}

const PASSWORD_CHANGE_CANCELLED = 'Password change was cancelled'; // pragma: allowlist secret
// Distinct from PASSWORD_CHANGE_CANCELLED: the server-side change ALREADY committed, so
// the old credential is gone and the operation is NOT retryable — the user must
// re-authenticate with the new password. Surfaced via the auth store's loginNotice
// channel (which survives nuclearReset — clearAccessToken preserves it) so the login
// screen can explain the sign-out (#2333 salvage).
const REAUTH_REQUIRED_NOTICE =
  'Your password was changed, but this session could not be re-secured. Please sign in again with your new password.';
let activePasswordChange: PasswordChangeLifecycle | null = null;
let activeUserFetch: UserFetchLifecycle | null = null;

function detachUserFetchGuards(lifecycle: UserFetchLifecycle): void {
  for (const entry of lifecycle.activeGuards) {
    entry.detach();
  }
  lifecycle.activeGuards.clear();
}

function attachUserFetchWaiter(
  lifecycle: UserFetchLifecycle,
  guard?: HydrationLifecycleGuard
): void {
  if (guard === undefined) {
    lifecycle.unguardedWaiters += 1;
    return;
  }
  const entry: UserFetchGuardEntry = {
    guard,
    detach: () => undefined,
  };
  const onAbort = (): void => {
    lifecycle.activeGuards.delete(entry);
    entry.detach();
    if (
      activeUserFetch === lifecycle &&
      lifecycle.unguardedWaiters === 0 &&
      lifecycle.activeGuards.size === 0
    ) {
      cancelActiveUserFetch();
    }
  };
  entry.detach = () => guard.signal.removeEventListener('abort', onAbort);
  guard.signal.addEventListener('abort', onAbort, { once: true });
  lifecycle.activeGuards.add(entry);
}

function cancelActiveUserFetch(): void {
  const lifecycle = activeUserFetch;
  if (lifecycle === null) return;
  activeUserFetch = null;
  lifecycle.unsubscribeAuth();
  detachUserFetchGuards(lifecycle);
  lifecycle.controller.abort();
}

function beginUserFetch(guard?: HydrationLifecycleGuard): UserFetchLifecycle {
  cancelActiveUserFetch();
  const { accessToken, sessionId } = useAuthStore.getState();
  const controller = new AbortController();
  const lifecycle: UserFetchLifecycle = {
    controller,
    authSnapshot: captureAuthLifecycle(),
    promise: null,
    unguardedWaiters: 0,
    activeGuards: new Set(),
    unsubscribeAuth: () => undefined,
  };
  activeUserFetch = lifecycle;
  lifecycle.unsubscribeAuth = useAuthStore.subscribe((auth) => {
    if (activeUserFetch !== lifecycle) return;
    const sessionChanged =
      sessionId === null ? auth.accessToken !== accessToken : auth.sessionId !== sessionId;
    if (auth.accessToken === null || sessionChanged) cancelActiveUserFetch();
  });
  attachUserFetchWaiter(lifecycle, guard);
  return lifecycle;
}

function isUserFetchCurrent(lifecycle: UserFetchLifecycle): boolean {
  if (activeUserFetch !== lifecycle || lifecycle.controller.signal.aborted) return false;
  return (
    lifecycle.unguardedWaiters > 0 ||
    Array.from(lifecycle.activeGuards).some((entry) => isHydrationLifecycleCurrent(entry.guard))
  );
}

function finishUserFetch(lifecycle: UserFetchLifecycle): void {
  if (activeUserFetch !== lifecycle) return;
  activeUserFetch = null;
  lifecycle.unsubscribeAuth();
  detachUserFetchGuards(lifecycle);
}

function cancelActivePasswordChange(): void {
  const lifecycle = activePasswordChange;
  if (lifecycle === null) return;
  activePasswordChange = null;
  lifecycle.unsubscribeAuth();
  lifecycle.controller.abort();
}

function cancelPasswordChangeForDifferentAccount(nextUserId: string): void {
  if (activePasswordChange?.userId !== nextUserId) cancelActivePasswordChange();
}

function beginPasswordChange(userId: string): PasswordChangeLifecycle {
  cancelActivePasswordChange();
  const { accessToken, sessionId } = useAuthStore.getState();
  const lifecycle: PasswordChangeLifecycle = {
    controller: new AbortController(),
    userId,
    unsubscribeAuth: () => undefined,
    watchedAccessToken: accessToken,
    watchedSessionId: sessionId,
  };
  activePasswordChange = lifecycle;
  lifecycle.unsubscribeAuth = useAuthStore.subscribe((auth) => {
    if (activePasswordChange !== lifecycle) return;
    const sessionChanged =
      lifecycle.watchedSessionId === null
        ? auth.accessToken !== lifecycle.watchedAccessToken
        : auth.sessionId !== lifecycle.watchedSessionId;
    if (auth.accessToken === null || sessionChanged) {
      cancelActivePasswordChange();
    }
  });
  return lifecycle;
}

function finishPasswordChange(lifecycle: PasswordChangeLifecycle): void {
  if (activePasswordChange !== lifecycle) return;
  activePasswordChange = null;
  lifecycle.unsubscribeAuth();
}

function assertPasswordChangeCurrent(isCurrent: () => boolean): void {
  if (!isCurrent()) throw new Error(PASSWORD_CHANGE_CANCELLED);
}

function passwordChangeFailure(error: unknown, isCurrent: () => boolean): PasswordChangeResult {
  if (!isCurrent()) return { success: false, error: PASSWORD_CHANGE_CANCELLED };
  return {
    success: false,
    error: error instanceof Error ? error.message : 'Failed to change password',
  };
}

/**
 * Fail a committed-but-unrecoverable password change closed to re-authentication
 * (#2337 E2EE-reinit teardown; #2422 unreadable-2xx). The password POST already
 * committed (credential rotated, old refresh token revoked), so this is NOT a
 * retryable cancellation. Inspected synchronously (no await): still the current
 * lifecycle → force the teardown (clears old-key custody) AND stage the notice;
 * superseded but already unauthenticated (a self-teardown cleared the token and
 * is redirecting to login) → stage the notice only; superseded by a DIFFERENT
 * authenticated session → neither (do not clobber the new session's state).
 * `nuclearReset` clears the access token, which flips `isCurrent()` false so the
 * `changePassword` `finally` skips restarting the old-key sync watchers.
 */
function failClosedToReauth(
  isCurrent: () => boolean,
  nuclearReset: () => void
): PasswordChangeResult {
  if (isCurrent()) {
    nuclearReset();
    useAuthStore.getState().setLoginNotice(REAUTH_REQUIRED_NOTICE);
  } else if (useAuthStore.getState().accessToken === null) {
    useAuthStore.getState().setLoginNotice(REAUTH_REQUIRED_NOTICE);
  }
  return { success: false, error: REAUTH_REQUIRED_NOTICE };
}

/**
 * Warm the per-origin machine-id cache. `apiFetch` reads it SYNCHRONOUSLY
 * (getMachineIdSync) and omits X-Machine-Id when cold, and a session-restore
 * launch never populates it, so the continuation row would land with machine_id
 * NULL, which checkMachineIDTheft treats as permissive. That silently disables
 * theft detection for what is now a live 30-day session.
 *
 * Never rejects: this runs before `beginPasswordChange`, so a rejection would
 * escape `changePassword` and the caller's error handling (Gitar, #2849).
 * `ensureMachineId` returns '' when there is no bridge, so only a broken bridge
 * lands in the catch, where `storeRefreshToken` would fail the adoption closed a
 * moment later anyway. Blocking a password change on it is the worse trade; the
 * cost of proceeding is an unbound continuation row, as before #2415.
 */
async function warmMachineId(apiBase: string): Promise<void> {
  try {
    await ensureMachineId(apiBase);
  } catch {
    console.warn(
      'Machine-id warm-up failed; the password change will proceed without X-Machine-Id and its continuation session will not be machine-bound.'
    );
  }
}

/** The server's own text for a refused key read, when it sent one. */
function keyRevealError(body: { error?: unknown } | null): string {
  return typeof body?.error === 'string' ? body.error : 'Failed to fetch encryption keys';
}

/** Opens the account key with the current credential and wraps it under one for `newPassword`. */
async function rewrapForNewPassword(
  answer: unknown,
  current: SplitCredential,
  newPassword: string,
  assertCurrent: () => void
): Promise<{ next: WrappedAccountKey; accountKeyGeneration: number }> {
  const place = nextCredential(answer, e2eeService.getSessionKeys()?.credentialDescriptor);
  const wrapped = asRecord(asRecord(answer).e2ee_keys).wrapped_private_key;
  if (typeof wrapped !== 'string') throw new Error('Failed to fetch encryption keys');
  const pkcs8 = await exportRecoveryAccountKey(wrapped, current.wrap, assertCurrent);
  try {
    const publicKey = await publicKeyOfAccountKey(pkcs8);
    const next = await rewrapAccountKey(pkcs8, publicKey, newPassword, place, assertCurrent);
    return { next, accountKeyGeneration: place.accountKeyGeneration };
  } finally {
    new Uint8Array(pkcs8).fill(0);
  }
}

/** Everything that a password change needs from the server and the passwords before it submits. */
async function prepareNewWrap(
  currentPassword: string,
  newPassword: string,
  context: ApiRequestContext,
  { signal, isCurrent }: E2EEInitializationGuard
) {
  const problem =
    newPassword === currentPassword
      ? 'The new password must be different from the current one.'
      : passwordProblem(newPassword);
  if (problem) return { error: problem };
  const assertCurrent = () => assertPasswordChangeCurrent(isCurrent);
  const current = await deriveSplitCredential(currentPassword, await sessionDescriptor(context));
  assertCurrent();
  const response = await revealMyKeys(current.auth, signal);
  assertCurrent();
  const answer = await response.json();
  assertCurrent();
  if (!response.ok) return { error: keyRevealError(answer) };
  const wrap = await rewrapForNewPassword(answer, current, newPassword, assertCurrent);
  return { currentAuth: current.auth, ...wrap };
}

async function rememberChangedAccount(
  user: UserProfile | null,
  selection: RuntimeServerSelection
): Promise<void> {
  const keys = e2eeService.getSessionKeys();
  if (keys) await rememberAccount([user?.id, user?.email, user?.username], keys, selection);
}

/**
 * Re-init E2EE after a committed password change, failing closed if the new keyset was torn
 * down mid-derivation. Returns `null` on success (the caller continues) or a
 * `PasswordChangeResult` when it failed closed. Extracted (with its own `try/catch`) so
 * `changePassword` stays under the S3776 cognitive-complexity ceiling.
 *
 * A teardown during the derivation surfaces as `E2EEInitTeardownError` (#2337). Because the
 * password POST already committed (credential rotated, refresh tokens revoked), this is NOT
 * a retryable cancellation — the old password is gone. The re-auth message goes in the auth
 * store's `loginNotice` channel (which `clearAccessToken` — and therefore `nuclearReset` —
 * preserves, and which the login screen renders once) so it survives the teardown that
 * redirects the user to the login screen (the returned error can't render — the settings
 * view unmounts on the auth transition).
 *
 * `nuclearReset` is passed in pre-resolved (loaded before the POST) so this path has NO
 * await, letting the lifecycle be inspected synchronously and precisely (coderabbit):
 * - still the current lifecycle → force the teardown (backstop for the rare non-token-
 *   clearing throw) AND stage the notice;
 * - superseded, but the session is already unauthenticated (a self-teardown already cleared
 *   the token and is redirecting to login) → stage the notice only;
 * - superseded by a DIFFERENT authenticated session (a newer login became current) →
 *   neither: do not clobber the new session's state or notice.
 * Any non-teardown error propagates unchanged.
 */
async function reinitE2EEOrFailClosed(
  next: WrappedAccountKey,
  lifecycleGuard: HydrationLifecycleGuard,
  isCurrent: () => boolean,
  nuclearReset: () => void
): Promise<PasswordChangeResult | null> {
  try {
    await e2eeService.initializeFromDerivedKeys(
      { ...next.credential, descriptor: next.descriptorText },
      next.wrapped,
      lifecycleGuard
    );
    return null;
  } catch (initError) {
    if (!(initError instanceof E2EEInitTeardownError)) throw initError;
    // No await below — nuclearReset is pre-resolved — so the lifecycle is inspected
    // synchronously with no window for a newer login to slip in (coderabbit).
    return failClosedToReauth(isCurrent, nuclearReset);
  }
}

/** Outcome of #2415 continuation adoption; see `adoptContinuationOrFailClosed`. */
interface ContinuationAdoption {
  /** Non-null when adoption failed closed — the caller returns it verbatim. */
  failClosed: PasswordChangeResult | null;
  /**
   * The `CredentialOwner` minted by the republish, or null when no republish
   * happened (no Electron bridge — web/dev shells). Carried out so the E2EE
   * re-persist can run AFTER the reinit that derives the keys it must persist.
   */
  owner: CredentialOwner | null;
}

/**
 * Adopt the #2201 continuation pair after a committed password change (#2415).
 * Returns `failClosed: null` on success (the caller continues) or a
 * `PasswordChangeResult` when it failed closed. Extracted (like
 * `reinitE2EEOrFailClosed` and `failClosedToReauth`) so `changePassword` stays
 * under the S3776 cognitive-complexity ceiling.
 *
 * ORDERING IS LOAD-BEARING. Everything sequenced after this point runs on the
 * OLD access token, which the credential-epoch fence now rejects: the presence
 * refetch, the three repush PUTs, and the `finally` watcher restart. The server
 * also force-closes this user's WebSocket before writing the response, so the
 * reconnect's ticket fetch must already see the adopted token too.
 *
 * `pair === null` is the server's deliberate skip (a concurrent destructive flow
 * advanced the epoch), never a transport error, and is NEVER retried — the epoch
 * signal is unrecoverable from any later 401, whose body is deliberately generic.
 *
 * No disk-token teardown happens here: `handleRefreshFailure` remains the single
 * rememberMe-aware authority for the persisted token (#1768).
 */
async function adoptContinuationOrFailClosed(
  pair: ContinuationPair | null,
  lifecycle: PasswordChangeLifecycle,
  expectedGeneration: number,
  selection: RuntimeServerSelection,
  isCurrent: () => boolean,
  nuclearReset: () => void
): Promise<ContinuationAdoption> {
  if (pair === null)
    return { failClosed: failClosedToReauth(isCurrent, nuclearReset), owner: null };

  // Re-point the lifecycle BEFORE the store write: Zustand notifies subscribers
  // synchronously inside `set`, so the watcher installed by `beginPasswordChange`
  // would otherwise see the new session id and cancel the very change that just
  // re-secured itself. A declined CAS leaves the re-point inert — this lifecycle
  // is failing closed on the next line either way.
  lifecycle.watchedAccessToken = pair.accessToken;
  lifecycle.watchedSessionId = pair.sessionId;
  const adoption = await adoptContinuationPair(pair, {
    expectedGeneration,
    selection,
    userId: lifecycle.userId,
  });
  if (adoption.status === 'superseded') {
    // Do NOT route this through `failClosedToReauth`: its `isCurrent()` check is
    // blind to a generation-only supersession (it inspects the lifecycle, abort
    // flag and user id, none of which moved), so it would call `nuclearReset()`
    // and destroy the SUCCESSOR's credentials, its E2EE custody, and — via the
    // owner-blind `clearTokens()` — its freshly persisted disk token. CWE-672.
    //
    // Deliberately NOT fixed by adding a generation clause to `isCurrent()`: that
    // is stricter at every `assertPasswordChangeCurrent` site, including inside
    // the committed-2xx classifier, where it reports a change that COMMITTED as
    // "cancelled" and invites the user to retry with a password that no longer
    // works (the failure #2422 fenced off). The CAS result is the authoritative
    // signal here; `isCurrent()` never needs to infer it.
    return { failClosed: { success: false, error: REAUTH_REQUIRED_NOTICE }, owner: null };
  }
  if (adoption.status === 'failed') {
    return { failClosed: failClosedToReauth(isCurrent, nuclearReset), owner: null };
  }
  return { failClosed: null, owner: adoption.owner };
}

/**
 * Re-persist the post-reinit E2EE keyset under the owner minted by adoption
 * (#2415, spec 2.4). A password change derives a new wrapping key, wrapped
 * private key and preferences key, so the keychain blob is stale the moment the
 * change commits; once the session survives, `restoreE2EEKeys` would otherwise
 * restore a self-consistent but STALE keyset on next launch. Extracted to keep
 * the branch out of `changePassword` (S3776) and to route every persist through
 * `persistE2EESessionKeys`, whose warn-and-never-clear policy (#1278/#1288) is
 * reused as-is — a failure costs restart-survival only.
 */
async function persistAdoptedSessionKeys(owner: CredentialOwner | null): Promise<void> {
  if (owner === null) return;
  await persistE2EESessionKeys(e2eeService.getSessionKeys(), owner);
}

const SYNC_DOMAIN_ENDPOINTS = [
  { name: 'preferences', endpoint: '/api/v1/users/me/preferences', responseKey: 'preferences' },
  { name: 'saved_gifs', endpoint: '/api/v1/users/me/saved-gifs', responseKey: 'saved_gifs' },
  {
    name: 'friend_organization',
    endpoint: '/api/v1/users/me/friend-organization',
    responseKey: 'friend_organization',
  },
] as const;

type SyncDomainRotation = { encrypted_data?: string; expected_version: number };
type SyncDomainName = (typeof SYNC_DOMAIN_ENDPOINTS)[number]['name'];
type SyncDomainsPayload = Record<SyncDomainName, SyncDomainRotation> & {
  link_preview_policy?: SyncDomainRotation;
  connection_vault?: SyncDomainRotation;
};
type SyncDomainPlaintexts = Partial<Record<SyncDomainName, unknown>>;

/** Narrow an untyped JSON body to a record; anything else yields an empty one. */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Fetch each password-derived domain's authoritative server row, decrypt with
 * the HELD (old-password) key, and re-encrypt with the NEW preferences key
 * (#2200). Returns null when any fetch fails — the password change must not
 * proceed on partial knowledge. Absence comes only from the server's explicit
 * null; local stores are never consulted. An undecryptable present row becomes
 * a verify+preserve marker (version only), never an overwrite.
 */
async function fetchOptionalDomainRotations(
  capabilities: NonNullable<ReturnType<typeof useClientConfigStore.getState>['serverCapabilities']>,
  payload: SyncDomainsPayload,
  newPreferencesKey: CryptoKey,
  signal: AbortSignal,
  isCurrent: () => boolean
): Promise<boolean> {
  if (capabilities.features.linkPreviewPolicySync === true) {
    const row = await fetchBlobRowForRotation(
      LINK_PREVIEW_POLICY_ENDPOINT,
      LINK_PREVIEW_POLICY_RESPONSE_KEY,
      signal
    );
    assertPasswordChangeCurrent(isCurrent);
    if (row.kind === 'error') return false;
    payload.link_preview_policy = {
      expected_version: row.kind === 'absent' ? 0 : row.version,
      ...(row.kind === 'present'
        ? { encrypted_data: await encryptBlob(row.plaintext, newPreferencesKey) }
        : {}),
    };
    assertPasswordChangeCurrent(isCurrent);
  }
  if (capabilities.features.connectionVaultSync === true) {
    const { connectionVaultSyncService, resolveVaultContext } =
      await import('../../services/system/connectionVaultSync');
    assertPasswordChangeCurrent(isCurrent);
    if (resolveVaultContext() !== null) {
      const vaultRotation = await connectionVaultSyncService.prepareForPasswordRotation(
        newPreferencesKey,
        signal,
        isCurrent
      );
      assertPasswordChangeCurrent(isCurrent);
      if (vaultRotation === null) return false;
      payload.connection_vault = vaultRotation;
    }
  }
  return true;
}

async function assembleSyncDomainRotations(
  newPreferencesKey: CryptoKey,
  signal: AbortSignal,
  isCurrent: () => boolean
): Promise<{ payload: SyncDomainsPayload; plaintexts: SyncDomainPlaintexts } | null> {
  await clientConfigService.refreshServerCapabilities();
  assertPasswordChangeCurrent(isCurrent);
  const capabilities = useClientConfigStore.getState().serverCapabilities;
  if (!capabilities) return null;

  const payload = {} as SyncDomainsPayload;
  const plaintexts: SyncDomainPlaintexts = {};
  for (const domain of SYNC_DOMAIN_ENDPOINTS) {
    const row = await fetchBlobRowForRotation(domain.endpoint, domain.responseKey, signal);
    assertPasswordChangeCurrent(isCurrent);
    if (row.kind === 'error') return null;
    if (row.kind === 'absent') {
      payload[domain.name] = { expected_version: 0 };
    } else if (row.kind === 'undecryptable') {
      payload[domain.name] = { expected_version: row.version };
    } else {
      const encrypted = await encryptBlob(row.plaintext, newPreferencesKey);
      assertPasswordChangeCurrent(isCurrent);
      payload[domain.name] = { encrypted_data: encrypted, expected_version: row.version };
      // Kept for the version-skew fallback: an old server that ignored
      // sync_domains leaves these rows unrotated; the plaintext lets the
      // caller re-push them under the new key (#2200 review).
      plaintexts[domain.name] = row.plaintext;
    }
  }
  // Optional domain writes require verified versions and never run in the
  // unconditional legacy repair loop.
  if (
    !(await fetchOptionalDomainRotations(
      capabilities,
      payload,
      newPreferencesKey,
      signal,
      isCurrent
    ))
  ) {
    return null;
  }
  return { payload, plaintexts };
}

/**
 * Reads the wrapped identity key by proving the current password. GET
 * /users/me/keys only serves a fresh sign-in, and a mid-session token has
 * usually been renewed by refresh.
 */
function revealMyKeys(currentAuth: AuthText, signal: AbortSignal): Promise<Response> {
  return apiFetch('/api/v1/users/me/keys/reveal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: currentAuth }),
    signal,
  });
}

/**
 * Whether a reveal 403 is the wrong-password refusal (not a ban or other 403).
 * Consumes the body: a 403 is never read again (the caller retries or gives up).
 */
async function isInvalidCurrentPassword(res: Response): Promise<boolean> {
  try {
    const body: unknown = await res.json();
    return asRecord(body).code === 'invalid_current_password';
  } catch {
    return false;
  }
}

/**
 * Ambiguous-commit reconciliation (#2200): a transport failure on the password
 * POST proves nothing. The submitted KDF salt is unique per attempt, so
 * comparing the server's persisted salt decides commit-vs-not before reporting
 * success or retryability.
 */
async function reconcileAmbiguousPasswordCommit(
  submittedSaltBase64: string,
  currentAuth: AuthText,
  newAuth: AuthText,
  signal: AbortSignal
): Promise<'committed' | 'not-committed' | 'unknown'> {
  try {
    let res = await revealMyKeys(currentAuth, signal);
    // A committed change makes the old password wrong (403
    // invalid_current_password), so the reveal can only see the new salt by
    // proving the new password. Any other 403 sends no second credential.
    if (res.status === 403 && (await isInvalidCurrentPassword(res))) {
      res = await revealMyKeys(newAuth, signal);
    }
    if (!res.ok) return 'unknown';
    const raw: unknown = await res.json();
    const persistedSalt = asRecord(asRecord(raw).e2ee_keys).key_derivation_salt;
    if (typeof persistedSalt !== 'string') return 'unknown';
    return persistedSalt === submittedSaltBase64 ? 'committed' : 'not-committed';
  } catch {
    return 'unknown';
  }
}

type PasswordSubmitOutcome =
  | { kind: 'committed'; presenceOverrideVersion: number; continuation: ContinuationPair | null }
  // A version-skewed (pre-#2200) server committed the password change but
  // ignored sync_domains; the caller re-pushes these plaintexts under the
  // new key as the best-effort fallback (#2200 review, Codex P1).
  | {
      kind: 'committed-skew';
      presenceOverrideVersion: number;
      plaintexts: SyncDomainPlaintexts;
      continuation: ContinuationPair | null;
    }
  // A transport failure whose commit was inferred by salt reconciliation, so there
  // is no response body and therefore no continuation pair (#2415). The caller
  // fails closed to re-auth; it carries no `plaintexts` because the old-key repush
  // this arm used to run is unreachable once the credential-epoch fence rejects
  // the pre-change token.
  | { kind: 'committed-ambiguous' }
  // #2422: a fulfilled 2xx (commit evidence) whose body could not be read/validated.
  // The #2397 continuation pair lives only in that unreadable body, so the session
  // cannot self-repair — the caller fails closed to re-auth.
  | { kind: 'committed-unreadable' }
  | { kind: 'terminal'; result: PasswordChangeResult };

type PasswordResponseClassification =
  | { kind: 'retry' }
  | {
      kind: 'committed';
      presenceOverrideVersion: number;
      skew: boolean;
      // #2415: null when the server deliberately skipped the pair (a concurrent
      // destructive flow advanced the credential epoch). NOT the same as
      // committed-unreadable — the body WAS readable and its presence version is
      // valid; conflating the two destroys the diagnostic distinction.
      continuation: ContinuationPair | null;
    }
  | { kind: 'committed-unreadable' }
  | { kind: 'terminal'; result: PasswordChangeResult };

interface PasswordSubmitContext {
  currentAuth: AuthText;
  next: WrappedAccountKey;
  accountKeyGeneration: number;
  mfaCode?: string;
  secondaryChallengeId?: string;
  secondaryMfa?: NonNullable<ChangePasswordHardeningOptions['secondaryMfa']>;
  presenceOverrideEncryptedData: string;
  presenceOverrideExpectedVersion: number;
  signal: AbortSignal;
  isCurrent: () => boolean;
  onSessionExpired: () => void;
}

/** Map a transport failure on the password POST through salt reconciliation (#2200). */
async function reconcileAfterTransportFailure(
  ctx: PasswordSubmitContext
): Promise<PasswordSubmitOutcome> {
  // A lifecycle abort surfaces as !isCurrent and rethrows as the cancelled
  // path; anything else is a genuinely ambiguous commit.
  assertPasswordChangeCurrent(ctx.isCurrent);
  const outcome = await reconcileAmbiguousPasswordCommit(
    ctx.next.fields.key_derivation_salt,
    ctx.currentAuth,
    ctx.next.credential.auth,
    ctx.signal
  );
  assertPasswordChangeCurrent(ctx.isCurrent);
  if (outcome === 'committed') return { kind: 'committed-ambiguous' };
  if (outcome === 'not-committed') {
    return {
      kind: 'terminal',
      result: { success: false, error: 'Password change did not complete. Please retry.' },
    };
  }
  return {
    kind: 'terminal',
    result: {
      success: false,
      error:
        'Password change outcome is unknown. Try logging in with your new password before retrying.',
    },
  };
}

/** Classify a password-change HTTP response into commit / retry / terminal. */
async function classifyPasswordChangeResponse(
  response: Response,
  finalAttempt: boolean,
  isCurrent: () => boolean,
  onSessionExpired: () => void,
  policyRotation: SyncDomainRotation | undefined,
  vaultRotation?: SyncDomainRotation
): Promise<PasswordResponseClassification> {
  if (response.status === 401) {
    const raw: unknown = await response.json();
    assertPasswordChangeCurrent(isCurrent);
    const data = asRecord(raw);
    if (data.error === 'Current password is incorrect') {
      return { kind: 'terminal', result: { success: false, error: data.error } };
    }
    // Disk-token fate already decided by handleRefreshFailure
    // (rememberMe-aware); do NOT wipe persisted tokens here (#1768).
    onSessionExpired();
    return { kind: 'terminal', result: { success: false, error: 'Session expired' } };
  }

  // #2422: a fulfilled 2xx IS commit evidence. Read + validate its body inside a
  // guard BEFORE any non-2xx handling. Any failure to read a committed body fails
  // closed to committed-unreadable — never throw here, because a throw is reported
  // as ordinary failure and the changePassword `finally` would restart the old-key
  // sync watchers over an already-rotated server (CWE-212 / data-loss). A lifecycle
  // cancellation (isCurrent flipped) must stay a cancellation, so re-assert in the
  // catch (it rethrows PASSWORD_CHANGE_CANCELLED when no longer current).
  if (response.ok) {
    try {
      const raw: unknown = await response.json();
      assertPasswordChangeCurrent(isCurrent);
      const data = asRecord(raw);
      const version = data.presence_override_version;
      if (!Number.isInteger(version) || (version as number) < 0) {
        throw new Error('Server returned an invalid presence override version');
      }
      // This client ALWAYS submits sync_domains, so a success response missing
      // sync_domain_versions means a version-skewed server ignored the field and
      // committed the password change without rotating the domains (#2200 review).
      // A present-but-malformed value fails closed here (was a throw pre-#2422).
      const skew = !validateSyncDomainVersions(
        data.sync_domain_versions,
        policyRotation,
        vaultRotation
      );
      return {
        kind: 'committed',
        presenceOverrideVersion: version as number,
        skew,
        continuation: parseContinuationPair(data),
      };
    } catch {
      assertPasswordChangeCurrent(isCurrent);
      return { kind: 'committed-unreadable' };
    }
  }

  return classifyRejectedPasswordChange(response, finalAttempt, isCurrent);
}

function buildRefusalResult(status: number, raw: unknown): PasswordChangeResult {
  const data = asRecord(raw);
  const code = extractRefusalCode(raw) ?? undefined;
  const message = typeof data.error === 'string' ? data.error : 'Failed to change password';
  if (status === 403) {
    const secondaryMfaRequired = parseSecondaryMfaRequired(raw);
    if (secondaryMfaRequired) {
      return {
        success: false,
        error: secondaryMfaRequired.error,
        code: 'secondary_mfa_required',
        secondaryMfaRequired,
        refused: { status, body: raw },
      };
    }
    const cooldownUntil = parsePostRecoveryCooldown(raw);
    if (cooldownUntil) {
      useAccountRecoveryStore.getState().setPostRecoveryCooldown(cooldownUntil);
      return {
        success: false,
        error: message,
        code: 'post_recovery_cooldown',
        postRecoveryCooldownUntil: cooldownUntil,
        refused: { status, body: raw },
      };
    }
    if (code === 'secondary_mfa_not_ready' || code === 'sso_reauth_required') {
      return {
        success: false,
        error: message,
        code,
        refused: { status, body: raw },
      };
    }
  }
  return {
    success: false,
    error: message,
    ...(code ? { code } : {}),
    refused: { status, body: raw },
  };
}

async function classifyRejectedPasswordChange(
  response: Response,
  finalAttempt: boolean,
  isCurrent: () => boolean
): Promise<PasswordResponseClassification> {
  // Non-2xx (non-401): parse for the 409 conflict codes / error message. A parse
  // failure here is a non-commit error, NOT promoted to a committed outcome (#2422).
  const raw: unknown = await response.json();
  assertPasswordChangeCurrent(isCurrent);
  const data = asRecord(raw);

  if (response.status === 409 && data.code === 'client_update_required') {
    return {
      kind: 'terminal',
      result: {
        success: false,
        error:
          'Update your app before changing your password to keep your encrypted link preview settings.',
      },
    };
  }

  if (response.status === 409 && data.code === 'presence_override_version_conflict') {
    await presenceOverrideSyncService.fetchAndApply();
    assertPasswordChangeCurrent(isCurrent);
    return {
      kind: 'terminal',
      result: {
        success: false,
        error: 'Presence exceptions changed on another device. Please retry password change.',
      },
    };
  }

  if (response.status === 409 && data.code === 'sync_domain_version_conflict') {
    if (finalAttempt) {
      return {
        kind: 'terminal',
        result: {
          success: false,
          error: 'Encrypted settings changed on another device. Please retry password change.',
        },
      };
    }
    return { kind: 'retry' };
  }

  return {
    kind: 'terminal',
    result: buildRefusalResult(response.status, raw),
  };
}

/**
 * Assemble every password-derived domain from its authoritative server row and
 * submit atomically with the password change (#2200). One retry on a
 * domain-version conflict (with fresh fetches); a transport failure on the
 * POST reconciles against persisted key material before reporting.
 */
function buildPasswordChangeBody(ctx: PasswordSubmitContext, syncDomains: unknown): string {
  return JSON.stringify({
    ...ctx.next.fields,
    current_password: ctx.currentAuth,
    new_password: ctx.next.credential.auth,
    account_key_generation: ctx.accountKeyGeneration,
    mfa_code: ctx.mfaCode,
    ...(ctx.secondaryChallengeId ? { secondary_challenge_id: ctx.secondaryChallengeId } : {}),
    ...(ctx.secondaryMfa ? { secondary_mfa: ctx.secondaryMfa } : {}),
    presence_override: {
      encrypted_data: ctx.presenceOverrideEncryptedData,
      expected_version: ctx.presenceOverrideExpectedVersion,
    },
    sync_domains: syncDomains,
  });
}

function isPasswordChangeSessionCurrent(
  adoptionGeneration: number,
  serverSelection: ReturnType<typeof captureApiRequestContext>['serverSelection']
): boolean {
  return (
    useAuthStore.getState().authGeneration === adoptionGeneration &&
    runtimeServerSelectionIsCurrent(serverSelection)
  );
}

function hasAuthenticatedUser(userId: string | undefined): userId is string {
  return userId !== undefined && useAuthStore.getState().accessToken !== null;
}

async function repushSkewedSyncDomainsIfNeeded(
  submit: Extract<PasswordSubmitOutcome, { kind: 'committed' | 'committed-skew' }>,
  signal: AbortSignal,
  isCurrent: () => boolean
): Promise<PasswordChangeResult | null> {
  if (submit.kind !== 'committed-skew') return null;
  console.warn(
    'Password change committed without confirmed sync-domain rotation; re-pushing domains under the new key'
  );
  const failedRepairs = await repushDomainsUnderLiveKey(submit.plaintexts, signal, isCurrent);
  assertPasswordChangeCurrent(isCurrent);
  if (failedRepairs.length > 0) {
    return {
      success: false,
      error:
        'Your password WAS changed, but re-encrypting some synced settings failed ' +
        `(${failedRepairs.join(', ')}). Log in with your new password; they will repair on the next edit.`,
    };
  }
  return null;
}

async function submitAtomicPasswordChange(
  ctx: PasswordSubmitContext
): Promise<PasswordSubmitOutcome> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const assembled = await assembleSyncDomainRotations(
      ctx.next.credential.prefs,
      ctx.signal,
      ctx.isCurrent
    );
    assertPasswordChangeCurrent(ctx.isCurrent);
    if (assembled === null) {
      return {
        kind: 'terminal',
        result: {
          success: false,
          error:
            'Could not fetch encrypted settings for rotation. Check your connection and retry.',
        },
      };
    }

    let response: Response;
    try {
      response = await apiFetch('/api/v1/users/me/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: buildPasswordChangeBody(ctx, assembled.payload),
        signal: ctx.signal,
      });
    } catch {
      return reconcileAfterTransportFailure(ctx);
    }
    assertPasswordChangeCurrent(ctx.isCurrent);

    const classified = await classifyPasswordChangeResponse(
      response,
      attempt === 2,
      ctx.isCurrent,
      ctx.onSessionExpired,
      assembled.payload.link_preview_policy,
      assembled.payload.connection_vault
    );
    if (classified.kind === 'retry') continue;
    if (classified.kind === 'committed' && classified.skew) {
      return {
        kind: 'committed-skew',
        presenceOverrideVersion: classified.presenceOverrideVersion,
        plaintexts: assembled.plaintexts,
        continuation: classified.continuation,
      };
    }
    if (classified.kind === 'committed') {
      return {
        kind: 'committed',
        presenceOverrideVersion: classified.presenceOverrideVersion,
        continuation: classified.continuation,
      };
    }
    return classified;
  }
  // Unreachable: the final attempt never classifies as retry.
  return { kind: 'terminal', result: { success: false, error: 'Failed to change password' } };
}

/**
 * Strict best-effort repair for servers that ignored sync_domains: re-encrypt
 * each fetched plaintext under the LIVE (new) preferences key and PUT it,
 * REPORTING failures instead of swallowing them (#2200 review, Codex —
 * pushEncryptedBlob's fire-and-forget contract is wrong for a repair whose
 * silent failure strands the domain under the old key). Returns the domain
 * names whose repair did not land.
 */
async function repushDomainsUnderLiveKey(
  plaintexts: SyncDomainPlaintexts,
  signal: AbortSignal,
  isCurrent: () => boolean
): Promise<string[]> {
  const failed: string[] = [];
  for (const domain of SYNC_DOMAIN_ENDPOINTS) {
    const plaintext = plaintexts[domain.name];
    if (plaintext === undefined) continue;
    try {
      const encrypted = await e2eeService.encryptPreferences(plaintext);
      assertPasswordChangeCurrent(isCurrent);
      const res = await apiFetch(domain.endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ encrypted_data: encrypted }),
        signal,
      });
      assertPasswordChangeCurrent(isCurrent);
      if (!res.ok) failed.push(domain.name);
    } catch (error) {
      if (!isCurrent()) throw error;
      failed.push(domain.name);
    }
  }
  return failed;
}

/**
 * Only the legacy three-domain request may treat absent versions as server
 * version skew. A submitted policy rotation requires an exact acknowledgement.
 * Invalid or missing confirmation after commit requires reauthentication
 * with the new password and must never trigger a policy repair write.
 */
function assertOptionalRotationConfirmed(
  record: Record<string, unknown>,
  field: 'link_preview_policy' | 'connection_vault',
  rotation: SyncDomainRotation | undefined,
  errorMessage: string
): void {
  if (!rotation) return;
  const expected = rotation.expected_version + (rotation.encrypted_data ? 1 : 0);
  if (record[field] !== expected) {
    throw new Error(errorMessage);
  }
}

function validateSyncDomainVersions(
  value: unknown,
  policyRotation?: SyncDomainRotation,
  vaultRotation?: SyncDomainRotation
): boolean {
  if (value === undefined && !policyRotation && !vaultRotation) return false;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Server returned invalid sync domain versions');
  }
  const record = asRecord(value);
  assertOptionalRotationConfirmed(
    record,
    'link_preview_policy',
    policyRotation,
    'Server did not confirm link preview policy rotation'
  );
  assertOptionalRotationConfirmed(
    record,
    'connection_vault',
    vaultRotation,
    'Server did not confirm connection vault rotation'
  );
  for (const domain of ['preferences', 'saved_gifs', 'friend_organization']) {
    const version = record[domain];
    if (!Number.isInteger(version) || (version as number) < 0) {
      throw new Error('Server returned invalid sync domain versions');
    }
  }
  return true;
}

async function submitForgotPasswordReset(params: {
  newPassword: string;
  mfaCode?: string;
  options: ChangePasswordHardeningOptions;
  lifecycle: PasswordChangeLifecycle;
  lifecycleGuard: E2EEInitializationGuard;
  adoptionGeneration: number;
  serverSelection: RuntimeServerSelection;
  user: UserProfile | null;
  onSessionExpired: () => void;
}): Promise<PasswordChangeResult> {
  const {
    newPassword,
    mfaCode,
    options,
    lifecycle,
    lifecycleGuard,
    adoptionGeneration,
    serverSelection,
    user,
    onSessionExpired,
  } = params;
  const { signal, isCurrent } = lifecycleGuard;

  if (!options.supplementalMfa) {
    return {
      success: false,
      error: 'Additional verification is required to reset your password.',
    };
  }
  if (!options.e2eeReset || options.acknowledgeDataLoss !== true) {
    return {
      success: false,
      error:
        'Please acknowledge that resetting your encryption keys will permanently erase encrypted message history.',
    };
  }
  const problem = passwordProblem(newPassword);
  if (problem) return { success: false, error: problem };

  const keysResponse = await apiFetch('/api/v1/users/me/keys', { signal });
  assertPasswordChangeCurrent(isCurrent);
  if (!keysResponse.ok) {
    const raw: unknown = await keysResponse.json().catch(() => null);
    assertPasswordChangeCurrent(isCurrent);
    return buildRefusalResult(keysResponse.status, raw);
  }
  const keysBody: unknown = await keysResponse.json().catch(() => null);
  assertPasswordChangeCurrent(isCurrent);
  const place = nextCredential(keysBody, e2eeService.getSessionKeys()?.credentialDescriptor);
  const fresh: NewAccountKey = await newAccountKey(newPassword, place.realm, place.generation);
  assertPasswordChangeCurrent(isCurrent);

  const { nuclearReset } = await import('../../services/system/resetService');
  assertPasswordChangeCurrent(isCurrent);

  preferencesSyncService.stopWatching();
  savedGifsSyncService.stopWatching();
  friendOrgSyncService.stopWatching();
  linkPreviewPolicySyncService.pauseForRotation();
  let failedClosed = false;

  try {
    const body: Record<string, unknown> = {
      ...fresh.fields,
      new_password: fresh.credential.auth,
      account_key_generation: place.accountKeyGeneration,
      forgot_password: true,
      e2ee_reset: true,
      acknowledge_data_loss: true,
      supplemental_mfa: options.supplementalMfa,
    };
    if (mfaCode) body.mfa_code = mfaCode;
    if (options.secondaryChallengeId) body.secondary_challenge_id = options.secondaryChallengeId;
    if (options.secondaryMfa) body.secondary_mfa = options.secondaryMfa;

    let response: Response;
    try {
      response = await apiFetch('/api/v1/users/me/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } catch {
      assertPasswordChangeCurrent(isCurrent);
      failedClosed = true;
      return failClosedToReauth(isCurrent, nuclearReset);
    }
    assertPasswordChangeCurrent(isCurrent);

    if (response.status === 401) {
      onSessionExpired();
      return { success: false, error: 'Session expired' };
    }
    if (!response.ok) {
      const raw: unknown = await response.json().catch(() => null);
      assertPasswordChangeCurrent(isCurrent);
      return buildRefusalResult(response.status, raw);
    }

    let continuation: ContinuationPair | null = null;
    try {
      const raw: unknown = await response.json();
      assertPasswordChangeCurrent(isCurrent);
      continuation = parseContinuationPair(asRecord(raw));
    } catch {
      assertPasswordChangeCurrent(isCurrent);
      failedClosed = true;
      return failClosedToReauth(isCurrent, nuclearReset);
    }

    const adoption = await adoptContinuationOrFailClosed(
      continuation,
      lifecycle,
      adoptionGeneration,
      serverSelection,
      isCurrent,
      nuclearReset
    );
    if (adoption.failClosed) {
      failedClosed = true;
      return adoption.failClosed;
    }

    const failClosed = await reinitE2EEOrFailClosed(fresh, lifecycleGuard, isCurrent, nuclearReset);
    if (failClosed) {
      failedClosed = true;
      return failClosed;
    }
    assertPasswordChangeCurrent(isCurrent);

    await persistAdoptedSessionKeys(adoption.owner);
    assertPasswordChangeCurrent(isCurrent);
    await rememberChangedAccount(user, serverSelection);
    assertPasswordChangeCurrent(isCurrent);

    return { success: true };
  } finally {
    if (!failedClosed && isCurrent()) {
      preferencesSyncService.startWatching('refresh-before-save');
      savedGifsSyncService.startWatching();
      friendOrgSyncService.startWatching();
      void linkPreviewPolicySyncService.resumeAfterRotation();
    }
  }
}

function syncEmailVerified(user: UserProfile): void {
  // The subscription below applies the gate once the server's policy is known.
  if (isEmailGateUndecided(user)) return;
  const { emailPolicy } = selectEffectiveRegistrationPolicy(useClientConfigStore.getState());
  if (
    typeof user.email_verified === 'boolean' ||
    user.has_email === false ||
    emailPolicy === 'disabled'
  ) {
    useAuthStore.getState().setEmailVerified(isEmailVerificationGateSatisfied(user, emailPolicy));
  }
}

function syncUserAuthFlags(user: UserProfile | undefined): void {
  if (!user) return;
  syncEmailVerified(user);
  if (typeof user.mfa_setup_required === 'boolean') {
    useAuthStore.getState().setMfaSetupRequired(user.mfa_setup_required);
  }
}

export const useUserStore = wrapStore(
  create<UserState>()(
    devtools(
      (set, get) => ({
        user: null,
        isLoading: false,
        error: null,
        passwordChangeOutcome: null,

        fetchUser: async (guard) => {
          if (!isHydrationLifecycleCurrent(guard)) return;
          const pendingFetch = activeUserFetch;
          if (pendingFetch?.promise && isSameAuthLifecycle(pendingFetch.authSnapshot)) {
            attachUserFetchWaiter(pendingFetch, guard);
            await pendingFetch.promise;
            return;
          }
          const lifecycle = beginUserFetch(guard);
          const isCurrent = (): boolean => isUserFetchCurrent(lifecycle);
          set({ isLoading: true, error: null });

          const requestPromise = (async () => {
            try {
              const response = await apiFetch('/api/v1/users/me', {
                signal: lifecycle.controller.signal,
              });
              if (!isCurrent()) return;

              if (response.status === 401) {
                // Token expired and refresh failed. apiClient.handleRefreshFailure
                // (inside apiFetch) already made the rememberMe-aware disk decision
                // — do NOT also call electron.clearTokens() here, which would wipe a
                // "Remember Me" session unconditionally on a transient 401 (#1768).
                useAuthStore.getState().clearAccessToken();
                set({ user: null, isLoading: false, error: null });
                return;
              }

              if (!response.ok) {
                const data = await response.json();
                if (!isCurrent()) return;
                throw new Error(data.error || 'Failed to fetch user');
              }

              const data = await response.json();
              if (!isCurrent()) return;
              if (typeof data.user?.id === 'string') {
                cancelPasswordChangeForDifferentAccount(data.user.id);
              }
              set({ user: data.user, isLoading: false });

              // Sync email_verified and mfa_setup_required to authStore so route guards reflect DB state
              syncUserAuthFlags(data.user);
            } catch (error) {
              if (!isCurrent()) return;
              set({
                error: error instanceof Error ? error.message : 'Failed to fetch user',
                isLoading: false,
              });
            } finally {
              finishUserFetch(lifecycle);
            }
          })();

          lifecycle.promise = requestPromise;
          await requestPromise;
        },

        setUser: (user: UserProfile) => {
          cancelActiveUserFetch();
          cancelPasswordChangeForDifferentAccount(user.id);
          set({ user, isLoading: false, error: null });
        },

        setPasswordChangeOutcome: (passwordChangeOutcome) => set({ passwordChangeOutcome }),

        clearUser: () => {
          cancelActiveUserFetch();
          cancelActivePasswordChange();
          set({ user: null, isLoading: false, error: null, passwordChangeOutcome: null });
        },

        logout: async () => {
          resetPostLoginHydrationLifecycle();
          cancelActiveUserFetch();
          cancelActivePasswordChange();
          // Stop syncing preferences and saved GIFs before tearing down
          preferencesSyncService.stopWatching();
          savedGifsSyncService.stopWatching();
          friendOrgSyncService.stopWatching();
          presenceOverrideSyncService.reset();
          linkPreviewPolicySyncService.reset();
          void import('../../services/system/connectionVaultSync').then(
            ({ connectionVaultSyncService }) => connectionVaultSyncService.reset()
          );
          // Stop the mute-prefs expiry sweep timer and clear any in-memory
          // prefs so the next user's session doesn't inherit the previous
          // user's mute list.
          stopExpirySweep();
          useNotificationPrefsStore.getState().clearAll();
          // Reset sync suppression flag in case Settings was open during logout.
          // STATIC import of the leaf colorSyncSuppression module — do NOT revert
          // to a dynamic `import('../ui/settingsStore')`: that unawaited import raced
          // vitest worker teardown (EnvironmentTeardownError loading overlayColors
          // via settingsStore's static import). See colorSyncSuppression.ts.
          setSyncSuppressed(false);
          e2eeService.clearKeys();

          // Disconnect WebSocket FIRST so the server receives the close frame
          // and broadcasts offline presence while the connection is still healthy.
          getWebSocketService().disconnect();

          try {
            // Main process handles logout API call (it holds the refresh token)
            if (globalThis.electron?.logout) {
              await globalThis.electron.logout({
                accessToken: useAuthStore.getState().accessToken ?? undefined,
              });
            }
          } catch (error) {
            console.error('Logout API error:', errorMessage(error));
          }

          // Nuclear reset: login screen will appear, so wipe everything
          const { nuclearReset } = await import('../../services/system/resetService');
          nuclearReset();
        },

        updateProfile: async (updates: UpdateProfileData) => {
          // Fence the entire PATCH lifecycle against both server switches and
          // same-server account switches so a delayed 401 or 200 can never
          // mutate or tear down a successor session.
          const lifecycle = captureAuthLifecycle();
          const serverSelection = captureRuntimeServerSelection();
          const isCurrent = () =>
            isSameAuthLifecycle(lifecycle) && runtimeServerSelectionIsCurrent(serverSelection);

          const response = await apiFetch('/api/v1/users/me', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(updates),
          });
          if (!runtimeServerSelectionIsCurrent(serverSelection)) {
            void response.body?.cancel().catch(() => undefined);
            return;
          }

          if (response.status === 401) {
            // Same-session 401s already caused apiFetch to call clearAccessToken()
            // (advancing authGeneration while leaving accessToken null), so only
            // suppress when a successor session holds a live accessToken.
            if (!isSameAuthLifecycle(lifecycle) && useAuthStore.getState().accessToken !== null) {
              void response.body?.cancel().catch(() => undefined);
              return;
            }
            // Disk-token fate already decided by handleRefreshFailure
            // (rememberMe-aware); do NOT wipe persisted tokens here (#1768).
            useAuthStore.getState().clearAccessToken();
            set({ user: null, isLoading: false, error: null });
            throw new Error('Session expired');
          }

          if (!isCurrent()) {
            void response.body?.cancel().catch(() => undefined);
            return;
          }

          const text = await response.text();
          if (!isCurrent()) return;
          let data;
          try {
            data = JSON.parse(text);
          } catch {
            throw new Error(
              'Server returned an unexpected response. Make sure the backend is running the latest version.'
            );
          }

          if (!response.ok) {
            throw new Error(data.error || 'Failed to update profile');
          }

          set({ user: data.user });

          // Notify other clients via WebSocket so their cached user info updates
          getWebSocketService().sendProfileUpdate();
        },

        changePassword: async (
          currentPassword: string,
          newPassword: string,
          mfaCode?: string,
          options?: ChangePasswordHardeningOptions
        ) => {
          const initiatingUserId = get().user?.id;
          if (!hasAuthenticatedUser(initiatingUserId)) {
            return { success: false, error: 'Session expired' };
          }
          // #2415: the CAS owner for continuation adoption, captured BEFORE the
          // rotating POST so a successor lifecycle can never be clobbered.
          const adoptionGeneration = useAuthStore.getState().authGeneration;
          // Pin the origin for the whole flow so the continuation credentials can
          // only ever be persisted under the server that minted them.
          const context = captureApiRequestContext();
          const { serverSelection } = context;
          await warmMachineId(serverSelection.apiBase);

          // The wait above is long enough for another sign-in to finish.
          if (!isPasswordChangeSessionCurrent(adoptionGeneration, serverSelection)) {
            return { success: false, error: PASSWORD_CHANGE_CANCELLED };
          }

          const lifecycle = beginPasswordChange(initiatingUserId);
          const releaseHold = holdForCredentialChange();
          let policyPaused = false;
          const isCurrent = (): boolean =>
            activePasswordChange === lifecycle &&
            !lifecycle.controller.signal.aborted &&
            get().user?.id === initiatingUserId;
          const lifecycleGuard = {
            signal: lifecycle.controller.signal,
            isCurrent,
          };
          try {
            if (options?.forgotPassword) {
              return await submitForgotPasswordReset({
                newPassword,
                mfaCode,
                options,
                lifecycle,
                lifecycleGuard,
                adoptionGeneration,
                serverSelection,
                user: get().user,
                onSessionExpired: () => {
                  useAuthStore.getState().clearAccessToken();
                  set({ user: null, isLoading: false, error: null });
                },
              });
            }

            // Steps 1 and 2: Fetch current E2EE keys from the server,
            // and re-wrap the private key under the new password
            const opened = await prepareNewWrap(
              currentPassword,
              newPassword,
              context,
              lifecycleGuard
            );
            if ('error' in opened) return { success: false, error: opened.error };
            const { currentAuth, next, accountKeyGeneration } = opened;

            // Build the replacement override ciphertext with the NEW
            // password-derived preferences key without mutating the live E2EE
            // service. The server CASes this document in the same transaction
            // as the password/key rotation, so success can never strand
            // old-key ciphertext.
            const overrideState = usePresenceOverrideStore.getState();
            const presenceOverrideSnapshot = parsePresenceOverrides({
              v: 1,
              excludedUserIds: [...overrideState.excludedUserIds],
            });
            const presenceOverrideEncryptedData = await encryptBlob(
              presenceOverrideSnapshot,
              next.credential.prefs
            );
            assertPasswordChangeCurrent(isCurrent);

            // Pre-load the reset primitive BEFORE the irreversible password POST so the
            // fail-closed path (reinitE2EEOrFailClosed) has NO await: a chunk-load failure
            // surfaces here — before the change commits — instead of leaving a committed
            // change unable to fail closed (CWE-693), and the teardown can check the
            // lifecycle synchronously with no window for a newer login to slip in (which
            // would otherwise get its notice clobbered). The dynamic import is required —
            // resetService imports userStore, so a static import would cycle (coderabbit).
            const { nuclearReset } = await import('../../services/system/resetService');

            // Quiesce the domain sync watchers for the rotation window (#2200
            // review, Codex P2): a debounced old-key push landing after the
            // server commit would overwrite an atomically rotated row. The
            // finally block restarts them only while this session is still
            // current (account teardown owns them otherwise). startWatching is
            // idempotent (it stops first), so early-return paths are safe.
            // Accepted residual: a local edit that is not uploaded yet (inside its
            // ≤3s debounce, or a preferences upload that waits for a retry) stays
            // local-only until the user's next edit of that domain (no data loss — the store keeps it; the rotation pushes
            // the authoritative SERVER state). The alternative — letting the
            // debounce fire — is the old-key-overwrite race this quiesce
            // exists to close.
            preferencesSyncService.stopWatching();
            savedGifsSyncService.stopWatching();
            friendOrgSyncService.stopWatching();

            linkPreviewPolicySyncService.pauseForRotation();
            void import('../../services/system/connectionVaultSync').then(
              ({ connectionVaultSyncService }) => connectionVaultSyncService.pauseForRotation()
            );
            policyPaused = true;

            // Step 3: atomic submission with retry-once + ambiguity
            // reconciliation lives in submitAtomicPasswordChange (#2200).
            const submit = await submitAtomicPasswordChange({
              currentAuth,
              next,
              accountKeyGeneration,
              mfaCode,
              secondaryChallengeId: options?.secondaryChallengeId,
              secondaryMfa: options?.secondaryMfa,
              presenceOverrideEncryptedData,
              presenceOverrideExpectedVersion: overrideState.appliedVersion,
              signal: lifecycle.controller.signal,
              isCurrent,
              onSessionExpired: () => {
                useAuthStore.getState().clearAccessToken();
                set({ user: null, isLoading: false, error: null });
              },
            });
            if (submit.kind === 'terminal') return submit.result;

            // #2422: a committed-but-unreadable 2xx. The change is committed but its
            // body (the #2397 continuation pair, sync versions) could not be read, so
            // the session cannot self-repair — fail closed to re-auth BEFORE reinit.
            // failClosedToReauth's nuclearReset clears old-key custody and flips
            // isCurrent() false, so the finally leaves the sync watchers stopped.
            // Both arms are committed-with-no-usable-pair: `committed-unreadable`
            // could not read the body, `committed-ambiguous` never had one (the
            // POST failed in transport and the commit was inferred). Neither can
            // self-repair, and the old-key repush the ambiguous arm used to run is
            // unreachable now that the fence rejects the pre-change token.
            if (submit.kind === 'committed-unreadable' || submit.kind === 'committed-ambiguous') {
              return failClosedToReauth(isCurrent, nuclearReset);
            }

            // #2415: adopt the continuation pair BEFORE any follow-up network call.
            const adoption = await adoptContinuationOrFailClosed(
              submit.continuation,
              lifecycle,
              adoptionGeneration,
              serverSelection,
              isCurrent,
              nuclearReset
            );
            if (adoption.failClosed) return adoption.failClosed;

            // Drafts that this launch has not loaded yet need the old key.
            await rehydrateEncryptedDrafts({ isCurrent });
            if (!isCurrent()) return failClosedToReauth(isCurrent, nuclearReset);

            // Re-initialize E2EE with the new password. The password POST above already
            // committed, so a teardown during the derivation (E2EEInitTeardownError, #2337)
            // is NOT retryable — reinitE2EEOrFailClosed fails closed with an honest re-auth
            // notice rather than the misleading "Password change was cancelled" (#2333
            // salvage). Returns non-null only on that fail-closed path.
            const failClosed = await reinitE2EEOrFailClosed(
              next,
              lifecycleGuard,
              isCurrent,
              nuclearReset
            );
            if (failClosed) return failClosed;
            assertPasswordChangeCurrent(isCurrent);

            // #2415: the reinit above derived a NEW keyset, so the keychain blob
            // is stale by construction. Re-persist under the owner minted by the
            // adoption's storeRefreshToken — AFTER reinit, because the new keys do
            // not exist until it runs.
            await persistAdoptedSessionKeys(adoption.owner);
            assertPasswordChangeCurrent(isCurrent);
            await rememberChangedAccount(get().user, serverSelection);
            assertPasswordChangeCurrent(isCurrent);
            await repersistDraftsUnderLiveKey();
            assertPasswordChangeCurrent(isCurrent);

            // Only `committed` and `committed-skew` reach here — the ambiguous and
            // unreadable arms fail closed above. The former refetch-under-the-new-key
            // branch went with them: it could not have run on a fenced token.
            usePresenceOverrideStore
              .getState()
              .apply(presenceOverrideSnapshot.excludedUserIds, submit.presenceOverrideVersion);

            const skewFailure = await repushSkewedSyncDomainsIfNeeded(
              submit,
              lifecycle.controller.signal,
              isCurrent
            );
            if (skewFailure) return skewFailure;

            return { success: true };
          } catch (error) {
            return passwordChangeFailure(error, isCurrent);
          } finally {
            // Restart the quiesced watchers only for the still-current session
            // (checked BEFORE finishPasswordChange nulls the lifecycle); a
            // superseded/aborted change leaves them to account teardown.
            if (isCurrent()) {
              preferencesSyncService.startWatching('refresh-before-save');
              savedGifsSyncService.startWatching();
              friendOrgSyncService.startWatching();
              if (policyPaused) {
                void linkPreviewPolicySyncService.resumeAfterRotation().catch(() => {
                  console.warn(
                    'Could not refresh encrypted link preview settings after password change'
                  );
                });
                void import('../../services/system/connectionVaultSync')
                  .then(({ connectionVaultSyncService }) =>
                    connectionVaultSyncService.resumeAfterRotation()
                  )
                  .catch(() => {
                    console.warn(
                      'Could not refresh encrypted connection backup after password change'
                    );
                  });
              }
            }
            finishPasswordChange(lifecycle);
            releaseHold();
          }
        },
      }),
      { name: 'UserStore' }
    )
  )
);

// Apply the email gate again when the server's policy arrives or changes after the profile.
useClientConfigStore.subscribe((state, previous) => {
  if (
    state.serviceDescriptor === null ||
    (previous.serviceDescriptor !== null &&
      selectEffectiveRegistrationPolicy(state).emailPolicy ===
        selectEffectiveRegistrationPolicy(previous).emailPolicy)
  ) {
    return;
  }
  const { user } = useUserStore.getState();
  if (user && useAuthStore.getState().accessToken) syncEmailVerified(user);
});

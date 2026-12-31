import type { CredentialOwner, RestoreSessionResult } from '../../../main/ipcContract';
import { E2EEInitTeardownError } from '../../services/e2ee/e2eeErrors';
import { e2eeService } from '../../services/e2ee/e2eeService';
import { bootConnection, type BootConnection } from '../../services/system/bootConnection';
import { clientConfigService } from '../../services/system/clientConfigService';
import { settleRestoredSession } from '../../services/auth/credentialSession';
import { hydratePostLogin } from '../../services/system/postLoginHydration';
import {
  captureRuntimeServerSelection,
  getApiBase,
  onRuntimeServerSelectionChange,
  runtimeServerSelectionIsCurrent,
  setRuntimeServerBase,
  type RuntimeServerSelection,
} from '../../services/system/runtimeServerBase';
import { normalizeTokenOrigin, useAuthStore } from '../../stores/auth/authStore';
import { useE2EEStore } from '../../stores/auth/e2eeStore';
import { useUserStore } from '../../stores/auth/userStore';
import {
  selectEffectiveRegistrationPolicy,
  useClientConfigStore,
} from '../../stores/ui/clientConfigStore';
import { errorMessage } from '../runtime/redactError';
import { runRecoveryModule } from '../runtime/runRecoveryModule';

type ElectronBridge = NonNullable<typeof globalThis.electron>;

/**
 * True when `owner` is a valid positive safe integer custody owner ID.
 */
export function isValidCredentialOwner(owner: unknown): owner is CredentialOwner {
  return typeof owner === 'number' && Number.isSafeInteger(owner) && owner > 0;
}

/**
 * Strictly validate a restored session's `apiBase` as a canonical HTTP(S) origin
 * with no credentials, path, query, or fragment. In `connection` mode the origin
 * must match the boot-immutable connection identity.
 */
export function validateRestoredApiBase(apiBase: unknown, boot: BootConnection): string | null {
  if (boot.mode === 'unavailable') return null;
  if (typeof apiBase !== 'string' || apiBase.length === 0) return null;

  let parsed: URL;
  try {
    parsed = new URL(apiBase);
  } catch {
    return null;
  }

  const validScheme = parsed.protocol === 'https:' || parsed.protocol === 'http:';
  const validPath = parsed.pathname === '' || parsed.pathname === '/';
  if (
    !validScheme ||
    !validPath ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return null;
  }

  const origin = parsed.origin;
  if (normalizeTokenOrigin(origin) !== origin) return null;

  if (boot.mode === 'connection') {
    const bootOrigin = normalizeTokenOrigin(boot.identity.apiOrigin);
    if (bootOrigin === null || origin !== bootOrigin) return null;
  }
  return origin;
}

async function runGracefulResetIfCurrent(isCurrent: () => boolean): Promise<void> {
  if (!isCurrent()) return;
  await runRecoveryModule(
    () => import('../../services/system/resetService'),
    (m) => m.gracefulReset(),
    'gracefulReset'
  );
}

async function clearRejectedRestoredCredential(
  electron: ElectronBridge,
  credentialOwner: CredentialOwner | null,
  isCurrent: () => boolean
): Promise<void> {
  if (!isCurrent()) return;

  if (credentialOwner !== null && typeof electron.clearTokensIfOwner === 'function') {
    await Promise.resolve(electron.clearTokensIfOwner(credentialOwner)).catch((err) => {
      console.warn('Failed to clear rejected restored credential:', errorMessage(err));
    });
  } else if (isCurrent()) {
    // Login-side: the user lands logged out at cold start and signs in next, so
    // a deep link queued before any window existed must survive (#2363).
    await (electron.clearTokens?.({ keepDeepLinks: true }) ?? Promise.resolve()).catch((err) => {
      console.warn('Failed to clear rejected restored credential:', errorMessage(err));
    });
  }

  await runGracefulResetIfCurrent(isCurrent);
}

type KeyRestoreOutcome = 'ready' | 'pending_unlock' | 'superseded';

async function restoreStoredE2EEKeysFenced(
  result: RestoreSessionResult,
  sinceEpoch: number | null,
  isCurrent: () => boolean
): Promise<KeyRestoreOutcome> {
  if (result.pendingE2EEUnlock === true || !result.e2eeKeys) {
    return 'pending_unlock';
  }

  const controller = new AbortController();
  const abortIfSuperseded = (): void => {
    if (!isCurrent()) controller.abort();
  };
  const unsubAuth = useAuthStore.subscribe(abortIfSuperseded);
  const unsubServer = onRuntimeServerSelectionChange(abortIfSuperseded);
  const guard = { signal: controller.signal, isCurrent };

  try {
    await e2eeService.initializeFromStoredKeys(result.e2eeKeys, guard, sinceEpoch ?? undefined);
    if (!isCurrent()) return 'superseded';
    console.debug('E2EE service restored from stored session keys');
    return 'ready';
  } catch (err) {
    if (err instanceof E2EEInitTeardownError || !isCurrent()) {
      console.debug('E2EE restore superseded/torn down (benign):', errorMessage(err));
      return 'superseded';
    }
    console.warn(
      'Failed to restore E2EE keys — E2EE features will require re-login:',
      errorMessage(err)
    );
    return 'pending_unlock';
  } finally {
    unsubAuth();
    unsubServer();
  }
}

interface RestoreContext {
  boot: BootConnection;
  initialAuthGeneration: number;
  initialE2EETeardownEpoch: number | null;
  activeServerSelection: RuntimeServerSelection;
  isCurrent: () => boolean;
}

function createRestoreContext(): RestoreContext {
  const boot = bootConnection();
  const initialAuthGeneration = useAuthStore.getState().authGeneration;
  const initialE2EETeardownEpoch = e2eeService.captureTeardownEpoch?.() ?? null;
  const ctx: RestoreContext = {
    boot,
    initialAuthGeneration,
    initialE2EETeardownEpoch,
    activeServerSelection: captureRuntimeServerSelection(),
    isCurrent: () => {
      const auth = useAuthStore.getState();
      const tornDown =
        initialE2EETeardownEpoch !== null &&
        e2eeService.wasTornDownSince?.(initialE2EETeardownEpoch) === true;
      return (
        !tornDown &&
        auth.authGeneration === initialAuthGeneration &&
        auth.accessToken === null &&
        runtimeServerSelectionIsCurrent(ctx.activeServerSelection)
      );
    },
  };
  return ctx;
}

function bindLegacyServerBase(validatedApiBase: string, ctx: RestoreContext): boolean {
  if (ctx.boot.mode === 'legacy') {
    if (!ctx.isCurrent()) return false;
    if (getApiBase() !== validatedApiBase) {
      setRuntimeServerBase(validatedApiBase);
      // Immediately advance the snapshot so this restore does not self-invalidate.
      ctx.activeServerSelection = captureRuntimeServerSelection();
      void clientConfigService.resetAndRefreshRuntimeServer?.();
    }
  }
  return normalizeTokenOrigin(getApiBase()) === validatedApiBase;
}

interface ValidatedRestore {
  credentialOwner: CredentialOwner;
  apiBase: string;
  accessToken: string;
}

async function validateAndBindRestore(
  electron: ElectronBridge,
  result: RestoreSessionResult,
  ctx: RestoreContext
): Promise<ValidatedRestore | null> {
  if (result.status !== 'restored' || !result.accessToken) {
    // Session cannot be restored — clear content stores but keep disk tokens.
    console.warn('[App] Session restore failed:', result.status);
    await runGracefulResetIfCurrent(ctx.isCurrent);
    return null;
  }

  if (!isValidCredentialOwner(result.credentialOwner)) {
    console.warn('[App] Session restore rejected: missing credential owner');
    await clearRejectedRestoredCredential(electron, null, ctx.isCurrent);
    return null;
  }

  const credentialOwner = result.credentialOwner;
  const validatedApiBase = validateRestoredApiBase(result.apiBase, ctx.boot);
  if (validatedApiBase === null) {
    console.warn('[App] Session restore rejected: invalid or mismatched service origin');
    await clearRejectedRestoredCredential(electron, credentialOwner, ctx.isCurrent);
    return null;
  }

  if (!bindLegacyServerBase(validatedApiBase, ctx)) {
    if (ctx.isCurrent()) {
      console.warn('[App] Session restore rejected: service origin binding failed');
      await clearRejectedRestoredCredential(electron, credentialOwner, ctx.isCurrent);
    }
    return null;
  }

  return { credentialOwner, apiBase: validatedApiBase, accessToken: result.accessToken };
}

/**
 * Runs `settleRestoredSession` once, when the profile is loaded and this window is shown: the
 * main process may ask about the server's identity, and only for the connection in front.
 */
function settleWhenShown(
  keys: NonNullable<RestoreSessionResult['e2eeKeys']>,
  admittedGen: number,
  selection: RuntimeServerSelection
): void {
  const stop = (): void => {
    document.removeEventListener('visibilitychange', check);
    unsubUser();
    unsubAuth();
  };
  const check = (): void => {
    if (
      useAuthStore.getState().authGeneration !== admittedGen ||
      !runtimeServerSelectionIsCurrent(selection)
    ) {
      stop();
      return;
    }
    const { user } = useUserStore.getState();
    if (!user || document.visibilityState !== 'visible') return;
    stop();
    const { emailPolicy } = selectEffectiveRegistrationPolicy(useClientConfigStore.getState());
    void settleRestoredSession(user, keys, emailPolicy, selection);
  };
  const unsubUser = useUserStore.subscribe(check);
  const unsubAuth = useAuthStore.subscribe(check);
  document.addEventListener('visibilitychange', check);
  check();
}

async function commitAndHydrateRestore(
  result: RestoreSessionResult,
  validated: ValidatedRestore,
  pendingE2EEUnlock: boolean,
  ctx: RestoreContext
): Promise<void> {
  // Single synchronous commit tick: verify supersession and bound origin again
  // immediately before publishing rememberMe, needsSSOUnlock, and authLifecycle.
  if (!ctx.isCurrent() || normalizeTokenOrigin(getApiBase()) !== validated.apiBase) {
    return;
  }

  const authStore = useAuthStore.getState();
  if (typeof result.rememberMe === 'boolean') {
    authStore.setRememberMe(result.rememberMe);
  }
  const unlockOwner = pendingE2EEUnlock ? validated.credentialOwner : undefined;
  useE2EEStore.getState().setNeedsSSOUnlock(pendingE2EEUnlock, unlockOwner);

  const admittedGen = authStore.beginAuthLifecycleIfCurrent(
    ctx.initialAuthGeneration,
    validated.accessToken,
    result.sessionId ?? null,
    validated.apiBase
  );
  if (admittedGen === null || pendingE2EEUnlock) return;

  if (
    useAuthStore.getState().authGeneration !== admittedGen ||
    !runtimeServerSelectionIsCurrent(ctx.activeServerSelection)
  ) {
    return;
  }

  try {
    await hydratePostLogin();
  } catch (err) {
    console.warn('Post-login hydration failed during session restore:', errorMessage(err));
  }
  if (result.e2eeKeys) settleWhenShown(result.e2eeKeys, admittedGen, ctx.activeServerSelection);
}

/**
 * Restore a remembered or session-only session at startup.
 *
 * Guarantees:
 * - Fails closed on `unavailable` boot mode, missing/invalid/mismatched `apiBase`,
 *   or invalid `credentialOwner` without mutating auth/E2EE stores or hydrating.
 * - Binds the runtime server base (in legacy mode) or verifies boot-immutable
 *   equality (in connection mode) before initializing E2EE keys and publishing auth.
 * - Fences concurrent sign-in, logout, E2EE teardown, or server switches across
 *   every await so late results never overwrite active state or reset a new login.
 */
export async function runStartupSessionRestore(electron: ElectronBridge): Promise<void> {
  const ctx = createRestoreContext();

  if (ctx.boot.mode === 'unavailable') {
    await runGracefulResetIfCurrent(ctx.isCurrent);
    return;
  }
  if (!electron.restoreSession) return;

  let result: RestoreSessionResult;
  try {
    result = await electron.restoreSession();
  } catch (err) {
    console.warn('[App] Session restore failed:', errorMessage(err));
    await runGracefulResetIfCurrent(ctx.isCurrent);
    return;
  }
  if (!ctx.isCurrent()) return;

  const validated = await validateAndBindRestore(electron, result, ctx);
  if (validated === null) return;

  const keyOutcome = await restoreStoredE2EEKeysFenced(
    result,
    ctx.initialE2EETeardownEpoch,
    ctx.isCurrent
  );
  if (keyOutcome === 'superseded') return;

  await commitAndHydrateRestore(result, validated, keyOutcome === 'pending_unlock', ctx);
}

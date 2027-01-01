import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { API_BASE } from '@/renderer/config';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useE2EEStore } from '@/renderer/stores/auth/e2eeStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { E2EEInitTeardownError } from '@/renderer/services/e2ee/e2eeErrors';
import {
  beginPostLoginHydrationGuard,
  resetPostLoginHydrationLifecycle,
} from '@/renderer/services/system/postLoginHydrationLifecycle';

const mockGracefulReset = vi.fn().mockResolvedValue(undefined);
const mockHydratePostLogin = vi.fn().mockResolvedValue(undefined);
const mockResetAndRefreshRuntimeServer = vi.fn().mockResolvedValue(undefined);
const mockInitializeFromStoredKeys = vi.fn().mockResolvedValue(undefined);
const mockSettleRestoredSession = vi.fn().mockResolvedValue(undefined);
let teardownEpoch = 0;

vi.mock('@/renderer/services/auth/credentialSession', () => ({
  settleRestoredSession: (...args: unknown[]) => mockSettleRestoredSession(...args),
}));
vi.mock('@/renderer/services/system/resetService', () => ({
  gracefulReset: () => mockGracefulReset(),
}));
vi.mock('@/renderer/services/system/postLoginHydration', () => ({
  hydratePostLogin: () => mockHydratePostLogin(),
}));
vi.mock('@/renderer/services/system/clientConfigService', () => ({
  clientConfigService: {
    resetAndRefreshRuntimeServer: () => mockResetAndRefreshRuntimeServer(),
  },
}));
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    initializeFromStoredKeys: (...args: unknown[]) => mockInitializeFromStoredKeys(...args),
    captureTeardownEpoch: () => teardownEpoch,
    wasTornDownSince: (epoch: number) => teardownEpoch !== epoch,
  },
}));

import { apiFetch } from '@/renderer/services/system/apiClient';
import {
  _resetBootConnectionForTesting,
  bootConnection,
} from '@/renderer/services/system/bootConnection';
import {
  getApiBase,
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import {
  isValidCredentialOwner,
  runStartupSessionRestore,
  validateRestoredApiBase,
} from '@/renderer/utils/auth/sessionRestore';

const SELF_HOSTED_ORIGIN = 'https://selfhosted.example';
const OTHER_ORIGIN = 'https://other.example';
const VALID_E2EE_KEYS = {
  wrappingKeyBase64: 'wk',
  preferencesKeyBase64: 'pk',
  wrappedPrivateKeyBase64: 'wpk', // pragma: allowlist secret
};

function makeElectronBridge(overrides: Partial<NonNullable<typeof globalThis.electron>> = {}) {
  return {
    restoreSession: vi.fn(),
    clearTokens: vi.fn().mockResolvedValue(undefined),
    clearTokensIfOwner: vi.fn().mockResolvedValue(true),
    ...overrides,
  } as unknown as NonNullable<typeof globalThis.electron>;
}

describe('sessionRestoreBinding (Security#17 / VULN-008, VULN-090, VULN-091)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    teardownEpoch = 0;
    _resetBootConnectionForTesting();
    resetRuntimeServerBase();
    resetPostLoginHydrationLifecycle();
    useAuthStore.getState().clearAccessToken();
    useAuthStore.getState().setRememberMe(true);
    useE2EEStore.getState().reset();
    mockInitializeFromStoredKeys.mockResolvedValue(undefined);
    mockHydratePostLogin.mockResolvedValue(undefined);
    mockGracefulReset.mockResolvedValue(undefined);
    mockResetAndRefreshRuntimeServer.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetPostLoginHydrationLifecycle();
    resetRuntimeServerBase();
    _resetBootConnectionForTesting();
  });

  describe('validators', () => {
    it('validates positive safe-integer credential owners only', () => {
      expect(isValidCredentialOwner(1)).toBe(true);
      expect(isValidCredentialOwner(42)).toBe(true);
      expect(isValidCredentialOwner(0)).toBe(false);
      expect(isValidCredentialOwner(-5)).toBe(false);
      expect(isValidCredentialOwner(1.5)).toBe(false);
      expect(isValidCredentialOwner(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
      expect(isValidCredentialOwner('42')).toBe(false);
      expect(isValidCredentialOwner(null)).toBe(false);
    });

    it('accepts only canonical HTTP(S) origins without creds, path, query, or fragment', () => {
      const legacy = { mode: 'legacy' as const };
      expect(validateRestoredApiBase(SELF_HOSTED_ORIGIN, legacy)).toBe(SELF_HOSTED_ORIGIN);
      expect(validateRestoredApiBase(`${SELF_HOSTED_ORIGIN}/`, legacy)).toBe(SELF_HOSTED_ORIGIN);
      expect(validateRestoredApiBase('http://localhost:8080', legacy)).toBe(
        'http://localhost:8080'
      );

      expect(validateRestoredApiBase(undefined, legacy)).toBeNull();
      expect(validateRestoredApiBase('', legacy)).toBeNull();
      expect(validateRestoredApiBase('javascript:alert(1)', legacy)).toBeNull();
      expect(validateRestoredApiBase('file:///tmp/x', legacy)).toBeNull();
      expect(validateRestoredApiBase('https://user:pass@selfhosted.example', legacy)).toBeNull(); // pragma: allowlist secret -- trufflehog:ignore
      expect(validateRestoredApiBase('https://selfhosted.example/api', legacy)).toBeNull();
      expect(validateRestoredApiBase('https://selfhosted.example?a=1', legacy)).toBeNull();
      expect(validateRestoredApiBase('https://selfhosted.example#frag', legacy)).toBeNull();
      expect(validateRestoredApiBase('not-a-url', legacy)).toBeNull();
    });

    it('enforces exact identity match in connection mode and rejects unavailable mode', () => {
      const conn = {
        mode: 'connection' as const,
        identity: {
          connectionId: 'abcdefghijklmnopqrstuv',
          generation: 1,
          serviceId: 'selfhost-0123456789abcdef',
          apiOrigin: SELF_HOSTED_ORIGIN,
          kind: 'selfhost' as const,
        },
      };
      expect(validateRestoredApiBase(SELF_HOSTED_ORIGIN, conn)).toBe(SELF_HOSTED_ORIGIN);
      expect(validateRestoredApiBase(OTHER_ORIGIN, conn)).toBeNull();
      expect(validateRestoredApiBase(API_BASE, conn)).toBeNull();
      expect(validateRestoredApiBase(SELF_HOSTED_ORIGIN, { mode: 'unavailable' })).toBeNull();
    });
  });

  describe('cold self-hosted restore binding (legacy mode)', () => {
    it('binds runtimeApiBase before beginAuthLifecycle and sends zero bearer traffic to default origin', async () => {
      const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const order: string[] = [];
      mockInitializeFromStoredKeys.mockImplementationOnce(async () => {
        order.push(`e2ee:${getApiBase()}`);
      });
      mockHydratePostLogin.mockImplementationOnce(async () => {
        const auth = useAuthStore.getState();
        order.push(`hydrate:${getApiBase()}:${auth.tokenOrigin}`);
        await apiFetch('/api/v1/users/me');
      });

      const electron = makeElectronBridge({
        restoreSession: vi.fn().mockResolvedValue({
          status: 'restored',
          accessToken: 'sh-restored-token',
          sessionId: 'sh-sid',
          apiBase: SELF_HOSTED_ORIGIN,
          rememberMe: true,
          credentialOwner: 7,
          pendingE2EEUnlock: false,
          e2eeKeys: VALID_E2EE_KEYS,
        }),
      });

      await runStartupSessionRestore(electron);

      expect(getApiBase()).toBe(SELF_HOSTED_ORIGIN);
      expect(useAuthStore.getState().tokenOrigin).toBe(SELF_HOSTED_ORIGIN);
      expect(mockResetAndRefreshRuntimeServer).toHaveBeenCalledTimes(1);
      expect(order).toEqual([
        `e2ee:${SELF_HOSTED_ORIGIN}`,
        `hydrate:${SELF_HOSTED_ORIGIN}:${SELF_HOSTED_ORIGIN}`,
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe(`${SELF_HOSTED_ORIGIN}/api/v1/users/me`);
      expect(url.startsWith(API_BASE)).toBe(false);
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer sh-restored-token');
    });

    it('keeps cold CVNet control routed to default API_BASE', async () => {
      const electron = makeElectronBridge({
        restoreSession: vi.fn().mockResolvedValue({
          status: 'restored',
          accessToken: 'cvnet-token',
          sessionId: 'cvnet-sid',
          apiBase: API_BASE,
          rememberMe: true,
          credentialOwner: 11,
          pendingE2EEUnlock: false,
          e2eeKeys: VALID_E2EE_KEYS,
        }),
      });

      await runStartupSessionRestore(electron);

      expect(getApiBase()).toBe(API_BASE);
      expect(useAuthStore.getState().tokenOrigin).toBe(new URL(API_BASE).origin);
      expect(mockResetAndRefreshRuntimeServer).not.toHaveBeenCalled();
      expect(mockHydratePostLogin).toHaveBeenCalledTimes(1);
    });
  });

  describe('identity of the server and the account', () => {
    const user = { id: 'user-1', username: 'me', email: 'me@example.com' };
    const show = (state: DocumentVisibilityState) => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const restore = () =>
      runStartupSessionRestore(
        makeElectronBridge({
          restoreSession: vi.fn().mockResolvedValue({
            status: 'restored',
            accessToken: 'token',
            sessionId: 'sid',
            apiBase: SELF_HOSTED_ORIGIN,
            rememberMe: true,
            credentialOwner: 7,
            pendingE2EEUnlock: false,
            e2eeKeys: VALID_E2EE_KEYS,
          }),
        })
      );
    beforeEach(() => useUserStore.setState({ user: null }));
    afterEach(() => {
      vi.restoreAllMocks();
      useUserStore.setState({ user: null });
    });

    it('settles once, when the profile is there and the window is shown', async () => {
      show('hidden');
      await restore();
      useUserStore.setState({ user: user as never });
      expect(mockSettleRestoredSession).not.toHaveBeenCalled();
      show('visible');
      show('visible');
      expect(mockSettleRestoredSession).toHaveBeenCalledTimes(1);
      expect(mockSettleRestoredSession).toHaveBeenCalledWith(
        user,
        VALID_E2EE_KEYS,
        'required',
        expect.objectContaining({ apiBase: SELF_HOSTED_ORIGIN })
      );
    });

    it('does nothing after a sign-out', async () => {
      show('visible');
      await restore();
      useAuthStore.getState().clearAccessToken();
      useAuthStore.getState().beginAuthLifecycle('successor', null);
      useUserStore.setState({ user: user as never });
      expect(mockSettleRestoredSession).not.toHaveBeenCalled();
    });
  });

  describe('fail-closed validation controls', () => {
    it.each([
      undefined,
      '',
      'javascript:alert(1)',
      'https://user:pass@selfhosted.example', // pragma: allowlist secret -- trufflehog:ignore
      'https://selfhosted.example/subpath',
      'not-a-url',
    ])('fails closed with owner-fenced cleanup when apiBase is %j', async (badApiBase) => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const electron = makeElectronBridge({
        restoreSession: vi.fn().mockResolvedValue({
          status: 'restored',
          accessToken: 'sh-token',
          apiBase: badApiBase,
          credentialOwner: 19,
          pendingE2EEUnlock: false,
          e2eeKeys: VALID_E2EE_KEYS,
        }),
      });

      try {
        await runStartupSessionRestore(electron);
      } finally {
        warnSpy.mockRestore();
      }

      expect(electron.clearTokensIfOwner).toHaveBeenCalledWith(19);
      expect(electron.clearTokens).not.toHaveBeenCalled();
      expect(mockGracefulReset).toHaveBeenCalledTimes(1);
      expect(useAuthStore.getState().accessToken).toBeNull();
      expect(mockInitializeFromStoredKeys).not.toHaveBeenCalled();
      expect(mockHydratePostLogin).not.toHaveBeenCalled();
    });

    it('fails closed on invalid credentialOwner without calling clearTokensIfOwner', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const electron = makeElectronBridge({
        restoreSession: vi.fn().mockResolvedValue({
          status: 'restored',
          accessToken: 'sh-token',
          apiBase: SELF_HOSTED_ORIGIN,
          credentialOwner: 0,
        }),
      });

      try {
        await runStartupSessionRestore(electron);
      } finally {
        warnSpy.mockRestore();
      }

      expect(electron.clearTokens).toHaveBeenCalledWith({ keepDeepLinks: true });
      expect(electron.clearTokensIfOwner).not.toHaveBeenCalled();
      expect(mockGracefulReset).toHaveBeenCalledTimes(1);
      expect(useAuthStore.getState().accessToken).toBeNull();
      expect(mockHydratePostLogin).not.toHaveBeenCalled();
    });

    it.each(['refresh_failed', 'no_session', 'tampered'])(
      'runs gracefulReset and publishes nothing when status is %s',
      async (status) => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const electron = makeElectronBridge({
          restoreSession: vi.fn().mockResolvedValue({ status }),
        });

        try {
          await runStartupSessionRestore(electron);
        } finally {
          warnSpy.mockRestore();
        }

        expect(mockGracefulReset).toHaveBeenCalledTimes(1);
        expect(useAuthStore.getState().accessToken).toBeNull();
        expect(mockInitializeFromStoredKeys).not.toHaveBeenCalled();
        expect(mockHydratePostLogin).not.toHaveBeenCalled();
      }
    );

    it('sets needsSSOUnlock before publishing accessToken and skips hydration when E2EE unlock is pending', async () => {
      const observed: Array<{ needsSSOUnlock: boolean; owner: number | null }> = [];
      const unsub = useAuthStore.subscribe((state) => {
        if (state.accessToken) {
          const e2ee = useE2EEStore.getState();
          observed.push({
            needsSSOUnlock: e2ee.needsSSOUnlock,
            owner: e2ee.ssoCredentialOwner,
          });
        }
      });

      const electron = makeElectronBridge({
        restoreSession: vi.fn().mockResolvedValue({
          status: 'restored',
          accessToken: 'sh-pending-token',
          apiBase: SELF_HOSTED_ORIGIN,
          rememberMe: false,
          credentialOwner: 55,
          pendingE2EEUnlock: true,
        }),
      });

      try {
        await runStartupSessionRestore(electron);
      } finally {
        unsub();
      }

      expect(observed).toEqual([{ needsSSOUnlock: true, owner: 55 }]);
      expect(useAuthStore.getState().rememberMe).toBe(false);
      expect(mockInitializeFromStoredKeys).not.toHaveBeenCalled();
      expect(mockHydratePostLogin).not.toHaveBeenCalled();
    });
  });

  describe('supersession fencing', () => {
    it('does not overwrite a fresh login or reset it when restore resolves late', async () => {
      let resolveRestore!: (val: unknown) => void;
      const electron = makeElectronBridge({
        restoreSession: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveRestore = resolve;
            })
        ),
      });

      const pending = runStartupSessionRestore(electron);
      useAuthStore.getState().beginAuthLifecycle('fresh-token', 'fresh-sid', OTHER_ORIGIN);
      useAuthStore.getState().setRememberMe(false);

      resolveRestore({
        status: 'restored',
        accessToken: 'stale-token',
        apiBase: SELF_HOSTED_ORIGIN,
        rememberMe: true,
        credentialOwner: 9,
        pendingE2EEUnlock: false,
        e2eeKeys: VALID_E2EE_KEYS,
      });
      await pending;

      expect(useAuthStore.getState().accessToken).toBe('fresh-token');
      expect(useAuthStore.getState().tokenOrigin).toBe(OTHER_ORIGIN);
      expect(useAuthStore.getState().rememberMe).toBe(false);
      expect(mockInitializeFromStoredKeys).not.toHaveBeenCalled();
      expect(mockHydratePostLogin).not.toHaveBeenCalled();
      expect(mockGracefulReset).not.toHaveBeenCalled();
    });

    it('does not call gracefulReset over a fresh login when a slow restore fails', async () => {
      let resolveRestore!: (val: unknown) => void;
      const electron = makeElectronBridge({
        restoreSession: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveRestore = resolve;
            })
        ),
      });

      const pending = runStartupSessionRestore(electron);
      useAuthStore.getState().beginAuthLifecycle('fresh-token', 'fresh-sid', OTHER_ORIGIN);

      resolveRestore({ status: 'refresh_failed' });
      await pending;

      expect(useAuthStore.getState().accessToken).toBe('fresh-token');
      expect(mockGracefulReset).not.toHaveBeenCalled();
    });

    it('bails silently without publishing auth when E2EE restore throws E2EEInitTeardownError', async () => {
      mockInitializeFromStoredKeys.mockRejectedValueOnce(new E2EEInitTeardownError());
      const electron = makeElectronBridge({
        restoreSession: vi.fn().mockResolvedValue({
          status: 'restored',
          accessToken: 'stale-token',
          apiBase: SELF_HOSTED_ORIGIN,
          rememberMe: false,
          credentialOwner: 13,
          pendingE2EEUnlock: false,
          e2eeKeys: VALID_E2EE_KEYS,
        }),
      });

      await runStartupSessionRestore(electron);

      expect(useAuthStore.getState().accessToken).toBeNull();
      expect(useE2EEStore.getState().needsSSOUnlock).toBe(false);
      expect(mockHydratePostLogin).not.toHaveBeenCalled();
    });

    it('aborts late restore when runtime server base switches mid-E2EE restore', async () => {
      mockInitializeFromStoredKeys.mockImplementationOnce(async () => {
        setRuntimeServerBase(OTHER_ORIGIN);
      });
      const electron = makeElectronBridge({
        restoreSession: vi.fn().mockResolvedValue({
          status: 'restored',
          accessToken: 'stale-token',
          apiBase: SELF_HOSTED_ORIGIN,
          credentialOwner: 21,
          pendingE2EEUnlock: false,
          e2eeKeys: VALID_E2EE_KEYS,
        }),
      });

      await runStartupSessionRestore(electron);

      expect(getApiBase()).toBe(OTHER_ORIGIN);
      expect(useAuthStore.getState().accessToken).toBeNull();
      expect(mockHydratePostLogin).not.toHaveBeenCalled();
    });

    it('aborts active post-login hydration guard when runtime server selection changes', () => {
      useAuthStore.getState().beginAuthLifecycle('tok', 'sid', API_BASE);
      const guard = beginPostLoginHydrationGuard();
      expect(guard.isCurrent()).toBe(true);

      setRuntimeServerBase(SELF_HOSTED_ORIGIN);
      expect(guard.signal.aborted).toBe(true);
      expect(guard.isCurrent()).toBe(false);
    });
  });

  describe('connection-mode boot immutability', () => {
    it('fails closed in unavailable mode without calling restoreSession', async () => {
      vi.resetModules();
      const origElectron = globalThis.electron;
      const restoreSession = vi.fn();
      globalThis.electron = {
        connection: { whoAmI: () => null },
        restoreSession,
      } as unknown as typeof globalThis.electron;

      try {
        const mod = await import('@/renderer/utils/auth/sessionRestore');
        const bootMod = await import('@/renderer/services/system/bootConnection');
        bootMod._resetBootConnectionForTesting();
        expect(bootMod.bootConnection().mode).toBe('unavailable');
        await mod.runStartupSessionRestore(globalThis.electron!);
        expect(restoreSession).not.toHaveBeenCalled();
        expect(mockHydratePostLogin).not.toHaveBeenCalled();
      } finally {
        globalThis.electron = origElectron;
        vi.resetModules();
      }
      expect(bootConnection().mode).toBe('legacy');
    });

    it('accepts matching origin and rejects mismatched origin without calling setRuntimeServerBase', async () => {
      vi.resetModules();
      const origElectron = globalThis.electron;
      const clearTokensIfOwner = vi.fn().mockResolvedValue(true);
      const restoreSession = vi.fn();
      globalThis.electron = {
        connection: {
          whoAmI: () => ({
            connectionId: 'abcdefghijklmnopqrstuv',
            generation: 1,
            serviceId: 'selfhost-0123456789abcdef',
            apiOrigin: SELF_HOSTED_ORIGIN,
            kind: 'selfhost',
          }),
        },
        restoreSession,
        clearTokensIfOwner,
      } as unknown as typeof globalThis.electron;

      try {
        const bootMod = await import('@/renderer/services/system/bootConnection');
        bootMod._resetBootConnectionForTesting();
        const mod = await import('@/renderer/utils/auth/sessionRestore');
        const authMod = await import('@/renderer/stores/auth/authStore');
        const e2eeStoreMod = await import('@/renderer/stores/auth/e2eeStore');
        authMod.useAuthStore.getState().clearAccessToken();
        e2eeStoreMod.useE2EEStore.getState().reset();

        // Mismatch fails closed
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        restoreSession.mockResolvedValueOnce({
          status: 'restored',
          accessToken: 'wrong-origin-tok',
          apiBase: OTHER_ORIGIN,
          credentialOwner: 31,
          pendingE2EEUnlock: false,
          e2eeKeys: VALID_E2EE_KEYS,
        });
        await mod.runStartupSessionRestore(globalThis.electron!);
        warnSpy.mockRestore();
        expect(clearTokensIfOwner).toHaveBeenCalledWith(31);
        expect(authMod.useAuthStore.getState().accessToken).toBeNull();

        // Match succeeds without throwing on boot-immutable runtimeServerBase
        restoreSession.mockResolvedValueOnce({
          status: 'restored',
          accessToken: 'conn-ok-tok',
          apiBase: SELF_HOSTED_ORIGIN,
          credentialOwner: 32,
          pendingE2EEUnlock: false,
          e2eeKeys: VALID_E2EE_KEYS,
        });
        await mod.runStartupSessionRestore(globalThis.electron!);
        expect(authMod.useAuthStore.getState().accessToken).toBe('conn-ok-tok');
        expect(authMod.useAuthStore.getState().tokenOrigin).toBe(SELF_HOSTED_ORIGIN);
      } finally {
        globalThis.electron = origElectron;
        vi.resetModules();
      }
    });
  });
});

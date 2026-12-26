import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { normalizeTokenOrigin, useAuthStore } from '@/renderer/stores/auth/authStore';
import { usePendingRegistrationStore } from '@/renderer/stores/auth/pendingRegistrationStore';
import { apiFetch } from '@/renderer/services/system/apiClient';
import { stageRegistrationE2EESessionKeys } from '@/renderer/utils/crypto/persistE2EESessionKeys';
import {
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import { ConnectionState, WebSocketService } from '@/renderer/services/messaging/websocketService';
import { API_BASE } from '@/renderer/config';

describe('credential and registration origin binding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRuntimeServerBase();
    useAuthStore.getState().clearAccessToken();
    usePendingRegistrationStore.getState().clearPending();
    sessionStorage.clear();
  });

  afterEach(() => {
    resetRuntimeServerBase();
    vi.unstubAllGlobals();
  });

  describe('normalizeTokenOrigin and authStore', () => {
    it('normalizes valid HTTP(S) URLs and rejects invalid schemes', () => {
      expect(normalizeTokenOrigin('https://selfhosted.example/api/v1')).toBe(
        'https://selfhosted.example'
      );
      expect(normalizeTokenOrigin('http://localhost:8080/')).toBe('http://localhost:8080');
      expect(normalizeTokenOrigin('javascript:alert(1)')).toBeNull();
      expect(normalizeTokenOrigin('not-a-url')).toBeNull();
      expect(normalizeTokenOrigin(null)).toBeNull();
    });

    it('records, preserves across refresh rotation, and clears tokenOrigin', () => {
      const gen = useAuthStore
        .getState()
        .beginAuthLifecycle('tok-1', 'sid-1', 'https://selfhosted.example');
      expect(useAuthStore.getState().tokenOrigin).toBe('https://selfhosted.example');

      expect(useAuthStore.getState().rotateAuthCredentials(gen, 'tok-2', 'sid-2')).toBe(true);
      expect(useAuthStore.getState().tokenOrigin).toBe('https://selfhosted.example');

      useAuthStore.getState().clearAccessToken();
      expect(useAuthStore.getState().tokenOrigin).toBeNull();
    });

    it('supports beginAuthLifecycleIfCurrent and setAccessToken origin binding', () => {
      const initialGen = useAuthStore.getState().authGeneration;
      const nextGen = useAuthStore
        .getState()
        .beginAuthLifecycleIfCurrent(initialGen, 'tok-a', 'sid-a', 'https://alpha.example');
      expect(nextGen).toBe(initialGen + 1);
      expect(useAuthStore.getState().tokenOrigin).toBe('https://alpha.example');

      useAuthStore.getState().setAccessToken('tok-b', 'https://beta.example');
      expect(useAuthStore.getState().tokenOrigin).toBe('https://beta.example');
      expect(useAuthStore.getState().sessionId).toBeNull();
    });
  });

  describe('apiFetch token-origin enforcement', () => {
    it('refuses to attach a token bound to a different server origin', async () => {
      const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      useAuthStore
        .getState()
        .beginAuthLifecycle('sh-token', 'sh-sid', 'https://selfhosted.example');
      expect(() => setRuntimeServerBase(API_BASE)).not.toThrow();

      await expect(apiFetch('/api/v1/users/me')).rejects.toThrow(/origin/i);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('attaches bearer and session headers when token origin matches request origin', async () => {
      const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      setRuntimeServerBase('https://selfhosted.example');
      useAuthStore
        .getState()
        .beginAuthLifecycle('sh-token', 'sh-sid', 'https://selfhosted.example');

      await apiFetch('/api/v1/users/me');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://selfhosted.example/api/v1/users/me');
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer sh-token');
      expect(headers.get('X-Session-ID')).toBe('sh-sid');
    });

    it('refuses to attach a session-only credential bound to a different server origin', async () => {
      const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      useAuthStore.getState().beginAuthLifecycle(null, 'sh-sid', 'https://selfhosted.example');
      expect(() => setRuntimeServerBase(API_BASE)).not.toThrow();

      await expect(apiFetch('/api/v1/users/me')).rejects.toThrow(/origin/i);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('stageRegistrationE2EESessionKeys pre-v47 fallback', () => {
    it('falls back to legacy persistE2EESessionKeys when stageRegistrationE2EEKeys is unavailable', async () => {
      const origStage = window.electron.stageRegistrationE2EEKeys;
      const origStore = window.electron.storeE2EEKeys;
      const storeMock = vi.fn().mockResolvedValue(false);
      (
        window.electron as unknown as {
          stageRegistrationE2EEKeys?: unknown;
          storeE2EEKeys?: typeof storeMock;
        }
      ).stageRegistrationE2EEKeys = undefined;
      (window.electron as unknown as { storeE2EEKeys?: typeof storeMock }).storeE2EEKeys =
        storeMock;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      try {
        const nonce = await stageRegistrationE2EESessionKeys({
          wrappingKeyBase64: 'wk',
          preferencesKeyBase64: 'pk',
          wrappedPrivateKeyBase64: 'wpk', // pragma: allowlist secret
        });
        expect(nonce).toBeNull();
        expect(storeMock).toHaveBeenCalledOnce();
      } finally {
        warn.mockRestore();
        (
          window.electron as unknown as {
            stageRegistrationE2EEKeys: typeof origStage;
            storeE2EEKeys: typeof origStore;
          }
        ).stageRegistrationE2EEKeys = origStage;
        (window.electron as unknown as { storeE2EEKeys: typeof origStore }).storeE2EEKeys =
          origStore;
      }
    });
  });

  describe('WebSocketService ticket origin enforcement', () => {
    it('refuses to POST a self-hosted token to a different WS origin', async () => {
      const fetchMock = vi.fn(async () => new Response('{"ticket":"t"}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      useAuthStore
        .getState()
        .beginAuthLifecycle('sh-token', 'sh-sid', 'https://selfhosted.example');

      const wsService = new WebSocketService('ws://localhost:8080');
      wsService.connect('sh-token');
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(fetchMock).not.toHaveBeenCalled();
      expect(wsService.getState()).toBe(ConnectionState.ERROR);
      wsService.disconnect();
    });
  });

  describe('pendingRegistrationStore origin binding', () => {
    it('persists apiBase and registrationNonce and discards mismatched records on rehydrate', async () => {
      setRuntimeServerBase('https://selfhosted.example');
      usePendingRegistrationStore.getState().setPending(
        {
          pending_id: 'pend-123',
          email: 'u@example.com',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          code_expires_at: new Date(Date.now() + 120_000).toISOString(),
        },
        {
          apiBase: 'https://selfhosted.example',
          registrationNonce: '00000000-0000-4000-8000-000000000011',
        }
      );

      expect(usePendingRegistrationStore.getState().apiBase).toBe('https://selfhosted.example');
      expect(usePendingRegistrationStore.getState().registrationNonce).toBe(
        '00000000-0000-4000-8000-000000000011'
      );
      expect(
        usePendingRegistrationStore.getState().matchesOrigin('https://selfhosted.example')
      ).toBe(true);
      expect(usePendingRegistrationStore.getState().matchesOrigin(API_BASE)).toBe(false);

      // Rehydrating under a different active origin discards the persisted record.
      resetRuntimeServerBase();
      await usePendingRegistrationStore.persist.rehydrate();
      expect(usePendingRegistrationStore.getState().pendingId).toBeNull();
      expect(usePendingRegistrationStore.getState().apiBase).toBeNull();
      expect(usePendingRegistrationStore.getState().registrationNonce).toBeNull();
    });

    it('clears pending state when setPending receives an invalid origin', () => {
      usePendingRegistrationStore.getState().setPending(
        {
          pending_id: 'pend-bad',
          email: 'u@example.com',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          code_expires_at: new Date(Date.now() + 120_000).toISOString(),
        },
        { apiBase: 'ftp://invalid.example' }
      );
      expect(usePendingRegistrationStore.getState().pendingId).toBeNull();
    });
  });
});

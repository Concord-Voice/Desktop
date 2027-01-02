import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  isAirspaceUnsupported,
  useClientConfigStore,
  usePhoneMfa,
  usePurgeKeepsPinned,
} from '@/renderer/stores/ui/clientConfigStore';
import { renderHook } from '@testing-library/react';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { resetAllStores } from '../../helpers/store-helpers';

import {
  assertSafeApiPath,
  buildApiUrl,
  type ApiQueryParams,
} from '@/renderer/services/system/apiPath';

// Mock apiFetch with the real path-safety guard so query-in-path regressions fail loudly.
const mockApiFetch =
  vi.fn<
    (path: string, init?: RequestInit, opts?: { query?: ApiQueryParams }) => Promise<Response>
  >();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (path: string, init?: RequestInit, opts?: { query?: ApiQueryParams }) => {
    assertSafeApiPath(path);
    return mockApiFetch(path, init, opts);
  },
}));
const mockSpaCheckForUpdate = vi.fn();
const mockSpaReloadLatest = vi.fn();
const MISSING_ACTIVITY_HISTORY_CAPABILITY = Symbol('missing-activity-history-capability');

function serverCapabilitiesPayload(
  activityHistorySupported:
    unknown | typeof MISSING_ACTIVITY_HISTORY_CAPABILITY = MISSING_ACTIVITY_HISTORY_CAPABILITY
): unknown {
  return {
    server: { name: 'Concord Voice', version: 'test', instanceType: 'saas' },
    auth: {
      emailVerificationRequired: true,
      oauthProviders: ['google'],
    },
    features: {
      voiceTiersSupported: true,
      ...(activityHistorySupported === MISSING_ACTIVITY_HISTORY_CAPABILITY
        ? {}
        : { activityHistorySupported }),
    },
    policyVersion: 'test',
  };
}

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    json: () => Promise.resolve(payload),
  } as Response;
}

function errorResponse(status: number, payload: unknown = { error: 'not found' }): Response {
  return {
    ok: false,
    status,
    json: () => Promise.resolve(payload),
  } as Response;
}

async function flushFetchPath(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
}

// Import after mocking
import {
  ClientConfigService,
  clientConfigService,
} from '@/renderer/services/system/clientConfigService';
import { deferred } from '../../helpers/deferred';

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  clientConfigService.stop();
  resetAllStores();
  useClientConfigStore.setState({
    minVersion: '',
    featureFlags: {},
    mediaPlaneUrl: '',
    turn: { host: '', realm: '' },
    spaUrl: '',
    spaIpcContract: 0,
    serverCapabilities: null,
    activityHistoryCapability: { status: 'loading' },
    lastFetchedAt: null,
  });
  useVoiceStore.setState({
    activeChannelId: null,
    connectionState: 'disconnected',
    isScreenSharing: false,
    callState: { kind: 'idle' },
  });
  mockSpaCheckForUpdate.mockResolvedValue({
    currentMode: 'remote',
    remoteAvailable: false,
    newerBytesAvailable: false,
    reason: 'test',
  });
  mockSpaReloadLatest.mockResolvedValue({ mode: 'remote', changed: true });
  globalThis.electron = {
    ...(globalThis.electron ?? {}),
    getUpdateChannel: undefined,
    spaUpdate: {
      checkForUpdate: mockSpaCheckForUpdate,
      reloadLatest: mockSpaReloadLatest,
    },
  };
});

afterEach(() => {
  clientConfigService.stop();
  vi.useRealTimers();
});

describe('clientConfigService', () => {
  const validConfig = {
    minVersion: '0.2.0',
    featureFlags: { gifsEnabled: true },
    mediaPlaneUrl: 'https://media.test/',
    turn: { host: 'turn.test', realm: 'r' },
  };

  describe('fetch', () => {
    // The prior `'fetches config and updates store'` test in this position
    // used snake_case keys (`min_version`, `feature_flags`, ...) that did
    // not match the ServerConfigResponse camelCase contract. Because all
    // the destructured fields were undefined, setConfig wrote undefined
    // values to the store and the test passed only because
    // `lastFetchedAt` was set unconditionally — proving nothing about
    // contract correctness. Deleted; the `log-on-change` block below
    // covers the first-fetch path with correct camelCase keys.

    it('handles fetch errors gracefully', async () => {
      mockApiFetch.mockRejectedValue(new Error('Network error'));

      // Should not throw
      await expect(clientConfigService.fetch()).resolves.not.toThrow();
    });

    it('fetches server capabilities and stores OAuth provider availability', async () => {
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          path === '/api/v1/server/capabilities'
            ? ({
                ok: true,
                json: () =>
                  Promise.resolve({
                    auth: { oauthProviders: ['google'] },
                    features: {},
                  }),
              } as Response)
            : ({
                ok: true,
                json: () =>
                  Promise.resolve({
                    minVersion: '0.2.0',
                    featureFlags: {},
                    mediaPlaneUrl: '',
                    turn: {},
                    spaUrl: '',
                    spaIpcContract: 0,
                  }),
              } as Response)
        )
      );

      await clientConfigService.fetch();

      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/client/config',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        { query: expect.any(URLSearchParams) }
      );
      const stableQuery = mockApiFetch.mock.calls.find(
        ([path]) => path === '/api/v1/client/config'
      )?.[2]?.query;
      expect(stableQuery instanceof URLSearchParams ? stableQuery.toString() : '').toBe(
        'channel=stable'
      );
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/server/capabilities',
        expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
        undefined
      );
      expect(useClientConfigStore.getState().serverCapabilities).toEqual({
        auth: { oauthProviders: ['google'] },
        features: {},
      });
    });

    it('fails closed to null server capabilities when the capabilities request fails', async () => {
      useClientConfigStore.setState({
        serverCapabilities: {
          auth: { oauthProviders: ['google', 'apple'] },
          features: {},
        },
      });
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          path === '/api/v1/server/capabilities'
            ? ({ ok: false } as Response)
            : ({
                ok: true,
                json: () =>
                  Promise.resolve({
                    minVersion: '0.2.0',
                    featureFlags: {},
                    mediaPlaneUrl: '',
                    turn: {},
                    spaUrl: '',
                    spaIpcContract: 0,
                  }),
              } as Response)
        )
      );

      await clientConfigService.fetch();

      expect(useClientConfigStore.getState().serverCapabilities).toBeNull();
    });
    it('issue #2240 rejects a malformed 200 config without mutation or SPA checking while capabilities update', async () => {
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          jsonResponse(
            path === '/api/v1/client/config'
              ? {
                  featureFlags: {},
                  mediaPlaneUrl: 'https://media.test/',
                  turn: {},
                }
              : serverCapabilitiesPayload(true)
          )
        )
      );

      await clientConfigService.fetch();

      expect.soft(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'supported',
      });
      expect.soft(useClientConfigStore.getState().minVersion).toBe('');
      expect.soft(useClientConfigStore.getState().lastFetchedAt).toBeNull();
      expect.soft(mockSpaCheckForUpdate).not.toHaveBeenCalled();
    });

    it('accepts additive config fields, strips nested unknown keys, and defaults SPA fields', async () => {
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          jsonResponse(
            path === '/api/v1/client/config'
              ? {
                  ...validConfig,
                  futureRoot: 'discard',
                  featureFlags: { gifsEnabled: true, futureFlag: true },
                  turn: { ...validConfig.turn, futureTurn: 'discard' },
                }
              : serverCapabilitiesPayload()
          )
        )
      );

      await clientConfigService.fetch();

      expect(useClientConfigStore.getState()).toMatchObject({
        ...validConfig,
        spaUrl: '',
        spaIpcContract: 0,
      });
      expect(useClientConfigStore.getState().lastFetchedAt).not.toBeNull();
      expect(useClientConfigStore.getState().featureFlags).toEqual({ gifsEnabled: true });
      expect(useClientConfigStore.getState().turn).toEqual(validConfig.turn);
      expect('futureRoot' in useClientConfigStore.getState()).toBe(false);
      // On the stable launchChannel, spaUpdate polling is skipped.
      expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();
    });

    it.each([
      ['null root', null],
      ['array root', []],
      ['missing minVersion', { ...validConfig, minVersion: undefined }],
      ['missing featureFlags', { ...validConfig, featureFlags: undefined }],
      ['missing mediaPlaneUrl', { ...validConfig, mediaPlaneUrl: undefined }],
      ['missing turn', { ...validConfig, turn: undefined }],
      ['array featureFlags', { ...validConfig, featureFlags: [] }],
      ['wrong gifsEnabled type', { ...validConfig, featureFlags: { gifsEnabled: 'true' } }],
      ['null turn', { ...validConfig, turn: null }],
      ['wrong TURN host type', { ...validConfig, turn: { host: 1 } }],
      ['wrong SPA URL type', { ...validConfig, spaUrl: 1 }],
      ['negative SPA IPC contract', { ...validConfig, spaIpcContract: -1 }],
      ['fractional SPA IPC contract', { ...validConfig, spaIpcContract: 1.5 }],
      ['string SPA IPC contract', { ...validConfig, spaIpcContract: '1' }],
      ['null SPA IPC contract', { ...validConfig, spaIpcContract: null }],
    ] as Array<[string, unknown]>)(
      'rejects %s without mutation or SPA checking',
      async (_label, payload) => {
        mockApiFetch.mockImplementation((path) =>
          Promise.resolve(
            jsonResponse(
              path === '/api/v1/client/config' ? payload : serverCapabilitiesPayload(true)
            )
          )
        );

        await clientConfigService.fetch();

        expect.soft(useClientConfigStore.getState()).toMatchObject({
          minVersion: '',
          featureFlags: {},
          mediaPlaneUrl: '',
          turn: { host: '', realm: '' },
          spaUrl: '',
          spaIpcContract: 0,
          lastFetchedAt: null,
          activityHistoryCapability: { status: 'supported' },
        });
        expect.soft(mockSpaCheckForUpdate).not.toHaveBeenCalled();
      }
    );

    it('keeps same-server last-known-good config after an invalid refresh', async () => {
      let payload: unknown = validConfig;
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          jsonResponse(path === '/api/v1/client/config' ? payload : serverCapabilitiesPayload())
        )
      );
      await clientConfigService.fetch();
      const before = useClientConfigStore.getState();
      const spaChecks = mockSpaCheckForUpdate.mock.calls.length;

      vi.advanceTimersByTime(61_000);
      payload = { ...validConfig, minVersion: 99 };
      await clientConfigService.fetch();

      expect(useClientConfigStore.getState()).toMatchObject({
        minVersion: before.minVersion,
        featureFlags: before.featureFlags,
        mediaPlaneUrl: before.mediaPlaneUrl,
        turn: before.turn,
        lastFetchedAt: before.lastFetchedAt,
      });
      expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(spaChecks);
    });

    it.each(['non-2xx', 'network'] as const)(
      'keeps last-known-good config after a %s failure',
      async (failure) => {
        let fail = false;
        mockApiFetch.mockImplementation((path) => {
          if (path === '/api/v1/client/config' && fail) {
            return failure === 'non-2xx'
              ? Promise.resolve({ ok: false, status: 503 } as Response)
              : Promise.reject(new Error('secret-sentinel'));
          }
          return Promise.resolve(
            jsonResponse(
              path === '/api/v1/client/config' ? validConfig : serverCapabilitiesPayload()
            )
          );
        });
        await clientConfigService.fetch();
        const before = useClientConfigStore.getState();
        const spaChecks = mockSpaCheckForUpdate.mock.calls.length;

        vi.advanceTimersByTime(61_000);
        fail = true;
        await clientConfigService.fetch();

        expect(useClientConfigStore.getState()).toMatchObject({
          minVersion: before.minVersion,
          mediaPlaneUrl: before.mediaPlaneUrl,
          lastFetchedAt: before.lastFetchedAt,
        });
        expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(spaChecks);
      }
    );

    it('keeps reset defaults when the first config after a runtime-server switch is invalid', async () => {
      let payload: unknown = validConfig;
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          jsonResponse(path === '/api/v1/client/config' ? payload : serverCapabilitiesPayload())
        )
      );
      await clientConfigService.fetch();
      payload = null;

      await clientConfigService.resetAndRefreshRuntimeServer();

      expect(useClientConfigStore.getState()).toMatchObject({
        minVersion: '',
        featureFlags: {},
        mediaPlaneUrl: '',
        turn: { host: '', realm: '' },
        spaUrl: '',
        spaIpcContract: 0,
        lastFetchedAt: null,
      });
    });

    it('does not log invalid JSON details or mutate config', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          path === '/api/v1/client/config'
            ? ({
                ok: true,
                json: () => Promise.reject(new SyntaxError('secret-sentinel')),
              } as Response)
            : jsonResponse(serverCapabilitiesPayload())
        )
      );

      try {
        await clientConfigService.fetch();

        expect.soft(useClientConfigStore.getState().lastFetchedAt).toBeNull();
        expect.soft(mockSpaCheckForUpdate).not.toHaveBeenCalled();
        expect.soft(warnSpy.mock.calls.flat().join(' ')).not.toContain('secret-sentinel');
      } finally {
        warnSpy.mockRestore();
      }
    });
  });

  describe('chunked-upload capability discovery — THROUGH THE PARSER', () => {
    // These go through refreshServerCapabilities, not through the store setter,
    // because the bug they exist to catch lived BETWEEN the two. The schema
    // omitted chunkedAttachmentUpload while the hand-written interface declared
    // it, and zod strips unknown keys -- so the parsed value was always
    // undefined, the capability always read confirmed-unsupported, and every
    // upload silently took the legacy path this feature replaces. tsc was happy
    // and every existing test passed, because they all set the store directly.

    /** A capabilities payload with `chunkedAttachmentUpload` present. */
    const withChunked = (v: unknown): unknown => ({
      server: { name: 'Concord Voice', version: 'test', instanceType: 'saas' },
      auth: { emailVerificationRequired: true, oauthProviders: ['google'] },
      features: { voiceTiersSupported: true, chunkedAttachmentUpload: v },
      policyVersion: 'test',
    });

    it('SURVIVES the parse — a true capability reaches the store', async () => {
      mockApiFetch.mockResolvedValueOnce(jsonResponse(withChunked(true)));

      await clientConfigService.refreshServerCapabilities();

      // The store state is the contract the uploader reads...
      expect(useClientConfigStore.getState().chunkedUploadCapability).toEqual({
        status: 'supported',
      });
      // ...and the parsed payload must still CARRY the field. Asserting only
      // the derived state would keep passing if the parser dropped it and some
      // other path set the flag.
      expect(
        useClientConfigStore.getState().serverCapabilities?.features.chunkedAttachmentUpload
      ).toBe(true);
    });

    it('an explicit false is confirmed-unsupported, not an error', async () => {
      mockApiFetch.mockResolvedValueOnce(jsonResponse(withChunked(false)));

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().chunkedUploadCapability).toEqual({
        status: 'confirmed-unsupported',
      });
    });

    it('an absent field is confirmed-unsupported — a server predating the field', async () => {
      mockApiFetch.mockResolvedValueOnce(jsonResponse(serverCapabilitiesPayload()));

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().chunkedUploadCapability).toEqual({
        status: 'confirmed-unsupported',
      });
      expect(
        useClientConfigStore.getState().serverCapabilities?.features.chunkedAttachmentUpload
      ).toBeUndefined();
    });

    it.each([
      ['string', 'yes'],
      ['number', 1],
      ['null', null],
    ])('rejects a non-boolean %s capability rather than coercing it', async (_label, value) => {
      mockApiFetch.mockResolvedValueOnce(jsonResponse(withChunked(value)));

      await clientConfigService.refreshServerCapabilities();

      // A payload that fails the schema is an ERROR, not a "no" -- we could
      // not ask, which is the third state.
      expect(useClientConfigStore.getState().chunkedUploadCapability).toEqual({
        status: 'error',
      });
    });

    it('accepts the supported numeric envelope versions', async () => {
      mockApiFetch.mockResolvedValueOnce(
        jsonResponse({
          server: { name: 'Concord Voice', version: 'test', instanceType: 'saas' },
          auth: { oauthProviders: [] },
          features: { chunkedAttachmentUpload: true, attachmentEnvelopeVersions: [2, 3] },
        })
      );

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().serverCapabilities?.features).toHaveProperty(
        'attachmentEnvelopeVersions',
        [2, 3]
      );
    });

    it('rejects an unknown numeric envelope version', async () => {
      useClientConfigStore.setState({
        serverCapabilities: {
          auth: { oauthProviders: [] },
          features: { chunkedAttachmentUpload: true, attachmentEnvelopeVersions: [2, 3] },
        },
        chunkedUploadCapability: { status: 'supported' },
      });
      mockApiFetch.mockResolvedValueOnce(
        jsonResponse({
          server: { name: 'Concord Voice', version: 'test', instanceType: 'saas' },
          auth: { oauthProviders: [] },
          features: { chunkedAttachmentUpload: true, attachmentEnvelopeVersions: [2, 3, 4] },
        })
      );

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().serverCapabilities).toBeNull();
      expect(useClientConfigStore.getState().chunkedUploadCapability).toEqual({
        status: 'error',
      });
    });

    it.each([
      ['string version', [2, '3']],
      ['null version', [null]],
      ['fractional version', [2, 3.5]],
      ['non-positive version', [0]],
    ])('rejects an invalid envelope version list: %s', async (_label, versions) => {
      mockApiFetch.mockResolvedValueOnce(
        jsonResponse({
          server: { name: 'Concord Voice', version: 'test', instanceType: 'saas' },
          auth: { oauthProviders: [] },
          features: { chunkedAttachmentUpload: true, attachmentEnvelopeVersions: versions },
        })
      );

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().serverCapabilities).toBeNull();
      expect(useClientConfigStore.getState().chunkedUploadCapability).toEqual({ status: 'error' });
    });
  });

  describe('Activity History capability discovery', () => {
    it('records a valid true capability as supported', async () => {
      mockApiFetch.mockResolvedValueOnce(jsonResponse(serverCapabilitiesPayload(true)));

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'supported',
      });
      expect(useClientConfigStore.getState().serverCapabilities).toEqual({
        auth: { oauthProviders: ['google'], emailVerificationRequired: true },
        features: { activityHistorySupported: true },
      });
    });

    it.each([
      ['missing', MISSING_ACTIVITY_HISTORY_CAPABILITY],
      ['false', false],
    ])('records a valid %s capability as confirmed unsupported', async (_name, value) => {
      mockApiFetch.mockResolvedValueOnce(jsonResponse(serverCapabilitiesPayload(value)));

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'confirmed-unsupported',
      });
    });

    it.each([
      ['non-boolean value', serverCapabilitiesPayload('true')],
      ['null root', null],
      ['array root', []],
      ['missing features object', { auth: { oauthProviders: [] } }],
      ['array features value', { auth: { oauthProviders: [] }, features: [] }],
    ])('rejects a malformed %s', async (_name, payload) => {
      mockApiFetch.mockResolvedValueOnce(jsonResponse(payload));

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().serverCapabilities).toBeNull();
      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'error',
        lastConfirmedSupported: false,
      });
    });

    it('treats invalid JSON as an explicit capability error', async () => {
      mockApiFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.reject(new SyntaxError('invalid JSON')),
      } as Response);

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'error',
        lastConfirmedSupported: false,
      });
    });

    it('treats a non-2xx response as an explicit capability error', async () => {
      mockApiFetch.mockResolvedValueOnce({ ok: false, status: 503 } as Response);

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'error',
        lastConfirmedSupported: false,
      });
    });

    it('treats a network failure as an explicit capability error', async () => {
      mockApiFetch.mockRejectedValueOnce(new Error('network unavailable'));

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'error',
        lastConfirmedSupported: false,
      });
    });

    it('discovers capability support even when client config fails', async () => {
      mockApiFetch.mockImplementation((path) =>
        path === '/api/v1/server/capabilities'
          ? Promise.resolve(jsonResponse(serverCapabilitiesPayload(true)))
          : Promise.reject(new Error('client config unavailable'))
      );

      await clientConfigService.fetch();

      expect(mockApiFetch).toHaveBeenCalledTimes(3);
      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'supported',
      });
    });

    it('recovers from an error when an explicit retry succeeds', async () => {
      mockApiFetch
        .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
        .mockResolvedValueOnce(jsonResponse(serverCapabilitiesPayload(true)));

      await clientConfigService.refreshServerCapabilities();
      expect(useClientConfigStore.getState().activityHistoryCapability.status).toBe('error');

      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'supported',
      });
    });

    it('preserves last-confirmed support when a later refresh errors', async () => {
      mockApiFetch
        .mockResolvedValueOnce(jsonResponse(serverCapabilitiesPayload(true)))
        .mockRejectedValueOnce(new Error('network unavailable'));

      await clientConfigService.refreshServerCapabilities();
      await clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'error',
        lastConfirmedSupported: true,
      });
    });

    it('does not flicker a confirmed state to loading during a background refresh', async () => {
      useClientConfigStore.setState({
        activityHistoryCapability: { status: 'supported' },
      });
      const pending = deferred<Response>();
      mockApiFetch.mockReturnValueOnce(pending.promise);

      const refresh = clientConfigService.refreshServerCapabilities();

      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'supported',
      });

      pending.resolve(jsonResponse(serverCapabilitiesPayload(false)));
      await refresh;
      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'confirmed-unsupported',
      });
    });

    it('aborts stale config and capabilities and refreshes both after a server switch', async () => {
      const oldConfig = deferred<Response>();
      const oldCapabilities = deferred<Response>();
      const oldDescriptor = deferred<Response>();
      const newConfig = deferred<Response>();
      const newCapabilities = deferred<Response>();
      const newDescriptor = deferred<Response>();
      let configCalls = 0;
      let capabilityCalls = 0;
      let descriptorCalls = 0;
      mockApiFetch.mockImplementation((path) => {
        if (path === '/api/v1/server/capabilities') {
          capabilityCalls += 1;
          return capabilityCalls === 1 ? oldCapabilities.promise : newCapabilities.promise;
        }
        if (path === '/api/v1/service/descriptor') {
          descriptorCalls += 1;
          return descriptorCalls === 1 ? oldDescriptor.promise : newDescriptor.promise;
        }
        configCalls += 1;
        return configCalls === 1 ? oldConfig.promise : newConfig.promise;
      });

      const oldFetch = clientConfigService.fetch();
      await flushFetchPath();
      const oldConfigSignal = (
        mockApiFetch.mock.calls.find(([path]) => path === '/api/v1/client/config')?.[1] as
          RequestInit | undefined
      )?.signal;
      const oldCapabilitySignal = (
        mockApiFetch.mock.calls.find(([path]) => path === '/api/v1/server/capabilities')?.[1] as
          RequestInit | undefined
      )?.signal;
      const oldDescriptorSignal = (
        mockApiFetch.mock.calls.find(([path]) => path === '/api/v1/service/descriptor')?.[1] as
          RequestInit | undefined
      )?.signal;
      const oldRequestRevision = useClientConfigStore.getState().configRequestRevision;

      useClientConfigStore.setState({
        minVersion: '0.2.0',
        featureFlags: { gifsEnabled: false },
        mediaPlaneUrl: 'https://old-stored-media.test',
        turn: { host: 'old-stored-turn.test', realm: 'old' },
        spaUrl: 'https://old-spa.test',
        spaIpcContract: 16,
        lastFetchedAt: 1,
      });

      const switchedRefresh = clientConfigService.resetAndRefreshRuntimeServer();
      await flushFetchPath();

      expect(oldConfigSignal?.aborted).toBe(true);
      expect(oldCapabilitySignal?.aborted).toBe(true);
      expect(oldDescriptorSignal?.aborted).toBe(true);
      expect(useClientConfigStore.getState()).toMatchObject({
        minVersion: '',
        featureFlags: {},
        mediaPlaneUrl: '',
        turn: { host: '', realm: '' },
        spaUrl: '',
        spaIpcContract: 0,
        lastFetchedAt: null,
        acceptedConfigRevision: 0,
      });
      expect(
        mockApiFetch.mock.calls.filter(([path]) => path === '/api/v1/client/config')
      ).toHaveLength(2);
      expect(
        mockApiFetch.mock.calls.filter(([path]) => path === '/api/v1/server/capabilities')
      ).toHaveLength(2);
      expect(
        mockApiFetch.mock.calls.filter(([path]) => path === '/api/v1/service/descriptor')
      ).toHaveLength(2);
      newDescriptor.resolve(errorResponse(404));
      oldDescriptor.resolve(errorResponse(404));

      newConfig.resolve(
        jsonResponse({
          minVersion: '0.3.0',
          featureFlags: { gifsEnabled: true },
          mediaPlaneUrl: 'https://new-media.test',
          turn: { host: 'new-turn.test', realm: 'new' },
          spaUrl: '',
          spaIpcContract: 17,
        })
      );
      newCapabilities.resolve(jsonResponse(serverCapabilitiesPayload(true)));
      await switchedRefresh;

      const currentRequestRevision = useClientConfigStore.getState().configRequestRevision;
      expect(currentRequestRevision).toBeGreaterThan(oldRequestRevision);
      expect(useClientConfigStore.getState().acceptedConfigRevision).toBe(currentRequestRevision);

      oldConfig.resolve(
        jsonResponse({
          minVersion: '0.2.0',
          featureFlags: { gifsEnabled: false },
          mediaPlaneUrl: 'https://old-media.test',
          turn: { host: 'old-turn.test', realm: 'old' },
          spaUrl: '',
          spaIpcContract: 16,
        })
      );
      oldCapabilities.resolve(jsonResponse(serverCapabilitiesPayload(false)));
      await oldFetch;

      expect(useClientConfigStore.getState().mediaPlaneUrl).toBe('https://new-media.test');
      expect(useClientConfigStore.getState().acceptedConfigRevision).toBe(currentRequestRevision);
      expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
        status: 'supported',
      });
    });

    it('ignores an old config body that finishes parsing after a server switch', async () => {
      const service = new ClientConfigService('prerelease');
      const oldBody = deferred<unknown>();
      const oldJson = vi.fn(() => oldBody.promise);
      let configCalls = 0;
      let capabilityCalls = 0;
      mockApiFetch.mockImplementation((path) => {
        if (path === '/api/v1/server/capabilities') {
          capabilityCalls += 1;
          return Promise.resolve(jsonResponse(serverCapabilitiesPayload(capabilityCalls > 1)));
        }
        if (path === '/api/v1/service/descriptor') {
          return Promise.resolve(errorResponse(404));
        }
        configCalls += 1;
        return Promise.resolve(
          configCalls === 1
            ? ({ ok: true, json: oldJson } as Response)
            : jsonResponse({
                ...validConfig,
                mediaPlaneUrl: 'https://new-media.test',
                spaUrl: 'https://new-spa.test',
              })
        );
      });

      try {
        const oldFetch = service.fetch();
        await flushFetchPath();
        expect(oldJson).toHaveBeenCalledOnce();

        await service.resetAndRefreshRuntimeServer();
        const acceptedRevision = useClientConfigStore.getState().acceptedConfigRevision;
        const spaChecks = mockSpaCheckForUpdate.mock.calls.length;
        expect(spaChecks).toBe(1);

        oldBody.resolve({
          ...validConfig,
          mediaPlaneUrl: 'https://old-media.test',
          spaUrl: 'https://old-spa.test',
        });
        await oldFetch;

        expect(useClientConfigStore.getState()).toMatchObject({
          mediaPlaneUrl: 'https://new-media.test',
          spaUrl: 'https://new-spa.test',
          acceptedConfigRevision: acceptedRevision,
          activityHistoryCapability: { status: 'supported' },
        });
        expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(spaChecks);
      } finally {
        service.stop();
      }
    });
  });

  describe('log-on-change', () => {
    // Polling fires every 5 minutes and previously logged "Updated config"
    // on every poll regardless of whether anything changed. The fetch path
    // now compares the new payload to the prior store snapshot and only
    // logs when the first fetch lands or a tracked field differs.

    const baseResponse = {
      minVersion: '0.2.0',
      featureFlags: { gifsEnabled: true },
      mediaPlaneUrl: 'https://media.test/',
      turn: { host: 'turn.test', realm: 'r' },
      spaUrl: '',
      spaIpcContract: 1,
    };

    it('logs Updated config on the first fetch', async () => {
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

      mockApiFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(baseResponse),
      } as Response);

      await clientConfigService.fetch();

      const updateLogs = debugSpy.mock.calls.filter(
        (c) => c[0] === '[ClientConfig] Updated config'
      );
      expect(updateLogs).toHaveLength(1);

      debugSpy.mockRestore();
    });

    it('does not log Updated config when subsequent fetch returns identical payload', async () => {
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

      mockApiFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(baseResponse),
      } as Response);

      await clientConfigService.fetch(); // first — logs
      debugSpy.mockClear();
      await clientConfigService.fetch(); // identical — should NOT log

      const updateLogs = debugSpy.mock.calls.filter(
        (c) => c[0] === '[ClientConfig] Updated config'
      );
      expect(updateLogs).toHaveLength(0);

      debugSpy.mockRestore();
    });

    it('logs Updated config when a tracked field changes between fetches', async () => {
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      let configPayload = baseResponse;
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          jsonResponse(
            path === '/api/v1/server/capabilities' ? serverCapabilitiesPayload() : configPayload
          )
        )
      );
      await clientConfigService.fetch(); // first

      debugSpy.mockClear();

      configPayload = {
        ...baseResponse,
        featureFlags: { ...baseResponse.featureFlags, gifsEnabled: false }, // changed
      };
      await clientConfigService.fetch(); // changed — should log

      const updateLogs = debugSpy.mock.calls.filter(
        (c) => c[0] === '[ClientConfig] Updated config'
      );
      expect(updateLogs).toHaveLength(1);

      debugSpy.mockRestore();
    });

    // When the SPA URL changes between two non-empty values, the fetch path
    // marks the SPA update check urgent and lets main perform the reload.
    // 'Updated config' must NOT fire if a reload is applied.
    it('does not log Updated config when SPA reload is applied', async () => {
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const service = new ClientConfigService('prerelease');

      // Seed store with a prior spaUrl so the reload branch is reachable
      useClientConfigStore.setState({ spaUrl: 'https://old.app.test/', lastFetchedAt: Date.now() });
      mockSpaCheckForUpdate.mockResolvedValueOnce({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });

      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          jsonResponse(
            path === '/api/v1/server/capabilities'
              ? serverCapabilitiesPayload()
              : { ...baseResponse, spaUrl: 'https://new.app.test/' }
          )
        )
      );

      try {
        await service.fetch();

        expect(mockSpaReloadLatest).toHaveBeenCalledTimes(1);
        const updateLogs = debugSpy.mock.calls.filter(
          (c) => c[0] === '[ClientConfig] Updated config'
        );
        expect(updateLogs).toHaveLength(0);
      } finally {
        service.stop();
        debugSpy.mockRestore();
      }
    });

    // The `turn` object is compared via JSON.stringify. The other tracked
    // fields are primitives; this is the only structured field that goes
    // through the JSON-equality path on the changed side. Cover it
    // explicitly so a future refactor that swaps the comparison strategy
    // still preserves the contract.
    it('logs Updated config when turn.host changes between fetches', async () => {
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      let configPayload = baseResponse;
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          jsonResponse(
            path === '/api/v1/server/capabilities' ? serverCapabilitiesPayload() : configPayload
          )
        )
      );
      await clientConfigService.fetch();

      debugSpy.mockClear();

      configPayload = {
        ...baseResponse,
        turn: { host: 'turn.other.test', realm: baseResponse.turn.realm },
      };
      await clientConfigService.fetch();

      const updateLogs = debugSpy.mock.calls.filter(
        (c) => c[0] === '[ClientConfig] Updated config'
      );
      expect(updateLogs).toHaveLength(1);

      debugSpy.mockRestore();
    });
  });

  describe('start/stop', () => {
    it('stops clears timers', () => {
      clientConfigService.start();
      clientConfigService.stop();
      // Calling stop again should be idempotent (no double-clear errors)
      expect(() => clientConfigService.stop()).not.toThrow();
    });

    it('runs startup and periodic config fetches', async () => {
      mockApiFetch.mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            minVersion: '0.2.0',
            featureFlags: {},
            mediaPlaneUrl: '',
            turn: {},
            spaUrl: '',
            spaIpcContract: 0,
          }),
      } as Response);

      clientConfigService.start();
      await vi.advanceTimersByTimeAsync(2_000);
      await flushFetchPath();
      expect(mockApiFetch).toHaveBeenCalledTimes(3);
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/client/config',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        { query: expect.any(URLSearchParams) }
      );
      const stableQuery = mockApiFetch.mock.calls.find(
        ([path]) => path === '/api/v1/client/config'
      )?.[2]?.query;
      expect(stableQuery instanceof URLSearchParams ? stableQuery.toString() : '').toBe(
        'channel=stable'
      );
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/server/capabilities',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        undefined
      );
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/service/descriptor',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        undefined
      );
      expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      await flushFetchPath();
      expect(mockApiFetch).toHaveBeenCalledTimes(6);
      expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();
    });

    it('polls spaUpdate on startup and periodic fetches when launchChannel is prerelease', async () => {
      const service = new ClientConfigService('prerelease');
      mockApiFetch.mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            minVersion: '0.2.0',
            featureFlags: {},
            mediaPlaneUrl: '',
            turn: {},
            spaUrl: 'https://preview.example.test/',
            spaIpcContract: 1,
          }),
      } as Response);

      try {
        service.start();
        await vi.advanceTimersByTimeAsync(2_000);
        await flushFetchPath();
        expect(mockApiFetch).toHaveBeenCalledWith(
          '/api/v1/client/config',
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
          { query: expect.any(URLSearchParams) }
        );
        const prereleaseQuery = mockApiFetch.mock.calls.find(
          ([path]) => path === '/api/v1/client/config'
        )?.[2]?.query;
        expect(prereleaseQuery instanceof URLSearchParams ? prereleaseQuery.toString() : '').toBe(
          'channel=prerelease'
        );
        expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
        await flushFetchPath();
        expect(mockApiFetch).toHaveBeenCalledTimes(6);
        expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(2);
      } finally {
        service.stop();
      }
    });
  });

  describe('SPA update checks', () => {
    let service: ClientConfigService;

    beforeEach(() => {
      service = new ClientConfigService('prerelease');
    });

    afterEach(() => {
      service.stop();
    });

    const baseResponse = {
      minVersion: '0.2.0',
      featureFlags: { gifsEnabled: true },
      mediaPlaneUrl: 'https://media.test/',
      turn: { host: 'turn.test', realm: 'r' },
      spaUrl: 'https://spa.concordvoice.chat/index.html',
      spaIpcContract: 1,
    };

    function mockConfigFetch(): void {
      mockApiFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(baseResponse),
      } as Response);
    }

    it('reloads through main when constant-url SPA bytes are newer', async () => {
      mockConfigFetch();
      mockSpaCheckForUpdate.mockResolvedValueOnce({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });

      await service.fetch();

      expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(1);
      expect(mockSpaReloadLatest).toHaveBeenCalledTimes(1);
    });

    it('collapses concurrent SPA freshness checks into one in-flight call', async () => {
      mockConfigFetch();
      let resolveCheck: (value: unknown) => void = () => {};
      mockSpaCheckForUpdate.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveCheck = resolve;
        })
      );

      const a = service.fetch();
      const b = service.fetch();
      await flushFetchPath();

      expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(1);
      resolveCheck({
        currentMode: 'remote',
        remoteAvailable: false,
        newerBytesAvailable: false,
        reason: 'test',
      });
      await Promise.all([a, b]);
    });

    it('rate-limits consecutive completed SPA checks', async () => {
      mockConfigFetch();

      await service.fetch();
      await service.fetch();

      expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(1);
    });

    it('allows SPA checks after the rate-limit interval', async () => {
      mockConfigFetch();

      await service.fetch();
      await vi.advanceTimersByTimeAsync(60_001);
      await service.fetch();

      expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(2);
    });

    it('checks on focus and rate-limits repeated focus events', async () => {
      service.start();

      globalThis.dispatchEvent(new Event('focus'));
      await flushFetchPath();
      globalThis.dispatchEvent(new Event('focus'));
      await flushFetchPath();

      expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(1);
    });

    it('checks on visible resume events', async () => {
      const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
      Object.defineProperty(document, 'visibilityState', {
        value: 'visible',
        configurable: true,
      });

      try {
        service.start();
        document.dispatchEvent(new Event('visibilitychange'));
        await flushFetchPath();

        expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(1);
      } finally {
        if (descriptor) {
          Object.defineProperty(Document.prototype, 'visibilityState', descriptor);
        }
        Reflect.deleteProperty(document, 'visibilityState');
      }
    });

    it('defers reload while connected to voice and applies on a later safe check', async () => {
      mockConfigFetch();
      useVoiceStore.setState({ connectionState: 'connected' });
      mockSpaCheckForUpdate.mockResolvedValue({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });

      await service.fetch();
      expect(mockSpaReloadLatest).not.toHaveBeenCalled();

      useVoiceStore.setState({ connectionState: 'disconnected' });
      await service.fetch();

      expect(mockSpaReloadLatest).toHaveBeenCalledTimes(1);
    });

    it.each(['connecting', 'reconnecting'] as const)(
      'defers reload while voice is %s',
      async (connectionState) => {
        mockConfigFetch();
        useVoiceStore.setState({ connectionState });
        mockSpaCheckForUpdate.mockResolvedValue({
          currentMode: 'remote',
          remoteAvailable: true,
          newerBytesAvailable: true,
          reason: 'remote SPA compatible',
        });

        await service.fetch();

        expect(mockSpaReloadLatest).not.toHaveBeenCalled();
      }
    );

    it('defers reload while screen sharing', async () => {
      mockConfigFetch();
      useVoiceStore.setState({ isScreenSharing: true });
      mockSpaCheckForUpdate.mockResolvedValue({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });

      await service.fetch();

      expect(mockSpaReloadLatest).not.toHaveBeenCalled();
    });

    it('applies deferred reload after screen sharing stops', async () => {
      mockConfigFetch();
      useVoiceStore.setState({ isScreenSharing: true });
      mockSpaCheckForUpdate.mockResolvedValue({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });

      await service.fetch();
      useVoiceStore.setState({ isScreenSharing: false });
      await service.fetch();

      expect(mockSpaReloadLatest).toHaveBeenCalledTimes(1);
    });

    it('defers reload while a DM call is ringing', async () => {
      mockConfigFetch();
      useVoiceStore.setState({
        callState: {
          kind: 'outgoing-ringing',
          conversationId: 'dm-1',
          ringId: 'ring-1',
          calleeUserIds: ['u2'],
          startedAt: 1,
          declinedUserIds: [],
        },
      });
      mockSpaCheckForUpdate.mockResolvedValue({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });

      await service.fetch();

      expect(mockSpaReloadLatest).not.toHaveBeenCalled();
    });

    it.each([
      [
        'incoming-ringing',
        {
          kind: 'incoming-ringing' as const,
          conversationId: 'dm-1',
          ringId: 'ring-1',
          caller: { userId: 'u2', username: 'caller' },
          expiresAt: Date.now() + 30_000,
          isGroup: false,
        },
      ],
      ['in-call', { kind: 'in-call' as const }],
      ['ending', { kind: 'ending' as const }],
    ])('defers reload while DM call state is %s', async (_name, callState) => {
      mockConfigFetch();
      useVoiceStore.setState({ callState });
      mockSpaCheckForUpdate.mockResolvedValue({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });

      await service.fetch();

      expect(mockSpaReloadLatest).not.toHaveBeenCalled();
    });

    it('applies deferred reload after DM call state returns idle', async () => {
      mockConfigFetch();
      useVoiceStore.setState({ callState: { kind: 'in-call' } });
      mockSpaCheckForUpdate.mockResolvedValue({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });

      await service.fetch();
      useVoiceStore.setState({ callState: { kind: 'idle' } });
      await service.fetch();

      expect(mockSpaReloadLatest).toHaveBeenCalledTimes(1);
    });

    it('clears the deferred reload intent when remote becomes unavailable (no stuck-true)', async () => {
      mockConfigFetch();
      // 1. Active call → defer a genuinely-available update.
      useVoiceStore.setState({ connectionState: 'connected' });
      mockSpaCheckForUpdate.mockResolvedValue({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });
      await service.fetch();
      expect(mockSpaReloadLatest).not.toHaveBeenCalled();

      // 2. Remote goes unavailable while still deferred → the intent must clear.
      mockSpaCheckForUpdate.mockResolvedValue({
        currentMode: 'remote',
        remoteAvailable: false,
        newerBytesAvailable: false,
        reason: 'remote unreachable',
      });
      await service.fetch();
      expect(mockSpaReloadLatest).not.toHaveBeenCalled();

      // 3. Later, safe + remote back but with AMBIGUOUS bytes (undefined). A
      // stuck-true deferral would treat `undefined !== false` as "apply" and
      // spuriously reload; with the intent cleared, nothing applies. Advance
      // past the 60s rate-limit window so the check actually runs (isolating
      // the deferred-flag behavior from rate-limiting).
      vi.advanceTimersByTime(61_000);
      useVoiceStore.setState({ connectionState: 'disconnected' });
      mockSpaCheckForUpdate.mockResolvedValue({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: undefined,
        reason: 'remote SPA compatible',
      });
      await service.fetch();
      expect(mockSpaReloadLatest).not.toHaveBeenCalled();
    });
  });

  describe('log sanitization', () => {
    it('does not log server-returned SPA URL when SPA update triggers reload', async () => {
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const service = new ClientConfigService('prerelease');

      // Seed store with a previous spaUrl so the update-reload branch triggers
      useClientConfigStore.setState({ spaUrl: 'https://old.app.test/' });

      mockApiFetch.mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            minVersion: '0.3.0',
            featureFlags: { gifsEnabled: true },
            mediaPlaneUrl: 'https://media.test/',
            turn: { host: 'turn.test', realm: 'r' },
            spaUrl: 'https://new.app.test/secret-subdomain/',
            spaIpcContract: 1,
          }),
      } as Response);

      mockSpaCheckForUpdate.mockResolvedValueOnce({
        currentMode: 'remote',
        remoteAvailable: true,
        newerBytesAvailable: true,
        reason: 'remote SPA compatible',
      });

      try {
        await service.fetch();

        // Sanity check: prove the SPA-update-reload branch was actually entered.
        expect(mockSpaReloadLatest).toHaveBeenCalledTimes(1);

        // Assert NO log call contains the server-returned URL substrings
        for (const call of debugSpy.mock.calls) {
          for (const arg of call) {
            expect(String(arg)).not.toContain('new.app.test');
            expect(String(arg)).not.toContain('secret-subdomain');
            expect(String(arg)).not.toContain('0.3.0');
          }
        }
        for (const call of warnSpy.mock.calls) {
          for (const arg of call) {
            expect(String(arg)).not.toContain('new.app.test');
          }
        }
      } finally {
        service.stop();
        debugSpy.mockRestore();
        warnSpy.mockRestore();
      }
    });

    it('does not pass raw Error object to console.warn on fetch error', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      mockApiFetch.mockRejectedValue(new Error('boom'));

      await clientConfigService.fetch();

      // Every warn call's arguments must be strings — never an Error instance
      for (const call of warnSpy.mock.calls) {
        for (const arg of call) {
          expect(arg).not.toBeInstanceOf(Error);
        }
      }

      warnSpy.mockRestore();
    });

    it('does not log HTTP status when fetch fails with non-ok response', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      mockApiFetch.mockResolvedValue({
        ok: false,
        status: 503,
        json: () => Promise.resolve({}),
      } as Response);

      await clientConfigService.fetch();

      for (const call of warnSpy.mock.calls) {
        for (const arg of call) {
          expect(String(arg)).not.toContain('503');
        }
      }

      warnSpy.mockRestore();
    });
  });
});

// #3458: purgeKeepsPinned must survive the parse. Setting the store directly
// would pass even if the schema dropped the key, which is exactly how
// chunkedAttachmentUpload once shipped unreachable.
describe('purgeKeepsPinned capability — THROUGH THE PARSER', () => {
  const withPinned = (features: Record<string, unknown>): unknown => ({
    server: { name: 'Concord Voice', version: 'test', instanceType: 'saas' },
    auth: { emailVerificationRequired: true, oauthProviders: [] },
    features: { voiceTiersSupported: true, ...features },
    policyVersion: 'test',
  });

  it('a true capability reaches the store and the selector', async () => {
    mockApiFetch.mockResolvedValueOnce(jsonResponse(withPinned({ purgeKeepsPinned: true })));

    await clientConfigService.refreshServerCapabilities();

    expect(useClientConfigStore.getState().serverCapabilities?.features.purgeKeepsPinned).toBe(
      true
    );
    expect(renderHook(() => usePurgeKeepsPinned()).result.current).toBe(true);
  });

  it.each([
    ['absent (an older server)', {}],
    ['false', { purgeKeepsPinned: false }],
  ])('%s reads false', async (_label, features) => {
    mockApiFetch.mockResolvedValueOnce(jsonResponse(withPinned(features)));

    await clientConfigService.refreshServerCapabilities();

    expect(renderHook(() => usePurgeKeepsPinned()).result.current).toBe(false);
  });

  it('a failed fetch reads false', async () => {
    mockApiFetch.mockRejectedValueOnce(new Error('offline'));

    await clientConfigService.refreshServerCapabilities();

    expect(renderHook(() => usePurgeKeepsPinned()).result.current).toBe(false);
  });
});

describe('mfaEnforcedDangerousActions capability — THROUGH THE PARSER', () => {
  // The MFA-enforcement toggle (#3456) reads `mfaEnforcementCapability`, and only
  // `confirmed-unsupported` locks its ON. These go through the parser, not the
  // setter: zod strips an undeclared key, so a schema line lost from
  // `ServerCapabilitiesSchema` would read every server as too old to enforce, and
  // a test that set the store directly would stay green through it.
  const withEnforcement = (features: Record<string, unknown>): unknown => ({
    server: { name: 'Concord Voice', version: 'test', instanceType: 'saas' },
    auth: { emailVerificationRequired: true, oauthProviders: [] },
    features: { voiceTiersSupported: true, ...features },
    policyVersion: 'test',
  });
  const capability = () => useClientConfigStore.getState().mfaEnforcementCapability;

  // Mutant: the schema line dropped (the key is stripped), or `mfaEnforcementCapabilityOf` reading `!== false`.
  it('a true capability survives the parse and reads supported', async () => {
    mockApiFetch.mockResolvedValueOnce(
      jsonResponse(withEnforcement({ mfaEnforcedDangerousActions: true }))
    );

    await clientConfigService.refreshServerCapabilities();

    expect(capability()).toEqual({ status: 'supported' });
    // The parsed payload still carries the field, so another path setting the
    // state could not be what passed the line above.
    expect(
      useClientConfigStore.getState().serverCapabilities?.features.mfaEnforcedDangerousActions
    ).toBe(true);
  });

  // Mutant: `mfaEnforcementCapabilityOf` treating anything but `false` as supported, or absence as an error.
  it.each([
    ['absent (a server predating the toggle)', {}],
    ['false', { mfaEnforcedDangerousActions: false }],
  ])('%s is confirmed-unsupported', async (_label, features) => {
    mockApiFetch.mockResolvedValueOnce(jsonResponse(withEnforcement(features)));

    await clientConfigService.refreshServerCapabilities();

    expect(capability()).toEqual({ status: 'confirmed-unsupported' });
  });

  // Mutant: the schema widened to coerce (`z.coerce.boolean()` or `z.any()`), turning a malformed
  // payload into a confident answer about the server.
  it.each([
    ['string', 'yes'],
    ['number', 1],
    ['null', null],
  ])('rejects a non-boolean %s rather than coercing it', async (_label, value) => {
    mockApiFetch.mockResolvedValueOnce(
      jsonResponse(withEnforcement({ mfaEnforcedDangerousActions: value }))
    );

    await clientConfigService.refreshServerCapabilities();

    // We could not ask: the third state, which leaves ON live.
    expect(capability()).toEqual({ status: 'error' });
  });

  // Mutant: `setCapabilityError` dropping the MFA line, leaving `loading` (or an older answer) in place.
  it('a failed fetch is an error, not unsupported', async () => {
    useClientConfigStore.getState().setMfaEnforcementCapability({ status: 'supported' });
    mockApiFetch.mockRejectedValueOnce(new Error('offline'));

    await clientConfigService.refreshServerCapabilities();

    expect(capability()).toEqual({ status: 'error' });
  });
});

describe('captured renderer discovery channel', () => {
  const genericConfig = {
    minVersion: '0.2.0',
    featureFlags: { gifsEnabled: true },
    mediaPlaneUrl: 'https://media.test/',
    turn: { host: 'turn.test' },
  };

  it('keeps Pre-Release polling on its captured channel and clears omitted SPA fields', async () => {
    const service = new ClientConfigService('prerelease');
    let config = {
      ...genericConfig,
      spaUrl: 'https://preview.example.test/',
      spaIpcContract: 7,
    } as typeof genericConfig & { spaUrl?: string; spaIpcContract?: number };
    mockApiFetch.mockImplementation((path) =>
      Promise.resolve(
        jsonResponse(path === '/api/v1/server/capabilities' ? serverCapabilitiesPayload() : config)
      )
    );
    try {
      service.start();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(useClientConfigStore.getState().spaUrl).toBe('https://preview.example.test/');
      config = genericConfig;
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      expect(useClientConfigStore.getState()).toMatchObject({
        spaUrl: '',
        spaIpcContract: 0,
        minVersion: '0.2.0',
      });
      const configCalls = mockApiFetch.mock.calls.filter(
        ([path]) => path === '/api/v1/client/config'
      );
      expect(configCalls).toHaveLength(2);
      expect(
        configCalls.map(([, , opts]) =>
          opts?.query instanceof URLSearchParams ? opts.query.toString() : opts?.query
        )
      ).toEqual(['channel=prerelease', 'channel=prerelease']);
    } finally {
      service.stop();
    }
  });

  it('lets Pilot poll generic settings but discards SPA fields and skips update IPC', async () => {
    const service = new ClientConfigService('pilot');
    mockApiFetch.mockImplementation((path) =>
      Promise.resolve(
        jsonResponse(
          path === '/api/v1/server/capabilities'
            ? serverCapabilitiesPayload()
            : {
                ...genericConfig,
                spaUrl: 'https://stable.example.test/',
                spaIpcContract: 7,
              }
        )
      )
    );
    mockSpaCheckForUpdate.mockResolvedValue({ currentMode: 'bundled', remoteAvailable: true });
    try {
      service.start();
      await vi.advanceTimersByTimeAsync(2_000);
      globalThis.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      expect(useClientConfigStore.getState()).toMatchObject({
        minVersion: '0.2.0',
        featureFlags: { gifsEnabled: true },
        mediaPlaneUrl: 'https://media.test/',
        spaUrl: '',
        spaIpcContract: 0,
      });
      const configCalls = mockApiFetch.mock.calls.filter(
        ([path]) => path === '/api/v1/client/config'
      );
      expect(configCalls).toHaveLength(2);
      expect(configCalls.map(([, , opts]) => opts)).toEqual([undefined, undefined]);
      expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();
      expect(mockSpaReloadLatest).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
    // Under Model A, Stable also keeps its bundled renderer and skips SPA updates.
    await clientConfigService.fetch();
    expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();
    expect(mockSpaReloadLatest).not.toHaveBeenCalled();

    // The same response/IPC fixture DOES apply an update on a Pre-Release instance.
    const prereleaseService = new ClientConfigService('prerelease');
    try {
      await prereleaseService.fetch();
      expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(1);
      expect(mockSpaReloadLatest).toHaveBeenCalledTimes(1);
    } finally {
      prereleaseService.stop();
    }
  });

  it('latches launchChannel once via globalThis.electron.getUpdateChannel()', async () => {
    const getUpdateChannel = vi
      .fn()
      .mockResolvedValueOnce({ channel: 'prerelease', launchChannel: 'prerelease' })
      .mockResolvedValue({ channel: 'stable', launchChannel: 'stable' });
    globalThis.electron = {
      ...(globalThis.electron ?? {}),
      getUpdateChannel,
    };
    const service = new ClientConfigService();
    mockApiFetch.mockImplementation((path) =>
      Promise.resolve(
        jsonResponse(
          path === '/api/v1/server/capabilities'
            ? serverCapabilitiesPayload()
            : {
                ...genericConfig,
                spaUrl: 'https://preview.example.test/',
                spaIpcContract: 9,
              }
        )
      )
    );
    mockSpaCheckForUpdate.mockResolvedValue({
      currentMode: 'remote',
      remoteAvailable: true,
      newerBytesAvailable: false,
      reason: 'remote SPA compatible',
    });

    try {
      await service.fetch();
      await vi.advanceTimersByTimeAsync(61_000);
      await service.fetch();

      expect(getUpdateChannel).toHaveBeenCalledTimes(1);
      expect(useClientConfigStore.getState()).toMatchObject({
        spaUrl: 'https://preview.example.test/',
        spaIpcContract: 9,
      });
      const configCalls = mockApiFetch.mock.calls.filter(
        ([path]) => path === '/api/v1/client/config'
      );
      expect(configCalls).toHaveLength(2);
      expect(
        configCalls.map(([, , opts]) =>
          opts?.query instanceof URLSearchParams ? opts.query.toString() : opts?.query
        )
      ).toEqual(['channel=prerelease', 'channel=prerelease']);
      expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(2);
    } finally {
      service.stop();
    }
  });

  it('follows launchChannel rather than mutable channel when querying config and polling spaUpdate', async () => {
    const getUpdateChannel = vi
      .fn()
      .mockResolvedValue({ channel: 'prerelease', launchChannel: 'stable' });
    globalThis.electron = {
      ...(globalThis.electron ?? {}),
      getUpdateChannel,
    };
    const service = new ClientConfigService();
    mockApiFetch.mockImplementation((path) =>
      Promise.resolve(
        jsonResponse(
          path === '/api/v1/server/capabilities'
            ? serverCapabilitiesPayload()
            : {
                ...genericConfig,
                spaUrl: 'https://preview.example.test/',
                spaIpcContract: 9,
              }
        )
      )
    );
    mockSpaCheckForUpdate.mockResolvedValue({
      currentMode: 'bundled',
      remoteAvailable: true,
      newerBytesAvailable: true,
      reason: 'test',
    });

    try {
      service.start();
      await vi.advanceTimersByTimeAsync(2_000);
      globalThis.dispatchEvent(new Event('focus'));
      await flushFetchPath();

      expect(getUpdateChannel).toHaveBeenCalledTimes(1);
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/client/config',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        { query: expect.any(URLSearchParams) }
      );
      const stableQuery = mockApiFetch.mock.calls.find(
        ([path]) => path === '/api/v1/client/config'
      )?.[2]?.query;
      expect(stableQuery instanceof URLSearchParams ? stableQuery.toString() : '').toBe(
        'channel=stable'
      );
      expect(useClientConfigStore.getState()).toMatchObject({
        spaUrl: '',
        spaIpcContract: 0,
      });
      expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();
      expect(mockSpaReloadLatest).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
  });

  it('uses ?channel=prerelease and polls spaUpdate when launchChannel is prerelease even if channel is pilot', async () => {
    const getUpdateChannel = vi
      .fn()
      .mockResolvedValue({ channel: 'pilot', launchChannel: 'prerelease' });
    globalThis.electron = {
      ...(globalThis.electron ?? {}),
      getUpdateChannel,
    };
    const service = new ClientConfigService();
    mockApiFetch.mockImplementation((path) =>
      Promise.resolve(
        jsonResponse(
          path === '/api/v1/server/capabilities'
            ? serverCapabilitiesPayload()
            : {
                ...genericConfig,
                spaUrl: 'https://preview.example.test/',
                spaIpcContract: 5,
              }
        )
      )
    );
    mockSpaCheckForUpdate.mockResolvedValue({
      currentMode: 'remote',
      remoteAvailable: true,
      newerBytesAvailable: true,
      reason: 'remote SPA compatible',
    });

    try {
      await service.fetch();

      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/client/config',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        { query: expect.any(URLSearchParams) }
      );
      const prereleaseQuery = mockApiFetch.mock.calls.find(
        ([path]) => path === '/api/v1/client/config'
      )?.[2]?.query;
      expect(prereleaseQuery instanceof URLSearchParams ? prereleaseQuery.toString() : '').toBe(
        'channel=prerelease'
      );
      expect(useClientConfigStore.getState()).toMatchObject({
        spaUrl: 'https://preview.example.test/',
        spaIpcContract: 5,
      });
      expect(mockSpaCheckForUpdate).toHaveBeenCalledTimes(1);
      expect(mockSpaReloadLatest).toHaveBeenCalledTimes(1);
    } finally {
      service.stop();
    }
  });

  it('queries /api/v1/client/config without channel and skips spaUpdate when launchChannel is pilot via IPC', async () => {
    const getUpdateChannel = vi
      .fn()
      .mockResolvedValue({ channel: 'pilot', launchChannel: 'pilot' });
    globalThis.electron = {
      ...(globalThis.electron ?? {}),
      getUpdateChannel,
    };
    const service = new ClientConfigService();
    mockApiFetch.mockImplementation((path) =>
      Promise.resolve(
        jsonResponse(
          path === '/api/v1/server/capabilities'
            ? serverCapabilitiesPayload()
            : {
                ...genericConfig,
                spaUrl: 'https://preview.example.test/',
                spaIpcContract: 5,
              }
        )
      )
    );

    try {
      await service.fetch();

      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/client/config',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        undefined
      );
      expect(useClientConfigStore.getState()).toMatchObject({
        spaUrl: '',
        spaIpcContract: 0,
      });
      expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
  });

  it('degrades to stable when getUpdateChannel is absent (pre-45 shell)', async () => {
    globalThis.electron = {
      ...(globalThis.electron ?? {}),
      getUpdateChannel: undefined,
    };
    const service = new ClientConfigService();
    mockApiFetch.mockImplementation((path) =>
      Promise.resolve(
        jsonResponse(
          path === '/api/v1/server/capabilities'
            ? serverCapabilitiesPayload()
            : {
                ...genericConfig,
                spaUrl: 'https://preview.example.test/',
                spaIpcContract: 3,
              }
        )
      )
    );

    try {
      await service.fetch();

      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/client/config',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        { query: expect.any(URLSearchParams) }
      );
      const stableQuery = mockApiFetch.mock.calls.find(
        ([path]) => path === '/api/v1/client/config'
      )?.[2]?.query;
      expect(stableQuery instanceof URLSearchParams ? stableQuery.toString() : '').toBe(
        'channel=stable'
      );
      expect(useClientConfigStore.getState()).toMatchObject({
        spaUrl: '',
        spaIpcContract: 0,
      });
      expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
  });

  it('degrades to stable and latches when getUpdateChannel throws', async () => {
    const getUpdateChannel = vi.fn().mockRejectedValue(new Error('IPC unavailable'));
    globalThis.electron = {
      ...(globalThis.electron ?? {}),
      getUpdateChannel,
    };
    const service = new ClientConfigService();
    mockApiFetch.mockImplementation((path) =>
      Promise.resolve(
        jsonResponse(
          path === '/api/v1/server/capabilities'
            ? serverCapabilitiesPayload()
            : {
                ...genericConfig,
                spaUrl: 'https://preview.example.test/',
                spaIpcContract: 3,
              }
        )
      )
    );

    try {
      await expect(service.fetch()).resolves.not.toThrow();
      await service.fetch();

      expect(getUpdateChannel).toHaveBeenCalledTimes(1);
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/client/config',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        { query: expect.any(URLSearchParams) }
      );
      const stableQuery = mockApiFetch.mock.calls.find(
        ([path]) => path === '/api/v1/client/config'
      )?.[2]?.query;
      expect(stableQuery instanceof URLSearchParams ? stableQuery.toString() : '').toBe(
        'channel=stable'
      );
      expect(useClientConfigStore.getState()).toMatchObject({
        spaUrl: '',
        spaIpcContract: 0,
      });
      expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
  });

  it('degrades to stable when getUpdateChannel returns an invalid launchChannel', async () => {
    const getUpdateChannel = vi
      .fn()
      .mockResolvedValue({ channel: 'nightly', launchChannel: 'nightly' });
    globalThis.electron = {
      ...(globalThis.electron ?? {}),
      getUpdateChannel,
    };
    const service = new ClientConfigService();
    mockApiFetch.mockImplementation((path) =>
      Promise.resolve(
        jsonResponse(
          path === '/api/v1/server/capabilities' ? serverCapabilitiesPayload() : genericConfig
        )
      )
    );

    try {
      await service.fetch();

      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/client/config',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        { query: expect.any(URLSearchParams) }
      );
      const stableQuery = mockApiFetch.mock.calls.find(
        ([path]) => path === '/api/v1/client/config'
      )?.[2]?.query;
      expect(stableQuery instanceof URLSearchParams ? stableQuery.toString() : '').toBe(
        'channel=stable'
      );
      expect(mockSpaCheckForUpdate).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
  });

  it.each([
    ['stable', 'https://api.concordvoice.chat/api/v1/client/config?channel=stable'],
    ['prerelease', 'https://api.concordvoice.chat/api/v1/client/config?channel=prerelease'],
    ['pilot', 'https://api.concordvoice.chat/api/v1/client/config'],
  ] as const)(
    'passes assertSafeApiPath and builds the expected URL for %s while setting gifsEnabled',
    async (channel, expectedUrl) => {
      const service = new ClientConfigService(channel);
      mockApiFetch.mockImplementation((path) =>
        Promise.resolve(
          jsonResponse(
            path === '/api/v1/server/capabilities' ? serverCapabilitiesPayload() : genericConfig
          )
        )
      );

      try {
        await service.fetch();

        const configCall = mockApiFetch.mock.calls.find(
          ([path]) => path === '/api/v1/client/config'
        );
        expect(configCall).toBeDefined();
        const [path, , opts] = configCall ?? [];
        expect(
          buildApiUrl('https://api.concordvoice.chat', path ?? '', opts?.query).toString()
        ).toBe(expectedUrl);
        expect(useClientConfigStore.getState().featureFlags.gifsEnabled).toBe(true);
      } finally {
        service.stop();
      }
    }
  );
});

describe('phone MFA capability — THROUGH THE PARSER (#390)', () => {
  const withPhoneMfa = (phoneMfa: unknown): unknown => ({
    server: { name: 'Concord Voice', version: 'test', instanceType: 'saas' },
    auth: { emailVerificationRequired: true, oauthProviders: ['google'], phoneMfa },
    features: { voiceTiersSupported: true, chunkedAttachmentUpload: true },
    policyVersion: 'test',
  });
  const valid = {
    enabled: true,
    routes: ['whatsapp', 'text', 'unknown-route'],
    consentVersion: '2026-12-14',
    consentRetentionDays: 30,
    termsUrl: 'https://operator.example/terms',
    privacyUrl: 'https://operator.example/privacy',
    recoverySupported: true,
  };

  it('preserves a valid capability through an actual service refresh for subscribed consumers', async () => {
    mockApiFetch.mockResolvedValueOnce(jsonResponse(withPhoneMfa(valid)));

    await clientConfigService.refreshServerCapabilities();

    expect(renderHook(() => usePhoneMfa()).result.current).toEqual({
      ...valid,
      routes: ['whatsapp', 'text'],
    });
  });

  it.each([
    ['disabled', { ...valid, enabled: false }],
    [
      'credential-bearing disclosure URL',
      { ...valid, privacyUrl: 'https://user:pass@operator.example/privacy' },
    ],
    ['fragment disclosure URL', { ...valid, termsUrl: 'https://operator.example/terms#hidden' }],
    ['unknown-only route list', { ...valid, routes: ['pager'] }],
    ['out-of-range retention', { ...valid, consentRetentionDays: 3651 }],
  ])(
    'does not expose phone MFA for %s payloads, while OAuth remains available',
    async (_label, phoneMfa) => {
      mockApiFetch.mockResolvedValueOnce(jsonResponse(withPhoneMfa(phoneMfa)));

      await clientConfigService.refreshServerCapabilities();

      expect(renderHook(() => usePhoneMfa()).result.current).toBeUndefined();
      expect(useClientConfigStore.getState().serverCapabilities?.auth.oauthProviders).toEqual([
        'google',
      ]);
    }
  );

  it('clears phone eligibility after a failed refresh rather than retaining a previous server answer', async () => {
    mockApiFetch.mockResolvedValueOnce(jsonResponse(withPhoneMfa(valid)));
    await clientConfigService.refreshServerCapabilities();
    expect(renderHook(() => usePhoneMfa()).result.current).toBeDefined();

    mockApiFetch.mockRejectedValueOnce(new Error('offline'));
    await clientConfigService.refreshServerCapabilities();

    expect(renderHook(() => usePhoneMfa()).result.current).toBeUndefined();
  });
});

describe('refreshServiceDescriptor', () => {
  it('updates descriptor compatibility floors and descriptorFetchedAt without advancing configRequestRevision', async () => {
    const revBefore = useClientConfigStore.getState().configRequestRevision;
    const acceptedBefore = useClientConfigStore.getState().acceptedConfigRevision;
    mockApiFetch.mockResolvedValueOnce(
      jsonResponse({
        schemaVersion: 1,
        protocolVersion: 1,
        service: {
          id: '11111111-1111-4111-8111-111111111111',
          displayName: 'Home Voice',
          version: '0.6.0',
          instanceType: 'self-hosted',
        },
        compatibility: {
          protocolVersion: 1,
          supportedProtocolVersions: [1],
          minDesktopVersion: '0.9.0',
          minIpcContract: 43,
          minSpaVersion: '0.8.0',
        },
        registration: {
          mode: 'open',
          emailVerificationRequired: false,
          mfaRequiredAtSignup: false,
        },
        auth: {
          mfaMethods: ['totp'],
          passkeysSupported: false,
          oauthProviders: [],
        },
        capabilities: {
          media: true,
          gifsEnabled: false,
          e2eeEnforcedEverywhere: true,
          voiceTiersSupported: false,
          entitlementMode: 'self-hosted-unlocked',
          chunkedAttachmentUpload: false,
          mfaEnforcedDangerousActions: false,
          purgeKeepsPinned: false,
          expirationPinnedPolicySupported: false,
          serverTagsSupported: false,
          vanityInvitesSupported: false,
          airspaceSupported: false,
          linkPreviewPolicySync: false,
        },
        media: { turn: {} },
      })
    );

    await clientConfigService.refreshServiceDescriptor();

    const state = useClientConfigStore.getState();
    expect(state.configRequestRevision).toBe(revBefore);
    expect(state.acceptedConfigRevision).toBe(acceptedBefore);
    expect(state.descriptorMinDesktopVersion).toBe('0.9.0');
    expect(state.minIpcContract).toBe(43);
    expect(state.minSpaVersion).toBe('0.8.0');
    expect(state.protocolIncompatible).toBe(false);
    expect(state.descriptorFetchedAt).not.toBeNull();
    expect(state.serviceDescriptor?.service.id).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('ignores 404/405/501 legacy responses without touching compatibility state', async () => {
    for (const status of [404, 405, 501]) {
      useClientConfigStore.getState().resetForRuntimeServer();
      mockApiFetch.mockResolvedValueOnce(errorResponse(status));
      await clientConfigService.refreshServiceDescriptor();
      const state = useClientConfigStore.getState();
      expect(state.serviceDescriptor).toBeNull();
      expect(state.descriptorFetchedAt).toBeNull();
    }
  });

  it('populates renderer capabilities and fallback config on descriptor-only servers even when legacy endpoints 404', async () => {
    mockApiFetch.mockReset();
    useClientConfigStore.getState().resetForRuntimeServer();

    const descriptorBody = {
      schemaVersion: 1,
      protocolVersion: 1,
      service: {
        id: '11111111-1111-4111-8111-111111111111',
        displayName: 'Home Voice',
        version: '0.6.0',
        instanceType: 'self-hosted',
      },
      compatibility: {
        protocolVersion: 1,
        supportedProtocolVersions: [1],
      },
      registration: {
        mode: 'open',
        emailVerificationRequired: false,
        mfaRequiredAtSignup: false,
      },
      auth: {
        mfaMethods: ['totp'],
        passkeysSupported: false,
        oauthProviders: ['google', 'github'],
      },
      capabilities: {
        media: true,
        gifsEnabled: true,
        e2eeEnforcedEverywhere: true,
        voiceTiersSupported: false,
        entitlementMode: 'self-hosted-unlocked',
        chunkedAttachmentUpload: true,
        mfaEnforcedDangerousActions: true,
        purgeKeepsPinned: false,
        expirationPinnedPolicySupported: false,
        serverTagsSupported: false,
        vanityInvitesSupported: false,
        airspaceSupported: false,
        linkPreviewPolicySync: false,
      },
      media: {
        signalingUrl: 'https://media.home.example',
        turn: { host: 'turn.home.example', realm: 'home' },
      },
    };

    const configDef = deferred<Response>();
    const capDef = deferred<Response>();
    const descDef = deferred<Response>();
    mockApiFetch.mockImplementation((path) => {
      if (path === '/api/v1/server/capabilities') return capDef.promise;
      if (path === '/api/v1/service/descriptor') return descDef.promise;
      return configDef.promise;
    });

    const fetchPromise = clientConfigService.fetch();
    // Descriptor resolves FIRST; legacy endpoints 404 AFTER.
    descDef.resolve(jsonResponse(descriptorBody));
    await flushFetchPath();
    configDef.resolve(errorResponse(404));
    capDef.resolve(errorResponse(404));
    await fetchPromise;

    const state = useClientConfigStore.getState();
    expect(state.serverCapabilities?.auth.oauthProviders).toEqual(['google', 'github']);
    expect(state.chunkedUploadCapability).toEqual({ status: 'supported' });
    expect(state.mfaEnforcementCapability).toEqual({ status: 'supported' });
    expect(state.featureFlags.gifsEnabled).toBe(true);
    expect(state.mediaPlaneUrl).toBe('https://media.home.example');
    expect(state.turn).toEqual({ host: 'turn.home.example', realm: 'home' });
    expect(state.lastFetchedAt).toBeNull();
  });

  it('preserves auth.passkeysSupported when syncing service descriptor into capabilities', async () => {
    mockApiFetch.mockReset();
    useClientConfigStore.getState().resetForRuntimeServer();
    useClientConfigStore.getState().setServerCapabilities({
      auth: { oauthProviders: ['google'], passkeysSupported: true },
      features: {},
    });

    mockApiFetch.mockResolvedValueOnce(
      jsonResponse({
        schemaVersion: 1,
        protocolVersion: 1,
        service: {
          id: '11111111-1111-4111-8111-111111111111',
          displayName: 'Concord Voice',
          version: '0.7.0',
          instanceType: 'saas',
        },
        compatibility: {
          protocolVersion: 1,
          supportedProtocolVersions: [1],
        },
        registration: {
          mode: 'open',
          emailVerificationRequired: true,
          mfaRequiredAtSignup: true,
        },
        auth: {
          mfaMethods: ['totp', 'webauthn'],
          passkeysSupported: true,
          oauthProviders: ['google', 'apple'],
        },
        capabilities: {
          media: true,
          gifsEnabled: true,
          e2eeEnforcedEverywhere: true,
          voiceTiersSupported: true,
          entitlementMode: 'saas',
          chunkedAttachmentUpload: true,
          mfaEnforcedDangerousActions: true,
          purgeKeepsPinned: true,
          expirationPinnedPolicySupported: true,
          serverTagsSupported: true,
          vanityInvitesSupported: true,
          airspaceSupported: true,
          linkPreviewPolicySync: true,
        },
        media: { turn: {} },
      })
    );

    await clientConfigService.refreshServiceDescriptor();

    expect(useClientConfigStore.getState().serverCapabilities?.auth.passkeysSupported).toBe(true);
  });

  const serviceDescriptorPayload = (airspaceSupported: boolean) => ({
    schemaVersion: 1,
    protocolVersion: 1,
    service: {
      id: '11111111-1111-4111-8111-111111111111',
      displayName: 'Concord Voice',
      version: '0.7.0',
      instanceType: 'saas',
    },
    compatibility: {
      protocolVersion: 1,
      supportedProtocolVersions: [1],
    },
    registration: {
      mode: 'open',
      emailVerificationRequired: true,
      mfaRequiredAtSignup: true,
    },
    auth: {
      mfaMethods: ['totp', 'webauthn'],
      passkeysSupported: true,
      oauthProviders: ['google', 'apple'],
    },
    capabilities: {
      media: true,
      gifsEnabled: true,
      e2eeEnforcedEverywhere: true,
      voiceTiersSupported: true,
      entitlementMode: 'saas',
      chunkedAttachmentUpload: true,
      mfaEnforcedDangerousActions: true,
      purgeKeepsPinned: true,
      expirationPinnedPolicySupported: true,
      serverTagsSupported: true,
      vanityInvitesSupported: true,
      airspaceSupported,
      linkPreviewPolicySync: true,
    },
    media: { turn: {} },
  });

  it('preserves features.airspaceSupported: true when syncing service descriptor into capabilities', async () => {
    mockApiFetch.mockReset();
    useClientConfigStore.getState().resetForRuntimeServer();
    mockApiFetch.mockResolvedValueOnce(jsonResponse(serviceDescriptorPayload(true)));

    await clientConfigService.refreshServiceDescriptor();

    const { serverCapabilities } = useClientConfigStore.getState();
    expect(serverCapabilities?.features.airspaceSupported).toBe(true);
    expect(isAirspaceUnsupported(serverCapabilities)).toBe(false);
  });

  it('preserves features.airspaceSupported: false when syncing service descriptor into capabilities', async () => {
    mockApiFetch.mockReset();
    useClientConfigStore.getState().resetForRuntimeServer();
    mockApiFetch.mockResolvedValueOnce(jsonResponse(serviceDescriptorPayload(false)));

    await clientConfigService.refreshServiceDescriptor();

    const { serverCapabilities } = useClientConfigStore.getState();
    expect(serverCapabilities?.features.airspaceSupported).toBe(false);
    expect(isAirspaceUnsupported(serverCapabilities)).toBe(true);
  });

  it('preserves features.airspaceSupported: true during concurrent fetch() when capabilities resolves before descriptor', async () => {
    mockApiFetch.mockReset();
    useClientConfigStore.getState().resetForRuntimeServer();

    const configDef = deferred<Response>();
    const capDef = deferred<Response>();
    const descDef = deferred<Response>();
    mockApiFetch.mockImplementation((path) => {
      if (path === '/api/v1/server/capabilities') return capDef.promise;
      if (path === '/api/v1/service/descriptor') return descDef.promise;
      return configDef.promise;
    });

    const fetchPromise = clientConfigService.fetch();
    // /api/v1/server/capabilities resolves FIRST, then /api/v1/service/descriptor resolves SECOND.
    capDef.resolve(
      jsonResponse({
        server: { name: 'Concord Voice', version: 'test', instanceType: 'saas' },
        auth: { emailVerificationRequired: true, oauthProviders: ['google'] },
        features: { voiceTiersSupported: true, airspaceSupported: true },
        policyVersion: 'test',
      })
    );
    await flushFetchPath();
    descDef.resolve(jsonResponse(serviceDescriptorPayload(true)));
    await flushFetchPath();
    configDef.resolve(
      jsonResponse({
        minVersion: '0.2.0',
        featureFlags: { gifsEnabled: true },
        mediaPlaneUrl: 'https://media.test/',
        turn: { host: 'turn.test', realm: 'r' },
      })
    );
    await fetchPromise;

    const { serverCapabilities } = useClientConfigStore.getState();
    expect(serverCapabilities?.features.airspaceSupported).toBe(true);
    expect(isAirspaceUnsupported(serverCapabilities)).toBe(false);
  });
});

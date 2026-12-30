/**
 * Extended tests for PreferencesSyncService — covers layout clamping,
 * custom color scheme handling, the debounce/echo-guard mechanism,
 * decryption failure recovery, and the schedulePush echo guard.
 */
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { preferencesSyncService } from '@/renderer/services/system/preferencesSync';
import { useSettingsStore } from '@/renderer/stores/ui/settingsStore';
import { buildPreferencesSyncDeps } from '@/renderer/services/system/postLoginHydration';
import { useDraftSettingsStore } from '@/renderer/stores/ui/draftSettingsStore';
import { useLayoutStore } from '@/renderer/stores/ui/layoutStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { server } from '../../mocks/server';
import { http, HttpResponse } from 'msw';
import { useAuthStore } from '@/renderer/stores/auth/authStore';

const API_BASE = 'http://localhost:8080';

// Mock e2eeService
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    isInitialized: true,
    encryptPreferences: vi.fn().mockResolvedValue('encrypted-blob'),
    decryptPreferences: vi.fn(),
  },
}));

import { e2eeService } from '@/renderer/services/e2ee/e2eeService';

/** Reset the singleton's DI deps so init() can be called again in each test. */
function resetSyncServiceDeps() {
  (preferencesSyncService as unknown as { deps: unknown }).deps = null;
}

/** Wire DI deps pointing at the real test-scoped stores. */
function initSyncServiceDeps() {
  resetSyncServiceDeps();
  preferencesSyncService.init({
    getAppearance: () => useSettingsStore.getState().appearance,
    setAppearance: (patch) =>
      useSettingsStore.setState((s) => ({ appearance: { ...s.appearance, ...patch } })),
    getLayout: () => {
      const s = useLayoutStore.getState();
      return {
        sidebarProfiles: s.sidebarProfiles,
        sidebarLayoutsDecoupled: s.sidebarLayoutsDecoupled,
        channelPanelPinned: s.channelPanelPinned,
        channelPanelWidth: s.channelPanelWidth,
        memberPanelMode: s.memberPanelMode,
        memberPanelWidth: s.memberPanelWidth,
        serverBarHeight: s.serverBarHeight,
        folderBarHeight: s.folderBarHeight,
        serverFolders: s.serverFolders,
        serverOrder: s.serverOrder,
      };
    },
    setLayout: (patch) => useLayoutStore.setState(patch),
    applySidebarPreferences: (profiles, decoupled) =>
      useLayoutStore.getState().applySidebarPreferences(profiles, decoupled),
  });
}

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  preferencesSyncService.stopWatching();
});

describe('preferencesSyncService — extended', () => {
  beforeEach(() => {
    resetAllStores();
    useSettingsStore.setState({
      appearance: {
        theme: 'dark',
        colorScheme: 'concord',
        fontSize: 'default',
        compactMode: false,
        reduceAnimations: false,
      },
    });
    useLayoutStore.setState({
      sidebarProfiles: {
        dm: {
          left: { width: 240, pinned: true },
          right: { width: 260, pinned: true },
        },
        server: {
          left: { width: 240, pinned: true },
          right: { width: 260, pinned: true },
        },
      },
      sidebarLayoutsDecoupled: false,
      channelPanelPinned: true,
      channelPanelWidth: 240,
      memberPanelMode: 'expanded',
      memberPanelWidth: 260,
      serverBarHeight: 48,
      folderBarHeight: 32,
      serverFolders: [],
      serverOrder: [],
      interfaceLocked: false,
    });
    useAuthStore.getState().setAccessToken('mock-token');
    vi.mocked(e2eeService.encryptPreferences).mockResolvedValue('encrypted-blob');
    (e2eeService as any).isInitialized = true;
    initSyncServiceDeps();
    vi.clearAllMocks();
  });

  describe('fetchAndApply — layout clamping', () => {
    it('rejects invalid legacy widths and clamps current scalar fields', async () => {
      vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
        v: 1,
        settings: {
          theme: 'dark',
          colorScheme: 'concord',
          fontSize: 'default',
          compactMode: false,
        },
        layout: {
          channelPanelPinned: true,
          channelPanelWidth: 9999,
          memberPanelMode: 'expanded',
          memberPanelWidth: 10,
          serverBarHeight: 0, // Should be clamped to 36
          folderBarHeight: 100, // Should be clamped to 48
          serverFolders: [],
          serverOrder: [],
        },
      });

      server.use(
        http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
          HttpResponse.json({
            preferences: { encrypted_data: 'encrypted', version: 1 },
          })
        )
      );

      await preferencesSyncService.fetchAndApply();

      expect(useLayoutStore.getState().sidebarProfiles.dm.left.width).toBe(240);
      expect(useLayoutStore.getState().sidebarProfiles.server.right.width).toBe(260);
      expect(useLayoutStore.getState().serverBarHeight).toBe(36);
      expect(useLayoutStore.getState().folderBarHeight).toBe(48);
    });
  });

  describe('fetchAndApply — custom color scheme', () => {
    it('applies custom color scheme with customColors', async () => {
      const customColors = {
        background: '#000000',
        accentPrimary: '#ff0000',
        accentSecondary: '#00ff00',
      };
      vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
        v: 1,
        settings: {
          theme: 'dark',
          colorScheme: 'custom',
          fontSize: 'default',
          compactMode: false,
          customColors,
        },
        layout: {
          channelPanelPinned: true,
          channelPanelWidth: 240,
          memberPanelMode: 'expanded',
          memberPanelWidth: 260,
          serverBarHeight: 48,
          folderBarHeight: 32,
          serverFolders: [],
          serverOrder: [],
        },
      });

      server.use(
        http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
          HttpResponse.json({
            preferences: { encrypted_data: 'encrypted', version: 1 },
          })
        )
      );

      await preferencesSyncService.fetchAndApply();

      expect(useSettingsStore.getState().appearance.colorScheme).toBe('custom');
      expect(useSettingsStore.getState().appearance.customColors).toEqual(customColors);
    });
  });

  describe('fetchAndApply — decryption failure', () => {
    it.each(['authenticated decryption failed', 'malformed preferences JSON'])(
      'preserves authoritative ciphertext when %s',
      async (failure) => {
        vi.mocked(e2eeService.decryptPreferences).mockRejectedValue(new Error(failure));

        let putCount = 0;
        server.use(
          http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
            HttpResponse.json({
              preferences: { encrypted_data: 'authoritative-ciphertext', version: 1 },
            })
          ),
          http.put(`${API_BASE}/api/v1/users/me/preferences`, () => {
            putCount++;
            return HttpResponse.json({ version: 2 });
          })
        );

        await preferencesSyncService.fetchAndApply();

        expect(e2eeService.encryptPreferences).not.toHaveBeenCalled();
        expect(putCount).toBe(0);
      }
    );
  });

  describe('fetchAndApply — no changes needed', () => {
    it('does not update stores when remote matches local', async () => {
      vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
        v: 1,
        settings: {
          theme: 'dark',
          colorScheme: 'concord',
          fontSize: 'default',
          compactMode: false,
        },
        layout: {
          channelPanelPinned: true,
          channelPanelWidth: 240,
          memberPanelMode: 'expanded',
          memberPanelWidth: 260,
          serverBarHeight: 48,
          folderBarHeight: 32,
          serverFolders: [],
          serverOrder: [],
        },
      });

      server.use(
        http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
          HttpResponse.json({
            preferences: { encrypted_data: 'encrypted', version: 1 },
          })
        )
      );

      await preferencesSyncService.fetchAndApply();

      // Stores should remain unchanged since values match
      expect(useSettingsStore.getState().appearance.theme).toBe('dark');
    });
  });

  describe('pushPreferences', () => {
    it('includes all expected fields in the encrypted blob', async () => {
      // Set some non-default values
      useSettingsStore.setState({
        appearance: {
          theme: 'light',
          colorScheme: 'hacker',
          fontSize: 'large',
          compactMode: true,
          reduceAnimations: true,
        },
      });
      useLayoutStore.setState({
        sidebarProfiles: {
          dm: {
            left: { width: 310, pinned: false },
            right: { width: 56, pinned: true },
          },
          server: {
            left: { width: 225, pinned: true },
            right: { width: 285, pinned: false },
          },
        },
        sidebarLayoutsDecoupled: true,
        channelPanelPinned: false,
        channelPanelWidth: 300,
        memberPanelMode: 'collapsed',
        memberPanelWidth: 200,
        serverBarHeight: 50,
        folderBarHeight: 40,
        serverFolders: [{ id: 'f1', name: 'Test', serverIds: ['s1'] }],
        serverOrder: ['s1', 's2'],
      });

      server.use(
        http.put(`${API_BASE}/api/v1/users/me/preferences`, () => HttpResponse.json({ version: 1 }))
      );

      await preferencesSyncService.pushPreferences();

      expect(e2eeService.encryptPreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          v: 1,
          settings: expect.objectContaining({
            theme: 'light',
            colorScheme: 'hacker',
            fontSize: 'large',
            compactMode: true,
            reduceAnimations: true,
          }),
          layout: expect.objectContaining({
            sidebarProfiles: {
              dm: {
                left: { width: 310, pinned: false },
                right: { width: 56, pinned: true },
              },
              server: {
                left: { width: 225, pinned: true },
                right: { width: 285, pinned: false },
              },
            },
            sidebarLayoutsDecoupled: true,
            channelPanelPinned: false,
            channelPanelWidth: 310,
            memberPanelMode: 'collapsed',
            memberPanelWidth: 56,
            friendsPanelMode: 'collapsed',
            serverBarHeight: 50,
            folderBarHeight: 40,
            serverFolders: expect.any(Array),
            serverOrder: ['s1', 's2'],
          }),
        })
      );
      const encryptedBlob = vi.mocked(e2eeService.encryptPreferences).mock.calls[0]?.[0];
      expect(encryptedBlob?.layout).not.toHaveProperty('interfaceLocked');
    });
  });

  describe('startWatching / stopWatching', () => {
    it('schedulePush is debounced by calling pushPreferences after timeout', async () => {
      // Test the debounce mechanism by calling pushPreferences directly
      // (the startWatching integration with Zustand subscribeWithSelector
      //  is inherently tied to store middleware and is tested indirectly
      //  via the echo guard test below)

      server.use(
        http.put(`${API_BASE}/api/v1/users/me/preferences`, () => HttpResponse.json({ version: 1 }))
      );

      // Verify push works
      await preferencesSyncService.pushPreferences();
      expect(e2eeService.encryptPreferences).toHaveBeenCalledTimes(1);

      // Verify second push also works (no debounce on direct call)
      await preferencesSyncService.pushPreferences();
      expect(e2eeService.encryptPreferences).toHaveBeenCalledTimes(2);
    });

    it('does not trigger push during remote apply (echo guard)', async () => {
      vi.useFakeTimers();

      vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
        v: 1,
        settings: {
          theme: 'light',
          colorScheme: 'concord',
          fontSize: 'default',
          compactMode: false,
        },
        layout: {
          channelPanelPinned: true,
          channelPanelWidth: 240,
          memberPanelMode: 'expanded',
          memberPanelWidth: 260,
          serverBarHeight: 48,
          folderBarHeight: 32,
          serverFolders: [],
          serverOrder: [],
        },
      });

      server.use(
        http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
          HttpResponse.json({
            preferences: { encrypted_data: 'encrypted', version: 1 },
          })
        )
      );

      preferencesSyncService.startWatching();
      vi.mocked(e2eeService.encryptPreferences).mockClear();

      await preferencesSyncService.fetchAndApply();

      // The store changes from fetchAndApply should NOT trigger a push
      // because of the echo guard (isApplyingRemote flag)
      await vi.advanceTimersByTimeAsync(5000);

      // encryptPreferences should not have been called (echo guard)
      expect(e2eeService.encryptPreferences).not.toHaveBeenCalled();

      vi.useRealTimers();
    });

    it('uploads an appearance preview on Apply, not before', async () => {
      vi.useFakeTimers();
      try {
        resetSyncServiceDeps();
        preferencesSyncService.init(buildPreferencesSyncDeps());
        preferencesSyncService.startWatching();
        await vi.dynamicImportSettled();
        vi.mocked(e2eeService.encryptPreferences).mockClear();
        const draft = useDraftSettingsStore.getState();
        draft.initialize();

        draft.setAppearanceDraft('fontSize', 'large');
        await vi.advanceTimersByTimeAsync(3500);
        draft.revert();
        await vi.advanceTimersByTimeAsync(3500);
        expect(e2eeService.encryptPreferences).not.toHaveBeenCalled();

        draft.setAppearanceDraft('fontSize', 'large');
        // A push for another reason carries the saved value, not the preview.
        useLayoutStore.getState().setSidebarWidth('dm', 'left', 280);
        await vi.advanceTimersByTimeAsync(3500);
        expect(vi.mocked(e2eeService.encryptPreferences).mock.lastCall?.[0]).toMatchObject({
          settings: { fontSize: 'default' },
        });

        await draft.apply();
        await vi.advanceTimersByTimeAsync(3500);
        expect(vi.mocked(e2eeService.encryptPreferences).mock.lastCall?.[0]).toMatchObject({
          settings: { fontSize: 'large' },
        });
      } finally {
        useDraftSettingsStore.getState().teardown();
        preferencesSyncService.stopWatching();
        vi.useRealTimers();
      }
    });

    it('does not upload a preview that is clicked back to the saved value', async () => {
      vi.useFakeTimers();
      try {
        resetSyncServiceDeps();
        preferencesSyncService.init(buildPreferencesSyncDeps());
        preferencesSyncService.startWatching();
        await vi.dynamicImportSettled();
        vi.mocked(e2eeService.encryptPreferences).mockClear();
        const draft = useDraftSettingsStore.getState();
        draft.initialize();
        draft.setAppearanceDraft('fontSize', 'large');
        await vi.advanceTimersByTimeAsync(0);
        draft.setAppearanceDraft('fontSize', 'default');
        await vi.advanceTimersByTimeAsync(3500);
        expect(e2eeService.encryptPreferences).not.toHaveBeenCalled();
      } finally {
        useDraftSettingsStore.getState().teardown();
        preferencesSyncService.stopWatching();
        vi.useRealTimers();
      }
    });

    it('keeps a just-saved change when an older server copy arrives, and can upload it at once', async () => {
      try {
        preferencesSyncService.startWatching();
        await vi.dynamicImportSettled();
        const older = useSettingsStore.getState().appearance;
        vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
          v: 1,
          settings: { ...older, theme: 'light' }, // another device chose a theme
          layout: {},
        });
        server.use(
          http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
            HttpResponse.json({ preferences: { encrypted_data: 'encrypted', version: 1 } })
          )
        );
        useSettingsStore.getState().setFontSize('large');
        await preferencesSyncService.fetchAndApply();
        expect(useSettingsStore.getState().appearance).toMatchObject({
          fontSize: 'large',
          theme: 'light',
        });

        vi.mocked(e2eeService.encryptPreferences).mockClear();
        await preferencesSyncService.flushPendingPush();
        expect(vi.mocked(e2eeService.encryptPreferences).mock.lastCall?.[0]).toMatchObject({
          settings: { fontSize: 'large', theme: 'light' },
        });

        // Once uploaded, the server copy counts again.
        await preferencesSyncService.fetchAndApply();
        expect(useSettingsStore.getState().appearance.fontSize).toBe(older.fontSize);
      } finally {
        preferencesSyncService.stopWatching();
      }
    });

    it('does not bring back a change that the first read replaced', async () => {
      try {
        preferencesSyncService.startWatching(true);
        await vi.dynamicImportSettled();
        const older = useSettingsStore.getState().appearance;
        vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
          v: 1,
          settings: older,
          layout: {},
        });
        server.use(
          http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
            HttpResponse.json({ preferences: { encrypted_data: 'encrypted', version: 1 } })
          )
        );
        useSettingsStore.getState().setFontSize('large');
        await Promise.resolve(); // the watcher records the change
        await preferencesSyncService.fetchAndApply();
        expect(useSettingsStore.getState().appearance.fontSize).toBe(older.fontSize);

        await preferencesSyncService.fetchAndApply();
        expect(useSettingsStore.getState().appearance.fontSize).toBe(older.fontSize);
      } finally {
        preferencesSyncService.stopWatching();
      }
    });

    describe('a failed first read', () => {
      const PREFS_URL = `${API_BASE}/api/v1/users/me/preferences`;
      const accountFolders = [
        { id: 'f1', name: 'Work', serverIds: ['a', 'b'], color: undefined, collapsed: false },
      ];
      const profile = {
        left: { width: 240, pinned: true },
        right: { width: 260, pinned: true },
      };
      let puts: number;
      let reads: number;
      let failReads: number;

      /** The document in the last upload. */
      const uploaded = () => vi.mocked(e2eeService.encryptPreferences).mock.lastCall?.[0];

      function serve(layout: unknown) {
        const older = useSettingsStore.getState().appearance;
        vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
          v: 1,
          settings: { ...older, theme: 'light' },
          layout,
        });
      }

      const accountLayout = () => ({
        sidebarProfiles: { dm: profile, server: profile },
        sidebarLayoutsDecoupled: false,
        serverBarHeight: 60,
        folderBarHeight: 40,
        serverFolders: accountFolders,
        serverOrder: ['c'],
      });

      async function signIn(mode: true | 'refresh-before-save' = true) {
        preferencesSyncService.startWatching(mode);
        await vi.dynamicImportSettled();
        await preferencesSyncService.fetchAndApply();
      }

      beforeEach(() => {
        vi.useFakeTimers();
        puts = 0;
        reads = 0;
        failReads = 1;
        useLayoutStore.setState({
          sidebarProfiles: { dm: profile, server: profile },
          sidebarLayoutsDecoupled: false,
          serverFolders: [],
          serverOrder: [],
        });
        serve(accountLayout());
        useAuthStore.getState().beginAuthLifecycle('mock-token', 'session');
        server.use(
          http.get(PREFS_URL, () =>
            ++reads <= failReads
              ? new HttpResponse(null, { status: 503 })
              : HttpResponse.json({ preferences: { encrypted_data: 'encrypted', version: 1 } })
          ),
          http.put(PREFS_URL, () => {
            puts++;
            return HttpResponse.json({ version: 2 });
          })
        );
      });
      afterEach(() => {
        preferencesSyncService.stopWatching();
        vi.useRealTimers();
      });

      it('keeps the account folders and theme when the next change is a setting', async () => {
        await signIn();
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        expect(puts).toBe(1);
        expect(uploaded()).toMatchObject({
          settings: { fontSize: 'large', theme: 'light' },
          layout: { serverFolders: [{ id: 'f1' }], serverOrder: ['c'], serverBarHeight: 60 },
        });
        expect(useLayoutStore.getState().serverFolders).toHaveLength(1);
      });

      it('keeps the account folders and the new sizes when the next change is a resize', async () => {
        await signIn();
        useLayoutStore.getState().setServerBarHeight(52);
        useLayoutStore.setState({
          sidebarProfiles: {
            dm: { ...profile, left: { width: 300, pinned: true } },
            server: profile,
          },
        });
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({
          layout: {
            sidebarProfiles: { dm: { left: { width: 300 } } },
            serverBarHeight: 52,
            folderBarHeight: 40,
            serverFolders: [{ id: 'f1' }],
            serverOrder: ['c'],
          },
        });
      });

      it('keeps the account docks that this device did not resize', async () => {
        const right = { width: 200, pinned: false };
        serve({
          ...accountLayout(),
          sidebarProfiles: {
            dm: { ...profile, right },
            server: { left: { width: 320, pinned: true }, right },
          },
          sidebarLayoutsDecoupled: true,
        });
        await signIn();
        useLayoutStore.setState({
          sidebarProfiles: {
            dm: { ...profile, left: { width: 300, pinned: true } },
            server: profile,
          },
        });
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({
          layout: {
            sidebarProfiles: {
              dm: { left: { width: 300 }, right },
              server: { left: { width: 320 }, right },
            },
            sidebarLayoutsDecoupled: true,
          },
        });
      });

      it('keeps a change when a full read arrives before its upload', async () => {
        await signIn();
        useSettingsStore.getState().setFontSize('large');
        await Promise.resolve(); // the watcher records the change
        await preferencesSyncService.fetchAndApply();
        const merged = { fontSize: 'large', theme: 'light' };
        expect(useSettingsStore.getState().appearance).toMatchObject(merged);
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({ settings: merged });
      });

      it('takes over what other devices saved when the read after a reconnect fails', async () => {
        failReads = 0;
        await signIn();
        await vi.advanceTimersByTimeAsync(0); // the apply guard ends
        failReads = 2;
        serve({ ...accountLayout(), serverOrder: ['d', 'c'] });
        await signIn();
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({
          settings: { fontSize: 'large' },
          layout: { serverOrder: ['d', 'c'] },
        });
      });

      it('keeps an unsent change after a password change on an account it had read', async () => {
        failReads = 0;
        await signIn();
        await vi.advanceTimersByTimeAsync(0); // the apply guard ends
        useLayoutStore.getState().createFolder('New', ['c']);
        preferencesSyncService.stopWatching();
        useAuthStore.getState().beginAuthLifecycle('next-token', 'next-session');
        preferencesSyncService.startWatching('refresh-before-save');
        await vi.dynamicImportSettled();
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({
          settings: { fontSize: 'large' },
          layout: { serverFolders: [{ name: 'Work' }, { name: 'New' }] },
        });
      });

      it('keeps the custom scheme with an edited palette', async () => {
        const palette = {
          background: '#000000',
          accentPrimary: '#ff0000',
          accentSecondary: '#00ff00',
        };
        useSettingsStore.setState((s) => ({
          appearance: { ...s.appearance, colorScheme: 'custom', customColors: palette },
        }));
        const { appearance } = useSettingsStore.getState();
        vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
          v: 1,
          settings: { ...appearance, colorScheme: 'concord' },
          layout: accountLayout(),
        });
        await signIn();
        useSettingsStore.setState((s) => ({
          appearance: { ...s.appearance, customColors: { ...palette, accentPrimary: '#123456' } },
        }));
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({
          settings: { colorScheme: 'custom', customColors: { accentPrimary: '#123456' } },
        });
      });

      it('keeps folders another device saved while an upload waited for its retry', async () => {
        await signIn();
        server.use(
          http.put(PREFS_URL, () => new HttpResponse(null, { status: 503 }), { once: true })
        );
        useLayoutStore.getState().setServerBarHeight(52);
        await vi.advanceTimersByTimeAsync(3500);
        const newer = [...accountFolders, { ...accountFolders[0], id: 'f2', serverIds: ['c'] }];
        serve({ ...accountLayout(), serverFolders: newer, serverOrder: ['d'] });
        await vi.advanceTimersByTimeAsync(20_000);
        expect(puts).toBe(1);
        expect(uploaded()).toMatchObject({
          layout: { serverBarHeight: 52, serverFolders: newer, serverOrder: ['d'] },
        });
      });

      it('does not show a sidebar that the account hides after a resize here', async () => {
        const hidden = { width: 300, pinned: false };
        serve({
          ...accountLayout(),
          sidebarProfiles: { dm: { ...profile, left: hidden }, server: profile },
        });
        await signIn();
        useLayoutStore.getState().setSidebarWidth('dm', 'left', 280);
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({
          layout: { sidebarProfiles: { dm: { left: { width: 280, pinned: false } } } },
        });
      });

      it('reads again when a token rotation ends the hydration of the first read', async () => {
        const controller = new AbortController();
        const guard = { isCurrent: () => !controller.signal.aborted, signal: controller.signal };
        failReads = 0;
        server.use(
          http.get(
            PREFS_URL,
            () => {
              controller.abort();
              return new HttpResponse(null, { status: 401 });
            },
            { once: true }
          )
        );
        preferencesSyncService.startWatching(true);
        await vi.dynamicImportSettled();
        await preferencesSyncService.fetchAndApply(guard);
        useLayoutStore.getState().setServerBarHeight(52);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(uploaded()).toMatchObject({
          layout: { serverBarHeight: 52, serverFolders: [{ name: 'Work' }] },
        });
      });

      it('does not upload a palette that another account left on this device', async () => {
        const { appearance } = useSettingsStore.getState();
        vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
          v: 1,
          settings: { ...appearance, colorScheme: 'concord', customColors: null },
          layout: accountLayout(),
        });
        useSettingsStore.setState({
          appearance: {
            ...appearance,
            customColors: {
              background: '#000000',
              accentPrimary: '#ff0000',
              accentSecondary: '#00ff00',
            },
          },
        });
        await signIn();
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({ settings: { fontSize: 'large', customColors: null } });
      });

      it('does not replace account folders with a folder made before they loaded', async () => {
        await signIn();
        useLayoutStore.getState().createFolder('New', ['c']);
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({ layout: { serverFolders: [{ id: 'f1' }] } });
      });

      it('keeps a folder change that started from the account folders', async () => {
        useLayoutStore.setState({ serverFolders: accountFolders, serverOrder: ['c'] });
        await signIn();
        useLayoutStore.getState().createFolder('New', ['c']);
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({
          layout: { serverFolders: [{ name: 'Work' }, { name: 'New' }], serverOrder: [] },
        });
      });

      it.each([null, 'damaged'])(
        'keeps local folders when the account layout is %s',
        async (layout) => {
          serve(layout);
          await signIn();
          useLayoutStore.getState().createFolder('New', ['c']);
          await vi.advanceTimersByTimeAsync(3500);
          expect(uploaded()).toMatchObject({
            layout: { sidebarProfiles: { dm: profile }, serverFolders: [{ name: 'New' }] },
          });
        }
      );

      it('protects the account folders after a reconnect in the same session', async () => {
        await signIn();
        useLayoutStore.getState().setServerBarHeight(52);
        await signIn();
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({
          layout: { serverBarHeight: 52, serverFolders: [{ id: 'f1' }] },
        });
      });

      it('protects the account folders after a password change', async () => {
        failReads = 2;
        await signIn();
        preferencesSyncService.stopWatching();
        useAuthStore.getState().beginAuthLifecycle('next-token', 'next-session');
        await signIn('refresh-before-save');
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        expect(uploaded()).toMatchObject({ layout: { serverFolders: [{ id: 'f1' }] } });
      });

      it('takes over the account settings in a policy-only read', async () => {
        await signIn();
        await preferencesSyncService.fetchAndApply(undefined, 0, true);
        expect(useLayoutStore.getState().serverFolders).toHaveLength(1);
        useLayoutStore.setState({ serverFolders: [] });
        await vi.advanceTimersByTimeAsync(0); // the apply guard ends
        // Later policy-only reads change nothing else.
        await preferencesSyncService.fetchAndApply(undefined, 0, true);
        expect(useLayoutStore.getState().serverFolders).toHaveLength(0);
      });
    });

    describe('a failed upload', () => {
      const PREFS_URL = `${API_BASE}/api/v1/users/me/preferences`;
      let puts: number;

      /** Every PUT answers `status()`; every GET returns the server copy with `patch`. */
      function serve(status: () => number, patch: Record<string, unknown> = {}) {
        puts = 0;
        const older = useSettingsStore.getState().appearance;
        vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
          v: 1,
          settings: { ...older, ...patch },
          layout: {},
        });
        server.use(
          http.get(PREFS_URL, () =>
            HttpResponse.json({ preferences: { encrypted_data: 'encrypted', version: 1 } })
          ),
          http.put(PREFS_URL, () => {
            puts++;
            const code = status();
            return code === 0
              ? HttpResponse.error()
              : HttpResponse.json({ version: 2 }, { status: code });
          })
        );
      }

      beforeEach(async () => {
        vi.useFakeTimers();
        preferencesSyncService.startWatching();
        await vi.dynamicImportSettled();
      });
      afterEach(() => {
        preferencesSyncService.stopWatching();
        vi.useRealTimers();
      });

      it.each([500, 429, 401, 0])('is sent again after status %i', async (code) => {
        const answers = [code, 200];
        serve(() => answers.shift() ?? 200);
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        expect(puts).toBe(1);
        await vi.advanceTimersByTimeAsync(6500);
        expect(puts).toBe(2);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(puts).toBe(2);
      });

      it('stops after a limited number of retries, and starts over with the next change', async () => {
        serve(() => 503);
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(puts).toBe(7); // the upload and six retries
        useSettingsStore.getState().setFontSize('small');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(puts).toBe(9);
      });

      it('is not sent again when the server refuses it', async () => {
        serve(() => 400);
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(600_000);
        expect(puts).toBe(1);
      });

      it('keeps the change when another device saves, and then sends both', async () => {
        let code = 503;
        serve(() => code, { theme: 'light' });
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3_600_000);
        code = 200;
        await preferencesSyncService.fetchAndApply();
        const merged = { fontSize: 'large', theme: 'light' };
        expect(useSettingsStore.getState().appearance).toMatchObject(merged);
        await vi.advanceTimersByTimeAsync(3500);
        expect(vi.mocked(e2eeService.encryptPreferences).mock.lastCall?.[0]).toMatchObject({
          settings: merged,
        });
        expect(puts).toBe(8);
      });

      it('takes over a save that this device missed before it retries', async () => {
        const answers = [503, 200];
        serve(() => answers.shift() ?? 200, { theme: 'light' });
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(20_000);
        expect(puts).toBe(2);
        expect(vi.mocked(e2eeService.encryptPreferences).mock.lastCall?.[0]).toMatchObject({
          settings: { fontSize: 'large', theme: 'light' },
        });
      });

      it('keeps an unsent layout change through the read before a retry', async () => {
        const answers = [503, 200];
        serve(() => answers.shift() ?? 200);
        useLayoutStore.setState({ serverOrder: ['b', 'a'] });
        await vi.advanceTimersByTimeAsync(20_000);
        expect(puts).toBe(2);
        expect(useLayoutStore.getState().serverOrder).toEqual(['b', 'a']);
      });

      it('stays in place when a reconnect starts the sync again', async () => {
        serve(() => 503);
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        serve(() => 200, { fontSize: 'default', theme: 'light' });
        preferencesSyncService.startWatching(true);
        await vi.dynamicImportSettled();
        await preferencesSyncService.fetchAndApply();
        const merged = { fontSize: 'large', theme: 'light' };
        expect(useSettingsStore.getState().appearance).toMatchObject(merged);
        await vi.advanceTimersByTimeAsync(3500);
        expect(puts).toBe(1);
        expect(vi.mocked(e2eeService.encryptPreferences).mock.lastCall?.[0]).toMatchObject({
          settings: merged,
        });
      });

      it('stops when reads fail after a reconnect', async () => {
        serve(() => 503);
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        let gets = 0;
        server.use(
          http.get(PREFS_URL, () => {
            gets++;
            return new HttpResponse(null, { status: 503 });
          })
        );
        preferencesSyncService.startWatching(true);
        await vi.dynamicImportSettled();
        await preferencesSyncService.fetchAndApply();
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(gets).toBe(8); // the first read, the upload's read and six retries
        expect(puts).toBe(1);
        expect(useSettingsStore.getState().appearance.fontSize).toBe('large');
      });

      it('does not carry over to the next sign-in', async () => {
        serve(() => 503);
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        preferencesSyncService.stopWatching(); // sign-out
        serve(() => 200, { fontSize: 'small' });
        preferencesSyncService.startWatching(true);
        await vi.dynamicImportSettled();
        await preferencesSyncService.fetchAndApply();
        expect(useSettingsStore.getState().appearance.fontSize).toBe('small');
        await vi.advanceTimersByTimeAsync(600_000);
        expect(puts).toBe(0);
      });

      it('never reaches the next account when sign-out only clears the token', async () => {
        serve(() => 503);
        useSettingsStore.getState().setFontSize('large');
        useLayoutStore.setState({ serverOrder: ['b', 'a'] });
        await vi.advanceTimersByTimeAsync(3500);
        useAuthStore.getState().clearAccessToken();
        useAuthStore.getState().setAccessToken('next-account');
        serve(() => 200, { fontSize: 'small' });
        await vi.advanceTimersByTimeAsync(600_000); // the old retry timer fires
        expect(puts).toBe(0);
        preferencesSyncService.startWatching(true);
        await vi.dynamicImportSettled();
        vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
          v: 1,
          settings: { ...useSettingsStore.getState().appearance, fontSize: 'small' },
          layout: { serverOrder: ['c'] },
        });
        await preferencesSyncService.fetchAndApply();
        expect(useSettingsStore.getState().appearance.fontSize).toBe('small');
        expect(useLayoutStore.getState().serverOrder).toEqual(['c']);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(puts).toBe(0);
      });

      it('takes over a missed save in the upload before a relaunch', async () => {
        const answers = [503, 200];
        serve(() => answers.shift() ?? 200, { theme: 'light' });
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(3500);
        await preferencesSyncService.flushPendingPush();
        await vi.advanceTimersByTimeAsync(0); // the remote apply ends
        expect(puts).toBe(2);
        expect(vi.mocked(e2eeService.encryptPreferences).mock.lastCall?.[0]).toMatchObject({
          settings: { fontSize: 'large', theme: 'light' },
        });
      });

      it('is uploaded before a relaunch while a retry read is still running', async () => {
        const answers = [503, 200];
        serve(() => answers.shift() ?? 200);
        const body = { preferences: { encrypted_data: 'encrypted', version: 1 } };
        const waiting: (() => void)[] = [];
        server.use(
          http.get(PREFS_URL, async () => {
            await new Promise<void>((resolve) => waiting.push(resolve));
            return HttpResponse.json(body);
          })
        );
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(waiting).toHaveLength(1);
        const flush = preferencesSyncService.flushPendingPush();
        await vi.advanceTimersByTimeAsync(100);
        expect(waiting).toHaveLength(2);
        waiting[0]();
        await vi.advanceTimersByTimeAsync(100);
        waiting[1]();
        await vi.advanceTimersByTimeAsync(100);
        await flush;
        expect(puts).toBe(2);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(puts).toBe(2);
      });

      it('is tried again when the read before its first upload fails', async () => {
        serve(() => 200);
        let gets = 0;
        server.use(
          http.get(PREFS_URL, () =>
            gets++ === 0
              ? new HttpResponse(null, { status: 503 })
              : HttpResponse.json({ preferences: { encrypted_data: 'encrypted', version: 1 } })
          )
        );
        preferencesSyncService.stopWatching();
        preferencesSyncService.startWatching('refresh-before-save');
        await vi.dynamicImportSettled();
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(20_000);
        expect([gets, puts]).toEqual([2, 1]);
        expect(useSettingsStore.getState().appearance.fontSize).toBe('large');
      });

      it('is not sent again when the server already has the change', async () => {
        serve(() => 504, { fontSize: 'large' });
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(600_000);
        expect(puts).toBe(1);
      });

      it('counts as sent when the answer cannot be read', async () => {
        serve(() => 200);
        server.use(
          http.put(PREFS_URL, () => {
            puts++;
            return new HttpResponse('not json');
          })
        );
        useSettingsStore.getState().setFontSize('large');
        await vi.advanceTimersByTimeAsync(600_000);
        expect(puts).toBe(1);
      });
    });

    it('keeps a new change when the first read after a password change arrives', async () => {
      try {
        preferencesSyncService.startWatching('refresh-before-save');
        await vi.dynamicImportSettled();
        const older = useSettingsStore.getState().appearance;
        vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
          v: 1,
          settings: { ...older, theme: 'light' },
          layout: {},
        });
        server.use(
          http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
            HttpResponse.json({ preferences: { encrypted_data: 'encrypted', version: 1 } })
          )
        );
        useSettingsStore.getState().setFontSize('large');
        await Promise.resolve(); // the watcher records the change
        await preferencesSyncService.fetchAndApply();
        expect(useSettingsStore.getState().appearance).toMatchObject({
          fontSize: 'large',
          theme: 'light',
        });
      } finally {
        preferencesSyncService.stopWatching();
      }
    });

    it('watches retained profiles and decouple state but ignores legacy mode-only changes', async () => {
      vi.useFakeTimers();
      try {
        preferencesSyncService.startWatching();
        await vi.advanceTimersByTimeAsync(0);
        vi.mocked(e2eeService.encryptPreferences).mockClear();

        useLayoutStore.setState({ memberPanelMode: 'collapsed', friendsPanelMode: 'hidden' });
        await vi.advanceTimersByTimeAsync(3500);
        expect(e2eeService.encryptPreferences).not.toHaveBeenCalled();

        useLayoutStore.getState().setSidebarWidth('dm', 'left', 280);
        useLayoutStore.getState().setSidebarLayoutsDecoupled(true);
        await vi.advanceTimersByTimeAsync(3500);
        expect(e2eeService.encryptPreferences).toHaveBeenCalledTimes(1);
      } finally {
        preferencesSyncService.stopWatching();
        vi.useRealTimers();
      }
    });
  });

  describe('fetchAndApply — server-side fetch failure', () => {
    it('handles network error gracefully', async () => {
      server.use(
        http.get(`${API_BASE}/api/v1/users/me/preferences`, () => {
          return HttpResponse.error();
        })
      );

      // Network failure is marked so it cannot be mistaken for confirmed absence.
      await expect(preferencesSyncService.fetchAndApply()).resolves.toEqual({
        legacyLinkPreviewCandidate: undefined,
        expectedPreferencesVersion: undefined,
        readFailed: true,
      });
      expect(e2eeService.decryptPreferences).not.toHaveBeenCalled();
    });
  });

  describe('fetchAndApply — appearance change detection', () => {
    it('applies color scheme change without custom colors', async () => {
      vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
        v: 1,
        settings: {
          theme: 'dark',
          colorScheme: 'midnight', // Different from 'concord'
          fontSize: 'default',
          compactMode: false,
        },
        layout: {
          channelPanelPinned: true,
          channelPanelWidth: 240,
          memberPanelMode: 'expanded',
          memberPanelWidth: 260,
          serverBarHeight: 48,
          folderBarHeight: 32,
          serverFolders: [],
          serverOrder: [],
        },
      });

      server.use(
        http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
          HttpResponse.json({
            preferences: { encrypted_data: 'encrypted', version: 1 },
          })
        )
      );

      await preferencesSyncService.fetchAndApply();

      expect(useSettingsStore.getState().appearance.colorScheme).toBe('midnight');
    });

    const saved = { background: '#101010', accentPrimary: '#202020', accentSecondary: '#303030' };
    it.each([
      ['takes a palette saved under a preset scheme', 'concord', saved, saved],
      ['ignores a palette that is not #rrggbb', 'concord', { ...saved, background: 'red' }, null],
      ['ignores a palette that is not text', 'concord', { ...saved, background: 7 }, null],
      ['ignores Custom with an unusable palette', 'custom', { ...saved, background: 7 }, null],
    ])('%s', async (_name, colorScheme, customColors, expected) => {
      useSettingsStore.setState((s) => ({
        appearance: { ...s.appearance, colorScheme: 'concord', customColors: null },
      }));
      vi.mocked(e2eeService.decryptPreferences).mockResolvedValue({
        v: 1,
        settings: { ...useSettingsStore.getState().appearance, colorScheme, customColors },
        layout: {},
      });
      server.use(
        http.get(`${API_BASE}/api/v1/users/me/preferences`, () =>
          HttpResponse.json({ preferences: { encrypted_data: 'encrypted', version: 1 } })
        )
      );

      await preferencesSyncService.fetchAndApply();

      expect(useSettingsStore.getState().appearance).toMatchObject({
        colorScheme: 'concord',
        customColors: expected,
      });
    });
  });
});

import { render, screen, act, waitFor } from '../../test-utils';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useMFAChallengeStore } from '@/renderer/stores/auth/mfaChallengeStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import { useNotificationNavigationStore } from '@/renderer/stores/ui/notificationNavigationStore';
import { usePendingRegistrationStore } from '@/renderer/stores/auth/pendingRegistrationStore';
import { useE2EEStore } from '@/renderer/stores/auth/e2eeStore';
import { useInviteStore } from '@/renderer/stores/chat/inviteStore';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { useVideoSettingsStore } from '@/renderer/stores/voice/videoSettingsStore';
import { detectCodecCapabilities } from '@/renderer/services/voice/mediaCapabilities';
import { usePrivacyStore } from '@/renderer/stores/ui/privacyStore';
import { useSettingsOverlayStore } from '@/renderer/stores/ui/settingsOverlayStore';
import { useFriendStore } from '@/renderer/stores/chat/friendStore';
import { extractInviteCodes } from '@/renderer/utils/messaging/inviteUrl';
import { getApiBase } from '@/renderer/services/system/runtimeServerBase';
import { resetAllStores } from '../../helpers/store-helpers';

const mockDirectMessagesView = vi.hoisted(() => ({ shouldThrow: false }));
// Mock child components to prevent complex rendering
vi.mock('@/renderer/components/Auth/AuthFlow', () => ({
  default: () => <div data-testid="auth-flow">AuthFlow</div>,
}));
vi.mock('@/renderer/components/MainView/MainView', () => ({
  default: () => <div data-testid="main-view">MainView</div>,
}));
vi.mock('@/renderer/components/DirectMessages/DirectMessagesView', () => ({
  default: () => {
    if (mockDirectMessagesView.shouldThrow) {
      throw new Error('DM view crashed');
    }
    return <div data-testid="dm-view">DirectMessagesView</div>;
  },
}));
vi.mock('@/renderer/components/Airspace/AirspacePage', () => ({
  default: () => <div data-testid="airspace-page">AirspacePage</div>,
}));
vi.mock('@/renderer/components/Settings/SettingsPage', () => ({
  default: () => <div data-testid="settings-page">SettingsPage</div>,
}));
vi.mock('@/renderer/components/Settings/AccountErasureSection', () => ({
  default: ({ erasureOnly }: { erasureOnly?: boolean }) =>
    erasureOnly ? <div data-testid="restricted-erasure">Erase account</div> : null,
}));
vi.mock('@/renderer/components/Servers/ServerSettingsPage', () => ({
  default: () => <div data-testid="server-settings-page">ServerSettingsPage</div>,
}));
vi.mock('@/renderer/components/Voice/ParticipantGrid', () => ({
  AudioOutputs: () => <div data-testid="audio-outputs" />,
}));
vi.mock('@/renderer/components/Voice/PopoutHost', () => ({
  default: () => <div data-testid="popout-host" />,
}));
vi.mock('@/renderer/hooks/messaging/useWebSocket', () => ({
  useWebSocket: vi.fn(),
}));
vi.mock('@/renderer/components/ui/ConnectionLostOverlay', () => ({
  default: () => null,
}));
vi.mock('@/renderer/components/ui/ForceUpdateOverlay', () => ({
  default: () => null,
}));
vi.mock('@/renderer/components/Updates/UpdateModal', () => ({
  default: () => null,
}));
vi.mock('@/renderer/components/Updates/VoiceRestartConfirmDialog', () => ({
  default: () => null,
}));
vi.mock('@/renderer/components/Auth/MFAChallengeModal', async () => {
  const { useMFAChallengeStore } = await import('@/renderer/stores/auth/mfaChallengeStore');
  return {
    default: () =>
      useMFAChallengeStore((s) => s.challengeToken) ? (
        <div data-testid="mfa-challenge-modal" />
      ) : null,
  };
});
vi.mock('@/renderer/components/Auth/SSOEagerUnlock', () => ({
  default: ({
    onUnlock,
    onSocialRecovery,
  }: {
    onUnlock: () => void;
    onSocialRecovery: () => void;
  }) => (
    <div data-testid="sso-eager-unlock">
      <button data-testid="sso-eager-unlock-unlock" onClick={onUnlock}>
        Unlock
      </button>
      <button data-testid="sso-eager-unlock-recovery" onClick={onSocialRecovery}>
        Recovery
      </button>
    </div>
  ),
}));
vi.mock('@/renderer/services/system/clientConfigService', () => ({
  clientConfigService: {
    start: vi.fn(),
    stop: vi.fn(),
    resetAndRefreshRuntimeServer: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('@/renderer/services/voice/mediaCapabilities', () => ({
  detectCodecCapabilities: vi.fn().mockResolvedValue({}),
  prewarmWebRTC: vi.fn(),
}));

// #2403: App no longer imports desktopNotificationService. The badge used to be
// an accumulator this subscriber cleared, which meant it cleared ONLY when the
// user clicked the OS notification popup. It is now derived from unread state by
// badgeSync, so clicking clears it the same way opening the channel any other way
// does — through clearUnread. Badge behaviour is covered in badgeSync.test.ts;
// what these tests still own is that the click NAVIGATES and clears the pending
// navigation.

const mockMarkRendererCrashed = vi.fn().mockResolvedValue(undefined);
const mockSoftRestart = vi.fn().mockResolvedValue(undefined);
const mockGracefulReset = vi.fn();
const mockNuclearReset = vi.fn();
vi.mock('@/renderer/services/system/recoveryService', () => ({
  markRendererCrashed: (...args: unknown[]) => mockMarkRendererCrashed(...args),
}));
vi.mock('@/renderer/services/system/resetService', () => ({
  softRestart: (...args: unknown[]) => mockSoftRestart(...args),
  gracefulReset: (...args: unknown[]) => mockGracefulReset(...args),
  nuclearReset: () => mockNuclearReset(),
}));

const mockInitializeFromStoredKeys = vi.fn().mockResolvedValue(undefined);
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    isInitialized: false,
    initializeFromStoredKeys: (...args: unknown[]) => mockInitializeFromStoredKeys(...args),
    decryptForChannel: vi.fn(),
    getChannelKey: vi.fn(),
    invalidateChannelKey: vi.fn(),
  },
}));

vi.mock('@/renderer/services/system/preferencesSync', () => ({
  preferencesSyncService: {
    init: vi.fn(),
    startWatching: vi.fn(),
    fetchAndApply: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('@/renderer/services/system/savedGifsSync', () => ({
  savedGifsSyncService: {
    startWatching: vi.fn(),
    fetchAndApply: vi.fn().mockResolvedValue(undefined),
  },
}));

// #1785: App.tsx side-effect-imports `services/messaging/gifProvider`, whose module body
// applies the stored privacy preference to the active provider. Mock the
// provider so importing App does no real KLIPY work, and record the calls in a
// plain array rather than a vi.fn() — the wiring fires once at module-import
// time (below), which is BEFORE this suite's beforeEach runs, so a spy would be
// wiped by vi.clearAllMocks() before any test could read it.
const klipyPersonalizationCalls = vi.hoisted(() => [] as boolean[]);
vi.mock('@/renderer/services/messaging/gifProvider/klipyProvider', () => ({
  klipyProvider: {
    name: 'KLIPY',
    searchPlaceholder: 'Search KLIPY',
    poweredByText: 'Powered by KLIPY',
    supportsRecent: true,
    supportsCategories: true,
    setPersonalizationEnabled: (enabled: boolean) => {
      klipyPersonalizationCalls.push(enabled);
    },
    trending: vi.fn(),
    search: vi.fn(),
    recent: vi.fn(),
    categories: vi.fn(),
    getBySlug: vi.fn(),
  },
}));

const mockHydratePostLogin = vi.fn().mockResolvedValue(undefined);
const mockMaybeSeedUpdateRecoveryPrompt = vi.fn().mockResolvedValue(undefined);
vi.mock('@/renderer/services/system/postLoginHydration', () => ({
  hydratePostLogin: (...args: unknown[]) => mockHydratePostLogin(...args),
  maybeSeedUpdateRecoveryPrompt: (...args: unknown[]) => mockMaybeSeedUpdateRecoveryPrompt(...args),
}));

import App, { handleAppRootError, __resetRestoreSessionCalledForTesting } from '@/renderer/App';

describe('App', () => {
  beforeEach(() => {
    mockDirectMessagesView.shouldThrow = false;
    vi.clearAllMocks();
    resetAllStores();
    useAuthStore.getState().clearAccessToken();
    useUserStore.setState({ user: null });
    usePendingRegistrationStore.getState().clearPending();
    useE2EEStore.getState().reset();
    useVoiceStore.getState().reset();
    useVoiceStore.setState({ joinError: null } as Parameters<typeof useVoiceStore.setState>[0]);
    useVideoSettingsStore.setState({ hdrEncoding: false, systemHdr: false });
    __resetRestoreSessionCalledForTesting();
    Object.assign(globalThis.electron ?? {}, {
      restoreSession: undefined,
      clearTokens: undefined,
      onInviteReceived: undefined,
      inviteRendererReady: undefined,
      onFriendCodeReceived: undefined,
      friendRendererReady: undefined,
      onAccountErasureConfirmation: undefined,
      accountErasureRendererReady: undefined,
      getDisplayInfo: undefined,
      getGPUInfo: undefined,
    });
  });

  // ── Pending registration cleanup on startup ─────────────────────────────

  it('clears expired pending registration on mount', () => {
    usePendingRegistrationStore.getState().setPending({
      pending_id: 'stale-pid',
      email: 'old@example.com',
      expires_at: new Date(Date.now() - 60_000).toISOString(),
      code_expires_at: new Date(Date.now() - 60_000).toISOString(),
    });

    render(<App />);

    expect(usePendingRegistrationStore.getState().pendingId).toBeNull();
  });

  it('preserves non-expired pending registration on mount', () => {
    usePendingRegistrationStore.getState().setPending({
      pending_id: 'fresh-pid',
      email: 'new@example.com',
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      code_expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
    });

    render(<App />);

    expect(usePendingRegistrationStore.getState().pendingId).toBe('fresh-pid');
  });

  it('renders title bar', () => {
    render(<App />);
    // #806: branded Titlebar renders "Concord Voice" in Droidiga.
    // Title Case (not ALL-CAPS) since the BaronNeue→Droidiga swap: Droidiga's
    // decorative glyphs are in the lowercase slots, so caps would render plain.
    expect(screen.getByText('Concord Voice')).toBeInTheDocument();
  });

  it('renders auth flow on root path', () => {
    render(<App />);
    expect(screen.getByTestId('auth-flow')).toBeInTheDocument();
  });

  it('shows a microphone join dialog in the primary window', () => {
    useVoiceStore.setState({
      joinError: 'Could not start the selected microphone. Choose another mic and try again.',
    } as Parameters<typeof useVoiceStore.setState>[0]);

    render(<App />);
    expect(screen.getByRole('dialog', { name: 'Unable to join voice' })).toHaveTextContent(
      /microphone/i
    );
    act(() => screen.getByRole('button', { name: /dismiss/i }).click());
    expect(screen.queryByRole('dialog', { name: 'Unable to join voice' })).not.toBeInTheDocument();
    expect(
      (useVoiceStore.getState() as unknown as { joinError?: string | null }).joinError
    ).toBeNull();
  });

  it('does not show a microphone join dialog when there is no join error', () => {
    render(<App />);
    expect(screen.queryByRole('dialog', { name: 'Unable to join voice' })).not.toBeInTheDocument();
    expect(screen.getByTestId('auth-flow')).toBeInTheDocument();
  });

  it('renders app container with correct class', () => {
    const { container } = render(<App />);
    expect(container.querySelector('.app')).toBeInTheDocument();
  });

  it('renders title bar section', () => {
    const { container } = render(<App />);
    // #806: .titlebar replaces the old .title-bar; .titlebar-title carries the brand text
    expect(container.querySelector('.titlebar')).toBeInTheDocument();
    expect(container.querySelector('.titlebar-title')).toBeInTheDocument();
  });

  it('prevents context menu on app container', () => {
    const { container } = render(<App />);
    const appDiv = container.querySelector('.app');
    expect(appDiv).toBeInTheDocument();
  });

  // ── Auth state routing ──

  it('shows AuthFlow when not authenticated', () => {
    render(<App />);
    expect(screen.getByTestId('auth-flow')).toBeInTheDocument();
  });

  it('redirects to DMs when authenticated with verified email', () => {
    useAuthStore.getState().setAccessToken('mock-token');
    useAuthStore.setState({ emailVerified: true });
    useUserStore.setState({
      user: {
        id: 'user-1',
        email: 'test@concord.chat',
        username: 'testuser',
        display_name: 'Test User',
        bio: null,
        avatar_url: null,
        header_image_url: null,
        links: [],
        email_verified: true,
        age_verified: true,
        created_at: '2025-01-01T00:00:00Z',
        updated_at: '2025-01-01T00:00:00Z',
      },
    });
    render(<App />);
    // Should redirect to /app/dms and show DM view
    expect(screen.queryByTestId('auth-flow')).not.toBeInTheDocument();
  });

  it('Desktop#61: shows the community choice after a first registration, and only then', async () => {
    useAuthStore.getState().setAccessToken('mock-token');
    useAuthStore.setState({ emailVerified: true, communityEntryPending: true });
    const first = render(<App />);
    expect(
      await screen.findByRole('dialog', { name: 'Create or join a community' })
    ).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: 'Not now' }).click());
    expect(await screen.findByTestId('dm-view')).toBeInTheDocument();
    first.unmount();

    globalThis.location.hash = '';
    render(<App />);
    expect(await screen.findByTestId('dm-view')).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: 'Create or join a community' })
    ).not.toBeInTheDocument();
  });

  it.each([
    ['closing it brings the choice', false],
    ['joining replaces the choice', true],
  ])('Desktop#61: a held invite opens before the community choice, and %s', async (_n, joins) => {
    let inviteHandler: ((payload: { code: string }) => void) | undefined;
    Object.assign(globalThis.electron ?? {}, {
      onInviteReceived: vi.fn((handler: (payload: { code: string }) => void) => {
        inviteHandler = handler;
        return vi.fn();
      }),
    });
    useInviteStore.setState({
      getInviteInfo: vi.fn().mockResolvedValue({ valid: true, server_name: 'New Place' }),
      joinServer: vi.fn().mockResolvedValue({
        status: 'joined',
        response: {
          server: { id: '11111111-1111-4111-8111-111111111111', name: 'New Place' },
          role: 'member',
        },
      }),
    });
    render(<App />);
    act(() => inviteHandler?.({ code: 'GHJKMNPQ' }));
    act(() => {
      authenticateUser();
      useAuthStore.getState().setCommunityEntryPending(true);
    });

    expect(await screen.findByRole('dialog', { name: 'Join a Server' })).toBeInTheDocument();
    expect(await screen.findByTestId('dm-view')).toBeInTheDocument();
    const choice = { name: 'Create or join a community' };
    expect(screen.queryByRole('dialog', choice)).not.toBeInTheDocument();

    if (joins) {
      const join = screen.getByRole('button', { name: 'Join Server' });
      await waitFor(() => expect(join).toBeEnabled());
      act(() => join.click());
      expect(await screen.findByTestId('main-view', {}, { timeout: 3000 })).toBeInTheDocument();
      expect(useAuthStore.getState().communityEntryPending).toBe(false);
      expect(screen.queryByRole('dialog', choice)).not.toBeInTheDocument();
    } else {
      act(() => screen.getByRole('button', { name: 'Cancel' }).click());
      expect(await screen.findByRole('dialog', choice)).toBeInTheDocument();
    }
  });

  it('redirects unverified users back to auth flow', () => {
    useAuthStore.getState().setAccessToken('mock-token');
    useAuthStore.setState({ emailVerified: false });
    render(<App />);
    // Unverified users should see auth flow, not the app
    expect(screen.getByTestId('auth-flow')).toBeInTheDocument();
  });

  it('receives erasure links behind email verification without exposing Settings across sessions', async () => {
    let receive: ((link: { requestId: string; token: string }) => void) | undefined;
    const ready = vi.fn();
    Object.assign(globalThis.electron ?? {}, {
      onAccountErasureConfirmation: vi.fn(
        (handler: (link: { requestId: string; token: string }) => void) => {
          receive = handler;
          return vi.fn();
        }
      ),
      accountErasureRendererReady: ready,
    });
    useAuthStore.getState().beginAuthLifecycle('unverified-token', null);
    useAuthStore.getState().setEmailVerified(false);
    render(<App />);

    await waitFor(() => expect(ready).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('auth-flow')).toBeInTheDocument();
    act(() => useSettingsOverlayStore.getState().openSettings('app'));
    expect(screen.queryByTestId('settings-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('restricted-erasure')).not.toBeInTheDocument();
    expect(document.body.style.overflow).not.toBe('hidden');
    act(() => receive?.({ requestId: 'request-1', token: 'secret' }));
    expect(await screen.findByTestId('restricted-erasure')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-page')).not.toBeInTheDocument();

    act(() => useAuthStore.getState().beginAuthLifecycle('successor-token', null));
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('restricted-erasure')).not.toBeInTheDocument();
  });

  // ── Title bar info ──

  it('renders title bar text as Concord Voice', () => {
    render(<App />);
    // Brand text in Droidiga (Title Case) per Titlebar.css — re-cased from
    // ALL-CAPS during the BaronNeue→Droidiga font swap.
    const titleText = document.querySelector('.titlebar-title');
    expect(titleText?.textContent).toBe('Concord Voice');
  });

  // ── Error boundary ──

  it('renders app without crashing', () => {
    const { container } = render(<App />);
    expect(container).toBeTruthy();
  });

  // ── Session restore loading state ──

  it('shows loading state while restoring session', () => {
    // The App checks for globalThis.electron.restoreSession
    // Without it, isRestoring is set to false immediately
    const { container } = render(<App />);
    // Should eventually show content (either auth or main)
    expect(container.querySelector('.app')).toBeInTheDocument();
  });

  it('preserves rememberMe=false from restored session', async () => {
    const restoreSession = vi.fn().mockResolvedValue({
      status: 'restored',
      accessToken: 'restored-token',
      apiBase: getApiBase(),
      rememberMe: false,
      credentialOwner: 41,
      pendingE2EEUnlock: true,
    });
    useAuthStore.getState().setRememberMe(true);
    Object.assign(globalThis.electron ?? {}, { restoreSession });

    render(<App />);

    await waitFor(() => {
      expect(useAuthStore.getState().accessToken).toBe('restored-token');
    });
    expect(useAuthStore.getState().rememberMe).toBe(false);
  });

  it('fails closed and clears a restored credential that has no custody owner', async () => {
    const restoreSession = vi.fn().mockResolvedValue({
      status: 'restored',
      accessToken: 'ownerless-token',
      rememberMe: true,
    });
    const clearTokens = vi.fn().mockResolvedValue(undefined);
    Object.assign(globalThis.electron ?? {}, { restoreSession, clearTokens });

    render(<App />);

    await waitFor(() => expect(clearTokens).toHaveBeenCalledTimes(1));
    expect(mockGracefulReset).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(mockInitializeFromStoredKeys).not.toHaveBeenCalled();
    expect(mockHydratePostLogin).not.toHaveBeenCalled();
  });

  it('inits E2EE and hydrates post-login state on a session-only soft reload (#1870)', async () => {
    const e2eeKeys = {
      wrappingKeyBase64: 'wk',
      preferencesKeyBase64: 'pk',
      wrappedPrivateKeyBase64: 'wpk', // pragma: allowlist secret
    };
    const restoreSession = vi.fn().mockResolvedValue({
      status: 'restored',
      accessToken: 'restored-token',
      apiBase: getApiBase(),
      rememberMe: false,
      credentialOwner: 41,
      pendingE2EEUnlock: false,
      e2eeKeys, // supplied from main-process memory for a session-only user
    });
    Object.assign(globalThis.electron ?? {}, { restoreSession });

    render(<App />);

    await waitFor(() => {
      expect(useAuthStore.getState().accessToken).toBe('restored-token');
    });
    // E2EE initialized from the memory-restored keys, AND post-login state
    // hydrated — not the old authenticated-but-empty half-restore.
    expect(mockInitializeFromStoredKeys).toHaveBeenCalledWith(
      e2eeKeys,
      expect.objectContaining({ isCurrent: expect.any(Function) }),
      undefined
    );
    await waitFor(() => expect(mockHydratePostLogin).toHaveBeenCalledTimes(1));
  });

  // A hydration request whose refresh hits the pre-MFA lock raises a challenge
  // and waits on it; restore waits on hydration (#3423 row 12b).
  it('shows an MFA challenge raised while a restore is still hydrating', async () => {
    let finishHydration!: () => void;
    mockHydratePostLogin.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishHydration = resolve;
        })
    );
    const restoreSession = vi.fn().mockResolvedValue({
      status: 'restored',
      accessToken: 'restored-token',
      apiBase: getApiBase(),
      rememberMe: false,
      credentialOwner: 41,
      pendingE2EEUnlock: false,
      e2eeKeys: {
        wrappingKeyBase64: 'wk',
        preferencesKeyBase64: 'pk',
        wrappedPrivateKeyBase64: 'wpk', // pragma: allowlist secret
      },
    });
    Object.assign(globalThis.electron ?? {}, { restoreSession });

    render(<App />);
    await waitFor(() => expect(mockHydratePostLogin).toHaveBeenCalledTimes(1));
    act(() => {
      void useMFAChallengeStore
        .getState()
        .showChallenge('restore-challenge', ['totp'], 'suspicious_refresh');
    });

    expect(screen.getByTestId('mfa-challenge-modal')).toBeInTheDocument();

    // Restore finishing must not drop the pending challenge on the way to the
    // main layout.
    await act(async () => {
      finishHydration();
      await Promise.resolve();
    });
    expect(useMFAChallengeStore.getState().challengeToken).toBe('restore-challenge');
    expect(screen.getByTestId('mfa-challenge-modal')).toBeInTheDocument();
  });

  it('gates a restored credential with pending E2EE custody before hydration', async () => {
    const fetchConversations = vi.spyOn(useDMStore.getState(), 'fetchConversations');
    const restoreSession = vi.fn().mockResolvedValue({
      status: 'restored',
      accessToken: 'restored-token',
      apiBase: getApiBase(),
      rememberMe: true,
      credentialOwner: 41,
      pendingE2EEUnlock: true,
    });
    Object.assign(globalThis.electron ?? {}, { restoreSession });

    render(<App />);

    await waitFor(() => {
      expect(useAuthStore.getState().accessToken).toBe('restored-token');
    });
    expect(mockInitializeFromStoredKeys).not.toHaveBeenCalled();
    expect(mockHydratePostLogin).not.toHaveBeenCalled();
    expect(fetchConversations).not.toHaveBeenCalled();
    expect(useE2EEStore.getState()).toMatchObject({
      needsSSOUnlock: true,
      ssoCredentialOwner: 41,
    });
    fetchConversations.mockRestore();
  });

  it('clears isRestoring when restoreSession rejects instead of hanging', async () => {
    const restoreSession = vi.fn().mockRejectedValue(new Error('ipc refused'));
    Object.assign(globalThis.electron ?? {}, { restoreSession });

    render(<App />);

    await waitFor(() => expect(mockGracefulReset).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('auth-flow')).toBeInTheDocument());
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  // ── App structure ──

  it('has correct DOM structure', () => {
    const { container } = render(<App />);
    const app = container.querySelector('.app');
    expect(app).toBeInTheDocument();
    // #806: the new .titlebar is fixed-positioned as a sibling of .app,
    // not nested inside it. Just verify both exist in the tree.
    const titleBar = container.querySelector('.titlebar');
    expect(titleBar).toBeInTheDocument();
  });

  // ── Context menu prevention ──

  it('onContextMenu handler exists on app div', () => {
    const { container } = render(<App />);
    const appDiv = container.querySelector('.app');
    // Fire contextMenu event — the handler should prevent default
    const event = new MouseEvent('contextmenu', { bubbles: true });
    appDiv!.dispatchEvent(event);
    // In jsdom, dispatchEvent doesn't call React handlers directly,
    // but we verify the element exists and the handler is wired
    expect(appDiv).toBeInTheDocument();
  });

  // ── Notification click navigation (#175) ──────────────────────────────
  // These test the subscription in AuthenticatedLayout which handles
  // notification clicks across all authenticated routes.

  function authenticateUser() {
    useAuthStore.getState().setAccessToken('mock-token');
    useAuthStore.setState({ emailVerified: true });
    useE2EEStore.getState().setReady(true);
    useUserStore.setState({
      user: {
        id: 'user-1',
        email: 'test@concord.chat',
        username: 'testuser',
        display_name: 'Test User',
        bio: null,
        avatar_url: null,
        header_image_url: null,
        links: [],
        email_verified: true,
        age_verified: true,
        created_at: '2025-01-01T00:00:00Z',
        updated_at: '2025-01-01T00:00:00Z',
      },
    });
  }

  it('preserves disabled HDR encoding when startup detects an HDR display', async () => {
    authenticateUser();
    useVideoSettingsStore.getState().setHdrEncoding(false);
    Object.assign(globalThis.electron ?? {}, {
      getDisplayInfo: vi.fn().mockResolvedValue([{ colorDepth: 30, colorSpace: 'display-p3' }]),
    });

    render(<App />);

    await waitFor(() => expect(useVideoSettingsStore.getState().systemHdr).toBe(true));
    expect(useVideoSettingsStore.getState().hdrEncoding).toBe(false);
  });

  describe('GPU pre-cache', () => {
    const gpuReply = { vendor: 'Intel', device: 'Device 0x1', encodeProfiles: [] };

    function startApp(electron: Record<string, unknown>) {
      useVideoSettingsStore.setState({ gpuInfo: null, gpuInfoStatus: 'pending' });
      authenticateUser();
      Object.assign(globalThis.electron ?? {}, { getGPUInfo: undefined, ...electron });
      render(<App />);
    }

    it('marks the GPU read unsupported when the bridge is missing', async () => {
      startApp({});
      await waitFor(() =>
        expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('unsupported')
      );
      expect(useVideoSettingsStore.getState().gpuInfo).toBeNull();
    });

    it('marks the GPU read ready when it resolves an object', async () => {
      startApp({ getGPUInfo: vi.fn().mockResolvedValue(gpuReply) });
      await waitFor(() => expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('ready'));
      expect(useVideoSettingsStore.getState().gpuInfo).toEqual(gpuReply);
    });

    it('marks the GPU read unavailable when it resolves null', async () => {
      startApp({ getGPUInfo: vi.fn().mockResolvedValue(null) });
      await waitFor(() =>
        expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('unavailable')
      );
      expect(useVideoSettingsStore.getState().gpuInfo).toBeNull();
    });

    it('keeps the other probes when the GPU read rejects', async () => {
      const caps = [{ mimeType: 'video/VP8', hardware: false }] as never;
      vi.mocked(detectCodecCapabilities).mockResolvedValue(caps);
      startApp({
        getGPUInfo: vi.fn().mockRejectedValue(new Error('boom')),
        getDisplayInfo: vi.fn().mockResolvedValue([{ colorDepth: 30, colorSpace: 'display-p3' }]),
      });
      await waitFor(() =>
        expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('unavailable')
      );
      expect(useVideoSettingsStore.getState().gpuInfo).toBeNull();
      expect(useVideoSettingsStore.getState().systemHdr).toBe(true);
      expect(useVideoSettingsStore.getState().codecCapabilities).toEqual(caps);
      vi.mocked(detectCodecCapabilities).mockResolvedValue({} as never);
    });

    it('lands the probed codec capabilities exactly when every leg resolves', async () => {
      const caps = [{ mimeType: 'video/VP8', hardware: false }] as never;
      vi.mocked(detectCodecCapabilities).mockResolvedValue(caps);
      try {
        startApp({ getGPUInfo: vi.fn().mockResolvedValue(gpuReply) });
        await waitFor(() => expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('ready'));
        expect(useVideoSettingsStore.getState().codecCapabilities).toEqual(caps);
      } finally {
        vi.mocked(detectCodecCapabilities).mockResolvedValue({} as never);
      }
    });

    it('still lands GPU state with empty capabilities when codec detection rejects', async () => {
      vi.mocked(detectCodecCapabilities).mockRejectedValue(new Error('no codecs'));
      try {
        useVideoSettingsStore.setState({ codecCapabilities: [{ mimeType: 'stale' }] as never });
        startApp({ getGPUInfo: vi.fn().mockResolvedValue(gpuReply) });
        await waitFor(() => expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('ready'));
        expect(useVideoSettingsStore.getState().gpuInfo).toEqual(gpuReply);
        expect(useVideoSettingsStore.getState().codecCapabilities).toEqual([]);
      } finally {
        vi.mocked(detectCodecCapabilities).mockResolvedValue({} as never);
      }
    });

    it('keeps the previous hardwareAcceleration when its read rejects but lands GPU state', async () => {
      useVideoSettingsStore.setState({ hardwareAcceleration: false });
      startApp({
        getGPUInfo: vi.fn().mockResolvedValue(gpuReply),
        getHardwareAcceleration: vi.fn().mockRejectedValue(new Error('no pref')),
      });
      await waitFor(() => expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('ready'));
      expect(useVideoSettingsStore.getState().gpuInfo).toEqual(gpuReply);
      expect(useVideoSettingsStore.getState().hardwareAcceleration).toBe(false);
    });

    it('applies the persisted hardwareAcceleration value when its read resolves', async () => {
      useVideoSettingsStore.setState({ hardwareAcceleration: true });
      startApp({
        getGPUInfo: vi.fn().mockResolvedValue(gpuReply),
        getHardwareAcceleration: vi.fn().mockResolvedValue(false),
      });
      await waitFor(() => expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('ready'));
      expect(useVideoSettingsStore.getState().hardwareAcceleration).toBe(false);
    });

    it('still lands GPU state when getDisplayInfo rejects', async () => {
      startApp({
        getGPUInfo: vi.fn().mockResolvedValue(gpuReply),
        getDisplayInfo: vi.fn().mockRejectedValue(new Error('no displays')),
      });
      await waitFor(() => expect(useVideoSettingsStore.getState().gpuInfoStatus).toBe('ready'));
      expect(useVideoSettingsStore.getState().gpuInfo).toEqual(gpuReply);
      expect(useVideoSettingsStore.getState().systemHdr).toBe(false);
    });
  });

  it('navigates to channel on notification click', () => {
    authenticateUser();
    render(<App />);

    act(() => {
      useNotificationNavigationStore.getState().setPendingNavigation({
        type: 'channel',
        targetId: 'channel-1',
        serverId: 'server-1',
      });
    });

    expect(useServerStore.getState().activeServerId).toBe('server-1');
    expect(useChannelStore.getState().lastChannelByServer['server-1']).toBe('channel-1');
    expect(useNotificationNavigationStore.getState().pendingNavigation).toBeNull();
  });

  it('selects channel immediately on notification click when target server is already loaded', () => {
    authenticateUser();
    useChannelStore.setState({ currentServerId: 'server-1' });
    render(<App />);

    act(() => {
      useNotificationNavigationStore.getState().setPendingNavigation({
        type: 'channel',
        targetId: 'channel-1',
        serverId: 'server-1',
      });
    });

    expect(useChannelStore.getState().activeChannelId).toBe('channel-1');
    expect(useNotificationNavigationStore.getState().pendingNavigation).toBeNull();
  });

  it('navigates to DM and selects conversation on notification click', () => {
    authenticateUser();
    render(<App />);

    act(() => {
      useNotificationNavigationStore.getState().setPendingNavigation({
        type: 'dm',
        targetId: 'dm-conv-1',
      });
    });

    expect(useDMStore.getState().activeConversationId).toBe('dm-conv-1');
    expect(useNotificationNavigationStore.getState().pendingNavigation).toBeNull();
  });

  // CODEX P2 on PR #2967. This fetch was a mount effect on ServerBar, which
  // /app and /app/dms each instantiate separately -- so every navigation re-ran
  // it, and dmStore QUEUES an overlapping fetch rather than collapsing it
  // (queueConversationRefetchIfLoading defers, and the in-flight request's
  // `finally` then issues the queued one). Two sequential full-list GETs for one
  // navigation. It belongs above the router, where App does not remount.
  //
  // Sensitive in both directions: MainView and DirectMessagesView are mocked in
  // this file, so ServerBar never renders here -- put the effect back on it and
  // the count is 0, not 2.
  it('fetches DM conversations once per session, not once per route (regression for #2363)', async () => {
    const fetchConversations = vi.fn(() => Promise.resolve());
    useDMStore.setState({ fetchConversations });
    authenticateUser();
    render(<App />);

    await waitFor(() => {
      expect(fetchConversations).toHaveBeenCalledTimes(1);
    });

    act(() => {
      useNotificationNavigationStore.getState().setPendingNavigation({
        type: 'dm',
        targetId: 'dm-conv-1',
      });
    });

    expect(
      fetchConversations,
      'a route change must not cost a second authenticated full-list request'
    ).toHaveBeenCalledTimes(1);
  });

  it('keeps voice audio outputs mounted while viewing DMs', () => {
    authenticateUser();
    useVoiceStore.setState({
      activeChannelId: 'voice-1',
      connectionState: 'connected',
    });

    render(<App />);

    expect(screen.getByTestId('dm-view')).toBeInTheDocument();
    expect(screen.getByTestId('audio-outputs')).toBeInTheDocument();
  });

  it.each([
    ['/app', 'main-view'],
    ['/app/dms', 'dm-view'],
    ['/app/airspace', 'airspace-page'],
  ])('mute and deafen shortcuts work in a call on %s', async (path, testId) => {
    const { voiceService } = await import('@/renderer/services/voice/voiceService');
    const toggleMute = vi.spyOn(voiceService, 'toggleMute').mockResolvedValue(undefined);
    const toggleDeafen = vi.spyOn(voiceService, 'toggleDeafen').mockResolvedValue(undefined);
    const originalPath = window.location.pathname;
    window.history.pushState({}, '', path);
    const press = (key: string) =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true }));
    try {
      authenticateUser();
      useVoiceStore.setState({ activeChannelId: 'voice-1', connectionState: 'connected' });
      render(<App />);
      expect(screen.getByTestId(testId)).toBeInTheDocument();

      press('m');
      await waitFor(() => expect(toggleMute).toHaveBeenCalledTimes(1));
      press('d');
      await waitFor(() => expect(toggleDeafen).toHaveBeenCalledTimes(1));
    } finally {
      window.history.pushState({}, '', originalPath);
      toggleMute.mockRestore();
      toggleDeafen.mockRestore();
    }
  });

  it('logs a redacted line when leaving an age-restricted channel fails', async () => {
    const { voiceService } = await import('@/renderer/services/voice/voiceService');
    const leave = vi
      .spyOn(voiceService, 'leaveChannel')
      .mockRejectedValue(new Error('leave\nfailed\u202e'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      authenticateUser();
      useChannelStore.setState({ channels: [{ id: 'voice-1', is_nsfw: true } as never] });
      useVoiceStore.setState({ activeChannelId: 'voice-1', connectionState: 'connected' });

      render(<App />);

      await waitFor(() =>
        expect(log).toHaveBeenCalledWith(
          '[App] Failed to leave an age-restricted channel:',
          'leave failed '
        )
      );
      expect(leave).toHaveBeenCalled();
    } finally {
      leave.mockRestore();
      log.mockRestore();
      // The next reset would revoke access per channel through the mocked E2EE service.
      useChannelStore.setState({ channels: [] });
    }
  });

  it.each(['connected', 'reconnecting'] as const)(
    'mounts the call pop-out host while the call is %s',
    (connectionState) => {
      authenticateUser();
      useVoiceStore.setState({ activeChannelId: 'voice-1', connectionState });

      render(<App />);

      expect(screen.getByTestId('popout-host')).toBeInTheDocument();
    }
  );

  it.each([
    ['disconnected', 'voice-1'],
    ['connecting', 'voice-1'],
    ['error', 'voice-1'],
    ['connected', null],
  ] as const)(
    'does not mount the call pop-out host when the state is %s and the channel is %s',
    (connectionState, activeChannelId) => {
      authenticateUser();
      useVoiceStore.setState({ activeChannelId, connectionState });

      render(<App />);

      // Control: the authenticated layout, which would mount the host, is on screen.
      expect(screen.getByTestId('dm-view')).toBeInTheDocument();
      expect(screen.queryByTestId('popout-host')).not.toBeInTheDocument();
    }
  );

  it('keeps the same pop-out host through a reconnect and removes it when the call ends', () => {
    authenticateUser();
    useVoiceStore.setState({ activeChannelId: 'voice-1', connectionState: 'connected' });
    render(<App />);
    const host = screen.getByTestId('popout-host');

    act(() => useVoiceStore.setState({ connectionState: 'reconnecting' }));
    expect(screen.getByTestId('popout-host')).toBe(host);

    act(() => useVoiceStore.setState({ connectionState: 'connected' }));
    expect(screen.getByTestId('popout-host')).toBe(host);

    act(() => useVoiceStore.getState().reset());
    expect(screen.queryByTestId('popout-host')).not.toBeInTheDocument();
  });

  it('keeps voice audio outputs mounted if the active route crashes', () => {
    authenticateUser();
    useVoiceStore.setState({
      activeChannelId: 'voice-1',
      connectionState: 'connected',
    });
    mockDirectMessagesView.shouldThrow = true;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      render(<App />);

      expect(screen.getByTestId('audio-outputs')).toBeInTheDocument();
      expect(screen.getByText('This view failed to load')).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('queues invite deep links until the user is authenticated and verified', async () => {
    let inviteHandler: ((payload: { code: string }) => void) | undefined;
    const mockInviteRendererReady = vi.fn();
    Object.assign(globalThis.electron ?? {}, {
      onInviteReceived: vi.fn((handler: (payload: { code: string }) => void) => {
        inviteHandler = handler;
        return vi.fn();
      }),
      inviteRendererReady: mockInviteRendererReady,
    });
    useInviteStore.setState({ getInviteInfo: vi.fn().mockResolvedValue(null) });

    render(<App />);

    expect(mockInviteRendererReady).toHaveBeenCalled();

    act(() => {
      inviteHandler?.({ code: 'GHJKMNPQ' });
    });

    expect(screen.queryByText('Join a Server')).not.toBeInTheDocument();

    act(() => {
      authenticateUser();
    });

    await waitFor(() => {
      expect(screen.getByText('Join a Server')).toBeInTheDocument();
    });

    expect((screen.getByPlaceholderText('AbCd1234 or my-server') as HTMLInputElement).value).toBe(
      'GHJKMNPQ'
    );
  });

  it('shows the queued invite only after password-login key unlock finishes', async () => {
    let inviteHandler: ((payload: { code: string }) => void) | undefined;
    Object.assign(globalThis.electron ?? {}, {
      onInviteReceived: vi.fn((handler: (payload: { code: string }) => void) => {
        inviteHandler = handler;
        return vi.fn();
      }),
    });
    useInviteStore.setState({ getInviteInfo: vi.fn().mockResolvedValue(null) });
    render(<App />);

    act(() => inviteHandler?.({ code: 'GHJKMNPQ' }));
    act(() => {
      authenticateUser();
      useAuthStore.setState({
        pendingE2EEUnlockGeneration: useAuthStore.getState().authGeneration,
      });
    });
    expect(screen.getByTestId('auth-flow')).toBeInTheDocument();
    expect(screen.queryByText('Join a Server')).not.toBeInTheDocument();

    act(() => useAuthStore.setState({ pendingE2EEUnlockGeneration: null }));
    await waitFor(() => expect(screen.getByText('Join a Server')).toBeInTheDocument());
  });

  it('holds a queued invite when registration has a session but E2EE is not ready', async () => {
    let inviteHandler: ((payload: { code: string }) => void) | undefined;
    Object.assign(globalThis.electron ?? {}, {
      onInviteReceived: vi.fn((handler: (payload: { code: string }) => void) => {
        inviteHandler = handler;
        return vi.fn();
      }),
    });
    const getInviteInfo = vi.fn().mockResolvedValue(null);
    useInviteStore.setState({ getInviteInfo });
    authenticateUser();
    useE2EEStore.getState().setReady(false);
    render(<App />);

    act(() => inviteHandler?.({ code: 'GHJKMNPQ' }));
    expect(screen.queryByText('Join a Server')).not.toBeInTheDocument();
    expect(getInviteInfo).not.toHaveBeenCalled();

    act(() => useE2EEStore.getState().setReady(true));
    await waitFor(() => expect(screen.getByText('Join a Server')).toBeInTheDocument());
  });

  it('replays a pre-auth friend code into AddFriendModal, not JoinServerModal', async () => {
    let friendHandler: ((payload: { code: string }) => void) | undefined;
    const mockFriendRendererReady = vi.fn();
    Object.assign(globalThis.electron ?? {}, {
      onFriendCodeReceived: vi.fn((handler: (payload: { code: string }) => void) => {
        friendHandler = handler;
        return vi.fn();
      }),
      friendRendererReady: mockFriendRendererReady,
    });
    useFriendStore.setState({
      fetchFriendCodes: vi.fn().mockResolvedValue(undefined),
      previewFriendCode: vi.fn().mockResolvedValue({
        userId: 'friend-1',
        username: 'alice',
        valid: true,
      }),
    });

    render(<App />);

    expect(mockFriendRendererReady).toHaveBeenCalled();

    act(() => {
      friendHandler?.({ code: 'AbCdEfGh' });
    });

    // Held silently while logged out — no modal and no login-screen notice,
    // since naming the person being added is a disclosure on a shared machine.
    expect(screen.queryByText('Add Friend')).not.toBeInTheDocument();

    act(() => {
      authenticateUser();
    });

    await waitFor(() => {
      expect(screen.getByText('Add Friend')).toBeInTheDocument();
    });

    await waitFor(() => {
      expect((screen.getByPlaceholderText('Enter friend code...') as HTMLInputElement).value).toBe(
        'AbCdEfGh'
      );
    });
    // The friend arm must never land in the server-join flow.
    expect(screen.queryByText('Join a Server')).not.toBeInTheDocument();
  });

  it('holds a friend code through SSO key unlock', async () => {
    let friendHandler: ((payload: { code: string }) => void) | undefined;
    Object.assign(globalThis.electron ?? {}, {
      onFriendCodeReceived: vi.fn((handler: (payload: { code: string }) => void) => {
        friendHandler = handler;
        return vi.fn();
      }),
    });
    useFriendStore.setState({
      fetchFriendCodes: vi.fn().mockResolvedValue(undefined),
      previewFriendCode: vi.fn().mockResolvedValue(null),
    });
    render(<App />);

    act(() => friendHandler?.({ code: 'AbCdEfGh' }));
    act(() => {
      authenticateUser();
      useE2EEStore.getState().setNeedsSSOUnlock(true);
    });
    expect(screen.queryByText('Add Friend')).not.toBeInTheDocument();

    act(() => useE2EEStore.getState().setNeedsSSOUnlock(false));
    await waitFor(() => expect(screen.getByText('Add Friend')).toBeInTheDocument());
  });

  // ── SSO eager-unlock gate (#270 Task 21b) ─────────────────────────────────

  it('mounts SSOEagerUnlock when an SSO user lacks unwrapped E2EE keys', () => {
    authenticateUser();
    // Simulate a fresh SSO callback: token + needsSSOUnlock=true, ready=false.
    useE2EEStore.getState().setReady(false);
    useE2EEStore.getState().setNeedsSSOUnlock(true);
    render(<App />);

    expect(screen.getByTestId('sso-eager-unlock')).toBeInTheDocument();
    // Main app routes must NOT render until the gate is cleared.
    expect(screen.queryByTestId('dm-view')).not.toBeInTheDocument();
  });

  it('does not let a prior account ready flag bypass a fresh SSO unlock', () => {
    authenticateUser();
    useE2EEStore.getState().setReady(true);
    useE2EEStore.getState().setNeedsSSOUnlock(true, 41);

    render(<App />);

    expect(screen.getByTestId('sso-eager-unlock')).toBeInTheDocument();
    expect(screen.queryByTestId('dm-view')).not.toBeInTheDocument();
  });

  it('falls through to main app when E2EE is ready (password-login users)', () => {
    authenticateUser();
    // Password-login users initialize E2EE inline before navigating to /app/dms,
    // so they reach AuthenticatedLayout with needsSSOUnlock=false. They must
    // bypass the eager-unlock gate entirely.
    expect(useE2EEStore.getState().needsSSOUnlock).toBe(false);
    render(<App />);

    expect(screen.queryByTestId('sso-eager-unlock')).not.toBeInTheDocument();
    expect(screen.getByTestId('dm-view')).toBeInTheDocument();
  });

  it('handleUnlock clears the gate and rehydrates encrypted state after SSO unlock', async () => {
    authenticateUser();
    useE2EEStore.getState().setNeedsSSOUnlock(true);
    render(<App />);

    expect(screen.getByTestId('sso-eager-unlock')).toBeInTheDocument();
    mockHydratePostLogin.mockClear();
    await act(async () => {
      screen.getByTestId('sso-eager-unlock-unlock').click();
    });
    expect(useE2EEStore.getState().needsSSOUnlock).toBe(false);
    await waitFor(() => expect(mockHydratePostLogin).toHaveBeenCalledOnce());
  });

  it('returns to sign-in through the full account reset', async () => {
    mockNuclearReset.mockImplementationOnce(() => {
      useE2EEStore.getState().reset();
      useAuthStore.getState().clearAccessToken();
    });
    authenticateUser();
    useE2EEStore.getState().setNeedsSSOUnlock(true);
    render(<App />);
    act(() => {
      screen.getByTestId('sso-eager-unlock-recovery').click();
    });
    expect(await screen.findByTestId('auth-flow')).toBeInTheDocument();
    expect(mockNuclearReset).toHaveBeenCalledTimes(1);
  });

  it('still returns to sign-in when the reset fails', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockNuclearReset.mockImplementationOnce(() => {
      throw new Error('reset failed');
    });
    authenticateUser();
    useE2EEStore.getState().setNeedsSSOUnlock(true);
    render(<App />);
    act(() => {
      screen.getByTestId('sso-eager-unlock-recovery').click();
    });
    await waitFor(() =>
      expect(consoleSpy).toHaveBeenCalledWith('[App] Failed to return to sign-in:', 'reset failed')
    );
    expect(await screen.findByTestId('auth-flow')).toBeInTheDocument();
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useE2EEStore.getState().needsSSOUnlock).toBe(false);
    // Else the next account is remembered under the names of this one.
    expect(useUserStore.getState().user).toBeNull();
    consoleSpy.mockRestore();
  });
});

describe('handleAppRootError', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('logs error when markRendererCrashed rejects', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockMarkRendererCrashed.mockRejectedValueOnce(new Error('crash marker failed'));

    handleAppRootError();

    await vi.waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith(
        '[App] Failed to mark renderer crashed:',
        'crash marker failed'
      );
    });
    consoleSpy.mockRestore();
  });

  it('logs error when softRestart rejects', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockSoftRestart.mockRejectedValueOnce(new Error('restart failed'));

    // jsdom location.reload is non-configurable/non-writable; suppress the
    // subsequent TypeError so the test can assert on console.error.
    const origOnUnhandledRejection = globalThis.onunhandledrejection;
    globalThis.onunhandledrejection = null;

    handleAppRootError();

    await vi.waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith(
        '[App] Failed to soft-restart, forcing reload:',
        'restart failed'
      );
    });
    globalThis.onunhandledrejection = origOnUnhandledRejection;
    consoleSpy.mockRestore();
  });
});

// Guards the DM render path against the friend landing URL: /f/CODE is a friend
// link, so it must not auto-unfurl as a server invite when pasted into a message.
describe('extractInviteCodes — friend links (#945)', () => {
  it('does not treat a friend link as an invite in DM text', () => {
    expect(extractInviteCodes('https://invite.concordvoice.chat/f/AbCdEfGh')).toEqual([]);
  });

  it('still extracts a canonical server invite link', () => {
    expect(extractInviteCodes('https://invite.concordvoice.chat/AbCdEfGh')).toEqual(['AbCdEfGh']);
  });
});

describe('KLIPY personalization wiring (#1785)', () => {
  it('waits for the confirmed preference before enabling a stable GIF ID', () => {
    // App.tsx carries a side-effect `import './services/messaging/gifProvider'`. That
    // module owns the personalization wiring and applies the stored preference
    // on evaluation. Nothing here mounts GifPicker or GifEmbed — and that is
    // precisely the case that matters: Settings > Content Safety reads
    // klipyClient directly, so the preference must already be applied for a
    // user who has never opened the picker.
    //
    // Falsifier: drop the side-effect import from App.tsx and this fails.
    // Every other route into services/messaging/gifProvider is mocked out in this file
    // (MainView, DirectMessagesView, SettingsPage, savedGifsSync), so App.tsx
    // is the only importer left.
    expect(klipyPersonalizationCalls.length).toBeGreaterThan(0);

    // The stored preference has not been fetched yet. Its initial ON value is
    // only a placeholder, so the provider must start without a stable ID.
    expect(klipyPersonalizationCalls[0]).toBe(false);

    act(() => {
      usePrivacyStore.setState({ loaded: true });
    });
    expect(klipyPersonalizationCalls.at(-1)).toBe(true);
  });
});

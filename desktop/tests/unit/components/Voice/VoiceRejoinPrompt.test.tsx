import { render, screen, fireEvent, act } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useVoiceStore, type SoftDisconnectPromptState } from '@/renderer/stores/voice/voiceStore';
import { useSettingsOverlayStore } from '@/renderer/stores/ui/settingsOverlayStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';

const mockExecuteSoftDisconnectRejoin = vi.fn<() => Promise<void>>();
const mockDismissSoftDisconnectSlot = vi.fn<() => Promise<void>>();
const mockDismissUpdateRecoveryPrompt = vi.fn<() => void>();
const mockReleaseAbandonedRejoinLease = vi.fn<() => void>();

vi.mock('@/renderer/services/voice/softDisconnectRejoin', () => ({
  executeSoftDisconnectRejoin: (...args: []) => mockExecuteSoftDisconnectRejoin(...args),
  dismissSoftDisconnectSlot: (...args: []) => mockDismissSoftDisconnectSlot(...args),
  dismissUpdateRecoveryPrompt: (...args: []) => mockDismissUpdateRecoveryPrompt(...args),
  releaseAbandonedRejoinLease: (...args: []) => mockReleaseAbandonedRejoinLease(...args),
}));

let mockAcquirePending = false;
const acquirePendingListeners = new Set<() => void>();

function setMockAcquirePending(pending: boolean): void {
  mockAcquirePending = pending;
  for (const listener of acquirePendingListeners) {
    listener();
  }
}

type CaptureLeaseClientModule = typeof import('@/renderer/services/voice/captureLeaseClient');

vi.mock('@/renderer/services/voice/captureLeaseClient', async (importOriginal) => {
  const actual = (await importOriginal()) as CaptureLeaseClientModule;
  return {
    ...actual,
    isAcquirePending: () => mockAcquirePending,
    subscribeAcquirePending: (cb: () => void) => {
      acquirePendingListeners.add(cb);
      return () => {
        acquirePendingListeners.delete(cb);
      };
    },
  };
});

import VoiceRejoinPrompt from '@/renderer/components/Voice/VoiceRejoinPrompt';

const BASE_TIME = new Date('2026-12-10T20:57:00.000Z').getTime();

function makeServerPrompt(
  overrides: Partial<Extract<SoftDisconnectPromptState, { scope: 'server_channel' }>> = {}
): Extract<SoftDisconnectPromptState, { scope: 'server_channel' }> {
  const now = Date.now();
  return {
    scope: 'server_channel',
    serverId: 'srv-1',
    serverName: 'Ops',
    channelId: 'ch-1',
    channelName: 'Standup',
    disconnectedAt: new Date(now).toISOString(),
    disconnectExpiresAt: new Date(now + 60_000).toISOString(),
    coldStart: true,
    privacyIntent: null,
    authGeneration: useAuthStore.getState().authGeneration,
    mode: 'countdown',
    ...overrides,
  };
}

function makeDMPrompt(
  overrides: Partial<Extract<SoftDisconnectPromptState, { scope: 'dm_call' }>> = {}
): Extract<SoftDisconnectPromptState, { scope: 'dm_call' }> {
  const now = Date.now();
  return {
    scope: 'dm_call',
    conversationId: 'conv-1',
    conversationName: 'Alice',
    isGroup: false,
    callId: 'call-1',
    disconnectedAt: new Date(now).toISOString(),
    disconnectExpiresAt: new Date(now + 60_000).toISOString(),
    coldStart: true,
    privacyIntent: null,
    authGeneration: useAuthStore.getState().authGeneration,
    mode: 'countdown',
    ...overrides,
  };
}

describe('VoiceRejoinPrompt', () => {
  let originalVisibilityStateDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    resetAllStores();
    mockExecuteSoftDisconnectRejoin.mockReset().mockResolvedValue(undefined);
    mockDismissSoftDisconnectSlot.mockReset().mockImplementation(async () => {
      useVoiceStore.getState().clearSoftDisconnectPrompt();
    });
    mockReleaseAbandonedRejoinLease.mockReset();
    mockAcquirePending = false;
    acquirePendingListeners.clear();

    originalVisibilityStateDescriptor = Object.getOwnPropertyDescriptor(
      document,
      'visibilityState'
    );
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalVisibilityStateDescriptor) {
      Object.defineProperty(document, 'visibilityState', originalVisibilityStateDescriptor);
    } else {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  it('renders nothing when softDisconnectPrompt is null', () => {
    render(<VoiceRejoinPrompt />);
    expect(screen.queryByRole('region', { name: /voice reconnect/i })).not.toBeInTheDocument();
    expect(document.querySelector('.voice-rejoin-prompt')).toBeNull();
  });

  it('renders a non-modal floating card without showModal or stealing focus from an active textarea', () => {
    const showModalSpy = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    const { container } = render(
      <>
        <textarea aria-label="Chat composer" />
        <VoiceRejoinPrompt />
      </>
    );

    const composer = screen.getByRole('textbox', { name: 'Chat composer' });
    composer.focus();
    expect(document.activeElement).toBe(composer);

    act(() => {
      useVoiceStore.getState().setSoftDisconnectPrompt(makeServerPrompt());
    });

    const region = screen.getByRole('region', { name: /voice reconnect/i });
    expect(region).toBeInTheDocument();
    expect(region.tagName).not.toBe('DIALOG');
    expect(region.closest('dialog')).toBeNull();
    expect(showModalSpy).not.toHaveBeenCalled();
    // Portals into document.body (outside component container)
    expect(region.parentElement).toBe(document.body);
    expect(container.contains(region)).toBe(false);
    // Focus remains untouched on composer
    expect(document.activeElement).toBe(composer);

    expect(screen.getByText(/Standup/)).toBeInTheDocument();
    expect(screen.getByText(/Ops/)).toBeInTheDocument();
    expect(screen.getByText('10s')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rejoin' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave' })).toBeInTheDocument();

    showModalSpy.mockRestore();
  });

  it('clamps initial countdown to min(10, ceil(remainingServerGraceMs / 1000))', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeServerPrompt({
        disconnectExpiresAt: new Date(BASE_TIME + 6_200).toISOString(),
      })
    );

    render(<VoiceRejoinPrompt />);
    expect(screen.getByText('7s')).toBeInTheDocument();
  });

  it('renders DM and Group DM fallback labels when conversationName is null', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeDMPrompt({
        conversationName: null,
        isGroup: true,
      })
    );

    const { rerender } = render(<VoiceRejoinPrompt />);
    expect(screen.getByText(/Group voice call/)).toBeInTheDocument();

    act(() => {
      useVoiceStore.getState().setSoftDisconnectPrompt(
        makeDMPrompt({
          conversationId: 'conv-2',
          conversationName: null,
          isGroup: false,
        })
      );
    });
    rerender(<VoiceRejoinPrompt />);
    expect(screen.getByText(/Direct message call/)).toBeInTheDocument();
  });

  it('invokes executeSoftDisconnectRejoin on Rejoin click and dismissSoftDisconnectSlot on Leave click', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(makeServerPrompt());
    render(<VoiceRejoinPrompt />);

    fireEvent.click(screen.getByRole('button', { name: 'Rejoin' }));
    expect(mockExecuteSoftDisconnectRejoin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(mockDismissSoftDisconnectSlot).toHaveBeenCalledTimes(1);
  });

  it('disables buttons in rejoining mode and displays inline alert in error mode', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(makeServerPrompt({ mode: 'rejoining' }));
    render(<VoiceRejoinPrompt />);

    const rejoinBtn = screen.getByRole('button', { name: /rejoining/i });
    const leaveBtn = screen.getByRole('button', { name: 'Leave' });
    expect(rejoinBtn).toBeDisabled();
    expect(leaveBtn).toBeDisabled();

    // Does not auto-dismiss while rejoining is in flight
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();

    act(() => {
      useVoiceStore.getState().updateSoftDisconnectPrompt({
        mode: 'error',
        errorMessage: "Couldn't rejoin Standup — access is no longer available.",
      });
    });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Couldn't rejoin Standup — access is no longer available.");
  });

  it('automatically calls dismissSoftDisconnectSlot after 10 seconds when untouched', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(makeServerPrompt());
    render(<VoiceRejoinPrompt />);

    act(() => {
      vi.advanceTimersByTime(9_000);
    });
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();
    expect(screen.getByText('1s')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(mockDismissSoftDisconnectSlot).toHaveBeenCalledTimes(1);
  });

  it('WCAG 2.2.1: pauses 10s local timer while focused, resumes on blur, and still enforces server disconnectExpiresAt', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeServerPrompt({
        disconnectExpiresAt: new Date(BASE_TIME + 60_000).toISOString(),
      })
    );
    render(<VoiceRejoinPrompt />);

    // Advance 3s -> 7s remaining
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByText('7s')).toBeInTheDocument();

    // Focus Rejoin button -> pauses local timer
    const rejoinBtn = screen.getByRole('button', { name: 'Rejoin' });
    fireEvent.focus(rejoinBtn);
    expect(screen.getByText(/Paused/i)).toBeInTheDocument();

    // Advance 12s while focused -> still open and not dismissed
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();
    expect(screen.getByText(/Paused/i)).toBeInTheDocument();

    // Moving focus between buttons inside prompt stays paused
    const leaveBtn = screen.getByRole('button', { name: 'Leave' });
    fireEvent.blur(rejoinBtn, { relatedTarget: leaveBtn });
    fireEvent.focus(leaveBtn);
    expect(screen.getByText(/Paused/i)).toBeInTheDocument();

    // Blur out to outside -> resumes remaining 7s
    fireEvent.blur(leaveBtn, { relatedTarget: document.body });
    expect(screen.queryByText(/Paused/i)).not.toBeInTheDocument();
    expect(screen.getByText('7s')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(6_500);
    });
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(mockDismissSoftDisconnectSlot).toHaveBeenCalledTimes(1);
  });

  it('terminates even while focus-paused when immutable server disconnectExpiresAt passes', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeServerPrompt({
        disconnectExpiresAt: new Date(BASE_TIME + 20_000).toISOString(),
      })
    );
    render(<VoiceRejoinPrompt />);

    const rejoinBtn = screen.getByRole('button', { name: 'Rejoin' });
    fireEvent.focus(rejoinBtn);
    expect(screen.getByText(/Paused/i)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(19_000);
    });
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1_100);
    });
    expect(mockDismissSoftDisconnectSlot).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region', { name: /voice reconnect/i })).not.toBeInTheDocument();
  });

  it('pauses countdown while #87 capture lease acquire is pending, bounded by disconnectExpiresAt', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeServerPrompt({
        disconnectExpiresAt: new Date(BASE_TIME + 60_000).toISOString(),
      })
    );
    render(<VoiceRejoinPrompt />);

    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(screen.getByText('6s')).toBeInTheDocument();

    act(() => {
      setMockAcquirePending(true);
    });
    expect(screen.getByText(/Paused/i)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();

    act(() => {
      setMockAcquirePending(false);
    });
    expect(screen.getByText('6s')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(6_100);
    });
    expect(mockDismissSoftDisconnectSlot).toHaveBeenCalledTimes(1);
  });

  it('late return (< 3000ms): renders passive 4s notice with Close only and no Join CTA', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeServerPrompt({
        disconnectExpiresAt: new Date(BASE_TIME + 2_500).toISOString(),
      })
    );
    render(<VoiceRejoinPrompt />);

    expect(screen.getByText(/You were disconnected from Standup in Ops\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rejoin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Leave' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3_900);
    });
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
    expect(mockReleaseAbandonedRejoinLease).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region', { name: /voice reconnect/i })).not.toBeInTheDocument();
  });

  it('late return Close button immediately clears the passive notice', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeServerPrompt({
        disconnectExpiresAt: new Date(BASE_TIME + 1_500).toISOString(),
        mode: 'expired_notice',
      })
    );
    render(<VoiceRejoinPrompt />);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
    expect(mockReleaseAbandonedRejoinLease).toHaveBeenCalledTimes(1);
  });

  it('dynamically portals into SettingsOverlayHost dialog while Settings is open, else document.body', () => {
    const settingsDialog = document.createElement('dialog');
    settingsDialog.className = 'settings-overlay-host';
    settingsDialog.setAttribute('open', '');
    document.body.appendChild(settingsDialog);

    try {
      useVoiceStore.getState().setSoftDisconnectPrompt(makeServerPrompt());
      render(<VoiceRejoinPrompt />);

      const regionInitially = screen.getByRole('region', { name: /voice reconnect/i });
      expect(regionInitially.parentElement).toBe(document.body);
      expect(regionInitially).not.toHaveClass('voice-rejoin-prompt--in-settings');

      act(() => {
        useSettingsOverlayStore.getState().openSettings('app');
        useSettingsOverlayStore.getState().setDialogElement(settingsDialog);
      });

      const regionInSettings = screen.getByRole('region', { name: /voice reconnect/i });
      expect(regionInSettings.parentElement).toBe(settingsDialog);
      expect(regionInSettings).toHaveClass('voice-rejoin-prompt--in-settings');

      act(() => {
        useSettingsOverlayStore.getState().close();
      });

      const regionAfterClose = screen.getByRole('region', { name: /voice reconnect/i });
      expect(regionAfterClose.parentElement).toBe(document.body);
      expect(regionAfterClose).not.toHaveClass('voice-rejoin-prompt--in-settings');
    } finally {
      settingsDialog.remove();
    }
  });

  it('does not bind global Escape or Enter when focus is outside the prompt', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(makeServerPrompt());
    render(
      <>
        <input aria-label="Search messages" />
        <VoiceRejoinPrompt />
      </>
    );

    const search = screen.getByRole('textbox', { name: 'Search messages' });
    search.focus();

    fireEvent.keyDown(search, { key: 'Escape' });
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.keyDown(search, { key: 'Enter' });
    fireEvent.keyDown(document, { key: 'Enter' });

    expect(mockExecuteSoftDisconnectRejoin).not.toHaveBeenCalled();
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: /voice reconnect/i })).toBeInTheDocument();
  });

  it('announces once via requestAnimationFrame polite live region and defers while document is hidden', () => {
    let visibility: DocumentVisibilityState = 'hidden';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });

    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });

    try {
      useVoiceStore.getState().setSoftDisconnectPrompt(makeServerPrompt());
      render(<VoiceRejoinPrompt />);

      const status = screen.getByRole('status');
      expect(status).toHaveAttribute('aria-live', 'polite');
      // Hidden at arrival -> no announcement yet
      expect(status).toHaveTextContent('');
      expect(rafCallbacks).toHaveLength(0);

      // Tab becomes visible -> announces once via rAF
      visibility = 'visible';
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(rafCallbacks).toHaveLength(1);
      act(() => {
        rafCallbacks.shift()?.(16);
      });
      expect(status).toHaveTextContent(
        'Disconnected from Standup in Ops. Rejoin within 10 seconds or leave.'
      );

      // Countdown ticks do NOT re-announce every second
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(rafCallbacks).toHaveLength(0);
    } finally {
      rafSpy.mockRestore();
    }
  });

  it('announces muted cold-start rejoin once via polite live region after prompt clears on connected muted state', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });

    try {
      useVoiceStore.getState().setSoftDisconnectPrompt(
        makeServerPrompt({
          coldStart: true,
          mode: 'rejoining',
        })
      );
      render(<VoiceRejoinPrompt />);

      act(() => {
        // Drain initial announcement rAF if queued
        while (rafCallbacks.length > 0) rafCallbacks.shift()?.(16);
      });

      act(() => {
        useVoiceStore.getState().setConnectionState('connected');
        useVoiceStore.getState().setMuted(true);
        useVoiceStore.getState().clearSoftDisconnectPrompt();
      });

      expect(screen.queryByRole('region', { name: /voice reconnect/i })).not.toBeInTheDocument();
      const status = screen.getByRole('status');
      expect(status).toHaveAttribute('aria-live', 'polite');
      act(() => {
        while (rafCallbacks.length > 0) rafCallbacks.shift()?.(16);
      });
      expect(status).toHaveTextContent('Rejoined Standup in Ops muted.');

      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      rafSpy.mockRestore();
    }
  });

  it('resets passive notice duration to 4s when transitioning from countdown to expired_notice (D-6)', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeServerPrompt({
        disconnectExpiresAt: new Date(BASE_TIME + 60_000).toISOString(),
        mode: 'countdown',
      })
    );
    render(<VoiceRejoinPrompt />);
    expect(screen.getByText('10s')).toBeInTheDocument();

    // Advance 2s into the 10s countdown (8s remaining in countdown budget)
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getByText('8s')).toBeInTheDocument();

    // Server snapshot transitions the same prompt to expired_notice
    act(() => {
      useVoiceStore.getState().updateSoftDisconnectPrompt({
        mode: 'expired_notice',
        disconnectExpiresAt: new Date(BASE_TIME + 3_500).toISOString(),
      });
    });

    expect(screen.getByText(/You were disconnected from Standup in Ops\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    // Must run for PASSIVE_NOTICE_DURATION_MS (4_000ms), NOT leftover 8_000ms countdown budget
    act(() => {
      vi.advanceTimersByTime(3_900);
    });
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
    expect(mockReleaseAbandonedRejoinLease).toHaveBeenCalledTimes(1);
  });

  it('renders update_recovery mode without countdown auto-expire and dismisses locally', () => {
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeServerPrompt({
        mode: 'update_recovery',
        coldStart: true,
        privacyIntent: { isMuted: true, isDeafened: false },
      })
    );
    render(<VoiceRejoinPrompt />);

    expect(screen.getByText('Updated — reconnect to Standup?')).toBeInTheDocument();
    expect(screen.getByText('Rejoins muted')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();
    expect(screen.getByText('Updated — reconnect to Standup?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Rejoin' }));
    expect(mockExecuteSoftDisconnectRejoin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(mockDismissUpdateRecoveryPrompt).toHaveBeenCalledTimes(1);
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();
  });

  it('keeps update_recovery layout and local Dismiss across rejoining and error modes', () => {
    mockDismissUpdateRecoveryPrompt.mockClear();
    useVoiceStore.getState().setSoftDisconnectPrompt(
      makeServerPrompt({
        mode: 'rejoining',
        fromUpdateRecovery: true,
        coldStart: true,
        privacyIntent: { isMuted: true, isDeafened: false },
      })
    );
    const { rerender } = render(<VoiceRejoinPrompt />);
    expect(screen.getByText('Updated — reconnect to Standup?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rejoining…' })).toBeDisabled();

    act(() => {
      useVoiceStore.getState().updateSoftDisconnectPrompt({
        mode: 'error',
        errorMessage: 'Mic denied',
      });
    });
    rerender(<VoiceRejoinPrompt />);
    expect(screen.getByText('Updated — reconnect to Standup?')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Mic denied');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(mockDismissUpdateRecoveryPrompt).toHaveBeenCalledTimes(1);
    expect(mockDismissSoftDisconnectSlot).not.toHaveBeenCalled();
  });
});

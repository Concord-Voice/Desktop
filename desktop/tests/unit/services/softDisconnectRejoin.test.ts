import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resetAllStores } from '../../helpers/store-helpers';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useVoiceStore, type SoftDisconnectPromptState } from '@/renderer/stores/voice/voiceStore';
import { useNotificationNavigationStore } from '@/renderer/stores/ui/notificationNavigationStore';
import { useSettingsOverlayStore } from '@/renderer/stores/ui/settingsOverlayStore';
import { useDraftSettingsStore } from '@/renderer/stores/ui/draftSettingsStore';

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

const mockJoinChannel = vi.fn();
vi.mock('@/renderer/services/voice/voiceService', () => ({
  voiceService: {
    joinChannel: (...args: unknown[]) => mockJoinChannel(...args),
  },
}));

const mockReleaseVoiceJoin = vi.fn();
vi.mock('@/renderer/services/voice/captureLeaseClient', () => ({
  releaseVoiceJoinWhenCapturesSettle: (...args: unknown[]) => mockReleaseVoiceJoin(...args),
}));

import {
  dismissSoftPresence,
  dismissSupersededSoftDisconnectPrompt,
} from '@/renderer/services/voice/softPresenceApi';
import {
  executeSoftDisconnectRejoin,
  dismissSoftDisconnectSlot,
} from '@/renderer/services/voice/softDisconnectRejoin';
import { advanceVoiceActionGeneration } from '@/renderer/services/voice/voiceActionGeneration';

const SERVER_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';

function makeServerPrompt(
  overrides: Partial<Extract<SoftDisconnectPromptState, { scope: 'server_channel' }>> = {}
): Extract<SoftDisconnectPromptState, { scope: 'server_channel' }> {
  return {
    scope: 'server_channel',
    serverId: SERVER_ID,
    serverName: 'Ops',
    channelId: CHANNEL_ID,
    channelName: 'Standup',
    disconnectedAt: '2026-12-10T20:57:00.000Z',
    disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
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
  return {
    scope: 'dm_call',
    conversationId: CONVERSATION_ID,
    conversationName: 'Alice',
    isGroup: false,
    callId: null,
    disconnectedAt: '2026-12-10T20:57:00.000Z',
    disconnectExpiresAt: '2026-12-10T20:58:00.000Z',
    coldStart: false,
    privacyIntent: { joinType: 'dm', isMuted: false, isDeafened: true },
    authGeneration: useAuthStore.getState().authGeneration,
    mode: 'countdown',
    ...overrides,
  };
}

beforeEach(() => {
  resetAllStores();
  mockApiFetch.mockReset();
  mockJoinChannel.mockReset();
  mockReleaseVoiceJoin.mockReset();
  mockApiFetch.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ dismissed: true }),
  });
  mockJoinChannel.mockResolvedValue(undefined);
  useAuthStore.getState().beginAuthLifecycle('token-a', 'session-a');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('dismissSoftPresence (softPresenceApi)', () => {
  it('POSTs /api/v1/voice/soft-presence/dismiss with scoped payload when auth matches', async () => {
    const authGen = useAuthStore.getState().authGeneration;
    const result = await dismissSoftPresence({
      scope: 'server_channel',
      channelId: CHANNEL_ID,
      expectedAuthGeneration: authGen,
    });

    expect(result).toBe(true);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/api/v1/voice/soft-presence/dismiss',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ scope: 'server_channel', channel_id: CHANNEL_ID }),
      }),
      expect.objectContaining({
        authoritative: false,
        assertBeforeDispatch: expect.any(Function),
      })
    );
  });

  it('aborts BEFORE dispatch when expectedAuthGeneration does not match current authGeneration (adversarial E2 fence)', async () => {
    const staleGen = useAuthStore.getState().authGeneration - 1;
    const result = await dismissSoftPresence({
      scope: 'server_channel',
      channelId: CHANNEL_ID,
      expectedAuthGeneration: staleGen,
    });

    expect(result).toBe(false);
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('aborts at assertBeforeDispatch if authGeneration changes between call and network dispatch', async () => {
    const originalGen = useAuthStore.getState().authGeneration;
    mockApiFetch.mockImplementationOnce(
      async (_path: string, _init: RequestInit, opts?: { assertBeforeDispatch?: () => void }) => {
        // Account switches while apiFetch is awaiting attestation/version IPC.
        useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
        opts?.assertBeforeDispatch?.();
        return { ok: true, status: 200, json: async () => ({ dismissed: true }) };
      }
    );

    const result = await dismissSoftPresence({
      scope: 'dm_call',
      conversationId: CONVERSATION_ID,
      expectedAuthGeneration: originalGen,
    });

    expect(result).toBe(false);
  });

  it('catches network errors without throwing and logs redacted warning only', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const secretErr = new Error('sensitive-token-leak-body');
    mockApiFetch.mockRejectedValueOnce(secretErr);

    const result = await dismissSoftPresence({
      scope: 'server_channel',
      channelId: CHANNEL_ID,
    });

    expect(result).toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const loggedArgs = warnSpy.mock.calls[0].map(String).join(' ');
    expect(loggedArgs).not.toContain('sensitive-token-leak-body');
  });
});

describe('dismissSupersededSoftDisconnectPrompt (L-3)', () => {
  it('refuses to clear prompt or call /dismiss when prompt.authGeneration is stale (adversarial auth fence)', () => {
    const staleGen = useAuthStore.getState().authGeneration;
    useVoiceStore
      .getState()
      .setSoftDisconnectPrompt(makeServerPrompt({ authGeneration: staleGen }));
    // Account transitions to a newer auth lifecycle
    useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');

    dismissSupersededSoftDisconnectPrompt('99999999-9999-4999-8999-999999999999', 'channel');

    expect(useVoiceStore.getState().softDisconnectPrompt).not.toBeNull();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('clears prompt and calls /dismiss with authoritative: false when authGeneration matches and target differs', () => {
    const currentGen = useAuthStore.getState().authGeneration;
    useVoiceStore
      .getState()
      .setSoftDisconnectPrompt(makeServerPrompt({ authGeneration: currentGen }));

    dismissSupersededSoftDisconnectPrompt('99999999-9999-4999-8999-999999999999', 'channel');

    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/api/v1/voice/soft-presence/dismiss',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ scope: 'server_channel', channel_id: CHANNEL_ID }),
      }),
      expect.objectContaining({
        authoritative: false,
        assertBeforeDispatch: expect.any(Function),
      })
    );
  });
});

describe('executeSoftDisconnectRejoin', () => {
  it('shifts navigation, closes unblocked Settings, joins muted on coldStart, and clears prompt on success', async () => {
    const prompt = makeServerPrompt({ coldStart: true, privacyIntent: null });
    useVoiceStore.getState().setSoftDisconnectPrompt(prompt);
    useSettingsOverlayStore.getState().openSettings('app');

    let modeDuringJoin: string | undefined;
    mockJoinChannel.mockImplementationOnce(async () => {
      modeDuringJoin = useVoiceStore.getState().softDisconnectPrompt?.mode;
    });

    await executeSoftDisconnectRejoin();

    expect(modeDuringJoin).toBe('rejoining');
    expect(useNotificationNavigationStore.getState().pendingNavigation).toEqual({
      type: 'channel',
      targetId: CHANNEL_ID,
      serverId: SERVER_ID,
    });
    expect(useSettingsOverlayStore.getState().open).toBeNull();
    expect(mockJoinChannel).toHaveBeenCalledWith(CHANNEL_ID, 'channel', {
      privacyIntent: { isMuted: true, isDeafened: false },
      expectedAuthGeneration: prompt.authGeneration,
    });
    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
  });

  it('keeps Settings open when dismissal is blocked by dirty draft guard', async () => {
    const prompt = makeServerPrompt({ coldStart: true });
    useVoiceStore.getState().setSoftDisconnectPrompt(prompt);
    useSettingsOverlayStore.getState().openSettings('app');
    useDraftSettingsStore.setState({ contentProtectionApplying: true });

    await executeSoftDisconnectRejoin();

    expect(useSettingsOverlayStore.getState().open).toBe('app');
    expect(mockJoinChannel).toHaveBeenCalledTimes(1);
  });

  it('restores captured privacyIntent on in-process drop (coldStart: false) for DM call', async () => {
    const prompt = makeDMPrompt({
      coldStart: false,
      privacyIntent: { joinType: 'dm', isMuted: false, isDeafened: true },
    });
    useVoiceStore.getState().setSoftDisconnectPrompt(prompt);

    await executeSoftDisconnectRejoin();

    expect(useNotificationNavigationStore.getState().pendingNavigation).toEqual({
      type: 'dm',
      targetId: CONVERSATION_ID,
    });
    expect(mockJoinChannel).toHaveBeenCalledWith(CONVERSATION_ID, 'dm', {
      privacyIntent: { joinType: 'dm', isMuted: false, isDeafened: true },
      expectedAuthGeneration: prompt.authGeneration,
    });
    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
  });

  it('sets mode: error with access copy on 403 error and does NOT clear prompt silently', async () => {
    const prompt = makeServerPrompt({ channelName: 'Secret Room' });
    useVoiceStore.getState().setSoftDisconnectPrompt(prompt);
    const forbidden = Object.assign(new Error('Forbidden'), { status: 403 });
    mockJoinChannel.mockRejectedValueOnce(forbidden);

    await executeSoftDisconnectRejoin();

    const updated = useVoiceStore.getState().softDisconnectPrompt;
    expect(updated).not.toBeNull();
    expect(updated?.mode).toBe('error');
    expect(updated?.errorMessage).toBe(
      "Couldn't rejoin Secret Room — access is no longer available."
    );
  });

  it('sets mode: error with connection-lost copy on non-403 network failure', async () => {
    const prompt = makeServerPrompt();
    useVoiceStore.getState().setSoftDisconnectPrompt(prompt);
    mockJoinChannel.mockRejectedValueOnce(new Error('Network timeout'));

    await executeSoftDisconnectRejoin();

    const updated = useVoiceStore.getState().softDisconnectPrompt;
    expect(updated?.mode).toBe('error');
    expect(updated?.errorMessage).toBe("Couldn't rejoin — connection lost.");
  });

  it('aborts without joining if authGeneration changed before execution (adversarial E2 fence)', async () => {
    const staleGen = useAuthStore.getState().authGeneration;
    useVoiceStore
      .getState()
      .setSoftDisconnectPrompt(makeServerPrompt({ authGeneration: staleGen }));
    useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');

    await executeSoftDisconnectRejoin();

    expect(mockJoinChannel).not.toHaveBeenCalled();
    expect(useNotificationNavigationStore.getState().pendingNavigation).toBeNull();
  });

  it('does not write error or clear successor prompt if authGeneration changes while joinChannel is in flight', async () => {
    const genA = useAuthStore.getState().authGeneration;
    useVoiceStore.getState().setSoftDisconnectPrompt(makeServerPrompt({ authGeneration: genA }));

    mockJoinChannel.mockImplementationOnce(async () => {
      // Simulate account switch while Account A's join was awaiting network
      useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
      const genB = useAuthStore.getState().authGeneration;
      useVoiceStore.getState().setSoftDisconnectPrompt(
        makeServerPrompt({
          channelId: '99999999-9999-4999-8999-999999999999',
          channelName: 'Account B Room',
          authGeneration: genB,
          mode: 'countdown',
        })
      );
      throw new Error('aborted');
    });

    await executeSoftDisconnectRejoin();

    // Account B's prompt must be untouched
    const current = useVoiceStore.getState().softDisconnectPrompt;
    expect(current?.scope).toBe('server_channel');
    if (current?.scope === 'server_channel') {
      expect(current.channelName).toBe('Account B Room');
      expect(current.mode).toBe('countdown');
    }
  });

  it('does not clobber store when voiceActionGeneration advances while joinChannel is in flight', async () => {
    const prompt = makeServerPrompt();
    useVoiceStore.getState().setSoftDisconnectPrompt(prompt);

    mockJoinChannel.mockImplementationOnce(async () => {
      advanceVoiceActionGeneration();
      useVoiceStore.getState().clearSoftDisconnectPrompt();
      throw new Error('superseded');
    });

    await executeSoftDisconnectRejoin();

    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
  });
});

describe('dismissSoftDisconnectSlot', () => {
  it('clears prompt optimistically, POSTs /dismiss with matching scope/id, and releases #87 capture lease when disconnected', async () => {
    const prompt = makeServerPrompt();
    useVoiceStore.getState().setSoftDisconnectPrompt(prompt);

    await dismissSoftDisconnectSlot();

    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
    expect(mockReleaseVoiceJoin).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/api/v1/voice/soft-presence/dismiss',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ scope: 'server_channel', channel_id: CHANNEL_ID }),
      }),
      expect.any(Object)
    );
  });

  it('does NOT release capture lease if an active call owns voice', async () => {
    const prompt = makeDMPrompt();
    useVoiceStore.getState().setSoftDisconnectPrompt(prompt);
    useVoiceStore.setState({ activeChannelId: CHANNEL_ID, connectionState: 'connected' });

    await dismissSoftDisconnectSlot();

    expect(useVoiceStore.getState().softDisconnectPrompt).toBeNull();
    expect(mockReleaseVoiceJoin).not.toHaveBeenCalled();
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/api/v1/voice/soft-presence/dismiss',
      expect.objectContaining({
        body: JSON.stringify({ scope: 'dm_call', conversation_id: CONVERSATION_ID }),
      }),
      expect.any(Object)
    );
  });

  it('does NOT fire /dismiss or release lease when authGeneration has moved to a successor account', async () => {
    const oldGen = useAuthStore.getState().authGeneration;
    useVoiceStore.getState().setSoftDisconnectPrompt(makeServerPrompt({ authGeneration: oldGen }));
    useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');

    await dismissSoftDisconnectSlot();

    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(mockReleaseVoiceJoin).not.toHaveBeenCalled();
  });
});

/**
 * #87 §3.8 — `joinChannel` acquires the capture lease FIRST.
 *
 * The lease is main's answer to "may this connection hold the microphone". Asking for it
 * after authorization, E2EE init or `getUserMedia` would spend a control-plane join, a
 * media key context or a live capture on a call main is about to refuse, so the order is
 * asserted with a shared call log rather than by counting calls.
 *
 * Everything downstream of authorization needs its `joinData`: E2EE init and every
 * `getUserMedia` run inside `connectAuthorizedJoinSession`. Spying the authorize and
 * connect stages therefore pins the acquire ahead of all three.
 */
import type * as CaptureLeaseClientModule from '@/renderer/services/voice/captureLeaseClient';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { voiceService } from '@/renderer/services/voice/voiceService';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { getVoiceActionGeneration } from '@/renderer/services/voice/voiceActionGeneration';
import {
  acquire,
  release,
  releaseVoiceJoinWhenCapturesSettle,
  captureLeaseMessage,
  CaptureLeaseError,
  type CaptureFailureReason,
} from '@/renderer/services/voice/captureLeaseClient';
import { VoiceJoinCancelledError } from '@/renderer/services/voice/voiceJoinCancelledError';
import { notificationSoundService } from '@/renderer/services/system/notificationSoundService';
import { resetAllStores } from '../../helpers/store-helpers';
import { deferred } from '../../helpers/deferred';

vi.mock('@/renderer/services/voice/captureLeaseClient', async (importOriginal) => ({
  ...(await importOriginal<typeof CaptureLeaseClientModule>()),
  acquire: vi.fn(),
  release: vi.fn().mockResolvedValue(true),
  releaseVoiceJoinWhenCapturesSettle: vi.fn(),
}));

interface JoinInternals {
  joinInFlight: boolean;
  authorizeVoiceJoin: (...args: unknown[]) => Promise<unknown>;
  resolveAuthorizedJoinChannel: (...args: unknown[]) => Promise<unknown>;
  connectAuthorizedJoinSession: (...args: unknown[]) => Promise<void>;
  initEncryptionCore: (...args: unknown[]) => Promise<void>;
}

const internals = voiceService as unknown as JoinInternals;
const mockAcquire = vi.mocked(acquire);
const mockRelease = vi.mocked(release);

let calls: string[];
let getUserMedia: ReturnType<typeof vi.fn>;

function stubDownstream(): void {
  vi.spyOn(internals, 'authorizeVoiceJoin').mockImplementation(async () => {
    calls.push('authorize');
    return { media_server_url: 'wss://media.invalid', token: 't' };
  });
  vi.spyOn(internals, 'resolveAuthorizedJoinChannel').mockResolvedValue({
    id: 'ch-1',
    name: 'General',
    server_id: 'srv-1',
  });
  // The connect stage owns E2EE init and every getUserMedia. Stop it there: the
  // assertions are about what ran BEFORE it, not about media.
  vi.spyOn(internals, 'connectAuthorizedJoinSession').mockImplementation(async () => {
    calls.push('connect');
    throw new Error('connect stopped by test');
  });
  vi.spyOn(internals, 'initEncryptionCore').mockImplementation(async () => {
    calls.push('e2ee');
  });
}

beforeEach(() => {
  resetAllStores();
  calls = [];
  mockAcquire.mockReset();
  mockRelease.mockReset();
  mockRelease.mockImplementation(async (intent) => {
    calls.push(`release:${intent}`);
    return true;
  });
  // With nothing pending the deferred release is the plain one (callCaptureBarrier.test.ts
  // covers the deferral), so the stand-in forwards straight to the release spy.
  vi.mocked(releaseVoiceJoinWhenCapturesSettle).mockImplementation(() => {
    void release('voice-join');
  });
  getUserMedia = vi.fn(async () => {
    calls.push('getUserMedia');
    throw new Error('no capture in this suite');
  });
  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    value: { getUserMedia, getDisplayMedia: vi.fn(), enumerateDevices: vi.fn() },
    configurable: true,
  });
  stubDownstream();
});

afterEach(() => {
  vi.restoreAllMocks();
  internals.joinInFlight = false;
});

function answer(result: Awaited<ReturnType<typeof acquire>>): void {
  mockAcquire.mockImplementation(async (intent) => {
    calls.push(`acquire:${intent}`);
    return result;
  });
}

describe('joinChannel acquires the capture lease first (#87 §3.8)', () => {
  it('awaits acquire(voice-join) before authorization, E2EE init and getUserMedia', async () => {
    answer({ status: 'granted' });

    await expect(voiceService.joinChannel('ch-1')).rejects.toThrow('connect stopped by test');

    expect(calls.slice(0, 3)).toEqual(['acquire:voice-join', 'authorize', 'connect']);
    expect(mockAcquire).toHaveBeenCalledTimes(1);
  });

  it('a grant clears the moved notice', async () => {
    useVoiceStore.getState().setCaptureMovedNotice(true);
    answer({ status: 'granted' });

    await expect(voiceService.joinChannel('ch-1')).rejects.toThrow();

    expect(useVoiceStore.getState().captureMovedNotice).toBe(false);
  });

  it('declined resolves silently and counts the decline', async () => {
    answer({ status: 'declined' });
    const before = useVoiceStore.getState().captureDeclinedSeq;

    await expect(voiceService.joinChannel('ch-1')).resolves.toBeUndefined();

    expect(useVoiceStore.getState().joinError).toBeNull();
    expect(useVoiceStore.getState().captureDeclinedSeq).toBe(before + 1);
    expect(useVoiceStore.getState().connectionState).toBe('disconnected');
    expect(calls).toEqual(['acquire:voice-join']);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(internals.joinInFlight).toBe(false);
  });

  it('a non-grant hands back the DM join claim it made before the first await', async () => {
    answer({ status: 'declined' });

    const join = voiceService.joinChannel('dm-1', 'dm');
    // The claim stays synchronous (a second click must see it before any await).
    expect(useVoiceStore.getState().callState.kind).toBe('joining');
    await expect(join).resolves.toBeUndefined();

    expect(useVoiceStore.getState().callState).toEqual({ kind: 'idle' });
    expect(calls).toEqual(['acquire:voice-join']);
  });

  it('a Stay on a ring-owned join returns the joining state the ring set before calling in', async () => {
    answer({ status: 'declined' });
    // callStateMachine sets `joining` (with the ring id) BEFORE it calls joinChannel, so
    // this join claims nothing; its caller promotes `joining` to `in-call` on resolve.
    useVoiceStore
      .getState()
      .setCallState({ kind: 'joining', conversationId: 'dm-1', ringId: 'r-1' });

    await expect(voiceService.joinChannel('dm-1', 'dm')).resolves.toBeUndefined();

    expect(useVoiceStore.getState().callState).toEqual({ kind: 'idle' });
  });

  const rejected: Array<[CaptureFailureReason, Awaited<ReturnType<typeof acquire>>]> = [
    ['busy', { status: 'rejected', reason: 'busy' }],
    ['not-foreground', { status: 'rejected', reason: 'not-foreground' }],
    ['unavailable', { status: 'rejected', reason: 'unavailable' }],
    ['superseded', { status: 'rejected', reason: 'superseded' }],
    ['untrusted-sender', { status: 'rejected', reason: 'untrusted-sender' }],
    ['ipc-error', { status: 'rejected', reason: 'ipc-error' }],
    ['held', { status: 'held' }],
  ];

  it.each(rejected)('%s shows its copy and runs nothing downstream', async (reason, result) => {
    answer(result);

    const join = voiceService.joinChannel('ch-1');
    await expect(join).rejects.toBeInstanceOf(CaptureLeaseError);
    await expect(join).rejects.toMatchObject({ reason });

    expect(useVoiceStore.getState().joinError).toBe(captureLeaseMessage(reason));
    expect(calls).toEqual(['acquire:voice-join']);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().connectionState).toBe('disconnected');
    expect(internals.joinInFlight).toBe(false);
    // Nothing was granted, so there is nothing to give back.
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it('an internal rebuild still acquires (cheap holder re-acquire) without a user-action advance', async () => {
    answer({ status: 'rejected', reason: 'superseded' });
    const generation = getVoiceActionGeneration();

    await expect(
      voiceService.joinChannel('ch-1', 'channel', { internalRebuild: true })
    ).rejects.toBeInstanceOf(CaptureLeaseError);

    expect(mockAcquire).toHaveBeenCalledWith('voice-join');
    expect(getVoiceActionGeneration()).toBe(generation);
  });

  it('a channel switch keeps the lease through its leave-before-join', async () => {
    // The old call's leave runs AFTER the grant. Releasing there would free the lease the
    // new join was just granted, and its getUserMedia would then run without it.
    useVoiceStore.setState({ activeChannelId: 'ch-old', connectionState: 'connected' });
    answer({ status: 'granted' });

    await expect(voiceService.joinChannel('ch-1')).rejects.toThrow('connect stopped by test');

    const authorizeAt = calls.indexOf('authorize');
    expect(authorizeAt).toBeGreaterThan(0);
    expect(calls.slice(0, authorizeAt)).toEqual(['acquire:voice-join']);
  });

  it('a join that fails after the grant gives the lease back once its media is torn down', async () => {
    answer({ status: 'granted' });

    await expect(voiceService.joinChannel('ch-1')).rejects.toThrow('connect stopped by test');

    expect(useVoiceStore.getState().connectionState).toBe('error');
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(calls.at(-1)).toBe('release:voice-join');
  });

  it('a join failure whose cleanup throws keeps the lease (the tracks may still be live)', async () => {
    answer({ status: 'granted' });
    vi.spyOn(
      voiceService as unknown as { cleanup: () => Promise<void> },
      'cleanup'
    ).mockRejectedValueOnce(new Error('cleanup failed'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(voiceService.joinChannel('ch-1')).rejects.toThrow('connect stopped by test');

    expect(useVoiceStore.getState().connectionState).toBe('error');
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it('force stops local media when the cleanup of a failed join throws', async () => {
    answer({ status: 'granted' });
    const media = voiceService as unknown as Record<string, unknown> & {
      cleanup: () => Promise<void>;
      stopScreenAudioHost: () => void;
      teardownLiveSubscriptions: () => void;
    };
    const failure = new Error('connect failed');
    const stops = [vi.fn(), vi.fn(), vi.fn()];
    const disconnect = vi.fn();
    vi.spyOn(internals, 'connectAuthorizedJoinSession').mockImplementation(async () => {
      ['localMicStream', 'localCameraStream', 'localScreenStream'].forEach((field, i) => {
        media[field] = { getTracks: () => [{ stop: stops[i] }] };
      });
      media.socket = { connected: false, disconnect };
      throw failure;
    });
    const captureCounters = () => ({
      mic: media.micCaptureGeneration as number,
      audioReplace: media.liveAudioTrackReplaceSeq as number,
      video: media.videoReproduceGeneration as number,
    });
    let before!: ReturnType<typeof captureCounters>;
    vi.spyOn(media, 'cleanup').mockImplementationOnce(async () => {
      before = captureCounters();
      throw new Error('cleanup failed');
    });
    const stopScreenAudio = vi.spyOn(media, 'stopScreenAudioHost');
    const teardownSubscriptions = vi.spyOn(media, 'teardownLiveSubscriptions');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      await expect(voiceService.joinChannel('ch-1')).rejects.toBe(failure);

      for (const stop of stops) expect(stop).toHaveBeenCalled();
      expect(stopScreenAudio).toHaveBeenCalled();
      expect(teardownSubscriptions).toHaveBeenCalled();
      expect(disconnect).toHaveBeenCalled();
      expect(media.socket).toBeNull();
      // The forced stop invalidated every capture still in flight.
      const after = captureCounters();
      expect(after.mic).toBeGreaterThan(before.mic);
      expect(after.audioReplace).toBeGreaterThan(before.audioReplace);
      expect(after.video).toBeGreaterThan(before.video);
      expect(mockRelease).not.toHaveBeenCalled();
      expect(useVoiceStore.getState().connectionState).toBe('error');
    } finally {
      for (const field of ['localMicStream', 'localCameraStream', 'localScreenStream', 'socket']) {
        media[field] = null;
      }
    }
  });

  it('does not force stop when the cleanup of a failed join resolves', async () => {
    answer({ status: 'granted' });
    const forceStop = vi.spyOn(
      voiceService as unknown as { forceStopLocalMedia: () => void },
      'forceStopLocalMedia'
    );

    await expect(voiceService.joinChannel('ch-1')).rejects.toThrow('connect stopped by test');

    expect(forceStop).not.toHaveBeenCalled();
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });
});

describe('Leave during a pending join', () => {
  const ring = {
    kind: 'incoming-ringing',
    conversationId: 'dm-2',
    ringId: 'ring-2',
    caller: { userId: 'u2', username: 'bo', displayName: 'Bo', avatarUrl: undefined },
    expiresAt: Date.now() + 30_000,
    isGroup: false,
  } as const;

  /** Start a join that waits in its connect stage; the returned function fails that stage. */
  async function joinWaitingToConnect() {
    answer({ status: 'granted' });
    let fail!: (err: Error) => void;
    vi.spyOn(internals, 'connectAuthorizedJoinSession').mockImplementation(async () => {
      calls.push('connect');
      await new Promise((_, reject) => (fail = reject));
    });
    const joining = voiceService.joinChannel('ch-1');
    joining.catch(() => undefined);
    await vi.waitFor(() => expect(calls).toContain('connect'));
    return { joining, fail };
  }

  it('rejects as cancelled and keeps a ring that arrived after the leave', async () => {
    const { joining, fail } = await joinWaitingToConnect();
    await voiceService.leaveChannel();
    useVoiceStore.getState().setCallState(ring);

    fail(new Error('Socket connection timeout'));

    await expect(joining).rejects.toBeInstanceOf(VoiceJoinCancelledError);
    expect(useVoiceStore.getState().callState).toEqual(ring);
    expect(useVoiceStore.getState().connectionState).toBe('disconnected');
  });

  it('lets a join that overtook a held leave recover its own failure', async () => {
    const releaseClaim = vi.mocked(releaseVoiceJoinWhenCapturesSettle);
    useVoiceStore.setState({ activeChannelId: 'ch-old', connectionState: 'connected' });
    const gate = deferred();
    vi.spyOn(
      voiceService as unknown as { cleanup: () => Promise<void> },
      'cleanup'
    ).mockImplementationOnce(() => gate.promise);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const leaving = voiceService.leaveChannel();
    let join: Awaited<ReturnType<typeof joinWaitingToConnect>> | undefined;
    try {
      join = await joinWaitingToConnect();
      releaseClaim.mockClear();
      gate.resolve();
      await leaving;

      join.fail(new Error('Socket connection timeout'));

      await expect(join.joining).rejects.toThrow('Socket connection timeout');
      expect(useVoiceStore.getState().connectionState).toBe('error');
      expect(releaseClaim).toHaveBeenCalledTimes(1);
    } finally {
      gate.resolve();
      join?.fail(new Error('test over'));
      await join?.joining.catch(() => undefined);
      await leaving;
    }
  });

  it('resets a call that no leave ended, even with a ring showing', async () => {
    const { joining, fail } = await joinWaitingToConnect();
    let finishLeave!: () => void;
    // The leave stays in its cleanup, so the call is still in the store.
    vi.spyOn(
      voiceService as unknown as { cleanup: () => Promise<void> },
      'cleanup'
    ).mockImplementationOnce(() => new Promise((resolve) => (finishLeave = resolve)));
    const leaving = voiceService.leaveChannel();
    try {
      expect(useVoiceStore.getState().activeChannelId).toBe('ch-1');
      useVoiceStore.getState().setCallState(ring);
      const stopLoops = vi.spyOn(notificationSoundService, 'stopAllLoops');

      fail(new Error('Socket connection timeout'));

      await expect(joining).rejects.toBeInstanceOf(VoiceJoinCancelledError);
      const { activeChannelId, callState, connectionState } = useVoiceStore.getState();
      expect({ activeChannelId, callState, connectionState }).toEqual({
        activeChannelId: null,
        callState: { kind: 'idle' },
        connectionState: 'disconnected',
      });
      expect(stopLoops).toHaveBeenCalled();
    } finally {
      finishLeave();
      await leaving;
    }
  });

  it('shows no error when the join was already failing', async () => {
    const { joining, fail } = await joinWaitingToConnect();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let finishCleanup!: () => void;
    const cleanup = vi
      .spyOn(voiceService as unknown as { cleanup: () => Promise<void> }, 'cleanup')
      .mockImplementationOnce(() => new Promise((resolve) => (finishCleanup = resolve)));
    fail(new Error('Failed to join room'));
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalled());

    await voiceService.leaveChannel();
    finishCleanup();

    await expect(joining).rejects.toBeInstanceOf(VoiceJoinCancelledError);
    const { connectionState, joinError } = useVoiceStore.getState();
    expect({ connectionState, joinError }).toEqual({
      connectionState: 'disconnected',
      joinError: null,
    });
  });

  it('shows no error when the capture lease is refused after the leave', async () => {
    let refuse!: (result: Awaited<ReturnType<typeof acquire>>) => void;
    mockAcquire.mockImplementation(() => new Promise((resolve) => (refuse = resolve)));
    const joining = voiceService.joinChannel('ch-1');
    joining.catch(() => undefined);
    await vi.waitFor(() => expect(mockAcquire).toHaveBeenCalled());

    await voiceService.leaveChannel();
    refuse({ status: 'rejected', reason: 'superseded' });

    await expect(joining).rejects.toBeInstanceOf(VoiceJoinCancelledError);
    expect(useVoiceStore.getState().joinError).toBeNull();
  });

  it('leaves a revoked channel whose first join is reconnecting', async () => {
    const { joining, fail } = await joinWaitingToConnect();
    useVoiceStore.setState({ activeChannelId: 'ch-1', connectionState: 'reconnecting' });

    await voiceService.leaveRevokedChannel();
    fail(new Error('Socket connection timeout'));

    await expect(joining).rejects.toBeInstanceOf(VoiceJoinCancelledError);
    const { connectionState, activeChannelId } = useVoiceStore.getState();
    expect({ connectionState, activeChannelId }).toEqual({
      connectionState: 'disconnected',
      activeChannelId: null,
    });
  });
});

describe('Leave with a newer join waiting for the lease', () => {
  const releaseClaim = vi.mocked(releaseVoiceJoinWhenCapturesSettle);
  const parked: Array<() => Promise<void>> = [];

  beforeEach(() => {
    releaseClaim.mockClear();
  });

  // Runs even when an assertion threw, so no join stays in flight for a later test.
  afterEach(async () => {
    await Promise.all(parked.splice(0).map((letGo) => letGo()));
    voiceService.emergencyCleanup();
  });

  /** Start a plain leave, then a join that waits for the lease while the leave runs. */
  function leaveThenParkedJoin() {
    let answerLease!: (result: Awaited<ReturnType<typeof acquire>>) => void;
    let failLease!: (err: Error) => void;
    mockAcquire.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          answerLease = resolve;
          failLease = reject;
        })
    );
    const leaving = voiceService.leaveChannel();
    const joining = voiceService.joinChannel('ch-1');
    const settled = joining.then(
      () => undefined,
      () => undefined
    );
    parked.push(async () => {
      answerLease({ status: 'declined' });
      await settled;
    });
    return { leaving, joining, settled, answerLease, failLease };
  }

  it('releases the claim at once when no join is waiting', async () => {
    await voiceService.leaveChannel();

    expect(releaseClaim).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'is declined',
      (join: ReturnType<typeof leaveThenParkedJoin>) => join.answerLease({ status: 'declined' }),
    ],
    [
      'is refused',
      (join: ReturnType<typeof leaveThenParkedJoin>) => join.answerLease({ status: 'held' }),
    ],
    [
      'throws',
      (join: ReturnType<typeof leaveThenParkedJoin>) => join.failLease(new Error('ipc down')),
    ],
  ])('releases the claim once, only after the newer join %s', async (_name, end) => {
    const join = leaveThenParkedJoin();
    await join.leaving;
    expect(releaseClaim).not.toHaveBeenCalled();

    end(join);
    await join.settled;

    expect(releaseClaim).toHaveBeenCalledTimes(1);
  });

  it('runs what two plain leaves owe after the newer join is declined', async () => {
    useVoiceStore.setState({ activeChannelId: 'ch-old', connectionState: 'connected' });
    const failing = deferred();
    const succeeding = deferred();
    vi.spyOn(voiceService as unknown as { cleanup: () => Promise<void> }, 'cleanup')
      .mockImplementationOnce(() => failing.promise)
      .mockImplementationOnce(() => succeeding.promise);
    // Stubbed so the only claim release counted is the one the successful leave owes.
    const emergency = vi.spyOn(voiceService, 'emergencyCleanup').mockImplementation(() => {});
    const failure = new Error('cleanup failed');
    const failedLeave = expect(voiceService.leaveChannel()).rejects.toBe(failure);
    const goodLeave = voiceService.leaveChannel();
    let answerLease!: (result: Awaited<ReturnType<typeof acquire>>) => void;
    mockAcquire.mockImplementationOnce(() => new Promise((resolve) => (answerLease = resolve)));
    const joining = voiceService.joinChannel('ch-1');
    const settled = joining.catch(() => undefined);
    try {
      failing.reject(failure);
      await failedLeave;
      succeeding.resolve();
      await goodLeave;
      expect(emergency).not.toHaveBeenCalled();
      expect(releaseClaim).not.toHaveBeenCalled();

      answerLease({ status: 'declined' });
      await joining;

      expect(emergency).toHaveBeenCalledTimes(1);
      expect(releaseClaim).toHaveBeenCalledTimes(1);
    } finally {
      failing.reject(failure);
      succeeding.resolve();
      answerLease({ status: 'declined' });
      await settled;
      emergency.mockRestore();
    }
  });

  it('never releases the claim when the newer join is granted', async () => {
    vi.spyOn(internals, 'connectAuthorizedJoinSession').mockResolvedValue(undefined);
    const join = leaveThenParkedJoin();
    await join.leaving;
    expect(releaseClaim).not.toHaveBeenCalled();

    join.answerLease({ status: 'granted' });
    await join.joining;

    expect(useVoiceStore.getState().connectionState).toBe('connected');
    expect(releaseClaim).not.toHaveBeenCalled();
  });
});

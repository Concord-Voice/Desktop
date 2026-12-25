/**
 * Regression tests for single validated consumer identity binding and
 * sender-only exponential recovery backoff in VoiceService.
 */
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { resetAllStores } from '../../helpers/store-helpers';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';

const mockInvalidateChannelKey = vi.fn();
const mockBuildDecryptCreationAttach = vi.fn(() => vi.fn());

vi.mock('mediasoup-client', () => ({
  Device: class {
    load = vi.fn();
    rtpCapabilities = { codecs: [] };
    loaded = true;
  },
  types: {},
}));

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({
    connected: true,
    emit: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    disconnect: vi.fn(),
    io: { on: vi.fn() },
  })),
}));

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    getChannelKey: vi.fn().mockResolvedValue(null),
    getChannelKeyMaterial: vi.fn().mockResolvedValue({ channelKey: null, keyVersion: 0 }),
    invalidateChannelKey: (...args: unknown[]) => mockInvalidateChannelKey(...args),
    getChannelKeyVersion: vi.fn().mockReturnValue(0),
    getChannelKeyByVersion: vi.fn().mockResolvedValue(null),
    onKeyRotation: vi.fn().mockReturnValue(() => {}),
  },
}));

vi.mock('@/renderer/services/e2ee/mediaEncryption', () => ({
  MEDIA_E2EE_FRAME_CRYPTO_VERSION: 6,
  MediaEncryption: class {
    init = vi.fn().mockResolvedValue(undefined);
    destroy = vi.fn();
    removeDecryptKeysForUser = vi.fn();
  },
  deriveFrameKey: vi.fn().mockResolvedValue({}),
  ratchetKey: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/renderer/stores/voice/osPermissionStore', () => ({
  useOsPermissionStore: {
    getState: vi.fn().mockReturnValue({
      checkOne: vi.fn().mockResolvedValue('granted'),
      openSettings: vi.fn(),
    }),
    subscribe: vi.fn().mockReturnValue(() => {}),
  },
  ensureOsPermission: vi.fn().mockResolvedValue('granted'),
}));

vi.mock('@/renderer/services/e2ee/voiceTransformBypass', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    buildDecryptCreationAttach: (...args: unknown[]) => mockBuildDecryptCreationAttach(...args),
  };
});

Object.defineProperty(globalThis, 'RTCRtpScriptTransform', {
  value: class MockRTCRtpScriptTransform {},
  writable: true,
  configurable: true,
});

class MockMediaStream {
  tracks: unknown[];
  constructor(tracks?: unknown[]) {
    this.tracks = tracks ?? [];
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return [];
  }
  addTrack(track: unknown) {
    this.tracks.push(track);
  }
}

Object.defineProperty(globalThis, 'MediaStream', {
  value: MockMediaStream,
  writable: true,
  configurable: true,
});

import { voiceService } from '@/renderer/services/voice/voiceService';

const PEER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const PEER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';

function fakeConsumer(id = 'cons-1') {
  return {
    id,
    kind: 'audio',
    closed: false,
    paused: false,
    track: { kind: 'audio', readyState: 'live', enabled: true },
    on: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    close: vi.fn(function closeConsumer(this: { closed: boolean }) {
      this.closed = true;
    }),
  };
}

describe('voiceService E2EE attribution binding and recovery backoff', () => {
  beforeEach(() => {
    resetAllStores();
    vi.restoreAllMocks();
    mockInvalidateChannelKey.mockClear();
    mockBuildDecryptCreationAttach.mockClear();
    useUserStore.setState({ user: { id: 'self-user' } } as never);
    const svc = voiceService as unknown as {
      consumers: Map<string, unknown>;
      consumerMeta: Map<string, unknown>;
      e2eeWorker: unknown;
      recoveryBackoff: { clear: () => void; finish: (id: string) => void };
    };
    svc.consumers.clear();
    svc.consumerMeta.clear();
    svc.e2eeWorker = { postMessage: vi.fn() };
    svc.recoveryBackoff.clear();
  });

  it('rejects consumeProducerImpl before recvTransport.consume on mismatched producerUserId', async () => {
    const svc = voiceService as unknown as {
      device: object;
      videoReproduceGeneration: number;
      requestConsume: () => Promise<unknown>;
      getRecvTransport: () => { consume: ReturnType<typeof vi.fn> };
      consumeProducerImpl: (
        producerId: string,
        senderUserId: string | undefined,
        kind: 'audio',
        gen: number,
        socket: { emit: ReturnType<typeof vi.fn> },
        token: { cancelled: boolean }
      ) => Promise<void>;
    };
    svc.device = {};
    const consumeSpy = vi.fn();
    const socket = { emit: vi.fn() };
    vi.spyOn(svc, 'requestConsume').mockResolvedValue({
      id: 'cons-mismatch',
      producerId: 'prod-1',
      kind: 'audio',
      source: 'mic',
      producerUserId: PEER_B,
      rtpParameters: { codecs: [] },
    });
    vi.spyOn(svc, 'getRecvTransport').mockReturnValue({ consume: consumeSpy });

    await svc.consumeProducerImpl('prod-1', PEER_A, 'audio', svc.videoReproduceGeneration, socket, {
      cancelled: false,
    });

    expect(consumeSpy).not.toHaveBeenCalled();
    expect(socket.emit).toHaveBeenCalledWith('close-consumer', { consumerId: 'cons-mismatch' });
    expect(useVoiceStore.getState().participants[PEER_A]).toBeUndefined();
    expect(useVoiceStore.getState().participants[PEER_B]).toBeUndefined();
  });

  it('rejects consumeProducerImpl when result.producerUserId is empty', async () => {
    const svc = voiceService as unknown as {
      device: object;
      videoReproduceGeneration: number;
      requestConsume: () => Promise<unknown>;
      getRecvTransport: () => { consume: ReturnType<typeof vi.fn> };
      consumeProducerImpl: (
        producerId: string,
        senderUserId: string | undefined,
        kind: 'audio',
        gen: number,
        socket: { emit: ReturnType<typeof vi.fn> },
        token: { cancelled: boolean }
      ) => Promise<void>;
    };
    svc.device = {};
    const consumeSpy = vi.fn();
    const socket = { emit: vi.fn() };
    vi.spyOn(svc, 'requestConsume').mockResolvedValue({
      id: 'cons-empty',
      producerId: 'prod-1',
      kind: 'audio',
      source: 'mic',
      producerUserId: '',
      rtpParameters: { codecs: [] },
    });
    vi.spyOn(svc, 'getRecvTransport').mockReturnValue({ consume: consumeSpy });

    await svc.consumeProducerImpl('prod-1', PEER_A, 'audio', svc.videoReproduceGeneration, socket, {
      cancelled: false,
    });

    expect(consumeSpy).not.toHaveBeenCalled();
    expect(socket.emit).toHaveBeenCalledWith('close-consumer', { consumerId: 'cons-empty' });
  });

  it('returns empty option from creationAttachConsumeOption on identity mismatch', () => {
    const svc = voiceService as unknown as {
      creationAttachConsumeOption: (
        result: { id: string; producerUserId: string; rtpParameters: { codecs: [] } },
        senderUserId?: string
      ) => { onRtpReceiver?: unknown };
    };

    const mismatch = svc.creationAttachConsumeOption(
      { id: 'c-1', producerUserId: PEER_B, rtpParameters: { codecs: [] } },
      PEER_A
    );
    expect(mismatch.onRtpReceiver).toBeUndefined();
    const blankProducer = svc.creationAttachConsumeOption(
      { id: 'c-blank', producerUserId: '   ', rtpParameters: { codecs: [] } },
      undefined
    );
    expect(blankProducer.onRtpReceiver).toBeUndefined();
    const emptySender = svc.creationAttachConsumeOption(
      { id: 'c-empty-sender', producerUserId: PEER_B, rtpParameters: { codecs: [] } },
      ''
    );
    expect(emptySender.onRtpReceiver).toBeUndefined();
    expect(mockBuildDecryptCreationAttach).not.toHaveBeenCalled();

    const matched = svc.creationAttachConsumeOption(
      { id: 'c-2', producerUserId: PEER_B, rtpParameters: { codecs: [] } },
      PEER_B
    );
    expect(typeof matched.onRtpReceiver).toBe('function');
    expect(mockBuildDecryptCreationAttach).toHaveBeenCalledWith(
      expect.anything(),
      PEER_B,
      undefined,
      'c-2'
    );
  });

  it('closes consumer in finishConsumerSetup on identity mismatch without attaching stream', async () => {
    const svc = voiceService as unknown as {
      consumers: Map<string, unknown>;
      videoReproduceGeneration: number;
      ensureE2EEForConsumer: (consumer: unknown, userId: string) => Promise<void>;
      emitAsync: () => Promise<void>;
      finishConsumerSetup: (
        consumer: ReturnType<typeof fakeConsumer>,
        result: Record<string, unknown>,
        senderUserId: string | undefined,
        gen: number,
        socket: { emit: ReturnType<typeof vi.fn> },
        token: { cancelled: boolean }
      ) => Promise<void>;
    };
    const consumer = fakeConsumer('cons-finish-mismatch');
    svc.consumers.set(consumer.id, consumer);
    const e2eeSpy = vi.spyOn(svc, 'ensureE2EEForConsumer').mockResolvedValue(undefined);
    const socket = { emit: vi.fn() };

    await svc.finishConsumerSetup(
      consumer,
      {
        id: consumer.id,
        producerId: 'prod-1',
        kind: 'audio',
        source: 'mic',
        producerUserId: PEER_B,
        rtpParameters: { codecs: [] },
      },
      PEER_A,
      svc.videoReproduceGeneration,
      socket,
      { cancelled: false }
    );

    expect(e2eeSpy).not.toHaveBeenCalled();
    expect(consumer.close).toHaveBeenCalledOnce();
    expect(socket.emit).toHaveBeenCalledWith('close-consumer', { consumerId: consumer.id });
    expect(useVoiceStore.getState().participants[PEER_A]).toBeUndefined();
    expect(useVoiceStore.getState().participants[PEER_B]).toBeUndefined();
  });

  it('uses the validated producerUserId for both decrypt and store routing on happy path', async () => {
    const svc = voiceService as unknown as {
      consumers: Map<string, unknown>;
      videoReproduceGeneration: number;
      ensureE2EEForConsumer: (consumer: unknown, userId: string) => Promise<void>;
      emitAsync: () => Promise<void>;
      finishConsumerSetup: (
        consumer: ReturnType<typeof fakeConsumer>,
        result: Record<string, unknown>,
        senderUserId: string | undefined,
        gen: number,
        socket: { emit: ReturnType<typeof vi.fn> },
        token: { cancelled: boolean }
      ) => Promise<void>;
    };
    const consumer = fakeConsumer('cons-ok');
    svc.consumers.set(consumer.id, consumer);
    const e2eeSpy = vi.spyOn(svc, 'ensureE2EEForConsumer').mockResolvedValue(undefined);
    vi.spyOn(svc, 'emitAsync').mockResolvedValue(undefined);

    await svc.finishConsumerSetup(
      consumer,
      {
        id: consumer.id,
        producerId: 'prod-1',
        kind: 'audio',
        source: 'mic',
        producerUserId: PEER_B,
        rtpParameters: { codecs: [] },
      },
      undefined,
      svc.videoReproduceGeneration,
      { emit: vi.fn() },
      { cancelled: false }
    );

    expect(e2eeSpy).toHaveBeenCalledWith(consumer, PEER_B);
    expect(useVoiceStore.getState().participants[PEER_B]?.audioStream).toBeTruthy();
  });

  it('handles worker requestRecovery with sender-only re-derive and backoff, never invalidateChannelKey', async () => {
    const svc = voiceService as unknown as {
      addDecryptKeyForUser: (channelId: string, userId: string) => Promise<boolean>;
      handleWorkerMessage: (msg: unknown) => void;
    };
    useVoiceStore.getState().setActiveChannel('voice-ch', 'General', 'srv-1');
    useVoiceStore.getState().addParticipant({
      userId: PEER_A,
      username: 'alice',
      isMuted: false,
      isDeafened: false,
      serverMuted: false,
      serverDeafened: false,
      isVideoOn: false,
      isScreenSharing: false,
      isSpeaking: false,
      connectionState: 'connected',
    });
    const addKeySpy = vi.spyOn(svc, 'addDecryptKeyForUser').mockResolvedValue(true);

    svc.handleWorkerMessage({ type: 'requestRecovery', senderUserId: PEER_A });
    svc.handleWorkerMessage({ type: 'requestRecovery', senderUserId: PEER_A });
    await Promise.resolve();

    expect(mockInvalidateChannelKey).not.toHaveBeenCalled();
    expect(addKeySpy).toHaveBeenCalledTimes(1);
    expect(addKeySpy).toHaveBeenCalledWith('voice-ch', PEER_A);
  });
});

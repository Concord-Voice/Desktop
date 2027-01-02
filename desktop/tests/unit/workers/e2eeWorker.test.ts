import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { selectCryptoScheme } from '@/renderer/workers/e2eeProtocol';
import type { DecryptRecoveryBackoff } from '@/renderer/services/e2ee/decryptRecoveryBackoff';

const {
  mockDecryptFrame,
  mockEncryptFrame,
  mockInitFromKey,
  mockAddDecryptKeyDirectV3,
  mockRemoveDecryptKeysForUser,
  mockRotateKeys,
  mockCatchUpToEpoch,
  mockDestroy,
} = vi.hoisted(() => ({
  mockDecryptFrame: vi.fn(),
  mockEncryptFrame: vi.fn(),
  mockInitFromKey: vi.fn(),
  mockAddDecryptKeyDirectV3: vi.fn(),
  mockRemoveDecryptKeysForUser: vi.fn(),
  mockRotateKeys: vi.fn(),
  mockCatchUpToEpoch: vi.fn(),
  mockDestroy: vi.fn(),
}));

vi.mock('@/renderer/services/e2ee/wasmMediaEncryption', () => ({
  WasmMediaEncryption: class {
    private keyVersion = 0;
    private keyId = 0;
    initFromKey = vi.fn(async (key: CryptoKey, keyId: number, keyVersion: number) => {
      this.keyId = keyId;
      this.keyVersion = keyVersion;
      await mockInitFromKey(key, keyId, keyVersion);
    });
    getKeyVersion = vi.fn(() => this.keyVersion);
    getCurrentKeyId = vi.fn(() => this.keyId);
    addDecryptKeyDirectV3 = mockAddDecryptKeyDirectV3;
    removeDecryptKeysForUser = mockRemoveDecryptKeysForUser;
    rotateKeys = mockRotateKeys;
    catchUpToEpoch = mockCatchUpToEpoch;
    encryptFrame = mockEncryptFrame;
    decryptFrame = mockDecryptFrame;
    destroy = mockDestroy;
  },
}));

describe('e2eeWorker codec dispatch', () => {
  it('selects known codec schemes and refuses absent or unknown codecs', () => {
    expect(selectCryptoScheme('h264')).toBe('nal-aware');
    expect(selectCryptoScheme('av1')).toBe('per-obu');
    expect(selectCryptoScheme('vp8')).toBe('whole-frame');
    expect(selectCryptoScheme('vp9')).toBe('whole-frame');
    expect(selectCryptoScheme('opus')).toBe('whole-frame');
    expect(selectCryptoScheme(undefined)).toBeUndefined();
    expect(selectCryptoScheme('h265' as never)).toBeUndefined();
  });
});

describe('e2eeWorker keyframe recovery', () => {
  let postMessage: ReturnType<typeof vi.fn>;
  let rtctransformListener: ((event: { transformer: unknown }) => void) | undefined;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mockInitFromKey.mockResolvedValue(undefined);
    mockAddDecryptKeyDirectV3.mockResolvedValue(undefined);
    mockRemoveDecryptKeysForUser.mockResolvedValue(undefined);
    mockRotateKeys.mockResolvedValue(1);
    mockCatchUpToEpoch.mockResolvedValue(5);
    mockEncryptFrame.mockResolvedValue(undefined);
    mockDecryptFrame.mockResolvedValue(undefined);
    postMessage = vi.fn();
    rtctransformListener = undefined;
    vi.stubGlobal('self', {
      postMessage,
      onmessage: null,
      addEventListener: vi.fn((event: string, listener: EventListener) => {
        if (event === 'rtctransform') {
          rtctransformListener = listener as unknown as (event: { transformer: unknown }) => void;
        }
      }),
    });
    await import('@/renderer/workers/e2eeWorker');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('binds init key, keyId, and keyVersion atomically and handles decrypt key messages', async () => {
    const onmessage = (
      self as unknown as { onmessage: ((event: { data: unknown }) => void) | null }
    ).onmessage;
    expect(onmessage).toBeTypeOf('function');
    if (!onmessage) throw new Error('worker message handler missing');
    const key = {} as CryptoKey;
    onmessage({ data: { type: 'init', encryptKey: key, currentKeyId: 3, keyVersion: 7 } });
    await vi.waitFor(() => expect(mockInitFromKey).toHaveBeenCalledWith(key, 3, 7));

    onmessage({
      data: { type: 'addDecryptKey', senderUserId: 'sender', keyVersion: 7, keyId: 3, key },
    });
    await vi.waitFor(() =>
      expect(mockAddDecryptKeyDirectV3).toHaveBeenCalledWith('sender', 7, 3, key)
    );

    onmessage({ data: { type: 'removeDecryptKeys', userId: 'sender' } });
    await vi.waitFor(() => expect(mockRemoveDecryptKeysForUser).toHaveBeenCalledWith('sender'));

    onmessage({ data: { type: 'rotateKeys' } });
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({ type: 'rotationComplete', newKeyId: 1 })
    );

    onmessage({ data: { type: 'catchUpToEpoch', targetEpoch: 5 } });
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({ type: 'rotationComplete', newKeyId: 5 })
    );

    onmessage({ data: { type: 'destroy' } });
    expect(mockDestroy).toHaveBeenCalledTimes(1);
  });

  it('logs async init and key management errors without throwing', async () => {
    const onmessage = (
      self as unknown as { onmessage: ((event: { data: unknown }) => void) | null }
    ).onmessage;
    if (!onmessage) throw new Error('worker message handler missing');
    mockInitFromKey.mockRejectedValueOnce(new Error('wasm init boom'));
    mockAddDecryptKeyDirectV3.mockRejectedValueOnce(new Error('add key boom'));
    mockRemoveDecryptKeysForUser.mockRejectedValueOnce(new Error('revoke boom'));

    const key = {} as CryptoKey;
    onmessage({ data: { type: 'init', encryptKey: key, currentKeyId: 0, keyVersion: 1 } });
    onmessage({
      data: { type: 'addDecryptKey', senderUserId: 's1', keyVersion: 1, keyId: 0, key },
    });
    onmessage({ data: { type: 'removeDecryptKeys', userId: 's1' } });

    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'log',
          level: 'error',
          message: 'E2EE Worker: init failed',
        })
      );
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'log',
          level: 'error',
          message: 'E2EE Worker: addDecryptKey failed',
        })
      );
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'log',
          level: 'error',
          message: 'E2EE Worker: removeDecryptKeys failed',
        })
      );
    });
  });

  it('passes h264 to the WASM encrypt implementation', async () => {
    const frame = { type: 'key', data: new ArrayBuffer(8) } as RTCEncodedVideoFrame;
    const written: unknown[] = [];
    const readable = new ReadableStream<RTCEncodedVideoFrame>({
      start(controller) {
        controller.enqueue(frame);
        controller.close();
      },
    });
    const writable = new WritableStream<RTCEncodedVideoFrame>({
      write(chunk) {
        written.push(chunk);
      },
    });

    expect(rtctransformListener).toBeTypeOf('function');
    rtctransformListener!({
      transformer: {
        options: { role: 'encrypt', codecFamily: 'h264' },
        readable,
        writable,
      },
    });

    await vi.waitFor(() => expect(mockEncryptFrame).toHaveBeenCalledWith(frame, 'h264'));
    await vi.waitFor(() => expect(written).toEqual([frame]));
  });

  it('passes h264 to the WASM decrypt implementation', async () => {
    const frame = { type: 'key', data: new ArrayBuffer(8) } as RTCEncodedVideoFrame;
    const written: unknown[] = [];
    const readable = new ReadableStream<RTCEncodedVideoFrame>({
      start(controller) {
        controller.enqueue(frame);
        controller.close();
      },
    });
    const writable = new WritableStream<RTCEncodedVideoFrame>({
      write(chunk) {
        written.push(chunk);
      },
    });

    expect(rtctransformListener).toBeTypeOf('function');
    rtctransformListener!({
      transformer: {
        options: { role: 'decrypt', senderUserId: 'sender-1', codecFamily: 'h264' },
        readable,
        writable,
      },
    });

    await vi.waitFor(() =>
      expect(mockDecryptFrame).toHaveBeenCalledWith(frame, 'sender-1', 'h264')
    );
    await vi.waitFor(() => expect(written).toEqual([frame]));
  });

  it('posts requestKeyframe when video decrypt recovers after dropped frames', async () => {
    const dropped = { type: 'key', data: new ArrayBuffer(8) } as RTCEncodedVideoFrame;
    const recovered = { type: 'delta', data: new ArrayBuffer(8) } as RTCEncodedVideoFrame;
    const written: unknown[] = [];

    mockDecryptFrame
      .mockRejectedValueOnce(new DOMException('', 'OperationError'))
      .mockResolvedValueOnce(undefined);

    const readable = new ReadableStream<RTCEncodedVideoFrame>({
      start(controller) {
        controller.enqueue(dropped);
        controller.enqueue(recovered);
        controller.close();
      },
    });
    const writable = new WritableStream<RTCEncodedVideoFrame>({
      write(chunk) {
        written.push(chunk);
      },
    });

    expect(rtctransformListener).toBeTypeOf('function');
    rtctransformListener!({
      transformer: {
        options: { role: 'decrypt', senderUserId: 'sender-1' },
        readable,
        writable,
      },
    });

    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith({
        type: 'requestKeyframe',
        senderUserId: 'sender-1',
      });
    });
    expect(written).toEqual([recovered]);
  });
});

describe('e2eeWorker key-miss observability', () => {
  let postMessage: ReturnType<typeof vi.fn>;
  let rtctransformListener: ((event: { transformer: unknown }) => void) | undefined;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mockEncryptFrame.mockResolvedValue(undefined);
    postMessage = vi.fn();
    rtctransformListener = undefined;
    vi.stubGlobal('self', {
      postMessage,
      onmessage: null,
      addEventListener: vi.fn((event: string, listener: EventListener) => {
        if (event === 'rtctransform') {
          rtctransformListener = listener as unknown as (event: { transformer: unknown }) => void;
        }
      }),
    });
    await import('@/renderer/workers/e2eeWorker');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('logs a warning naming the wanted (keyVersion, keyId) on a key miss', async () => {
    const miss = Object.assign(new Error('E2EE: no decrypt key for sender=sender-1 v=1 keyId=7'), {
      name: 'FrameKeyMissError',
      senderUserId: 'sender-1',
      keyVersion: 1,
      keyId: 7,
    });
    mockDecryptFrame.mockRejectedValue(miss);

    const frame = { type: 'key', data: new ArrayBuffer(64) } as RTCEncodedVideoFrame;
    const written: unknown[] = [];
    const readable = new ReadableStream<RTCEncodedVideoFrame>({
      start(controller) {
        controller.enqueue(frame);
        controller.close();
      },
    });
    const writable = new WritableStream<RTCEncodedVideoFrame>({
      write(chunk) {
        written.push(chunk);
      },
    });

    expect(rtctransformListener).toBeTypeOf('function');
    rtctransformListener!({
      transformer: {
        options: { role: 'decrypt', senderUserId: 'sender-1' },
        readable,
        writable,
      },
    });

    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'log',
          level: 'warn',
          message: expect.stringContaining('no key for sender-1'),
          data: expect.objectContaining({ wantKeyVersion: 1, wantKeyId: 7 }),
        })
      );
    });

    expect(written).toEqual([]);
  });
});

describe('e2eeWorker decrypt entered-frame counter (bypass probe)', () => {
  let postMessage: ReturnType<typeof vi.fn>;
  let rtctransformListener: ((event: { transformer: unknown }) => void) | undefined;
  let workerOnMessage: ((event: { data: unknown }) => void) | null;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    postMessage = vi.fn();
    rtctransformListener = undefined;
    const stub = {
      postMessage,
      onmessage: null as ((event: { data: unknown }) => void) | null,
      addEventListener: vi.fn((event: string, listener: EventListener) => {
        if (event === 'rtctransform') {
          rtctransformListener = listener as unknown as (event: { transformer: unknown }) => void;
        }
      }),
    };
    vi.stubGlobal('self', stub);
    await import('@/renderer/workers/e2eeWorker');
    workerOnMessage = stub.onmessage;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('counts entries per probeId and answers queryDecryptStats', async () => {
    const miss = Object.assign(new Error('no key'), {
      name: 'FrameKeyMissError',
      senderUserId: 'sender-1',
      keyVersion: 1,
      keyId: 3,
    });
    mockDecryptFrame.mockRejectedValue(miss);

    const frames = [
      { type: 'key', data: new ArrayBuffer(64) },
      { type: 'delta', data: new ArrayBuffer(64) },
    ] as RTCEncodedVideoFrame[];
    const readable = new ReadableStream<RTCEncodedVideoFrame>({
      start(controller) {
        for (const f of frames) controller.enqueue(f);
        controller.close();
      },
    });
    const writable = new WritableStream<RTCEncodedVideoFrame>({ write() {} });

    expect(rtctransformListener).toBeTypeOf('function');
    rtctransformListener!({
      transformer: {
        options: { role: 'decrypt', senderUserId: 'sender-1', probeId: 'consumer-42' },
        readable,
        writable,
      },
    });

    const { decryptEnteredCounts } = await import('@/renderer/workers/e2eeWorker');
    await vi.waitFor(() => {
      expect(decryptEnteredCounts.get('consumer-42')).toBe(2);
    });

    expect(workerOnMessage).toBeTypeOf('function');
    workerOnMessage!({ data: { type: 'queryDecryptStats', probeId: 'consumer-42' } });
    expect(postMessage).toHaveBeenCalledWith({
      type: 'decryptStats',
      probeId: 'consumer-42',
      entered: 2,
    });

    workerOnMessage!({ data: { type: 'queryDecryptStats', probeId: 'nope' } });
    expect(postMessage).toHaveBeenCalledWith({ type: 'decryptStats', probeId: 'nope', entered: 0 });
  });

  it('caps the counter map and evicts the oldest id', async () => {
    const { decryptEnteredCounts, recordDecryptEntry } =
      await import('@/renderer/workers/e2eeWorker');
    decryptEnteredCounts.clear();
    for (let i = 0; i < 300; i++) recordDecryptEntry(`c${i}`);
    expect(decryptEnteredCounts.size).toBeLessThanOrEqual(256);
    expect(decryptEnteredCounts.has('c0')).toBe(false);
    expect(decryptEnteredCounts.has('c299')).toBe(true);
  });
});

describe('e2eeWorker requestFrameKey retry policy (#1885)', () => {
  let postMessage: ReturnType<typeof vi.fn>;
  let requestFrameKeyOnce: (s: string, v: number, k: number) => void;
  let frameKeyRequests: Map<string, { lastAttempt: number; attempts: number }>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(0);
    postMessage = vi.fn();
    vi.stubGlobal('self', {
      postMessage,
      onmessage: null,
      addEventListener: vi.fn(),
    });
    const mod = await import('@/renderer/workers/e2eeWorker');
    requestFrameKeyOnce = mod.requestFrameKeyOnce;
    frameKeyRequests = mod.frameKeyRequests;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const countRequests = () =>
    postMessage.mock.calls.filter((c) => (c[0] as { type?: string }).type === 'requestFrameKey')
      .length;

  it('retries in a bounded burst then pauses (never loops forever)', () => {
    for (let i = 0; i < 20; i++) {
      requestFrameKeyOnce('sender-1', 3, 0);
      vi.setSystemTime((i + 1) * 400);
    }
    expect(countRequests()).toBe(8);
  });

  it('resumes after the idle-reset window so a slow-published key recovers (Gitar #3)', () => {
    for (let i = 0; i < 10; i++) {
      requestFrameKeyOnce('sender-1', 3, 0);
      vi.setSystemTime((i + 1) * 400);
    }
    expect(countRequests()).toBe(8);

    vi.setSystemTime(10 * 400 + 16_000);
    requestFrameKeyOnce('sender-1', 3, 0);
    expect(countRequests()).toBe(9);
  });

  it('suppresses repeated misses inside the backoff window (no request spam)', () => {
    requestFrameKeyOnce('sender-1', 3, 0);
    vi.setSystemTime(100);
    requestFrameKeyOnce('sender-1', 3, 0);
    requestFrameKeyOnce('sender-1', 3, 0);
    expect(countRequests()).toBe(1);
  });

  it('limits a churn of attacker-chosen key ids by authenticated sender, not key id', () => {
    for (let i = 0; i < 30; i++) {
      requestFrameKeyOnce('sender-1', i, i);
      vi.setSystemTime((i + 1) * 400);
    }
    expect(countRequests()).toBeLessThanOrEqual(8);
  });

  it('caps aggregate key requests across many authenticated senders', () => {
    for (let i = 0; i < 100; i++) {
      requestFrameKeyOnce(`sender-${i}`, 1, 1);
      vi.setSystemTime(i + 1);
    }
    expect(countRequests()).toBeLessThanOrEqual(64);
  });

  it('caps the tracking map against a sender churning unique keys (DoS bound)', () => {
    for (let i = 0; i < 512; i++) {
      frameKeyRequests.set(`stale:${i}:0`, { lastAttempt: -400, attempts: 1 });
    }
    requestFrameKeyOnce('sender-1', 99, 0);
    expect(frameKeyRequests.size).toBe(512);
    expect(frameKeyRequests.has('stale:0:0')).toBe(false);
    expect(frameKeyRequests.has('sender-1:99:0')).toBe(true);
  });

  it('LRU eviction keeps an actively-touched key while churn evicts stale ones (Gitar #1885)', () => {
    const keepAlive = 'sender-1:9999:0';
    frameKeyRequests.set(keepAlive, { lastAttempt: -400, attempts: 1 });
    for (let i = 0; i < 510; i++) {
      frameKeyRequests.set(`stale:${i}:0`, { lastAttempt: -400, attempts: 1 });
    }
    requestFrameKeyOnce('sender-1', 9999, 0);
    requestFrameKeyOnce('sender-2', 1, 0);
    requestFrameKeyOnce('sender-3', 1, 0);
    expect(frameKeyRequests.has(keepAlive)).toBe(true);
    expect(frameKeyRequests.has('stale:0:0')).toBe(false);
    expect(frameKeyRequests.size).toBe(512);
  });
});

describe('e2eeWorker — exponential recovery backoff', () => {
  const postMessage = vi.fn();
  let rtcListener: ((ev: unknown) => void) | undefined;
  let recoveryBackoff: DecryptRecoveryBackoff;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    postMessage.mockReset();
    mockDecryptFrame.mockReset();
    rtcListener = undefined;
    vi.resetModules();
    vi.stubGlobal('self', {
      postMessage,
      onmessage: null,
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        if (ev === 'rtctransform') rtcListener = fn;
      },
    });
    const mod = await import('@/renderer/workers/e2eeWorker');
    recoveryBackoff = mod.recoveryBackoff;
    recoveryBackoff.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('throttles alternating 1 good + 50 bad frames via exponential backoff', async () => {
    let call = 0;
    mockDecryptFrame.mockImplementation(async () => {
      call++;
      if (call % 51 === 1) return;
      throw new Error('bad tag');
    });

    const frames: Array<{ data: ArrayBuffer }> = [];
    for (let cycle = 0; cycle < 6; cycle++) {
      for (let i = 0; i < 51; i++) frames.push({ data: new ArrayBuffer(32) });
    }
    let controllerRef: ReadableStreamDefaultController<{ data: ArrayBuffer }> | undefined;
    const readable = new ReadableStream<{ data: ArrayBuffer }>({
      start(controller) {
        controllerRef = controller;
      },
    });
    const writable = new WritableStream<{ data: ArrayBuffer }>();

    rtcListener?.({
      transformer: {
        readable,
        writable,
        options: { role: 'decrypt', senderUserId: 'peer-1', codecFamily: 'opus' },
      },
    });

    for (let cycle = 0; cycle < 6; cycle++) {
      for (let i = 0; i < 51; i++) {
        controllerRef?.enqueue(frames[cycle * 51 + i]);
      }
      await vi.advanceTimersByTimeAsync(5_001);
    }

    const recoveries = postMessage.mock.calls.filter(
      (c) => (c[0] as { type?: string }).type === 'requestRecovery'
    ).length;
    expect(recoveries).toBeLessThanOrEqual(3);
  });
});

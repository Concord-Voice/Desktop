import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  microphoneCaptureConstraint,
  waitForExactMicrophoneToAppear,
} from '@/renderer/services/voice/microphoneCapture';

function device(kind: MediaDeviceKind, deviceId: string): MediaDeviceInfo {
  return {
    kind,
    deviceId,
    groupId: 'grp',
    label: deviceId,
    toJSON: () => ({}),
  };
}

describe('microphoneCaptureConstraint', () => {
  it('returns allowlisted W3C constraint tokens', () => {
    expect(
      microphoneCaptureConstraint({ name: 'OverconstrainedError', constraint: 'deviceId' })
    ).toBe('deviceId');
    expect(microphoneCaptureConstraint({ constraint: 'sampleRate' })).toBe('sampleRate');
    expect(microphoneCaptureConstraint({ constraint: 'channelCount' })).toBe('channelCount');
    expect(microphoneCaptureConstraint({ constraint: 'echoCancellation' })).toBe(
      'echoCancellation'
    );
    expect(microphoneCaptureConstraint({ constraint: 'noiseSuppression' })).toBe(
      'noiseSuppression'
    );
    expect(microphoneCaptureConstraint({ constraint: 'autoGainControl' })).toBe('autoGainControl');
  });

  it('rejects unknown, raw, or non-string constraint values', () => {
    expect(microphoneCaptureConstraint({ constraint: 'secret-device-id-123' })).toBeUndefined();
    expect(microphoneCaptureConstraint({ constraint: '' })).toBeUndefined();
    expect(microphoneCaptureConstraint({ constraint: 42 })).toBeUndefined();
    expect(microphoneCaptureConstraint(null)).toBeUndefined();
    expect(microphoneCaptureConstraint(new Error('raw message'))).toBeUndefined();
  });
});

describe('waitForExactMicrophoneToAppear', () => {
  const originalMediaDevices = navigator.mediaDevices;
  let listeners: Set<EventListener>;
  let enumerateDevices: ReturnType<typeof vi.fn>;
  let addEventListener: ReturnType<typeof vi.fn>;
  let removeEventListener: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    listeners = new Set();
    enumerateDevices = vi.fn().mockResolvedValue([]);
    addEventListener = vi.fn((event: string, listener: EventListener) => {
      if (event === 'devicechange') listeners.add(listener);
    });
    removeEventListener = vi.fn((event: string, listener: EventListener) => {
      if (event === 'devicechange') listeners.delete(listener);
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { enumerateDevices, addEventListener, removeEventListener },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  it('returns true immediately when the exact audioinput is already present', async () => {
    enumerateDevices.mockResolvedValueOnce([device('audioinput', 'mic-1')]);
    await expect(waitForExactMicrophoneToAppear('mic-1', () => true)).resolves.toBe(true);
    expect(addEventListener).not.toHaveBeenCalled();
  });

  it('ignores matching deviceId of a different kind', async () => {
    enumerateDevices.mockResolvedValueOnce([device('audiooutput', 'mic-1')]);
    const promise = waitForExactMicrophoneToAppear('mic-1', () => true, 200);
    await vi.advanceTimersByTimeAsync(200);
    await expect(promise).resolves.toBe(false);
    expect(removeEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function));
  });

  it('resolves true when devicechange reveals the exact device within timeout', async () => {
    enumerateDevices
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([device('audioinput', 'mic-1')]);

    const promise = waitForExactMicrophoneToAppear('mic-1', () => true, 500);
    await Promise.resolve();
    await Promise.resolve();
    expect(listeners.size).toBe(1);

    for (const listener of listeners) {
      listener(new Event('devicechange'));
    }

    await expect(promise).resolves.toBe(true);
    expect(listeners.size).toBe(0);
  });

  it('fails closed on timeout and cleans up listeners', async () => {
    const promise = waitForExactMicrophoneToAppear('mic-missing', () => true, 500);
    await vi.advanceTimersByTimeAsync(500);
    await expect(promise).resolves.toBe(false);
    expect(listeners.size).toBe(0);
  });

  it('returns false when caller is no longer current', async () => {
    let current = true;
    const promise = waitForExactMicrophoneToAppear('mic-1', () => current, 500);
    await Promise.resolve();
    await Promise.resolve();
    current = false;
    for (const listener of listeners) {
      listener(new Event('devicechange'));
    }
    await expect(promise).resolves.toBe(false);
    expect(listeners.size).toBe(0);
  });

  it('fails closed when enumerateDevices throws', async () => {
    enumerateDevices.mockRejectedValueOnce(new Error('denied'));
    const promise = waitForExactMicrophoneToAppear('mic-1', () => true, 100);
    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toBe(false);
  });
});

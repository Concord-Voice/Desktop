/**
 * Bounded, privacy-safe helpers for microphone capture diagnostics and
 * transient device-enumeration races (Option B3 — preserves 2026-10-05
 * Decision 1: never silently switch to another microphone).
 */

export const ALLOWED_MIC_CONSTRAINTS = [
  'deviceId',
  'sampleRate',
  'channelCount',
  'echoCancellation',
  'noiseSuppression',
  'autoGainControl',
] as const;

export type MicrophoneCaptureConstraint = (typeof ALLOWED_MIC_CONSTRAINTS)[number];

const ALLOWED_MIC_CONSTRAINT_SET = new Set<string>(ALLOWED_MIC_CONSTRAINTS);

/** Upper bound for waiting for an already-selected exact microphone to appear. */
export const MIC_REENUMERATION_WAIT_MS = 500;

/**
 * Return the failing W3C constraint keyword ONLY when it matches the closed
 * allowlist. Raw error messages and hardware device IDs are never returned.
 */
export function microphoneCaptureConstraint(
  err: unknown
): MicrophoneCaptureConstraint | undefined {
  if (typeof err !== 'object' || err === null || !('constraint' in err)) return undefined;
  const value = (err as { constraint?: unknown }).constraint;
  if (typeof value !== 'string' || !ALLOWED_MIC_CONSTRAINT_SET.has(value)) return undefined;
  return value as MicrophoneCaptureConstraint;
}

async function hasExactAudioInput(selectedDeviceId: string): Promise<boolean> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.some(
      (device) => device.kind === 'audioinput' && device.deviceId === selectedDeviceId
    );
  } catch {
    return false;
  }
}

/**
 * Wait briefly (<= timeoutMs) for the exact persisted `selectedDeviceId` to
 * appear in `enumerateDevices()`. Returns `true` only if that exact device ID
 * appears while `isStillCurrent()` remains true; otherwise fails closed (`false`).
 */
export async function waitForExactMicrophoneToAppear(
  selectedDeviceId: string,
  isStillCurrent: () => boolean,
  timeoutMs = MIC_REENUMERATION_WAIT_MS
): Promise<boolean> {
  if (!selectedDeviceId || !isStillCurrent()) return false;
  const mediaDevices = globalThis.navigator?.mediaDevices;
  if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') return false;

  if (await hasExactAudioInput(selectedDeviceId)) {
    return isStillCurrent();
  }
  if (!isStillCurrent() || timeoutMs <= 0) return false;
  if (typeof mediaDevices.addEventListener !== 'function') return false;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (found: boolean): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      mediaDevices.removeEventListener('devicechange', onDeviceChange);
      resolve(found && isStillCurrent());
    };

    const onDeviceChange = (): void => {
      if (!isStillCurrent()) {
        finish(false);
        return;
      }
      void hasExactAudioInput(selectedDeviceId).then((found) => {
        if (found || !isStillCurrent()) finish(found);
      });
    };

    mediaDevices.addEventListener('devicechange', onDeviceChange);
    timer = setTimeout(() => finish(false), timeoutMs);
  });
}

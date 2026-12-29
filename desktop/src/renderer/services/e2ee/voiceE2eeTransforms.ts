/**
 * Legacy E2EE decrypt pipeline extracted from VoiceService to reduce
 * cognitive complexity. Used on Chromium 86-130 (createEncodedStreams path).
 *
 * The modern RTCRtpScriptTransform path stays inline in VoiceService
 * because it's a 6-line branch with no stateful logic.
 */

import type { MediaEncryption, FrameKeyMissError } from './mediaEncryption';
import { DecryptRecoveryBackoff } from './decryptRecoveryBackoff';
import { errorMessage } from '../../utils/runtime/redactError';
import type { CodecFamily } from '../../workers/e2eeProtocol';

/**
 * #1895/#1878: discriminate the typed decrypt miss by error `name` (not
 * `instanceof`) — identical to the Worker's check (e2eeWorker.ts). Name-based
 * matching is immune to cross-realm/duplicate-class pitfalls and lets unit
 * tests mock `mediaEncryption` without re-exporting the class.
 */
function isFrameKeyMiss(err: unknown): err is FrameKeyMissError {
  return err instanceof Error && err.name === 'FrameKeyMissError';
}

/** Min gap between on-demand requests for the same key (mirrors e2eeWorker.ts). */
const FRAME_KEY_BACKOFF_MS = 350;
/** Requests per burst before pausing (mirrors e2eeWorker.ts). */
const FRAME_KEY_BURST_CAP = 8;
/** Idle gap after which a burst resets, so a slow-published key still recovers. */
const FRAME_KEY_RETRY_RESET_MS = 15_000;
/** Global size cap per pipeline (DoS bound — mirrors e2eeWorker.ts). */
const FRAME_KEY_MAX_TRACKED = 512;
/** Session-global burst cap across all senders (mirrors e2eeWorker.ts). */
const FRAME_KEY_GLOBAL_BURST_CAP = 64;
/** Max tracked sender budget entries (mirrors e2eeWorker.ts). */
const FRAME_KEY_SENDER_BUDGET_MAX_TRACKED = 2048;

export interface FrameKeyBudgetState {
  windowStart: number;
  attempts: number;
}

const legacyFrameKeyBudgets = new WeakMap<MediaEncryption, Map<string, FrameKeyBudgetState>>();
const legacyRecoveryBackoffs = new WeakMap<MediaEncryption, DecryptRecoveryBackoff>();

function getLegacyFrameKeyBudgets(encryption: MediaEncryption): Map<string, FrameKeyBudgetState> {
  let budgets = legacyFrameKeyBudgets.get(encryption);
  if (!budgets) {
    budgets = new Map();
    legacyFrameKeyBudgets.set(encryption, budgets);
  }
  return budgets;
}

function getLegacyRecoveryBackoff(encryption: MediaEncryption): DecryptRecoveryBackoff {
  let backoff = legacyRecoveryBackoffs.get(encryption);
  if (!backoff) {
    backoff = new DecryptRecoveryBackoff();
    legacyRecoveryBackoffs.set(encryption, backoff);
  }
  return backoff;
}

/** Clear legacy per-sender recovery backoff when a peer leaves or resets. */
export function clearLegacyRecoveryState(encryption: MediaEncryption, userId: string): void {
  legacyRecoveryBackoffs.get(encryption)?.clearSender(userId);
}

function checkAndRecordSenderBudget(
  budgets: Map<string, FrameKeyBudgetState>,
  senderUserId: string,
  now: number
): boolean {
  const senderBudget = budgets.get(senderUserId);
  const globalBudget = budgets.get('*');
  const senderAttempts =
    senderBudget && now - senderBudget.windowStart < FRAME_KEY_RETRY_RESET_MS
      ? senderBudget.attempts
      : 0;
  const globalAttempts =
    globalBudget && now - globalBudget.windowStart < FRAME_KEY_RETRY_RESET_MS
      ? globalBudget.attempts
      : 0;
  if (senderAttempts >= FRAME_KEY_BURST_CAP || globalAttempts >= FRAME_KEY_GLOBAL_BURST_CAP) {
    return false;
  }

  budgets.delete(senderUserId);
  budgets.set(senderUserId, {
    windowStart: senderAttempts ? (senderBudget?.windowStart ?? now) : now,
    attempts: senderAttempts + 1,
  });
  budgets.delete('*');
  budgets.set('*', {
    windowStart: globalAttempts ? (globalBudget?.windowStart ?? now) : now,
    attempts: globalAttempts + 1,
  });
  while (budgets.size > FRAME_KEY_SENDER_BUDGET_MAX_TRACKED + 1) {
    const oldest = budgets.keys().next().value;
    if (oldest !== undefined) budgets.delete(oldest);
  }
  return true;
}

/**
 * Decide whether to issue an on-demand key request for a typed miss, bounding
 * a persistent miss to bursts instead of one fetch per frame. Same policy as
 * the Worker's requestFrameKeyOnce: burst, pause, reset after an idle gap, plus
 * per-sender and session-global caps across distinct (keyVersion, keyId) tuples.
 *
 * Exported for unit testing of the retry policy; the pipeline uses it via the
 * closure-local map paired with a per-MediaEncryption budget map.
 */
export function shouldRequestFrameKey(
  requests: Map<string, { lastAttempt: number; attempts: number }>,
  miss: Pick<FrameKeyMissError, 'senderUserId' | 'keyVersion' | 'keyId'>,
  budgets: Map<string, FrameKeyBudgetState>
): boolean {
  const key = `${miss.senderUserId}:${miss.keyVersion}:${miss.keyId}`;
  const now = Date.now();
  let state = requests.get(key);

  if (state && now - state.lastAttempt >= FRAME_KEY_RETRY_RESET_MS) {
    requests.delete(key);
    state = undefined;
  }

  if (state) {
    if (state.attempts >= FRAME_KEY_BURST_CAP) return false;
    if (now - state.lastAttempt < FRAME_KEY_BACKOFF_MS) return false;
  }

  if (!checkAndRecordSenderBudget(budgets, miss.senderUserId, now)) {
    return false;
  }

  if (state) {
    requests.delete(key);
  } else if (requests.size >= FRAME_KEY_MAX_TRACKED) {
    const oldest = requests.keys().next().value;
    if (oldest !== undefined) requests.delete(oldest);
  }

  requests.set(key, { lastAttempt: now, attempts: (state?.attempts ?? 0) + 1 });
  return true;
}

// ─── Types ───────────────────────────────────────────────────────────

/** Minimal interface for an RTP receiver that supports the legacy Insertable Streams API. */
export interface InsertableStreamsReceiver {
  createEncodedStreams?: () => { readable: ReadableStream; writable: WritableStream };
}

/** Callbacks the VoiceService provides for self-healing key recovery. */
export interface DecryptRecoveryCallbacks {
  getActiveChannelId: () => string | null;
  addDecryptKeyForUser: (channelId: string, userId: string) => Promise<boolean>;
  requestKeyframe: (senderUserId: string) => void;
  /**
   * #1895: provision the exact key for a typed FrameKeyMiss on demand (mirrors
   * the Worker path's requestFrameKeyOnce). Optional + fail-safe: if a caller
   * omits it the pipeline still drops the frame (fail-closed) — it just can't
   * self-provision the missing CSK version. VoiceService always supplies it.
   */
  requestFrameKey?: (senderUserId: string, keyVersion: number, keyId: number) => void;
}

// ─── Constants ───────────────────────────────────────────────────────

const RECOVERY_THRESHOLD = 50;
const PERSISTENT_FAILURE_THRESHOLD = 500;

// ─── Decrypt Error Logging ───────────────────────────────────────────

/** Log a decrypt failure without exposing IVs or encrypted trailer bytes. */
function logDecryptFailure(
  senderUserId: string,
  dropCount: number,
  frame: { data: ArrayBuffer },
  decryptErr: unknown,
  encryption: MediaEncryption,
  verbose: boolean
): void {
  if (dropCount !== 1 && dropCount % 100 !== 0) return;

  const errMsg =
    decryptErr instanceof Error ? `${decryptErr.name}: ${decryptErr.message}` : String(decryptErr);

  if (verbose) {
    const fd = new Uint8Array(frame.data);
    const hasMagic = fd.length >= 2 && fd.at(-2) === 0xde && fd.at(-1) === 0xad;
    console.warn('E2EE: dropping frame for sender (dropped count):', senderUserId, dropCount, {
      error: errMsg,
      frameSize: fd.length,
      localEpoch: encryption.getCurrentKeyId(),
      hasMagic,
    });
  } else {
    console.warn(
      'E2EE: dropping undecryptable frame for sender (dropped count):',
      senderUserId,
      dropCount,
      {
        error: errMsg,
        frameSize: frame.data.byteLength,
      }
    );
  }
}

// ─── Self-Healing Recovery ───────────────────────────────────────────

/** Attempt sender-only key re-derivation when decryption fails persistently. */
function attemptSelfHealingRecovery(
  senderUserId: string,
  callbacks: DecryptRecoveryCallbacks,
  recoveryBackoff: DecryptRecoveryBackoff
): void {
  const channelId = callbacks.getActiveChannelId();
  if (!channelId) return;
  if (!recoveryBackoff.admit(senderUserId)) return;

  console.debug(`E2EE: attempting self-healing key recovery for ${senderUserId}`);
  callbacks
    .addDecryptKeyForUser(channelId, senderUserId)
    .then((ok) => {
      if (ok) {
        console.debug(`E2EE: recovery key re-derived for ${senderUserId}`);
      }
    })
    .catch(() => {})
    .finally(() => {
      recoveryBackoff.finish(senderUserId);
    });
}

// ─── Public API ──────────────────────────────────────────────────────

/**
 * Handle a typed key miss on the legacy decrypt path: make it observable and
 * request the exact key within the budget. Returns the updated miss count.
 *
 * Extracted from the transform closure rather than inlined because the closure
 * already carries the success, first-frame, recovery and generic-drop paths;
 * adding this branch to it pushed its cognitive complexity past the S3776
 * threshold. Behaviour is unchanged — the caller still returns immediately, so
 * the frame stays fail-closed and never reaches the decoder.
 *
 * #1895: the typed miss is NOT counted toward the generic drop/self-heal
 * counter — that recovery is version-blind (the #1878/#1885 residual this
 * fixes); only the wrong-base OperationError case needs it.
 *
 * Parity with the Worker (internal-reference — "Both transform APIs are
 * load-bearing"): this branch was silent on both paths, so a receiver missing
 * every key logged nothing at all on either.
 */
function handleTypedKeyMiss(
  senderUserId: string,
  miss: FrameKeyMissError,
  missCount: number,
  missRequests: Map<string, { lastAttempt: number; attempts: number }>,
  budgets: Map<string, FrameKeyBudgetState>,
  callbacks: DecryptRecoveryCallbacks
): number {
  const next = missCount + 1;
  if (next === 1 || next % 100 === 0) {
    console.warn(`E2EE: no key for ${senderUserId} frame — dropped (misses: ${next})`, {
      wantKeyVersion: miss.keyVersion,
      wantKeyId: miss.keyId,
    });
  }
  if (shouldRequestFrameKey(missRequests, miss, budgets)) {
    callbacks.requestFrameKey?.(miss.senderUserId, miss.keyVersion, miss.keyId);
  }
  return next;
}

/**
 * Create and pipe a legacy decrypt TransformStream on a consumer's
 * createEncodedStreams API.
 *
 * This is the main-thread path for Chromium 86-130. It decrypts each
 * frame, drops undecryptable frames with progressive logging, and
 * triggers self-healing key recovery after RECOVERY_THRESHOLD drops.
 */
export function applyLegacyDecryptPipeline(
  receiver: InsertableStreamsReceiver,
  senderUserId: string,
  encryption: MediaEncryption,
  callbacks: DecryptRecoveryCallbacks,
  verbose: boolean,
  codecFamily?: CodecFamily // #1895: SENDER's codec — drives per-codec decrypt dispatch
): void {
  if (typeof receiver.createEncodedStreams !== 'function') {
    const message = 'E2EE: no Insertable Streams API available — frames will not be decrypted';
    console.warn(message);
    throw new Error(message);
  }

  try {
    const { readable, writable } = receiver.createEncodedStreams();
    let dropCount = 0;
    let missCount = 0;
    let firstDecryptLogged = false;
    const recoveryBackoff = getLegacyRecoveryBackoff(encryption);
    const budgets = getLegacyFrameKeyBudgets(encryption);
    // Per-pipeline request tracking for typed key misses, paired with a
    // session-shared per-sender and global budget map (mirrors e2eeWorker.ts).
    const missRequests = new Map<string, { lastAttempt: number; attempts: number }>();

    const transform = new TransformStream({
      transform: async (frame: RTCEncodedAudioFrame | RTCEncodedVideoFrame, controller) => {
        try {
          await encryption.decryptFrame(frame, senderUserId, codecFamily);
          controller.enqueue(frame);
          recoveryBackoff.recordSuccess(senderUserId);

          if (!firstDecryptLogged) {
            firstDecryptLogged = true;
            console.debug(`E2EE: first frame decrypted for ${senderUserId}`);
          }
          if (dropCount > 0 || missCount > 0) {
            console.debug(
              `E2EE: decrypt recovered for ${senderUserId} (${dropCount} drops, ${missCount} key misses)`
            );
            missCount = 0;
            // Deliberately NOT missRequests.clear(). One decryptable frame does
            // not mean every tracked key became available: if decodable frames
            // interleave with misses for a still-unresolved key, a wholesale
            // clear makes each miss a fresh first request and restores
            // frame-rate fetching — defeating the burst cap this map exists to
            // enforce. Entries age out per key via the idle reset, or are
            // evicted by the size cap. The Worker does the same: it clears one
            // key on arrival (clearFrameKeyRequest) and never the whole map.
            if ('type' in frame) {
              callbacks.requestKeyframe(senderUserId);
            }
            dropCount = 0;
          }
        } catch (decryptErr) {
          if (isFrameKeyMiss(decryptErr)) {
            missCount = handleTypedKeyMiss(
              senderUserId,
              decryptErr,
              missCount,
              missRequests,
              budgets,
              callbacks
            );
            return;
          }
          recoveryBackoff.recordFailure(senderUserId);
          dropCount++;
          logDecryptFailure(senderUserId, dropCount, frame, decryptErr, encryption, verbose);

          if (dropCount === RECOVERY_THRESHOLD) {
            attemptSelfHealingRecovery(senderUserId, callbacks, recoveryBackoff);
          }

          if (dropCount === PERSISTENT_FAILURE_THRESHOLD) {
            console.error(
              `E2EE: persistent decrypt failure for ${senderUserId} — ${PERSISTENT_FAILURE_THRESHOLD} frames dropped. Rejoin may be required.`
            );
          }
        }
      },
    });

    readable
      .pipeThrough(transform)
      .pipeTo(writable)
      .catch((err: unknown) => {
        console.warn('E2EE decrypt pipe error:', errorMessage(err));
      });

    console.debug(`E2EE: decrypt transform applied for ${senderUserId} (createEncodedStreams)`);
  } catch (err) {
    console.error('E2EE: createEncodedStreams failed on receiver:', errorMessage(err));
    throw new Error(`E2EE: createEncodedStreams failed on receiver: ${errorMessage(err)}`);
  }
}

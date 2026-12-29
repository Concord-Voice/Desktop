/**
 * Async-safe Worker adapter over `ConcordMediaWasm` (`concord-media` v6).
 *
 * Security & concurrency invariants:
 * - Zero `any` and zero non-null assertions.
 * - `initFromKey(key, keyId, keyVersion)` installs key version and key atomically.
 * - A serialized FIFO `opQueue` keeps `self.onmessage` key commands strictly ordered
 *   across async `crypto.subtle.exportKey` and `WebAssembly.instantiate`.
 * - Synchronous `destroyed` and `peerRevocationGen` fences abort in-flight installs
 *   after `await exportKey` so destroyed contexts and revoked peers never resurrect.
 * - Exported raw 32-byte key staging arrays are zeroized in `finally` immediately
 *   after copying into WASM linear memory (which Rust also zeroizes before returning).
 */

import {
  CM_DROP_AUTH_FAILED,
  CM_KEY_MISS,
  CM_OK,
  ConcordMediaWasm,
  type ConcordMediaWasmOptions,
} from './concordMediaWasm';
import { FrameKeyMissError, type CodecFamily } from './mediaEncryption';

const SCHEME_CODES: Record<CodecFamily, number> = {
  opus: 1,
  vp8: 2,
  vp9: 3,
  av1: 4,
  h264: 5,
};

function requireScheme(codecFamily: CodecFamily | undefined): number {
  if (!codecFamily || !(codecFamily in SCHEME_CODES)) {
    throw new Error(`E2EE: unsupported or missing codec family (${String(codecFamily)})`);
  }
  return SCHEME_CODES[codecFamily];
}

function statusMessage(prefix: string, status: number): string {
  return `${prefix} (status=${status})`;
}

export interface WasmMediaEncryptionOptions extends ConcordMediaWasmOptions {
  clock?: () => number;
}

export class WasmMediaEncryption {
  private readonly clock: () => number;
  private lastNowMs = 0;
  private destroyed = false;
  private currentKeyId = 0;
  private currentKeyVersion = 0;
  private readonly peerRevocationGen = new Map<string, number>();

  private wasm: ConcordMediaWasm | null = null;
  private readonly ready: Promise<ConcordMediaWasm>;
  private opQueue: Promise<void> = Promise.resolve();

  constructor(options?: WasmMediaEncryptionOptions) {
    this.clock = options?.clock ?? (() => Date.now());
    this.ready = ConcordMediaWasm.create(options).then((instance) => {
      if (this.destroyed) {
        instance.destroy();
        throw new Error('E2EE: media encryption destroyed');
      }
      this.wasm = instance;
      return instance;
    });
    // Prevent unhandled rejection when no frame or key op has awaited yet.
    this.ready.catch(() => {});
  }

  private nowMs(): number {
    const raw = this.clock();
    const clamped = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : this.lastNowMs;
    this.lastNowMs = Math.max(this.lastNowMs, clamped);
    return this.lastNowMs;
  }

  private assertActive(): void {
    if (this.destroyed) {
      throw new Error('E2EE: media encryption destroyed');
    }
  }

  private getRevocationGen(userId: string): number {
    return this.peerRevocationGen.get(userId) ?? 0;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opQueue.then(fn, fn);
    this.opQueue = run.then(
      () => {},
      () => {}
    );
    return run;
  }

  private async ensureWasm(): Promise<ConcordMediaWasm> {
    this.assertActive();
    const instance = await this.ready;
    this.assertActive();
    return instance;
  }

  getCurrentKeyId(): number {
    return this.currentKeyId;
  }

  getKeyVersion(): number {
    return this.currentKeyVersion;
  }

  initFromKey(encryptKey: CryptoKey, keyId: number, keyVersion: number): Promise<void> {
    this.assertActive();
    if (keyVersion === 0) {
      return Promise.reject(new Error('E2EE: keyVersion must be >= 1'));
    }
    return this.enqueue(async () => {
      const wasm = await this.ensureWasm();
      const rawBuffer = await crypto.subtle.exportKey('raw', encryptKey);
      const rawKey = new Uint8Array(rawBuffer);
      try {
        this.assertActive();
        const rc = wasm.installEncryptKey(keyVersion, keyId, rawKey, this.nowMs());
        if (rc !== CM_OK) {
          throw new Error(statusMessage('E2EE: initFromKey failed', rc));
        }
        this.currentKeyId = keyId;
        this.currentKeyVersion = keyVersion;
      } finally {
        rawKey.fill(0);
      }
    });
  }

  addDecryptKeyDirectV3(
    senderUserId: string,
    keyVersion: number,
    keyId: number,
    key: CryptoKey
  ): Promise<void> {
    this.assertActive();
    if (keyVersion === 0) {
      return Promise.reject(new Error('E2EE: keyVersion must be >= 1'));
    }
    const capturedGen = this.getRevocationGen(senderUserId);
    return this.enqueue(async () => {
      const wasm = await this.ensureWasm();
      const rawBuffer = await crypto.subtle.exportKey('raw', key);
      const rawKey = new Uint8Array(rawBuffer);
      try {
        this.assertActive();
        if (this.getRevocationGen(senderUserId) !== capturedGen) {
          throw new Error('E2EE: peer decrypt keys revoked during derivation');
        }
        const rc = wasm.installDecryptKey(senderUserId, keyVersion, keyId, rawKey, this.nowMs());
        if (rc !== CM_OK) {
          throw new Error(statusMessage('E2EE: addDecryptKey failed', rc));
        }
      } finally {
        rawKey.fill(0);
      }
    });
  }

  removeDecryptKeysForUser(userId: string): Promise<void> {
    if (!userId) return Promise.resolve();
    this.peerRevocationGen.set(userId, this.getRevocationGen(userId) + 1);
    return this.enqueue(async () => {
      if (this.destroyed) return;
      const wasm = await this.ready.catch(() => null);
      if (!wasm || this.destroyed) return;
      wasm.revokePeer(userId);
    });
  }

  rotateKeys(): Promise<number> {
    return this.enqueue(async () => {
      const wasm = await this.ensureWasm();
      const rc = wasm.rotateEpoch(this.nowMs());
      if (rc !== CM_OK) {
        throw new Error(statusMessage('E2EE: rotateKeys failed', rc));
      }
      const nextId = wasm.currentKeyId();
      if (nextId < 0) {
        throw new Error(statusMessage('E2EE: rotateKeys keyId read failed', -nextId));
      }
      this.currentKeyId = nextId;
      return nextId;
    });
  }

  catchUpToEpoch(targetEpoch: number): Promise<number> {
    return this.enqueue(async () => {
      const wasm = await this.ensureWasm();
      const rc = wasm.catchUpToEpoch(targetEpoch, this.nowMs());
      if (rc !== CM_OK) {
        throw new Error(statusMessage('E2EE: catchUpToEpoch failed', rc));
      }
      const nextId = wasm.currentKeyId();
      if (nextId < 0) {
        throw new Error(statusMessage('E2EE: catchUpToEpoch keyId read failed', -nextId));
      }
      this.currentKeyId = nextId;
      return nextId;
    });
  }

  async encryptFrame(
    frame: RTCEncodedAudioFrame | RTCEncodedVideoFrame,
    codecFamily: CodecFamily | undefined
  ): Promise<void> {
    this.assertActive();
    const scheme = requireScheme(codecFamily);
    await this.opQueue;
    const wasm = await this.ensureWasm();
    const input = new Uint8Array(frame.data);
    const result = wasm.encryptFrame(scheme, input);
    if (result.status !== CM_OK) {
      throw new Error(statusMessage('E2EE: encryptFrame failed', result.status));
    }
    this.assertActive();
    frame.data = result.data.buffer;
  }

  async decryptFrame(
    frame: RTCEncodedAudioFrame | RTCEncodedVideoFrame,
    senderUserId: string,
    codecFamily: CodecFamily | undefined
  ): Promise<void> {
    this.assertActive();
    const scheme = requireScheme(codecFamily);
    await this.opQueue;
    const wasm = await this.ensureWasm();
    const input = new Uint8Array(frame.data);
    const result = wasm.decryptFrame(scheme, senderUserId, input, this.nowMs());
    if (result.status === CM_KEY_MISS) {
      const missVersion = wasm.lastMissKeyVersion();
      const missKeyId = wasm.lastMissKeyId();
      throw new FrameKeyMissError(
        senderUserId,
        missVersion,
        missKeyId,
        `E2EE: no decrypt key for sender=${senderUserId} v=${missVersion} keyId=${missKeyId}`
      );
    }
    if (result.status === CM_DROP_AUTH_FAILED) {
      throw new DOMException('E2EE: frame authentication failed', 'OperationError');
    }
    if (result.status !== CM_OK) {
      throw new Error(statusMessage('E2EE: decryptFrame failed', result.status));
    }
    this.assertActive();
    frame.data = result.data.buffer;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.peerRevocationGen.clear();
    this.currentKeyId = 0;
    this.currentKeyVersion = 0;
    if (this.wasm) {
      this.wasm.destroy();
      this.wasm = null;
    }
    void this.enqueue(async () => {
      if (this.wasm) {
        this.wasm.destroy();
        this.wasm = null;
      }
      const pending = await this.ready.catch(() => null);
      pending?.destroy();
    });
  }
}

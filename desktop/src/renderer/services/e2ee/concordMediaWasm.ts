/**
 * Zero-dependency loader and typed linear-memory wrapper for `concord-media-wasm`.
 *
 * Security invariants:
 * - Zero `any` and zero non-null assertions.
 * - Never caches `Uint8Array(memory.buffer)` across any WASM call that may grow memory.
 * - Validates linear-memory bounds on every `env.cm_random_bytes` callback and fails
 *   closed (returns `-1`) on any error or out-of-bounds range.
 * - Dedicated 32-byte key staging buffer is zeroized by Rust before every key-install
 *   call returns, and `zeroize()` wipes all session keys and scratch buffers.
 */

import wasmBase64 from 'virtual:concord-media-wasm';

export const CONCORD_MEDIA_WASM_ABI_VERSION = 1;

export const CM_OK = 0;
export const CM_KEY_MISS = 1;
export const CM_DROP_AUTH_FAILED = 2;
export const CM_DROP_MALFORMED = 3;
export const CM_DROP_UNENCRYPTED = 4;
export const CM_DROP_UNSUPPORTED = 5;

export const CM_ERR_INVALID_ARG = 10;
export const CM_ERR_BUFFER_TOO_SMALL = 11;
export const CM_ERR_NO_ENCRYPT_KEY = 12;
export const CM_ERR_VERSION_DOWNGRADE = 13;
export const CM_ERR_EPOCH_DOWNGRADE = 14;
export const CM_ERR_EPOCH_GAP_TOO_LARGE = 15;
export const CM_ERR_UNSUPPORTED = 16;
export const CM_ERR_DESTROYED = 17;
export const CM_ERR_INTERNAL = 18;

interface WasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  cm_wasm_abi_version: () => number;
  cm_wasm_ctx_new: () => number;
  cm_wasm_ctx_zeroize: (ctx: number) => void;
  cm_wasm_ctx_destroy: (ctx: number) => void;
  cm_wasm_key_buf_ptr: (ctx: number) => number;
  cm_wasm_reserve_sender: (ctx: number, len: number) => number;
  cm_wasm_reserve_in: (ctx: number, len: number) => number;
  cm_wasm_out_ptr: (ctx: number) => number;
  cm_wasm_out_len: (ctx: number) => number;
  cm_wasm_last_miss_key_version: (ctx: number) => number;
  cm_wasm_last_miss_key_id: (ctx: number) => number;
  cm_wasm_current_key_id: (ctx: number) => number;
  cm_wasm_current_key_version: (ctx: number) => number;
  cm_wasm_install_encrypt_key: (
    ctx: number,
    keyVersion: number,
    keyId: number,
    nowMs: number
  ) => number;
  cm_wasm_install_decrypt_key: (
    ctx: number,
    keyVersion: number,
    keyId: number,
    senderLen: number,
    nowMs: number
  ) => number;
  cm_wasm_install_csk: (
    ctx: number,
    keyVersion: number,
    senderLen: number,
    nowMs: number
  ) => number;
  cm_wasm_install_peer_csk: (
    ctx: number,
    keyVersion: number,
    keyId: number,
    senderLen: number,
    nowMs: number
  ) => number;
  cm_wasm_revoke_peer: (ctx: number, senderLen: number) => number;
  cm_wasm_rotate_epoch: (ctx: number, nowMs: number) => number;
  cm_wasm_catch_up_to_epoch: (ctx: number, targetKeyId: number, nowMs: number) => number;
  cm_wasm_max_encrypted_len: (scheme: number, inLen: number) => number;
  cm_wasm_encrypt_frame: (ctx: number, scheme: number, inLen: number) => number;
  cm_wasm_decrypt_frame: (
    ctx: number,
    scheme: number,
    senderLen: number,
    inLen: number,
    nowMs: number
  ) => number;
}

export interface ConcordMediaWasmOptions {
  wasmBytes?: Uint8Array;
  randomBytes?: (target: Uint8Array) => void;
}

const textEncoder = new TextEncoder();
let cachedModulePromise: Promise<WebAssembly.Module> | null = null;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.codePointAt(i) ?? 0;
  }
  return out;
}

function getDefaultModule(): Promise<WebAssembly.Module> {
  if (!cachedModulePromise) {
    const bytes = decodeBase64(wasmBase64);
    cachedModulePromise = WebAssembly.compile(bytes).catch((err: unknown) => {
      cachedModulePromise = null;
      throw err;
    });
  }
  return cachedModulePromise;
}

function defaultRandomBytes(target: Uint8Array): void {
  if (!(target.buffer instanceof ArrayBuffer)) {
    throw new TypeError('concord-media-wasm: expected non-shared ArrayBuffer for CSPRNG');
  }
  globalThis.crypto.getRandomValues(
    new Uint8Array(target.buffer, target.byteOffset, target.byteLength)
  );
}

/**
 * Low-level single-context wrapper around a `concord-media-wasm` instance.
 */
export class ConcordMediaWasm {
  private readonly exports: WasmExports;
  private ctx: number;

  private constructor(exports: WasmExports, ctx: number) {
    this.exports = exports;
    this.ctx = ctx;
  }

  static async create(options?: ConcordMediaWasmOptions): Promise<ConcordMediaWasm> {
    let module: WebAssembly.Module;
    if (options?.wasmBytes) {
      const copy = new Uint8Array(new ArrayBuffer(options.wasmBytes.byteLength));
      copy.set(options.wasmBytes);
      module = await WebAssembly.compile(copy);
    } else {
      module = await getDefaultModule();
    }

    const randomFill = options?.randomBytes ?? defaultRandomBytes;
    let instanceExports: WasmExports | null = null;

    const instance = await WebAssembly.instantiate(module, {
      env: {
        cm_random_bytes(ptr: number, len: number): number {
          if (!instanceExports) return -1;
          if (!Number.isInteger(ptr) || !Number.isInteger(len) || ptr < 0 || len < 0) {
            return -1;
          }
          const mem = instanceExports.memory.buffer;
          if (ptr + len > mem.byteLength) {
            return -1;
          }
          try {
            randomFill(new Uint8Array(mem, ptr, len));
            return 0;
          } catch {
            return -1;
          }
        },
      },
    });

    const exports = instance.exports as WasmExports;
    instanceExports = exports;
    const abi = exports.cm_wasm_abi_version();
    if (abi !== CONCORD_MEDIA_WASM_ABI_VERSION) {
      throw new Error(
        `concord-media-wasm ABI mismatch: expected ${CONCORD_MEDIA_WASM_ABI_VERSION}, got ${abi}`
      );
    }
    const ctx = exports.cm_wasm_ctx_new();
    if (ctx === 0) {
      throw new Error('concord-media-wasm: failed to allocate session context');
    }
    return new ConcordMediaWasm(exports, ctx);
  }

  private assertLive(): number {
    if (this.ctx === 0) {
      throw new Error('E2EE: media encryption destroyed');
    }
    return this.ctx;
  }

  private writeKey(ctx: number, key: Uint8Array): void {
    if (key.byteLength !== 32) {
      throw new Error(`E2EE: expected 32-byte key, got ${key.byteLength}`);
    }
    const ptr = this.exports.cm_wasm_key_buf_ptr(ctx);
    if (ptr === 0) {
      throw new Error('E2EE: media encryption destroyed');
    }
    new Uint8Array(this.exports.memory.buffer, ptr, 32).set(key);
  }

  private writeSender(ctx: number, senderUserId: string): number {
    const encoded = textEncoder.encode(senderUserId);
    const ptr = this.exports.cm_wasm_reserve_sender(ctx, encoded.byteLength);
    if (ptr === 0) {
      throw new Error('E2EE: invalid sender identifier length');
    }
    new Uint8Array(this.exports.memory.buffer, ptr, encoded.byteLength).set(encoded);
    return encoded.byteLength;
  }

  private writeInput(ctx: number, input: Uint8Array): number {
    const ptr = this.exports.cm_wasm_reserve_in(ctx, input.byteLength);
    if (ptr === 0) {
      throw new Error('E2EE: frame exceeds WASM input buffer limit');
    }
    if (input.byteLength > 0) {
      new Uint8Array(this.exports.memory.buffer, ptr, input.byteLength).set(input);
    }
    return input.byteLength;
  }

  private readOutput(ctx: number): Uint8Array<ArrayBuffer> {
    const len = this.exports.cm_wasm_out_len(ctx);
    const out = new Uint8Array(new ArrayBuffer(len));
    if (len > 0) {
      const ptr = this.exports.cm_wasm_out_ptr(ctx);
      out.set(new Uint8Array(this.exports.memory.buffer, ptr, len));
    }
    return out;
  }

  abiVersion(): number {
    return this.exports.cm_wasm_abi_version();
  }

  maxEncryptedLen(scheme: number, inLen: number): number {
    return this.exports.cm_wasm_max_encrypted_len(scheme, inLen) >>> 0;
  }

  currentKeyId(): number {
    const ctx = this.assertLive();
    return this.exports.cm_wasm_current_key_id(ctx);
  }

  currentKeyVersion(): number {
    const ctx = this.assertLive();
    return this.exports.cm_wasm_current_key_version(ctx) >>> 0;
  }

  lastMissKeyVersion(): number {
    const ctx = this.assertLive();
    return this.exports.cm_wasm_last_miss_key_version(ctx) >>> 0;
  }

  lastMissKeyId(): number {
    const ctx = this.assertLive();
    return this.exports.cm_wasm_last_miss_key_id(ctx) >>> 0;
  }

  installEncryptKey(keyVersion: number, keyId: number, rawKey: Uint8Array, nowMs: number): number {
    const ctx = this.assertLive();
    this.writeKey(ctx, rawKey);
    return this.exports.cm_wasm_install_encrypt_key(ctx, keyVersion, keyId, nowMs);
  }

  installDecryptKey(
    senderUserId: string,
    keyVersion: number,
    keyId: number,
    rawKey: Uint8Array,
    nowMs: number
  ): number {
    const ctx = this.assertLive();
    const senderLen = this.writeSender(ctx, senderUserId);
    this.writeKey(ctx, rawKey);
    return this.exports.cm_wasm_install_decrypt_key(ctx, keyVersion, keyId, senderLen, nowMs);
  }

  installCsk(localUserId: string, keyVersion: number, rawCsk: Uint8Array, nowMs: number): number {
    const ctx = this.assertLive();
    const senderLen = this.writeSender(ctx, localUserId);
    this.writeKey(ctx, rawCsk);
    return this.exports.cm_wasm_install_csk(ctx, keyVersion, senderLen, nowMs);
  }

  installPeerCsk(
    peerUserId: string,
    keyVersion: number,
    keyId: number,
    rawCsk: Uint8Array,
    nowMs: number
  ): number {
    const ctx = this.assertLive();
    const senderLen = this.writeSender(ctx, peerUserId);
    this.writeKey(ctx, rawCsk);
    return this.exports.cm_wasm_install_peer_csk(ctx, keyVersion, keyId, senderLen, nowMs);
  }

  revokePeer(peerUserId: string): number {
    const ctx = this.assertLive();
    const senderLen = this.writeSender(ctx, peerUserId);
    return this.exports.cm_wasm_revoke_peer(ctx, senderLen);
  }

  rotateEpoch(nowMs: number): number {
    const ctx = this.assertLive();
    return this.exports.cm_wasm_rotate_epoch(ctx, nowMs);
  }

  catchUpToEpoch(targetKeyId: number, nowMs: number): number {
    const ctx = this.assertLive();
    return this.exports.cm_wasm_catch_up_to_epoch(ctx, targetKeyId, nowMs);
  }

  encryptFrame(
    scheme: number,
    input: Uint8Array
  ): { status: number; data: Uint8Array<ArrayBuffer> } {
    const ctx = this.assertLive();
    const inLen = this.writeInput(ctx, input);
    const status = this.exports.cm_wasm_encrypt_frame(ctx, scheme, inLen);
    if (status !== CM_OK) {
      return { status, data: new Uint8Array(new ArrayBuffer(0)) };
    }
    return { status, data: this.readOutput(ctx) };
  }

  decryptFrame(
    scheme: number,
    senderUserId: string,
    input: Uint8Array,
    nowMs: number
  ): { status: number; data: Uint8Array<ArrayBuffer> } {
    const ctx = this.assertLive();
    const senderLen = this.writeSender(ctx, senderUserId);
    const inLen = this.writeInput(ctx, input);
    const status = this.exports.cm_wasm_decrypt_frame(ctx, scheme, senderLen, inLen, nowMs);
    if (status !== CM_OK) {
      return { status, data: new Uint8Array(new ArrayBuffer(0)) };
    }
    return { status, data: this.readOutput(ctx) };
  }

  zeroize(): void {
    if (this.ctx === 0) return;
    this.exports.cm_wasm_ctx_zeroize(this.ctx);
  }

  destroy(): void {
    if (this.ctx === 0) return;
    const ctx = this.ctx;
    this.ctx = 0;
    this.exports.cm_wasm_ctx_destroy(ctx);
  }
}

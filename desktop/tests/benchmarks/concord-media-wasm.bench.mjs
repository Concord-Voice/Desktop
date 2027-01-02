// Reproducible Media E2EE v6 benchmark: concord-media-wasm vs TS WebCrypto baseline.
// Placed under desktop/tests/benchmarks/ so Vite Istanbul coverage and SonarCloud exclude it.
//
// Run from desktop/:
//   npm run build:wasm
//   node tests/benchmarks/concord-media-wasm.bench.mjs

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const wasmPath = path.join(
  repoRoot,
  'native',
  'target',
  'wasm32-unknown-unknown',
  'release',
  'concord_media_wasm.wasm'
);

const FRAME_BUDGET_60FPS_MS = 1000 / 60;
const ITERATIONS = Number.parseInt(process.env.BENCH_ITERATIONS ?? '200', 10);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
  return {
    mean,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
  };
}

function makeOpusFrame() {
  const out = new Uint8Array(80);
  out[0] = 0xf8;
  for (let i = 1; i < out.length; i++) out[i] = i & 0xff;
  return out;
}

function makeVpPayload(size) {
  const out = new Uint8Array(size);
  out[0] = 0x10;
  out[1] = 0x00;
  for (let i = 2; i < out.length; i++) out[i] = (i * 31) & 0xff;
  return out;
}

function makeH264Frame(payloadSize) {
  // Valid Annex-B SPS (7) + PPS (8) + IDR slice (5) with 3 minimal ue(v)=0 bytes.
  const prefix = new Uint8Array([
    0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1e,
    0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x38, 0x80,
    0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21,
  ]);
  const out = new Uint8Array(prefix.length + payloadSize);
  out.set(prefix, 0);
  for (let i = 0; i < payloadSize; i++) out[prefix.length + i] = ((i * 17) & 0xfe) | 1;
  return out;
}

function encodeLeb128(value) {
  const out = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v = Math.floor(v / 128);
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return new Uint8Array(out);
}

function makeAv1Frame(payloadSize) {
  // OBU_FRAME (type 6 << 3 = 0x30) with has_size_field (0x02) = 0x32.
  const leb = encodeLeb128(payloadSize);
  const out = new Uint8Array(1 + leb.length + payloadSize);
  out[0] = 0x32;
  out.set(leb, 1);
  for (let i = 0; i < payloadSize; i++) out[1 + leb.length + i] = (i * 29) & 0xff;
  return out;
}

async function createWasmPair() {
  const bytes = fs.readFileSync(wasmPath);
  const mod = await WebAssembly.compile(bytes);
  const makeInstance = async () => {
    let mem = null;
    const inst = await WebAssembly.instantiate(mod, {
      env: {
        cm_random_bytes(ptr, len) {
          crypto.getRandomValues(new Uint8Array(mem.buffer, ptr, len));
          return 0;
        },
      },
    });
    mem = inst.exports.memory;
    const ctx = inst.exports.cm_wasm_ctx_new();
    return { exp: inst.exports, mem, ctx };
  };
  return { enc: await makeInstance(), dec: await makeInstance() };
}

function writeWasmKey(inst, key) {
  const ptr = inst.exp.cm_wasm_key_buf_ptr(inst.ctx);
  new Uint8Array(inst.mem.buffer, ptr, 32).set(key);
}

function writeWasmSender(inst, senderBytes) {
  const ptr = inst.exp.cm_wasm_reserve_sender(inst.ctx, senderBytes.length);
  new Uint8Array(inst.mem.buffer, ptr, senderBytes.length).set(senderBytes);
}

function writeWasmIn(inst, data) {
  const ptr = inst.exp.cm_wasm_reserve_in(inst.ctx, data.length);
  new Uint8Array(inst.mem.buffer, ptr, data.length).set(data);
}

function readWasmOut(inst) {
  const len = inst.exp.cm_wasm_out_len(inst.ctx);
  const ptr = inst.exp.cm_wasm_out_ptr(inst.ctx);
  return new Uint8Array(inst.mem.buffer, ptr, len).slice();
}

async function run() {
  const { enc, dec } = await createWasmPair();
  const key = new Uint8Array(32).fill(0x42);
  const sender = new TextEncoder().encode('00000000-0000-4000-8000-000000000001');

  writeWasmKey(enc, key);
  enc.exp.cm_wasm_install_encrypt_key(enc.ctx, 1, 0, 0);
  writeWasmSender(dec, sender);
  writeWasmKey(dec, key);
  dec.exp.cm_wasm_install_decrypt_key(dec.ctx, 1, 0, sender.length, 0);

  // TS WebCrypto raw AES-256-GCM baseline (same key + random 12B IV + frame AAD size).
  const tsKey = await crypto.subtle.importKey('raw', key, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  const aad = new Uint8Array(49).fill(0xaa);

  const scenarios = [
    { name: 'Opus 80B', scheme: 1, frame: makeOpusFrame() },
    { name: 'VP8 1080p60 delta 15KB', scheme: 2, frame: makeVpPayload(15 * 1024) },
    { name: 'VP9 1080p60 key 65KB', scheme: 3, frame: makeVpPayload(65 * 1024) },
    { name: 'AV1 1080p60 delta 15KB', scheme: 4, frame: makeAv1Frame(15 * 1024) },
    { name: 'H.264 1080p60 key 65KB', scheme: 5, frame: makeH264Frame(65 * 1024) },
    { name: 'VP9 4K delta 45KB', scheme: 3, frame: makeVpPayload(45 * 1024) },
    { name: 'AV1 4K key 250KB', scheme: 4, frame: makeAv1Frame(250 * 1024) },
    { name: 'H.264 4K key 250KB', scheme: 5, frame: makeH264Frame(250 * 1024) },
  ];

  const rows = [];
  for (const s of scenarios) {
    // Warmup
    for (let i = 0; i < 10; i++) {
      writeWasmIn(enc, s.frame);
      if (enc.exp.cm_wasm_encrypt_frame(enc.ctx, s.scheme, s.frame.length) !== 0) {
        throw new Error(`WASM encrypt failed for ${s.name}`);
      }
      const ct = readWasmOut(enc);
      writeWasmIn(dec, ct);
      if (dec.exp.cm_wasm_decrypt_frame(dec.ctx, s.scheme, sender.length, ct.length, i) !== 0) {
        throw new Error(`WASM decrypt failed for ${s.name}`);
      }
    }

    const wasmSamples = [];
    for (let i = 0; i < ITERATIONS; i++) {
      const t0 = performance.now();
      writeWasmIn(enc, s.frame);
      enc.exp.cm_wasm_encrypt_frame(enc.ctx, s.scheme, s.frame.length);
      const ct = readWasmOut(enc);
      writeWasmIn(dec, ct);
      dec.exp.cm_wasm_decrypt_frame(dec.ctx, s.scheme, sender.length, ct.length, 100 + i);
      wasmSamples.push(performance.now() - t0);
    }

    const webCryptoSamples = [];
    for (let i = 0; i < ITERATIONS; i++) {
      const iv = new Uint8Array(12);
      const t0 = performance.now();
      crypto.getRandomValues(iv);
      const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: aad },
        tsKey,
        s.frame
      );
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, tsKey, ct);
      webCryptoSamples.push(performance.now() - t0);
    }

    const ws = stats(wasmSamples);
    const ts = stats(webCryptoSamples);
    rows.push({
      scenario: s.name,
      bytes: s.frame.length,
      wasm_mean_ms: Number(ws.mean.toFixed(3)),
      wasm_p50_ms: Number(ws.p50.toFixed(3)),
      wasm_p95_ms: Number(ws.p95.toFixed(3)),
      wasm_p99_ms: Number(ws.p99.toFixed(3)),
      wasm_budget_pct: Number(((ws.p95 / FRAME_BUDGET_60FPS_MS) * 100).toFixed(2)),
      ts_webcrypto_p95_ms: Number(ts.p95.toFixed(3)),
    });
  }

  enc.exp.cm_wasm_ctx_destroy(enc.ctx);
  dec.exp.cm_wasm_ctx_destroy(dec.ctx);

  console.log(
    `| Scenario | Size (B) | WASM p50 (ms) | WASM p95 (ms) | WASM p99 (ms) | % of 16.67 ms | TS WebCrypto p95 (ms) |`
  );
  console.log(`|---|---:|---:|---:|---:|---:|---:|`);
  for (const r of rows) {
    console.log(
      `| ${r.scenario} | ${r.bytes} | ${r.wasm_p50_ms} | ${r.wasm_p95_ms} | ${r.wasm_p99_ms} | ${r.wasm_budget_pct}% | ${r.ts_webcrypto_p95_ms} |`
    );
  }
}

await run();

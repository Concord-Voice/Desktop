/**
 * `gpu:getInfo` reply contract (IPC contract v38). Import-free so main, preload and
 * renderer can all share it.
 *
 * `gpus` is optional: a pre-38 shell replies with `{vendor, device, encodeProfiles}`
 * only, and the renderer normalises both shapes (`renderer/.../gpuRows.ts`).
 */

export const GPU_VENDOR_KEYS = [
  'apple',
  'intel',
  'nvidia',
  'amd',
  'qualcomm',
  'arm',
  'other',
] as const;
export type GpuVendorKey = (typeof GPU_VENDOR_KEYS)[number];

/** Nominative word mark per vendor key; `other` has none, so it reads "GPU". */
export const VENDOR_LABELS: Record<GpuVendorKey, string> = {
  apple: 'Apple',
  intel: 'Intel',
  nvidia: 'NVIDIA',
  amd: 'AMD',
  qualcomm: 'Qualcomm',
  arm: 'Arm',
  other: 'GPU',
};

/**
 * C0/C1, format (bidi, zero-width, tags), lone surrogates, line/paragraph separators.
 * A `/gu` regex: use it only with `String.replace`, never `.test`, so `lastIndex`
 * state cannot carry from one call into the next.
 */
export const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

export interface GpuDeviceSummary {
  vendorKey: GpuVendorKey;
  /** Nominative word mark ("Apple", "NVIDIA"), or "GPU" for `other`. */
  vendorLabel: string;
  /** Model without the vendor word, e.g. "M5 Pro". Empty when unknown. */
  model: string;
  /** The adapter Chromium reports as active. At most one entry is `true`. */
  inUse: boolean;
}

export interface GpuInfoResult {
  vendor: string;
  device: string;
  encodeProfiles: string[];
  gpus?: GpuDeviceSummary[];
}

export const MAX_GPU_ENTRIES = 8;
export const MAX_GPU_MODEL_LENGTH = 96;
export const NO_HARDWARE_DETECTED = 'No hardware detected';

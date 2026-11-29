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

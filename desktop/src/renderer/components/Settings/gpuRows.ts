/**
 * Normalises a `gpu:getInfo` reply into display rows. Accepts the v38 shape (`gpus`)
 * and the pre-38 shape (`{vendor, device}` only), since a new SPA can run on an older
 * shell. Returns `null` for a reply that is not an object.
 */
import {
  GPU_VENDOR_KEYS,
  MAX_GPU_ENTRIES,
  MAX_GPU_MODEL_LENGTH,
  NO_HARDWARE_DETECTED,
  UNSAFE_TEXT,
  VENDOR_LABELS,
  type GpuDeviceSummary,
  type GpuVendorKey,
} from '../../../shared/gpuInfo';

const MAX_LABEL_LENGTH = 32;

/** A pre-38 shell names the vendor by its word mark; `other` has none to match. */
const LEGACY_VENDOR_KEYS = new Map<string, GpuVendorKey>(
  GPU_VENDOR_KEYS.filter((key) => key !== 'other').map(
    (key) => [VENDOR_LABELS[key].toLowerCase(), key] as const
  )
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const text = value.slice(0, 1024).replace(UNSAFE_TEXT, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(text).slice(0, max).join('').trim();
}

function isVendorKey(value: unknown): value is GpuVendorKey {
  return typeof value === 'string' && (GPU_VENDOR_KEYS as readonly string[]).includes(value);
}

export function toGpuRows(info: unknown): GpuDeviceSummary[] | null {
  if (!isRecord(info)) return null;

  if (Array.isArray(info.gpus)) {
    let inUseSeen = false;
    return info.gpus
      .slice(0, MAX_GPU_ENTRIES)
      .filter(isRecord)
      .map((entry) => {
        const inUse = entry.inUse === true && !inUseSeen;
        if (inUse) inUseSeen = true;
        return {
          vendorKey: isVendorKey(entry.vendorKey) ? entry.vendorKey : 'other',
          vendorLabel: cleanText(entry.vendorLabel, MAX_LABEL_LENGTH) || VENDOR_LABELS.other,
          model: cleanText(entry.model, MAX_GPU_MODEL_LENGTH),
          inUse,
        };
      });
  }

  // Pre-38 shell: one adapter, vendor possibly a driver string such as "ANGLE".
  const vendor = cleanText(info.vendor, MAX_LABEL_LENGTH);
  if (!vendor || vendor === NO_HARDWARE_DETECTED) return [];
  const vendorKey = LEGACY_VENDOR_KEYS.get(vendor.toLowerCase()) ?? 'other';
  const device = cleanText(info.device, MAX_GPU_MODEL_LENGTH);
  return [
    {
      vendorKey,
      vendorLabel: VENDOR_LABELS[vendorKey],
      model: /^Device 0x[0-9a-f]+$/i.test(device) ? '' : device,
      inUse: false,
    },
  ];
}

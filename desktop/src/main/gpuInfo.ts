/**
 * Pure summariser for `app.getGPUInfo('complete')` → the `gpu:getInfo` reply (IPC v38).
 *
 * Only the vendor key, a word-mark label, a cleaned model string and an in-use flag
 * leave main. PCI ids, revision, subsystem id, driver version and raw strings never do.
 * The vendor comes from the PCI vendor id alone: `driverVendor` reads "ANGLE" on
 * macOS and Windows, so it is never a name.
 */
import {
  MAX_GPU_ENTRIES,
  MAX_GPU_MODEL_LENGTH,
  NO_HARDWARE_DETECTED,
  type GpuDeviceSummary,
  type GpuInfoResult,
  type GpuVendorKey,
} from '../shared/gpuInfo';

const MAX_RAW_ENTRIES = 32;
/** Chromium reports one entry per encodable profile; a few dozen in practice. */
const MAX_RAW_PROFILES = 256;

const VENDOR_KEYS = new Map<number, GpuVendorKey>([
  [0x106b, 'apple'],
  [0x8086, 'intel'],
  [0x10de, 'nvidia'],
  [0x1002, 'amd'],
  [0x5143, 'qualcomm'],
  [0x4d4f4351, 'qualcomm'], // ACPI "QCOM", used by Windows on Snapdragon
  [0x13b5, 'arm'],
]);

const VENDOR_LABELS: Record<GpuVendorKey, string> = {
  apple: 'Apple',
  intel: 'Intel',
  nvidia: 'NVIDIA',
  amd: 'AMD',
  qualcomm: 'Qualcomm',
  arm: 'Arm',
  other: 'GPU',
};

/** Words a model string may start with for each vendor (stripped, since the badge names it). */
const VENDOR_WORDS: Record<GpuVendorKey, string[]> = {
  apple: ['Apple'],
  intel: ['Intel'],
  nvidia: ['NVIDIA'],
  amd: ['AMD', 'ATI'],
  qualcomm: ['Qualcomm'],
  arm: ['ARM'],
  other: [],
};

/**
 * Software, virtual and non-GPU adapters. 0x1022 is AMD's chipset vendor id, never a
 * GPU (AMD GPUs are 0x1002). Windows NPUs are enumerated by DXCore only, and Chromium
 * reads DXGI adapters, so they do not reach `gpuDevice` (not measured on hardware).
 */
const DENIED_VENDOR_IDS = new Set<number>([
  0x0000,
  0xffff,
  0x1414, // Microsoft Basic Render Driver / WARP
  0x15ad, // VMware
  0x1ae0, // Google (virtio-gpu under crosvm)
  0x1af4, // Red Hat virtio
  0x80ee, // VirtualBox
  0x1ab8, // Parallels
  0x1b36, // Red Hat QEMU
  0x1234, // QEMU bochs
  0x5853, // Xen
  0x1022, // AMD chipset
]);

export const VIDEO_CODEC_PROFILE_MIMES = new Map<number, string>([
  ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((profile) => [profile, 'video/H264'] as const),
  [11, 'video/VP8'],
  ...[12, 13, 14, 15].map((profile) => [profile, 'video/VP9'] as const),
  // Chromium 148 VideoCodecProfile: 19-22/27-28/37-38 are Dolby Vision, 23 is Theora.
  ...[16, 17, 18, 29, 30, 31, 32, 33, 34, 35, 36].map(
    (profile) => [profile, 'video/HEVC'] as const
  ),
  ...[24, 25, 26].map((profile) => [profile, 'video/AV1'] as const),
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function extractEncodeProfiles(info: unknown): string[] {
  if (!isRecord(info)) return [];
  const profiles = info.videoEncodeAcceleratorSupportedProfiles;
  if (profiles === undefined) return [];
  if (!Array.isArray(profiles)) {
    console.warn('[gpu:getInfo] unexpected videoEncodeAcceleratorSupportedProfiles shape');
    return [];
  }

  const mimes = new Set<string>();
  for (const entry of profiles.slice(0, MAX_RAW_PROFILES)) {
    const profile = isRecord(entry) ? entry.profile : entry;
    if (typeof profile !== 'number') continue;
    const mime = VIDEO_CODEC_PROFILE_MIMES.get(profile);
    if (mime) mimes.add(mime);
  }
  return [...mimes];
}

function vendorKeyForName(name: string): GpuVendorKey | null {
  const lower = name.trim().toLowerCase();
  if (lower === 'ati') return 'amd';
  for (const [key, words] of Object.entries(VENDOR_WORDS) as [GpuVendorKey, string[]][]) {
    if (words.some((word) => word.toLowerCase() === lower)) return key;
  }
  return null;
}

/** C0/C1, format (bidi, zero-width, tags), lone surrogates, line/paragraph separators. */
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
/** No PCI id or version may leave main, whatever format the driver string has. */
const ID_OR_VERSION = /0x[0-9a-f]{2}|\d\.\d/i;
const MESA_DRIVER_TUPLE = /\b(?:LLVM|DRM|ACO)\b/i;

/** Cleans a Chromium `deviceString` into a model name without its vendor word. */
export function modelFromDeviceString(deviceString: unknown, vendorKey: GpuVendorKey): string {
  if (typeof deviceString !== 'string') return '';
  let text = deviceString.slice(0, 512).replace(UNSAFE_TEXT, ' ').trim();

  // ANGLE (vendor, renderer, version) — the version may itself contain parentheses.
  const angle = /^ANGLE \((.*)\)$/s.exec(text);
  if (angle) {
    const inner = angle[1];
    const firstComma = inner.indexOf(', ');
    if (firstComma === -1) return '';
    const angleVendor = inner.slice(0, firstComma);
    const rest = inner.slice(firstComma + 2);
    const lastComma = rest.lastIndexOf(', ');
    text = lastComma === -1 ? rest : rest.slice(0, lastComma);
    const angleKey = vendorKeyForName(angleVendor);
    if (angleKey !== null && angleKey !== vendorKey) return '';
  }

  text = text
    .replace(/^ANGLE Metal Renderer:\s*/i, '')
    // ANGLE's Vulkan backend, "Vulkan 1.3.274 (<device> (0x…))", and Mesa Zink,
    // "zink Vulkan 1.3(<device> (NVIDIA_PROPRIETARY))".
    .replace(/^(?:zink\s+)?Vulkan\s+[\d.]+\s*\((.*)\)$/is, '$1')
    // A Vulkan driver id such as "(MESA_RADV)" or "(NVIDIA_PROPRIETARY)".
    .replace(/\([A-Z0-9]+_[A-Z0-9_]*\)/g, '')
    .replace(/Direct3D\w*\s+vs_\S+\s+ps_\S+\s*$/i, '')
    .replace(/\(0x[0-9a-f]+\)/gi, '')
    // Mesa radeonsi: "(radeonsi, navi31, LLVM 17.0.6, DRM 3.57, <kernel release>)".
    .replace(/\([^()]*\)/g, (group) => (MESA_DRIVER_TUPLE.test(group) ? '' : group))
    .trim()
    .replace(/^Mesa\s+/i, '');

  for (const word of VENDOR_WORDS[vendorKey]) {
    const pattern = new RegExp(String.raw`^${word}(?:\(R\)|®|\(TM\)|™)*(?:\s+|$)`, 'i');
    text = text.replace(pattern, '');
  }

  text = text.replace(/\s+/g, ' ').trim();
  // Fail closed: a format not handled above still cannot carry an id or version out.
  if (ID_OR_VERSION.test(text)) return '';
  return Array.from(text).slice(0, MAX_GPU_MODEL_LENGTH).join('').trim();
}

interface Candidate extends GpuDeviceSummary {
  rawIndex: number;
}

function compareForDisplay(a: Candidate, b: Candidate): number {
  if ((a.vendorKey === 'other') !== (b.vendorKey === 'other')) {
    return a.vendorKey === 'other' ? 1 : -1;
  }
  return a.vendorLabel.localeCompare(b.vendorLabel, 'en') || a.model.localeCompare(b.model, 'en');
}

/**
 * Returns `null` for a malformed root. Platforms where Chromium's adapter order is
 * the OS's own (darwin, win32) keep it; elsewhere entries sort by vendor then model.
 */
export function summarizeGpuInfo(info: unknown, platform: string): GpuInfoResult | null {
  if (!isRecord(info)) return null;
  const encodeProfiles = extractEncodeProfiles(info);
  const devices = info.gpuDevice; // read once: a getter must not answer twice
  const raw = Array.isArray(devices) ? devices.slice(0, MAX_RAW_ENTRIES) : [];

  const activeIndex = raw.findIndex((entry) => isRecord(entry) && entry.active === true);
  const candidates: Candidate[] = [];
  raw.forEach((entry, rawIndex) => {
    if (!isRecord(entry)) return;
    const vendorId = entry.vendorId;
    if (typeof vendorId !== 'number' || !Number.isSafeInteger(vendorId)) return;
    if (vendorId < 0 || vendorId > 0xffffffff) return;
    if (DENIED_VENDOR_IDS.has(vendorId) || entry.driverVendor === 'SwANGLE') return;
    const vendorKey = VENDOR_KEYS.get(vendorId) ?? 'other';
    candidates.push({
      vendorKey,
      vendorLabel: VENDOR_LABELS[vendorKey],
      model: modelFromDeviceString(entry.deviceString, vendorKey),
      inUse: rawIndex === activeIndex,
      rawIndex,
    });
  });

  const ordered =
    platform === 'darwin' || platform === 'win32'
      ? candidates
      : [...candidates].sort(compareForDisplay);
  const shown = ordered.slice(0, MAX_GPU_ENTRIES);
  const inUse = ordered.find((entry) => entry.inUse);
  if (inUse && !shown.includes(inUse)) shown[shown.length - 1] = inUse;

  const gpus = shown.map(({ vendorKey, vendorLabel, model, inUse: active }) => ({
    vendorKey,
    vendorLabel,
    model,
    inUse: active,
  }));
  if (gpus.length === 0) {
    return { vendor: NO_HARDWARE_DETECTED, device: '', encodeProfiles, gpus: [] };
  }
  const primary = gpus.find((entry) => entry.inUse) ?? gpus[0];
  return { vendor: primary.vendorLabel, device: primary.model, encodeProfiles, gpus };
}

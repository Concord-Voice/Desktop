/**
 * Settings > Audio & Video > Advanced > Codec & Hardware: every GPU the shell
 * detected, in the order main reports them, with the adapter Chromium uses
 * marked "In use". There is no picker: the operating system chooses which GPU
 * encodes video. Vendor badges are text only, never a logo or lookalike glyph.
 */
import React, { useMemo } from 'react';
import { useVideoSettingsStore, type GpuInfoStatus } from '../../stores/voice/videoSettingsStore';
import { NO_HARDWARE_DETECTED, type GpuDeviceSummary } from '../../../shared/gpuInfo';
import { toGpuRows } from './gpuRows';
import './GpuHardwareList.css';

export const GPU_HARDWARE_COPY = {
  pending: 'Detecting hardware…',
  accelerationOff: 'Hardware acceleration is off, so Concord encodes video in software.',
  unavailable: "Couldn't read graphics hardware information.",
  none: NO_HARDWARE_DETECTED,
  osChoosesMarked:
    'Your operating system chooses which GPU encodes video, so it may not be the one marked In use.',
  osChooses: 'Your operating system chooses which GPU encodes video.',
} as const;

export interface GpuHardwareListProps {
  /** Hardware acceleration as this session started with it, not the unsaved draft. */
  appliedHardwareAcceleration: boolean;
}

interface GpuListView {
  rows: GpuDeviceSummary[];
  note: string;
}

/** First match wins; `null` renders nothing. */
function gpuListView(
  status: GpuInfoStatus,
  appliedHardwareAcceleration: boolean,
  rows: GpuDeviceSummary[]
): GpuListView | null {
  if (status === 'unsupported') return null;
  if (status === 'pending') return { rows: [], note: GPU_HARDWARE_COPY.pending };
  if (!appliedHardwareAcceleration) return { rows, note: GPU_HARDWARE_COPY.accelerationOff };
  if (status === 'unavailable') return { rows: [], note: GPU_HARDWARE_COPY.unavailable };
  if (rows.length === 0) return { rows, note: GPU_HARDWARE_COPY.none };
  return {
    rows,
    note: rows.some((row) => row.inUse)
      ? GPU_HARDWARE_COPY.osChoosesMarked
      : GPU_HARDWARE_COPY.osChooses,
  };
}

/** Stable keys without the array index; two identical adapters stay distinct. */
function rowKeys(rows: GpuDeviceSummary[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = `${row.vendorKey}:${row.model}`;
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return `${base}:${occurrence}`;
  });
}

const GpuHardwareList: React.FC<GpuHardwareListProps> = ({ appliedHardwareAcceleration }) => {
  const gpuInfo = useVideoSettingsStore((s) => s.gpuInfo);
  const gpuInfoStatus = useVideoSettingsStore((s) => s.gpuInfoStatus);
  const detected = useMemo(() => toGpuRows(gpuInfo) ?? [], [gpuInfo]);

  const view = gpuListView(gpuInfoStatus, appliedHardwareAcceleration, detected);
  if (!view) return null;
  const keys = rowKeys(view.rows);

  return (
    <div className="settings-gpu">
      {view.rows.length > 0 && (
        <ul className="settings-gpu-list" aria-label="Detected graphics hardware">
          {view.rows.map((row, index) => (
            <li className="settings-gpu-item" key={keys[index]}>
              <span className="settings-gpu-badge" data-vendor={row.vendorKey}>
                <span className="settings-gpu-badge-text">{row.vendorLabel}</span>
              </span>
              {row.model && <span className="settings-gpu-model">{row.model}</span>}
              {row.inUse && (
                <span className="settings-gpu-in-use">
                  <span className="settings-gpu-badge-text">In use</span>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="settings-gpu-note">{view.note}</p>
    </div>
  );
};

export default GpuHardwareList;

import { render, screen } from '../../../test-utils';
import { vi } from 'vitest';
import GpuHardwareList, { GPU_HARDWARE_COPY } from '@/renderer/components/Settings/GpuHardwareList';
import {
  useVideoSettingsStore,
  type GpuInfoStatus,
} from '@/renderer/stores/voice/videoSettingsStore';
import { resetAllStores } from '../../../helpers/store-helpers';

type GpuInfoState = ReturnType<typeof useVideoSettingsStore.getState>['gpuInfo'];

const gpu = (over: Record<string, unknown> = {}) => ({
  vendorKey: 'nvidia',
  vendorLabel: 'NVIDIA',
  model: 'RTX 4090',
  inUse: false,
  ...over,
});

function setGpu(status: GpuInfoStatus, gpus?: unknown[]) {
  useVideoSettingsStore.setState({
    gpuInfoStatus: status,
    gpuInfo: (gpus === undefined
      ? null
      : { vendor: 'x', device: 'y', encodeProfiles: [], gpus }) as GpuInfoState,
  });
}

describe('GpuHardwareList', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('renders nothing when unsupported', () => {
    setGpu('unsupported', [gpu()]);
    const { container } = render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the detecting note while pending, even with acceleration off', () => {
    setGpu('pending');
    const { rerender } = render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(screen.getByText(GPU_HARDWARE_COPY.pending)).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    rerender(<GpuHardwareList appliedHardwareAcceleration={false} />);
    expect(screen.getByText(GPU_HARDWARE_COPY.pending)).toBeInTheDocument();
  });

  it('shows rows plus the acceleration-off note when hardware acceleration is off', () => {
    setGpu('ready', [gpu()]);
    render(<GpuHardwareList appliedHardwareAcceleration={false} />);
    expect(screen.getByText(GPU_HARDWARE_COPY.accelerationOff)).toBeInTheDocument();
    expect(screen.getByText('RTX 4090')).toBeInTheDocument();
  });

  it('acceleration-off wins over unavailable', () => {
    setGpu('unavailable');
    render(<GpuHardwareList appliedHardwareAcceleration={false} />);
    expect(screen.getByText(GPU_HARDWARE_COPY.accelerationOff)).toBeInTheDocument();
    expect(screen.queryByText(GPU_HARDWARE_COPY.unavailable)).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('shows the unavailable note and no rows when unavailable', () => {
    setGpu('unavailable');
    render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(screen.getByText(GPU_HARDWARE_COPY.unavailable)).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('shows "No hardware detected" when ready with no rows', () => {
    setGpu('ready', []);
    render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(screen.getByText(GPU_HARDWARE_COPY.none)).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('shows "No hardware detected" when ready and gpuInfo is null', () => {
    setGpu('ready');
    render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(screen.getByText(GPU_HARDWARE_COPY.none)).toBeInTheDocument();
  });

  it('marks only the in-use row and uses the osChoosesMarked note', () => {
    setGpu('ready', [
      gpu({ vendorKey: 'intel', vendorLabel: 'Intel', model: 'UHD 630' }),
      gpu({ inUse: true }),
    ]);
    render(<GpuHardwareList appliedHardwareAcceleration />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0].querySelector('.settings-gpu-in-use')).toBeNull();
    expect(items[1].querySelector('.settings-gpu-in-use')).toHaveTextContent('In use');
    expect(screen.getAllByText('In use')).toHaveLength(1);
    expect(screen.getByText(GPU_HARDWARE_COPY.osChoosesMarked)).toBeInTheDocument();
  });

  it('wraps the vendor label and the In use text in span.settings-gpu-badge-text', () => {
    setGpu('ready', [gpu({ inUse: true })]);
    const { container } = render(<GpuHardwareList appliedHardwareAcceleration />);
    const badge = container.querySelector('.settings-gpu-badge');
    const inUse = container.querySelector('.settings-gpu-in-use');
    expect(badge?.querySelector('span.settings-gpu-badge-text')).toHaveTextContent('NVIDIA');
    expect(inUse?.querySelector('span.settings-gpu-badge-text')).toHaveTextContent('In use');
    expect(badge?.textContent).toBe('NVIDIA');
    expect(inUse?.textContent).toBe('In use');
  });

  it('uses the plain-language unavailable copy', () => {
    expect(GPU_HARDWARE_COPY.unavailable).toBe("Couldn't read graphics hardware information.");
    setGpu('unavailable');
    render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(screen.getByText("Couldn't read graphics hardware information.")).toBeInTheDocument();
  });

  it('uses the osChooses note when no row is in use', () => {
    setGpu('ready', [gpu()]);
    render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(screen.getByText(GPU_HARDWARE_COPY.osChooses)).toBeInTheDocument();
    expect(screen.queryByText('In use')).not.toBeInTheDocument();
  });

  it('sets data-vendor per row and preserves input order', () => {
    setGpu('ready', [
      gpu({ vendorKey: 'amd', vendorLabel: 'AMD', model: 'RX 7900' }),
      gpu({ vendorKey: 'apple', vendorLabel: 'Apple', model: 'M5 Pro' }),
      gpu({ vendorKey: 'weird', vendorLabel: '', model: '' }),
    ]);
    render(<GpuHardwareList appliedHardwareAcceleration />);
    const items = screen.getAllByRole('listitem');
    const badges = items.map((li) => li.querySelector('.settings-gpu-badge'));
    expect(badges.map((b) => b?.getAttribute('data-vendor'))).toEqual(['amd', 'apple', 'other']);
    expect(badges.map((b) => b?.textContent)).toEqual(['AMD', 'Apple', 'GPU']);
    expect(items[2].querySelector('.settings-gpu-model')).toBeNull();
  });

  it('labels the list for assistive tech', () => {
    setGpu('ready', [gpu()]);
    render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(screen.getByRole('list', { name: 'Detected graphics hardware' })).toBeInTheDocument();
  });

  it('renders two identical adapters without a React key warning', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    setGpu('ready', [gpu(), gpu()]);
    render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('renders no svg', () => {
    setGpu('ready', [gpu({ inUse: true }), gpu({ vendorKey: 'apple', vendorLabel: 'Apple' })]);
    const { container } = render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(container.querySelector('svg')).toBeNull();
  });

  it('renders a pre-38 skew reply as one Intel row with no model', () => {
    useVideoSettingsStore.setState({
      gpuInfoStatus: 'ready',
      gpuInfo: { vendor: 'Intel', device: 'Device 0x3e9b', encodeProfiles: [] },
    });
    const { container } = render(<GpuHardwareList appliedHardwareAcceleration />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(container.querySelector('.settings-gpu-badge')).toHaveTextContent('Intel');
    expect(container.querySelector('.settings-gpu-badge')).toHaveAttribute('data-vendor', 'intel');
    expect(container.querySelector('.settings-gpu-model')).toBeNull();
    expect(screen.getByText(GPU_HARDWARE_COPY.osChooses)).toBeInTheDocument();
  });
});

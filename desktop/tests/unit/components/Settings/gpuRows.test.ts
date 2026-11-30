import { toGpuRows } from '@/renderer/components/Settings/gpuRows';

const entry = (over: Record<string, unknown> = {}) => ({
  vendorKey: 'nvidia',
  vendorLabel: 'NVIDIA',
  model: 'RTX 4090',
  inUse: false,
  ...over,
});

describe('toGpuRows', () => {
  describe('v38 gpus array', () => {
    it('passes a clean entry through unchanged', () => {
      expect(toGpuRows({ gpus: [entry({ inUse: true })] })).toEqual([
        { vendorKey: 'nvidia', vendorLabel: 'NVIDIA', model: 'RTX 4090', inUse: true },
      ]);
    });

    it('maps an unknown vendorKey to other', () => {
      expect(toGpuRows({ gpus: [entry({ vendorKey: 'matrox' })] })?.[0].vendorKey).toBe('other');
      expect(toGpuRows({ gpus: [entry({ vendorKey: 42 })] })?.[0].vendorKey).toBe('other');
    });

    it('strips control and bidi characters from vendorLabel', () => {
      const rows = toGpuRows({ gpus: [entry({ vendorLabel: 'NV\u0000I\u202EDIA\u2066' })] });
      expect(rows?.[0].vendorLabel).not.toMatch(/[\u0000-\u001f\u202E\u2066]/);
      expect(rows?.[0].vendorLabel.replace(/\s/g, '')).toBe('NVIDIA');
    });

    it('caps vendorLabel at 32 code points', () => {
      const rows = toGpuRows({ gpus: [entry({ vendorLabel: '😀'.repeat(50) })] });
      expect(Array.from(rows?.[0].vendorLabel ?? '')).toHaveLength(32);
    });

    it('falls back to GPU for an empty or non-string vendorLabel', () => {
      expect(toGpuRows({ gpus: [entry({ vendorLabel: '' })] })?.[0].vendorLabel).toBe('GPU');
      expect(toGpuRows({ gpus: [entry({ vendorLabel: '\u0000\u202E' })] })?.[0].vendorLabel).toBe(
        'GPU'
      );
      expect(toGpuRows({ gpus: [entry({ vendorLabel: 7 })] })?.[0].vendorLabel).toBe('GPU');
    });

    it('caps model at 96 code points', () => {
      const rows = toGpuRows({ gpus: [entry({ model: '😀'.repeat(200) })] });
      expect(Array.from(rows?.[0].model ?? '')).toHaveLength(96);
    });

    it('keeps only the first inUse:true entry', () => {
      const rows = toGpuRows({
        gpus: [entry({ inUse: false }), entry({ inUse: true }), entry({ inUse: true })],
      });
      expect(rows?.map((r) => r.inUse)).toEqual([false, true, false]);
    });

    it('treats non-boolean inUse as false', () => {
      expect(toGpuRows({ gpus: [entry({ inUse: 'true' })] })?.[0].inUse).toBe(false);
    });

    it('slices more than 8 entries to 8', () => {
      const gpus = Array.from({ length: 12 }, (_, i) => entry({ model: `M${i}` }));
      const rows = toGpuRows({ gpus });
      expect(rows).toHaveLength(8);
      expect(rows?.[7].model).toBe('M7');
    });

    it('drops non-object entries', () => {
      const rows = toGpuRows({ gpus: [null, 'x', 1, [], entry()] });
      expect(rows).toHaveLength(1);
    });

    it('returns [] for an empty gpus array', () => {
      expect(toGpuRows({ gpus: [] })).toEqual([]);
    });
  });

  describe('pre-38 reply', () => {
    it('maps a known vendor with an opaque device id to a row with no model', () => {
      expect(toGpuRows({ vendor: 'NVIDIA', device: 'Device 0x2206', encodeProfiles: [] })).toEqual([
        { vendorKey: 'nvidia', vendorLabel: 'NVIDIA', model: '', inUse: false },
      ]);
    });

    it('maps a driver string such as ANGLE to other/GPU', () => {
      expect(toGpuRows({ vendor: 'ANGLE', device: 'Device 0x0' })).toEqual([
        { vendorKey: 'other', vendorLabel: 'GPU', model: '', inUse: false },
      ]);
    });

    it('keeps a real device name and canonicalises the label', () => {
      expect(toGpuRows({ vendor: 'ARM', device: 'Mali-G78' })).toEqual([
        { vendorKey: 'arm', vendorLabel: 'Arm', model: 'Mali-G78', inUse: false },
      ]);
    });

    it('returns [] for the no-hardware sentinel', () => {
      expect(toGpuRows({ vendor: 'No hardware detected', device: '' })).toEqual([]);
    });

    it('returns [] for an empty vendor', () => {
      expect(toGpuRows({ vendor: '', device: '' })).toEqual([]);
      expect(toGpuRows({})).toEqual([]);
    });
  });

  it.each([null, undefined, 'x', 1, []])('returns null for non-object %j', (value) => {
    expect(toGpuRows(value)).toBeNull();
  });
});

describe('toGpuRows: invisible characters and surrogates', () => {
  const INVISIBLE: Array<[string, string]> = [
    ['U+200B', '\u200B'],
    ['U+200C', '\u200C'],
    ['U+200D', '\u200D'],
    ['U+2060', '\u2060'],
    ['U+2064', '\u2064'],
    ['U+206E', '\u206E'],
    ['U+00AD', '\u00AD'],
    ['U+FE0F', '\uFE0F'],
    ['U+E0041', '\u{E0041}'],
    ['U+180E', '\u180E'],
    ['U+3164', '\u3164'],
    ['U+FFF9', '\uFFF9'],
  ];
  const loneSurrogate = (text: string) =>
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

  it.each(['model', 'vendorLabel'])(
    'leaves no lone surrogate in %s after the 1024 slice',
    (field) => {
      const rows = toGpuRows({ gpus: [entry({ [field]: ' '.repeat(1023) + '\u{1F600}' })] });
      const value = field === 'model' ? rows?.[0].model : rows?.[0].vendorLabel;
      expect(loneSurrogate(value ?? '')).toBe(false);
    }
  );

  it.each(INVISIBLE)('removes %s from model and vendorLabel', (_name, ch) => {
    const rows = toGpuRows({
      gpus: [entry({ model: `M5${ch}Pro`, vendorLabel: `NV${ch}IDIA` })],
    });
    expect(rows?.[0].model).not.toContain(ch);
    expect(rows?.[0].vendorLabel).not.toContain(ch);
    expect(rows?.[0].model.replace(/\s/g, '')).toBe('M5Pro');
    expect(rows?.[0].vendorLabel.replace(/\s/g, '')).toBe('NVIDIA');
  });
});

// @vitest-environment jsdom
//
// Preload bridge for the call pop-out (contract 43, ADR 0053): `electron.pip`.
//
// Lives beside `preloadCaptureBridge.test.ts` and, like it, imports the real `preload.ts`
// with `electron` mocked: the bridge closures are inline in the `exposeInMainWorld`
// literal. Main decides admission; this file pins only what the bridge sends and returns.
import { describe, expect, it, vi } from 'vitest';

const { mockExposeInMainWorld, mockIpcRenderer } = vi.hoisted(() => ({
  mockExposeInMainWorld: vi.fn(),
  mockIpcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
    send: vi.fn(),
    sendSync: vi.fn(() => null),
  },
}));

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: mockExposeInMainWorld },
  ipcRenderer: mockIpcRenderer,
  webFrame: { setZoomFactor: vi.fn() },
}));

interface PipBridgeShape {
  setAlwaysOnTop(id: string, flag: boolean): Promise<boolean>;
  returnToCall(id: string): Promise<boolean>;
}

async function loadApi(): Promise<Record<string, unknown> & { pip: PipBridgeShape }> {
  vi.resetModules();
  mockExposeInMainWorld.mockClear();
  mockIpcRenderer.invoke.mockReset();
  mockIpcRenderer.on.mockClear();

  await import('../../../src/preload/preload');

  const call = mockExposeInMainWorld.mock.calls.find((c) => c[0] === 'electron');
  expect(call, 'contextBridge.exposeInMainWorld("electron", ...) was never called').toBeDefined();
  const api = call?.[1] as Record<string, unknown> & { pip: PipBridgeShape };
  expect(api.pip, 'electron.pip is not exposed').toBeDefined();
  return api;
}

describe('preload electron.pip', () => {
  it.each([true, false])(
    'setAlwaysOnTop invokes pip:setAlwaysOnTop with exactly { id, flag: %s }',
    async (flag) => {
      const { pip } = await loadApi();
      mockIpcRenderer.invoke.mockResolvedValue(true);

      await expect(pip.setAlwaysOnTop('call', flag)).resolves.toBe(true);

      expect(mockIpcRenderer.invoke.mock.calls).toStrictEqual([
        ['pip:setAlwaysOnTop', { id: 'call', flag }],
      ]);
    }
  );

  it('returnToCall invokes pip:return with exactly { id }', async () => {
    const { pip } = await loadApi();
    mockIpcRenderer.invoke.mockResolvedValue(true);

    await expect(pip.returnToCall('call')).resolves.toBe(true);

    expect(mockIpcRenderer.invoke.mock.calls).toStrictEqual([['pip:return', { id: 'call' }]]);
  });

  it('returns main’s refusal as false from both methods', async () => {
    const { pip } = await loadApi();
    mockIpcRenderer.invoke.mockResolvedValue(false);

    await expect(pip.setAlwaysOnTop('screen-user-a', true)).resolves.toBe(false);
    await expect(pip.returnToCall('call')).resolves.toBe(false);
  });

  it('passes an IPC failure on to the caller', async () => {
    const { pip } = await loadApi();
    mockIpcRenderer.invoke.mockRejectedValue(new Error('ipc failed'));

    await expect(pip.setAlwaysOnTop('call', true)).rejects.toThrow('ipc failed');
    await expect(pip.returnToCall('call')).rejects.toThrow('ipc failed');
  });

  it('exposes no other pop-out method', async () => {
    const api = await loadApi();
    expect(Object.keys(api.pip).sort()).toEqual(['returnToCall', 'setAlwaysOnTop']);
    // Control: a method that is still on the bridge is visible to the same check.
    expect(api).toHaveProperty('quitApp');
    for (const removed of [
      'openPipWindow',
      'closePipWindow',
      'setPipAlwaysOnTop',
      'onPipClosed',
      'onPipOpened',
      'getPipSession',
    ]) {
      expect(api).not.toHaveProperty(removed);
    }
  });

  it('registers no pip:opened or pip:closed listener', async () => {
    await loadApi();
    const channels = mockIpcRenderer.on.mock.calls.map((c) => c[0] as string);
    // Control: preload does register listeners while it is evaluated.
    expect(channels.length).toBeGreaterThan(0);
    expect(channels).not.toContain('pip:opened');
    expect(channels).not.toContain('pip:closed');
  });
});

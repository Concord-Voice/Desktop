import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireSupportedVersion } from '@/renderer/services/system/signInVersionCheck';
import {
  captureRuntimeServerSelection,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import { _resetClientVersionCache } from '@/renderer/utils/runtime/clientVersion';
import { useAttestationFailureStore } from '@/renderer/stores/auth/attestationFailureStore';

const originalElectron = globalThis.electron;
const fetchMock = vi.fn<typeof fetch>();

const answer = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

function runApp(version: string) {
  _resetClientVersionCache();
  globalThis.electron = { getVersion: async () => version } as typeof globalThis.electron;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  useAttestationFailureStore.setState({ visible: false });
  runApp('0.6.4');
});

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.electron = originalElectron;
  _resetClientVersionCache();
  useAttestationFailureStore.setState({ visible: false });
});

describe('requireSupportedVersion', () => {
  it('refuses an app below the minimum and opens the update screen', async () => {
    answer({ minVersion: '0.7.0' });
    const selection = captureRuntimeServerSelection();

    await expect(requireSupportedVersion(selection)).rejects.toThrow('newer version');

    expect(fetchMock).toHaveBeenCalledWith(`${selection.apiBase}/api/v1/client/config`, {
      cache: 'no-store',
      signal: expect.any(AbortSignal),
    });
    expect(useAttestationFailureStore.getState()).toMatchObject({
      visible: true,
      code: 'CLIENT_VERSION_TOO_OLD',
      requiredMinVersion: '0.7.0',
    });
  });

  it.each([
    ['the exact minimum', { minVersion: '0.6.4' }],
    ['a newer app', { minVersion: '0.6.0' }],
    ['no minimum', { minVersion: '' }],
  ])('passes with %s', async (_name, body) => {
    answer(body);
    await expect(requireSupportedVersion(captureRuntimeServerSelection())).resolves.toBeUndefined();
    expect(useAttestationFailureStore.getState().visible).toBe(false);
  });

  it('passes when the app does not know its own version', async () => {
    runApp('');
    answer({ minVersion: '0.7.0' });
    await expect(requireSupportedVersion(captureRuntimeServerSelection())).resolves.toBeUndefined();
  });

  it('refuses when the server cannot be reached', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(requireSupportedVersion(captureRuntimeServerSelection())).rejects.toThrow(
      'Could not check'
    );
  });

  it('blames the server change, not the old server, after a switch', async () => {
    const selection = captureRuntimeServerSelection();
    answer({ minVersion: '0.7.0' });
    const check = requireSupportedVersion(selection);
    setRuntimeServerBase('https://server-b.example');
    await expect(check).rejects.toThrow('Server selection changed');
    expect(useAttestationFailureStore.getState().visible).toBe(false);
  });

  it.each([
    ['an error', { error: 'rate limited' }, 429],
    ['a missing route', {}, 404],
    ['an unusable body', { minVersion: 7 }, 200],
    ['a malformed minimum', { minVersion: 'v9.0.0' }, 200],
  ])('refuses on %s from the server', async (_name, body, status) => {
    answer(body, status);
    await expect(requireSupportedVersion(captureRuntimeServerSelection())).rejects.toThrow(
      'Could not check'
    );
    expect(useAttestationFailureStore.getState().visible).toBe(false);
  });
});

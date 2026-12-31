import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useConnectionsCatalog } from '@/renderer/hooks/useConnectionsCatalog';
import type { ConnectionCatalogEntry } from '@/shared/connectionCatalog';
import { SAAS_SERVICE_ID, type ServiceId } from '@/shared/connectionIdentity';

const SELF_HOST_ID = 'selfhost-0123456789abcdef' as ServiceId;

const baseEntry: ConnectionCatalogEntry = {
  serviceId: SELF_HOST_ID,
  kind: 'selfhost',
  origin: 'https://voice.example.com',
  displayName: 'Example Voice',
  label: null,
  isLive: false,
  isForeground: false,
  persistence: 'remembered',
  hasActiveSession: false,
  pendingE2EEUnlock: false,
  authRequired: false,
  addedAt: '2026-12-29T00:00:00.000Z',
  reachability: null,
};

describe('useConnectionsCatalog (Desktop#88)', () => {
  const list = vi.fn();
  const open = vi.fn();
  const checkReachability = vi.fn();
  const setLabel = vi.fn();
  const clearSignIn = vi.fn();
  const forget = vi.fn();
  const activate = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    list.mockResolvedValue({ status: 'ok', entries: [baseEntry] });
    open.mockResolvedValue({ status: 'opened', serviceId: SELF_HOST_ID });
    checkReachability.mockResolvedValue({
      status: 'ok',
      serviceId: SELF_HOST_ID,
      cached: false,
      reachability: {
        status: 'reachable',
        checkedAt: '2026-12-29T00:00:00.000Z',
        nextAllowedAt: 0,
      },
    });
    setLabel.mockResolvedValue({ status: 'ok', serviceId: SELF_HOST_ID });
    clearSignIn.mockResolvedValue({ status: 'ok', serviceId: SELF_HOST_ID });
    forget.mockResolvedValue({ status: 'ok', serviceId: SELF_HOST_ID });
    activate.mockResolvedValue(true);

    Object.assign(globalThis.electron ?? {}, {
      connection: {
        whoAmI: () => null,
        create: vi.fn(),
        activate,
        onGenerationChanged: vi.fn(() => () => undefined),
        preferenceScope: vi.fn(),
        list,
        open,
        checkReachability,
        setLabel,
        clearSignIn,
        forget,
      },
    });
  });

  it('degrades safely when contract v50 methods are absent', async () => {
    Object.assign(globalThis.electron ?? {}, {
      connection: undefined,
    });
    const { result } = renderHook(() => useConnectionsCatalog());
    expect(result.current.supported).toBe(false);
    expect(result.current.loading).toBe(false);

    await act(async () => {
      expect(await result.current.openConnection(SELF_HOST_ID)).toBe(false);
      await result.current.checkReachability(SELF_HOST_ID);
      expect(await result.current.setLabel(SELF_HOST_ID, 'x')).toBe(false);
      expect(await result.current.clearSignIn(SELF_HOST_ID)).toBe(false);
      expect(await result.current.forgetConnection(SELF_HOST_ID)).toBe(false);
      expect(await result.current.joinConcordVoice()).toBe(false);
    });
  });

  it('handles refresh success, rejection, and thrown error', async () => {
    const { result } = renderHook(() => useConnectionsCatalog());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.entries).toEqual([baseEntry]);
    expect(result.current.errorMessage).toBe('');

    list.mockResolvedValueOnce({ status: 'rejected', reason: 'not-foreground' });
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.errorMessage).toMatch(/Bring this connection to the front/i);

    list.mockResolvedValueOnce({ status: 'rejected', reason: 'unknown-code' });
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.errorMessage).toMatch(/Could not update this connection/i);

    list.mockRejectedValueOnce(new Error('ipc down'));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.errorMessage).toMatch(/Could not load saved connections/i);
  });

  it('handles checkReachability uncached, cached, rejected, and thrown', async () => {
    const { result } = renderHook(() => useConnectionsCatalog());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.checkReachability(SELF_HOST_ID);
    });
    expect(result.current.statusMessage).toBe('Reachable.');
    expect(result.current.entries[0]?.reachability?.status).toBe('reachable');

    checkReachability.mockResolvedValueOnce({
      status: 'ok',
      serviceId: SELF_HOST_ID,
      cached: true,
      reachability: {
        status: 'offline',
        checkedAt: '2026-12-29T00:01:00.000Z',
        nextAllowedAt: 0,
      },
    });
    await act(async () => {
      await result.current.checkReachability(SELF_HOST_ID);
    });
    expect(result.current.statusMessage).toMatch(/Offline.*recent check/i);

    checkReachability.mockResolvedValueOnce({ status: 'rejected', reason: 'not-approved' });
    await act(async () => {
      await result.current.checkReachability(SELF_HOST_ID);
    });
    expect(result.current.errorMessage).toMatch(/no longer approved/i);

    checkReachability.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      await result.current.checkReachability(SELF_HOST_ID);
    });
    expect(result.current.errorMessage).toMatch(/Could not check server reachability/i);
  });

  it('handles openConnection opened, rejected, and thrown', async () => {
    const { result } = renderHook(() => useConnectionsCatalog());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      expect(await result.current.openConnection(SELF_HOST_ID)).toBe(true);
    });
    expect(result.current.statusMessage).toBe('Connection opened.');

    open.mockResolvedValueOnce({ status: 'rejected', reason: 'limit' });
    await act(async () => {
      expect(await result.current.openConnection(SELF_HOST_ID)).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/maximum 4 open at once/i);

    open.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      expect(await result.current.openConnection(SELF_HOST_ID)).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/Could not open this connection/i);
  });

  it('handles setLabel saved, cleared, rejected, and thrown', async () => {
    const { result } = renderHook(() => useConnectionsCatalog());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      expect(await result.current.setLabel(SELF_HOST_ID, 'Studio')).toBe(true);
    });
    expect(result.current.statusMessage).toBe('Label saved on this device.');

    await act(async () => {
      expect(await result.current.setLabel(SELF_HOST_ID, null)).toBe(true);
    });
    expect(result.current.statusMessage).toBe('Label cleared.');

    setLabel.mockResolvedValueOnce({ status: 'rejected', reason: 'write-failed' });
    await act(async () => {
      expect(await result.current.setLabel(SELF_HOST_ID, 'Studio')).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/Could not save the label on this device/i);

    setLabel.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      expect(await result.current.setLabel(SELF_HOST_ID, 'Studio')).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/Could not save the label/i);
  });

  it('handles clearSignIn ok, rejected, and thrown', async () => {
    const { result } = renderHook(() => useConnectionsCatalog());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      expect(await result.current.clearSignIn(SELF_HOST_ID)).toBe(true);
    });
    expect(result.current.statusMessage).toMatch(/Remembered sign-in cleared/i);

    clearSignIn.mockResolvedValueOnce({ status: 'rejected', reason: 'busy' });
    await act(async () => {
      expect(await result.current.clearSignIn(SELF_HOST_ID)).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/already in progress/i);

    clearSignIn.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      expect(await result.current.clearSignIn(SELF_HOST_ID)).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/Could not clear the saved sign-in/i);
  });

  it('handles forgetConnection ok, cancelled, rejected, and thrown', async () => {
    const { result } = renderHook(() => useConnectionsCatalog());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      expect(await result.current.forgetConnection(SELF_HOST_ID)).toBe(true);
    });
    expect(result.current.statusMessage).toMatch(/Connection forgotten/i);

    forget.mockResolvedValueOnce({ status: 'rejected', reason: 'cancelled' });
    await act(async () => {
      expect(await result.current.forgetConnection(SELF_HOST_ID)).toBe(false);
    });
    expect(result.current.statusMessage).toBe('Forget connection cancelled.');
    expect(result.current.errorMessage).toBe('');

    forget.mockResolvedValueOnce({ status: 'rejected', reason: 'revoke-failed' });
    await act(async () => {
      expect(await result.current.forgetConnection(SELF_HOST_ID)).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/Could not remove this server approval/i);

    forget.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      expect(await result.current.forgetConnection(SELF_HOST_ID)).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/Could not forget this connection/i);
  });

  it('handles joinConcordVoice true, false, and thrown', async () => {
    const { result } = renderHook(() => useConnectionsCatalog());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      expect(await result.current.joinConcordVoice()).toBe(true);
    });
    expect(activate).toHaveBeenCalledWith(SAAS_SERVICE_ID);
    expect(result.current.statusMessage).toMatch(/Switched to Concord Voice/i);

    activate.mockResolvedValueOnce(false);
    await act(async () => {
      expect(await result.current.joinConcordVoice()).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/Could not switch to Concord Voice/i);

    activate.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      expect(await result.current.joinConcordVoice()).toBe(false);
    });
    expect(result.current.errorMessage).toMatch(/Could not switch to Concord Voice/i);
  });
});

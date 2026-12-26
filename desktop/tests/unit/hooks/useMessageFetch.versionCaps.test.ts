import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { E2EEKeyUnavailableError } from '@/renderer/services/e2ee/e2eeErrors';
import type { MessageWithStatus } from '@/renderer/types/chat';

const mockApiFetch = vi.fn();
const mockSafeJson = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  safeJson: (...args: unknown[]) => mockSafeJson(...args),
}));

const mockGetChannelKey = vi.fn();
const mockGetChannelKeyByVersion = vi.fn();
const mockGetChannelKeyVersion = vi.fn(() => 0);
const mockGetHighestSeenKeyVersion = vi.fn(() => 0);
const mockDecryptWithKey = vi.fn();
const mockDecryptForChannel = vi.fn();
const mockDecryptForChannelWithVersion = vi.fn();
const mockOperationGuard = { assertCurrent: vi.fn() };

vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    get isInitialized() {
      return true;
    },
    createChannelOperationGuard: () => mockOperationGuard,
    getChannelKey: (...args: unknown[]) => mockGetChannelKey(...args),
    getChannelKeyByVersion: (...args: unknown[]) => mockGetChannelKeyByVersion(...args),
    getChannelKeyVersion: (...args: unknown[]) => mockGetChannelKeyVersion(...args),
    getHighestSeenKeyVersion: (...args: unknown[]) => mockGetHighestSeenKeyVersion(...args),
    decryptWithKey: (...args: unknown[]) => mockDecryptWithKey(...args),
    decryptForChannel: (...args: unknown[]) => mockDecryptForChannel(...args),
    decryptForChannelWithVersion: (...args: unknown[]) => mockDecryptForChannelWithVersion(...args),
    invalidateChannelKey: vi.fn(),
    revokeChannelAccess: vi.fn(),
  },
}));

import { useMessageFetch } from '@/renderer/hooks/messaging/useMessageFetch';

function makeMessage(id: string, keyVersion: number): MessageWithStatus {
  return {
    id,
    channel_id: 'ch-caps',
    user_id: 'u-1',
    content: `ct-${id}`,
    key_version: keyVersion,
    created_at: '2026-12-01T00:00:00Z',
    user: { id: 'u-1', username: 'alice' },
  } as MessageWithStatus;
}

describe('useMessageFetch versioned key caps and pending retry bounds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    useAuthStore.setState({ isAuthenticated: true });
    mockGetChannelKeyVersion.mockReturnValue(0);
    mockGetHighestSeenKeyVersion.mockReturnValue(0);
    mockGetChannelKey.mockResolvedValue({} as CryptoKey);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('caps distinct versioned key pre-fetches per page at 5 and does not re-fetch failed v>1 per message', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => makeMessage(`m-${i}`, 2 + i));
    mockApiFetch.mockResolvedValueOnce({ ok: true, status: 200 });
    mockSafeJson.mockResolvedValueOnce({ messages });
    mockGetChannelKeyByVersion.mockRejectedValue(new E2EEKeyUnavailableError('NO_KEY_YET', false));

    const { result } = renderHook(() => useMessageFetch('ch-caps', 'channel'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.isLoading).toBe(false);
    expect(mockGetChannelKeyByVersion).toHaveBeenCalledTimes(5);
    expect(mockDecryptForChannelWithVersion).not.toHaveBeenCalled();
    const stored = useChatStore.getState().messagesByChannel.get('ch-caps') ?? [];
    expect(stored).toHaveLength(20);
    expect(stored.every((m) => m.decryptFailed && !m.pendingKeys)).toBe(true);
  });

  it('does not loop-refetch history on a cached current key when a pending row waits on a different epoch', async () => {
    vi.useFakeTimers();
    mockGetChannelKeyVersion.mockReturnValue(1);
    mockGetHighestSeenKeyVersion.mockReturnValue(1);
    mockGetChannelKeyByVersion.mockRejectedValue(new E2EEKeyUnavailableError('NO_KEY_YET', true));

    const messages = [makeMessage('m-pending', 3)];
    mockApiFetch.mockResolvedValue({ ok: true, status: 200 });
    mockSafeJson.mockResolvedValue({ messages });

    renderHook(() => useMessageFetch('ch-caps', 'channel'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const fetchesAfterInitial = mockApiFetch.mock.calls.length;
    expect(fetchesAfterInitial).toBe(1);
    mockGetChannelKey.mockClear();

    // Advance well past 12 ticks (12 * 5s = 60s) to confirm the retry cap stops polling.
    for (let i = 0; i < 15; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
    }

    expect(mockApiFetch).toHaveBeenCalledTimes(fetchesAfterInitial);
    expect(mockGetChannelKey).not.toHaveBeenCalled();
  });

  it('stops polling immediately when all pending rows are above the warm-channel ceiling', async () => {
    vi.useFakeTimers();
    mockGetChannelKeyVersion.mockReturnValue(1);
    mockGetHighestSeenKeyVersion.mockReturnValue(1);

    const messages = [makeMessage('m-high', 999)];
    useChatStore
      .getState()
      .setMessages('ch-caps', [{ ...messages[0], content: '', pendingKeys: true }]);
    mockApiFetch.mockResolvedValue({ ok: true, status: 200 });
    mockSafeJson.mockResolvedValue({ messages });

    renderHook(() => useMessageFetch('ch-caps', 'channel'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    mockGetChannelKey.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(mockGetChannelKeyByVersion).not.toHaveBeenCalled();
    expect(mockGetChannelKey).not.toHaveBeenCalled();
  });
});

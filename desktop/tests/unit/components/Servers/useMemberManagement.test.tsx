import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { MemberManagementApiError } from '@/renderer/components/Servers/memberManagementApi';

type MemberManagementModule = typeof import('@/renderer/components/Servers/memberManagementApi');

const { fetchMemberManagement } = vi.hoisted(() => ({ fetchMemberManagement: vi.fn() }));
vi.mock('@/renderer/components/Servers/memberManagementApi', async (importOriginal) => ({
  ...(await importOriginal<MemberManagementModule>()),
  fetchMemberManagement,
}));
import { useMemberManagement } from '@/renderer/components/Servers/useMemberManagement';

beforeEach(() => {
  resetAllStores();
  useUserStore.getState().setUser({ id: 'actor-1', username: 'actor' });
  fetchMemberManagement.mockReset();
});
describe('useMemberManagement', () => {
  it('does not issue a private metadata request for an unsupported server', async () => {
    const { result } = renderHook(() => useMemberManagement('server-1', false));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toMatchObject({ metadata: null, unavailable: true, error: false });
    expect(fetchMemberManagement).not.toHaveBeenCalled();
  });
  it.each([403, 404, 501])('treats compatibility refusal %s as unavailable', async (status) => {
    fetchMemberManagement.mockRejectedValue(new MemberManagementApiError(status));
    const { result } = renderHook(() => useMemberManagement('server-1', true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toMatchObject({ metadata: null, unavailable: true, error: false });
  });
  it('keeps server failures retryable instead of labeling them unsupported', async () => {
    fetchMemberManagement.mockRejectedValue(new MemberManagementApiError(500));
    const { result } = renderHook(() => useMemberManagement('server-1', true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toMatchObject({ metadata: null, unavailable: false, error: true });
  });
});

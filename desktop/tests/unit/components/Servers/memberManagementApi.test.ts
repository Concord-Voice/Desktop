import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { apiFetch, safeJson } from '@/renderer/services/system/apiClient';
import {
  confirmMemberPrune,
  fetchMemberManagement,
  getMemberPruneStatus,
  MemberManagementApiError,
  previewMemberPrune,
} from '@/renderer/components/Servers/memberManagementApi';

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn(),
  apiPath: (pieces: TemplateStringsArray, ...values: unknown[]) =>
    pieces.reduce((path, piece, index) => path + piece + (values[index] ?? ''), ''),
  safeJson: vi.fn(),
}));

const apiFetchMock = vi.mocked(apiFetch);
const safeJsonMock = vi.mocked(safeJson);
const response = (status = 200) => ({ ok: status >= 200 && status < 300, status }) as Response;
const management = {
  server_time: '2026-12-26T12:00:00.000Z',
  can_view_activity: true,
  prune_bases: ['server_activity'],
  coverage: {
    server_activity: {
      observed_since: '2026-01-01T00:00:00.000Z',
      fresh_until: '2026-12-26T12:01:00.000Z',
      periods: ['7d', '30d'],
    },
  },
  members: [
    {
      user_id: 'user-1',
      joined_at: '2026-01-02T00:00:00.000Z',
      account_created_at: '2025-01-02T00:00:00.000Z',
      last_server_activity_at: '2026-11-01T00:00:00.000Z',
    },
  ],
};

beforeEach(() => {
  resetAllStores();
  vi.clearAllMocks();
  apiFetchMock.mockResolvedValue(response());
});
afterEach(() => vi.restoreAllMocks());

describe('member management API contract', () => {
  it('normalizes the private management supplement and keeps absent activity nullable', async () => {
    safeJsonMock.mockResolvedValue(management);
    await expect(fetchMemberManagement('server-1')).resolves.toMatchObject({
      serverTime: management.server_time,
      canViewActivity: true,
      pruneBases: ['server_activity'],
      members: [
        {
          userId: 'user-1',
          lastVisibleOnlineAt: null,
          lastServerActivityAt: '2026-11-01T00:00:00.000Z',
        },
      ],
    });
    expect(apiFetchMock).toHaveBeenCalledWith('/api/v1/servers/server-1/member-management', {
      signal: undefined,
    });
  });
  it.each([
    undefined,
    { ...management.coverage.server_activity, periods: ['unknown'] },
    { ...management.coverage.server_activity, observed_since: 'bad date' },
    {
      ...management.coverage.server_activity,
      observed_since: management.coverage.server_activity.fresh_until,
    },
    { ...management.coverage.server_activity, fresh_until: management.server_time },
  ])('omits advertised pruning without valid coverage (%j)', async (server_activity) => {
    safeJsonMock.mockResolvedValue({ ...management, coverage: { server_activity } });
    await expect(fetchMemberManagement('server-1')).resolves.toMatchObject({
      pruneBases: [],
      coverage: {},
      members: [{ userId: 'user-1' }],
    });
  });
  it('keeps only covered criteria, including valid observation without a complete period', async () => {
    safeJsonMock.mockResolvedValue({
      ...management,
      prune_bases: ['server_activity', 'visible_online'],
      coverage: { visible_online: { ...management.coverage.server_activity, periods: [] } },
    });
    await expect(fetchMemberManagement('server-1')).resolves.toMatchObject({
      pruneBases: ['visible_online'],
      coverage: { visible_online: { periods: [] } },
    });
  });
  it('does not accept malformed timestamps or unknown prune bases as management evidence', async () => {
    safeJsonMock.mockResolvedValue({
      ...management,
      prune_bases: ['server_activity', 'unsafe_basis'],
      members: [{ ...management.members[0], joined_at: 'not-a-date' }],
    });
    await expect(fetchMemberManagement('server-1')).rejects.toMatchObject<MemberManagementApiError>(
      { status: 502 }
    );
  });
  it('accepts an omitted preview display name and uses the handle as the UI fallback', async () => {
    safeJsonMock.mockResolvedValue({
      preview_id: 'preview-1',
      basis: 'server_activity',
      period: '7d',
      cutoff: '2026-12-19T12:00:00.000Z',
      expires_at: '2026-12-26T12:05:00.000Z',
      eligible_total: 1,
      excluded: { protected: 0, unknown: 0, recent: 0 },
      candidates: [
        {
          user_id: 'user-1',
          username: 'handle',
          joined_at: '2024-01-01T00:00:00.000Z',
          observed_at: '2025-01-01T00:00:00.000Z',
        },
      ],
    });
    await expect(previewMemberPrune('server-1', 'server_activity', '7d')).resolves.toMatchObject({
      candidates: [{ userId: 'user-1', username: 'handle', displayName: null }],
    });
  });

  it('rejects malformed duplicate preview candidates as an unavailable server response', async () => {
    safeJsonMock.mockResolvedValue({
      preview_id: 'preview-1',
      basis: 'server_activity',
      period: '7d',
      cutoff: '2026-12-19T12:00:00.000Z',
      expires_at: '2026-12-26T12:05:00.000Z',
      eligible_total: 2,
      excluded: { protected: 0, unknown: 0, recent: 0 },
      candidates: Array.from({ length: 2 }, () => ({
        user_id: 'same',
        username: 'handle',
        joined_at: '2024-01-01T00:00:00.000Z',
        observed_at: '2025-01-01T00:00:00.000Z',
      })),
    });
    await expect(previewMemberPrune('server-1', 'server_activity', '7d')).rejects.toMatchObject({
      status: 502,
    });
  });

  it('rejects receipt counts that do not exactly describe the result outcomes', async () => {
    safeJsonMock.mockResolvedValue({
      preview_id: 'preview-1',
      status: 'completed',
      results: [{ user_id: 'user-1', outcome: 'removed' }],
      counts: { removed: 2 },
    });
    await expect(confirmMemberPrune('server-1', 'preview-1', ['user-1'])).rejects.toMatchObject({
      status: 502,
    });
  });

  it('sends exactly the requested preview criterion and confirms only the explicit target subset', async () => {
    safeJsonMock
      .mockResolvedValueOnce({
        preview_id: 'preview-1',
        basis: 'server_activity',
        period: '30d',
        cutoff: '2026-11-26T12:00:00.000Z',
        expires_at: '2026-12-26T12:05:00.000Z',
        eligible_total: 2,
        excluded: { protected: 1, unknown: 3, recent: 2 },
        candidates: [
          {
            user_id: 'user-1',
            username: 'a',
            display_name: null,
            joined_at: '2024-01-01T00:00:00.000Z',
            observed_at: '2025-01-01T00:00:00.000Z',
          },
        ],
      })
      .mockResolvedValueOnce({
        preview_id: 'preview-1',
        status: 'completed',
        results: [{ user_id: 'user-1', outcome: 'delivery_pending' }],
        counts: { delivery_pending: 1 },
      });
    await previewMemberPrune('server-1', 'server_activity', '30d');
    await confirmMemberPrune('server-1', 'preview-1', ['user-1']);
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/v1/servers/server-1/member-prune/preview',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ basis: 'server_activity', period: '30d' }),
      })
    );
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/v1/servers/server-1/member-prune/confirm',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ preview_id: 'preview-1', user_ids: ['user-1'] }),
      })
    );
  });
  it('preserves a partial outcome receipt after a recoverable transport interruption', async () => {
    safeJsonMock.mockResolvedValue({
      preview_id: 'preview-1',
      status: 'processing',
      results: [
        { user_id: 'user-1', outcome: 'removed' },
        { user_id: 'user-2', outcome: 'unconfirmed' },
      ],
      counts: { removed: 1, unconfirmed: 1 },
    });
    await expect(getMemberPruneStatus('server-1', 'preview-1')).resolves.toMatchObject({
      status: 'processing',
      counts: { removed: 1, unconfirmed: 1 },
    });
  });
  it.each([403, 404, 409, 500])(
    'surfaces server refusal %s without inventing a response',
    async (status) => {
      apiFetchMock.mockResolvedValue(response(status));
      await expect(previewMemberPrune('server-1', 'visible_online', '7d')).rejects.toMatchObject({
        status,
      });
    }
  );
});

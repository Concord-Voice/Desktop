import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import MemberPruneDialog from '@/renderer/components/Servers/MemberPruneDialog';
import type { MemberManagementMetadata } from '@/renderer/components/Servers/memberManagementApi';

type MemberManagementModule = typeof import('@/renderer/components/Servers/memberManagementApi');

const { previewMemberPrune, confirmMemberPrune, getMemberPruneStatus } = vi.hoisted(() => ({
  previewMemberPrune: vi.fn(),
  confirmMemberPrune: vi.fn(),
  getMemberPruneStatus: vi.fn(),
}));
vi.mock('@/renderer/components/Servers/memberManagementApi', async (importOriginal) => ({
  ...(await importOriginal<MemberManagementModule>()),
  previewMemberPrune,
  confirmMemberPrune,
  getMemberPruneStatus,
}));

const metadata: MemberManagementMetadata = {
  serverTime: '2026-12-26T12:00:00.000Z',
  canViewActivity: true,
  pruneBases: ['server_activity', 'visible_online'],
  coverage: {
    server_activity: {
      observedSince: '2025-01-01T00:00:00.000Z',
      freshUntil: '2026-12-26T12:01:00.000Z',
      periods: ['7d', '30d', '90d'],
    },
    visible_online: {
      observedSince: '2025-06-01T00:00:00.000Z',
      freshUntil: '2026-12-26T12:01:00.000Z',
      periods: ['7d'],
    },
  },
  members: [],
};
const preview = {
  previewId: 'preview-1',
  basis: 'server_activity' as const,
  period: '30d' as const,
  cutoff: '2026-11-26T12:00:00.000Z',
  expiresAt: '2026-12-26T12:05:00.000Z',
  eligibleTotal: 3,
  excluded: { protected: 2, unknown: 4, recent: 1 },
  candidates: [
    {
      userId: 'person-1',
      username: 'alpha',
      displayName: 'Alpha Name',
      joinedAt: '2020-01-01T00:00:00.000Z',
      observedAt: '2025-01-01T00:00:00.000Z',
    },
    {
      userId: 'person-2',
      username: 'beta',
      displayName: null,
      joinedAt: '2020-01-01T00:00:00.000Z',
      observedAt: '2025-02-01T00:00:00.000Z',
    },
  ],
};

beforeEach(() => {
  resetAllStores();
  vi.clearAllMocks();
});
afterEach(() => vi.restoreAllMocks());
const open = (props: Partial<React.ComponentProps<typeof MemberPruneDialog>> = {}) =>
  render(
    <MemberPruneDialog
      serverId="server-1"
      metadata={metadata}
      isOpen
      onClose={vi.fn()}
      {...props}
    />
  );

describe('MemberPruneDialog', () => {
  it('starts as a preview-only workflow and never derives a removal scope from roster metadata', () => {
    open();
    expect(screen.getByRole('button', { name: 'Preview members' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Remove \d+ members?/ })).not.toBeInTheDocument();
    expect(
      screen.getByText(/Removing a member keeps their messages and files/)
    ).toBeInTheDocument();
  });

  it('opens on a criterion with usable history and explains a shorter observation window', () => {
    open({
      metadata: {
        ...metadata,
        coverage: {
          ...metadata.coverage,
          server_activity: {
            observedSince: metadata.serverTime,
            freshUntil: '2026-12-26T12:01:00.000Z',
            periods: [],
          },
        },
      },
    });
    expect(screen.getByLabelText('Criterion')).toHaveValue('visible_online');
    expect(screen.getByLabelText('Inactive for')).toHaveValue('7d');
    expect(screen.getByRole('button', { name: 'Preview members' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Criterion'), { target: { value: 'server_activity' } });
    expect(screen.getByText(/No period has enough continuous history yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview members' })).toBeDisabled();
  });

  it('selects the only supported seven-day period when switching to that basis', () => {
    open();
    fireEvent.change(screen.getByLabelText('Criterion'), { target: { value: 'visible_online' } });
    expect(screen.getByLabelText('Inactive for')).toHaveValue('7d');
    expect(screen.getByRole('option', { name: '7 days' })).toBeEnabled();
    expect(screen.getByRole('option', { name: '30 days' })).toBeDisabled();
  });

  it('discards a preview and selection when its criterion or period changes', async () => {
    previewMemberPrune.mockResolvedValue(preview);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview members' }));
    await screen.findByText('Alpha Name');
    fireEvent.click(screen.getByRole('checkbox', { name: /Alpha Name/ }));
    expect(screen.getByRole('button', { name: 'Remove 1 member' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Criterion'), { target: { value: 'visible_online' } });
    expect(screen.getByRole('button', { name: 'Preview members' })).toBeInTheDocument();
    expect(screen.queryByText('Alpha Name')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove 1 member/ })).not.toBeInTheDocument();
  });

  it('sends only explicit selected candidates and does not reveal user identifiers in the review', async () => {
    previewMemberPrune.mockResolvedValue(preview);
    confirmMemberPrune.mockResolvedValue({
      previewId: 'preview-1',
      status: 'completed',
      results: [{ userId: 'person-1', outcome: 'removed' }],
      counts: { removed: 1 },
    });
    const onComplete = vi.fn();
    open({ onComplete });
    fireEvent.click(screen.getByRole('button', { name: 'Preview members' }));
    await screen.findByText('Alpha Name');
    fireEvent.click(screen.getByRole('checkbox', { name: /Alpha Name/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1 member' }));
    await waitFor(() =>
      expect(confirmMemberPrune).toHaveBeenCalledWith(
        'server-1',
        'preview-1',
        ['person-1'],
        expect.any(AbortSignal)
      )
    );
    expect(await screen.findByText('Pruning is complete.')).toBeInTheDocument();
    expect(screen.queryByText('person-1')).not.toBeInTheDocument();
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it('requires an explicit status check after a confirmation interruption and never automatically repeats removal', async () => {
    previewMemberPrune.mockResolvedValue(preview);
    confirmMemberPrune.mockRejectedValue(new Error('network interrupted'));
    getMemberPruneStatus.mockResolvedValue({
      previewId: 'preview-1',
      status: 'processing',
      results: [{ userId: 'person-1', outcome: 'unconfirmed' }],
      counts: { unconfirmed: 1 },
    });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview members' }));
    await screen.findByText('Alpha Name');
    fireEvent.click(screen.getByRole('checkbox', { name: /Alpha Name/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1 member' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/result is unknown/i);
    expect(getMemberPruneStatus).not.toHaveBeenCalled();
    expect(confirmMemberPrune).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
    expect(await screen.findByText('Pruning is still being confirmed.')).toBeInTheDocument();
    expect(getMemberPruneStatus).toHaveBeenCalledTimes(1);
    expect(confirmMemberPrune).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
  });

  it('returns to review with no selection when the server still has an unconfirmed preview', async () => {
    previewMemberPrune.mockResolvedValue(preview);
    confirmMemberPrune.mockRejectedValue(new Error('request interrupted'));
    getMemberPruneStatus.mockResolvedValue({
      previewId: 'preview-1',
      status: 'preview',
      results: [],
      counts: {},
    });
    const onComplete = vi.fn();
    open({ onComplete });
    fireEvent.click(screen.getByRole('button', { name: 'Preview members' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Alpha Name/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1 member' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Check status' }));
    expect(
      await screen.findByText(/server still shows this preview as unconfirmed/i)
    ).toBeInTheDocument();
    expect(screen.queryByText('Pruning is still being confirmed.')).not.toBeInTheDocument();
    const candidate = screen.getByRole('checkbox', { name: /Alpha Name/ });
    expect(candidate).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Remove 0 members' })).toBeDisabled();
    fireEvent.click(candidate);
    expect(screen.getByRole('button', { name: 'Remove 1 member' })).toBeEnabled();
    expect(confirmMemberPrune).toHaveBeenCalledOnce();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('shows an unknown result as an unresolved state when both confirmation and receipt recovery fail', async () => {
    previewMemberPrune.mockResolvedValue(preview);
    confirmMemberPrune.mockRejectedValue(new Error('network interrupted'));
    getMemberPruneStatus.mockRejectedValue(new Error('status unavailable'));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview members' }));
    await screen.findByText('Alpha Name');
    fireEvent.click(screen.getByRole('checkbox', { name: /Alpha Name/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1 member' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/result is unknown/i);
    expect(getMemberPruneStatus).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/still unavailable/i);
    expect(confirmMemberPrune).toHaveBeenCalledTimes(1);
    expect(getMemberPruneStatus).toHaveBeenCalledTimes(1);
  });
});

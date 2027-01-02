import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MemberList from '@/renderer/components/Members/MemberList';
import { ModalProvider } from '@/renderer/components/ui/ModalContext';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useMemberStore, type ServerMember } from '@/renderer/stores/chat/memberStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { resetAllStores } from '../../../helpers/store-helpers';

const SERVER_ID = '11111111-1111-4111-8111-111111111111';
const CH_1 = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const CH_2 = 'a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2';

const ALICE: ServerMember = {
  user_id: 'u-alice',
  username: 'alice',
  role: 'owner',
  joined_at: '2026-01-01T00:00:00Z',
  roles: [],
};

const BOB: ServerMember = {
  user_id: 'u-bob',
  username: 'bob',
  role: 'member',
  joined_at: '2026-01-01T00:00:00Z',
  roles: [],
};

describe('MemberList channel scope', () => {
  const fetchMembers = vi.fn();
  const fetchChannelMembers = vi.fn();
  const fetchRoles = vi.fn();

  beforeEach(() => {
    resetAllStores();
    fetchMembers.mockReset().mockResolvedValue(undefined);
    fetchChannelMembers.mockReset().mockResolvedValue(undefined);
    fetchRoles.mockReset().mockResolvedValue(true);

    useUserStore.setState({ user: { id: 'u-alice', username: 'alice' } as never });
    useServerStore.setState({
      activeServerId: SERVER_ID,
      servers: [{ id: SERVER_ID, name: 'Test', owner_id: 'u-alice' } as never],
    });
    useChannelStore.setState({ activeChannelId: CH_1 });
    usePermissionStore.setState({
      fetchRoles,
      channelMembersCapability: { [SERVER_ID]: true },
    });
    useMemberStore.setState({
      members: [ALICE, BOB],
      membersServerId: SERVER_ID,
      memberListScope: 'channel',
      channelMembersByChannel: { [CH_1]: [ALICE] },
      onlineUserIds: new Set(['u-alice', 'u-bob']),
      userStatuses: new Map([
        ['u-alice', 'online'],
        ['u-bob', 'online'],
      ]),
      fetchMembers,
      fetchChannelMembers,
    });
  });

  const renderMemberList = (props?: { compact?: boolean }) =>
    render(
      <ModalProvider>
        <MemberList {...props} />
      </ModalProvider>
    );

  it('shows only channel viewers by default and toggles to all members', () => {
    renderMemberList();

    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.queryByText('bob')).not.toBeInTheDocument();

    const allButton = screen.getByRole('button', { name: 'All' });
    fireEvent.click(allButton);

    expect(allButton).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.getByText('bob')).toBeInTheDocument();
  });

  it('fetches viewers when shifting channel focus to an uncached channel', () => {
    const { rerender } = renderMemberList();
    expect(fetchChannelMembers).not.toHaveBeenCalled();

    useChannelStore.setState({ activeChannelId: CH_2 });
    rerender(
      <ModalProvider>
        <MemberList />
      </ModalProvider>
    );

    expect(fetchChannelMembers).toHaveBeenCalledExactlyOnceWith(CH_2, SERVER_ID);
  });

  it('supports scope toggle in compact mode', () => {
    renderMemberList({ compact: true });

    const toggle = screen.getByRole('button', {
      name: 'Showing channel members — switch to all server members',
    });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle);
    expect(useMemberStore.getState().memberListScope).toBe('all');
  });

  it('falls back to all server members and hides toggle when capability is absent', () => {
    usePermissionStore.setState({ channelMembersCapability: {} });
    renderMemberList();

    expect(screen.queryByRole('group', { name: 'Member list scope' })).not.toBeInTheDocument();
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.getByText('bob')).toBeInTheDocument();
  });

  it('shows empty state and error retry for channel-scoped view', () => {
    useMemberStore.setState({
      channelMembersByChannel: { [CH_1]: [] },
      channelMembersLoading: false,
      channelMembersError: null,
    });
    const { rerender } = renderMemberList();
    expect(screen.getByText('No members with channel access')).toBeInTheDocument();

    useMemberStore.setState({ channelMembersError: 'Channel not found or access denied' });
    rerender(
      <ModalProvider>
        <MemberList />
      </ModalProvider>
    );
    expect(screen.getByText('Channel not found or access denied')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fetchChannelMembers).toHaveBeenCalledWith(CH_1, SERVER_ID);
  });
});

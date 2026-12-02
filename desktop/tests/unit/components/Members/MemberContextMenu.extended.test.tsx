import { render, screen, fireEvent, act } from '../../../test-utils';
import MemberContextMenu from '@/renderer/components/Members/MemberContextMenu';
import { mockMember, mockMember2 } from '../../../mocks/fixtures';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import { useFriendStore } from '@/renderer/stores/chat/friendStore';
import { ADMIN_PERMISSIONS } from '@/renderer/utils/policy/permissions';
import { resetAllStores } from '../../../helpers/store-helpers';
import type { Role } from '@/renderer/types/server';
import { ESCALATION_ERROR } from '@/renderer/components/Permissions/anyRankRefusal';

vi.mock('@/renderer/services/system/friendEligibility', () => ({
  // Defaults matter: a bare vi.fn() returns undefined and the hook does
  // fetchEligibility(id).then(...), which would throw for every test in this
  // file rather than only the ones that care about eligibility.
  fetchEligibility: vi.fn().mockResolvedValue('eligible'),
  peekEligibility: vi.fn().mockReturnValue('eligible'),
}));
import { fetchEligibility, peekEligibility } from '@/renderer/services/system/friendEligibility';
const mockFetchEligibility = fetchEligibility as ReturnType<typeof vi.fn>;
const mockPeekEligibility = peekEligibility as ReturnType<typeof vi.fn>;

const SERVER_ID = 'server-1';
const OWNER_USER_ID = 'user-1';

const mockRoles: Role[] = [
  {
    id: 'role-admin',
    server_id: SERVER_ID,
    name: 'Admin',
    color: '#FF0000',
    position: 2,
    permissions: '0',
    is_default: false,
    is_managed: false,
    display_separately: true,
    mentionable: false,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  },
  {
    id: 'role-mod',
    server_id: SERVER_ID,
    name: 'Moderator',
    color: '#00FF00',
    position: 1,
    permissions: '0',
    is_default: false,
    is_managed: false,
    display_separately: false,
    mentionable: false,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  },
  {
    id: 'role-everyone',
    server_id: SERVER_ID,
    name: '@everyone',
    position: 0,
    permissions: '0',
    is_default: true,
    is_managed: true,
    display_separately: false,
    mentionable: false,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  },
];

describe('MemberContextMenu — extended coverage', () => {
  const mockOnClose = vi.fn();
  const mockOnViewProfile = vi.fn();
  const mockOnBan = vi.fn();
  const mockOnKick = vi.fn();

  const defaultProps = {
    member: mockMember2,
    position: { x: 100, y: 100 },
    serverId: SERVER_ID,
    ownerUserId: OWNER_USER_ID,
    onClose: mockOnClose,
    onViewProfile: mockOnViewProfile,
    onBan: mockOnBan,
    onKick: mockOnKick,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchEligibility.mockResolvedValue('eligible');
    mockPeekEligibility.mockReturnValue('eligible');
    vi.useFakeTimers();
    resetAllStores();
    usePermissionStore.setState({
      serverPermissions: { [SERVER_ID]: ADMIN_PERMISSIONS },
      serverRoles: { [SERVER_ID]: mockRoles },
    });
    useUserStore.setState({ user: { id: OWNER_USER_ID, username: 'testuser' } as never });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('role assignment via RBAC', () => {
    it('renders the context menu for a member', () => {
      render(<MemberContextMenu {...defaultProps} />);
      expect(
        screen.getByText(mockMember2.display_name || mockMember2.username)
      ).toBeInTheDocument();
    });

    it('calls assignRole when clicking an unassigned role', async () => {
      const mockAssign = vi.fn().mockResolvedValue({ ok: true });
      usePermissionStore.setState({
        serverPermissions: { [SERVER_ID]: ADMIN_PERMISSIONS },
        serverRoles: { [SERVER_ID]: mockRoles },
        assignRole: mockAssign,
      });

      render(<MemberContextMenu {...defaultProps} />);
      fireEvent.click(screen.getByText('Assign Role'));

      await act(async () => {
        fireEvent.click(screen.getByText('Admin'));
      });

      expect(mockAssign).toHaveBeenCalledWith(SERVER_ID, mockMember2.user_id, 'role-admin');
    });

    it('calls unassignRole when clicking an already-assigned role', async () => {
      const mockUnassign = vi.fn().mockResolvedValue({ ok: true });
      usePermissionStore.setState({
        serverPermissions: { [SERVER_ID]: ADMIN_PERMISSIONS },
        serverRoles: { [SERVER_ID]: mockRoles },
        unassignRole: mockUnassign,
      });

      const memberWithRole = {
        ...mockMember2,
        roles: [{ role_id: 'role-admin', role_name: 'Admin', position: 2 }],
      };

      render(<MemberContextMenu {...defaultProps} member={memberWithRole} />);
      fireEvent.click(screen.getByText('Assign Role'));

      await act(async () => {
        fireEvent.click(screen.getByText('Admin'));
      });

      expect(mockUnassign).toHaveBeenCalledWith(SERVER_ID, mockMember2.user_id, 'role-admin');
    });

    it('refetches members after successful role assignment', async () => {
      const mockAssign = vi.fn().mockResolvedValue({ ok: true });
      const mockFetchMembers = vi.fn().mockResolvedValue(undefined);
      usePermissionStore.setState({
        serverPermissions: { [SERVER_ID]: ADMIN_PERMISSIONS },
        serverRoles: { [SERVER_ID]: mockRoles },
        assignRole: mockAssign,
      });
      useMemberStore.setState({ fetchMembers: mockFetchMembers });

      render(<MemberContextMenu {...defaultProps} />);
      fireEvent.click(screen.getByText('Assign Role'));

      await act(async () => {
        fireEvent.click(screen.getByText('Admin'));
      });

      expect(mockAssign).toHaveBeenCalledWith(SERVER_ID, mockMember2.user_id, 'role-admin');
      expect(mockFetchMembers).toHaveBeenCalledWith(SERVER_ID);
    });

    describe('when the server does not apply the toggle', () => {
      const ESCALATION_COPY =
        'You can only give someone a role whose permissions you hold yourself, including its "any rank" settings.';
      const refused = (status: number, body: unknown) => ({
        ok: false,
        kind: 'refused',
        status,
        body,
        context: { accountId: 'acct-1' },
      });

      function setup(assignRole: unknown, unassignRole?: unknown) {
        const mockFetchMembers = vi.fn().mockResolvedValue(undefined);
        usePermissionStore.setState({
          serverPermissions: { [SERVER_ID]: ADMIN_PERMISSIONS },
          serverRoles: { [SERVER_ID]: mockRoles },
          assignRole: assignRole as never,
          ...(unassignRole ? { unassignRole: unassignRole as never } : {}),
        });
        useMemberStore.setState({ fetchMembers: mockFetchMembers });
        return mockFetchMembers;
      }

      const clickRole = async (name: string) => {
        await act(async () => {
          fireEvent.click(screen.getByText(name));
        });
      };

      // Mutant: the escalation branch removed from describeAssignRefusal.
      it('says why on the escalation and keeps the menu open', async () => {
        const fetchMembers = setup(
          vi.fn().mockResolvedValue(refused(403, { error: ESCALATION_ERROR }))
        );
        render(<MemberContextMenu {...defaultProps} />);
        fireEvent.click(screen.getByText('Assign Role'));

        await clickRole('Admin');

        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent(ESCALATION_COPY);
        expect(alert).toHaveClass('ctx-enforcement-alert');
        expect(alert).not.toHaveTextContent(ESCALATION_ERROR);
        expect(mockOnClose).not.toHaveBeenCalled();
        expect(fetchMembers).not.toHaveBeenCalled();
      });

      it('gives the generic add copy for another refusal', async () => {
        setup(vi.fn().mockResolvedValue(refused(403, { error: 'Missing permission' })));
        render(<MemberContextMenu {...defaultProps} />);
        fireEvent.click(screen.getByText('Assign Role'));

        await clickRole('Admin');

        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't add the role. Try again.");
        expect(screen.queryByText('Missing permission')).not.toBeInTheDocument();
      });

      it('gives the generic add copy for a network failure', async () => {
        setup(vi.fn().mockResolvedValue({ ok: false, kind: 'network' }));
        render(<MemberContextMenu {...defaultProps} />);
        fireEvent.click(screen.getByText('Assign Role'));

        await clickRole('Admin');

        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't add the role. Try again.");
      });

      // Mutant: the op passed as 'assign' for a removal.
      it('gives the remove copy, never the escalation copy, when a removal is refused', async () => {
        setup(vi.fn(), vi.fn().mockResolvedValue(refused(403, { error: ESCALATION_ERROR })));
        const memberWithRole = {
          ...mockMember2,
          roles: [{ role_id: 'role-admin', role_name: 'Admin', position: 2 }],
        };
        render(<MemberContextMenu {...defaultProps} member={memberWithRole} />);
        fireEvent.click(screen.getByText('Assign Role'));

        await clickRole('Admin');

        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent("Couldn't remove the role. Try again.");
        expect(alert).not.toHaveTextContent('any rank');
      });

      // Mutant: the alert never cleared at the start of a toggle.
      it('clears the alert on the next toggle', async () => {
        const assign = vi
          .fn()
          .mockResolvedValueOnce(refused(403, { error: ESCALATION_ERROR }))
          .mockImplementationOnce(() => new Promise(() => {}));
        setup(assign);
        render(<MemberContextMenu {...defaultProps} />);
        fireEvent.click(screen.getByText('Assign Role'));

        await clickRole('Admin');
        expect(screen.getByRole('alert')).toBeInTheDocument();

        await clickRole('Moderator');

        expect(assign).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      });

      it('replaces the alert when the next toggle is refused too', async () => {
        const assign = vi
          .fn()
          .mockResolvedValueOnce(refused(403, { error: ESCALATION_ERROR }))
          .mockResolvedValueOnce(refused(404, { error: 'Not found' }));
        setup(assign);
        render(<MemberContextMenu {...defaultProps} />);
        fireEvent.click(screen.getByText('Assign Role'));

        await clickRole('Admin');
        await clickRole('Moderator');

        const alerts = screen.getAllByRole('alert');
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toHaveTextContent("Couldn't add the role. Try again.");
      });

      // Mutant: fetchMembers skipped on success, or the alert set on success.
      it('refetches and shows no alert on success', async () => {
        const fetchMembers = setup(vi.fn().mockResolvedValue({ ok: true }));
        render(<MemberContextMenu {...defaultProps} />);
        fireEvent.click(screen.getByText('Assign Role'));

        await clickRole('Admin');

        expect(fetchMembers).toHaveBeenCalledWith(SERVER_ID);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      });
    });

    it('shows "No roles available" when server has no assignable roles', () => {
      usePermissionStore.setState({
        serverPermissions: { [SERVER_ID]: ADMIN_PERMISSIONS },
        serverRoles: {
          [SERVER_ID]: [mockRoles[2]], // Only @everyone (is_default)
        },
      });
      render(<MemberContextMenu {...defaultProps} />);
      fireEvent.click(screen.getByText('Assign Role'));
      expect(screen.getByText('No roles available')).toBeInTheDocument();
    });

    it('resets togglingRoleId after failure', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const mockAssign = vi.fn().mockRejectedValue(new Error('Network error'));
      usePermissionStore.setState({
        serverPermissions: { [SERVER_ID]: ADMIN_PERMISSIONS },
        serverRoles: { [SERVER_ID]: mockRoles },
        assignRole: mockAssign,
      });

      render(<MemberContextMenu {...defaultProps} />);
      fireEvent.click(screen.getByText('Assign Role'));

      await act(async () => {
        fireEvent.click(screen.getByText('Admin'));
      });

      // Should not be stuck in "Updating..." state
      expect(screen.queryByText('Updating...')).not.toBeInTheDocument();
      consoleSpy.mockRestore();
    });
  });

  describe('display name fallback', () => {
    it('shows username when display_name is empty', () => {
      const memberNoDisplay = { ...mockMember2, display_name: '' };
      render(<MemberContextMenu {...defaultProps} member={memberNoDisplay} />);
      expect(screen.getByText('testuser2')).toBeInTheDocument();
    });
  });

  describe('Ban and Kick', () => {
    it('hides Ban when targeting the owner', () => {
      render(<MemberContextMenu {...defaultProps} member={mockMember} />);
      expect(screen.queryByText('Ban')).not.toBeInTheDocument();
    });

    it('hides Kick when targeting the owner', () => {
      render(<MemberContextMenu {...defaultProps} member={mockMember} />);
      expect(screen.queryByText('Kick')).not.toBeInTheDocument();
    });

    it('Ban button is enabled and calls onBan', () => {
      render(<MemberContextMenu {...defaultProps} />);
      const banBtn = screen.getByText('Ban').closest('button')!;
      expect(banBtn).not.toBeDisabled();
      fireEvent.click(banBtn);
      expect(mockOnBan).toHaveBeenCalledWith(mockMember2);
    });

    it('Kick button is enabled and calls onKick', () => {
      render(<MemberContextMenu {...defaultProps} />);
      const kickBtn = screen.getByText('Kick').closest('button')!;
      expect(kickBtn).not.toBeDisabled();
      fireEvent.click(kickBtn);
      expect(mockOnKick).toHaveBeenCalledWith(mockMember2);
    });
  });

  describe('Send DM', () => {
    it('calls openDM on click', async () => {
      const mockOpenDM = vi.fn().mockResolvedValue({ id: 'dm-1' });
      useDMStore.setState({ openDM: mockOpenDM } as never);

      render(<MemberContextMenu {...defaultProps} />);

      await act(async () => {
        fireEvent.click(screen.getByText('Send DM'));
      });

      expect(mockOpenDM).toHaveBeenCalledWith(mockMember2.user_id);
      expect(mockOnClose).toHaveBeenCalled();
    });

    it('handles openDM error gracefully', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const mockOpenDM = vi.fn().mockRejectedValue(new Error('DM blocked'));
      useDMStore.setState({ openDM: mockOpenDM } as never);

      render(<MemberContextMenu {...defaultProps} />);

      await act(async () => {
        fireEvent.click(screen.getByText('Send DM'));
      });

      expect(consoleSpy).toHaveBeenCalledWith('Failed to open DM:', expect.any(String));
      expect(mockOnClose).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });

  describe('Friend Request', () => {
    it('calls sendRequest on click', async () => {
      const mockSendRequest = vi.fn().mockResolvedValue(undefined);
      useFriendStore.setState({ sendRequest: mockSendRequest } as never);

      render(<MemberContextMenu {...defaultProps} />);

      await act(async () => {
        fireEvent.click(screen.getByText('Send Friend Request'));
      });

      expect(mockSendRequest).toHaveBeenCalledWith(mockMember2.user_id);
      expect(mockOnClose).toHaveBeenCalled();
    });

    it('handles sendRequest error gracefully', async () => {
      // After #226 the menu delegates to the shared useFriendRequestState hook,
      // which captures the rejection in its own state rather than logging to
      // console. The menu's contract here is narrower: it fires the send and
      // closes without throwing. The error surfaces on the profile-card
      // surface (which keeps the hook mounted), not the transient menu.
      const mockSendRequest = vi.fn().mockRejectedValue(new Error('Already sent'));
      useFriendStore.setState({ sendRequest: mockSendRequest } as never);

      render(<MemberContextMenu {...defaultProps} />);

      await act(async () => {
        fireEvent.click(screen.getByText('Send Friend Request'));
      });

      expect(mockSendRequest).toHaveBeenCalled();
      expect(mockOnClose).toHaveBeenCalled();
    });
  });
});

// ── #1241: freeze-at-open ────────────────────────────────────────────────────

describe('MemberContextMenu — eligibility freeze-at-open (#1241)', () => {
  const props = {
    member: mockMember2,
    position: { x: 0, y: 0 },
    serverId: SERVER_ID,
    ownerUserId: OWNER_USER_ID,
    onClose: vi.fn(),
    onViewProfile: vi.fn(),
    onBan: vi.fn(),
    onKick: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    usePermissionStore.setState({
      serverPermissions: { [SERVER_ID]: ADMIN_PERMISSIONS },
      serverRoles: { [SERVER_ID]: mockRoles },
    });
    useUserStore.setState({ user: { id: OWNER_USER_ID, username: 'testuser' } as never });
  });

  // A row that appears in an already-painted menu is a layout shift, a
  // focus-order mutation (WCAG 2.4.3), and invisible to a screen reader that
  // already announced the item count (4.1.3). The verdict is frozen at open.
  it('does not change its item set after the verdict resolves', async () => {
    mockPeekEligibility.mockReturnValue('pending');
    let resolveVerdict!: (v: string) => void;
    mockFetchEligibility.mockReturnValue(
      new Promise((r) => {
        resolveVerdict = r as (v: string) => void;
      })
    );

    const { rerender } = render(<MemberContextMenu {...props} />);
    const before = screen.getAllByRole('button').length;
    expect(screen.getByText('Send Friend Request')).toBeInTheDocument();

    await act(async () => {
      resolveVerdict('ineligible');
    });
    rerender(<MemberContextMenu {...props} />);

    expect(screen.getAllByRole('button')).toHaveLength(before);
    expect(screen.getByText('Send Friend Request')).toBeInTheDocument();
  });

  // Degrade open is only for an UNRESOLVED verdict. A menu opened with the
  // answer already cached must honour it at paint.
  it('honours a warm ineligible verdict at open', () => {
    mockPeekEligibility.mockReturnValue('ineligible');
    mockFetchEligibility.mockResolvedValue('ineligible');
    render(<MemberContextMenu {...props} />);
    expect(screen.queryByText('Send Friend Request')).not.toBeInTheDocument();
  });

  it('shows the item on a warm eligible verdict', () => {
    mockPeekEligibility.mockReturnValue('eligible');
    mockFetchEligibility.mockResolvedValue('eligible');
    render(<MemberContextMenu {...props} />);
    expect(screen.getByText('Send Friend Request')).toBeInTheDocument();
  });
});

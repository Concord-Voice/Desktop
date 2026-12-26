import { within } from '@testing-library/react';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { installTopLayerEmulation, SettingsStandIn } from '../../../helpers/topLayerEmulation';
import { render, screen, fireEvent } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import MemberListPanel from '@/renderer/components/Servers/MemberListPanel';
import { vi } from 'vitest';
import type { ServerMember } from '@/renderer/stores/chat/memberStore';
import type { Role } from '@/renderer/types/server';
import { prefetchEligibility } from '@/renderer/services/system/friendEligibility';
import * as clipboard from '@/renderer/utils/ui/clipboard';
import { openForeignModal } from '../../../helpers/foreignModal';

// Mock heavy child dependencies so right-click surfaces a simple test double
vi.mock('@/renderer/components/Members/MemberContextMenu', () => ({
  default: ({
    member,
    onClose,
    onBan,
    onKick,
    onViewProfile,
  }: {
    member: ServerMember;
    onClose: () => void;
    onBan: (m: ServerMember) => void;
    onKick: (m: ServerMember) => void;
    onViewProfile: () => void;
  }) => (
    <div data-testid="ctx-menu">
      <span data-testid="ctx-member">{member.username}</span>
      <button onClick={onClose}>Close</button>
      <button data-testid="ctx-ban" onClick={() => onBan(member)}>
        Ban
      </button>
      <button data-testid="ctx-kick" onClick={() => onKick(member)}>
        Kick
      </button>
      <button data-testid="ctx-view-profile" onClick={onViewProfile}>
        View Profile
      </button>
    </div>
  ),
}));

vi.mock('@/renderer/components/Members/UserProfileModal', () => ({
  default: ({ isOpen, member }: { isOpen: boolean; member: ServerMember }) =>
    isOpen ? <div data-testid="profile-modal">{member.username}</div> : null,
}));

vi.mock('@/renderer/components/ui/ConfirmActionModal', () => ({
  default: ({ isOpen, title }: { isOpen: boolean; title: string }) =>
    isOpen ? <div data-testid="confirm-modal">{title}</div> : null,
}));

vi.mock('@/renderer/components/Members/MemberProfileCard', () => ({
  default: ({
    member,
    onClose,
    onSendMessage,
  }: {
    member: ServerMember;
    onClose: () => void;
    onSendMessage?: () => boolean | Promise<boolean>;
  }) => (
    <div data-testid="member-profile-card">
      <span>{member.username}</span>
      <button onClick={onClose}>Close quick profile</button>
      {onSendMessage && <button onClick={() => void onSendMessage()}>Send Message</button>}
    </div>
  ),
}));

vi.mock('@/renderer/services/system/friendEligibility', () => ({
  prefetchEligibility: vi.fn(),
  peekEligibility: vi.fn(() => 'pending'),
  fetchEligibility: vi.fn(async () => 'unknown'),
}));

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn(),
  safeJson: vi.fn(),
  API_BASE: 'http://localhost:8080',
}));

const mockRoles: Role[] = [
  {
    id: 'role-default',
    server_id: 's1',
    name: '@everyone',
    color: '#99aab5',
    position: 0,
    permissions: '0',
    is_default: true,
    is_managed: true,
    display_separately: false,
    mentionable: false,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  },
  {
    id: 'role-1',
    server_id: 's1',
    name: 'Moderator',
    color: '#ff0000',
    position: 1,
    permissions: '0',
    is_default: false,
    is_managed: false,
    display_separately: false,
    mentionable: false,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  },
];

const assignableRoles = mockRoles.filter((r) => !r.is_default);

const mockMembers: ServerMember[] = [
  {
    user_id: 'u1',
    username: 'alice',
    display_name: 'Alice',
    role: 'member',
    joined_at: '2025-01-01T00:00:00Z',
    roles: [
      {
        role_id: 'role-1',
        role_name: 'Moderator',
        role_color: '#ff0000',
        position: 1,
      },
    ],
  },
  {
    user_id: 'u2',
    username: 'bob',
    role: 'member',
    joined_at: '2025-01-01T00:00:00Z',
    roles: [
      {
        role_id: 'role-default',
        role_name: '@everyone',
        role_color: '#99aab5',
        position: 0,
      },
    ],
  },
];

const defaultProps = {
  members: mockMembers,
  assignableRoles,
  onToggleRole: vi.fn(),
  serverId: 's1',
  ownerUserId: 'owner-1',
};

installTopLayerEmulation();

describe('MemberListPanel', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
  });

  it('keeps the Add Role menu inside the native Settings dialog top layer', () => {
    render(
      <SettingsStandIn>
        <MemberListPanel {...defaultProps} />
      </SettingsStandIn>
    );
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    expect(dialog).toHaveAttribute('open');
    const row = within(dialog).getByText('bob').closest('.member-row')!;
    fireEvent.click(row.querySelector('.member-role-add-btn') as HTMLElement);
    expect(screen.getByRole('menu', { hidden: true })).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('menu'),
      'Add Role must be interactive inside the Settings modal'
    ).toBeInTheDocument();
  });

  it('shows self online, peer DND and offline-equivalent invisible presence', () => {
    useUserStore.getState().setUser({ id: 'u1', username: 'alice' });
    useMemberStore.setState({
      selfStatus: 'online',
      userStatuses: new Map([
        ['u2', 'dnd'],
        ['u3', 'invisible'],
      ]),
      onlineUserIds: new Set(['u2']),
    });
    const members = [...mockMembers, { ...mockMembers[1], user_id: 'u3', username: 'Charlie' }];
    render(<MemberListPanel {...defaultProps} members={members} />);
    for (const [name, status] of [
      ['Alice', 'online'],
      ['bob', 'do not disturb'],
      ['Charlie', 'offline'],
    ]) {
      const row = screen.getByText(name).closest('.member-row') as HTMLElement;
      expect(
        within(row).queryByLabelText(`${name} is ${status}`),
        `${name} should be ${status}`
      ).toBeInTheDocument();
    }
  });

  it('opens the member quick profile from either the name or avatar and warms eligibility', () => {
    render(<MemberListPanel {...defaultProps} />);

    const bobRow = screen.getByText('bob').closest('tr')!;
    fireEvent.click(within(bobRow).getByRole('button', { name: "View bob's profile" }));
    expect(screen.getByTestId('member-profile-card')).toHaveTextContent('bob');
    expect(prefetchEligibility).toHaveBeenCalledWith('u2');

    fireEvent.click(screen.getByRole('button', { name: 'Close quick profile' }));
    fireEvent.click(within(bobRow).getByRole('button', { name: 'bob' }));
    expect(screen.getByTestId('member-profile-card')).toHaveTextContent('bob');
    expect(prefetchEligibility).toHaveBeenCalledTimes(2);
  });

  it('delegates Send Message through the settings discard guard callback', () => {
    const onOpenDirectMessage = vi.fn(() => true);
    render(<MemberListPanel {...defaultProps} onOpenDirectMessage={onOpenDirectMessage} />);

    const bobRow = screen.getByText('bob').closest('.member-row')!;
    fireEvent.click(within(bobRow).getByRole('button', { name: "View bob's profile" }));
    fireEvent.click(screen.getByRole('button', { name: 'Send Message' }));

    expect(onOpenDirectMessage).toHaveBeenCalledOnce();
    expect(onOpenDirectMessage).toHaveBeenCalledWith('u2');
  });

  it('keeps the roster readable but removes role mutation controls without Assign Roles', () => {
    render(<MemberListPanel {...defaultProps} canAssignRoles={false} />);

    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Moderator role' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add Role' })).not.toBeInTheDocument();
  });

  it('keeps each User ID hidden until an explicit reveal and hides it on Escape and scroll', () => {
    render(<MemberListPanel {...defaultProps} />);

    const bobRow = screen.getByText('bob').closest('tr')!;
    const reveal = within(bobRow).getByRole('button', { name: 'Reveal User ID for bob' });
    expect(within(bobRow).queryByText('u2', { selector: 'code' })).not.toBeInTheDocument();
    fireEvent.click(reveal);
    expect(within(bobRow).getByText('u2', { selector: 'code' })).toBeInTheDocument();
    expect(within(bobRow).getByRole('button', { name: 'Hide User ID for bob' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(within(bobRow).queryByText('u2', { selector: 'code' })).not.toBeInTheDocument();

    fireEvent.click(within(bobRow).getByRole('button', { name: 'Reveal User ID for bob' }));
    fireEvent.scroll(document);
    expect(within(bobRow).queryByText('u2', { selector: 'code' })).not.toBeInTheDocument();
  });

  it('copies a hidden User ID without rendering it or placing it in the status message', async () => {
    const userId = '18dcd167-0699-4bcb-a82b-70470fceeb3b';
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue({ success: true });
    const members = [{ ...mockMembers[1], user_id: userId }];
    render(<MemberListPanel {...defaultProps} members={members} />);

    const row = screen.getByText('bob').closest('tr')!;
    expect(document.body).not.toHaveTextContent(userId);
    fireEvent.click(within(row).getByRole('button', { name: 'Copy User ID for bob' }));
    await screen.findByText('User ID copied.');
    expect(copy).toHaveBeenCalledWith(userId);
    expect(document.body).not.toHaveTextContent(userId);
  });

  it('exposes sortable semantic columns with exactly one active aria-sort', () => {
    render(<MemberListPanel {...defaultProps} memberManagementSupported canViewActivity />);

    const headers = screen.getAllByRole('columnheader');
    expect(headers.map((header) => header.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Member'),
        expect.stringContaining('Status'),
        expect.stringContaining('Roles'),
        expect.stringContaining('Joined'),
        expect.stringContaining('Account created'),
        expect.stringContaining('Last visibly online'),
        expect.stringContaining('Last Server Activity'),
        expect.stringContaining('User ID'),
      ])
    );
    expect(headers.filter((header) => header.getAttribute('aria-sort'))).toHaveLength(1);
    expect(screen.getByRole('columnheader', { name: /Member/ })).toHaveAttribute(
      'aria-sort',
      'ascending'
    );

    fireEvent.click(screen.getByRole('button', { name: /Joined/ }));
    expect(screen.getByRole('columnheader', { name: /Joined/ })).toHaveAttribute(
      'aria-sort',
      'ascending'
    );
    expect(headers.filter((header) => header.getAttribute('aria-sort'))).toHaveLength(1);
  });

  it('filters by visible status and reports the filtered member count', () => {
    useMemberStore.setState({ userStatuses: new Map([['u2', 'online']]) });
    render(<MemberListPanel {...defaultProps} />);

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'online' } });
    expect(screen.getByText('bob')).toBeInTheDocument();
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
    expect(screen.getByText('1 member')).toBeInTheDocument();
  });

  it('renders semantic base column headers', () => {
    render(<MemberListPanel {...defaultProps} />);
    expect(screen.getByRole('columnheader', { name: /Member/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Status/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Roles/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Joined/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'User ID' })).toBeInTheDocument();
  });

  it('renders member list with names and avatars', () => {
    render(<MemberListPanel {...defaultProps} />);
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('bob')).toBeInTheDocument();
    const avatarDivs = document.querySelectorAll('.member-avatar');
    expect(avatarDivs).toHaveLength(2);
  });

  it('searches the management roster from the first character without changing role actions', () => {
    const members = [
      ...mockMembers,
      { ...mockMembers[1], user_id: 'u3', username: 'alicez', display_name: 'Zed' },
      { ...mockMembers[1], user_id: 'u4', username: 'other', display_name: 'Alicia' },
    ];
    const { rerender } = render(<MemberListPanel {...defaultProps} members={members} />);
    const search = screen.getByRole('searchbox', { name: 'Search members' });

    fireEvent.change(search, { target: { value: 'al' } });
    expect(document.querySelectorAll('.member-row')).toHaveLength(3);

    fireEvent.change(search, { target: { value: 'ALI' } });
    expect(
      Array.from(document.querySelectorAll('.member-row .member-name')).map(
        (element) => element.textContent
      )
    ).toEqual(['Alice', 'Alicia', 'Zed']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Moderator role' }));
    expect(defaultProps.onToggleRole).toHaveBeenCalledWith('u1', 'role-1', true);

    fireEvent.change(search, { target: { value: 'nomatch' } });
    expect(screen.getByText('No matching members.')).toBeInTheDocument();

    rerender(<MemberListPanel {...defaultProps} serverId="s2" members={members} />);
    expect(search).toHaveValue('');
    expect(document.querySelectorAll('.member-row')).toHaveLength(4);
  });

  it('shows display_name when available, username otherwise', () => {
    render(<MemberListPanel {...defaultProps} />);
    const aliceName = screen.getByText('Alice');
    expect(aliceName).toHaveClass('member-name');
    const bobName = screen.getByText('bob');
    expect(bobName).toHaveClass('member-name');
  });

  it('shows @username below display_name', () => {
    render(<MemberListPanel {...defaultProps} />);
    expect(screen.getByText('@alice')).toBeInTheDocument();
    expect(screen.queryByText('@bob')).not.toBeInTheDocument();
  });

  it('shows roles inline as removable badges without needing to expand', () => {
    render(<MemberListPanel {...defaultProps} />);
    // Alice has Moderator — should be visible immediately as a removable badge
    const removableBadges = document.querySelectorAll('.role-badge--removable');
    expect(removableBadges).toHaveLength(1);
    expect(removableBadges[0]).toHaveTextContent('Moderator');
  });

  it('shows empty state when no members', () => {
    render(<MemberListPanel {...defaultProps} members={[]} />);
    expect(screen.getByText('No members found.')).toBeInTheDocument();
  });

  it('shows Add Role button inline for members with unassigned roles', () => {
    render(<MemberListPanel {...defaultProps} />);
    // Bob has no assigned non-default roles -> Add Role button should be visible immediately
    const addBtns = document.querySelectorAll('.member-role-add-btn');
    expect(addBtns.length).toBeGreaterThan(0);
  });

  it('clicking Add Role and selecting a role calls onToggleRole(userId, roleId, false)', () => {
    render(<MemberListPanel {...defaultProps} />);
    // Bob's row should have Add Role button visible inline
    const bobRow = screen.getByText('bob').closest('.member-row')!;
    const addBtn = bobRow.querySelector('.member-role-add-btn');
    expect(addBtn).toBeInTheDocument();
    fireEvent.click(addBtn);

    // Dropdown should appear with Moderator
    const dropdownItem = document.querySelector('.member-role-dropdown__item');
    expect(dropdownItem).toHaveTextContent('Moderator');
    fireEvent.click(dropdownItem as HTMLElement);

    expect(defaultProps.onToggleRole).toHaveBeenCalledWith('u2', 'role-1', false);
  });

  it('Add Role dropdown renders via portal to document.body (#799 — escapes parent overflow)', () => {
    render(<MemberListPanel {...defaultProps} />);
    const bobRow = screen.getByText('bob').closest('.member-row')!;
    const addBtn = bobRow.querySelector('.member-role-add-btn') as HTMLElement;
    fireEvent.click(addBtn);

    const dropdown = document.querySelector('.member-role-dropdown--portal');
    expect(dropdown).toBeInTheDocument();
    // Portal target: dropdown must not be a descendant of the member-row that
    // owns the trigger button. If it WERE inside `.member-row`, parent's
    // `overflow: auto` would clip it — the bug this PR fixes.
    expect(bobRow.contains(dropdown)).toBe(false);
    expect(dropdown?.getAttribute('role')).toBe('menu');
    // Fixed positioning is what lets the portal sit above the modal chrome.
    expect((dropdown as HTMLElement).style.position).toBe('fixed');
  });

  it('Add Role dropdown closes on Escape (#799)', () => {
    render(<MemberListPanel {...defaultProps} />);
    const bobRow = screen.getByText('bob').closest('.member-row')!;
    const addBtn = bobRow.querySelector('.member-role-add-btn') as HTMLElement;
    fireEvent.click(addBtn);

    expect(document.querySelector('.member-role-dropdown--portal')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.querySelector('.member-role-dropdown--portal')).toBeNull();
  });

  it('leaves Escape to a modal dialog open in front of it', () => {
    render(<MemberListPanel {...defaultProps} />);
    const bobRow = screen.getByText('bob').closest('.member-row')!;
    const addBtn = bobRow.querySelector('.member-role-add-btn') as HTMLElement;
    fireEvent.click(addBtn);

    expect(document.querySelector('.member-role-dropdown--portal')).toBeInTheDocument();
    const { input } = openForeignModal();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.querySelector('.member-role-dropdown--portal')).toBeInTheDocument();
  });

  it('Add Role dropdown closes when clicking outside (#799)', () => {
    render(<MemberListPanel {...defaultProps} />);
    const bobRow = screen.getByText('bob').closest('.member-row')!;
    const addBtn = bobRow.querySelector('.member-role-add-btn') as HTMLElement;
    fireEvent.click(addBtn);

    expect(document.querySelector('.member-role-dropdown--portal')).toBeInTheDocument();
    // Click on the body, NOT on the trigger or dropdown — should close.
    fireEvent.mouseDown(document.body);
    expect(document.querySelector('.member-role-dropdown--portal')).toBeNull();
  });

  it('Add Role dropdown closes on scroll (#799)', () => {
    render(<MemberListPanel {...defaultProps} />);
    const bobRow = screen.getByText('bob').closest('.member-row')!;
    const addBtn = bobRow.querySelector('.member-role-add-btn') as HTMLElement;
    fireEvent.click(addBtn);

    expect(document.querySelector('.member-role-dropdown--portal')).toBeInTheDocument();
    // Scroll on the document (capture-phase listener catches any ancestor scroll).
    fireEvent.scroll(document);
    expect(document.querySelector('.member-role-dropdown--portal')).toBeNull();
  });

  it('Add Role dropdown ignores clicks inside the dropdown itself (#799)', () => {
    render(<MemberListPanel {...defaultProps} />);
    const bobRow = screen.getByText('bob').closest('.member-row')!;
    const addBtn = bobRow.querySelector('.member-role-add-btn') as HTMLElement;
    fireEvent.click(addBtn);

    const dropdown = document.querySelector('.member-role-dropdown--portal') as HTMLElement;
    expect(dropdown).toBeInTheDocument();
    // mousedown inside the dropdown should NOT close it (only outside-clicks close).
    fireEvent.mouseDown(dropdown);
    expect(document.querySelector('.member-role-dropdown--portal')).toBeInTheDocument();
  });

  it('Add Role dropdown ignores clicks on the trigger button itself (#799 — toggle via onClick, not mousedown)', () => {
    render(<MemberListPanel {...defaultProps} />);
    const bobRow = screen.getByText('bob').closest('.member-row')!;
    const addBtn = bobRow.querySelector('.member-role-add-btn') as HTMLElement;
    fireEvent.click(addBtn);

    expect(document.querySelector('.member-role-dropdown--portal')).toBeInTheDocument();
    // The trigger's own click handler toggles the dropdown — the global mousedown
    // listener should ignore mousedown events on the trigger to avoid a stale-close
    // race between mousedown (close) and click (toggle-open).
    fireEvent.mouseDown(addBtn);
    expect(document.querySelector('.member-role-dropdown--portal')).toBeInTheDocument();
  });

  it('clicking Add Role twice toggles the dropdown closed (#799)', () => {
    render(<MemberListPanel {...defaultProps} />);
    const bobRow = screen.getByText('bob').closest('.member-row')!;
    const addBtn = bobRow.querySelector('.member-role-add-btn') as HTMLElement;
    fireEvent.click(addBtn);
    expect(document.querySelector('.member-role-dropdown--portal')).toBeInTheDocument();
    fireEvent.click(addBtn);
    expect(document.querySelector('.member-role-dropdown--portal')).toBeNull();
  });

  it('clicking remove button on a role badge calls onToggleRole(userId, roleId, true)', () => {
    render(<MemberListPanel {...defaultProps} />);
    // Alice's remove button is visible inline (no expand needed)
    const removeBtn = document.querySelector('.role-badge__remove');
    expect(removeBtn).toBeInTheDocument();
    fireEvent.click(removeBtn as HTMLElement);

    expect(defaultProps.onToggleRole).toHaveBeenCalledWith('u1', 'role-1', true);
  });

  it('shows "No roles available" when assignableRoles is empty', () => {
    render(<MemberListPanel {...defaultProps} assignableRoles={[]} />);
    // Each member row shows the message, so use getAllByText
    const msgs = screen.getAllByText('No roles available to assign.');
    expect(msgs).toHaveLength(2);
  });

  it('renders avatar image when avatar_url is provided', () => {
    const memberWithAvatar: ServerMember[] = [
      {
        ...mockMembers[0],
        avatar_url: 'https://example.com/avatar.png',
      },
    ];
    render(<MemberListPanel {...defaultProps} members={memberWithAvatar} />);
    const img = document.querySelector('img.member-avatar') as HTMLImageElement;
    expect(img).toBeInTheDocument();
    expect(img).not.toHaveAttribute('src');
  });

  it('does not have expand/collapse toggle buttons', () => {
    render(<MemberListPanel {...defaultProps} />);
    const toggles = document.querySelectorAll('.member-row-toggle');
    expect(toggles).toHaveLength(0);
  });

  it('all member rows use grid layout with two cells', () => {
    render(<MemberListPanel {...defaultProps} />);
    const rows = document.querySelectorAll('.member-row');
    expect(rows).toHaveLength(2);
    rows.forEach((row) => {
      expect(row.querySelector('.member-cell--user')).toBeInTheDocument();
      expect(row.querySelector('.member-cell--roles')).toBeInTheDocument();
    });
  });

  // ── Server enforcement badges ──

  it('shows Server Deafened badge when member is server_deafened', () => {
    const members: ServerMember[] = [
      {
        ...mockMembers[0],
        server_deafened: true,
        server_muted: false,
      },
    ];
    render(<MemberListPanel {...defaultProps} members={members} />);
    const badge = screen.getByTitle('Server Deafened');
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass('member-enforcement-badge');
  });

  it('shows Server Muted badge when member is server_muted but not server_deafened', () => {
    const members: ServerMember[] = [
      {
        ...mockMembers[0],
        server_muted: true,
        server_deafened: false,
      },
    ];
    render(<MemberListPanel {...defaultProps} members={members} />);
    const badge = screen.getByTitle('Server Muted');
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass('member-enforcement-badge');
  });

  it('shows no enforcement badge when both server_muted and server_deafened are false', () => {
    const members: ServerMember[] = [
      {
        ...mockMembers[0],
        server_muted: false,
        server_deafened: false,
      },
    ];
    render(<MemberListPanel {...defaultProps} members={members} />);
    expect(screen.queryByTitle('Server Muted')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Server Deafened')).not.toBeInTheDocument();
  });

  it('shows Timed Out badge while timed_out_until is in the future', () => {
    const members: ServerMember[] = [
      {
        ...mockMembers[0],
        timed_out_until: '2999-01-01T00:00:00.000Z',
      },
    ];
    render(<MemberListPanel {...defaultProps} members={members} />);
    const badge = screen.getByTitle('Timed Out');
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass('member-enforcement-badge--timeout');
  });

  // ── Context menu (right-click) ──

  it('right-click on a member row opens the context menu', () => {
    render(<MemberListPanel {...defaultProps} />);
    expect(screen.queryByTestId('ctx-menu')).not.toBeInTheDocument();
    const aliceRow = screen.getByText('Alice').closest('.member-row')!;
    fireEvent.contextMenu(aliceRow);
    expect(screen.getByTestId('ctx-menu')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-member')).toHaveTextContent('alice');
  });

  it('context menu close button dismisses the menu', () => {
    render(<MemberListPanel {...defaultProps} />);
    const aliceRow = screen.getByText('Alice').closest('.member-row')!;
    fireEvent.contextMenu(aliceRow);
    expect(screen.getByTestId('ctx-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Close'));
    expect(screen.queryByTestId('ctx-menu')).not.toBeInTheDocument();
  });

  it('clicking Ban in context menu opens the ban confirmation modal', () => {
    render(<MemberListPanel {...defaultProps} />);
    const aliceRow = screen.getByText('Alice').closest('.member-row')!;
    fireEvent.contextMenu(aliceRow);
    fireEvent.click(screen.getByTestId('ctx-ban'));
    expect(screen.getByTestId('confirm-modal')).toHaveTextContent('Ban Alice');
  });

  it('clicking Kick in context menu opens the kick confirmation modal', () => {
    render(<MemberListPanel {...defaultProps} />);
    const aliceRow = screen.getByText('Alice').closest('.member-row')!;
    fireEvent.contextMenu(aliceRow);
    fireEvent.click(screen.getByTestId('ctx-kick'));
    expect(screen.getByTestId('confirm-modal')).toHaveTextContent('Kick Alice');
  });

  it('clicking View Profile in context menu opens the profile modal', () => {
    render(<MemberListPanel {...defaultProps} />);
    const aliceRow = screen.getByText('Alice').closest('.member-row')!;
    fireEvent.contextMenu(aliceRow);
    fireEvent.click(screen.getByTestId('ctx-view-profile'));
    expect(screen.getByTestId('profile-modal')).toHaveTextContent('alice');
  });

  it('right-click on a different member updates the context menu target', () => {
    render(<MemberListPanel {...defaultProps} />);
    fireEvent.contextMenu(screen.getByText('Alice').closest('.member-row')!);
    expect(screen.getByTestId('ctx-member')).toHaveTextContent('alice');
    fireEvent.contextMenu(screen.getByText('bob').closest('.member-row')!);
    expect(screen.getByTestId('ctx-member')).toHaveTextContent('bob');
  });

  // ── Keyboard accessibility (member-row-kbd-trigger button) ──

  it('Enter key on the kbd-trigger button opens the context menu', () => {
    render(<MemberListPanel {...defaultProps} />);
    expect(screen.queryByTestId('ctx-menu')).not.toBeInTheDocument();
    const triggers = screen.getAllByRole('button', { name: /Open context menu for Alice/i });
    fireEvent.keyDown(triggers[0], { key: 'Enter' });
    expect(screen.getByTestId('ctx-menu')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-member')).toHaveTextContent('alice');
  });

  it('Space key on the kbd-trigger button opens the context menu', () => {
    render(<MemberListPanel {...defaultProps} />);
    const triggers = screen.getAllByRole('button', { name: /Open context menu for Alice/i });
    fireEvent.keyDown(triggers[0], { key: ' ' });
    expect(screen.getByTestId('ctx-menu')).toBeInTheDocument();
  });

  it('non-activating key on the kbd-trigger button does not open the context menu', () => {
    render(<MemberListPanel {...defaultProps} />);
    const triggers = screen.getAllByRole('button', { name: /Open context menu for Alice/i });
    fireEvent.keyDown(triggers[0], { key: 'Tab' });
    expect(screen.queryByTestId('ctx-menu')).not.toBeInTheDocument();
  });

  it('clicking the kbd-trigger button opens the context menu', () => {
    render(<MemberListPanel {...defaultProps} />);
    const triggers = screen.getAllByRole('button', { name: /Open context menu for Alice/i });
    fireEvent.click(triggers[0]);
    expect(screen.getByTestId('ctx-menu')).toBeInTheDocument();
  });

  it('shows only deafened badge when both server_muted and server_deafened are true', () => {
    const members: ServerMember[] = [
      {
        ...mockMembers[0],
        server_muted: true,
        server_deafened: true,
      },
    ];
    render(<MemberListPanel {...defaultProps} members={members} />);
    expect(screen.getByTitle('Server Deafened')).toBeInTheDocument();
    expect(screen.queryByTitle('Server Muted')).not.toBeInTheDocument();
  });
});

// ── #1241: eligibility prefetch on open-intent ───────────────────────────────
// MemberContextMenu freezes its verdict at paint and `peekEligibility` reads
// only SETTLED verdicts, so a host that never warms the cache leaves every open
// on the degrade-open branch — the privacy gate would silently never apply on
// this surface. That was a real finding: this panel has THREE open paths and
// originally warmed none of them, so covering only one would have left two live.
describe('MemberListPanel — warms the eligibility cache on every open path (#1241)', () => {
  const mockPrefetch = prefetchEligibility as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockPrefetch.mockClear();
  });

  it('right-click warms the cache for the row it opened', () => {
    render(<MemberListPanel {...defaultProps} />);
    fireEvent.contextMenu(screen.getByText('Alice').closest('.member-row')!);
    expect(screen.getByTestId('ctx-menu')).toBeInTheDocument();
    expect(mockPrefetch).toHaveBeenCalledWith('u1');
  });

  it('the keyboard trigger warms the cache on Enter', () => {
    render(<MemberListPanel {...defaultProps} />);
    fireEvent.keyDown(screen.getByLabelText('Open context menu for Alice'), { key: 'Enter' });
    expect(screen.getByTestId('ctx-menu')).toBeInTheDocument();
    expect(mockPrefetch).toHaveBeenCalledWith('u1');
  });

  it('clicking the keyboard trigger warms the cache', () => {
    render(<MemberListPanel {...defaultProps} />);
    fireEvent.click(screen.getByLabelText('Open context menu for Alice'));
    expect(screen.getByTestId('ctx-menu')).toBeInTheDocument();
    expect(mockPrefetch).toHaveBeenCalledWith('u1');
  });
});

describe('MemberListPanel role refusal', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
  });

  const rowOf = (name: string) => screen.getByText(name).closest('.member-row') as HTMLElement;

  // Mutant: the userId match dropped, so every row shows the line.
  it('renders the alert in the matching member row only', () => {
    render(
      <MemberListPanel {...defaultProps} roleRefusal={{ userId: 'u2', message: 'No luck' }} />
    );

    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('No luck');
    expect(alerts[0]).toHaveClass('member-role-alert');
    expect(rowOf('bob')).toContainElement(alerts[0]);
    expect(rowOf('Alice')).not.toContainElement(alerts[0]);
  });

  it('renders no alert without a refusal or for an unknown member', () => {
    const { rerender } = render(<MemberListPanel {...defaultProps} />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(<MemberListPanel {...defaultProps} roleRefusal={null} />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(<MemberListPanel {...defaultProps} roleRefusal={{ userId: 'ghost', message: 'x' }} />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

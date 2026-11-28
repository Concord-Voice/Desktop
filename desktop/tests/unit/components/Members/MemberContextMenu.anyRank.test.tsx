import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import MemberContextMenu from '@/renderer/components/Members/MemberContextMenu';
import { mockChannel, mockMember, mockMember2, mockServer } from '../../../mocks/fixtures';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import {
  ADMINISTRATOR,
  ADMIN_PERMISSIONS,
  BASE_PERMISSIONS,
  DEAFEN_MEMBERS,
  DEAFEN_MEMBERS_ANY_RANK,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
} from '@/renderer/utils/policy/permissions';
import { resetAllStores } from '../../../helpers/store-helpers';

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  safeJson: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/renderer/services/system/friendEligibility', () => ({
  fetchEligibility: vi.fn().mockResolvedValue('eligible'),
  peekEligibility: vi.fn().mockReturnValue('eligible'),
  prefetchEligibility: vi.fn(),
}));

const SERVER_ID = 'server-1';
const VIEWER_ID = 'user-viewer';
const OWNER_ID = 'user-owner';
const VOICE_CHANNEL = 'voice-1';
const RANK_ERROR = 'Cannot moderate a member with equal or higher role position';
const REFUSAL_TEXT = 'That member is ranked above you.';

const PARENTS = BASE_PERMISSIONS | MUTE_MEMBERS | DEAFEN_MEMBERS;
const SUB_BITS = MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK;
const VOICE_ITEMS = ['Mute', 'Deafen', 'Server Mute', 'Server Deafen'];

const onClose = vi.fn();
const defaultProps = {
  member: mockMember2,
  position: { x: 100, y: 100 },
  serverId: SERVER_ID,
  ownerUserId: OWNER_ID,
  onClose,
  onViewProfile: vi.fn(),
  onBan: vi.fn(),
  onKick: vi.fn(),
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function withRole(position: number) {
  return {
    ...mockMember2,
    roles: [{ role_id: `r${position}`, role_name: `R${position}`, position }],
  };
}

function seedViewer(opts: {
  perms: bigint;
  capability?: boolean;
  maxRolePosition?: number;
  viewerKind?: 'bounded' | 'owner';
}) {
  usePermissionStore.setState({
    roleVoiceAnyRank: opts.capability === false ? {} : { [SERVER_ID]: true },
    serverPermissions: { [SERVER_ID]: opts.perms },
    channelPermissions: { [VOICE_CHANNEL]: opts.perms },
    roleViewer: {
      [SERVER_ID]:
        opts.viewerKind === 'owner'
          ? { kind: 'owner' }
          : { kind: 'bounded', maxRolePosition: opts.maxRolePosition ?? 1 },
    },
  });
}

/** Puts `userId` in a voice channel the viewer's permissions are cached for. */
function placeInVoice(userId: string) {
  useChannelStore.setState({
    channels: [{ ...mockChannel, id: VOICE_CHANNEL, type: 'voice', server_id: SERVER_ID }],
  });
  useVoiceStore.setState({
    channelVoiceMembers: {
      [VOICE_CHANNEL]: [
        {
          userId,
          username: 'u',
          isMuted: false,
          isDeafened: false,
          serverMuted: false,
          serverDeafened: false,
        },
      ],
    },
  });
}

function seedMembers(member: ReturnType<typeof withRole>) {
  useMemberStore.setState({ members: [member] as never, membersServerId: SERVER_ID });
}

function expectVisible(shown: string[]) {
  for (const label of VOICE_ITEMS) {
    if (shown.includes(label)) {
      expect(screen.getByText(label)).toBeInTheDocument();
    } else {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
  }
}

describe('MemberContextMenu with the any-rank capability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    useUserStore.setState({ user: { id: VIEWER_ID, username: 'me' } as never });
    useServerStore.setState({ servers: [{ ...mockServer, id: SERVER_ID, owner_id: OWNER_ID }] });
    mockApiFetch.mockResolvedValue(jsonResponse(200, {}));
    placeInVoice(mockMember2.user_id);
  });

  describe('visibility from the rank', () => {
    it('hides every voice item on a higher-ranked target without the sub-bits', () => {
      seedViewer({ perms: PARENTS });
      seedMembers(withRole(3));
      render(<MemberContextMenu {...defaultProps} member={withRole(3)} />);
      expectVisible([]);
      expect(screen.getByText('View Profile')).toBeInTheDocument();
    });

    it('shows every voice item on a higher-ranked target with the sub-bits', () => {
      seedViewer({ perms: PARENTS | SUB_BITS });
      seedMembers(withRole(3));
      render(<MemberContextMenu {...defaultProps} member={withRole(3)} />);
      expectVisible(VOICE_ITEMS);
    });

    it('shows only the mute items when only the mute sub-bit is held', () => {
      seedViewer({ perms: PARENTS | MUTE_MEMBERS_ANY_RANK });
      seedMembers(withRole(3));
      render(<MemberContextMenu {...defaultProps} member={withRole(3)} />);
      expectVisible(['Mute', 'Server Mute']);
    });

    it('shows every voice item on an equal-ranked target with the parents alone', () => {
      seedViewer({ perms: PARENTS, maxRolePosition: 3 });
      seedMembers(withRole(3));
      render(<MemberContextMenu {...defaultProps} member={withRole(3)} />);
      expectVisible(VOICE_ITEMS);
    });

    it('shows the items on a target whose rank is unknown (another server list)', () => {
      seedViewer({ perms: PARENTS });
      useMemberStore.setState({ members: [withRole(9)] as never, membersServerId: 'server-9' });
      render(<MemberContextMenu {...defaultProps} member={withRole(9)} />);
      expectVisible(VOICE_ITEMS);
    });

    it('shows no voice items to a viewer without the parents', () => {
      seedViewer({ perms: BASE_PERMISSIONS, maxRolePosition: 5 });
      seedMembers(withRole(1));
      render(<MemberContextMenu {...defaultProps} member={withRole(1)} />);
      expectVisible([]);
    });

    it('drops the session items when the target is not in voice', () => {
      seedViewer({ perms: PARENTS, maxRolePosition: 3 });
      seedMembers(withRole(1));
      useVoiceStore.setState({ channelVoiceMembers: {} });
      render(<MemberContextMenu {...defaultProps} member={withRole(1)} />);
      expectVisible(['Server Mute', 'Server Deafen']);
    });
  });

  describe('Owner target goes through the reach (D13)', () => {
    const ownerMember = { ...mockMember, user_id: OWNER_ID, roles: [] };

    it('shows mute and deafen to an Administrator viewer', () => {
      seedViewer({ perms: ADMIN_PERMISSIONS | ADMINISTRATOR });
      placeInVoice(OWNER_ID);
      render(<MemberContextMenu {...defaultProps} member={ownerMember} />);
      expectVisible(VOICE_ITEMS);
    });

    it('hides mute and deafen from a non-admin without sub-bits', () => {
      seedViewer({ perms: PARENTS });
      placeInVoice(OWNER_ID);
      render(<MemberContextMenu {...defaultProps} member={ownerMember} />);
      expectVisible([]);
    });

    it('shows mute and deafen to a non-admin holding the sub-bits', () => {
      seedViewer({ perms: PARENTS | SUB_BITS });
      placeInVoice(OWNER_ID);
      render(<MemberContextMenu {...defaultProps} member={ownerMember} />);
      expectVisible(VOICE_ITEMS);
    });

    it('still hides Ban, Kick and Assign Role on the Owner', () => {
      seedViewer({ perms: ADMIN_PERMISSIONS | ADMINISTRATOR });
      render(<MemberContextMenu {...defaultProps} member={ownerMember} />);
      expect(screen.queryByText('Ban')).not.toBeInTheDocument();
      expect(screen.queryByText('Kick')).not.toBeInTheDocument();
      expect(screen.queryByText('Assign Role')).not.toBeInTheDocument();
    });
  });

  describe('rank refusal (D9)', () => {
    beforeEach(() => {
      seedViewer({ perms: PARENTS | SUB_BITS });
      seedMembers(withRole(3));
    });

    it('Server Mute: keeps the menu open and shows the refusal in a role="alert"', async () => {
      mockApiFetch.mockImplementation(async () => jsonResponse(403, { error: RANK_ERROR }));
      render(<MemberContextMenu {...defaultProps} member={withRole(3)} />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      fireEvent.click(screen.getByText('Server Mute'));

      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('a repeat re-announces it as a new element', async () => {
      mockApiFetch.mockImplementation(async () => jsonResponse(403, { error: RANK_ERROR }));
      render(<MemberContextMenu {...defaultProps} member={withRole(3)} />);

      fireEvent.click(screen.getByText('Server Mute'));
      const first = await screen.findByRole('alert');
      fireEvent.click(screen.getByText('Server Mute'));

      await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
      expect(first).not.toBeInTheDocument();
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('does not carry over to a different target', async () => {
      mockApiFetch.mockImplementation(async () => jsonResponse(403, { error: RANK_ERROR }));
      const { rerender } = render(<MemberContextMenu {...defaultProps} member={withRole(3)} />);
      fireEvent.click(screen.getByText('Server Mute'));
      await screen.findByRole('alert');

      rerender(
        <MemberContextMenu
          {...defaultProps}
          member={{ ...withRole(3), user_id: 'user-other', username: 'other' }}
        />
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it.each([
      ['another 403 text', () => jsonResponse(403, { error: 'Missing permission' })],
      ['a 500', () => jsonResponse(500, { error: RANK_ERROR })],
      ['a 2xx', () => jsonResponse(200, {})],
    ])('closes on %s', async (_name, makeResponse) => {
      mockApiFetch.mockImplementation(async () => makeResponse());
      render(<MemberContextMenu {...defaultProps} member={withRole(3)} />);
      fireEvent.click(screen.getByText('Server Mute'));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('closes on a network error', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockApiFetch.mockRejectedValue(new Error('network down'));
      render(<MemberContextMenu {...defaultProps} member={withRole(3)} />);
      fireEvent.click(screen.getByText('Server Mute'));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      errorSpy.mockRestore();
    });
  });
});

describe('MemberContextMenu without the capability (today gating)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    useUserStore.setState({ user: { id: VIEWER_ID, username: 'me' } as never });
    useServerStore.setState({ servers: [{ ...mockServer, id: SERVER_ID, owner_id: OWNER_ID }] });
    mockApiFetch.mockResolvedValue(jsonResponse(200, {}));
    placeInVoice(mockMember2.user_id);
    // The rank is not consulted: a higher-ranked target changes nothing.
    seedMembers(withRole(9));
  });

  it('shows every voice item from the parents alone, whatever the target rank', () => {
    seedViewer({ perms: PARENTS, capability: false });
    render(<MemberContextMenu {...defaultProps} member={withRole(9)} />);
    expectVisible(VOICE_ITEMS);
  });

  it('shows only the mute items from MUTE_MEMBERS', () => {
    seedViewer({ perms: BASE_PERMISSIONS | MUTE_MEMBERS, capability: false });
    render(<MemberContextMenu {...defaultProps} member={withRole(9)} />);
    // Today: Server Mute needs canMute and canModerate; Deafen needs DEAFEN_MEMBERS.
    expectVisible(['Mute', 'Server Mute']);
  });

  it('hides every voice item without the parents, even holding the sub-bits', () => {
    seedViewer({ perms: BASE_PERMISSIONS | SUB_BITS, capability: false });
    render(<MemberContextMenu {...defaultProps} member={withRole(9)} />);
    expectVisible([]);
  });

  it('hides the voice items on the Owner target, even for an Administrator', () => {
    seedViewer({ perms: ADMIN_PERMISSIONS | ADMINISTRATOR, capability: false });
    placeInVoice(OWNER_ID);
    render(
      <MemberContextMenu
        {...defaultProps}
        member={{ ...mockMember, user_id: OWNER_ID, roles: [] }}
      />
    );
    expectVisible([]);
  });

  it('hides the voice items on the Owner target for a non-admin', () => {
    seedViewer({ perms: PARENTS, capability: false });
    placeInVoice(OWNER_ID);
    render(
      <MemberContextMenu
        {...defaultProps}
        member={{ ...mockMember, user_id: OWNER_ID, roles: [] }}
      />
    );
    expectVisible([]);
  });

  it('hides the voice items on self', () => {
    seedViewer({ perms: PARENTS, capability: false });
    render(<MemberContextMenu {...defaultProps} member={{ ...mockMember2, user_id: VIEWER_ID }} />);
    expectVisible([]);
  });
});

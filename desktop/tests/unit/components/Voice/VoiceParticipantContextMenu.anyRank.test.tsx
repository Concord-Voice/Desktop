import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import { VoiceParticipantContextMenu } from '@/renderer/components/Voice/VoiceParticipantContextMenu';
import type { VoiceMenuParticipant } from '@/renderer/components/Voice/VoiceParticipantContextMenu';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import {
  ADMINISTRATOR,
  BASE_PERMISSIONS,
  DEAFEN_MEMBERS,
  DEAFEN_MEMBERS_ANY_RANK,
  MOVE_MEMBERS,
  MOVE_MEMBERS_ANY_RANK,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
} from '@/renderer/utils/policy/permissions';
import { resetAllStores } from '../../../helpers/store-helpers';
import { mockChannel, mockMember2, mockServer } from '../../../mocks/fixtures';

const mockMove = vi.fn();
const mockDisconnect = vi.fn();
vi.mock('@/renderer/services/voice/voiceParticipantApi', () => ({
  moveVoiceParticipant: (...args: unknown[]) => mockMove(...args),
  disconnectVoiceParticipant: (...args: unknown[]) => mockDisconnect(...args),
}));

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
const TARGET_ID = 'user-2';
const OTHER_TARGET_ID = 'user-3';
const CURRENT_CHANNEL = 'voice-current';
const OTHER_VOICE = 'voice-other';
const RANK_ERROR = 'Cannot moderate a member with equal or higher role position';
const REFUSAL_TEXT = 'That member is ranked above you.';

const ALL_PARENTS = BASE_PERMISSIONS | MUTE_MEMBERS | DEAFEN_MEMBERS | MOVE_MEMBERS;
const ALL_ANY_RANK = MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK | MOVE_MEMBERS_ANY_RANK;

const participant: VoiceMenuParticipant = {
  userId: TARGET_ID,
  username: 'testuser2',
  displayName: 'Test User 2',
  isMuted: false,
  serverMuted: false,
  serverDeafened: false,
};

const onClose = vi.fn();
const baseProps = {
  participant,
  serverId: SERVER_ID,
  channelId: CURRENT_CHANNEL,
  position: { x: 100, y: 100 },
  onClose,
  onViewProfile: vi.fn(),
};

const VOICE_ITEMS = ['Mute', 'Deafen', 'Server Mute', 'Server Deafen', 'Move to', 'Disconnect'];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function seedVoiceChannels() {
  useChannelStore.setState({
    channels: [
      { ...mockChannel, id: CURRENT_CHANNEL, type: 'voice', server_id: SERVER_ID, name: 'Current' },
      { ...mockChannel, id: OTHER_VOICE, type: 'voice', server_id: SERVER_ID, name: 'Other Voice' },
      { ...mockChannel, id: 'voice-third', type: 'voice', server_id: SERVER_ID, name: 'Third' },
      { ...mockChannel, id: 'text-1', type: 'text', server_id: SERVER_ID, name: 'general' },
      { ...mockChannel, id: 'v-else', type: 'voice', server_id: 'server-2', name: 'Elsewhere' },
    ],
  });
}

/** Seeds the viewer with `serverPerms`; the channel grant defaults to the same. */
function seedViewer(opts: {
  perms: bigint;
  channelPerms?: bigint;
  anyRankCapability?: boolean;
  maxRolePosition?: number;
}) {
  usePermissionStore.setState({
    roleVoiceAnyRank: opts.anyRankCapability === false ? {} : { [SERVER_ID]: true },
    serverPermissions: { [SERVER_ID]: opts.perms },
    channelPermissions: { [CURRENT_CHANNEL]: opts.channelPerms ?? opts.perms },
    roleViewer: { [SERVER_ID]: { kind: 'bounded', maxRolePosition: opts.maxRolePosition ?? 1 } },
  });
}

function seedTarget(position: number, userId = TARGET_ID) {
  useMemberStore.setState({
    members: [
      {
        ...mockMember2,
        user_id: userId,
        roles: [{ role_id: 'r', role_name: 'R', position }],
      },
    ] as never,
    membersServerId: SERVER_ID,
  });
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

describe('VoiceParticipantContextMenu with the any-rank capability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    mockMove.mockResolvedValue(jsonResponse(200, {}));
    mockDisconnect.mockResolvedValue(jsonResponse(200, {}));
    mockApiFetch.mockResolvedValue(jsonResponse(200, {}));
    useUserStore.setState({ user: { id: VIEWER_ID, username: 'me' } as never });
    useServerStore.setState({ servers: [{ ...mockServer, id: SERVER_ID, owner_id: OWNER_ID }] });
    seedVoiceChannels();
  });

  describe('visibility from the rank', () => {
    it('hides every voice action on a higher-ranked target without the sub-bits', () => {
      seedViewer({ perms: ALL_PARENTS });
      seedTarget(3);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expectVisible([]);
      // The menu itself still renders.
      expect(screen.getByText('Send DM')).toBeInTheDocument();
    });

    it('shows every voice action on a higher-ranked target with the sub-bits', () => {
      seedViewer({ perms: ALL_PARENTS | ALL_ANY_RANK });
      seedTarget(3);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expectVisible(VOICE_ITEMS);
    });

    it('shows only the actions whose sub-bit is held', () => {
      seedViewer({ perms: ALL_PARENTS | MOVE_MEMBERS_ANY_RANK });
      seedTarget(3);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expectVisible(['Move to', 'Disconnect']);
    });

    it('shows every voice action on an equal-ranked target with the parents alone', () => {
      seedViewer({ perms: ALL_PARENTS, maxRolePosition: 3 });
      seedTarget(3);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expectVisible(VOICE_ITEMS);
    });

    it('shows every voice action on a lower-ranked target with the parents alone', () => {
      seedViewer({ perms: ALL_PARENTS, maxRolePosition: 3 });
      seedTarget(1);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expectVisible(VOICE_ITEMS);
    });

    it('shows nothing the parents do not grant, whatever the rank', () => {
      seedViewer({ perms: BASE_PERMISSIONS, maxRolePosition: 5 });
      seedTarget(1);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expectVisible([]);
    });

    it('shows the channel actions for a channel-only grant, without the server ones', () => {
      seedViewer({ perms: BASE_PERMISSIONS, channelPerms: ALL_PARENTS, maxRolePosition: 3 });
      seedTarget(1);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expectVisible(['Mute', 'Deafen', 'Move to', 'Disconnect']);
    });

    it('shows the actions when the target rank is unknown (another server list)', () => {
      seedViewer({ perms: ALL_PARENTS });
      useMemberStore.setState({
        members: [
          { ...mockMember2, roles: [{ role_id: 'r', role_name: 'R', position: 9 }] },
        ] as never,
        membersServerId: 'server-other',
      });
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expectVisible(VOICE_ITEMS);
    });

    it('hides an Owner target from a non-admin without sub-bits', () => {
      seedViewer({ perms: ALL_PARENTS });
      render(
        <VoiceParticipantContextMenu
          {...baseProps}
          participant={{ ...participant, userId: OWNER_ID }}
          ownerUserId={OWNER_ID}
        />
      );
      expectVisible([]);
    });

    it('still hides every action for self', () => {
      seedViewer({ perms: ALL_PARENTS | ALL_ANY_RANK });
      render(
        <VoiceParticipantContextMenu
          {...baseProps}
          participant={{ ...participant, userId: VIEWER_ID }}
        />
      );
      expectVisible([]);
    });

    it('does not read the hasServerPermission gates when a reach decides (Administrator)', () => {
      seedViewer({ perms: ADMINISTRATOR });
      seedTarget(9);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expectVisible(VOICE_ITEMS);
    });
  });

  describe('Move to (D14)', () => {
    it('lists every other voice channel on the server, not only the ones the viewer may move to', () => {
      // The viewer holds Move in the current channel only; the submenu is unfiltered.
      seedViewer({ perms: ALL_PARENTS, channelPerms: ALL_PARENTS });
      seedTarget(1);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      fireEvent.click(screen.getByText('Move to'));
      expect(screen.getByText('Other Voice')).toBeInTheDocument();
      expect(screen.getByText('Third')).toBeInTheDocument();
      expect(screen.queryByText('Current')).not.toBeInTheDocument();
      expect(screen.queryByText('general')).not.toBeInTheDocument();
      expect(screen.queryByText('Elsewhere')).not.toBeInTheDocument();
    });

    it('lists the channels on a higher-ranked target the viewer may reach by sub-bit', () => {
      seedViewer({ perms: ALL_PARENTS | ALL_ANY_RANK });
      seedTarget(5);
      render(<VoiceParticipantContextMenu {...baseProps} />);
      fireEvent.click(screen.getByText('Move to'));
      expect(screen.getByText('Other Voice')).toBeInTheDocument();
      expect(screen.getByText('Third')).toBeInTheDocument();
    });
  });

  describe('rank refusal (D9)', () => {
    beforeEach(() => {
      seedViewer({ perms: ALL_PARENTS | ALL_ANY_RANK });
      seedTarget(3);
    });

    it('Move: keeps the menu open and shows the refusal in a role="alert"', async () => {
      mockMove.mockImplementation(async () => jsonResponse(403, { error: RANK_ERROR }));
      render(<VoiceParticipantContextMenu {...baseProps} />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      fireEvent.click(screen.getByText('Move to'));
      fireEvent.click(screen.getByText('Other Voice'));

      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByText('Disconnect')).toBeInTheDocument();
    });

    it('Disconnect: keeps the menu open and shows the refusal in a role="alert"', async () => {
      mockDisconnect.mockImplementation(async () => jsonResponse(403, { error: RANK_ERROR }));
      render(<VoiceParticipantContextMenu {...baseProps} />);

      fireEvent.click(screen.getByText('Disconnect'));

      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('Server Mute: keeps the menu open and shows the refusal in a role="alert"', async () => {
      mockApiFetch.mockImplementation(async () => jsonResponse(403, { error: RANK_ERROR }));
      render(<VoiceParticipantContextMenu {...baseProps} />);

      fireEvent.click(screen.getByText('Server Mute'));

      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
      expect(onClose).not.toHaveBeenCalled();
      expect(mockApiFetch).toHaveBeenCalledWith(
        `/api/v1/servers/${SERVER_ID}/voice/${TARGET_ID}/mute`,
        { method: 'POST' }
      );
    });

    it('a repeat re-announces it as a new element', async () => {
      mockDisconnect.mockImplementation(async () => jsonResponse(403, { error: RANK_ERROR }));
      render(<VoiceParticipantContextMenu {...baseProps} />);

      fireEvent.click(screen.getByText('Disconnect'));
      const first = await screen.findByRole('alert');

      fireEvent.click(screen.getByText('Disconnect'));
      await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
      expect(first).not.toBeInTheDocument();
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('does not carry over to a different target', async () => {
      mockDisconnect.mockImplementation(async () => jsonResponse(403, { error: RANK_ERROR }));
      seedTarget(3, OTHER_TARGET_ID);
      const { rerender } = render(<VoiceParticipantContextMenu {...baseProps} />);
      fireEvent.click(screen.getByText('Disconnect'));
      await screen.findByRole('alert');

      rerender(
        <VoiceParticipantContextMenu
          {...baseProps}
          participant={{ ...participant, userId: OTHER_TARGET_ID }}
        />
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it.each([
      ['another 403 text', () => jsonResponse(403, { error: 'Missing permission' })],
      ['a 500', () => jsonResponse(500, { error: RANK_ERROR })],
      ['a 2xx', () => jsonResponse(200, {})],
    ])('Move closes on %s', async (_name, makeResponse) => {
      mockMove.mockImplementation(async () => makeResponse());
      render(<VoiceParticipantContextMenu {...baseProps} />);
      fireEvent.click(screen.getByText('Move to'));
      fireEvent.click(screen.getByText('Other Voice'));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it.each([
      ['another 403 text', () => jsonResponse(403, { error: 'Missing permission' })],
      ['a 500', () => jsonResponse(500, { error: RANK_ERROR })],
      ['a 2xx', () => jsonResponse(200, {})],
    ])('Disconnect closes on %s', async (_name, makeResponse) => {
      mockDisconnect.mockImplementation(async () => makeResponse());
      render(<VoiceParticipantContextMenu {...baseProps} />);
      fireEvent.click(screen.getByText('Disconnect'));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('Move and Disconnect close on a network error', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockMove.mockRejectedValue(new Error('network down'));
      mockDisconnect.mockRejectedValue(new Error('network down'));
      const first = render(<VoiceParticipantContextMenu {...baseProps} />);
      fireEvent.click(screen.getByText('Move to'));
      fireEvent.click(screen.getByText('Other Voice'));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      first.unmount();

      render(<VoiceParticipantContextMenu {...baseProps} />);
      fireEvent.click(screen.getByText('Disconnect'));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      errorSpy.mockRestore();
    });

    it('Server Mute closes on a 500 and on a network error', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockApiFetch.mockImplementationOnce(async () => jsonResponse(500, { error: RANK_ERROR }));
      const first = render(<VoiceParticipantContextMenu {...baseProps} />);
      fireEvent.click(screen.getByText('Server Mute'));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      first.unmount();

      mockApiFetch.mockRejectedValueOnce(new Error('network down'));
      render(<VoiceParticipantContextMenu {...baseProps} />);
      fireEvent.click(screen.getByText('Server Mute'));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      errorSpy.mockRestore();
    });
  });
});

describe('VoiceParticipantContextMenu without the capability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    mockMove.mockResolvedValue(jsonResponse(200, {}));
    mockDisconnect.mockResolvedValue(jsonResponse(200, {}));
    useUserStore.setState({ user: { id: VIEWER_ID, username: 'me' } as never });
    useServerStore.setState({ servers: [{ ...mockServer, id: SERVER_ID, owner_id: OWNER_ID }] });
    seedVoiceChannels();
    // A higher-ranked target changes nothing: the rank is not consulted.
    seedTarget(9);
  });

  it('shows Mute, Deafen, Server Mute and Server Deafen from the parents alone', () => {
    seedViewer({
      perms: BASE_PERMISSIONS | MUTE_MEMBERS | DEAFEN_MEMBERS,
      anyRankCapability: false,
    });
    render(<VoiceParticipantContextMenu {...baseProps} />);
    expectVisible(['Mute', 'Deafen', 'Server Mute', 'Server Deafen']);
  });

  it('shows Move to and Disconnect from MOVE_MEMBERS alone', () => {
    seedViewer({ perms: BASE_PERMISSIONS | MOVE_MEMBERS, anyRankCapability: false });
    render(<VoiceParticipantContextMenu {...baseProps} />);
    expectVisible(['Move to', 'Disconnect']);
  });

  it('hides every voice action without the parents, even holding the sub-bits', () => {
    seedViewer({ perms: BASE_PERMISSIONS | ALL_ANY_RANK, anyRankCapability: false });
    render(<VoiceParticipantContextMenu {...baseProps} />);
    expectVisible([]);
  });

  it('shows the same DOM as a menu that never heard of the capability', () => {
    seedViewer({ perms: ALL_PARENTS, anyRankCapability: false });
    const { container } = render(<VoiceParticipantContextMenu {...baseProps} />);
    const html = container.ownerDocument.body.innerHTML;
    expect(html).toContain('Server Mute');
    expect(html).toContain('Disconnect');
    expect(html).not.toContain('ctx-enforcement-alert');
  });

  it('hides every action for self', () => {
    seedViewer({ perms: ALL_PARENTS, anyRankCapability: false });
    render(
      <VoiceParticipantContextMenu
        {...baseProps}
        participant={{ ...participant, userId: VIEWER_ID }}
      />
    );
    expectVisible([]);
  });

  it('hides Server Mute and Server Deafen for an Owner target (the canModerate gate)', () => {
    // Today's gate: canModerate is false for the Owner, so no server items; the
    // session items remain because they read canMute and canDeafen only.
    seedViewer({ perms: ALL_PARENTS, anyRankCapability: false });
    render(
      <VoiceParticipantContextMenu
        {...baseProps}
        participant={{ ...participant, userId: OWNER_ID }}
        ownerUserId={OWNER_ID}
      />
    );
    expect(screen.queryByText('Server Mute')).not.toBeInTheDocument();
    expect(screen.queryByText('Server Deafen')).not.toBeInTheDocument();
    expect(screen.getByText('Mute')).toBeInTheDocument();
  });
});

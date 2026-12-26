import { render, screen, fireEvent, act, within } from '../../../test-utils';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useInviteStore } from '@/renderer/stores/chat/inviteStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import { mockServer, mockServer2 } from '../../../mocks/fixtures';
import { ESCALATION_ERROR } from '@/renderer/components/Permissions/anyRankRefusal';
import type { Role } from '@/renderer/types/server';
import {
  ServerCapabilitiesSchema,
  useClientConfigStore,
} from '@/renderer/stores/ui/clientConfigStore';
import {
  MANAGE_SERVER,
  ADMIN_PERMISSIONS,
  BASE_PERMISSIONS,
  MANAGE_ROLES,
  MANAGE_ROLES_ASSIGN,
  INVITE,
} from '@/renderer/utils/policy/permissions';
import { vi } from 'vitest';

// Mock apiFetch
const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  API_BASE: 'http://localhost:8080',
}));

// Mock LoadingSpinner
vi.mock('@/renderer/components/Auth/LoadingSpinner', () => ({
  default: () => <div data-testid="loading-spinner" />,
}));

// Mock ImageCropEditor
vi.mock('@/renderer/components/ui/ImageCropEditor', () => ({
  default: () => null,
}));

// Mock EmojiPicker
vi.mock('@/renderer/components/EmojiPicker/LazyEmojiPicker', () => ({
  default: () => <div data-testid="emoji-picker" />,
}));

// Mock PermissionGrid
vi.mock('@/renderer/components/Permissions/PermissionGrid', () => ({
  default: ({ value, onChange }: { value: bigint; onChange: (v: bigint) => void }) => (
    <div data-testid="permission-grid" onClick={() => onChange(value | 1n)}>
      PermissionGrid
    </div>
  ),
}));

// Mock ToggleSwitch
vi.mock('@/renderer/components/Settings/ToggleSwitch', () => ({
  default: ({
    checked,
    onChange,
    disabled,
  }: {
    checked: boolean;
    onChange: (v: boolean) => void;
    disabled?: boolean;
  }) => (
    <button
      data-testid="toggle-switch"
      data-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      Toggle
    </button>
  ),
}));

// Mock useParams and useNavigate
const mockNavigate = vi.fn();
vi.mock('react-router', async () => {
  const actual = await vi.importActual('react-router');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ serverId: 'server-1' }),
  };
});

// Mock clipboard
Object.assign(navigator, {
  clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
});

import ServerSettingsPage from '@/renderer/components/Servers/ServerSettingsPage';

const mockRoles: Role[] = [
  {
    id: 'role-default',
    server_id: 'server-1',
    name: '@everyone',
    color: '#99aab5',
    permissions: '0',
    position: 0,
    is_default: true,
    display_separately: false,
    mentionable: false,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  },
  {
    id: 'role-admin',
    server_id: 'server-1',
    name: 'Admin',
    color: '#3498db',
    permissions: '1024',
    position: 2,
    is_default: false,
    display_separately: true,
    mentionable: true,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  },
];

const allPerms = ADMIN_PERMISSIONS | MANAGE_SERVER | MANAGE_ROLES | MANAGE_ROLES_ASSIGN | INVITE;

describe('ServerSettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useServerStore.setState({ servers: [mockServer] });
    useInviteStore.setState({
      invites: {},
      fetchInvites: vi.fn().mockResolvedValue(undefined),
      createInvite: vi.fn().mockResolvedValue(null),
    });
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: {},
      fetchRoles: vi.fn().mockResolvedValue(undefined),
      createRole: vi.fn().mockResolvedValue(null),
      updateRole: vi.fn().mockResolvedValue(undefined),
      deleteRole: vi.fn().mockResolvedValue(true),
      assignRole: vi.fn().mockResolvedValue(undefined),
      unassignRole: vi.fn().mockResolvedValue(undefined),
    });
    useMemberStore.setState({
      members: [],
      fetchMembers: vi.fn().mockResolvedValue(undefined),
    });
  });

  it('renders Server Settings title', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText('Server Settings')).toBeInTheDocument();
  });

  it('renders back button', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText('Back to app')).toBeInTheDocument();
  });

  it('closes the settings overlay on back button click', async () => {
    const { useSettingsOverlayStore } = await import('@/renderer/stores/ui/settingsOverlayStore');
    useSettingsOverlayStore.getState().openSettings('server', { serverId: 'server-1' });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Back to app'));
    expect(useSettingsOverlayStore.getState().open).toBeNull();
  });

  // #3456 §3.6a: "Back to Server Settings" swaps this page in for App Settings inside a
  // dialog that is already open, so the control that held focus is gone.
  // Mutant: the mount effect removed (focus stays on <body>).
  it('puts focus on the active section when it opens with nothing focused', async () => {
    const { useSettingsOverlayStore } = await import('@/renderer/stores/ui/settingsOverlayStore');
    useSettingsOverlayStore
      .getState()
      .openSettings('server', { serverId: 'server-1', section: 'roles' });
    (document.activeElement as HTMLElement | null)?.blur();

    try {
      render(<ServerSettingsPage serverId="server-1" />);

      expect(document.activeElement).toBe(screen.getByRole('button', { name: /Roles/ }));
    } finally {
      // The store is module state, and the cases after this one expect General.
      useSettingsOverlayStore.getState().close();
    }
  });

  // Mutant: the effect taking focus from wherever it already is.
  it('leaves focus alone when something already holds it', () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();

    render(<ServerSettingsPage serverId="server-1" />);

    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('shows "Server not found" when server does not exist', () => {
    useServerStore.setState({ servers: [] });
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText('Server not found.')).toBeInTheDocument();
  });

  it('shows General nav item', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText('General')).toBeInTheDocument();
  });

  it('shows Roles nav item when user has MANAGE_ROLES permission', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText('Roles')).toBeInTheDocument();
  });

  it('shows Members nav item when user has MANAGE_ROLES_ASSIGN permission', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText('Members')).toBeInTheDocument();
  });

  it('hides Roles nav item when user lacks MANAGE_ROLES permission', () => {
    usePermissionStore.setState({ serverPermissions: { 'server-1': BASE_PERMISSIONS } });
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.queryByText('Roles')).not.toBeInTheDocument();
  });

  it('hides Members nav item when user lacks MANAGE_ROLES_ASSIGN permission', () => {
    usePermissionStore.setState({ serverPermissions: { 'server-1': BASE_PERMISSIONS } });
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.queryByText('Members')).not.toBeInTheDocument();
  });

  it('does not expose a server icon path as an anonymous image source', () => {
    useServerStore.setState({
      servers: [{ ...mockServer, icon_url: '/api/v1/media/server-icons/server-1' }],
    });
    render(<ServerSettingsPage serverId="server-1" />);
    const iconImg = document.querySelector('img.icon-preview') as HTMLImageElement | null;
    expect(iconImg).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(mockApiFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/media/server-icons/'),
      expect.anything(),
      expect.anything()
    );
  });

  it('does not expose a server banner path as an anonymous image source', () => {
    useServerStore.setState({
      servers: [
        {
          ...mockServer,
          banner_url: '/api/v1/media/server-banners/server-1',
        },
      ],
    });
    render(<ServerSettingsPage serverId="server-1" />);
    const bannerImg = document.querySelector('img.banner-preview') as HTMLImageElement | null;
    expect(bannerImg).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove banner' }));
    expect(screen.queryByRole('button', { name: 'Remove banner' })).not.toBeInTheDocument();
  });

  it('renders Server Info section with server name input', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    // "Server Info" appears in both nav tree and section heading
    expect(screen.getAllByText('Server Info').length).toBeGreaterThanOrEqual(1);
    const input = screen.getByPlaceholderText('My Awesome Server') as HTMLInputElement;
    expect(input.value).toBe('Test Server');
  });

  it('renders Content Safety section', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    // "Content Safety" appears in both nav tree and section heading
    expect(screen.getAllByText('Content Safety').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Allow Embedded Content')).toBeInTheDocument();
  });

  it('renders Invite Code section for users with INVITE permission', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    // "Invite Code" appears in both nav tree and section heading
    expect(screen.getAllByText('Invite Code').length).toBeGreaterThanOrEqual(1);
  });

  it('renders Save Changes button', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText('Save Changes')).toBeInTheDocument();
  });

  it('updates name on input change', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    const input = screen.getByPlaceholderText('My Awesome Server') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'New Name' } });
    expect(input.value).toBe('New Name');
  });

  it('shows character count', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText(/11\/100 characters/)).toBeInTheDocument();
  });

  it('validates empty server name on submit', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    const input = screen.getByPlaceholderText('My Awesome Server');
    fireEvent.change(input, { target: { value: '  ' } });
    fireEvent.click(screen.getByText('Save Changes'));
    expect(screen.getByText('Server name is required')).toBeInTheDocument();
  });

  it('submits form on Save Changes click', async () => {
    mockApiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ server: { ...mockServer, name: 'Updated' } }),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Save Changes'));
    await vi.waitFor(() => {
      expect(mockApiFetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/servers/server-1'),
        expect.objectContaining({ method: 'PATCH' }),
        expect.objectContaining({ context: expect.anything() })
      );
    });
  });

  it('shows error on failed save', async () => {
    mockApiFetch.mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'Server name taken' }),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Save Changes'));
    await vi.waitFor(() => {
      expect(screen.getByText('Server name taken')).toBeInTheDocument();
    });
  });

  it('switches to Roles section on nav click', () => {
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Roles'));
    expect(screen.getByText('+ Create Role')).toBeInTheDocument();
  });

  it('switches to Members section on nav click', () => {
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    useMemberStore.setState({
      members: [
        {
          user_id: 'user-1',
          username: 'testuser',
          display_name: 'Test User',
          avatar_url: null,
          roles: [{ role_id: 'role-admin', role_name: 'Admin', role_color: '#3498db' }],
        },
      ],
      fetchMembers: vi.fn().mockResolvedValue(undefined),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Members'));
    // "Member List" appears in both nav tree and section heading
    expect(screen.getAllByText('Member List').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Test User')).toBeInTheDocument();
  });

  it('member list shows initial letter when no avatar_url', () => {
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    useMemberStore.setState({
      members: [
        {
          user_id: 'user-no-avatar',
          username: 'noavatar',
          display_name: 'Zara',
          avatar_url: null,
          roles: [],
        },
      ],
      fetchMembers: vi.fn().mockResolvedValue(undefined),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Members'));
    // The fallback avatar should show the first letter of the display name
    const initial = screen.getByText('Z');
    expect(initial).toBeInTheDocument();
    expect(initial.className).toContain('member-avatar--initial');
  });

  it('member list shows username initial when no display_name or avatar_url', () => {
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    useMemberStore.setState({
      members: [
        {
          user_id: 'user-no-avatar-2',
          username: 'bobsmith',
          display_name: '',
          avatar_url: null,
          roles: [],
        },
      ],
      fetchMembers: vi.fn().mockResolvedValue(undefined),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Members'));
    const initial = screen.getByText('B');
    expect(initial).toBeInTheDocument();
    expect(initial.className).toContain('member-avatar--initial');
  });

  it('shows role editor when role is selected', () => {
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Roles'));
    fireEvent.click(screen.getByText('Admin'));
    expect(screen.getByText('Role Name')).toBeInTheDocument();
    expect(screen.getByText('Role Color')).toBeInTheDocument();
    expect(screen.getByText('Display Separately')).toBeInTheDocument();
    expect(screen.getByText('Mentionable')).toBeInTheDocument();
  });

  it('shows role editor placeholder text when no role selected', () => {
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Roles'));
    expect(screen.getByText('Select a role to edit, or create a new one.')).toBeInTheDocument();
  });

  it('shows Delete button for non-default roles', () => {
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Roles'));
    fireEvent.click(screen.getByText('Admin'));
    expect(screen.getByText('Delete')).toBeInTheDocument();
  });

  it('hides Delete button for default role', () => {
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Roles'));
    fireEvent.click(screen.getByText('@everyone'));
    expect(screen.queryByText('Delete')).not.toBeInTheDocument();
  });

  it('shows "No members found" when list is empty', () => {
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Members'));
    expect(screen.getByText('No members found.')).toBeInTheDocument();
  });

  it('shows Generate Invite Code when no active invite', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText('Generate Invite Code')).toBeInTheDocument();
  });

  it('shows existing invite code', () => {
    useInviteStore.setState({
      invites: {
        'server-1': [
          {
            id: 'inv-1',
            server_id: 'server-1',
            code: 'TESTCODE',
            created_by: 'user-1',
            max_uses: 0,
            uses: 0,
            expires_at: null,
            created_at: '2025-01-01T00:00:00Z',
          },
        ],
      },
      fetchInvites: vi.fn().mockResolvedValue(undefined),
      createInvite: vi.fn().mockResolvedValue(null),
    });
    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByText('TESTCODE')).toBeInTheDocument();
  });

  describe('invite copy button', () => {
    const invite = {
      id: 'inv-1',
      server_id: 'server-1',
      code: 'TESTCODE',
      created_by: 'user-1',
      max_uses: 0,
      uses: 0,
      expires_at: null,
      created_at: '2025-01-01T00:00:00Z',
    };

    beforeEach(() => {
      useInviteStore.setState({
        invites: { 'server-1': [invite] },
        fetchInvites: vi.fn().mockResolvedValue(undefined),
        createInvite: vi.fn().mockResolvedValue(null),
      });
    });

    it('shows Copied! once the clipboard write succeeds', async () => {
      render(<ServerSettingsPage serverId="server-1" />);
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('TESTCODE');
      expect(await screen.findByRole('button', { name: 'Copied!' })).toBeInTheDocument();
    });

    it('copies through the Electron clipboard when it is available', async () => {
      const electron = globalThis as unknown as { electron?: { writeClipboard?: unknown } };
      const original = electron.electron;
      const writeClipboard = vi.fn().mockResolvedValue(undefined);
      electron.electron = { ...original, writeClipboard };
      try {
        render(<ServerSettingsPage serverId="server-1" />);
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        expect(await screen.findByRole('button', { name: 'Copied!' })).toBeInTheDocument();
        expect(writeClipboard).toHaveBeenCalledWith('TESTCODE');
        expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
      } finally {
        electron.electron = original;
      }
    });

    it('keeps Copy and warns when the clipboard write fails', async () => {
      vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      render(<ServerSettingsPage serverId="server-1" />);
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('Invite code copy failed'));
      expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
      warn.mockRestore();
    });
  });

  it('shows subsection nav items for general section', () => {
    render(<ServerSettingsPage serverId="server-1" />);
    // Each subsection label appears in both the nav tree and the section heading
    expect(screen.getAllByText('Server Info').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('Content Safety').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('Invite Code').length).toBeGreaterThanOrEqual(2);
  });
});

describe('ServerSettingsPage quick-profile direct messages', () => {
  const openDM = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useServerStore.setState({ servers: [mockServer] });
    useInviteStore.setState({ invites: {}, fetchInvites: vi.fn().mockResolvedValue(undefined) });
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms },
      serverRoles: { 'server-1': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
    });
    useMemberStore.setState({
      members: [
        {
          user_id: 'member-1',
          username: 'recipient',
          display_name: 'Recipient',
          avatar_url: null,
          roles: [],
        },
      ],
      fetchMembers: vi.fn().mockResolvedValue(undefined),
    });
    useUserStore.setState({
      user: { id: 'viewer-id', username: 'viewer', email: 'viewer@test.com', email_verified: true },
    });
    useDMStore.setState({ openDM: openDM as never });
  });

  const openDirtyQuickProfile = () => {
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.change(screen.getByPlaceholderText('My Awesome Server'), {
      target: { value: 'Renamed Server' },
    });
    fireEvent.click(screen.getByText('Members'));
    fireEvent.click(screen.getByRole('button', { name: "View Recipient's profile" }));
  };

  it('keeps the real quick profile open when the viewer cancels its discard prompt', async () => {
    openDirtyQuickProfile();

    fireEvent.click(await screen.findByRole('button', { name: 'Send Message' }));

    const prompt = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    expect(prompt).toHaveTextContent(
      'Opening a direct message leaves Server Settings. Your unsaved changes here will be lost.'
    );
    const cancel = within(prompt).getByRole('button', { name: 'Cancel' });
    fireEvent.mouseDown(cancel);
    fireEvent.click(cancel);

    expect(await screen.findByRole('button', { name: 'Send Message' })).toBeEnabled();
    expect(screen.queryByRole('dialog', { name: 'Discard unsaved changes?' })).toBeNull();
    expect(openDM).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Profile for Recipient' })).toBeInTheDocument();
  });

  it('shows a retryable error when opening fails after the viewer discards edits', async () => {
    openDM.mockRejectedValueOnce(new Error('network'));
    openDirtyQuickProfile();

    fireEvent.click(await screen.findByRole('button', { name: 'Send Message' }));
    const prompt = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    const discard = within(prompt).getByRole('button', { name: 'Discard Changes' });
    // The prompt lives outside the card. Exercise its document mousedown handler too.
    fireEvent.mouseDown(discard);
    fireEvent.click(discard);

    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open this conversation');
    expect(openDM).toHaveBeenCalledOnce();
    expect(screen.getByRole('dialog', { name: 'Profile for Recipient' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send Message' })).toBeEnabled();
  });
});

describe('ServerSettingsPage members: refused role toggles', () => {
  const ESCALATION_COPY =
    'You can only give someone a role whose permissions you hold yourself, including its "any rank" settings.';
  const refused = (status: number, body: unknown) => ({
    ok: false,
    kind: 'refused',
    status,
    body,
    context: { accountId: 'acct-1' },
  });
  const memberWithAdmin = (id: string, name: string) => ({
    user_id: id,
    username: name,
    display_name: name,
    avatar_url: null,
    roles: [{ role_id: 'role-admin', role_name: 'Admin', role_color: '#3498db', position: 2 }],
  });
  const rowOf = (name: string) => screen.getByText(name).closest('.member-row') as HTMLElement;

  let fetchMembers: ReturnType<typeof vi.fn>;
  let unassignRole: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMembers = vi.fn().mockResolvedValue(undefined);
    unassignRole = vi.fn();
    useServerStore.setState({ servers: [mockServer, mockServer2] });
    useInviteStore.setState({ invites: {}, fetchInvites: vi.fn().mockResolvedValue(undefined) });
    usePermissionStore.setState({
      serverPermissions: { 'server-1': allPerms, 'server-2': allPerms },
      serverRoles: { 'server-1': mockRoles, 'server-2': mockRoles },
      fetchRoles: vi.fn().mockResolvedValue(undefined),
      assignRole: vi.fn().mockResolvedValue({ ok: true }),
      unassignRole: unassignRole as never,
    });
    useMemberStore.setState({
      members: [memberWithAdmin('m1', 'Alpha'), memberWithAdmin('m2', 'Bravo')],
      fetchMembers: fetchMembers as never,
    });
  });

  const openMembers = () => {
    const view = render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByText('Members'));
    return view;
  };
  const removeFrom = async (name: string) => {
    // Opening Members already reads the list; count only the read after the toggle.
    fetchMembers.mockClear();
    await act(async () => {
      fireEvent.click(within(rowOf(name)).getByRole('button', { name: 'Remove Admin role' }));
    });
  };

  // Mutant: the alert never set, or set for every row.
  it('shows the line in the refused member row only, worded for a removal', async () => {
    unassignRole.mockResolvedValue(refused(403, { error: ESCALATION_ERROR }));
    openMembers();

    await removeFrom('Alpha');

    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveClass('member-role-alert');
    // A removal never gets the escalation copy.
    expect(alerts[0]).toHaveTextContent("Couldn't remove the role. Try again.");
    expect(alerts[0]).not.toHaveTextContent(ESCALATION_COPY);
    expect(rowOf('Alpha')).toContainElement(alerts[0]);
    expect(rowOf('Bravo')).not.toContainElement(alerts[0]);
  });

  it('words an escalation on assign and still re-reads the members', async () => {
    const assignRole = vi.fn().mockResolvedValue(refused(403, { error: ESCALATION_ERROR }));
    usePermissionStore.setState({ assignRole: assignRole as never });
    useMemberStore.setState({
      members: [{ ...memberWithAdmin('m1', 'Alpha'), roles: [] }, memberWithAdmin('m2', 'Bravo')],
    });
    openMembers();
    fetchMembers.mockClear();

    const addButton = rowOf('Alpha').querySelector('.member-role-add-btn') as HTMLElement;
    await act(async () => {
      fireEvent.click(addButton);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Admin/ }));
    });

    expect(assignRole).toHaveBeenCalledWith('server-1', 'm1', 'role-admin');
    expect(screen.getByRole('alert')).toHaveTextContent(ESCALATION_COPY);
    expect(rowOf('Alpha')).toContainElement(screen.getByRole('alert'));
    expect(fetchMembers).toHaveBeenCalledWith('server-1');
  });

  it('still re-reads the members after a refused toggle', async () => {
    unassignRole.mockResolvedValue({ ok: false, kind: 'network' });
    openMembers();

    await removeFrom('Alpha');

    expect(fetchMembers).toHaveBeenCalledWith('server-1');
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't remove the role. Try again.");
  });

  // Mutant: setRoleRefusal(null) dropped from the start of the toggle.
  it('clears the alert on the next toggle', async () => {
    unassignRole
      .mockResolvedValueOnce(refused(404, { error: 'Not found' }))
      .mockResolvedValueOnce({ ok: true });
    openMembers();

    await removeFrom('Alpha');
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    await removeFrom('Bravo');

    expect(unassignRole).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows no alert after a successful toggle', async () => {
    unassignRole.mockResolvedValue({ ok: true });
    openMembers();

    await removeFrom('Alpha');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(fetchMembers).toHaveBeenCalledWith('server-1');
  });

  // Mutant: the serverId guard on the prop removed.
  it('hides the alert when the page switches to another server', async () => {
    unassignRole.mockResolvedValue(refused(404, { error: 'Not found' }));
    const view = openMembers();
    await removeFrom('Alpha');
    expect(screen.getByRole('alert')).toBeInTheDocument();

    view.rerender(<ServerSettingsPage serverId="server-2" />);
    // The page resets to General on a server change; open Members again, where the
    // same member ids are listed for the other server.
    fireEvent.click(screen.getByText('Members'));

    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('ServerSettingsPage — Airspace tab & content-filter 400 routing (#442)', () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    usePermissionStore.setState({
      serverPermissions: { 'server-1': MANAGE_SERVER },
    });
    useServerStore.setState({
      servers: [
        {
          id: 'server-1',
          name: 'Flight Deck',
          owner_id: 'user-1',
          allow_embedded_content: false,
          role: 'owner',
          created_at: '2026-12-18T00:00:00Z',
          updated_at: '2026-12-18T00:00:00Z',
        },
      ],
    });
  });

  it('shows the Airspace nav item for MANAGE_SERVER and routes directory_listing_disallowed to the name input', async () => {
    mockApiFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/api/v1/servers/server-1') && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            error: 'Server name is not allowed for Airspace listing.',
            code: 'directory_listing_disallowed',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ invites: [], roles: [], members: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(<ServerSettingsPage serverId="server-1" />);
    expect(screen.getByRole('button', { name: /Airspace/i })).toBeInTheDocument();

    const nameInput = screen.getByLabelText(/Server Name/i);
    fireEvent.change(nameInput, { target: { value: 'Blocked Name' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    expect(
      await screen.findByText('Server name is not allowed for Airspace listing.')
    ).toBeInTheDocument();
  });

  it('removes the Airspace tab and its open section when the server lacks airspaceSupported', async () => {
    const setFeatures = (features: object) =>
      act(() =>
        useClientConfigStore.setState({
          serverCapabilities: ServerCapabilitiesSchema.parse({
            auth: { oauthProviders: [] },
            features,
          }),
        })
      );
    mockApiFetch.mockImplementation(() => new Promise(() => {}));
    setFeatures({ airspaceSupported: true });
    try {
      render(<ServerSettingsPage serverId="server-1" />);
      fireEvent.click(screen.getByRole('button', { name: 'Airspace' }));
      expect(screen.getByText('Loading Airspace directory settings…')).toBeInTheDocument();

      setFeatures({});

      expect(screen.queryByRole('button', { name: 'Airspace' })).not.toBeInTheDocument();
      expect(screen.queryByText('Loading Airspace directory settings…')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'General' })).toBeInTheDocument();
    } finally {
      act(() => useClientConfigStore.setState({ serverCapabilities: null }));
    }
  });
});

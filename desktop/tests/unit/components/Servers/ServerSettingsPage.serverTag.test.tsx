import { vi, describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useInviteStore } from '@/renderer/stores/chat/inviteStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { mockServer } from '../../../mocks/fixtures';
import { ADMIN_PERMISSIONS, MANAGE_SERVER } from '@/renderer/utils/policy/permissions';

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  API_BASE: 'http://localhost:8080',
}));

vi.mock('@/renderer/components/Auth/LoadingSpinner', () => ({
  default: () => <div data-testid="loading-spinner" />,
}));

vi.mock('@/renderer/components/ui/ImageCropEditor', () => ({
  default: () => null,
}));

vi.mock('@/renderer/components/EmojiPicker/LazyEmojiPicker', () => ({
  default: () => null,
}));

vi.mock('react-router', async () => {
  const actual = await vi.importActual('react-router');
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useParams: () => ({ serverId: 'server-1' }),
  };
});

import ServerSettingsPage from '@/renderer/components/Servers/ServerSettingsPage';

function setupServer(overrides: Record<string, unknown> = {}) {
  const server = {
    ...mockServer,
    id: 'server-1',
    name: 'Test Server',
    allow_embedded_content: false,
    server_tier: 'mach2',
    server_tag: null,
    ...overrides,
  };
  useServerStore.setState({ servers: [server] });
  usePermissionStore.setState({
    serverPermissions: { 'server-1': ADMIN_PERMISSIONS | MANAGE_SERVER },
    serverRoles: {},
    fetchRoles: vi.fn().mockResolvedValue(undefined),
  });
  useMemberStore.setState({
    members: [],
    membersServerId: 'server-1',
    fetchMembers: vi.fn().mockResolvedValue(undefined),
  });
  useInviteStore.setState({
    invites: {},
    fetchInvites: vi.fn().mockResolvedValue(undefined),
  });
  useClientConfigStore.setState({
    serverCapabilities: {
      auth: { oauthProviders: [] },
      features: { serverTagsSupported: true },
    },
  });
  return server;
}

describe('ServerSettingsPage — Server Tag validation & removal (#2477)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApiFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              server: {
                id: 'server-1',
                name: parsed.name ?? 'Test Server',
                server_tag: parsed.server_tag ?? null,
              },
            }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ roles: [], invites: [], members: [] }),
      });
    });
  });

  it('does not block saving server name when user clicks an icon/color before typing tag text on an untagged server', async () => {
    setupServer({ server_tier: 'mach2', server_tag: null });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Server Boost' }));

    // Pick an icon and color swatch while tag text is still empty
    fireEvent.click(screen.getByRole('button', { name: 'Crown' }));
    fireEvent.click(screen.getByRole('button', { name: 'Violet' }));

    // Rename server and submit
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    const nameInput = screen.getByLabelText(/Server Name/i);
    fireEvent.change(nameInput, { target: { value: 'Renamed Server' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => {
      const patchCall = mockApiFetch.mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(patchCall).toBeDefined();
      const body = JSON.parse(String(patchCall?.[1]?.body));
      expect(body).toEqual({ name: 'Renamed Server' });
      expect('server_tag' in body).toBe(false);
    });
  });

  it('blocks save with inline error when tag text is invalid (1 char)', async () => {
    setupServer({ server_tier: 'mach2', server_tag: null });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Server Boost' }));

    fireEvent.change(screen.getByLabelText('Tag Text'), { target: { value: 'A' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    expect(await screen.findByText(/Tag must be 2–5 characters\./i)).toBeInTheDocument();
    expect(mockApiFetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it('resets dirty on Remove Tag for an untagged entitled server, and sends server_tag: null when removing on a downgraded server', async () => {
    // 1. Untagged entitled server: typing a draft then clicking Remove Tag resets dirty cleanly
    setupServer({ server_tier: 'mach2', server_tag: null });
    const { unmount } = render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Server Boost' }));

    fireEvent.change(screen.getByLabelText('Tag Text'), { target: { value: 'TEMP' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Tag' }));
    expect(
      screen.queryByText(/Server tag will be removed when you save changes/i)
    ).not.toBeInTheDocument();
    unmount();

    // 2. Downgraded server with suppressed server_tag: null: Remove Tag stays available and sends server_tag: null
    setupServer({ server_tier: 'groundspeed', server_tag: null });
    render(<ServerSettingsPage serverId="server-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Server Boost' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove saved tag' }));
    expect(
      screen.getByText(/Server tag will be removed when you save changes/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => {
      const patchCall = mockApiFetch.mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(patchCall).toBeDefined();
      const body = JSON.parse(String(patchCall?.[1]?.body));
      expect(body).toEqual({ name: 'Test Server', server_tag: null });
    });
  });
});

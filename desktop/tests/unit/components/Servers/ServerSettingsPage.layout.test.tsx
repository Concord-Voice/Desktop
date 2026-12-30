import { act, fireEvent, render, screen, waitFor, within } from '../../../test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useInviteStore } from '@/renderer/stores/chat/inviteStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import {
  ServerCapabilitiesSchema,
  useClientConfigStore,
} from '@/renderer/stores/ui/clientConfigStore';
import {
  INVITE,
  MANAGE_ROLES,
  MANAGE_ROLES_ASSIGN,
  MANAGE_SERVER,
} from '@/renderer/utils/policy/permissions';
import type { ServerWithRole } from '@/renderer/types/server';
import { mockServer } from '../../../mocks/fixtures';

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  API_BASE: 'http://localhost:8080',
}));
// Confirming uploads to the URL the server keeps for good, so it equals the stored one.
vi.mock('@/renderer/components/ui/ImageCropEditor', () => ({
  default: ({
    isOpen,
    title,
    onConfirm,
  }: {
    isOpen: boolean;
    title: string;
    onConfirm: (url: string) => void;
  }) =>
    isOpen ? (
      <button type="button" onClick={() => onConfirm('/api/v1/media/server-icons/a')}>
        {title}
      </button>
    ) : null,
}));
vi.mock('react-router', async () => ({
  ...(await vi.importActual('react-router')),
  useNavigate: () => vi.fn(),
}));

import ServerSettingsPage from '@/renderer/components/Servers/ServerSettingsPage';

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const patches = () =>
  mockApiFetch.mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>);

const ALL = MANAGE_SERVER | MANAGE_ROLES | MANAGE_ROLES_ASSIGN | INVITE;

let onPatch: (body: Record<string, unknown>) => Response;

function setup(overrides: Partial<ServerWithRole> = {}, permissions = ALL) {
  useServerStore.setState({
    servers: [{ ...mockServer, name: 'Test Server', server_tier: 'mach2', ...overrides }],
  });
  usePermissionStore.setState({ serverPermissions: { 'server-1': permissions } });
  return render(<ServerSettingsPage serverId="server-1" />);
}

const open = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const nameField = () => screen.getByLabelText('Server Name') as HTMLInputElement;
const rename = (value: string) => fireEvent.change(nameField(), { target: { value } });
const bar = () => screen.queryByText('You have unsaved changes.');
const save = () => open('Save Changes');

beforeEach(() => {
  vi.clearAllMocks();
  onPatch = (body) =>
    reply(200, {
      server: {
        name: body.name,
        allow_embedded_content: body.allow_embedded_content ?? false,
        server_tag: body.server_tag ?? null,
        updated_at: '2026-12-30T00:00:00Z',
      },
    });
  mockApiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') return onPatch(JSON.parse(String(init.body)));
    if (url.includes('vanity-invite')) return reply(200, { slug: null, active: false });
    return reply(404, {});
  });
  useInviteStore.setState({ invites: {}, fetchInvites: vi.fn().mockResolvedValue(undefined) });
  useMemberStore.setState({ members: [], fetchMembers: vi.fn().mockResolvedValue(undefined) });
  usePermissionStore.setState({
    serverRoles: {},
    fetchRoles: vi.fn().mockResolvedValue(undefined),
  });
  useClientConfigStore.setState({
    serverCapabilities: ServerCapabilitiesSchema.parse({
      auth: { oauthProviders: [] },
      features: { serverTagsSupported: true, vanityInvitesSupported: true },
    }),
  });
});

describe('the save bar', () => {
  it('stays clean for a server record that omits the embed setting', () => {
    setup({ allow_embedded_content: undefined });
    expect(bar()).not.toBeInTheDocument();
  });

  it('saves edits from two sections in one request, then can save again', async () => {
    setup();
    rename('First');
    open('Safety');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Allow Embedded Content' }));
    save();

    expect(await screen.findByText('Server updated successfully!')).toBeInTheDocument();
    expect(patches()).toEqual([{ name: 'First', allow_embedded_content: true }]);
    expect(bar()).not.toBeInTheDocument();

    open('Overview');
    rename('Second');
    save();
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]).toEqual({ name: 'Second' });
  });

  it('Reset puts every section back', () => {
    setup();
    rename('Changed');
    open('Safety');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Allow Embedded Content' }));
    open('Reset');

    expect(bar()).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Allow Embedded Content' })).not.toBeChecked();
    open('Overview');
    expect(nameField().value).toBe('Test Server');
    expect(patches()).toEqual([]);
  });

  it('gives focus to the open section when the bar leaves with it', () => {
    setup();
    rename('Changed');
    const reset = screen.getByRole('button', { name: 'Reset' });
    reset.focus();
    fireEvent.click(reset);
    expect(screen.getByRole('button', { name: 'Overview' })).toHaveFocus();
  });

  it('opens the section of a bad field and focuses it', () => {
    setup();
    rename('  ');
    open('Safety');
    save();
    expect(screen.getByText('Server name is required')).toBeInTheDocument();
    expect(nameField()).toHaveFocus();

    rename('Good');
    open('Server Boost');
    fireEvent.change(screen.getByLabelText('Tag Text'), { target: { value: 'A' } });
    open('Overview');
    save();
    expect(screen.getByText(/Tag must be 2–5 characters/)).toBeInTheDocument();
    expect(screen.getByLabelText('Tag Text')).toHaveFocus();
    expect(patches()).toEqual([]);
  });

  it('shows a refused tag beside the tag', async () => {
    onPatch = () => reply(400, { error: 'Tag not allowed', code: 'directory_listing_reserved' });
    setup();
    open('Server Boost');
    fireEvent.change(screen.getByLabelText('Tag Text'), { target: { value: 'APEX' } });
    save();
    expect(await screen.findByText('Tag not allowed')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Tag Text')).toHaveFocus());
  });

  it('still saves on Enter in the name field', async () => {
    setup();
    rename('By Enter');
    fireEvent.submit(nameField().closest('form') as HTMLFormElement);
    await waitFor(() => expect(patches()).toEqual([{ name: 'By Enter' }]));
  });

  it('follows a live change in fields the user left alone, and keeps the edited one', () => {
    setup({
      icon_url: '/api/v1/media/server-icons/a',
      banner_url: '/api/v1/media/server-banners/a',
    });
    act(() =>
      useServerStore.getState().updateServer('server-1', {
        name: 'Renamed Elsewhere',
        icon_url: undefined,
        banner_url: undefined,
        allow_embedded_content: true,
        server_tag: { text: 'LIVE', icon: 'shield', color: 'cobalt' },
      })
    );
    expect(bar()).not.toBeInTheDocument();
    expect(nameField().value).toBe('Renamed Elsewhere');
    open('Server Boost');
    expect(screen.getByLabelText('Tag Text')).toHaveValue('LIVE');
    open('Overview');

    rename('Mine');
    act(() => useServerStore.getState().updateServer('server-1', { name: 'Theirs' }));
    expect(nameField().value).toBe('Mine');
    expect(bar()).toBeInTheDocument();
  });

  it('counts an undone tag edit as unedited, so it never restores the old tag', () => {
    setup({ server_tag: { text: 'OLD', icon: 'shield', color: 'cobalt' } });
    open('Server Boost');
    const tag = screen.getByLabelText('Tag Text');
    fireEvent.change(tag, { target: { value: 'OLDX' } });
    fireEvent.change(tag, { target: { value: 'OLD' } });
    act(() =>
      useServerStore.getState().updateServer('server-1', {
        server_tag: { text: 'NEW', icon: 'shield', color: 'cobalt' },
      })
    );
    expect(screen.getByLabelText('Tag Text')).toHaveValue('NEW');
    expect(bar()).not.toBeInTheDocument();
  });

  it('drops a tag draft when the server falls below its tier', () => {
    setup();
    open('Server Boost');
    fireEvent.change(screen.getByLabelText('Tag Text'), { target: { value: 'A' } });
    expect(bar()).toBeInTheDocument();
    act(() => useServerStore.getState().updateServer('server-1', { server_tier: 'mach1' }));
    expect(bar()).not.toBeInTheDocument();
  });

  it('saves a replaced icon although its URL is unchanged', async () => {
    setup({ icon_url: '/api/v1/media/server-icons/a' });
    const input = document.querySelector('.server-icon-upload input') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'i.png', { type: 'image/png' })] },
    });
    open('Crop Server Icon');
    save();
    await waitFor(() =>
      expect(patches()).toEqual([{ name: 'Test Server', icon_url: '/api/v1/media/server-icons/a' }])
    );
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });

  it('locks the images while a save is out', async () => {
    setup({ icon_url: '/api/v1/media/server-icons/a' });
    rename('Changed');
    save();
    expect(screen.getByRole('button', { name: 'Upload server icon' })).toBeDisabled();
    expect(await screen.findByText('Server updated successfully!')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload server icon' })).toBeEnabled();
  });

  it('stays where a draft may be, and says there which field was refused', async () => {
    setup();
    rename(' ');
    open('Server Boost');
    const slug = await screen.findByLabelText('Invite URL');
    fireEvent.change(slug, { target: { value: 'my-draft' } });
    save();
    expect(screen.getByText('Overview: Server name is required')).toBeInTheDocument();
    expect(screen.getByLabelText('Invite URL')).toHaveValue('my-draft');
    open('Overview');
    expect(screen.getByText('Server name is required')).toBeInTheDocument();
    expect(bar()).toBeInTheDocument();
  });

  it('keeps the section the user moved to when a refusal arrives late', async () => {
    let refuse: (r: Response) => void = () => {};
    setup();
    const base = mockApiFetch.getMockImplementation();
    mockApiFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? new Promise<Response>((resolve) => (refuse = resolve))
        : base?.(url, init)
    );
    rename('Reserved');
    save();
    open('User Management');
    fireEvent.click(screen.getByRole('tab', { name: 'Roles' }));
    await act(async () =>
      refuse(reply(400, { error: 'Name not allowed', code: 'directory_listing_reserved' }))
    );
    expect(await screen.findByText('Overview: Name not allowed')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Roles' })).toHaveAttribute('aria-selected', 'true');
  });

  it('never loads a late save into the form of another server', async () => {
    const { rerender } = setup();
    useServerStore.setState((state) => ({
      servers: [...state.servers, { ...mockServer, id: 'server-2', name: 'Second Server' }],
    }));
    usePermissionStore.setState({ serverPermissions: { 'server-1': ALL, 'server-2': ALL } });
    rename('First Renamed');
    save();
    rerender(<ServerSettingsPage serverId="server-2" />);
    await waitFor(() => expect(useServerStore.getState().servers[0].name).toBe('First Renamed'));
    expect(nameField().value).toBe('Second Server');
    expect(bar()).not.toBeInTheDocument();
  });

  it('is absent for a viewer who may not manage the server', () => {
    setup({}, MANAGE_ROLES);
    expect(document.querySelector('.server-settings-save-bar')).toBeNull();
  });
});

describe('User Management tabs', () => {
  it('moves focus with the arrow keys and opens a tab only on activation', () => {
    setup();
    open('User Management');
    const members = screen.getByRole('tab', { name: 'Members' });
    const roles = screen.getByRole('tab', { name: 'Roles' });
    expect(members).toHaveAttribute('aria-selected', 'true');
    expect(roles).toHaveAttribute('tabindex', '-1');

    members.focus();
    fireEvent.keyDown(members, { key: 'ArrowRight' });
    expect(roles).toHaveFocus();
    expect(roles).toHaveAttribute('aria-selected', 'false');
    fireEvent.keyDown(roles, { key: 'ArrowRight' });
    expect(members).toHaveFocus();
    fireEvent.keyDown(members, { key: 'End' });
    expect(roles).toHaveFocus();
    fireEvent.keyDown(roles, { key: 'Home' });
    expect(members).toHaveFocus();
    fireEvent.keyDown(members, { key: 'a' });
    expect(members).toHaveFocus();

    fireEvent.click(roles);
    expect(roles).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Roles' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'User Management' })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });
});

describe('Server Boost perks', () => {
  const perks = () => within(document.getElementById('section-server-perks') as HTMLElement);

  it('reads the custom link again once an upgrade unlocks it', async () => {
    setup({ server_tier: 'mach1' });
    open('Server Boost');
    const reads = () =>
      mockApiFetch.mock.calls.filter(([url]) => String(url).includes('vanity-invite')).length;
    await waitFor(() => expect(reads()).toBe(1));
    act(() => useServerStore.getState().updateServer('server-1', { server_tier: 'mach2' }));
    await waitFor(() => expect(reads()).toBe(2));
  });

  it('shows locked perks as rows with no form controls, and See plans moves to the plans', () => {
    setup({ server_tier: 'groundspeed', role: 'owner' });
    open('Server Boost');
    expect(perks().getByText('Requires Mach 1')).toBeInTheDocument();
    expect(perks().getAllByText('Requires Mach 2')).toHaveLength(2);
    expect(perks().queryByRole('textbox')).not.toBeInTheDocument();
    expect(perks().queryByText(/Ask the server owner/)).not.toBeInTheDocument();

    const plans = document.getElementById('section-server-boost-plans') as HTMLElement;
    plans.scrollIntoView = vi.fn();
    fireEvent.click(perks().getByRole('button', { name: 'See plans for Server Tag' }));
    expect(plans).toHaveFocus();
  });

  it('shows the tier and perks, but no plans, to a manager who cannot buy a boost', () => {
    setup({ server_tier: 'groundspeed', role: 'member', allow_afterburner: false }, MANAGE_SERVER);
    open('Server Boost');
    expect(screen.getByText(/Current Tier: Groundspeed/)).toBeInTheDocument();
    expect(perks().getByText('Ask the server owner about boosting.')).toBeInTheDocument();
    expect(perks().queryByRole('button', { name: /See plans/ })).not.toBeInTheDocument();
    expect(document.getElementById('section-server-boost-plans')).toBeNull();
    expect(mockApiFetch.mock.calls.some(([url]) => String(url).includes('billing'))).toBe(false);
  });

  it('shows the editors once unlocked, and Open Overview goes there', () => {
    setup({ server_tier: 'mach2' });
    open('Server Boost');
    expect(perks().queryByText(/Requires/)).not.toBeInTheDocument();
    expect(perks().getByLabelText('Tag Text')).toBeInTheDocument();
    fireEvent.click(perks().getByRole('button', { name: 'Open Overview' }));
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeInTheDocument();
    expect(document.getElementById('section-server-info')).toHaveFocus();
  });

  it('is named Server Perks on a self-hosted server and hides what it does not support', () => {
    useClientConfigStore.setState({
      serverCapabilities: ServerCapabilitiesSchema.parse({
        auth: { oauthProviders: [] },
        features: {},
      }),
    });
    setup({ server_tier: 'selfhost' });
    open('Server Perks');
    expect(screen.getByText('Unlimited emoji slots')).toBeInTheDocument();
    expect(perks().queryByText('Server Tag')).not.toBeInTheDocument();
    expect(perks().queryByText('Custom Invite Link')).not.toBeInTheDocument();
  });
});

describe('Invites', () => {
  it('points at the custom link on the Boost page', () => {
    setup({ server_tier: 'groundspeed' });
    open('Invites');
    expect(screen.getByText('Unlocks at Mach 2.')).toBeInTheDocument();
    open('Open Server Boost');
    expect(document.getElementById('section-vanity-invite')).toHaveFocus();
  });
});

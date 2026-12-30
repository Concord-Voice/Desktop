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
vi.mock('@/renderer/components/ui/ImageCropEditor', () => ({ default: () => null }));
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
  render(<ServerSettingsPage serverId="server-1" />);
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

    rename('Mine');
    act(() => useServerStore.getState().updateServer('server-1', { name: 'Theirs' }));
    expect(nameField().value).toBe('Mine');
    expect(bar()).toBeInTheDocument();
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

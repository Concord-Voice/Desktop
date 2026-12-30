import { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { render, screen, userEvent, waitFor } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { server as mswServer } from '../../../mocks/server';
import { createMockWsService } from '../../../helpers/wsServiceMock';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useInviteStore } from '@/renderer/stores/chat/inviteStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { mockServer } from '../../../mocks/fixtures';
import { GATED_API_BASE, stubStepUpRead } from '../../../helpers/gatedRoute';
import {
  MANAGE_CHANNEL_PERMISSIONS,
  MANAGE_ROLES,
  MANAGE_ROLES_ASSIGN,
  MANAGE_SERVER,
  MOVE_MEMBERS,
  SEND_MESSAGES,
} from '@/renderer/utils/policy/permissions';
import type { Role } from '@/renderer/types/server';
import ServerSettingsPage from '@/renderer/components/Servers/ServerSettingsPage';

// The role editor's "Manage Permissions" row (bit 30) is shown only when the server advertises the
// channel-scoped management capability, and a hidden bit is carried through a save unchanged.
// Real Server Settings page, real store, MSW for the network; the PATCH bodies are what the server
// would receive.
//
// "Mutant:" comments name the production change each case exists to turn red.

beforeAll(() => mswServer.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => mswServer.close());
afterEach(() => mswServer.resetHandlers());

const wsHolder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/renderer/services/messaging/websocketService', () => ({
  getWebSocketService: () => wsHolder.current,
}));

const ROLES_URL = `${GATED_API_BASE}/api/v1/servers/server-1/roles`;
const ROLE_URL = `${ROLES_URL}/role-1`;
const SWITCH_NAME = 'Manage Permissions';
// Exact decimal strings: SEND_MESSAGES = 2^11, MOVE_MEMBERS = 2^20, bit 30 = 2^30.
const SEND = '2048';
const SEND_AND_BIT_30 = '1073743872';
const MOVE_AND_SEND = '1050624';

const makeRole = (id: string, name: string, position: number, permissions: bigint): Role => ({
  id,
  server_id: 'server-1',
  name,
  color: '#ff0000',
  position,
  permissions: permissions.toString(),
  is_default: false,
  is_managed: false,
  display_separately: false,
  mentionable: false,
  emoji: '',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
});

const VIEWER =
  MANAGE_SERVER |
  MANAGE_ROLES |
  MANAGE_ROLES_ASSIGN |
  SEND_MESSAGES |
  MOVE_MEMBERS |
  MANAGE_CHANNEL_PERMISSIONS;

function seed(capability: boolean): void {
  resetAllStores();
  useAuthStore.getState().setAccessToken('mock-token');
  useServerStore.setState({ servers: [{ ...mockServer, allow_embedded_content: false }] });
  useInviteStore.setState({
    invites: {},
    fetchInvites: vi.fn().mockResolvedValue(undefined),
    createInvite: vi.fn().mockResolvedValue(null),
  });
  usePermissionStore.setState({
    serverPermissions: { 'server-1': VIEWER },
    roleViewer: { 'server-1': { kind: 'owner' } },
    channelScopedManagement: capability ? { 'server-1': true } : {},
  });
  useMemberStore.setState({ members: [], fetchMembers: vi.fn().mockResolvedValue(undefined) });
  wsHolder.current = createMockWsService();
  useUserStore.setState({ user: { id: 'acct-1' } as never });
  stubStepUpRead();
}

function serveRole(permissions: bigint): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  mswServer.use(
    http.get(ROLES_URL, () =>
      HttpResponse.json({
        roles: [makeRole('role-1', 'Moderator', 1, permissions)],
        viewer: { kind: 'owner' },
      })
    ),
    http.patch(ROLE_URL, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ role: makeRole('role-1', 'Moderator', 1, permissions) });
    })
  );
  return bodies;
}

async function openRole(name = 'Moderator') {
  render(<ServerSettingsPage serverId="server-1" />);
  await userEvent.click(await screen.findByRole('button', { name: 'User Management' }));
  await userEvent.click(screen.getByRole('tab', { name: 'Roles' }));
  const label = await screen.findByText(name);
  await userEvent.click(label.closest('button')!);
  await screen.findByLabelText('Role Name');
}

function setCapability(capability: boolean): void {
  act(() => {
    usePermissionStore.setState({
      channelScopedManagement: capability ? { 'server-1': true } : {},
    });
  });
}

const sw = (name: string) => screen.getByRole('switch', { name });
const queryManagePermissions = () => screen.queryByRole('switch', { name: SWITCH_NAME });
const toggle = (name: string) => userEvent.click(sw(name));
const saveRole = () => userEvent.click(screen.getByRole('button', { name: 'Save Role' }));
const renameRole = async (value: string) => {
  const input = screen.getByLabelText('Role Name');
  await userEvent.clear(input);
  await userEvent.type(input, value);
};

describe('the role editor Manage Permissions row', () => {
  // Mutant: the page stops passing the capability, or the row is hidden unconditionally.
  it('is shown when the server advertises channel-scoped management', async () => {
    seed(true);
    serveRole(SEND_MESSAGES | MANAGE_CHANNEL_PERMISSIONS);
    await openRole();

    expect(sw(SWITCH_NAME)).toHaveAttribute('aria-checked', 'true');
  });

  // Mutant: the row is rendered whatever the capability, or the filter drops sibling General rows.
  it('is not rendered without the capability, while the other General rows are', async () => {
    seed(false);
    serveRole(SEND_MESSAGES);
    await openRole();

    expect(queryManagePermissions()).not.toBeInTheDocument();
    expect(sw('Manage Channels')).toBeInTheDocument();
    expect(sw('Manage Server')).toBeInTheDocument();
  });

  // Mutant: the row appears when the capability arrives, but with a default value, not the role's.
  it('appears with the role value when the store learns the capability mid-edit', async () => {
    seed(false);
    serveRole(SEND_MESSAGES | MANAGE_CHANNEL_PERMISSIONS);
    await openRole();
    expect(queryManagePermissions()).not.toBeInTheDocument();

    setCapability(true);

    await waitFor(() => expect(sw(SWITCH_NAME)).toBeInTheDocument());
    expect(sw(SWITCH_NAME)).toHaveAttribute('aria-checked', 'true');
  });
});

describe('the saved bitfield with the row shown', () => {
  // Mutant: the bit is pinned to the stored value even with the capability, so a toggle is dropped.
  it('sends bit 30 when Manage Permissions is turned on', async () => {
    seed(true);
    const bodies = serveRole(SEND_MESSAGES);
    await openRole();

    await toggle(SWITCH_NAME);
    await saveRole();

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].permissions).toBe(SEND_AND_BIT_30);
  });
});

describe('the saved bitfield with the row hidden', () => {
  // Mutant: a hidden row's bit is dropped from the request, silently stripping bit 30 from the role.
  it('keeps a stored bit 30 when only the name is edited', async () => {
    seed(false);
    const bodies = serveRole(SEND_MESSAGES | MANAGE_CHANNEL_PERMISSIONS);
    await openRole();

    await renameRole('Moderators');
    await saveRole();

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].permissions).toBe(SEND_AND_BIT_30);
  });

  // Mutant: the hidden bit is forced on (or the request is built from the full catalog mask).
  it('does not add bit 30 to a role that lacks it', async () => {
    seed(false);
    const bodies = serveRole(MOVE_MEMBERS);
    await openRole();

    await toggle('Send Messages');
    await saveRole();

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].permissions).toBe(MOVE_AND_SEND);
  });

  // Mutant: the request ignores the capability at save time and sends the draft as edited.
  it('sends the stored value when the capability is lost after bit 30 was toggled on', async () => {
    seed(true);
    const bodies = serveRole(SEND_MESSAGES);
    await openRole();

    await toggle(SWITCH_NAME);
    setCapability(false);
    await renameRole('Moderators');
    await saveRole();

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].permissions).toBe(SEND);
  });
});

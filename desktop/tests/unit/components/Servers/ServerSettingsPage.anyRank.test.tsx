import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { render, screen, userEvent, waitFor, within } from '../../../test-utils';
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
import {
  CODE_LABEL,
  DIALOG_TITLE,
  FIXTURE_OTP,
  GATED_API_BASE,
  MFA_REQUIRED,
  stubStepUpRead,
} from '../../../helpers/gatedRoute';
import { stubGatedWrite, type RecordedWrite } from '../../../helpers/gatedWriteRoute';
import {
  ANY_RANK_ADMIN_COPY,
  ANY_RANK_STEP_UP_INTRO,
  ESCALATION_ERROR,
} from '@/renderer/components/Permissions/anyRankRefusal';
import {
  ADMINISTRATOR,
  MANAGE_ROLES,
  MANAGE_ROLES_ASSIGN,
  MANAGE_SERVER,
  MOVE_MEMBERS,
  MOVE_MEMBERS_ANY_RANK,
  SEND_MESSAGES,
} from '@/renderer/utils/policy/permissions';
import type { Role } from '@/renderer/types/server';

// The role editor's "any rank" behaviour end to end (voice-any-rank spec §3.1, §3.3, D6, D8,
// Security#71): Server Settings, the role editor, the real permission grid, the real store and the
// real request pipeline. Only the network (MSW) and the WebSocket service are replaced, so the
// bodies asserted below are what the server would receive.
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
const BIT_33 = '8589934592';
const BIT_35 = '34359738368';
/** Move Members (bit 20) plus Move any rank (bit 35). */
const MOVE_AND_ANY_RANK = '34360786944';
const ADMIN_SERVER_TEXT =
  'Only the server owner or an Administrator can change "any rank" permissions';
const ADMIN_BODY = {
  error: ADMIN_SERVER_TEXT,
  any_rank_requires_administrator: true,
  invalid_bits: BIT_35,
};
const OLD_INTRO = 'This server asks you to verify before you save changes to this role.';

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

/** Whether the next `GET /roles` names the viewer the Owner (it replaces the stored role viewer). */
let viewerIsOwner = true;

/** What `GET /roles` answers; `capable` adds the `voice_any_rank` capability. */
function serveRoles(roles: Role[], capable: boolean): void {
  mswServer.use(
    http.get(ROLES_URL, () =>
      HttpResponse.json({
        roles,
        ...(viewerIsOwner ? { viewer: { kind: 'owner' } } : {}),
        ...(capable ? { capabilities: { voice_any_rank: true } } : {}),
      })
    )
  );
}

/** Answers every PATCH of the role with `status`/`body`, recording the bodies. */
function refusePatch(status: number, body: unknown): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  mswServer.use(
    http.patch(ROLE_URL, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(body as Record<string, unknown>, { status });
    })
  );
  return bodies;
}

const VIEWER_BASE = MANAGE_SERVER | MANAGE_ROLES | MANAGE_ROLES_ASSIGN | SEND_MESSAGES;

/** `owner` is the Owner or an Administrator by rank; false is a delegated role manager. */
function seed(viewer: bigint, owner = true): void {
  viewerIsOwner = owner;
  resetAllStores();
  useAuthStore.getState().setAccessToken('mock-token');
  useServerStore.setState({ servers: [{ ...mockServer, allow_embedded_content: false }] });
  useInviteStore.setState({
    invites: {},
    fetchInvites: vi.fn().mockResolvedValue(undefined),
    createInvite: vi.fn().mockResolvedValue(null),
  });
  usePermissionStore.setState({
    serverPermissions: { 'server-1': viewer },
    roleViewer: owner ? { 'server-1': { kind: 'owner' } } : {},
  });
  useMemberStore.setState({ members: [], fetchMembers: vi.fn().mockResolvedValue(undefined) });
  wsHolder.current = createMockWsService();
  useUserStore.setState({ user: { id: 'acct-1' } as never });
  stubStepUpRead();
}

async function openRole(name = 'Moderator') {
  render(<ServerSettingsPage serverId="server-1" />);
  await userEvent.click(await screen.findByRole('button', { name: 'User Management' }));
  await userEvent.click(screen.getByRole('tab', { name: 'Roles' }));
  const label = await screen.findByText(name);
  await userEvent.click(label.closest('button')!);
  await screen.findByLabelText('Role Name');
}

const sw = (name: string) => screen.getByRole('switch', { name });
const toggle = (name: string) => userEvent.click(sw(name));
const saveRole = () => userEvent.click(screen.getByRole('button', { name: 'Save Role' }));
const markedSwitches = () => document.querySelectorAll('[role="switch"][aria-invalid="true"]');

import RoleEditorPanel from '@/renderer/components/Servers/RoleEditorPanel';
import { captureApiRequestContext } from '@/renderer/services/system/requestContext';
import type { PermissionWriteOutcome } from '@/renderer/stores/chat/permissionStore';
import ServerSettingsPage from '@/renderer/components/Servers/ServerSettingsPage';

describe('the "any rank" sub-toggle', () => {
  // Mutant: the page stops passing `anyRankEnabled`, or reads it from anything but `GET /roles`.
  it('shows under Move Members when the role list advertises voice_any_rank', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS);
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS)], true);
    await openRole();

    expect(sw('Move any rank')).toHaveAttribute('aria-checked', 'false');
  });

  // Mutant: the grid offers the sub-toggle whatever the server advertises.
  it('is absent when voice_any_rank is not advertised', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS);
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS)], false);
    await openRole();

    expect(sw('Move Members')).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('switch', { name: 'Move any rank' })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Mute any rank' })).not.toBeInTheDocument();
  });
});

describe('the saved bitfield', () => {
  // Mutant: the permissions are sent as a number (precision loss above 2^32) or lose bit 35.
  it('carries Move Members plus Move any rank as the exact decimal string', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK);
    serveRoles([makeRole('role-1', 'Moderator', 1, 0n)], true);
    const bodies: Array<Record<string, unknown>> = [];
    mswServer.use(
      http.patch(ROLE_URL, async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({
          role: makeRole('role-1', 'Moderator', 1, 34360786944n),
        });
      })
    );
    await openRole();

    await toggle('Move Members');
    await toggle('Move any rank');
    await saveRole();

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].permissions).toBe(MOVE_AND_ANY_RANK);
    expect(typeof bodies[0].permissions).toBe('string');
  });
});

describe('the editable gate (Security#71)', () => {
  async function savedBodies(): Promise<Array<Record<string, unknown>>> {
    const bodies: Array<Record<string, unknown>> = [];
    mswServer.use(
      http.patch(ROLE_URL, async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ role: makeRole('role-1', 'Moderator', 1, 0n) });
      })
    );
    return bodies;
  }

  // Mutant: ServerSettingsPage stops passing `anyRankEditable`, or passes true.
  it('disables the switch for a non-admin and a click changes nothing', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS, false);
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS)], true);
    const bodies = await savedBodies();
    await openRole();

    const sub = sw('Move any rank');
    expect(sub).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(sub);
    expect(sub).toHaveAttribute('aria-checked', 'false');
    await toggle('Send Messages');
    await saveRole();

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(BigInt(bodies[0].permissions as string) & (7n << 33n)).toBe(0n);
  });

  // Mutant: the hook reads only the role viewer.
  it('is editable for an Administrator who is not the Owner', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS | ADMINISTRATOR, false);
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS)], true);
    await openRole();

    expect(sw('Move any rank')).not.toHaveAttribute('aria-disabled', 'true');
  });

  // Mutant: the hook ignores the server's owner_id.
  it('is editable for the server owner known only by owner_id', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS, false);
    useServerStore.setState({
      servers: [{ ...mockServer, owner_id: 'acct-1', allow_embedded_content: false }],
    });
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS)], true);
    await openRole();

    expect(sw('Move any rank')).not.toHaveAttribute('aria-disabled', 'true');
  });

  // Mutant: turning the parent off clears its flag again.
  it('keeps the flag set when its parent is turned off, and a save never strips it', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK);
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK)], true);
    const bodies = await savedBodies();
    await openRole();

    await toggle('Move Members');

    expect(sw('Move any rank')).toHaveAttribute('aria-checked', 'true');
    await saveRole();
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].permissions).toBe(BIT_35);
  });

  // Mutant: a non-admin's save drops the flag it could not change.
  it('keeps a stored flag in the save of a non-admin', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK, false);
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK)], true);
    const bodies = await savedBodies();
    await openRole();

    await toggle('Send Messages');
    await saveRole();

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(BigInt(bodies[0].permissions as string) & MOVE_MEMBERS_ANY_RANK).toBe(
      MOVE_MEMBERS_ANY_RANK
    );
  });
});

describe('the step-up intro (spec D6)', () => {
  const stubGate = (): RecordedWrite[] =>
    stubGatedWrite({ method: 'patch', url: ROLE_URL, first: MFA_REQUIRED });

  async function saveUntilDialog(): Promise<HTMLElement> {
    await saveRole();
    return screen.findByRole('dialog', { name: DIALOG_TITLE });
  }

  // Mutant: the intro is always the old one.
  it('names "any rank" when the save newly grants only an any-rank bit and its parent', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK);
    serveRoles([makeRole('role-1', 'Moderator', 1, 0n)], true);
    stubGate();
    await openRole();
    await toggle('Move Members');
    await toggle('Move any rank');

    const open = await saveUntilDialog();

    expect(within(open).getByText(ANY_RANK_STEP_UP_INTRO)).toBeInTheDocument();
    expect(within(open).queryByText(OLD_INTRO)).not.toBeInTheDocument();
  });

  // Mutant: `grantsAnyRankOnly` ignores bit 4 (or the newly-granted set is not frozen with the write).
  it.each([
    ['Manage E2EE Keys (bit 4)', 'Manage E2EE Keys'],
    ['Manage Developer Resources (bit 25)', 'Manage Developer Resources'],
    ['Administrator (bit 62)', 'Administrator'],
  ])('keeps the existing intro when the save also grants %s', async (_name, label) => {
    seed(VIEWER_BASE | MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK);
    serveRoles([makeRole('role-1', 'Moderator', 1, 0n)], true);
    stubGate();
    await openRole();
    await toggle('Move Members');
    await toggle('Move any rank');
    await toggle(label);

    const open = await saveUntilDialog();

    expect(within(open).getByText(OLD_INTRO)).toBeInTheDocument();
    expect(within(open).queryByText(ANY_RANK_STEP_UP_INTRO)).not.toBeInTheDocument();
  });

  // Mutant: the intro reads the edited bits, not the bits newly granted over the stored role.
  it('keeps the existing intro when the any-rank bit was already stored', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK);
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK)], true);
    stubGate();
    await openRole();
    await toggle('Send Messages');

    const open = await saveUntilDialog();

    expect(within(open).getByText(OLD_INTRO)).toBeInTheDocument();
    expect(within(open).queryByText(ANY_RANK_STEP_UP_INTRO)).not.toBeInTheDocument();
  });

  // Mutant: re-enabling a parent counts the stored flag as newly granted.
  it('keeps the existing intro when a parent is re-enabled over a set flag', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK);
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS_ANY_RANK)], true);
    stubGate();
    await openRole();
    await toggle('Move Members');

    const open = await saveUntilDialog();

    expect(within(open).queryByText(ANY_RANK_STEP_UP_INTRO)).not.toBeInTheDocument();
  });

  // Mutant: the re-send rebuilds the request from the form instead of re-sending the frozen one.
  it('re-sends the frozen payload with the typed code, and the intro holds for the dialog', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK);
    serveRoles([makeRole('role-1', 'Moderator', 1, 0n)], true);
    const writes = stubGate();
    await openRole();
    await toggle('Move Members');
    await toggle('Move any rank');

    const open = await saveUntilDialog();
    await userEvent.type(within(open).getByLabelText(CODE_LABEL), FIXTURE_OTP);
    await userEvent.click(within(open).getByRole('button', { name: 'Save Role' }));

    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[0].json?.permissions).toBe(MOVE_AND_ANY_RANK);
    expect(writes[1].json).toEqual({ ...writes[0].json, mfa_code: FIXTURE_OTP });
  });
});

describe('a typed refusal of a role save (spec §3.3)', () => {
  const ADMIN_TEXT = ANY_RANK_ADMIN_COPY.save;

  /** Opens Moderator (Move Members stored) and turns "Move any rank" on. */
  async function openAndGrantAnyRank(viewer: bigint) {
    seed(viewer);
    serveRoles(
      [makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS), makeRole('role-2', 'Admin', 2, 0n)],
      true
    );
  }

  // Mutant: `describeRoleRefusal` ignores the flag, so the sentence, the marking or the focus goes.
  it('words an admin-only 403 with our copy, marks its switch and moves focus to it', async () => {
    await openAndGrantAnyRank(VIEWER_BASE | MOVE_MEMBERS);
    const bodies = refusePatch(403, ADMIN_BODY);
    await openRole();
    await toggle('Move any rank');

    await saveRole();

    expect(await screen.findByText(ADMIN_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(ADMIN_SERVER_TEXT)).not.toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect(sw('Move any rank')).toHaveAttribute('aria-invalid', 'true');
    expect(markedSwitches()).toHaveLength(1);
    await waitFor(() => expect(sw('Move any rank')).toHaveFocus());
  });

  // Mutant: the dialog's re-send skips `describeRoleRefusal`, so it shows the
  // server's text and marks nothing.
  it('words an admin-only 403 on the verified re-send, and marks the switch when the dialog closes', async () => {
    await openAndGrantAnyRank(VIEWER_BASE | MOVE_MEMBERS);
    stubGatedWrite({
      method: 'patch',
      url: ROLE_URL,
      first: MFA_REQUIRED,
      retries: [{ status: 403, body: ADMIN_BODY }],
    });
    await openRole();
    await toggle('Move any rank');
    await saveRole();
    const open = await screen.findByRole('dialog', { name: DIALOG_TITLE });
    await userEvent.type(within(open).getByLabelText(CODE_LABEL), FIXTURE_OTP);
    await userEvent.click(within(open).getByRole('button', { name: 'Save Role' }));

    expect(await within(open).findByText(ADMIN_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(ADMIN_SERVER_TEXT)).not.toBeInTheDocument();
    expect(markedSwitches()).toHaveLength(0);

    await userEvent.click(within(open).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(sw('Move any rank')).toHaveAttribute('aria-invalid', 'true'));
    expect(markedSwitches()).toHaveLength(1);
  });

  // Mutant: the marking is not tied to the viewer-less inference: it drops `& ~viewer`.
  it("marks the inferred rows of an escalation 403 with the viewer's server permissions", async () => {
    // The viewer holds Move Members but not "any rank".
    await openAndGrantAnyRank(VIEWER_BASE | MOVE_MEMBERS);
    refusePatch(403, { error: ESCALATION_ERROR });
    await openRole();
    await toggle('Move any rank');

    await saveRole();

    expect(
      await screen.findByText(
        'You can only grant permissions you hold yourself. Remove Move any rank, then save again.'
      )
    ).toBeInTheDocument();
    expect(sw('Move any rank')).toHaveAttribute('aria-invalid', 'true');
    expect(sw('Move Members')).not.toHaveAttribute('aria-invalid');
    expect(markedSwitches()).toHaveLength(1);
    await waitFor(() => expect(sw('Move any rank')).toHaveFocus());
  });

  // Mutant: the escalation reading ignores the stored role and marks bits the role already held.
  it('marks only what the save newly grants, not bits the stored role already held', async () => {
    // The viewer lacks Move Members too, but the role already held it.
    await openAndGrantAnyRank(VIEWER_BASE);
    refusePatch(403, { error: ESCALATION_ERROR });
    await openRole();
    await toggle('Move any rank');

    await saveRole();

    await screen.findByText(/Remove Move any rank, then save again/);
    expect(sw('Move Members')).not.toHaveAttribute('aria-invalid');
    expect(sw('Move any rank')).toHaveAttribute('aria-invalid', 'true');
  });

  // Mutant: an escalation with nothing inferred shows the typed copy or marks a row anyway.
  it('keeps the existing copy and marks nothing when an escalation infers nothing', async () => {
    // The viewer holds every bit this save grants: the server's refusal cannot be explained here.
    await openAndGrantAnyRank(VIEWER_BASE | MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK);
    refusePatch(403, { error: ESCALATION_ERROR });
    await openRole();
    await toggle('Move any rank');

    await saveRole();

    expect(await screen.findByText(ESCALATION_ERROR)).toBeInTheDocument();
    expect(screen.queryByText(/You can only grant permissions you hold/)).not.toBeInTheDocument();
    expect(markedSwitches()).toHaveLength(0);
  });

  // Mutant: any 400 or 403 is read as a typed refusal.
  it.each([
    ['a plain 400', 400, { error: 'Role name is too long' }, 'Role name is too long'],
    ['a plain 403', 403, { error: 'Missing permission' }, 'Missing permission'],
    ['a 409', 409, { error: 'Role was changed' }, 'Role was changed'],
    ['a 500 with no body', 500, {}, 'Failed to save role'],
    [
      'a 403 whose error string only looks like the flag',
      403,
      { error: 'any_rank_requires_administrator', invalid_bits: BIT_35 },
      'any_rank_requires_administrator',
    ],
    [
      'a 403 whose flag is a string',
      403,
      { error: 'Bad flag', any_rank_requires_administrator: 'true', invalid_bits: BIT_35 },
      'Bad flag',
    ],
    [
      'the removed without-parent 400',
      400,
      { error: 'Needs parent', sub_permission_without_parent: true, invalid_bits: BIT_35 },
      'Needs parent',
    ],
  ])('keeps the existing copy and marks nothing for %s', async (_name, status, body, text) => {
    await openAndGrantAnyRank(VIEWER_BASE | MOVE_MEMBERS);
    refusePatch(status, body);
    await openRole();
    await toggle('Move any rank');

    await saveRole();

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(markedSwitches()).toHaveLength(0);
  });

  // Mutant: `handlePermChange` stops clearing the marking.
  it('clears the marking on the next permission edit', async () => {
    await openAndGrantAnyRank(VIEWER_BASE | MOVE_MEMBERS);
    refusePatch(403, ADMIN_BODY);
    await openRole();
    await toggle('Move any rank');
    await saveRole();
    await waitFor(() => expect(markedSwitches()).toHaveLength(1));

    await toggle('Send Messages');

    expect(markedSwitches()).toHaveLength(0);
  });

  // Mutant: `handleSelectRole` stops clearing, or the marking is not scoped to the role it refused.
  it('clears the marking on selecting another role, and it does not return', async () => {
    await openAndGrantAnyRank(VIEWER_BASE | MOVE_MEMBERS);
    refusePatch(403, ADMIN_BODY);
    await openRole();
    await toggle('Move any rank');
    await saveRole();
    await waitFor(() => expect(markedSwitches()).toHaveLength(1));

    await userEvent.click(screen.getByText('Admin').closest('button')!);
    await waitFor(() => expect(screen.getByLabelText('Role Name')).toHaveValue('Admin'));
    expect(markedSwitches()).toHaveLength(0);
    expect(screen.queryByText(ADMIN_TEXT)).not.toBeInTheDocument();

    await userEvent.click(screen.getByText('Moderator').closest('button')!);
    await waitFor(() => expect(screen.getByLabelText('Role Name')).toHaveValue('Moderator'));
    expect(markedSwitches()).toHaveLength(0);
  });

  // Mutant: a create passes its (absent) role id on, so a refused create marks rows.
  it('never marks rows for a refused create, though the banner may word it', async () => {
    seed(VIEWER_BASE | MOVE_MEMBERS);
    serveRoles([makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS)], true);
    mswServer.use(
      http.post(ROLES_URL, () =>
        HttpResponse.json({ ...ADMIN_BODY, invalid_bits: BIT_33 }, { status: 403 })
      )
    );
    await openRole();

    await userEvent.click(screen.getByText('+ Create Role'));

    await screen.findByText(ADMIN_TEXT);
    expect(markedSwitches()).toHaveLength(0);
  });
});

describe('the role editor without a known viewer', () => {
  // Mutant: an unknown viewer is read as one who holds nothing, marking every newly granted row.
  it('keeps the existing copy and marks nothing for an escalation 403', async () => {
    seed(VIEWER_BASE);
    const onSaveRole = vi
      .fn<(...args: unknown[]) => Promise<PermissionWriteOutcome>>()
      .mockImplementation(async () => ({
        ok: false,
        kind: 'refused',
        status: 403,
        body: { error: ESCALATION_ERROR },
        context: captureApiRequestContext(),
      }));
    render(
      <RoleEditorPanel
        serverId="server-1"
        roles={[makeRole('role-1', 'Moderator', 1, MOVE_MEMBERS)]}
        onCreateRole={vi.fn()}
        onSaveRole={onSaveRole}
        onDeleteRole={vi.fn()}
        anyRankEnabled
      />
    );
    await userEvent.click(screen.getByText('Moderator').closest('button')!);
    await toggle('Move any rank');

    await saveRole();

    expect(await screen.findByText(ESCALATION_ERROR)).toBeInTheDocument();
    expect(markedSwitches()).toHaveLength(0);
  });
});

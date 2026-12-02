import { render, screen, fireEvent, waitFor, within, userEvent } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { usePermissionStore, type ChannelOverride } from '@/renderer/stores/chat/permissionStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useSettingsOverlayStore } from '@/renderer/stores/ui/settingsOverlayStore';
import { server as mswServer } from '../../../mocks/server';
import { http, HttpResponse } from 'msw';
import CategorySettingsModal from '@/renderer/components/Channels/CategorySettingsModal';
import type { ChannelGroup } from '@/renderer/types/chat';
import type { Role } from '@/renderer/types/server';
import { ANY_RANK_ADMIN_COPY } from '@/renderer/components/Permissions/anyRankRefusal';
import {
  CODE_LABEL,
  DIALOG_TITLE,
  ENROLMENT_REQUIRED,
  ENROLMENT_TEXT,
  FIXTURE_OTP,
  GATED_API_BASE,
  MFA_REQUIRED,
  SETUP_LINK,
  stubStepUpRead,
  type GatedReply,
} from '../../../helpers/gatedRoute';

beforeAll(() => mswServer.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => mswServer.close());
afterEach(() => mswServer.resetHandlers());

const category: ChannelGroup = {
  id: 'cat-1',
  server_id: 'server-1',
  name: 'General',
  position: 0,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};
const role: Role = {
  id: 'role-1',
  server_id: 'server-1',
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
};
const otherRole: Role = { ...role, id: 'role-2', name: 'Admin', position: 2 };
// Send Messages allowed and Read Message History denied: both are catalog rows.
const existing: ChannelOverride = {
  id: 'override-1',
  channel_id: 'cat-1',
  target_type: 'role',
  target_id: 'role-1',
  allow: '2048',
  deny: '4096',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const ROUTE = `${GATED_API_BASE}/api/v1/categories/cat-1/overrides`;

function stubPut(first: GatedReply, retries: GatedReply[] = [{ status: 200, body: {} }]) {
  const bodies: Record<string, unknown>[] = [];
  let i = 0;
  mswServer.use(
    http.put(ROUTE, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      const reply = 'mfa_code' in body ? retries[Math.min(i++, retries.length - 1)] : first;
      return HttpResponse.json(reply.body ?? {}, { status: reply.status });
    })
  );
  return bodies;
}

describe('override upsert step-up through the category editor', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
    usePermissionStore.setState({
      fetchCategoryOverrides: vi.fn().mockResolvedValue(undefined),
      fetchRoles: vi.fn().mockResolvedValue(true),
      serverRoles: { 'server-1': [role, otherRole] },
      channelOverrides: { 'category:cat-1': [existing] },
    });
    stubStepUpRead();
  });

  const renderModal = () =>
    render(
      <CategorySettingsModal isOpen category={category} serverId="server-1" onClose={vi.fn()} />
    );
  /** Allow Pin Messages on the open target, so Save has something to send. */
  const allowPin = async () => {
    await userEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Pin Messages' })).getByRole('radio', {
        name: 'Allow',
      })
    );
  };
  const pageSave = () => {
    const dialog = screen.queryByRole('dialog', { name: DIALOG_TITLE });
    return screen
      .getAllByRole('button', { name: 'Save' })
      .find((b) => dialog === null || !dialog.contains(b)) as HTMLElement;
  };
  const saveEdit = async () => {
    await allowPin();
    await userEvent.click(pageSave());
  };
  const dialogSave = () =>
    within(screen.getByRole('dialog', { name: DIALOG_TITLE })).getByRole('button', {
      name: 'Save',
    });
  const FIRST_BODY = { target_type: 'role', target_id: 'role-1', allow: '34816', deny: '4096' };

  // Mutation: dropping the edit reset from handleStepUpSuccess in OverridePanel.tsx leaves the edit dirty (red).
  it('edit: refusal opens the dialog, resends same body plus code, closes the edit', async () => {
    const bodies = stubPut(MFA_REQUIRED);
    renderModal();
    await saveEdit();
    const input = await screen.findByLabelText(CODE_LABEL);
    expect(screen.getByRole('dialog', { name: DIALOG_TITLE })).toBeInTheDocument();
    expect(document.querySelector('.override-error[role="alert"]')).toBeNull();
    await userEvent.type(input, FIXTURE_OTP);
    await userEvent.click(dialogSave());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull());
    expect(bodies).toEqual([FIRST_BODY, { ...FIRST_BODY, mfa_code: FIXTURE_OTP }]);
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  // Mutation: the re-send reads the editor again instead of the frozen request (red).
  it('edit: the re-send is the request as first sent, not what the editor holds now', async () => {
    const bodies = stubPut(MFA_REQUIRED);
    renderModal();
    await saveEdit();
    await userEvent.type(await screen.findByLabelText(CODE_LABEL), FIXTURE_OTP);
    await userEvent.click(dialogSave());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull());
    const { mfa_code: _code, ...resent } = bodies[1];
    expect(resent).toEqual(bodies[0]);
  });

  // Mutation: dropping the attempt end from endStepUp in OverridePanel.tsx leaves Save disabled after Cancel (red).
  it('edit: cancel leaves the edit, no alert, controls usable', async () => {
    stubPut(MFA_REQUIRED);
    renderModal();
    await saveEdit();
    await screen.findByLabelText(CODE_LABEL);
    await userEvent.click(
      within(screen.getByRole('dialog', { name: DIALOG_TITLE })).getByRole('button', {
        name: 'Cancel',
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull());
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(pageSave()).not.toBeDisabled();
    expect(document.activeElement).not.toBe(document.body);
    // Focus returns to the Save that opened the dialog, or to the focus fallback
    // when the dialog closes before that button re-enables. The fallback is the
    // Discard/Save group, never the destructive Remove beside it.
    expect(document.activeElement?.closest('.override-pane-actions')).not.toBeNull();
    expect(document.activeElement).not.toBe(
      screen.queryByRole('button', { name: /^Remove overrides for/ })
    );
  });

  // Mutation: the write lock is released while the dialog is up (red).
  it('edit: the write lock holds while the dialog stands over the editor', async () => {
    stubPut(MFA_REQUIRED);
    renderModal();
    await saveEdit();
    await screen.findByLabelText(CODE_LABEL);
    expect(pageSave()).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Remove overrides for / })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Moderator/ })).toBeDisabled();
  });

  // Mutation: replacing `closeHost: endStepUp` with a no-op in OverridePanel.tsx leaves the dialog standing over settings (red).
  it('edit: enrolment refusal shows enrolment state and the setup link opens settings', async () => {
    stubPut(ENROLMENT_REQUIRED);
    renderModal();
    await saveEdit();
    expect(await screen.findByText(ENROLMENT_TEXT)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: SETUP_LINK }));
    expect(useSettingsOverlayStore.getState().verificationReturn).toEqual({ kind: 'chat' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull());
    expect(pageSave()).not.toBeDisabled();
  });

  // Mutation: widening the edit-site gate `current && refusal !== null` to `current` in OverridePanel.tsx opens the dialog for a plain 403 (red).
  it('edit: an ordinary refusal keeps the existing alert and no dialog', async () => {
    stubPut({ status: 403, body: { error: 'You cannot do that' } });
    renderModal();
    await saveEdit();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "You don't have permission to change this override."
    );
    expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull();
  });

  // Mutation: resendUpsert skips describeResendRefusal, so the dialog shows the server's text and
  // closing it leaves no alert (red).
  it('edit: words an admin-only 403 on the re-send, and keeps it in the editor once closed', async () => {
    const serverText =
      'Only the server owner or an Administrator can change "any rank" permissions';
    stubPut(MFA_REQUIRED, [
      {
        status: 403,
        body: { error: serverText, any_rank_requires_administrator: true, invalid_bits: '0' },
      },
    ]);
    renderModal();
    await saveEdit();
    await userEvent.type(await screen.findByLabelText(CODE_LABEL), FIXTURE_OTP);
    await userEvent.click(dialogSave());
    const dialog = screen.getByRole('dialog', { name: DIALOG_TITLE });
    expect(await within(dialog).findByText(ANY_RANK_ADMIN_COPY.save)).toBeInTheDocument();
    expect(within(dialog).queryByText(serverText)).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent(ANY_RANK_ADMIN_COPY.save);
    expect(pageSave()).not.toBeDisabled();
  });

  // Mutation: dropping the draft's edit reset from handleStepUpSuccess leaves the chosen bits in place (red).
  it('add: refusal opens dialog; success resets the edit', async () => {
    const bodies = stubPut(MFA_REQUIRED);
    renderModal();
    await userEvent.click(screen.getByRole('button', { name: '+ Add role or member' }));
    fireEvent.change(screen.getByLabelText('Add a role or member'), {
      target: { value: 'role:role-2' },
    });
    await allowPin();
    await userEvent.click(pageSave());
    const input = await screen.findByLabelText(CODE_LABEL);
    await userEvent.type(input, FIXTURE_OTP);
    await userEvent.click(dialogSave());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull());
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ target_id: 'role-2', mfa_code: FIXTURE_OTP });
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(
      within(screen.getByRole('radiogroup', { name: 'Pin Messages' })).getByRole('radio', {
        name: 'Inherit',
      })
    ).toHaveAttribute('aria-checked', 'true');
    expect(document.activeElement).not.toBe(document.body);
  });

  // Mutation: dropping `capture={stepUp?.context}` from the dialog in OverridePanel.tsx re-sends against the dialog's own capture, not the refused save's (red).
  it('add: the code re-sends against the capture the refused save went out with', async () => {
    stubPut(MFA_REQUIRED);
    const upsert = vi.fn(usePermissionStore.getState().upsertCategoryOverride);
    usePermissionStore.setState({ upsertCategoryOverride: upsert });
    renderModal();
    await userEvent.click(screen.getByRole('button', { name: '+ Add role or member' }));
    fireEvent.change(screen.getByLabelText('Add a role or member'), {
      target: { value: 'role:role-2' },
    });
    await allowPin();
    await userEvent.click(pageSave());
    await userEvent.type(await screen.findByLabelText(CODE_LABEL), FIXTURE_OTP);
    await userEvent.click(dialogSave());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull());

    expect(upsert).toHaveBeenCalledTimes(2);
    const first = await upsert.mock.results[0].value;
    expect(first).toMatchObject({ ok: false, kind: 'refused', status: 403 });
    // The same capture, not an equal one: the dialog never took its own.
    expect(upsert.mock.calls[1][2]?.context).toBe(first.context);
  });

  // Mutation: dropping the apiRequestContextIsCurrent check from permissionWriteStepUp.stepUpSeedOf opens the dialog for whoever signed in while the save was out (red).
  it('edit: a refusal that lands after the account changed opens no dialog', async () => {
    const bodies: unknown[] = [];
    mswServer.use(
      http.put(ROUTE, async ({ request }) => {
        bodies.push(await request.json());
        useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
        return HttpResponse.json(MFA_REQUIRED.body, { status: MFA_REQUIRED.status });
      })
    );
    renderModal();
    await saveEdit();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your session has expired. Sign in again to continue.'
    );
    expect(screen.queryByRole('dialog', { name: DIALOG_TITLE })).toBeNull();
    expect(bodies).toHaveLength(1);
  });
});

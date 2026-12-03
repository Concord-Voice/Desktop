// OverridePanel with the real grid and "any rank" on (voice-any-rank spec D4,
// D6): where focus lands after a typed refusal, and which step-up intro a save
// gets. The modals' own suites cover the capability and viewer wiring.
//
// Each test names, in its first comment line, the production mutation that turns it red.
import { render, screen, within, userEvent, waitFor, act } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';

vi.mock('@/renderer/components/Permissions/OverridePanel.css', () => ({}));
vi.mock('@/renderer/components/Permissions/PermissionGrid.css', () => ({}));

import OverridePanel from '@/renderer/components/Permissions/OverridePanel';
import {
  usePermissionStore,
  type ChannelOverride,
  type PermissionWriteOutcome,
} from '@/renderer/stores/chat/permissionStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { server as mswServer } from '../../../mocks/server';
import type { Role } from '@/renderer/types/server';
import { ANY_RANK_ADMIN_COPY } from '@/renderer/components/Permissions/anyRankRefusal';
import {
  ANY_RANK_API_BASE,
  ANY_RANK_INTRO,
  GENERAL_INTRO,
  REFUSAL_ADMIN,
  roleOverride,
  stubPutRoute,
} from '../../../helpers/anyRankOverride';
import {
  CODE_LABEL,
  DIALOG_TITLE,
  MFA_REQUIRED,
  stubStepUpRead,
} from '../../../helpers/gatedRoute';
import {
  ADMINISTRATOR,
  ANY_RANK_PERMISSIONS,
  DEAFEN_MEMBERS_ANY_RANK,
  MANAGE_CRYPTO_ROTATION,
  MANAGE_DEV_RESOURCES,
  MOVE_MEMBERS_ANY_RANK,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  SPEAK,
  PERMISSION_CATEGORIES,
  channelCatalog,
  type PermissionCategory,
} from '@/renderer/utils/policy/permissions';

beforeAll(() => mswServer.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => mswServer.close());
afterEach(() => mswServer.resetHandlers());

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

const EVERY_BIT = (1n << 64n) - 1n;
const SUB_NAME = 'Mute any rank';
const ROUTE = `${ANY_RANK_API_BASE}/api/v1/channels/ch-p/overrides`;

const radio = (row: string, option: 'Allow' | 'Inherit' | 'Deny') =>
  within(screen.getByRole('radiogroup', { name: row })).getByRole('radio', { name: option });
const pageSave = () => {
  const dialog = screen.queryByRole('dialog', { name: DIALOG_TITLE });
  return screen
    .getAllByRole('button', { name: 'Save' })
    .find((b) => dialog === null || !dialog.contains(b)) as HTMLElement;
};

describe('OverridePanel any rank: an administrator refusal on save', () => {
  const refusal = {
    ok: false,
    kind: 'refused',
    status: 403,
    body: { ...REFUSAL_ADMIN, invalid_bits: MUTE_MEMBERS_ANY_RANK.toString() },
  };
  const base = {
    roles: [role],
    members: [],
    catalog: channelCatalog('voice', EVERY_BIT),
    acceptedMask: EVERY_BIT,
    onDelete: vi.fn().mockResolvedValue({ ok: true }),
    stepUpPurpose: 'overrides.channel_upsert' as const,
  };

  it('shows the save copy, marks the mounted sub-switch and focuses it', async () => {
    // Mutation: the focus selector drops its `[role="switch"][aria-invalid="true"]` half.
    render(
      <OverridePanel
        {...base}
        anyRankEnabled
        anyRankEditable
        onUpsert={vi.fn().mockResolvedValue(refusal)}
        overrides={[roleOverride('ch-p', MUTE_MEMBERS)]}
      />
    );
    await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
    await userEvent.click(pageSave());
    const sub = await screen.findByRole('switch', { name: SUB_NAME });
    await waitFor(() => expect(sub).toHaveAttribute('aria-invalid', 'true'));
    expect(sub).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent(ANY_RANK_ADMIN_COPY.save);
    expect(screen.getByRole('alert')).not.toHaveTextContent('server owner');
  });

  it('marks the switch, not the parent, when the parent is off', async () => {
    // Mutation: the refusal marks the parent control instead of the always-mounted switch.
    render(
      <OverridePanel
        {...base}
        anyRankEnabled
        anyRankEditable
        onUpsert={vi.fn().mockResolvedValue(refusal)}
        overrides={[roleOverride('ch-p', MUTE_MEMBERS_ANY_RANK)]}
      />
    );
    await userEvent.click(radio('Speak', 'Allow'));
    await userEvent.click(pageSave());
    const sub = await screen.findByRole('switch', { name: SUB_NAME });
    await waitFor(() => expect(sub).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByRole('radiogroup', { name: 'Mute Members' })).not.toHaveAttribute(
      'aria-invalid'
    );
    expect(sub).toHaveFocus();
  });

  it('marks the parent radio group when the capability is off', async () => {
    // Mutation: the focus selector keeps only the switch half.
    render(
      <OverridePanel
        {...base}
        onUpsert={vi.fn().mockResolvedValue(refusal)}
        overrides={[roleOverride('ch-p', MUTE_MEMBERS_ANY_RANK)]}
      />
    );
    expect(screen.queryByRole('switch', { name: SUB_NAME })).toBeNull();
    await userEvent.click(radio('Speak', 'Allow'));
    await userEvent.click(pageSave());
    await waitFor(() =>
      expect(screen.getByRole('radiogroup', { name: 'Mute Members' })).toHaveAttribute(
        'aria-invalid',
        'true'
      )
    );
    expect(radio('Mute Members', 'Inherit')).toHaveFocus();
  });
});

describe('OverridePanel any rank: remove and its admin refusal', () => {
  const REMOVE = 'Remove overrides for Moderator';
  const renderRemove = (
    overrides: ChannelOverride[],
    editable: boolean,
    onDelete = vi.fn().mockResolvedValue({ ok: true })
  ) => {
    render(
      <OverridePanel
        roles={[role]}
        members={[]}
        catalog={channelCatalog('voice', EVERY_BIT)}
        acceptedMask={EVERY_BIT}
        overrides={overrides}
        onUpsert={vi.fn().mockResolvedValue({ ok: true })}
        onDelete={onDelete}
        stepUpPurpose="overrides.channel_upsert"
        anyRankEnabled
        anyRankEditable={editable}
      />
    );
    return onDelete;
  };

  it.each([
    ['an allow with a parent', roleOverride('ch-p', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)],
    ['an allow with a lone flag', roleOverride('ch-p', MOVE_MEMBERS_ANY_RANK)],
    ['a deny that carries a flag', roleOverride('ch-p', MUTE_MEMBERS, MUTE_MEMBERS_ANY_RANK)],
  ])('disables Remove for a non-editor when the stored override has %s', async (_n, override) => {
    // Mutation: removeLocked drops the allow half, the deny half, or the editable check.
    const onDelete = renderRemove([override], false);
    const remove = screen.getByRole('button', { name: REMOVE });
    // Locked by any rank, Remove stays focusable (aria-disabled) so its note is reachable.
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    expect(remove).not.toBeDisabled();
    expect(remove).toHaveAccessibleDescription(ANY_RANK_ADMIN_COPY.delete);
    act(() => remove.focus());
    expect(remove).toHaveFocus();
    await userEvent.click(remove);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('keeps Remove enabled for a non-editor when the override has no any-rank bit', async () => {
    // Mutation: removeLocked ignores which bits are stored.
    const onDelete = renderRemove([roleOverride('ch-p', MUTE_MEMBERS, SPEAK)], false);
    const remove = screen.getByRole('button', { name: REMOVE });
    expect(remove).toBeEnabled();
    expect(remove).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(ANY_RANK_ADMIN_COPY.delete)).toBeNull();
    await userEvent.click(remove);
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
  });

  it('keeps Remove enabled for an editor on an override that carries any rank', async () => {
    // Mutation: removeLocked ignores anyRankEditable.
    const onDelete = renderRemove(
      [roleOverride('ch-p', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)],
      true
    );
    const remove = screen.getByRole('button', { name: REMOVE });
    expect(remove).toBeEnabled();
    expect(screen.queryByText(ANY_RANK_ADMIN_COPY.delete)).toBeNull();
    await userEvent.click(remove);
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
  });

  it('shows the delete copy and marks the rows on an admin 403', async () => {
    // Mutation: a delete refusal is not routed through describeAdminRefusal.
    const refusal = {
      ok: false,
      kind: 'refused',
      status: 403,
      body: { ...REFUSAL_ADMIN, invalid_bits: MOVE_MEMBERS_ANY_RANK.toString() },
    };
    renderRemove(
      [roleOverride('ch-p', MUTE_MEMBERS | MOVE_MEMBERS_ANY_RANK)],
      true,
      vi.fn().mockResolvedValue(refusal)
    );
    await userEvent.click(screen.getByRole('button', { name: REMOVE }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(ANY_RANK_ADMIN_COPY.delete)
    );
    expect(screen.getByRole('switch', { name: 'Move any rank' })).toHaveAttribute(
      'aria-invalid',
      'true'
    );
    expect(screen.getByRole('switch', { name: SUB_NAME })).not.toHaveAttribute('aria-invalid');
  });
});

describe('OverridePanel any rank: a save never strips bits 33-35', () => {
  const NO_ANY_RANK_MASK = EVERY_BIT & ~ANY_RANK_PERMISSIONS;
  const sentBy = async (stored: ChannelOverride, mask: bigint) => {
    const onUpsert = vi.fn().mockResolvedValue({ ok: true });
    render(
      <OverridePanel
        roles={[role]}
        members={[]}
        catalog={channelCatalog('voice', mask)}
        acceptedMask={mask}
        overrides={[stored]}
        onUpsert={onUpsert}
        onDelete={vi.fn().mockResolvedValue({ ok: true })}
        stepUpPurpose="overrides.channel_upsert"
        anyRankEnabled
        anyRankEditable
      />
    );
    await userEvent.click(radio('Speak', 'Allow'));
    await userEvent.click(pageSave());
    await waitFor(() => expect(onUpsert).toHaveBeenCalledTimes(1));
    return onUpsert.mock.calls[0][0] as Record<string, unknown>;
  };

  it('sends a stored allow flag back exactly, even outside the accepted mask', async () => {
    // Mutation: sentAllow is `draftAllow & acceptedMask` alone.
    const body = await sentBy(
      roleOverride('ch-p', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK),
      NO_ANY_RANK_MASK
    );
    expect(body.allow).toBe((MUTE_MEMBERS | SPEAK | MUTE_MEMBERS_ANY_RANK).toString());
    expect(body.deny).toBe('0');
  });

  it('drops a stored deny flag on save and counts it as stale, while allow keeps its flag', async () => {
    // Mutation: sentDeny keeps the any-rank bits again, or staleBits skips the deny flag.
    const body = await sentBy(
      roleOverride('ch-p', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK, DEAFEN_MEMBERS_ANY_RANK),
      NO_ANY_RANK_MASK
    );
    expect(body.allow).toBe((MUTE_MEMBERS | SPEAK | MUTE_MEMBERS_ANY_RANK).toString());
    expect(body.deny).toBe('0');
  });

  it('lists a stored deny flag as a setting that no longer applies, and lets it be saved away', () => {
    // Mutation: staleBits ignores the any-rank bits in the stored deny.
    render(
      <OverridePanel
        roles={[role]}
        members={[]}
        catalog={channelCatalog('voice', NO_ANY_RANK_MASK)}
        acceptedMask={NO_ANY_RANK_MASK}
        overrides={[roleOverride('ch-p', MUTE_MEMBERS, DEAFEN_MEMBERS_ANY_RANK)]}
        onUpsert={vi.fn().mockResolvedValue({ ok: true })}
        onDelete={vi.fn().mockResolvedValue({ ok: true })}
        stepUpPurpose="overrides.channel_upsert"
        anyRankEnabled
        anyRankEditable
      />
    );
    expect(screen.getByText(/Settings that no longer apply here/)).toBeInTheDocument();
    expect(pageSave()).toBeEnabled();
  });

  it('does not list the flag as a setting that no longer applies', async () => {
    // Mutation: staleBits does not exclude the any-rank bits.
    render(
      <OverridePanel
        roles={[role]}
        members={[]}
        catalog={channelCatalog('voice', NO_ANY_RANK_MASK)}
        acceptedMask={NO_ANY_RANK_MASK}
        overrides={[roleOverride('ch-p', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)]}
        onUpsert={vi.fn().mockResolvedValue({ ok: true })}
        onDelete={vi.fn().mockResolvedValue({ ok: true })}
        stepUpPurpose="overrides.channel_upsert"
        anyRankEnabled
        anyRankEditable
      />
    );
    expect(screen.queryByText(/Settings that no longer apply here/)).toBeNull();
    expect(pageSave()).toBeDisabled();
  });

  it('still strips an ordinary bit outside the mask', async () => {
    // Mutation: the any-rank exemption widens to every bit.
    const outside = 1n << 50n;
    const body = await sentBy(
      roleOverride('ch-p', MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK | outside),
      NO_ANY_RANK_MASK & ~outside
    );
    expect(BigInt(body.allow as string) & outside).toBe(0n);
    expect(BigInt(body.allow as string) & MUTE_MEMBERS_ANY_RANK).toBe(MUTE_MEMBERS_ANY_RANK);
  });
});

describe('OverridePanel any rank: the step-up intro (D6)', () => {
  /** The voice rows plus one extra gated row, so a save can grant it. */
  const rowFor = (bit: bigint) => {
    const row = PERMISSION_CATEGORIES.flatMap((c) => c.permissions).find((p) => p.bit === bit);
    if (!row) throw new Error(`no row for bit ${bit}`);
    return row;
  };
  const catalogWith = (bit: bigint): PermissionCategory[] => [
    ...channelCatalog('voice', EVERY_BIT),
    { name: 'Gated', permissions: [rowFor(bit)] },
  ];

  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
    stubStepUpRead();
  });

  const renderPanel = (bit: bigint | null, stored: bigint, editable = true) =>
    render(
      <OverridePanel
        roles={[role]}
        members={[]}
        catalog={bit === null ? channelCatalog('voice', EVERY_BIT) : catalogWith(bit)}
        acceptedMask={EVERY_BIT}
        overrides={[roleOverride('ch-p', stored)]}
        onUpsert={(data, confirmation): Promise<PermissionWriteOutcome> =>
          usePermissionStore.getState().upsertChannelOverride('ch-p', data, confirmation)
        }
        onDelete={vi.fn().mockResolvedValue({ ok: true })}
        stepUpPurpose="overrides.channel_upsert"
        anyRankEnabled
        anyRankEditable={editable}
      />
    );
  const grantMuteAnyRank = async () => {
    await userEvent.click(radio('Mute Members', 'Allow'));
    await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
  };
  const introOf = async () => {
    await userEvent.click(pageSave());
    await screen.findByLabelText(CODE_LABEL);
    return screen.getByRole('dialog', { name: DIALOG_TITLE });
  };

  it.each([
    ['Manage E2EE Keys (bit 4)', MANAGE_CRYPTO_ROTATION],
    ['Manage Developer Resources (bit 25)', MANAGE_DEV_RESOURCES],
    ['Administrator (bit 62)', ADMINISTRATOR],
  ])('keeps the general intro when %s is granted with any rank', async (_label, bit) => {
    // Mutation: grantsAnyRankOnly ignores the other grant-gated bits.
    stubPutRoute(ROUTE, MFA_REQUIRED);
    renderPanel(bit, 0n);
    await grantMuteAnyRank();
    await userEvent.click(radio(rowFor(bit).label, 'Allow'));
    const dialog = await introOf();
    expect(dialog).toHaveTextContent(GENERAL_INTRO);
    expect(dialog).not.toHaveTextContent(ANY_RANK_INTRO);
  });

  it('says any rank when only the any-rank bit and its parent are granted', async () => {
    // Mutation: the intro is always STEP_UP_INTRO.
    stubPutRoute(ROUTE, MFA_REQUIRED);
    renderPanel(null, 0n);
    await grantMuteAnyRank();
    expect(await introOf()).toHaveTextContent(ANY_RANK_INTRO);
  });

  it('keeps the general intro when the any-rank bit was already stored and another bit is granted', async () => {
    // Mutation: newlyGranted is the whole allow, not allow minus the stored override's.
    stubPutRoute(ROUTE, MFA_REQUIRED);
    renderPanel(null, MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK);
    await userEvent.click(radio('Speak', 'Allow'));
    expect(await introOf()).toHaveTextContent(GENERAL_INTRO);
  });

  it('keeps the general intro for a grant that has no any-rank bit', async () => {
    // Mutation: grantsAnyRankOnly is true for any non-empty grant.
    stubPutRoute(ROUTE, MFA_REQUIRED);
    renderPanel(null, 0n);
    await userEvent.click(radio('Speak', 'Allow'));
    const dialog = await introOf();
    expect(dialog).toHaveTextContent(GENERAL_INTRO);
  });

  it('says any rank when only the flag is newly set over a stored parent', async () => {
    // Mutation: newlyGranted counts the stored parent, or the intro is never the any-rank one.
    stubPutRoute(ROUTE, MFA_REQUIRED);
    renderPanel(null, MUTE_MEMBERS);
    await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
    expect(await introOf()).toHaveTextContent(ANY_RANK_INTRO);
  });

  it('keeps the general intro when re-enabling a parent over a stored flag', async () => {
    // Mutation: the D6 test looks at the whole sent allow instead of sentAllow minus the stored allow.
    stubPutRoute(ROUTE, MFA_REQUIRED);
    renderPanel(null, MUTE_MEMBERS_ANY_RANK);
    await userEvent.click(radio('Mute Members', 'Allow'));
    const dialog = await introOf();
    expect(dialog).toHaveTextContent(GENERAL_INTRO);
    expect(dialog).not.toHaveTextContent(ANY_RANK_INTRO);
  });

  it('keeps the general intro when clearing a stored flag', async () => {
    // Mutation: the intro fires on any change to bits 33-35.
    stubPutRoute(ROUTE, MFA_REQUIRED);
    renderPanel(null, MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK);
    await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
    await userEvent.click(radio('Speak', 'Allow'));
    const dialog = await introOf();
    expect(dialog).toHaveTextContent(GENERAL_INTRO);
    expect(dialog).not.toHaveTextContent(ANY_RANK_INTRO);
  });

  it('sends a non-editor save with the stored flag unchanged and the general intro', async () => {
    // Mutation: a non-editor's save drops the flag or prompts for it.
    const bodies = stubPutRoute(ROUTE, MFA_REQUIRED);
    renderPanel(null, MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK, false);
    await userEvent.click(radio('Speak', 'Allow'));
    const dialog = await introOf();
    expect(dialog).toHaveTextContent(GENERAL_INTRO);
    expect(bodies[0].allow).toBe((MUTE_MEMBERS | SPEAK | MUTE_MEMBERS_ANY_RANK).toString());
  });
});

// OverridePanel with the real grid and "any rank" on (voice-any-rank spec D4,
// D6): where focus lands after a typed refusal, and which step-up intro a save
// gets. The modals' own suites cover the capability and viewer wiring.
//
// Each test names, in its first comment line, the production mutation that turns it red.
import { render, screen, within, userEvent, waitFor } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';

vi.mock('@/renderer/components/Permissions/OverridePanel.css', () => ({}));
vi.mock('@/renderer/components/Permissions/PermissionGrid.css', () => ({}));

import OverridePanel from '@/renderer/components/Permissions/OverridePanel';
import {
  usePermissionStore,
  type PermissionWriteOutcome,
} from '@/renderer/stores/chat/permissionStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { server as mswServer } from '../../../mocks/server';
import type { Role } from '@/renderer/types/server';
import {
  ANY_RANK_API_BASE,
  ANY_RANK_INTRO,
  GENERAL_INTRO,
  REFUSAL_BAD_REQUEST_NO_PARENT,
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
  MANAGE_CRYPTO_ROTATION,
  MANAGE_DEV_RESOURCES,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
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

describe('OverridePanel any rank: focus after a without-parent refusal (D4)', () => {
  const refusal = { ok: false, kind: 'refused', status: 400, body: REFUSAL_BAD_REQUEST_NO_PARENT };
  const base = {
    roles: [role],
    members: [],
    catalog: channelCatalog('voice', EVERY_BIT),
    acceptedMask: EVERY_BIT,
    onDelete: vi.fn().mockResolvedValue({ ok: true }),
    stepUpPurpose: 'overrides.channel_upsert' as const,
  };

  it('marks the mounted sub-switch and focuses it', async () => {
    // Mutation: the focus selector drops its `[role="switch"][aria-invalid="true"]` half.
    render(
      <OverridePanel
        {...base}
        anyRankEnabled
        onUpsert={vi.fn().mockResolvedValue(refusal)}
        overrides={[roleOverride('ch-p', MUTE_MEMBERS)]}
      />
    );
    await userEvent.click(screen.getByRole('switch', { name: SUB_NAME }));
    await userEvent.click(pageSave());
    const sub = await screen.findByRole('switch', { name: SUB_NAME });
    await waitFor(() => expect(sub).toHaveAttribute('aria-invalid', 'true'));
    expect(sub).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('Mute any rank needs Mute Members');
  });

  it('marks the parent radio group and focuses its radio when the switch is not mounted', async () => {
    // Mutation: the focus selector keeps only the switch half.
    // A stored any-rank bit with its parent off has no switch to mark.
    render(
      <OverridePanel
        {...base}
        anyRankEnabled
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

  const renderPanel = (bit: bigint | null, stored: bigint) =>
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
});

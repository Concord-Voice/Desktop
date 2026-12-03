// OverridePanel with the real PermissionGrid and a real catalog (#326): what
// the panel and the grid do together that the probe-grid suite cannot show.
import { render, screen, fireEvent, act, within } from '../../../test-utils';

vi.mock('@/renderer/components/Permissions/OverridePanel.css', () => ({}));
vi.mock('@/renderer/components/Permissions/PermissionGrid.css', () => ({}));

import OverridePanel from '@/renderer/components/Permissions/OverridePanel';
import type { ChannelOverride } from '@/renderer/stores/chat/permissionStore';
import type { Role } from '@/renderer/types/server';
import {
  ADMINISTRATOR,
  MANAGE_CHANNEL_PERMISSIONS,
  SEND_MESSAGES,
  channelCatalog,
  overridableMask,
} from '@/renderer/utils/policy/permissions';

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

const override = (
  allow: bigint,
  deny: bigint,
  id = 'o1',
  targetId = 'role-1'
): ChannelOverride => ({
  id,
  channel_id: 'ch-1',
  target_type: 'role',
  target_id: targetId,
  allow: allow.toString(),
  deny: deny.toString(),
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
});

const WRITE_OK = { ok: true } as const;
const baseProps = {
  roles: [role],
  members: [],
  catalog: channelCatalog('text'),
  acceptedMask: overridableMask('text'),
  onUpsert: vi.fn().mockResolvedValue(WRITE_OK),
  onDelete: vi.fn().mockResolvedValue(WRITE_OK),
  stepUpPurpose: 'overrides.channel_upsert' as const,
};

const radio = (row: string, option: 'Allow' | 'Inherit' | 'Deny') =>
  within(screen.getByRole('radiogroup', { name: row })).getByRole('radio', { name: option });
const clickSave = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  });
};

describe('OverridePanel with the real grid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the catalog rows as radio groups and saves an edit as decimal strings', async () => {
    const onUpsert = vi.fn().mockResolvedValue(WRITE_OK);
    render(<OverridePanel {...baseProps} onUpsert={onUpsert} overrides={[override(0n, 0n)]} />);
    expect(
      screen.queryByRole('radiogroup', { name: 'Manage Permissions' })
    ).not.toBeInTheDocument();
    fireEvent.click(radio('Send Messages', 'Deny'));
    await clickSave();
    expect(onUpsert).toHaveBeenCalledWith({
      target_type: 'role',
      target_id: 'role-1',
      allow: '0',
      deny: SEND_MESSAGES.toString(),
    });
  });

  it('shows Manage Permissions only when the advertised mask holds it', () => {
    render(
      <OverridePanel
        {...baseProps}
        catalog={channelCatalog('text', 1296104456n)}
        acceptedMask={overridableMask('text', 1296104456n)}
        overrides={[override(0n, 0n)]}
      />
    );
    expect(screen.getByRole('radiogroup', { name: 'Manage Permissions' })).toBeInTheDocument();
  });

  it('moves selection and focus with the arrow keys and marks the edit unsaved', () => {
    render(<OverridePanel {...baseProps} overrides={[override(0n, 0n)]} />);
    fireEvent.keyDown(radio('Send Messages', 'Inherit'), { key: 'ArrowLeft' });
    expect(radio('Send Messages', 'Allow')).toHaveAttribute('aria-checked', 'true');
    expect(radio('Send Messages', 'Allow')).toHaveFocus();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });

  it('removes a stale bit on save but keeps an Administrator deny', async () => {
    const onUpsert = vi.fn().mockResolvedValue(WRITE_OK);
    render(
      <OverridePanel
        {...baseProps}
        onUpsert={onUpsert}
        overrides={[override(SEND_MESSAGES | MANAGE_CHANNEL_PERMISSIONS, ADMINISTRATOR)]}
      />
    );
    expect(screen.getByText('Settings that no longer apply here (2)')).toBeInTheDocument();
    await clickSave();
    expect(onUpsert).toHaveBeenCalledWith({
      target_type: 'role',
      target_id: 'role-1',
      allow: SEND_MESSAGES.toString(),
      deny: ADMINISTRATOR.toString(),
    });
  });

  it('marks the rows a 400 named and focuses the first one', async () => {
    const refusal = {
      ok: false,
      kind: 'refused',
      status: 400,
      body: { invalid_override_bits: true, invalid_bits: SEND_MESSAGES.toString() },
    };
    render(
      <OverridePanel
        {...baseProps}
        onUpsert={vi.fn().mockResolvedValue(refusal)}
        overrides={[override(0n, 0n)]}
      />
    );
    fireEvent.click(radio('Send Messages', 'Allow'));
    await clickSave();
    expect(screen.getByRole('radiogroup', { name: 'Send Messages' })).toHaveAttribute(
      'aria-invalid',
      'true'
    );
    expect(radio('Send Messages', 'Allow')).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent(
      "These permissions can't be set here: Send Messages."
    );
  });

  it('locks a role override whose role is not in the role list when a rank ceiling applies', () => {
    render(
      <OverridePanel
        {...baseProps}
        rankCeiling={5}
        overrides={[override(0n, 0n, 'o-orphan', 'role-gone')]}
      />
    );
    expect(screen.getByText('Ranked above you')).toBeInTheDocument();
    expect(screen.getByText(/ranked at or above yours/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('does not lock a role override whose role is missing when there is no ceiling', () => {
    render(
      <OverridePanel {...baseProps} overrides={[override(0n, 0n, 'o-orphan', 'role-gone')]} />
    );
    expect(screen.queryByText('Ranked above you')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});

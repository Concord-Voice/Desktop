import React from 'react';
import { render, screen, fireEvent, act, within } from '../../../test-utils';

vi.mock('@/renderer/components/Permissions/OverridePanel.css', () => ({}));

// The grid has its own suites. Here it is a probe: it reports what the panel
// hands it and offers two buttons that change the draft (bit 3 of allow, bit 4
// of deny), so a test can dirty an override without the real catalog.
vi.mock('@/renderer/components/Permissions/PermissionGrid', () => ({
  default: ({
    value,
    onChange,
    deny,
    onDenyChange,
    mode,
    disabled: isDisabled,
    categories,
    invalidBits,
  }: {
    value: bigint;
    onChange: (v: bigint) => void;
    deny: bigint;
    onDenyChange?: (v: bigint) => void;
    mode: string;
    disabled?: boolean;
    categories?: { name: string }[];
    invalidBits?: bigint;
  }) => (
    <div
      data-testid="permission-grid"
      data-mode={mode}
      data-disabled={isDisabled}
      data-allow={value.toString()}
      data-deny={deny.toString()}
      data-categories={categories?.map((c) => c.name).join(',')}
      data-invalid={invalidBits?.toString()}
    >
      <button data-testid="set-allow" onClick={() => onChange(value | 8n)}>
        Set Allow
      </button>
      {onDenyChange && (
        <button data-testid="set-deny" onClick={() => onDenyChange(deny | 16n)}>
          Set Deny
        </button>
      )}
    </div>
  ),
}));

import OverridePanel from '@/renderer/components/Permissions/OverridePanel';
import { ChannelOverride } from '@/renderer/stores/chat/permissionStore';
import { Role } from '@/renderer/types/server';
import { ServerMember } from '@/renderer/stores/chat/memberStore';
import { ADMINISTRATOR } from '@/renderer/utils/policy/permissions';

// --- Mock data ---

const mockRole: Role = {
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
const mockRole2: Role = { ...mockRole, id: 'role-2', name: 'Admin', position: 2 };

const mockMember: ServerMember = {
  user_id: 'user-1',
  username: 'testuser',
  display_name: 'Test User',
  role: 'member',
  joined_at: '2025-01-01T00:00:00Z',
  roles: [],
};

const mockRoleOverride: ChannelOverride = {
  id: 'override-1',
  channel_id: 'cat-1',
  target_type: 'role',
  target_id: 'role-1',
  allow: '1',
  deny: '2',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const mockUserOverride: ChannelOverride = {
  id: 'override-2',
  channel_id: 'cat-1',
  target_type: 'user',
  target_id: 'user-1',
  allow: '4',
  deny: '0',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

// --- Helpers ---

const rail = () => screen.getByRole('navigation', { name: 'Who this applies to' });
const railItem = (name: string) =>
  within(rail()).getByRole('button', { name: new RegExp(`^${name}`) });
const railItems = () => within(rail()).getAllByRole('button', { pressed: undefined });
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const discardChangesButton = () => screen.getByRole('button', { name: 'Discard changes' });
const removeButton = () => screen.getByRole('button', { name: /^Remove overrides for / });
const grid = () => screen.getByTestId('permission-grid');
const dirty = () => fireEvent.click(screen.getByTestId('set-allow'));
const clickSave = async () => {
  await act(async () => {
    fireEvent.click(saveButton());
  });
};
const clickRemove = async () => {
  await act(async () => {
    fireEvent.click(removeButton());
  });
};

function openAdd() {
  fireEvent.click(within(rail()).getByRole('button', { name: '+ Add role or member' }));
  return screen.getByLabelText('Add a role or member') as HTMLSelectElement;
}
function addTarget(value: string) {
  const select = openAdd();
  fireEvent.change(select, { target: { value } });
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// The write contract is PermissionWriteOutcome, not a boolean (#3456, #326).
const WRITE_OK = { ok: true } as const;
const WRITE_REFUSED = { ok: false, kind: 'refused', status: 500, body: null } as const;
const SAVE_RETRY = "Couldn't save this override. Your changes are still here. Try again.";
const DELETE_RETRY = "Couldn't remove this override. Try again.";

const defaultProps = {
  overrides: [] as ChannelOverride[],
  roles: [mockRole, mockRole2],
  members: [mockMember],
  catalog: [{ name: 'General', permissions: [] }],
  acceptedMask: (1n << 20n) - 1n,
  onUpsert: vi.fn().mockResolvedValue(WRITE_OK),
  onDelete: vi.fn().mockResolvedValue(WRITE_OK),
  stepUpPurpose: 'overrides.channel_upsert' as const,
};

describe('OverridePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the empty state when there are no overrides', () => {
    render(<OverridePanel {...defaultProps} />);
    expect(
      screen.getByText('No overrides yet. Add a role or member to change what they can do here.')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('permission-grid')).not.toBeInTheDocument();
  });

  it('puts the rail in a labelled nav and offers the add picker', () => {
    render(<OverridePanel {...defaultProps} />);
    expect(rail()).toBeInTheDocument();
    expect(within(rail()).getByText('+ Add role or member')).toBeInTheDocument();
  });

  it('lists a role override under Roles', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
    expect(within(rail()).getByText('Roles')).toBeInTheDocument();
    expect(within(rail()).queryByText('Members')).not.toBeInTheDocument();
    expect(railItem('Moderator')).toBeInTheDocument();
  });

  it('lists a user override under Members', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockUserOverride]} />);
    expect(within(rail()).getByText('Members')).toBeInTheDocument();
    expect(within(rail()).queryByText('Roles')).not.toBeInTheDocument();
    expect(railItem('Test User')).toBeInTheDocument();
  });

  it('orders roles by position, highest first, then members', () => {
    render(
      <OverridePanel
        {...defaultProps}
        overrides={[
          mockUserOverride,
          mockRoleOverride,
          { ...mockRoleOverride, id: 'o3', target_id: 'role-2' },
        ]}
      />
    );
    const names = railItems().map((b) => b.textContent ?? '');
    const at = (n: string) => names.findIndex((t) => t.includes(n));
    expect(at('Admin')).toBeLessThan(at('Moderator'));
    expect(at('Moderator')).toBeLessThan(at('Test User'));
  });

  it('says how many permissions are allowed and denied in text a screen reader reads', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
    expect(within(rail()).getByText('1 allowed, 1 denied')).toHaveClass('sr-only');
    expect(within(rail()).getByText('✓1 ✕1')).toHaveAttribute('aria-hidden', 'true');
  });

  it('leaves out the half of the chip that is zero', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockUserOverride]} />);
    expect(within(rail()).getByText('✓1')).toBeInTheDocument();
    expect(within(rail()).getByText('0 denied', { exact: false })).toBeInTheDocument();
  });

  it('shows "Unknown Role" for a missing role', () => {
    render(
      <OverridePanel
        {...defaultProps}
        overrides={[{ ...mockRoleOverride, id: 'orphan', target_id: 'role-nonexistent' }]}
      />
    );
    expect(railItem('Unknown Role')).toBeInTheDocument();
  });

  it('shows "Unknown User" for a missing member', () => {
    render(
      <OverridePanel
        {...defaultProps}
        overrides={[{ ...mockUserOverride, id: 'orphan', target_id: 'user-nonexistent' }]}
      />
    );
    expect(railItem('Unknown User')).toBeInTheDocument();
  });

  it('shows the username when the display name is not set', () => {
    render(
      <OverridePanel
        {...defaultProps}
        members={[{ ...mockMember, display_name: undefined }]}
        overrides={[mockUserOverride]}
      />
    );
    expect(railItem('testuser')).toBeInTheDocument();
  });

  it('opens on the first target with its pane, grid and catalog', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
    expect(railItem('Moderator')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Moderator' })).toBeInTheDocument();
    expect(screen.getByText('Role')).toBeInTheDocument();
    expect(grid()).toHaveAttribute('data-mode', 'override');
    expect(grid()).toHaveAttribute('data-categories', 'General');
    expect(grid()).toHaveAttribute('data-allow', '1');
    expect(grid()).toHaveAttribute('data-deny', '2');
  });

  it('labels the pane for the selected target', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockUserOverride]} />);
    expect(screen.getByRole('region', { name: 'Permissions for Test User' })).toBeInTheDocument();
    expect(screen.getByText('Member')).toBeInTheDocument();
  });

  it('selects another target from the rail', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, mockUserOverride]} />);
    fireEvent.click(railItem('Test User'));
    expect(railItem('Test User')).toHaveAttribute('aria-pressed', 'true');
    expect(railItem('Moderator')).toHaveAttribute('aria-pressed', 'false');
    expect(grid()).toHaveAttribute('data-allow', '4');
  });

  describe('save', () => {
    it('keeps Save disabled until something changes', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
      expect(saveButton()).toBeDisabled();
      dirty();
      expect(saveButton()).not.toBeDisabled();
      expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    });

    it('sends the target and both masks as decimal strings', async () => {
      const onUpsert = vi.fn().mockResolvedValue(WRITE_OK);
      render(
        <OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />
      );
      dirty();
      fireEvent.click(screen.getByTestId('set-deny'));
      await clickSave();
      expect(onUpsert).toHaveBeenCalledWith({
        target_type: 'role',
        target_id: 'role-1',
        allow: '9',
        deny: '18',
      });
    });

    it('closes the edit after a confirmed save', async () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
      dirty();
      await clickSave();
      expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
      expect(grid()).toHaveAttribute('data-allow', '1');
    });

    it('does not call onUpsert when Save is clicked while disabled', async () => {
      const onUpsert = vi.fn().mockResolvedValue(WRITE_OK);
      render(
        <OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />
      );
      await clickSave();
      expect(onUpsert).not.toHaveBeenCalled();
    });
  });

  describe('stale bits (spec D7)', () => {
    const STALE = 1n << 40n;
    const staleOverride = (allow: bigint, deny: bigint): ChannelOverride => ({
      ...mockRoleOverride,
      allow: allow.toString(),
      deny: deny.toString(),
    });

    it('enables Save for an override with stale bits and sends allow & mask, deny & mask', async () => {
      const onUpsert = vi.fn().mockResolvedValue(WRITE_OK);
      render(
        <OverridePanel
          {...defaultProps}
          onUpsert={onUpsert}
          overrides={[staleOverride(1n | STALE, 2n | STALE)]}
        />
      );
      expect(saveButton()).not.toBeDisabled();
      await clickSave();
      expect(onUpsert).toHaveBeenCalledWith({
        target_type: 'role',
        target_id: 'role-1',
        allow: '1',
        deny: '2',
      });
    });

    it('keeps an Administrator deny, and drops an Administrator allow', async () => {
      const onUpsert = vi.fn().mockResolvedValue(WRITE_OK);
      render(
        <OverridePanel
          {...defaultProps}
          onUpsert={onUpsert}
          overrides={[staleOverride(1n | ADMINISTRATOR, 2n | ADMINISTRATOR | STALE)]}
        />
      );
      await clickSave();
      expect(onUpsert).toHaveBeenCalledWith({
        target_type: 'role',
        target_id: 'role-1',
        allow: '1',
        deny: (2n | ADMINISTRATOR).toString(),
      });
    });

    it('lists the stale settings read-only, with a count, in a collapsed section', () => {
      render(
        <OverridePanel
          {...defaultProps}
          overrides={[staleOverride(1n | STALE, 2n | (1n << 41n))]}
        />
      );
      const summary = screen.getByText('Settings that no longer apply here (2)');
      expect(summary.closest('details')).not.toHaveAttribute('open');
      expect(screen.getByText('Unknown permission (bit 40)')).toBeInTheDocument();
      expect(screen.getByText('Unknown permission (bit 41)')).toBeInTheDocument();
      expect(screen.getByText(/They'll be removed when you save/)).toBeInTheDocument();
    });

    it('says an Administrator deny is kept, and never that a save removes it', () => {
      render(<OverridePanel {...defaultProps} overrides={[staleOverride(0n, ADMINISTRATOR)]} />);
      expect(screen.getByText(/An Administrator deny is kept/)).toBeInTheDocument();
      expect(screen.queryByText(/removed when you save/)).not.toBeInTheDocument();
      expect(saveButton()).toBeDisabled();
    });

    it('lists only the bits a save removes beside a kept Administrator deny', () => {
      render(<OverridePanel {...defaultProps} overrides={[staleOverride(STALE, ADMINISTRATOR)]} />);
      const stale = screen.getByText(/no longer apply here/).closest('details') as HTMLElement;
      const listed = within(stale)
        .getAllByRole('listitem')
        .map((li) => li.textContent);
      expect(listed).toEqual(['Unknown permission (bit 40)']);
      expect(within(stale).getByText(/An Administrator deny is kept/)).toBeInTheDocument();
    });

    it('does not mention the kept deny for an ordinary stale bit', () => {
      render(<OverridePanel {...defaultProps} overrides={[staleOverride(STALE, 0n)]} />);
      expect(screen.queryByText(/An Administrator deny is kept/)).not.toBeInTheDocument();
    });

    it('renders no stale section when every bit is in the catalog', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
      expect(screen.queryByText(/no longer apply here/)).not.toBeInTheDocument();
    });

    it('measures stale bits from the saved override, not the draft', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
      dirty();
      expect(screen.queryByText(/no longer apply here/)).not.toBeInTheDocument();
    });

    it('strips a stale bit from a dirty draft too', async () => {
      const onUpsert = vi.fn().mockResolvedValue(WRITE_OK);
      render(
        <OverridePanel
          {...defaultProps}
          onUpsert={onUpsert}
          overrides={[staleOverride(1n | STALE, 2n)]}
        />
      );
      dirty();
      await clickSave();
      expect(onUpsert).toHaveBeenCalledWith(expect.objectContaining({ allow: '9', deny: '2' }));
    });
  });

  describe('discard', () => {
    it('Discard changes puts the saved masks back', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
      dirty();
      expect(grid()).toHaveAttribute('data-allow', '9');
      fireEvent.click(discardChangesButton());
      expect(grid()).toHaveAttribute('data-allow', '1');
      expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
    });

    it('asks before leaving a dirty target, and Keep editing stays', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, mockUserOverride]} />);
      dirty();
      fireEvent.click(railItem('Test User'));
      expect(screen.getByText('Discard unsaved changes for Moderator?')).toBeInTheDocument();
      expect(railItem('Moderator')).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
      expect(screen.queryByText(/Discard unsaved changes/)).not.toBeInTheDocument();
      expect(grid()).toHaveAttribute('data-allow', '9');
    });

    it('Discard drops the edit and switches', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, mockUserOverride]} />);
      dirty();
      fireEvent.click(railItem('Test User'));
      fireEvent.click(screen.getByRole('button', { name: 'Discard and edit Test User' }));
      expect(railItem('Test User')).toHaveAttribute('aria-pressed', 'true');
      expect(grid()).toHaveAttribute('data-allow', '4');
      fireEvent.click(railItem('Moderator'));
      expect(grid()).toHaveAttribute('data-allow', '1');
    });

    it('switches without asking when nothing changed', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, mockUserOverride]} />);
      fireEvent.click(railItem('Test User'));
      expect(screen.queryByText(/Discard unsaved changes/)).not.toBeInTheDocument();
    });

    it('marks the dirty rail entry as unsaved in text a screen reader reads', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
      expect(within(railItem('Moderator')).queryByText('Unsaved')).not.toBeInTheDocument();
      dirty();
      expect(within(railItem('Moderator')).getByText('Unsaved')).toHaveClass('sr-only');
    });
  });

  describe('adding a target (spec D11)', () => {
    it('lists only roles and members without an override', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
      const select = openAdd();
      const groups = Array.from(select.querySelectorAll('optgroup'));
      expect(groups.map((g) => g.label)).toEqual(['Roles', 'Members']);
      expect(Array.from(groups[0].querySelectorAll('option')).map((o) => o.textContent)).toEqual([
        'Admin',
      ]);
      expect(Array.from(groups[1].querySelectorAll('option')).map((o) => o.textContent)).toEqual([
        'Test User',
      ]);
    });

    it('omits an empty group', () => {
      render(
        <OverridePanel
          {...defaultProps}
          members={[]}
          overrides={[mockRoleOverride, { ...mockRoleOverride, id: 'o3', target_id: 'role-2' }]}
        />
      );
      expect(openAdd().querySelectorAll('optgroup')).toHaveLength(0);
    });

    it('focuses the picker when it opens and closes it on Cancel', () => {
      render(<OverridePanel {...defaultProps} />);
      const select = openAdd();
      expect(select).toHaveFocus();
      fireEvent.click(within(rail()).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByLabelText('Add a role or member')).not.toBeInTheDocument();
    });

    it('creates an unsaved draft and selects it', () => {
      render(<OverridePanel {...defaultProps} />);
      addTarget('role:role-2');
      expect(railItem('Admin')).toHaveAttribute('aria-pressed', 'true');
      expect(within(railItem('Admin')).getByText('Unsaved')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Admin' })).toBeInTheDocument();
      expect(grid()).toHaveAttribute('data-allow', '0');
      expect(screen.queryByLabelText('Add a role or member')).not.toBeInTheDocument();
    });

    it('ignores a choice that names no role or member', () => {
      render(<OverridePanel {...defaultProps} />);
      addTarget('');
      expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    });

    it('can add a member', () => {
      render(<OverridePanel {...defaultProps} />);
      addTarget('user:user-1');
      expect(screen.getByRole('heading', { name: 'Test User' })).toBeInTheDocument();
      expect(screen.getByText('Member')).toBeInTheDocument();
    });

    it('keeps Save disabled until the draft has a change', () => {
      render(<OverridePanel {...defaultProps} />);
      addTarget('role:role-1');
      expect(saveButton()).toBeDisabled();
      dirty();
      expect(saveButton()).not.toBeDisabled();
    });

    it('saves the draft with its masks', async () => {
      const onUpsert = vi.fn().mockResolvedValue(WRITE_OK);
      render(<OverridePanel {...defaultProps} onUpsert={onUpsert} />);
      addTarget('role:role-1');
      dirty();
      await clickSave();
      expect(onUpsert).toHaveBeenCalledWith({
        target_type: 'role',
        target_id: 'role-1',
        allow: '8',
        deny: '0',
      });
    });

    it('keeps the draft and its bits when the save is refused, with the alert', async () => {
      const onUpsert = vi.fn().mockResolvedValue(WRITE_REFUSED);
      render(<OverridePanel {...defaultProps} onUpsert={onUpsert} />);
      addTarget('role:role-1');
      dirty();
      await clickSave();
      expect(screen.getByRole('alert')).toHaveTextContent(SAVE_RETRY);
      expect(grid()).toHaveAttribute('data-allow', '8');
      expect(railItem('Moderator')).toBeInTheDocument();
    });

    it('Discard changes removes an unsaved draft and its rail entry', () => {
      render(<OverridePanel {...defaultProps} />);
      addTarget('role:role-1');
      fireEvent.click(discardChangesButton());
      expect(within(rail()).queryByRole('button', { name: /^Moderator/ })).not.toBeInTheDocument();
      expect(screen.queryByTestId('permission-grid')).not.toBeInTheDocument();
    });

    it('drops an untouched draft when another target is selected', () => {
      render(<OverridePanel {...defaultProps} overrides={[mockUserOverride]} />);
      addTarget('role:role-2');
      fireEvent.click(railItem('Test User'));
      expect(within(rail()).queryByRole('button', { name: /^Admin/ })).not.toBeInTheDocument();
    });

    it('does not offer a draft target twice', () => {
      render(<OverridePanel {...defaultProps} />);
      addTarget('role:role-2');
      const options = Array.from(openAdd().querySelectorAll('option')).map((o) => o.textContent);
      expect(options).not.toContain('Admin');
    });

    it('hides the add picker when the panel is disabled', () => {
      render(<OverridePanel {...defaultProps} disabled overrides={[mockRoleOverride]} />);
      expect(screen.queryByText('+ Add role or member')).not.toBeInTheDocument();
    });
  });

  describe('remove', () => {
    it('names the target and calls onDelete with the override id', async () => {
      const onDelete = vi.fn().mockResolvedValue(WRITE_OK);
      render(
        <OverridePanel {...defaultProps} onDelete={onDelete} overrides={[mockRoleOverride]} />
      );
      expect(removeButton()).toHaveTextContent('Remove overrides for Moderator');
      await clickRemove();
      expect(onDelete).toHaveBeenCalledWith('override-1');
    });

    it('clears the selection when the override is deleted', async () => {
      const onDelete = vi.fn().mockResolvedValue(WRITE_OK);
      const { rerender } = render(
        <OverridePanel {...defaultProps} onDelete={onDelete} overrides={[mockRoleOverride]} />
      );
      await clickRemove();
      rerender(<OverridePanel {...defaultProps} onDelete={onDelete} overrides={[]} />);
      expect(screen.queryByTestId('permission-grid')).not.toBeInTheDocument();
      expect(screen.getByText(/No overrides yet/)).toBeInTheDocument();
    });

    it('offers no Remove for an unsaved draft', () => {
      render(<OverridePanel {...defaultProps} />);
      addTarget('role:role-1');
      expect(
        screen.queryByRole('button', { name: /^Remove overrides for / })
      ).not.toBeInTheDocument();
    });

    it('shows the delete refusal in the footer and keeps the target selected', async () => {
      const onDelete = vi.fn().mockResolvedValue(WRITE_REFUSED);
      render(
        <OverridePanel {...defaultProps} onDelete={onDelete} overrides={[mockRoleOverride]} />
      );
      await clickRemove();
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(DELETE_RETRY);
      expect(alert.closest('.override-pane-footer')).not.toBeNull();
      expect(railItem('Moderator')).toHaveAttribute('aria-pressed', 'true');
    });
  });

  describe('typed refusals', () => {
    const refused = (status: number, body: unknown) => ({
      ok: false as const,
      kind: 'refused' as const,
      status,
      body,
    });

    it.each([
      [
        'an escalation 403',
        refused(403, { error: 'Cannot grant permissions you do not have' }),
        "You can't grant a permission you don't have.",
      ],
      [
        'a delegated 403',
        refused(403, { error: 'Insufficient permissions' }),
        "You don't have permission to change this override.",
      ],
      [
        'a synced 409',
        refused(409, { permissions_synced: true }),
        "This channel follows its category's permissions. A server manager must turn off sync before it can be changed here.",
      ],
      [
        'an invalid-bits 400',
        refused(400, { invalid_override_bits: true, invalid_bits: String(1n << 30n) }),
        "These permissions can't be set here: Manage Permissions. Remove them, then save again.",
      ],
    ])('shows the copy for %s', async (_label, outcome, message) => {
      render(
        <OverridePanel
          {...defaultProps}
          onUpsert={vi.fn().mockResolvedValue(outcome)}
          overrides={[mockRoleOverride]}
        />
      );
      dirty();
      await clickSave();
      expect(screen.getByRole('alert')).toHaveTextContent(message);
    });

    it('hands the named bits to the grid, then clears them on the next edit', async () => {
      render(
        <OverridePanel
          {...defaultProps}
          onUpsert={vi
            .fn()
            .mockResolvedValue(
              refused(400, { invalid_override_bits: true, invalid_bits: String(1n << 30n) })
            )}
          overrides={[mockRoleOverride]}
        />
      );
      dirty();
      await clickSave();
      expect(grid()).toHaveAttribute('data-invalid', (1n << 30n).toString());
      fireEvent.click(screen.getByTestId('set-deny'));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(grid()).not.toHaveAttribute('data-invalid');
    });

    it('shows the synced copy for a refused delete', async () => {
      render(
        <OverridePanel
          {...defaultProps}
          onDelete={vi.fn().mockResolvedValue(refused(409, { permissions_synced: true }))}
          overrides={[mockRoleOverride]}
        />
      );
      await clickRemove();
      expect(screen.getByRole('alert')).toHaveTextContent(/follows its category's permissions/);
    });
  });

  describe('disabled', () => {
    it('shows the rail and the grid read-only, with no footer', () => {
      render(<OverridePanel {...defaultProps} disabled overrides={[mockRoleOverride]} />);
      expect(railItem('Moderator')).toBeInTheDocument();
      expect(grid()).toHaveAttribute('data-disabled', 'true');
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /^Remove overrides for / })
      ).not.toBeInTheDocument();
    });
  });
});

/**
 * V1-V5 (#3406 regression): the editor surfaces a `role="alert"` for a
 * rejected or refused write and keeps the editor open with the in-progress
 * edits intact rather than discarding them on any settled promise.
 */
describe('OverridePanel — V1-V5 regression (#3406)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('V1: a rejected save keeps the editor open with the alert; a retry that succeeds closes it', async () => {
    const onUpsert = vi.fn().mockResolvedValueOnce(WRITE_REFUSED).mockResolvedValueOnce(WRITE_OK);
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />);
    dirty();

    await clickSave();

    expect(screen.getByRole('alert')).toHaveTextContent(SAVE_RETRY);
    // The edit is still on the grid, not reset by the failed save.
    expect(grid()).toHaveAttribute('data-allow', '9');

    await clickSave();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });

  // A caller that rejects instead of settling is a refusal too: the edit closes
  // only on a confirmed write (D4). Kills dropping `.catch`.
  it('a save whose promise rejects keeps the edit with the alert', async () => {
    const onUpsert = vi.fn().mockRejectedValue(new Error('network'));
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />);
    dirty();
    await clickSave();
    expect(screen.getByRole('alert')).toHaveTextContent(SAVE_RETRY);
    expect(grid()).toHaveAttribute('data-allow', '9');
  });

  it('an add whose promise rejects keeps the draft with the alert', async () => {
    const onUpsert = vi.fn().mockRejectedValue(new Error('network'));
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} />);
    addTarget('role:role-1');
    dirty();
    await clickSave();
    expect(railItem('Moderator')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(SAVE_RETRY);
  });

  it('a delete whose promise rejects keeps the row with the alert', async () => {
    const onDelete = vi.fn().mockRejectedValue(new Error('network'));
    render(<OverridePanel {...defaultProps} onDelete={onDelete} overrides={[mockRoleOverride]} />);
    await clickRemove();
    expect(removeButton()).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(DELETE_RETRY);
  });

  it('V2: a refused first save of an added target keeps it and its bits; a retry that succeeds clears the alert', async () => {
    const onUpsert = vi.fn().mockResolvedValueOnce(WRITE_REFUSED).mockResolvedValueOnce(WRITE_OK);
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} />);
    addTarget('role:role-1');
    dirty();
    await clickSave();
    expect(screen.getByRole('alert')).toHaveTextContent(SAVE_RETRY);
    expect(grid()).toHaveAttribute('data-allow', '8');

    await clickSave();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('V3: a rejected delete keeps the row and the open editor and shows the delete alert', async () => {
    const onDelete = vi.fn().mockResolvedValue(WRITE_REFUSED);
    render(<OverridePanel {...defaultProps} onDelete={onDelete} overrides={[mockRoleOverride]} />);
    await clickRemove();
    expect(grid()).toBeInTheDocument();
    expect(railItem('Moderator')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(DELETE_RETRY);
  });

  it('V4a: Discard changes clears a stale save alert', async () => {
    const onUpsert = vi.fn().mockResolvedValue(WRITE_REFUSED);
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />);
    dirty();
    await clickSave();
    expect(screen.getByRole('alert')).toBeInTheDocument();

    fireEvent.click(discardChangesButton());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('V4d: selecting another target clears a stale delete alert', async () => {
    const onDelete = vi.fn().mockResolvedValue(WRITE_REFUSED);
    render(
      <OverridePanel
        {...defaultProps}
        onDelete={onDelete}
        overrides={[mockRoleOverride, mockUserOverride]}
      />
    );
    await clickRemove();
    expect(screen.getByRole('alert')).toHaveTextContent(DELETE_RETRY);

    fireEvent.click(railItem('Test User'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('V4e: adding a target clears a stale alert', async () => {
    const onUpsert = vi.fn().mockResolvedValue(WRITE_REFUSED);
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }).closest('button')!);
    dirty();
    await clickSave();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(discardChangesButton());
    addTarget('role:role-2');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('V4b: a grid edit clears a stale save alert without closing the editor', async () => {
    const onUpsert = vi.fn().mockResolvedValue(WRITE_REFUSED);
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />);
    dirty();
    await clickSave();
    expect(screen.getByRole('alert')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('set-deny'));

    expect(grid()).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('V4c: retrying a failed save clears the stale alert immediately, before the retry resolves', async () => {
    let resolveRetry: (v: typeof WRITE_OK) => void = () => {};
    const onUpsert = vi
      .fn()
      .mockResolvedValueOnce(WRITE_REFUSED)
      .mockImplementationOnce(
        () =>
          new Promise<typeof WRITE_OK>((resolve) => {
            resolveRetry = resolve;
          })
      );
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />);
    dirty();
    await clickSave();
    expect(screen.getByRole('alert')).toBeInTheDocument();

    act(() => {
      fireEvent.click(saveButton());
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => {
      resolveRetry(WRITE_OK);
    });
  });

  it('V5: disabled renders no Remove button', () => {
    render(<OverridePanel {...defaultProps} disabled overrides={[mockRoleOverride]} />);
    expect(
      screen.queryByRole('button', { name: /^Remove overrides for / })
    ).not.toBeInTheDocument();
  });

  // Stale-write race (#3406 finding 1): a Save the user abandoned must not act
  // on the editor they open next. The next target cannot be opened until the
  // abandoned Save settles, because it may still commit.
  it('an abandoned Save success leaves the next target open with no alert', async () => {
    const save = deferred<typeof WRITE_OK>();
    const onUpsert = vi.fn().mockReturnValue(save.promise);
    render(
      <OverridePanel
        {...defaultProps}
        onUpsert={onUpsert}
        overrides={[mockRoleOverride, mockUserOverride]}
      />
    );

    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });
    fireEvent.click(discardChangesButton());
    expect(railItem('Test User')).toBeDisabled();

    await act(async () => {
      save.resolve(WRITE_OK);
    });

    fireEvent.click(railItem('Test User'));
    expect(railItem('Test User')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // An abandoned Save's refusal is the user's own abandonment, not a failure to
  // report: no alert, and none on the target opened next.
  it('an abandoned Save failure shows no alert, before or after the next target opens', async () => {
    const save = deferred<typeof WRITE_REFUSED>();
    const onUpsert = vi.fn().mockReturnValue(save.promise);
    render(
      <OverridePanel
        {...defaultProps}
        onUpsert={onUpsert}
        overrides={[mockRoleOverride, mockUserOverride]}
      />
    );

    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });
    fireEvent.click(discardChangesButton());

    await act(async () => {
      save.resolve(WRITE_REFUSED);
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.click(railItem('Test User'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // Deletes on different rows may overlap, so one row's delete must not
  // supersede another row's failure. A delete locks the rail, so the second
  // delete runs through a second panel render of the other target.
  it("a delete failure still shows after the delete's lock is released", async () => {
    const first = deferred<typeof WRITE_REFUSED>();
    const onDelete = vi.fn().mockImplementationOnce(() => first.promise);
    render(
      <OverridePanel
        {...defaultProps}
        onDelete={onDelete}
        overrides={[mockRoleOverride, mockUserOverride]}
      />
    );
    act(() => {
      fireEvent.click(removeButton());
    });
    await act(async () => {
      first.resolve(WRITE_REFUSED);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(DELETE_RETRY);
  });

  it('disables the triggering button while its write is pending, then re-enables it', async () => {
    const save = deferred<typeof WRITE_REFUSED>();
    const del = deferred<typeof WRITE_REFUSED>();
    const onUpsert = vi.fn().mockImplementationOnce(() => save.promise);
    const onDelete = vi.fn().mockReturnValue(del.promise);
    render(
      <OverridePanel
        {...defaultProps}
        onUpsert={onUpsert}
        onDelete={onDelete}
        overrides={[mockRoleOverride]}
      />
    );

    dirty();
    const button = saveButton();
    act(() => {
      fireEvent.click(button);
    });
    expect(button).toBeDisabled();
    await act(async () => {
      save.resolve(WRITE_REFUSED);
    });
    expect(button).not.toBeDisabled();

    fireEvent.click(discardChangesButton());

    const remove = removeButton();
    act(() => {
      fireEvent.click(remove);
    });
    expect(remove).toBeDisabled();
    await act(async () => {
      del.resolve(WRITE_REFUSED);
    });
    expect(remove).not.toBeDisabled();
  });
});

// Codex's third round on #3406: the editor stays interactive while a write is in
// flight. It now takes one write at a time: the surfaces that write would read
// are read-only until it settles, and Discard stays live so a hung request
// cannot trap the user.
describe('OverridePanel — one write at a time (#3406)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps the edit grid read-only while its save is in flight, so no edit can be lost', async () => {
    const save = deferred<typeof WRITE_REFUSED>();
    const onUpsert = vi.fn().mockReturnValue(save.promise);
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />);

    expect(grid()).toHaveAttribute('data-disabled', 'false');
    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });

    expect(grid()).toHaveAttribute('data-disabled', 'true');

    await act(async () => {
      save.resolve(WRITE_REFUSED);
    });

    // A refusal hands the grid back, with the draft the user was saving.
    expect(grid()).toHaveAttribute('data-disabled', 'false');
    expect(grid()).toHaveAttribute('data-allow', '9');
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('keeps the rail and the add picker locked while a save is in flight', async () => {
    const save = deferred<typeof WRITE_REFUSED>();
    const onUpsert = vi.fn().mockReturnValue(save.promise);
    render(
      <OverridePanel
        {...defaultProps}
        onUpsert={onUpsert}
        overrides={[mockRoleOverride, mockUserOverride]}
      />
    );
    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });

    expect(railItem('Test User')).toBeDisabled();
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).toBeDisabled();

    await act(async () => {
      save.resolve(WRITE_REFUSED);
    });

    expect(railItem('Test User')).not.toBeDisabled();
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).not.toBeDisabled();
  });

  // Discard closes the edit but cannot recall its PUT, so no second save can
  // start until the abandoned one settles. The next save then holds its own lock.
  it('starts no newer save until an abandoned save settles, then locks the newer one', async () => {
    const first = deferred<typeof WRITE_OK>();
    const second = deferred<typeof WRITE_OK>();
    const onUpsert = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />);

    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });
    fireEvent.click(discardChangesButton());
    dirty();
    expect(saveButton()).toBeDisabled();
    expect(grid()).toHaveAttribute('data-disabled', 'true');
    expect(onUpsert).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve(WRITE_OK);
    });

    expect(grid()).toHaveAttribute('data-disabled', 'false');
    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });
    expect(onUpsert).toHaveBeenCalledTimes(2);
    expect(saveButton()).toBeDisabled();
    expect(grid()).toHaveAttribute('data-disabled', 'true');
  });
});

// Codex's fourth round on #3406: a Delete could race a pending Save, and a Save
// could race a pending Delete. Any two writes that can touch the same override
// now exclude each other.
describe('OverridePanel — writes exclude each other (#3406)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps Remove disabled while a save is in flight', async () => {
    const save = deferred<typeof WRITE_REFUSED>();
    const onUpsert = vi.fn().mockReturnValue(save.promise);
    render(<OverridePanel {...defaultProps} onUpsert={onUpsert} overrides={[mockRoleOverride]} />);

    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });
    expect(removeButton()).toBeDisabled();

    await act(async () => {
      save.resolve(WRITE_REFUSED);
    });
    expect(removeButton()).not.toBeDisabled();
  });

  it('keeps Save and the rail closed while a delete is in flight', async () => {
    const del = deferred<typeof WRITE_REFUSED>();
    const onDelete = vi.fn().mockReturnValue(del.promise);
    render(
      <OverridePanel
        {...defaultProps}
        onDelete={onDelete}
        overrides={[mockRoleOverride, mockUserOverride]}
      />
    );

    dirty();
    act(() => {
      fireEvent.click(removeButton());
    });

    expect(saveButton()).toBeDisabled();
    for (const item of railItems()) expect(item).toBeDisabled();

    await act(async () => {
      del.resolve(WRITE_REFUSED);
    });
    expect(saveButton()).not.toBeDisabled();
  });

  it('keeps the add picker disabled while a delete is in flight', async () => {
    const del = deferred<typeof WRITE_OK>();
    const onDelete = vi.fn().mockReturnValue(del.promise);
    render(<OverridePanel {...defaultProps} onDelete={onDelete} overrides={[mockRoleOverride]} />);

    act(() => {
      fireEvent.click(removeButton());
    });
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).toBeDisabled();

    await act(async () => {
      del.resolve(WRITE_OK);
    });
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).not.toBeDisabled();
  });
});

describe('OverridePanel — parent write coordination (#3406)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('tells the parent when a save starts and when it settles', async () => {
    const save = deferred<typeof WRITE_REFUSED>();
    const onWritePendingChange = vi.fn();
    render(
      <OverridePanel
        {...defaultProps}
        onUpsert={vi.fn().mockReturnValue(save.promise)}
        onWritePendingChange={onWritePendingChange}
        overrides={[mockRoleOverride]}
      />
    );
    expect(onWritePendingChange).toHaveBeenLastCalledWith(false);

    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });
    expect(onWritePendingChange).toHaveBeenLastCalledWith(true);

    await act(async () => {
      save.resolve(WRITE_REFUSED);
    });
    expect(onWritePendingChange).toHaveBeenLastCalledWith(false);
  });

  it('tells the parent while a delete is in flight', async () => {
    const del = deferred<typeof WRITE_OK>();
    const onWritePendingChange = vi.fn();
    render(
      <OverridePanel
        {...defaultProps}
        onDelete={vi.fn().mockReturnValue(del.promise)}
        onWritePendingChange={onWritePendingChange}
        overrides={[mockRoleOverride]}
      />
    );

    act(() => {
      fireEvent.click(removeButton());
    });
    expect(onWritePendingChange).toHaveBeenLastCalledWith(true);

    await act(async () => {
      del.resolve(WRITE_OK);
    });
    expect(onWritePendingChange).toHaveBeenLastCalledWith(false);
  });

  it('accepts no write while locked, and every write once unlocked', () => {
    const { rerender } = render(
      <OverridePanel {...defaultProps} locked overrides={[mockRoleOverride]} />
    );
    dirty();

    expect(removeButton()).toBeDisabled();
    expect(saveButton()).toBeDisabled();
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).toBeDisabled();
    expect(railItem('Moderator')).toBeDisabled();

    rerender(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
    expect(removeButton()).not.toBeDisabled();
    expect(saveButton()).not.toBeDisabled();
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).not.toBeDisabled();
    expect(railItem('Moderator')).not.toBeDisabled();
  });
});

// Codex's fifth round on #3406: Discard released the write lock while its Save
// was still in flight, and a Save whose row vanished from the `overrides` prop
// left the failure rendered nowhere.
describe('OverridePanel — #3406 Codex round 5', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderWithAbandonedSave() {
    const save = deferred<typeof WRITE_OK>();
    const onUpsert = vi.fn().mockReturnValue(save.promise);
    const onWritePendingChange = vi.fn();
    render(
      <OverridePanel
        {...defaultProps}
        onUpsert={onUpsert}
        onWritePendingChange={onWritePendingChange}
        overrides={[mockRoleOverride, mockUserOverride]}
      />
    );
    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });
    expect(onUpsert, 'harness: the save reached onUpsert').toHaveBeenCalledTimes(1);
    return { save, onWritePendingChange };
  }

  it('R1: Discard keeps Remove disabled until the save settles', async () => {
    const { save } = renderWithAbandonedSave();
    expect(removeButton(), 'control: Remove disabled while Save pending').toBeDisabled();

    fireEvent.click(discardChangesButton());
    expect(removeButton(), 'Remove disabled after Discard, save still pending').toBeDisabled();

    await act(async () => {
      save.resolve(WRITE_OK);
    });
    expect(removeButton(), 'Remove re-enabled once the save settled').not.toBeDisabled();
  });

  it('R1: Discard keeps every rail entry disabled until the save settles', async () => {
    const { save } = renderWithAbandonedSave();
    for (const item of railItems().filter((b) =>
      /^(Moderator|Test User)/.test(b.textContent ?? '')
    )) {
      expect(item, 'control: rail disabled while Save pending').toBeDisabled();
    }

    fireEvent.click(discardChangesButton());
    expect(railItem('Moderator')).toBeDisabled();
    expect(railItem('Test User')).toBeDisabled();

    await act(async () => {
      save.resolve(WRITE_OK);
    });
    expect(railItem('Moderator')).not.toBeDisabled();
    expect(railItem('Test User')).not.toBeDisabled();
  });

  it('R1: Discard keeps the add picker disabled until the save settles', async () => {
    const { save } = renderWithAbandonedSave();
    fireEvent.click(discardChangesButton());
    const add = within(rail()).getByRole('button', { name: '+ Add role or member' });
    expect(add).toBeDisabled();

    await act(async () => {
      save.resolve(WRITE_OK);
    });
    expect(add).not.toBeDisabled();
  });

  it('R1: Discard keeps onWritePendingChange true until the save settles', async () => {
    const { save, onWritePendingChange } = renderWithAbandonedSave();
    expect(onWritePendingChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(discardChangesButton());
    expect(onWritePendingChange.mock.calls.at(-1)).toEqual([true]);

    await act(async () => {
      save.resolve(WRITE_OK);
    });
    expect(onWritePendingChange.mock.calls.at(-1)).toEqual([false]);
  });

  function renderWithSavedRowRemoved() {
    const save = deferred<typeof WRITE_REFUSED>();
    const onUpsert = vi.fn().mockReturnValue(save.promise);
    const props = { ...defaultProps, onUpsert };
    const { rerender } = render(<OverridePanel {...props} overrides={[mockRoleOverride]} />);
    dirty();
    act(() => {
      fireEvent.click(saveButton());
    });
    expect(onUpsert, 'harness: the save reached onUpsert').toHaveBeenCalledTimes(1);

    rerender(<OverridePanel {...props} overrides={[mockUserOverride]} />);
    return { save };
  }

  it('R2a: a pending Save locks the add picker and the grid after its row leaves the overrides prop', () => {
    renderWithSavedRowRemoved();
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).toBeDisabled();
    expect(grid()).toHaveAttribute('data-disabled', 'true');
  });

  it('R2a: the target being saved stays in the rail, so the edit is not lost', () => {
    renderWithSavedRowRemoved();
    expect(railItem('Moderator')).toBeInTheDocument();
  });

  it('R2b: a Save refused after its row left the overrides prop still shows the save alert', async () => {
    const { save } = renderWithSavedRowRemoved();
    await act(async () => {
      save.resolve(WRITE_REFUSED);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(SAVE_RETRY);
    expect(grid()).toHaveAttribute('data-allow', '9');
  });
});

// Inherited writes (#3406 round 6): a modal closed mid-write unmounts the panel
// while the request can still commit. The reopened panel starts locked.
describe('OverridePanel — writes inherited from a closed modal (#3406)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts locked while an inherited write is in flight, and says so to the parent', () => {
    const onWritePendingChange = vi.fn();
    render(
      <OverridePanel
        {...defaultProps}
        writesInFlight={[7]}
        onWritePendingChange={onWritePendingChange}
        overrides={[mockRoleOverride, mockUserOverride]}
      />
    );
    expect(onWritePendingChange).toHaveBeenLastCalledWith(true);
    expect(railItem('Moderator')).toBeDisabled();
    expect(removeButton()).toBeDisabled();
    expect(grid()).toHaveAttribute('data-disabled', 'true');
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).toBeDisabled();
  });

  it('releases the lock when the inherited write settles', () => {
    const { rerender } = render(
      <OverridePanel {...defaultProps} writesInFlight={[7]} overrides={[mockRoleOverride]} />
    );
    rerender(
      <OverridePanel {...defaultProps} writesInFlight={[]} overrides={[mockRoleOverride]} />
    );
    expect(removeButton()).not.toBeDisabled();
    expect(grid()).toHaveAttribute('data-disabled', 'false');
  });

  it('does not inherit a write that started after this panel mounted', () => {
    const { rerender } = render(
      <OverridePanel {...defaultProps} writesInFlight={[]} overrides={[mockRoleOverride]} />
    );
    rerender(
      <OverridePanel {...defaultProps} writesInFlight={[9]} overrides={[mockRoleOverride]} />
    );
    expect(removeButton()).not.toBeDisabled();
  });
});

// Codex's seventh round on #3406: the legacy numeric Administrator decode is
// sound only for effective permissions. An override mask is a literal set of
// bits, and a number above 2^53 cannot be trusted to be exact, so a mask such as
// 2^62 + 1024 must not load into the editor, or be counted, as the
// Administrator bit alone.
describe('OverridePanel — a numeric override mask above 2^53 is never read as Administrator (#3406)', () => {
  const legacyMask = 4611686018427388928; // 2^62 + 1024, exactly representable
  const legacyOverride = {
    ...mockRoleOverride,
    allow: legacyMask as unknown as string,
    deny: legacyMask as unknown as string,
  };

  it('does not load the mask into the editor as the Administrator bit', () => {
    render(<OverridePanel {...defaultProps} overrides={[legacyOverride]} />);
    expect(screen.queryByTestId('permission-grid')).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('does not count the mask as one allowed and one denied bit', () => {
    render(<OverridePanel {...defaultProps} overrides={[legacyOverride]} />);
    expect(screen.queryByText('1 allowed, 1 denied')).not.toBeInTheDocument();
  });

  it('still decodes a safe numeric mask exactly', () => {
    const safe = {
      ...mockRoleOverride,
      allow: 1024 as unknown as string,
      deny: 3 as unknown as string,
    };
    render(<OverridePanel {...defaultProps} overrides={[safe]} />);
    expect(screen.getByText('1 allowed, 2 denied')).toBeInTheDocument();
    expect(grid()).toHaveAttribute('data-allow', '1024');
    expect(grid()).toHaveAttribute('data-deny', '3');
  });
});

// Codex's seventh round on #3406, second half: a mask the desktop cannot read
// exactly must not be editable at all: the grid gives way to a notice, Save
// stays disabled, and Remove, which needs no bits, stays available.
describe('OverridePanel — an override whose mask cannot be read exactly is not editable (#3406)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const unreadable = {
    ...mockRoleOverride,
    allow: '1024',
    deny: 4611686018427388928 as unknown as string, // 2^62 + 1024 from a pre-#3406 server
  };

  it('shows a notice instead of the grid and keeps Save disabled', () => {
    render(<OverridePanel {...defaultProps} overrides={[unreadable]} />);

    expect(screen.queryByTestId('permission-grid')).not.toBeInTheDocument();
    expect(screen.getByText(/can't be shown exactly/i)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    expect(defaultProps.onUpsert).not.toHaveBeenCalled();
  });

  it('treats an unreadable allow mask the same way', () => {
    const unreadableAllow = { ...unreadable, allow: unreadable.deny, deny: '2' };
    render(<OverridePanel {...defaultProps} overrides={[unreadableAllow]} />);
    expect(screen.queryByTestId('permission-grid')).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('still lets the override be removed', () => {
    render(<OverridePanel {...defaultProps} overrides={[unreadable]} />);
    expect(removeButton()).not.toBeDisabled();
    fireEvent.click(removeButton());
    expect(defaultProps.onDelete).toHaveBeenCalledWith('override-1');
  });

  it('marks the rail entry instead of counting only the bits it could read', () => {
    render(<OverridePanel {...defaultProps} overrides={[unreadable]} />);
    expect(screen.queryByText(/1 allowed/)).not.toBeInTheDocument();
    expect(within(rail()).getByText("Can't be shown")).toBeInTheDocument();
  });

  it('does not show a stale section for an unreadable override', () => {
    render(<OverridePanel {...defaultProps} overrides={[unreadable]} />);
    expect(screen.queryByText(/no longer apply here/)).not.toBeInTheDocument();
  });

  // Codex's eighth round: a modal opens on cached overrides and refreshes them.
  // Selected while unreadable, the draft held 0n for the unknown deny; when the
  // refresh delivered the same override exactly, Save came back with that 0n
  // draft, and saving erased the deny the override held.
  it('reloads the draft when a refresh makes the selected override readable', () => {
    const view = render(<OverridePanel {...defaultProps} overrides={[unreadable]} />);
    expect(saveButton()).toBeDisabled();

    const refreshed = { ...unreadable, allow: '1024', deny: '2' };
    view.rerender(<OverridePanel {...defaultProps} overrides={[refreshed]} />);

    expect(grid()).toHaveAttribute('data-allow', '1024');
    expect(grid()).toHaveAttribute('data-deny', '2');
  });

  // The other direction: a draft from a readable override is the moderator's
  // work, so a refresh of that override must not reload it.
  it("keeps a readable override's edits across a refresh", () => {
    const readable = { ...mockRoleOverride, allow: '4', deny: '0' };
    const view = render(<OverridePanel {...defaultProps} overrides={[readable]} />);
    dirty();
    expect(grid()).toHaveAttribute('data-allow', '12');

    const refreshed = { ...readable, deny: '32', updated_at: '2025-01-02T00:00:00Z' };
    view.rerender(<OverridePanel {...defaultProps} overrides={[refreshed]} />);

    expect(grid()).toHaveAttribute('data-allow', '12');
    expect(grid()).toHaveAttribute('data-deny', '0');
  });

  it('keeps an exactly readable override editable', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
    expect(grid()).toBeInTheDocument();
    expect(screen.queryByText(/can't be shown exactly/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Can't be shown")).not.toBeInTheDocument();
    expect(screen.getByText('1 allowed, 1 denied')).toBeInTheDocument();
  });
});

// Rank ceiling (spec D12): a delegated manager cannot edit a role ranked at or
// above their own.
describe('OverridePanel — rank ceiling (#326 D12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const roles = [
    { ...mockRole, id: 'role-top', name: 'Owner', position: 9 },
    { ...mockRole, id: 'role-ceiling', name: 'Lead', position: 5 },
    { ...mockRole, id: 'role-low', name: 'Helper', position: 2 },
  ];
  const overrideFor = (id: string, targetId: string): ChannelOverride => ({
    ...mockRoleOverride,
    id,
    target_id: targetId,
  });
  const overrides = [
    overrideFor('o-top', 'role-top'),
    overrideFor('o-ceiling', 'role-ceiling'),
    overrideFor('o-low', 'role-low'),
  ];

  it('locks a role at or above the ceiling, with text for a screen reader', () => {
    render(<OverridePanel {...defaultProps} roles={roles} overrides={overrides} rankCeiling={5} />);
    expect(within(railItem('Owner')).getByText('Ranked above you')).toHaveClass('sr-only');
    expect(within(railItem('Lead')).getByText('Ranked above you')).toBeInTheDocument();
    expect(within(railItem('Helper')).queryByText('Ranked above you')).not.toBeInTheDocument();
  });

  it('renders the "Above your rank" label once, before the first role, and an empty divider after the last locked role', () => {
    const { container } = render(
      <OverridePanel {...defaultProps} roles={roles} overrides={overrides} rankCeiling={5} />
    );
    const labels = container.querySelectorAll('li.override-rail-ceiling-label');
    expect(labels).toHaveLength(1);
    expect(labels[0]).toHaveTextContent('Above your rank');
    expect(labels[0]).toHaveAttribute('aria-hidden', 'true');
    const list = labels[0].parentElement as HTMLElement;
    expect(list.firstElementChild).toBe(labels[0]);

    const dividers = container.querySelectorAll('li.override-rail-ceiling');
    expect(dividers).toHaveLength(1);
    expect(dividers[0]).toBeEmptyDOMElement();
    expect(dividers[0]).toHaveAttribute('aria-hidden', 'true');
    // Locked Owner and Lead come before the divider, Helper after it.
    const items = Array.from(list.children).map((li) => li.textContent);
    const divider = Array.from(list.children).indexOf(dividers[0]);
    expect(items.slice(0, divider).join(' ')).toMatch(/Owner.*Lead/);
    expect(items.slice(divider + 1).join(' ')).toMatch(/Helper/);
  });

  it('draws no divider when every role is locked, but still labels them', () => {
    const { container } = render(
      <OverridePanel {...defaultProps} roles={roles} overrides={overrides} rankCeiling={0} />
    );
    expect(container.querySelectorAll('li.override-rail-ceiling-label')).toHaveLength(1);
    expect(container.querySelectorAll('li.override-rail-ceiling')).toHaveLength(0);
  });

  it('draws neither label nor divider without a ceiling or when no role is locked', () => {
    const { container, rerender } = render(
      <OverridePanel {...defaultProps} roles={roles} overrides={overrides} />
    );
    expect(container.querySelectorAll('li.override-rail-ceiling-label')).toHaveLength(0);
    expect(container.querySelectorAll('li.override-rail-ceiling')).toHaveLength(0);
    rerender(
      <OverridePanel {...defaultProps} roles={roles} overrides={overrides} rankCeiling={99} />
    );
    expect(container.querySelectorAll('li.override-rail-ceiling-label')).toHaveLength(0);
  });

  it('opens on the first target that is not locked, not on the highest role', () => {
    render(<OverridePanel {...defaultProps} roles={roles} overrides={overrides} rankCeiling={5} />);
    expect(railItem('Helper')).toHaveAttribute('aria-pressed', 'true');
    expect(railItem('Owner')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('heading', { name: 'Helper' })).toBeInTheDocument();
  });

  it('falls back to the first target when every target is locked', () => {
    render(<OverridePanel {...defaultProps} roles={roles} overrides={overrides} rankCeiling={0} />);
    expect(railItem('Owner')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/ranked at or above yours/)).toBeInTheDocument();
  });

  it('opens on a member when every role is locked', () => {
    render(
      <OverridePanel
        {...defaultProps}
        roles={roles}
        overrides={[...overrides, mockUserOverride]}
        rankCeiling={0}
      />
    );
    expect(railItem('Test User')).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows a locked role read-only with the locked note and no footer', () => {
    render(<OverridePanel {...defaultProps} roles={roles} overrides={overrides} rankCeiling={5} />);
    fireEvent.click(railItem('Lead'));
    expect(screen.getByText(/ranked at or above yours/)).toBeInTheDocument();
    expect(grid()).toHaveAttribute('data-disabled', 'true');
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Remove overrides for / })
    ).not.toBeInTheDocument();
  });

  it('lets an unlocked role below the ceiling be edited', () => {
    render(<OverridePanel {...defaultProps} roles={roles} overrides={overrides} rankCeiling={5} />);
    expect(grid()).toHaveAttribute('data-disabled', 'false');
    dirty();
    expect(saveButton()).not.toBeDisabled();
  });

  it('leaves members unlocked', () => {
    render(
      <OverridePanel
        {...defaultProps}
        roles={roles}
        overrides={[...overrides, mockUserOverride]}
        rankCeiling={0}
      />
    );
    fireEvent.click(railItem('Test User'));
    expect(grid()).toHaveAttribute('data-disabled', 'false');
  });

  it('leaves the Add picker without a role at or above the ceiling', () => {
    render(<OverridePanel {...defaultProps} roles={roles} overrides={[]} rankCeiling={5} />);
    const roleOptions = Array.from(
      openAdd().querySelector('optgroup[label="Roles"]')!.querySelectorAll('option')
    ).map((o) => o.textContent);
    expect(roleOptions).toEqual(['Helper']);
  });

  it('lists every role in the Add picker when there is no ceiling', () => {
    render(<OverridePanel {...defaultProps} roles={roles} overrides={[]} />);
    const roleOptions = Array.from(
      openAdd().querySelector('optgroup[label="Roles"]')!.querySelectorAll('option')
    ).map((o) => o.textContent);
    expect(roleOptions).toEqual(['Owner', 'Lead', 'Helper']);
  });
});

// Below 720px the rail gives way to a switcher (spec section 6).
describe('OverridePanel — narrow switcher (#326)', () => {
  const originalMatchMedia = globalThis.matchMedia;
  let listeners: Array<() => void>;
  let narrow: boolean;

  beforeEach(() => {
    vi.clearAllMocks();
    narrow = true;
    listeners = [];
    globalThis.matchMedia = ((query: string) => ({
      get matches() {
        return narrow && query === '(max-width: 720px)';
      },
      media: query,
      addEventListener: (_: string, cb: () => void) => listeners.push(cb),
      removeEventListener: (_: string, cb: () => void) => {
        listeners = listeners.filter((l) => l !== cb);
      },
    })) as unknown as typeof globalThis.matchMedia;
  });

  afterEach(() => {
    globalThis.matchMedia = originalMatchMedia;
  });

  it('replaces the rail with a labelled select of the targets', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, mockUserOverride]} />);
    expect(
      screen.queryByRole('navigation', { name: 'Who this applies to' })
    ).not.toBeInTheDocument();
    const select = screen.getByLabelText('Editing permissions for') as HTMLSelectElement;
    expect(select.value).toBe('role:role-1');
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'Moderator',
      'Test User',
    ]);
  });

  it('switches target through the select', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, mockUserOverride]} />);
    fireEvent.change(screen.getByLabelText('Editing permissions for'), {
      target: { value: 'user:user-1' },
    });
    expect(grid()).toHaveAttribute('data-allow', '4');
  });

  it('asks before leaving a dirty target', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, mockUserOverride]} />);
    dirty();
    fireEvent.change(screen.getByLabelText('Editing permissions for'), {
      target: { value: 'user:user-1' },
    });
    expect(screen.getByText('Discard unsaved changes for Moderator?')).toBeInTheDocument();
  });

  it('marks unsaved drafts and ranked-above-you roles in the option text', () => {
    render(
      <OverridePanel
        {...defaultProps}
        roles={[mockRole, mockRole2]}
        overrides={[{ ...mockRoleOverride, target_id: 'role-2' }]}
        rankCeiling={2}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '+ Add role or member' }));
    fireEvent.change(screen.getByLabelText('Add a role or member'), {
      target: { value: 'role:role-1' },
    });
    const options = Array.from(
      (screen.getByLabelText('Editing permissions for') as HTMLSelectElement).options
    ).map((o) => o.textContent);
    expect(options).toEqual(['Admin (ranked above you)', 'Moderator (unsaved)']);
  });

  it('shows "No overrides yet" and a disabled select for an empty list, and still offers Add', () => {
    render(<OverridePanel {...defaultProps} />);
    const select = screen.getByLabelText('Editing permissions for') as HTMLSelectElement;
    expect(select).toBeDisabled();
    expect(select.options[0]).toHaveTextContent('No overrides yet');
    expect(screen.getByRole('button', { name: '+ Add role or member' })).toBeInTheDocument();
  });

  it('locks the select while a write is in flight', () => {
    render(<OverridePanel {...defaultProps} locked overrides={[mockRoleOverride]} />);
    expect(screen.getByLabelText('Editing permissions for')).toBeDisabled();
  });

  it('follows the window: back to the rail when it widens', () => {
    const { container } = render(
      <OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />
    );
    expect(container.querySelector('.override-editor--narrow')).not.toBeNull();
    narrow = false;
    act(() => {
      for (const l of listeners) l();
    });
    expect(container.querySelector('.override-editor--narrow')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Who this applies to' })).toBeInTheDocument();
  });

  it('stays on the rail where matchMedia is unavailable', () => {
    // @ts-expect-error simulating an environment without matchMedia
    globalThis.matchMedia = undefined;
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
    expect(screen.getByRole('navigation', { name: 'Who this applies to' })).toBeInTheDocument();
  });
});

describe('OverridePanel — Phase 8 review fixes (#326)', () => {
  const adminOverride: ChannelOverride = {
    ...mockRoleOverride,
    id: 'override-3',
    target_id: 'role-2',
  };
  const pane = () => screen.getByRole('region', { name: /^Permissions for / });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps editing the target it opened on when a higher role joins the rail', () => {
    const { rerender } = render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
    dirty();
    rerender(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, adminOverride]} />);
    expect(pane()).toHaveAccessibleName('Permissions for Moderator');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(railItem('Admin')).toHaveAttribute('aria-pressed', 'false');
  });

  it('locks the open add picker while a save is in flight', async () => {
    const save = deferred<typeof WRITE_OK>();
    const onUpsert = vi.fn().mockReturnValue(save.promise);
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} onUpsert={onUpsert} />);
    const select = openAdd();
    dirty();
    await clickSave();
    expect(select).toBeDisabled();
    fireEvent.change(select, { target: { value: 'role:role-2' } });
    expect(pane()).toHaveAccessibleName('Permissions for Moderator');
    await act(async () => save.resolve(WRITE_OK));
  });

  it("locks the discard prompt's Discard while a save is in flight", async () => {
    const save = deferred<typeof WRITE_OK>();
    const onUpsert = vi.fn().mockReturnValue(save.promise);
    render(
      <OverridePanel
        {...defaultProps}
        overrides={[mockRoleOverride, adminOverride]}
        onUpsert={onUpsert}
      />
    );
    fireEvent.click(railItem('Moderator'));
    dirty();
    fireEvent.click(railItem('Admin'));
    await clickSave();
    expect(screen.getByRole('button', { name: 'Discard and edit Admin' })).toBeDisabled();
    await act(async () => save.resolve(WRITE_OK));
  });

  it('moves focus to Keep editing when the discard prompt appears', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, adminOverride]} />);
    fireEvent.click(railItem('Moderator'));
    dirty();
    fireEvent.click(railItem('Admin'));
    const keep = screen.getByRole('button', { name: 'Keep editing' });
    expect(keep).toHaveFocus();
    expect(keep).toHaveAccessibleDescription('Discard unsaved changes for Moderator?');
  });

  it('drops the draft an add made when the user keeps editing', () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride]} />);
    dirty();
    addTarget('role:role-2');
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(within(rail()).queryByRole('button', { name: /^Admin/ })).not.toBeInTheDocument();
    expect(pane()).toHaveAccessibleName('Permissions for Moderator');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });

  it('puts focus in the new pane after an add', () => {
    render(<OverridePanel {...defaultProps} />);
    addTarget('role:role-2');
    expect(pane()).toContainElement(document.activeElement as HTMLElement);
  });

  it('returns focus to the add button when the picker is cancelled', () => {
    render(<OverridePanel {...defaultProps} />);
    openAdd();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).toHaveFocus();
  });

  it('returns focus to the add button when a new draft is discarded', () => {
    render(<OverridePanel {...defaultProps} />);
    addTarget('role:role-2');
    fireEvent.click(discardChangesButton());
    expect(within(rail()).getByRole('button', { name: '+ Add role or member' })).toHaveFocus();
  });

  it('puts focus in the rail after a remove', async () => {
    render(<OverridePanel {...defaultProps} overrides={[mockRoleOverride, mockUserOverride]} />);
    await clickRemove();
    expect(rail()).toContainElement(document.activeElement as HTMLElement);
  });
});

// Voice "any rank" sub-toggle in the permission grid (voice-any-rank spec §3.1, D4, D16).
//
// Each test names, in its first comment line, the production mutation that turns it red.
import { render, screen, within, userEvent } from '../../../test-utils';

vi.mock('@/renderer/components/Permissions/PermissionGrid.css', () => ({}));

import PermissionGrid from '@/renderer/components/Permissions/PermissionGrid';
import {
  DEAFEN_MEMBERS,
  DEAFEN_MEMBERS_ANY_RANK,
  MOVE_MEMBERS,
  MOVE_MEMBERS_ANY_RANK,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
} from '@/renderer/utils/policy/permissions';

type Mode = 'role' | 'override';

const SUB = MUTE_MEMBERS_ANY_RANK;
const SUB_NAME = 'Mute any rank';
const HELPER = 'Also act on members ranked above them, including the Owner.';
const OVERRIDE_NOTE = 'Off follows the role; it never denies.';
const MFA = 'Turning this on needs MFA confirmation on servers that enforce MFA.';

// Bits the grid has no reason to touch: an ordinary bit and unknown high bits.
const OTHER_ALLOW = (1n << 40n) | (1n << 1n);
const OTHER_DENY = (1n << 41n) | (1n << 2n);

interface GridOptions {
  mode: Mode;
  value?: bigint;
  deny?: bigint;
  anyRankEnabled?: boolean;
  invalidBits?: bigint;
  disabled?: boolean;
}

function gridElement(
  onChange: (v: bigint) => void,
  onDenyChange: (v: bigint) => void,
  o: GridOptions
) {
  return (
    <PermissionGrid
      value={o.value ?? 0n}
      onChange={onChange}
      mode={o.mode}
      deny={o.deny ?? 0n}
      onDenyChange={onDenyChange}
      anyRankEnabled={o.anyRankEnabled ?? true}
      invalidBits={o.invalidBits}
      disabled={o.disabled}
    />
  );
}

function renderGrid(o: GridOptions) {
  const onChange = vi.fn();
  const onDenyChange = vi.fn();
  const view = render(gridElement(onChange, onDenyChange, o));
  return {
    ...view,
    onChange,
    onDenyChange,
    update: (next: GridOptions) => view.rerender(gridElement(onChange, onDenyChange, next)),
  };
}

function rowOf(container: HTMLElement, label: string): HTMLElement {
  const row = Array.from(container.querySelectorAll<HTMLElement>('.permission-row')).find(
    (r) => within(r).queryByText(label, { selector: '.permission-label' }) !== null
  );
  if (!row) throw new Error(`no row for ${label}`);
  return row;
}

/** The parent control: the switch in role mode, the radio group in override mode. */
function parentControl(row: HTMLElement, mode: Mode): HTMLElement {
  return mode === 'role'
    ? within(row).getByRole('switch', { name: 'Mute Members' })
    : within(row).getByRole('radiogroup');
}

/** The element a click on "turn the parent on/off" lands on. */
function parentTarget(row: HTMLElement, mode: Mode, on: boolean): HTMLElement {
  if (mode === 'role') return parentControl(row, mode);
  return within(row).getByRole('radio', { name: on ? 'Allow' : 'Inherit' });
}

const querySub = (name = SUB_NAME) => screen.queryByRole('switch', { name });

describe.each(['role', 'override'] as const)(
  'PermissionGrid any-rank mounting and order (%s mode)',
  (mode) => {
    it('shows the sub-switch when the capability is on and the parent is on', () => {
      // Mutation: the sub-switch is never rendered.
      renderGrid({ mode, value: MUTE_MEMBERS });
      expect(querySub()).toBeInTheDocument();
      expect(querySub()).toHaveAttribute('aria-checked', 'false');
    });

    it('does not show it without the capability, even with the bit and parent set', () => {
      // Mutation: `anyRankEnabled ? perm.anyRank : undefined` becomes `perm.anyRank`.
      const { container } = renderGrid({
        mode,
        value: MUTE_MEMBERS | SUB,
        anyRankEnabled: false,
      });
      expect(querySub()).toBeNull();
      expect(container.querySelector('.permission-any-rank')).toBeNull();
    });

    it('does not show it while the parent is off', () => {
      // Mutation: anyRankMounted ignores parentOn.
      renderGrid({ mode, value: 0n });
      expect(querySub()).toBeNull();
    });

    it('does not show it with a lone stored sub-bit and the parent off', () => {
      // Mutation: the switch mounts on the sub-bit instead of the parent.
      renderGrid({ mode, value: SUB });
      expect(querySub()).toBeNull();
    });

    it('does not show it while the parent is denied (override mode)', () => {
      // Mutation: override-mode parentOn counts a deny bit as on.
      if (mode !== 'override') return;
      renderGrid({ mode, value: MUTE_MEMBERS | SUB, deny: MUTE_MEMBERS });
      expect(querySub()).toBeNull();
    });

    it('only the Mute, Deafen and Move rows have one', () => {
      // Mutation: anyRank is set on another row, or the sub-switch renders for every row.
      const all = MUTE_MEMBERS | DEAFEN_MEMBERS | MOVE_MEMBERS;
      const { container } = renderGrid({ mode, value: all });
      const names = screen
        .getAllByRole('switch')
        .map((s) => s.getAttribute('aria-labelledby'))
        .filter(Boolean)
        .map((id) => document.getElementById(id as string)?.textContent);
      expect(names.sort()).toEqual(['Deafen any rank', 'Move any rank', 'Mute any rank']);
      const rowsWithSub = Array.from(container.querySelectorAll('.permission-row'))
        .filter((r) => r.querySelector('.permission-any-rank') !== null)
        .map((r) => r.querySelector('.permission-label')?.textContent);
      expect(rowsWithSub.sort()).toEqual(['Deafen Members', 'Move Members', 'Mute Members']);
    });

    it('follows the parent control in document order and is the last block of the row', () => {
      // Mutation: the sub-toggle block is rendered before the parent control.
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS });
      const row = rowOf(container, 'Mute Members');
      const parent = parentControl(row, mode);
      const sub = querySub() as HTMLElement;
      expect(parent.compareDocumentPosition(sub) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(row.lastElementChild?.contains(sub)).toBe(true);
    });

    it('Tab from the parent control reaches the sub-switch next', async () => {
      // Mutation: the sub-toggle block moves ahead of the parent control.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS });
      const row = rowOf(container, 'Mute Members');
      const stop =
        mode === 'role'
          ? parentControl(row, mode)
          : within(row).getByRole('radio', { name: 'Allow' });
      stop.focus();
      await user.tab();
      expect(querySub()).toHaveFocus();
    });
  }
);

describe('PermissionGrid any-rank accessible description', () => {
  it('role mode: helper, then the MFA note, without the override sentence', () => {
    // Mutation: the override sentence is appended in both modes, or the MFA id is dropped.
    renderGrid({ mode: 'role', value: MUTE_MEMBERS });
    expect(querySub()).toHaveAccessibleDescription(`${HELPER} ${MFA}`);
  });

  it('override mode: helper, "Off follows the role; it never denies.", then the MFA note', () => {
    // Mutation: the override sentence is dropped from the helper.
    renderGrid({ mode: 'override', value: MUTE_MEMBERS });
    expect(querySub()).toHaveAccessibleDescription(`${HELPER} ${OVERRIDE_NOTE} ${MFA}`);
  });
});

describe.each(['role', 'override'] as const)(
  'PermissionGrid any-rank toggling (%s mode)',
  (mode) => {
    it('click flips bit 33 on and the other bits pass through', async () => {
      // Mutation: the sub-switch toggles the parent bit, or drops the OR.
      const user = userEvent.setup();
      const { onChange, onDenyChange } = renderGrid({
        mode,
        value: MUTE_MEMBERS | OTHER_ALLOW,
        deny: OTHER_DENY,
      });
      await user.click(querySub() as HTMLElement);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(MUTE_MEMBERS | OTHER_ALLOW | SUB);
      expect(onDenyChange).not.toHaveBeenCalled();
    });

    it('click flips bit 33 off and the other bits pass through', async () => {
      // Mutation: the sub-switch only ever sets the bit.
      const user = userEvent.setup();
      const { onChange, onDenyChange } = renderGrid({
        mode,
        value: MUTE_MEMBERS | SUB | OTHER_ALLOW,
        deny: OTHER_DENY,
      });
      await user.click(querySub() as HTMLElement);
      expect(onChange).toHaveBeenCalledWith(MUTE_MEMBERS | OTHER_ALLOW);
      expect(onDenyChange).not.toHaveBeenCalled();
    });

    it('Space flips bit 33 like a click', async () => {
      // Mutation: the switch's keydown handler ignores Space.
      const user = userEvent.setup();
      const { onChange, onDenyChange } = renderGrid({ mode, value: MUTE_MEMBERS });
      (querySub() as HTMLElement).focus();
      await user.keyboard(' ');
      expect(onChange).toHaveBeenCalledWith(MUTE_MEMBERS | SUB);
      expect(onDenyChange).not.toHaveBeenCalled();
    });

    it('aria-checked follows value', () => {
      // Mutation: checked is hard-wired or reads the parent bit.
      const { update } = renderGrid({ mode, value: MUTE_MEMBERS });
      expect(querySub()).toHaveAttribute('aria-checked', 'false');
      update({ mode, value: MUTE_MEMBERS | SUB });
      expect(querySub()).toHaveAttribute('aria-checked', 'true');
      update({ mode, value: MUTE_MEMBERS });
      expect(querySub()).toHaveAttribute('aria-checked', 'false');
    });

    it('each row toggles its own bit', async () => {
      // Mutation: every sub-switch toggles the Mute bit.
      const user = userEvent.setup();
      const all = MUTE_MEMBERS | DEAFEN_MEMBERS | MOVE_MEMBERS;
      const { onChange } = renderGrid({ mode, value: all });
      await user.click(querySub('Deafen any rank') as HTMLElement);
      expect(onChange).toHaveBeenLastCalledWith(all | DEAFEN_MEMBERS_ANY_RANK);
      await user.click(querySub('Move any rank') as HTMLElement);
      expect(onChange).toHaveBeenLastCalledWith(all | MOVE_MEMBERS_ANY_RANK);
    });
  }
);

describe('PermissionGrid any-rank role-mode clearing', () => {
  it('turning the parent off clears the sub-bit in the same onChange call', async () => {
    // Mutation: handleRoleToggle drops `& ~anyRankBit`.
    const user = userEvent.setup();
    const { container, onChange } = renderGrid({
      mode: 'role',
      value: MUTE_MEMBERS | SUB | OTHER_ALLOW,
    });
    await user.click(parentTarget(rowOf(container, 'Mute Members'), 'role', false));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(OTHER_ALLOW);
  });

  it('turning the parent on sets the parent and leaves the sub-bit clear', async () => {
    // Mutation: the mask is applied only on the off branch.
    const user = userEvent.setup();
    const { container, onChange } = renderGrid({ mode: 'role', value: OTHER_ALLOW });
    await user.click(parentTarget(rowOf(container, 'Mute Members'), 'role', true));
    expect(onChange).toHaveBeenCalledWith(OTHER_ALLOW | MUTE_MEMBERS);
  });

  it('drops a stale lone sub-bit when the parent turns on', async () => {
    // Mutation: the mask is applied only when the parent was set.
    const user = userEvent.setup();
    const { container, onChange } = renderGrid({ mode: 'role', value: SUB | OTHER_ALLOW });
    await user.click(parentTarget(rowOf(container, 'Mute Members'), 'role', true));
    expect(onChange).toHaveBeenCalledWith(OTHER_ALLOW | MUTE_MEMBERS);
  });

  it("clears only its own row's sub-bit", async () => {
    // Mutation: the mask clears every any-rank bit.
    const user = userEvent.setup();
    const value = MUTE_MEMBERS | SUB | DEAFEN_MEMBERS | DEAFEN_MEMBERS_ANY_RANK;
    const { container, onChange } = renderGrid({ mode: 'role', value });
    await user.click(parentTarget(rowOf(container, 'Mute Members'), 'role', false));
    expect(onChange).toHaveBeenCalledWith(DEAFEN_MEMBERS | DEAFEN_MEMBERS_ANY_RANK);
  });
});

describe('PermissionGrid any-rank override-mode clearing', () => {
  const start = MUTE_MEMBERS | SUB | OTHER_ALLOW;

  it.each([
    ['Inherit', 0n],
    ['Deny', MUTE_MEMBERS],
  ])('moving Allow to %s clears the sub-bit from allow', async (name, denyAdded) => {
    // Mutation: handleOverride never clears the sub-bit from allow.
    const user = userEvent.setup();
    const { container, onChange, onDenyChange } = renderGrid({
      mode: 'override',
      value: start,
      deny: OTHER_DENY,
    });
    await user.click(within(rowOf(container, 'Mute Members')).getByRole('radio', { name }));
    expect(onChange).toHaveBeenCalledWith(OTHER_ALLOW);
    expect(onDenyChange).toHaveBeenCalledWith(OTHER_DENY | denyAdded);
  });

  it.each(['Inherit', 'Deny', 'Allow'])(
    'the deny sent for %s never carries the sub-bit, even if it started with it',
    async (name) => {
      // Mutation: newDeny does not mask the sub-bit.
      const user = userEvent.setup();
      const { container, onDenyChange } = renderGrid({
        mode: 'override',
        value: name === 'Allow' ? MUTE_MEMBERS : start,
        deny: OTHER_DENY | SUB,
      });
      await user.click(within(rowOf(container, 'Mute Members')).getByRole('radio', { name }));
      const sent = onDenyChange.mock.calls[0][0] as bigint;
      expect(sent & SUB).toBe(0n);
      expect(sent & OTHER_DENY).toBe(OTHER_DENY);
    }
  );

  it('clicking the already-checked Allow keeps the sub-bit', async () => {
    // Mutation: keepsAnyRank is always false.
    const user = userEvent.setup();
    const { container, onChange, onDenyChange } = renderGrid({
      mode: 'override',
      value: start,
      deny: OTHER_DENY,
    });
    await user.click(
      within(rowOf(container, 'Mute Members')).getByRole('radio', { name: 'Allow' })
    );
    expect(onChange).toHaveBeenCalledWith(start);
    expect(onDenyChange).toHaveBeenCalledWith(OTHER_DENY);
  });

  it('moving Inherit to Allow starts the sub-bit off, dropping a stale one', async () => {
    // Mutation: keepsAnyRank ignores wasAllowed.
    const user = userEvent.setup();
    const { container, onChange } = renderGrid({ mode: 'override', value: SUB | OTHER_ALLOW });
    await user.click(
      within(rowOf(container, 'Mute Members')).getByRole('radio', { name: 'Allow' })
    );
    expect(onChange).toHaveBeenCalledWith(MUTE_MEMBERS | OTHER_ALLOW);
  });

  it('moving Deny to Allow starts the sub-bit off', async () => {
    // Mutation: keepsAnyRank ignores the previous state being Deny.
    const user = userEvent.setup();
    const { container, onChange } = renderGrid({
      mode: 'override',
      value: SUB,
      deny: MUTE_MEMBERS,
    });
    await user.click(
      within(rowOf(container, 'Mute Members')).getByRole('radio', { name: 'Allow' })
    );
    expect(onChange).toHaveBeenCalledWith(MUTE_MEMBERS);
  });
});

describe.each(['role', 'override'] as const)(
  'PermissionGrid without the capability (%s mode)',
  (mode) => {
    it('leaves a stored bit 33 as it was when the parent turns off', async () => {
      // Mutation: the mask ignores anyRankEnabled (spec D16).
      const user = userEvent.setup();
      const { container, onChange, onDenyChange } = renderGrid({
        mode,
        value: MUTE_MEMBERS | SUB | OTHER_ALLOW,
        deny: OTHER_DENY | SUB,
        anyRankEnabled: false,
      });
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, false));
      expect(onChange).toHaveBeenCalledWith(SUB | OTHER_ALLOW);
      if (mode === 'override') expect(onDenyChange).toHaveBeenCalledWith(OTHER_DENY | SUB);
    });

    it('leaves a stored bit 33 as it was when the parent turns on', async () => {
      // Mutation: the mask ignores anyRankEnabled on the on branch.
      const user = userEvent.setup();
      const { container, onChange } = renderGrid({
        mode,
        value: SUB | OTHER_ALLOW,
        anyRankEnabled: false,
      });
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, true));
      expect(onChange).toHaveBeenCalledWith(MUTE_MEMBERS | SUB | OTHER_ALLOW);
    });

    it('says nothing', async () => {
      // Mutation: announceAnyRank drops the anyRankEnabled guard.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: SUB, anyRankEnabled: false });
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, true));
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });
  }
);

describe.each(['role', 'override'] as const)(
  'PermissionGrid any-rank announcements (%s mode)',
  (mode) => {
    it('announces the option when the parent turns on, politely', async () => {
      // Mutation: the "option available" announcement is dropped.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: 0n });
      const status = screen.getByRole('status');
      expect(status).toHaveAttribute('aria-live', 'polite');
      expect(status).toBeEmptyDOMElement();
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, true));
      expect(status).toHaveTextContent('Mute any rank option available');
    });

    it('announces "turned off" when the parent leaves while the sub-bit was set', async () => {
      // Mutation: the turned-off announcement is dropped.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS | SUB });
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, false));
      expect(screen.getByRole('status')).toHaveTextContent('Mute any rank turned off');
    });

    it('says nothing when the parent leaves and the sub-bit was not set', async () => {
      // Mutation: the turned-off announcement ignores whether the sub-bit was set.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS });
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, false));
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });

    it('re-announces a repeated sentence in a fresh node', async () => {
      // Mutation: the live region child loses its seq key.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: 0n });
      const target = parentTarget(rowOf(container, 'Mute Members'), mode, true);
      await user.click(target);
      const status = screen.getByRole('status');
      const first = status.firstElementChild;
      await user.click(target);
      const second = status.firstElementChild;
      expect(second).toHaveTextContent('Mute any rank option available');
      expect(second).not.toBe(first);
    });

    it('keeps focus on the control that was clicked', async () => {
      // Mutation: the announcement moves focus into the sub-switch.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: 0n });
      const target = parentTarget(rowOf(container, 'Mute Members'), mode, true);
      await user.click(target);
      expect(target).toHaveFocus();
    });
  }
);

describe.each(['role', 'override'] as const)(
  'PermissionGrid any-rank invalid marking (%s mode)',
  (mode) => {
    it('marks a mounted sub-switch and the row, and not the parent control', () => {
      // Mutation: anyRankInvalid is not passed to the switch, or the row ignores it.
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS, invalidBits: SUB });
      expect(querySub()).toHaveAttribute('aria-invalid', 'true');
      const row = rowOf(container, 'Mute Members');
      expect(row).toHaveClass('invalid');
      expect(parentControl(row, mode)).not.toHaveAttribute('aria-invalid');
    });

    it('marks the parent control when the sub-switch is not mounted', () => {
      // Mutation: controlInvalid ignores `anyRankInvalid && !anyRankMounted`.
      const { container } = renderGrid({ mode, value: 0n, invalidBits: SUB });
      expect(querySub()).toBeNull();
      const row = rowOf(container, 'Mute Members');
      expect(row).toHaveClass('invalid');
      expect(parentControl(row, mode)).toHaveAttribute('aria-invalid', 'true');
    });

    it('marks the parent control when the capability is off', () => {
      // Mutation: the unmounted fallback only applies while the capability is on.
      const { container } = renderGrid({
        mode,
        value: MUTE_MEMBERS,
        invalidBits: SUB,
        anyRankEnabled: false,
      });
      const row = rowOf(container, 'Mute Members');
      expect(row).toHaveClass('invalid');
      expect(parentControl(row, mode)).toHaveAttribute('aria-invalid', 'true');
    });

    it('marks the parent control when a parent bit is named', () => {
      // Mutation: the parent bit no longer feeds controlInvalid.
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS, invalidBits: MUTE_MEMBERS });
      const row = rowOf(container, 'Mute Members');
      expect(row).toHaveClass('invalid');
      expect(parentControl(row, mode)).toHaveAttribute('aria-invalid', 'true');
      expect(querySub()).not.toHaveAttribute('aria-invalid');
    });

    it('marks no row when nothing is named', () => {
      // Mutation: rows are marked invalid unconditionally.
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS });
      expect(container.querySelector('.permission-row.invalid')).toBeNull();
      expect(querySub()).not.toHaveAttribute('aria-invalid');
    });
  }
);

describe.each(['role', 'override'] as const)(
  'PermissionGrid any-rank disabled (%s mode)',
  (mode) => {
    it('blocks the parent control and the sub-switch', async () => {
      // Mutation: handleToggle or the parent handlers drop the disabled guard.
      const user = userEvent.setup();
      const { container, onChange, onDenyChange } = renderGrid({
        mode,
        value: MUTE_MEMBERS,
        disabled: true,
      });
      const sub = querySub() as HTMLElement;
      await user.click(sub);
      sub.focus();
      await user.keyboard(' ');
      await user.keyboard('{Enter}');
      const row = rowOf(container, 'Mute Members');
      await user.click(parentTarget(row, mode, false));
      expect(onChange).not.toHaveBeenCalled();
      expect(onDenyChange).not.toHaveBeenCalled();
      expect(row).toHaveClass('disabled');
    });
  }
);

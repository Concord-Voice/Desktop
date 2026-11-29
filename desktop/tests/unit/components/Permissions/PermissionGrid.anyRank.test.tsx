// Voice "any rank" flag in the permission grid (voice-any-rank spec §3.1, Security#71): bits 33-35
// are a flag only the Owner or an Administrator changes, independent of the parent's state.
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
const NOT_EDITABLE = 'Only the Owner or an Administrator can change this.';

// Bits the grid has no reason to touch: an ordinary bit and unknown high bits.
const OTHER_ALLOW = (1n << 40n) | (1n << 1n);
const OTHER_DENY = (1n << 41n) | (1n << 2n);

interface GridOptions {
  mode: Mode;
  value?: bigint;
  deny?: bigint;
  anyRankEnabled?: boolean;
  anyRankEditable?: boolean;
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
      anyRankEditable={o.anyRankEditable ?? true}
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
const getSub = (name = SUB_NAME) => screen.getByRole('switch', { name });

describe.each(['role', 'override'] as const)(
  'PermissionGrid any-rank mounting and order (%s mode)',
  (mode) => {
    it('shows the sub-switch when the capability is on and the parent is on', () => {
      // Mutation: the sub-switch is never rendered.
      renderGrid({ mode, value: MUTE_MEMBERS });
      expect(getSub()).toHaveAttribute('aria-checked', 'false');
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

    it('shows it while the parent is off', () => {
      // Mutation: the switch only mounts while the parent is on.
      renderGrid({ mode, value: 0n });
      expect(getSub()).toHaveAttribute('aria-checked', 'false');
    });

    it('shows a lone stored flag as checked with the parent off', () => {
      // Mutation: checked reads the parent state, or the switch mounts on the parent only.
      renderGrid({ mode, value: SUB });
      expect(getSub()).toHaveAttribute('aria-checked', 'true');
    });

    it('shows it while the parent is denied (override mode)', () => {
      // Mutation: override mode hides the switch for a deny.
      if (mode !== 'override') return;
      renderGrid({ mode, value: MUTE_MEMBERS | SUB, deny: MUTE_MEMBERS });
      expect(getSub()).toHaveAttribute('aria-checked', 'true');
    });

    it('only the Mute, Deafen and Move rows have one', () => {
      // Mutation: anyRank is set on another row, or the sub-switch renders for every row.
      const { container } = renderGrid({ mode, value: 0n });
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
      const sub = getSub();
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
      expect(getSub()).toHaveFocus();
    });
  }
);

describe.each(['role', 'override'] as const)(
  'PermissionGrid any-rank editable gate (%s mode)',
  (mode) => {
    // Parent on, parent off: the gate never depends on the parent.
    const parents: [string, bigint][] = [
      ['on', MUTE_MEMBERS],
      ['off', 0n],
    ];

    it.each(parents)(
      'is operable by click with the parent %s when editable',
      async (_n, parent) => {
        // Mutation: the switch is disabled whenever the parent is off, or editable is ignored.
        const user = userEvent.setup();
        const { onChange, onDenyChange } = renderGrid({
          mode,
          value: parent | OTHER_ALLOW,
          deny: OTHER_DENY,
        });
        expect(getSub()).not.toHaveAttribute('aria-disabled');
        await user.click(getSub());
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith(parent | OTHER_ALLOW | SUB);
        expect(onDenyChange).not.toHaveBeenCalled();
      }
    );

    it.each(parents)('clears a set flag with the parent %s when editable', async (_n, parent) => {
      // Mutation: the switch only ever sets the bit.
      const user = userEvent.setup();
      const { onChange, onDenyChange } = renderGrid({
        mode,
        value: parent | SUB | OTHER_ALLOW,
        deny: OTHER_DENY,
      });
      await user.click(getSub());
      expect(onChange).toHaveBeenCalledWith(parent | OTHER_ALLOW);
      expect(onDenyChange).not.toHaveBeenCalled();
    });

    it('Space and Enter flip the flag like a click', async () => {
      // Mutation: the switch's keydown handler ignores Space or Enter.
      const user = userEvent.setup();
      const { onChange } = renderGrid({ mode, value: 0n });
      getSub().focus();
      await user.keyboard(' ');
      expect(onChange).toHaveBeenLastCalledWith(SUB);
      await user.keyboard('{Enter}');
      expect(onChange).toHaveBeenCalledTimes(2);
    });

    it.each(parents)(
      'is aria-disabled, focusable and inert with the parent %s when not editable',
      async (_n, parent) => {
        // Mutation: anyRankEditable no longer feeds the switch's disabled state.
        const user = userEvent.setup();
        const { onChange, onDenyChange } = renderGrid({
          mode,
          value: parent | SUB,
          anyRankEditable: false,
        });
        const sub = getSub();
        expect(sub).toHaveAttribute('aria-disabled', 'true');
        expect(sub).toHaveAttribute('aria-checked', 'true');
        expect(sub).toHaveAttribute('tabindex', '0');
        sub.focus();
        expect(sub).toHaveFocus();
        await user.click(sub);
        await user.keyboard(' ');
        await user.keyboard('{Enter}');
        expect(onChange).not.toHaveBeenCalled();
        expect(onDenyChange).not.toHaveBeenCalled();
        expect(sub).toHaveFocus();
      }
    );

    it('defaults to not editable when the prop is omitted', async () => {
      // Mutation: anyRankEditable defaults to true.
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(
        <PermissionGrid
          value={MUTE_MEMBERS}
          onChange={onChange}
          mode={mode}
          onDenyChange={vi.fn()}
          anyRankEnabled
        />
      );
      expect(getSub()).toHaveAttribute('aria-disabled', 'true');
      await user.click(getSub());
      expect(onChange).not.toHaveBeenCalled();
    });

    it('is inert when the grid is disabled even for an editor', async () => {
      // Mutation: the switch's disabled drops the grid's `disabled`.
      const user = userEvent.setup();
      const { onChange } = renderGrid({ mode, value: MUTE_MEMBERS, disabled: true });
      expect(getSub()).toHaveAttribute('aria-disabled', 'true');
      await user.click(getSub());
      getSub().focus();
      await user.keyboard(' ');
      expect(onChange).not.toHaveBeenCalled();
    });

    it('aria-checked follows value, editable or not', () => {
      // Mutation: checked is hard-wired or reads the parent bit.
      const { update } = renderGrid({ mode, value: MUTE_MEMBERS });
      expect(getSub()).toHaveAttribute('aria-checked', 'false');
      update({ mode, value: MUTE_MEMBERS | SUB });
      expect(getSub()).toHaveAttribute('aria-checked', 'true');
      update({ mode, value: SUB, anyRankEditable: false });
      expect(getSub()).toHaveAttribute('aria-checked', 'true');
      update({ mode, value: 0n, anyRankEditable: false });
      expect(getSub()).toHaveAttribute('aria-checked', 'false');
    });

    it('each row toggles its own bit', async () => {
      // Mutation: every sub-switch toggles the Mute bit.
      const user = userEvent.setup();
      const all = MUTE_MEMBERS | DEAFEN_MEMBERS | MOVE_MEMBERS;
      const { onChange } = renderGrid({ mode, value: all });
      await user.click(getSub('Deafen any rank'));
      expect(onChange).toHaveBeenLastCalledWith(all | DEAFEN_MEMBERS_ANY_RANK);
      await user.click(getSub('Move any rank'));
      expect(onChange).toHaveBeenLastCalledWith(all | MOVE_MEMBERS_ANY_RANK);
    });
  }
);

describe('PermissionGrid any-rank notes and description', () => {
  const EFFECT_ROLE_SET = 'Mute any rank is set. It takes effect only while Mute Members is on.';
  const EFFECT_ROLE_UNSET = 'Takes effect only while Mute Members is on.';
  const EFFECT_OVERRIDE_SET =
    'Mute any rank is set. It takes effect only while Mute Members is set to Allow.';
  const EFFECT_OVERRIDE_UNSET = 'Takes effect only while Mute Members is set to Allow.';

  it('role, parent on, editable: helper then the MFA note only', () => {
    // Mutation: the MFA id is dropped from aria-describedby, or a state line shows with the parent on.
    renderGrid({ mode: 'role', value: MUTE_MEMBERS | SUB });
    expect(getSub()).toHaveAccessibleDescription(`${HELPER} ${MFA}`);
  });

  it('override, parent Allow, editable: helper, the override sentence, then the MFA note', () => {
    // Mutation: the override sentence is dropped from the helper.
    renderGrid({ mode: 'override', value: MUTE_MEMBERS });
    expect(getSub()).toHaveAccessibleDescription(`${HELPER} ${OVERRIDE_NOTE} ${MFA}`);
  });

  it('role, parent off, flag set: states that it takes effect only while the parent is on', () => {
    // Mutation: the set and unset copies are swapped.
    renderGrid({ mode: 'role', value: SUB });
    expect(getSub()).toHaveAccessibleDescription(`${HELPER} ${EFFECT_ROLE_SET} ${MFA}`);
  });

  it('role, parent off, flag unset: says it takes effect only while the parent is on', () => {
    // Mutation: the unset copy is dropped.
    renderGrid({ mode: 'role', value: 0n });
    expect(getSub()).toHaveAccessibleDescription(`${HELPER} ${EFFECT_ROLE_UNSET} ${MFA}`);
  });

  it('override, parent not Allow, flag set', () => {
    // Mutation: the override copy says "is on".
    renderGrid({ mode: 'override', value: SUB });
    expect(getSub()).toHaveAccessibleDescription(
      `${HELPER} ${OVERRIDE_NOTE} ${EFFECT_OVERRIDE_SET} ${MFA}`
    );
  });

  it('override, parent not Allow, flag unset', () => {
    // Mutation: the override copy says "is on".
    renderGrid({ mode: 'override', value: 0n });
    expect(getSub()).toHaveAccessibleDescription(
      `${HELPER} ${OVERRIDE_NOTE} ${EFFECT_OVERRIDE_UNSET} ${MFA}`
    );
  });

  it('override, parent denied: the state line applies', () => {
    // Mutation: parentOn counts a deny as on.
    renderGrid({ mode: 'override', value: MUTE_MEMBERS | SUB, deny: MUTE_MEMBERS });
    expect(getSub()).toHaveAccessibleDescription(
      `${HELPER} ${OVERRIDE_NOTE} ${EFFECT_OVERRIDE_SET} ${MFA}`
    );
  });

  it('not editable, parent on: helper, the not-editable line, then the MFA note', () => {
    // Mutation: the not-editable line is dropped or linked in the wrong place.
    renderGrid({ mode: 'role', value: MUTE_MEMBERS, anyRankEditable: false });
    expect(getSub()).toHaveAccessibleDescription(`${HELPER} ${NOT_EDITABLE} ${MFA}`);
  });

  it('not editable, parent off: helper, not-editable, state line, MFA note in that order', () => {
    // Mutation: the describedby order changes.
    renderGrid({ mode: 'role', value: SUB, anyRankEditable: false });
    expect(getSub()).toHaveAccessibleDescription(
      `${HELPER} ${NOT_EDITABLE} ${EFFECT_ROLE_SET} ${MFA}`
    );
  });

  it('not editable, override, parent not Allow: the full order', () => {
    // Mutation: the override helper sentence or the order changes.
    renderGrid({ mode: 'override', value: 0n, anyRankEditable: false });
    expect(getSub()).toHaveAccessibleDescription(
      `${HELPER} ${OVERRIDE_NOTE} ${NOT_EDITABLE} ${EFFECT_OVERRIDE_UNSET} ${MFA}`
    );
  });

  it('the not-editable line is absent for an editor', () => {
    // Mutation: the not-editable line always renders.
    const { container } = renderGrid({ mode: 'role', value: 0n });
    expect(container).not.toHaveTextContent(NOT_EDITABLE);
  });

  it('the notes are visible text under the row', () => {
    // Mutation: the notes render only in the accessible description.
    const { container } = renderGrid({ mode: 'role', value: SUB, anyRankEditable: false });
    const row = rowOf(container, 'Mute Members');
    expect(within(row).getByText(NOT_EDITABLE)).toBeInTheDocument();
    expect(within(row).getByText(EFFECT_ROLE_SET)).toBeInTheDocument();
  });

  it('the state line follows the parent state live', () => {
    // Mutation: the state line is computed once from the initial value.
    const { update } = renderGrid({ mode: 'role', value: 0n });
    expect(screen.getByText(EFFECT_ROLE_UNSET)).toBeInTheDocument();
    update({ mode: 'role', value: MUTE_MEMBERS });
    expect(screen.queryByText(EFFECT_ROLE_UNSET)).toBeNull();
  });

  it('shows no notes for a row without the capability', () => {
    // Mutation: the notes ignore anyRankEnabled.
    const { container } = renderGrid({ mode: 'role', value: 0n, anyRankEnabled: false });
    expect(container).not.toHaveTextContent('Takes effect only while');
  });
});

describe('PermissionGrid any-rank never auto-clears: role mode', () => {
  it('turning the parent off leaves the flag set', async () => {
    // Mutation: handleRoleToggle drops the flag with `& ~anyRank.bit`.
    const user = userEvent.setup();
    const { container, onChange } = renderGrid({
      mode: 'role',
      value: MUTE_MEMBERS | SUB | OTHER_ALLOW,
    });
    await user.click(parentTarget(rowOf(container, 'Mute Members'), 'role', false));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(SUB | OTHER_ALLOW);
  });

  it('turning the parent on leaves the flag as it was, set or unset', async () => {
    // Mutation: the on branch masks or sets the flag.
    const user = userEvent.setup();
    const { container, onChange, update } = renderGrid({ mode: 'role', value: OTHER_ALLOW });
    await user.click(parentTarget(rowOf(container, 'Mute Members'), 'role', true));
    expect(onChange).toHaveBeenLastCalledWith(OTHER_ALLOW | MUTE_MEMBERS);
    update({ mode: 'role', value: SUB | OTHER_ALLOW });
    await user.click(parentTarget(rowOf(container, 'Mute Members'), 'role', true));
    expect(onChange).toHaveBeenLastCalledWith(SUB | OTHER_ALLOW | MUTE_MEMBERS);
  });

  it("changes only its own row's bit", async () => {
    // Mutation: the toggle clears every any-rank bit.
    const user = userEvent.setup();
    const all = MUTE_MEMBERS | SUB | DEAFEN_MEMBERS | DEAFEN_MEMBERS_ANY_RANK;
    const { container, onChange } = renderGrid({ mode: 'role', value: all });
    await user.click(parentTarget(rowOf(container, 'Mute Members'), 'role', false));
    expect(onChange).toHaveBeenCalledWith(SUB | DEAFEN_MEMBERS | DEAFEN_MEMBERS_ANY_RANK);
  });

  it('toggles the parent for a non-editor and leaves the flag', async () => {
    // Mutation: the non-editor's parent toggle is blocked or touches the flag.
    const user = userEvent.setup();
    const { container, onChange } = renderGrid({
      mode: 'role',
      value: MUTE_MEMBERS | SUB,
      anyRankEditable: false,
    });
    await user.click(parentTarget(rowOf(container, 'Mute Members'), 'role', false));
    expect(onChange).toHaveBeenCalledWith(SUB);
  });
});

describe('PermissionGrid any-rank never auto-clears: override mode', () => {
  const start = MUTE_MEMBERS | SUB | OTHER_ALLOW;

  it.each([
    ['Inherit', 0n],
    ['Deny', MUTE_MEMBERS],
  ])('moving Allow to %s keeps the flag in allow', async (name, denyAdded) => {
    // Mutation: handleOverride clears the flag from allow.
    const user = userEvent.setup();
    const { container, onChange, onDenyChange } = renderGrid({
      mode: 'override',
      value: start,
      deny: OTHER_DENY,
    });
    await user.click(within(rowOf(container, 'Mute Members')).getByRole('radio', { name }));
    expect(onChange).toHaveBeenCalledWith(SUB | OTHER_ALLOW);
    expect(onDenyChange).toHaveBeenCalledWith(OTHER_DENY | denyAdded);
  });

  it.each(['Inherit', 'Deny', 'Allow'])(
    'the deny sent for %s never gains the flag, and keeps a stored one untouched',
    async (name) => {
      // Mutation: the deny path sets or clears the flag.
      const user = userEvent.setup();
      const { container, onDenyChange } = renderGrid({
        mode: 'override',
        value: name === 'Allow' ? MUTE_MEMBERS : start,
        deny: OTHER_DENY,
      });
      await user.click(within(rowOf(container, 'Mute Members')).getByRole('radio', { name }));
      const sent = onDenyChange.mock.calls[0][0] as bigint;
      expect(sent & SUB).toBe(0n);
      expect(sent & OTHER_DENY).toBe(OTHER_DENY);
    }
  );

  it('clicking the already-checked Allow changes nothing', async () => {
    // Mutation: re-selecting Allow rewrites the flag.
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

  it('moving Inherit to Allow keeps a stored flag', async () => {
    // Mutation: handleOverride drops the flag when the parent turns on.
    const user = userEvent.setup();
    const { container, onChange } = renderGrid({ mode: 'override', value: SUB | OTHER_ALLOW });
    await user.click(
      within(rowOf(container, 'Mute Members')).getByRole('radio', { name: 'Allow' })
    );
    expect(onChange).toHaveBeenCalledWith(MUTE_MEMBERS | SUB | OTHER_ALLOW);
  });

  it('moving Deny to Allow keeps a stored flag', async () => {
    // Mutation: handleOverride drops the flag when leaving Deny.
    const user = userEvent.setup();
    const { container, onChange, onDenyChange } = renderGrid({
      mode: 'override',
      value: SUB,
      deny: MUTE_MEMBERS,
    });
    await user.click(
      within(rowOf(container, 'Mute Members')).getByRole('radio', { name: 'Allow' })
    );
    expect(onChange).toHaveBeenCalledWith(MUTE_MEMBERS | SUB);
    expect(onDenyChange).toHaveBeenCalledWith(0n);
  });

  it('keeps the flag in allow only: a non-editor choosing Deny leaves it', async () => {
    // Mutation: the flag moves into deny, or is cleared for a non-editor.
    const user = userEvent.setup();
    const { container, onChange, onDenyChange } = renderGrid({
      mode: 'override',
      value: MUTE_MEMBERS | SUB,
      anyRankEditable: false,
    });
    await user.click(within(rowOf(container, 'Mute Members')).getByRole('radio', { name: 'Deny' }));
    expect(onChange).toHaveBeenCalledWith(SUB);
    expect(onDenyChange).toHaveBeenCalledWith(MUTE_MEMBERS);
  });
});

describe.each(['role', 'override'] as const)(
  'PermissionGrid without the capability (%s mode)',
  (mode) => {
    it('leaves a stored flag as it was when the parent turns off', async () => {
      // Mutation: the parent toggle touches the flag.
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

    it('leaves a stored flag as it was when the parent turns on', async () => {
      // Mutation: the on branch touches the flag.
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
    const OFF_WORD = mode === 'override' ? "isn't set to Allow" : 'is off';
    const STAYS = `Mute any rank stays set but has no effect while Mute Members ${OFF_WORD}.`;

    it('says it stays set when the parent leaves while the flag is set, politely', async () => {
      // Mutation: the stays-set announcement is dropped or worded for the wrong mode.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS | SUB });
      const status = screen.getByRole('status');
      expect(status).toHaveAttribute('aria-live', 'polite');
      expect(status).toBeEmptyDOMElement();
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, false));
      expect(status).toHaveTextContent(STAYS);
    });

    it('says it is in effect when the parent returns while the flag is set', async () => {
      // Mutation: the in-effect announcement is dropped.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: SUB });
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, true));
      expect(screen.getByRole('status')).toHaveTextContent('Mute any rank is in effect.');
    });

    it('says nothing when the parent returns and the flag is unset', async () => {
      // Mutation: the announcement ignores whether the flag is set.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: 0n });
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, true));
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });

    it('says nothing when the parent leaves and the flag is unset', async () => {
      // Mutation: the announcement ignores whether the flag is set.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS });
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, false));
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });

    it('re-announces a repeated sentence in a fresh node', async () => {
      // Mutation: the live region child loses its seq key.
      const user = userEvent.setup();
      const { container, update } = renderGrid({ mode, value: SUB });
      const target = parentTarget(rowOf(container, 'Mute Members'), mode, true);
      await user.click(target);
      const status = screen.getByRole('status');
      const first = status.firstElementChild;
      update({ mode, value: SUB });
      await user.click(parentTarget(rowOf(container, 'Mute Members'), mode, true));
      const second = status.firstElementChild;
      expect(second).toHaveTextContent('Mute any rank is in effect.');
      expect(second).not.toBe(first);
    });

    it('keeps focus on the control that was clicked', async () => {
      // Mutation: the announcement moves focus into the sub-switch.
      const user = userEvent.setup();
      const { container } = renderGrid({ mode, value: SUB });
      const target = parentTarget(rowOf(container, 'Mute Members'), mode, true);
      await user.click(target);
      expect(target).toHaveFocus();
    });

    it('does not announce when the flag itself is toggled', async () => {
      // Mutation: handleToggle announces.
      const user = userEvent.setup();
      renderGrid({ mode, value: MUTE_MEMBERS });
      await user.click(getSub());
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });
  }
);

describe('PermissionGrid any-rank override announcements', () => {
  it('says nothing moving from Deny to Inherit, where the parent stays not Allow', async () => {
    // Mutation: the announcement fires on any override change.
    const user = userEvent.setup();
    const { container } = renderGrid({ mode: 'override', value: SUB, deny: MUTE_MEMBERS });
    await user.click(
      within(rowOf(container, 'Mute Members')).getByRole('radio', { name: 'Inherit' })
    );
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('says it stays set moving Allow to Deny', async () => {
    // Mutation: Deny is not treated as leaving Allow.
    const user = userEvent.setup();
    const { container } = renderGrid({ mode: 'override', value: MUTE_MEMBERS | SUB });
    await user.click(within(rowOf(container, 'Mute Members')).getByRole('radio', { name: 'Deny' }));
    expect(screen.getByRole('status')).toHaveTextContent(
      "Mute any rank stays set but has no effect while Mute Members isn't set to Allow."
    );
  });
});

describe.each(['role', 'override'] as const)(
  'PermissionGrid any-rank invalid marking (%s mode)',
  (mode) => {
    it('marks a mounted sub-switch and the row, and not the parent control', () => {
      // Mutation: anyRankInvalid is not passed to the switch, or the row ignores it.
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS, invalidBits: SUB });
      expect(getSub()).toHaveAttribute('aria-invalid', 'true');
      const row = rowOf(container, 'Mute Members');
      expect(row).toHaveClass('invalid');
      expect(parentControl(row, mode)).not.toHaveAttribute('aria-invalid');
    });

    it('marks the switch, not the parent, with the parent off (the switch is mounted)', () => {
      // Mutation: controlInvalid marks the parent whenever the sub-bit is named.
      const { container } = renderGrid({ mode, value: 0n, invalidBits: SUB });
      expect(getSub()).toHaveAttribute('aria-invalid', 'true');
      const row = rowOf(container, 'Mute Members');
      expect(row).toHaveClass('invalid');
      expect(parentControl(row, mode)).not.toHaveAttribute('aria-invalid');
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
      expect(getSub()).not.toHaveAttribute('aria-invalid');
    });

    it('marks a non-editor switch too', () => {
      // Mutation: invalid is dropped when the switch is disabled.
      renderGrid({ mode, value: SUB, invalidBits: SUB, anyRankEditable: false });
      expect(getSub()).toHaveAttribute('aria-invalid', 'true');
    });

    it('marks no row when nothing is named', () => {
      // Mutation: rows are marked invalid unconditionally.
      const { container } = renderGrid({ mode, value: MUTE_MEMBERS });
      expect(container.querySelector('.permission-row.invalid')).toBeNull();
      expect(getSub()).not.toHaveAttribute('aria-invalid');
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
      const sub = getSub();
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

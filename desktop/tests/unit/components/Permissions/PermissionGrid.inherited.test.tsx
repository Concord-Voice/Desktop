// The override grid's inherited line (voice-any-rank spec §3.2).
//
// Each test names, in its first comment line, the production mutation that turns it red.
import { render, screen } from '../../../test-utils';

vi.mock('@/renderer/components/Permissions/PermissionGrid.css', () => ({}));

import PermissionGrid, {
  type InheritedState,
} from '@/renderer/components/Permissions/PermissionGrid';
import { MUTE_MEMBERS, MUTE_MEMBERS_ANY_RANK } from '@/renderer/utils/policy/permissions';

interface Options {
  mode?: 'role' | 'override';
  allow?: bigint;
  deny?: bigint;
  inherited?: InheritedState;
  anyRankEnabled?: boolean;
}

function renderGrid(o: Options) {
  return render(
    <PermissionGrid
      value={o.allow ?? 0n}
      onChange={vi.fn()}
      mode={o.mode ?? 'override'}
      deny={o.deny ?? 0n}
      onDenyChange={vi.fn()}
      anyRankEnabled={o.anyRankEnabled ?? true}
      inherited={o.inherited}
    />
  );
}

const group = () => screen.getByRole('radiogroup', { name: 'Mute Members' });
const known = (without: bigint): InheritedState => ({ status: 'known', without });
const lineOf = () => {
  const id = group()
    .getAttribute('aria-describedby')
    ?.split(' ')
    .find((i) => i.endsWith('-inherited'));
  return id ? document.getElementById(id) : null;
};

describe('PermissionGrid inherited line', () => {
  it('shows Allowed on an Inherit row, with the glyph hidden from assistive tech', () => {
    // Mutation: the glyph loses aria-hidden, or the word is read from the wrong bit.
    renderGrid({ inherited: known(MUTE_MEMBERS) });
    const line = lineOf() as HTMLElement;
    expect(line).toHaveTextContent('✓ Allowed');
    expect(line.querySelector('[aria-hidden="true"]')).toHaveTextContent('✓');
    expect(line).not.toHaveTextContent('any rank');
  });

  it('shows Denied on an Inherit row when the bit is not inherited', () => {
    // Mutation: the Denied branch is inverted.
    renderGrid({ inherited: known(0n) });
    const line = lineOf() as HTMLElement;
    expect(line).toHaveTextContent('✕ Denied');
    expect(line.querySelector('[aria-hidden="true"]')).toHaveTextContent('✕');
  });

  it('adds ", any rank" only when the parent and the sub-bit are both inherited and any rank is enabled', () => {
    // Mutation: the suffix tests the sub-bit alone, or ignores anyRankEnabled.
    const both = renderGrid({ inherited: known(MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK) });
    expect(lineOf()).toHaveTextContent('Allowed, any rank');
    both.unmount();

    const parentOnly = renderGrid({ inherited: known(MUTE_MEMBERS) });
    expect(lineOf()).not.toHaveTextContent('any rank');
    parentOnly.unmount();

    const subOnly = renderGrid({ inherited: known(MUTE_MEMBERS_ANY_RANK) });
    expect(lineOf()).toHaveTextContent('Denied');
    expect(lineOf()).not.toHaveTextContent('any rank');
    subOnly.unmount();

    renderGrid({ inherited: known(MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK), anyRankEnabled: false });
    expect(lineOf()).not.toHaveTextContent('any rank');
  });

  it.each([
    ['Allow', { allow: MUTE_MEMBERS }, MUTE_MEMBERS, 'Without this override: Allowed'],
    ['Allow', { allow: MUTE_MEMBERS }, 0n, 'Without this override: Denied'],
    ['Deny', { deny: MUTE_MEMBERS }, MUTE_MEMBERS, 'Without this override: Allowed'],
    ['Deny', { deny: MUTE_MEMBERS }, 0n, 'Without this override: Denied'],
  ])('on an %s row says what it would be without the override', (_n, state, without, text) => {
    // Mutation: Allow/Deny rows render the Inherit form, or drop the prefix.
    renderGrid({ ...state, inherited: known(without) });
    const line = lineOf() as HTMLElement;
    expect(line).toHaveTextContent(text);
    expect(line.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it('says the value is unavailable', () => {
    // Mutation: unavailable falls through to a Denied guess.
    renderGrid({ inherited: { status: 'unavailable' } });
    expect(lineOf()).toHaveTextContent('Inherited value unavailable');
    expect(screen.queryByText(/Denied/)).toBeNull();
  });

  it('renders no line without the prop', () => {
    // Mutation: the line renders for an absent prop.
    renderGrid({});
    expect(document.querySelector('.permission-inherited')).toBeNull();
    expect(group().getAttribute('aria-describedby')).not.toMatch(/inherited/);
  });

  it('renders no line in role mode', () => {
    // Mutation: the mode === override guard is dropped.
    renderGrid({ mode: 'role', inherited: known(MUTE_MEMBERS) });
    expect(document.querySelector('.permission-inherited')).toBeNull();
  });

  it('puts the line id in the radio group aria-describedby, every id resolving', () => {
    // Mutation: the inherited id is not added to describedBy.
    renderGrid({ inherited: known(MUTE_MEMBERS) });
    const ids = (group().getAttribute('aria-describedby') as string).split(' ');
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(ids.every((i) => document.getElementById(i) !== null)).toBe(true);
    expect(lineOf()).toHaveTextContent('Allowed');
  });
});

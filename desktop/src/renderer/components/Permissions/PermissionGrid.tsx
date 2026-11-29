import React, { useCallback, useId, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import {
  ANY_RANK_PERMISSIONS,
  PERMISSION_CATEGORIES,
  type AnyRankInfo,
  type PermissionCategory,
  type PermissionInfo,
} from '../../utils/policy/permissions';
import './PermissionGrid.css';

interface PermissionGridProps {
  value: bigint;
  onChange: (newValue: bigint) => void;
  disabled?: boolean;
  mode?: 'role' | 'override';
  deny?: bigint;
  onDenyChange?: (newDeny: bigint) => void;
  /** The groups to render. The override editor passes its channel catalog (#326). */
  categories?: PermissionCategory[];
  /**
   * Bits a refusal named: their rows are marked invalid in both modes (#326 spec §7),
   * and so is a shown "any rank" switch whose bit is named.
   */
  invalidBits?: bigint;
  /**
   * The server understands the "any rank" sub-permissions (`voice_any_rank`). Only
   * then does a row with `anyRank` show its sub-toggle (voice-any-rank spec §3.1).
   */
  anyRankEnabled?: boolean;
  /**
   * The viewer is the Owner or an Administrator, the only ones who may change
   * the "any rank" bits (Security#71). Otherwise each sub-toggle shows its
   * stored state, disabled, with a note saying why.
   */
  anyRankEditable?: boolean;
  /**
   * Override mode: the selected target's value without its override, for the
   * line under each row (voice-any-rank spec §3.2). The host reads it from the
   * server; absent, the rows carry no line.
   */
  inherited?: InheritedState;
}

/**
 * What the server said a target holds without its override: `known` carries the
 * bits, and `unavailable` is anything it has not answered (loading, an error, a
 * server without the read). Never a guess or a client-side fold.
 */
export type InheritedState =
  { readonly status: 'unavailable' } | { readonly status: 'known'; readonly without: bigint };

type OverrideState = 'allow' | 'neutral' | 'deny';

/** Icon and word for each option, so the state never rests on colour alone. */
const OVERRIDE_OPTIONS: readonly { state: OverrideState; icon: string; label: string }[] = [
  { state: 'allow', icon: '✓', label: 'Allow' },
  { state: 'neutral', icon: '–', label: 'Inherit' },
  { state: 'deny', icon: '✕', label: 'Deny' },
];

/** The id of a `dangerous` row's note, which the control that turns the bit on points at. */
function noteIdFor(base: string, perm: PermissionInfo): string | undefined {
  return perm.dangerous ? `${base}-${perm.key}` : undefined;
}

/**
 * Said on every `dangerous` row in both modes (#3456 §3.7). The grid edits a
 * role, not the viewer's own grants, so it never masks or disables a control:
 * which bits a server gates is the server's decision, answered when a save is
 * sent.
 */
const MFA_NOTE = 'Turning this on needs MFA confirmation on servers that enforce MFA.';

/** The override editor's addition to an "any rank" helper: off is not a deny. */
const ANY_RANK_OVERRIDE_NOTE = 'Off follows the role; it never denies.';

const ANY_RANK_NOT_EDITABLE = 'Only the Owner or an Administrator can change this.';

/**
 * What a row's "any rank" flag does while its parent is off (role) or not Allow
 * (override): nothing, whether it is set or not (Security#71).
 */
function anyRankEffectOf(
  perm: PermissionInfo,
  anyRank: AnyRankInfo,
  mode: 'role' | 'override',
  set: boolean
): string {
  const when = mode === 'override' ? `${perm.label} is set to Allow` : `${perm.label} is on`;
  return set
    ? `${anyRank.label} is set. It takes effect only while ${when}.`
    : `Takes effect only while ${when}.`;
}

const INHERITED_UNAVAILABLE = 'Inherited value unavailable';

function getOverrideState(allow: bigint, deny: bigint, bit: bigint): OverrideState {
  // Deny takes precedence over allow if both bits are set (matches SBAC semantics)
  if ((deny & bit) !== 0n) return 'deny';
  if ((allow & bit) !== 0n) return 'allow';
  return 'neutral';
}

/**
 * A row's inherited line (spec §3.2). Inherit shows the value the row resolves
 * to, behind a glyph a screen reader skips; Allow or Deny shows what removing
 * the row's choice would leave. The "any rank" suffix needs both bits.
 */
function inheritedLineOf(
  inherited: InheritedState,
  state: OverrideState,
  bit: bigint,
  anyRank: AnyRankInfo | undefined
): React.ReactNode {
  if (inherited.status === 'unavailable') return INHERITED_UNAVAILABLE;
  const allowed = (inherited.without & bit) !== 0n;
  const word = allowed ? 'Allowed' : 'Denied';
  if (state !== 'neutral') return `Without this override: ${word}`;
  const anyRankToo = allowed && anyRank !== undefined && (inherited.without & anyRank.bit) !== 0n;
  return (
    <>
      <span aria-hidden="true">{allowed ? '✓' : '✕'}</span> {word}
      {anyRankToo && ', any rank'}
    </>
  );
}

interface OverrideControlProps {
  state: OverrideState;
  labelId: string;
  describedBy: string;
  disabled: boolean;
  invalid: boolean;
  onSelect: (state: OverrideState) => void;
}

/**
 * The WAI-ARIA radio group pattern (#326 spec §8): one Tab stop per row, on the
 * checked option, and the arrow keys, Home and End move focus and selection
 * together.
 */
const OverrideControl: React.FC<OverrideControlProps> = ({
  state,
  labelId,
  describedBy,
  disabled,
  invalid,
  onSelect,
}) => {
  const optionsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const checkedIndex = OVERRIDE_OPTIONS.findIndex((o) => o.state === state);

  const select = (index: number) => {
    onSelect(OVERRIDE_OPTIONS[index].state);
    optionsRef.current[index]?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const count = OVERRIDE_OPTIONS.length;
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (checkedIndex + 1) % count;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      next = (checkedIndex + count - 1) % count;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = count - 1;
    if (next === null || disabled) return;
    e.preventDefault();
    select(next);
  };

  return (
    <div
      role="radiogroup"
      className="permission-tristate"
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      aria-invalid={invalid || undefined}
    >
      {OVERRIDE_OPTIONS.map((option, index) => {
        const checked = option.state === state;
        // `allow-active`, `neutral-active`, `deny-active`: the contrast ratchet
        // pins these names, so they must not change.
        const className = checked
          ? `permission-tristate-btn ${option.state}-active`
          : 'permission-tristate-btn';
        return (
          <button
            key={option.state}
            ref={(el) => {
              optionsRef.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            className={className}
            onClick={() => select(index)}
            onKeyDown={handleKeyDown}
          >
            <span aria-hidden="true">{option.icon}</span>
            {option.label}
          </button>
        );
      })}
    </div>
  );
};

interface PermissionSwitchProps {
  checked: boolean;
  onToggle: () => void;
  /** The 28x16 size, used by the "any rank" sub-toggle. */
  small?: boolean;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  invalid: boolean;
  disabled: boolean;
}

/**
 * A pill switch: Space or Enter toggles it, like a click. Disabled, it stays
 * focusable (`aria-disabled`) and a click or key does nothing.
 */
const PermissionSwitch: React.FC<PermissionSwitchProps> = ({
  checked,
  onToggle,
  small = false,
  label,
  labelledBy,
  describedBy,
  invalid,
  disabled,
}) => (
  <div
    className={`permission-toggle${small ? ' small' : ''}${checked ? ' active' : ''}`}
    onClick={() => {
      if (!disabled) onToggle();
    }}
    role="switch"
    aria-checked={checked}
    aria-label={label}
    aria-labelledby={labelledBy}
    aria-describedby={describedBy}
    aria-invalid={invalid || undefined}
    aria-disabled={disabled || undefined}
    tabIndex={0}
    onKeyDown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!disabled) onToggle();
      }
    }}
  >
    <div className="permission-toggle-knob" />
  </div>
);

/** What the grid's live region last said; `seq` re-announces a repeated sentence. */
interface Announcement {
  text: string;
  seq: number;
}

const PermissionGrid: React.FC<PermissionGridProps> = ({
  value,
  onChange,
  disabled = false,
  mode = 'role',
  deny = 0n,
  onDenyChange,
  categories = PERMISSION_CATEGORIES,
  invalidBits = 0n,
  anyRankEnabled = false,
  anyRankEditable = false,
  inherited,
}) => {
  const noteBaseId = useId();
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);

  const announce = useCallback((text: string) => {
    setAnnouncement((prev) => ({ text, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  /**
   * Says what a parent change did to its row's "any rank" flag when the flag is
   * set (Security#71): it has no effect once the parent leaves on or Allow, and
   * is in effect again when it returns. Only while the grid offers the
   * sub-toggle; focus stays where it was.
   */
  const announceAnyRank = useCallback(
    (perm: PermissionInfo, wasOn: boolean, isOn: boolean) => {
      const anyRank = perm.anyRank;
      if (!anyRankEnabled || !anyRank || wasOn === isOn || (value & anyRank.bit) === 0n) return;
      const off = mode === 'override' ? "isn't set to Allow" : 'is off';
      announce(
        isOn
          ? `${anyRank.label} is in effect.`
          : `${anyRank.label} stays set but has no effect while ${perm.label} ${off}.`
      );
    },
    [anyRankEnabled, announce, value, mode]
  );

  /**
   * Toggles one bit in `value` (the allow mask in override mode); deny is never
   * touched. An "any rank" bit changes only for the Owner or an Administrator,
   * whatever the switch's own state (Security#71).
   */
  const handleToggle = useCallback(
    (bit: bigint) => {
      if (disabled) return;
      if ((bit & ANY_RANK_PERMISSIONS) !== 0n && !anyRankEditable) return;
      const isSet = (value & bit) !== 0n;
      onChange(isSet ? value & ~bit : value | bit);
    },
    [value, onChange, disabled, anyRankEditable]
  );

  /**
   * The parent alone: it never changes its "any rank" flag, which only has no
   * effect while the parent is off (Security#71).
   */
  const handleRoleToggle = useCallback(
    (perm: PermissionInfo) => {
      if (disabled) return;
      const isSet = (value & perm.bit) !== 0n;
      onChange(isSet ? value & ~perm.bit : value | perm.bit);
      announceAnyRank(perm, isSet, !isSet);
    },
    [value, onChange, disabled, announceAnyRank]
  );

  const handleOverride = useCallback(
    (perm: PermissionInfo, state: OverrideState) => {
      if (disabled) return;
      const wasAllowed = getOverrideState(value, deny, perm.bit) === 'allow';

      // Clear the bit from both allow and deny first; every other bit,
      // including the row's "any rank" flag and ones this client has no row for,
      // is left as it was. The flag lives only in allow, whatever the parent's
      // state, and has effect only while the parent is Allow (Security#71).
      let newAllow = value & ~perm.bit;
      let newDeny = deny & ~perm.bit;

      if (state === 'allow') {
        newAllow = newAllow | perm.bit;
      } else if (state === 'deny') {
        newDeny = newDeny | perm.bit;
      }

      onChange(newAllow);
      onDenyChange?.(newDeny);
      announceAnyRank(perm, wasAllowed, state === 'allow');
    },
    [value, deny, onChange, onDenyChange, disabled, announceAnyRank]
  );

  /**
   * The row's "any rank" sub-toggle: a second block after the parent control, so
   * it follows the parent in Tab and reading order, laid out under the label. It
   * shows whenever the grid offers the option and always reflects the flag. Only
   * the Owner or an Administrator can change it, with the parent in any state
   * (Security#71); notes under the helper say who can, and what the flag does
   * while the parent is off (role) or not Allow (override).
   */
  const renderAnyRank = (
    perm: PermissionInfo,
    anyRank: AnyRankInfo,
    parentOn: boolean,
    invalid: boolean
  ) => {
    const baseId = `${noteBaseId}-${perm.key}-any-rank`;
    const set = (value & anyRank.bit) !== 0n;
    const whoId = anyRankEditable ? undefined : `${baseId}-who`;
    const effect = parentOn ? null : anyRankEffectOf(perm, anyRank, mode, set);
    const effectId = effect === null ? undefined : `${baseId}-effect`;
    return (
      <div className="permission-any-rank">
        <div className="permission-any-rank-control">
          <PermissionSwitch
            small
            checked={set}
            onToggle={() => handleToggle(anyRank.bit)}
            labelledBy={`${baseId}-label`}
            describedBy={[`${baseId}-helper`, whoId, effectId, `${baseId}-note`]
              .filter(Boolean)
              .join(' ')}
            invalid={invalid}
            disabled={disabled || !anyRankEditable}
          />
          <span className="permission-any-rank-label" id={`${baseId}-label`}>
            {anyRank.label}
          </span>
        </div>
        <span className="permission-any-rank-helper" id={`${baseId}-helper`}>
          {mode === 'override' ? `${anyRank.helper} ${ANY_RANK_OVERRIDE_NOTE}` : anyRank.helper}
        </span>
        {whoId !== undefined && (
          <span className="permission-any-rank-note" id={whoId}>
            {ANY_RANK_NOT_EDITABLE}
          </span>
        )}
        {effect !== null && (
          <span className="permission-any-rank-note" id={effectId}>
            {effect}
          </span>
        )}
        <span className="permission-mfa-note" id={`${baseId}-note`}>
          <ShieldAlert size={14} aria-hidden="true" />
          <span>{MFA_NOTE}</span>
        </span>
      </div>
    );
  };

  return (
    <div className="permission-grid">
      {categories.map((category) => (
        <div className="permission-category" key={category.name}>
          <div className="permission-category-header">{category.name}</div>
          {category.note && <div className="permission-category-note">{category.note}</div>}
          {category.permissions.map((perm) => {
            const labelId = `${noteBaseId}-${perm.key}-label`;
            const descId = `${noteBaseId}-${perm.key}-desc`;
            const noteId = noteIdFor(noteBaseId, perm);
            const inheritedId = `${noteBaseId}-${perm.key}-inherited`;
            const overrideState = getOverrideState(value, deny, perm.bit);
            const parentOn =
              mode === 'override' ? overrideState === 'allow' : (value & perm.bit) !== 0n;
            const anyRank = anyRankEnabled ? perm.anyRank : undefined;
            const anyRankInvalid =
              perm.anyRank !== undefined && (invalidBits & perm.anyRank.bit) !== 0n;
            // A named sub-bit whose switch is not shown marks the parent control,
            // so a refusal always leaves something in the row to focus.
            const controlInvalid =
              (invalidBits & perm.bit) !== 0n || (anyRankInvalid && anyRank === undefined);
            const invalid = controlInvalid || anyRankInvalid;
            const inheritedLine =
              mode === 'override' && inherited
                ? inheritedLineOf(inherited, overrideState, perm.bit, anyRank)
                : null;
            return (
              <div
                className={`permission-row${disabled ? ' disabled' : ''}${invalid ? ' invalid' : ''}`}
                key={perm.key}
              >
                <div className="permission-info">
                  <span className="permission-label" id={labelId}>
                    {perm.label}
                  </span>
                  <span className="permission-description" id={descId}>
                    {perm.description}
                  </span>
                  {perm.dangerous && (
                    <span className="permission-mfa-note" id={noteId}>
                      <ShieldAlert size={14} aria-hidden="true" />
                      <span>{MFA_NOTE}</span>
                    </span>
                  )}
                  {/* Read when the user reaches the row: no live region. */}
                  {inheritedLine !== null && (
                    <span className="permission-inherited" id={inheritedId}>
                      {inheritedLine}
                    </span>
                  )}
                </div>
                {mode === 'override' ? (
                  <OverrideControl
                    state={overrideState}
                    labelId={labelId}
                    describedBy={[descId, noteId, inheritedLine === null ? undefined : inheritedId]
                      .filter(Boolean)
                      .join(' ')}
                    disabled={disabled}
                    invalid={controlInvalid}
                    onSelect={(state) => handleOverride(perm, state)}
                  />
                ) : (
                  <PermissionSwitch
                    checked={parentOn}
                    onToggle={() => handleRoleToggle(perm)}
                    label={perm.label}
                    describedBy={noteId}
                    invalid={controlInvalid}
                    disabled={disabled}
                  />
                )}
                {anyRank && renderAnyRank(perm, anyRank, parentOn, anyRankInvalid)}
              </div>
            );
          })}
        </div>
      ))}
      <div className="permission-grid-live" role="status" aria-live="polite">
        {announcement && <span key={announcement.seq}>{announcement.text}</span>}
      </div>
    </div>
  );
};

export default PermissionGrid;

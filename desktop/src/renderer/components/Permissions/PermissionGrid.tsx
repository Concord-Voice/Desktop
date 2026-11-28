import React, { useCallback, useId, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import {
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
   * and so is a mounted "any rank" switch whose bit is named.
   */
  invalidBits?: bigint;
  /**
   * The server understands the "any rank" sub-permissions (`voice_any_rank`). Only
   * then does a row with `anyRank` show its sub-toggle (voice-any-rank spec §3.1).
   */
  anyRankEnabled?: boolean;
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

/** A pill switch: Space or Enter toggles it, like a click. */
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
    onClick={onToggle}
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
        onToggle();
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
  inherited,
}) => {
  const noteBaseId = useId();
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);

  const announce = useCallback((text: string) => {
    setAnnouncement((prev) => ({ text, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  /**
   * Says what happened to a row's sub-toggle when its parent changed (spec §3.1).
   * Only while the grid offers the sub-toggle; focus stays where it was.
   */
  const announceAnyRank = useCallback(
    (anyRank: AnyRankInfo | undefined, wasOn: boolean, isOn: boolean) => {
      if (!anyRankEnabled || !anyRank || wasOn === isOn) return;
      if (isOn) announce(`${anyRank.label} option available`);
      else if ((value & anyRank.bit) !== 0n) announce(`${anyRank.label} turned off`);
    },
    [anyRankEnabled, announce, value]
  );

  /** Toggles one bit in `value` (the allow mask in override mode); deny is never touched. */
  const handleToggle = useCallback(
    (bit: bigint) => {
      if (disabled) return;
      const isSet = (value & bit) !== 0n;
      onChange(isSet ? value & ~bit : value | bit);
    },
    [value, onChange, disabled]
  );

  const handleRoleToggle = useCallback(
    (perm: PermissionInfo) => {
      if (disabled) return;
      const isSet = (value & perm.bit) !== 0n;
      // The sub-bit goes either way: turning the parent off never leaves it alone,
      // and turning the parent on starts it off (spec §3.1). Without the
      // capability the bit is not ours to change (spec D16).
      const anyRankBit = anyRankEnabled ? (perm.anyRank?.bit ?? 0n) : 0n;
      onChange((isSet ? value & ~perm.bit : value | perm.bit) & ~anyRankBit);
      announceAnyRank(perm.anyRank, isSet, !isSet);
    },
    [value, onChange, disabled, anyRankEnabled, announceAnyRank]
  );

  const handleOverride = useCallback(
    (perm: PermissionInfo, state: OverrideState) => {
      if (disabled) return;
      const wasAllowed = getOverrideState(value, deny, perm.bit) === 'allow';
      const anyRankBit = anyRankEnabled ? (perm.anyRank?.bit ?? 0n) : 0n;

      // Clear the bit from both allow and deny first; every other bit,
      // including ones this client has no row for, is left as it was. The
      // sub-bit lives only in allow beside an allowed parent (spec §3.1): it
      // stays only while Allow stays Allow, so it starts off, is never sent
      // alone, and is never denied.
      const keepsAnyRank = wasAllowed && state === 'allow';
      let newAllow = value & ~perm.bit & ~(keepsAnyRank ? 0n : anyRankBit);
      let newDeny = deny & ~perm.bit & ~anyRankBit;

      if (state === 'allow') {
        newAllow = newAllow | perm.bit;
      } else if (state === 'deny') {
        newDeny = newDeny | perm.bit;
      }

      onChange(newAllow);
      onDenyChange?.(newDeny);
      announceAnyRank(perm.anyRank, wasAllowed, state === 'allow');
    },
    [value, deny, onChange, onDenyChange, disabled, anyRankEnabled, announceAnyRank]
  );

  /**
   * The row's "any rank" sub-toggle: a second block after the parent control, so
   * it follows the parent in Tab and reading order, laid out under the label. The
   * wrapper stays while the grid offers the option so its 150 ms expand can run;
   * the switch mounts only while the parent is on (role) or Allow (override).
   */
  const renderAnyRank = (
    perm: PermissionInfo,
    anyRank: AnyRankInfo,
    expanded: boolean,
    invalid: boolean
  ) => {
    const baseId = `${noteBaseId}-${perm.key}-any-rank`;
    return (
      <div className={`permission-any-rank${expanded ? ' expanded' : ''}`}>
        {expanded && (
          <div className="permission-any-rank-body">
            <div className="permission-any-rank-content">
              <div className="permission-any-rank-control">
                <PermissionSwitch
                  small
                  checked={(value & anyRank.bit) !== 0n}
                  onToggle={() => handleToggle(anyRank.bit)}
                  labelledBy={`${baseId}-label`}
                  describedBy={`${baseId}-helper ${baseId}-note`}
                  invalid={invalid}
                  disabled={disabled}
                />
                <span className="permission-any-rank-label" id={`${baseId}-label`}>
                  {anyRank.label}
                </span>
              </div>
              <span className="permission-any-rank-helper" id={`${baseId}-helper`}>
                {mode === 'override'
                  ? `${anyRank.helper} ${ANY_RANK_OVERRIDE_NOTE}`
                  : anyRank.helper}
              </span>
              <span className="permission-mfa-note" id={`${baseId}-note`}>
                <ShieldAlert size={14} aria-hidden="true" />
                <span>{MFA_NOTE}</span>
              </span>
            </div>
          </div>
        )}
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
            const anyRankMounted = anyRank !== undefined && parentOn;
            const anyRankInvalid =
              perm.anyRank !== undefined && (invalidBits & perm.anyRank.bit) !== 0n;
            // A named sub-bit whose switch is not mounted marks the parent control,
            // so a refusal always leaves something in the row to focus.
            const controlInvalid =
              (invalidBits & perm.bit) !== 0n || (anyRankInvalid && !anyRankMounted);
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

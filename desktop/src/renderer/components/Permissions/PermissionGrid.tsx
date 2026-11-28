import React, { useCallback, useId, useRef } from 'react';
import { ShieldAlert } from 'lucide-react';
import {
  PERMISSION_CATEGORIES,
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
  /** Bits a refusal named: their rows are marked invalid (#326 spec §7). */
  invalidBits?: bigint;
}

type OverrideState = 'allow' | 'neutral' | 'deny';

/** Icon and word for each option, so the state never rests on colour alone. */
const OVERRIDE_OPTIONS: readonly { state: OverrideState; icon: string; label: string }[] = [
  { state: 'allow', icon: '✓', label: 'Allow' },
  { state: 'neutral', icon: '–', label: 'Inherit' },
  { state: 'deny', icon: '✕', label: 'Deny' },
];

/** The existing state classes, kept because the contrast ratchet pins them. */
const ACTIVE_CLASS: Record<OverrideState, string> = {
  allow: 'allow-active',
  neutral: 'neutral-active',
  deny: 'deny-active',
};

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

function getOverrideState(allow: bigint, deny: bigint, bit: bigint): OverrideState {
  // Deny takes precedence over allow if both bits are set (matches SBAC semantics)
  if ((deny & bit) !== 0n) return 'deny';
  if ((allow & bit) !== 0n) return 'allow';
  return 'neutral';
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
        const className = checked
          ? `permission-tristate-btn ${ACTIVE_CLASS[option.state]}`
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

const PermissionGrid: React.FC<PermissionGridProps> = ({
  value,
  onChange,
  disabled = false,
  mode = 'role',
  deny = 0n,
  onDenyChange,
  categories = PERMISSION_CATEGORIES,
  invalidBits = 0n,
}) => {
  const noteBaseId = useId();

  const handleToggle = useCallback(
    (bit: bigint) => {
      if (disabled) return;
      const isSet = (value & bit) !== 0n;
      onChange(isSet ? value & ~bit : value | bit);
    },
    [value, onChange, disabled]
  );

  const handleOverride = useCallback(
    (bit: bigint, state: OverrideState) => {
      if (disabled) return;

      // Clear the bit from both allow and deny first; every other bit,
      // including ones this client has no row for, is left as it was.
      let newAllow = value & ~bit;
      let newDeny = deny & ~bit;

      if (state === 'allow') {
        newAllow = newAllow | bit;
      } else if (state === 'deny') {
        newDeny = newDeny | bit;
      }

      onChange(newAllow);
      onDenyChange?.(newDeny);
    },
    [value, deny, onChange, onDenyChange, disabled]
  );

  const renderRoleControl = (perm: PermissionInfo) => {
    const isActive = (value & perm.bit) !== 0n;
    return (
      <div
        className={`permission-toggle${isActive ? ' active' : ''}`}
        onClick={() => handleToggle(perm.bit)}
        role="switch"
        aria-checked={isActive}
        aria-label={perm.label}
        aria-describedby={noteIdFor(noteBaseId, perm)}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleToggle(perm.bit);
          }
        }}
      >
        <div className="permission-toggle-knob" />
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
            const invalid = (invalidBits & perm.bit) !== 0n;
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
                </div>
                {mode === 'override' ? (
                  <OverrideControl
                    state={getOverrideState(value, deny, perm.bit)}
                    labelId={labelId}
                    describedBy={noteId ? `${descId} ${noteId}` : descId}
                    disabled={disabled}
                    invalid={invalid}
                    onSelect={(state) => handleOverride(perm.bit, state)}
                  />
                ) : (
                  renderRoleControl(perm)
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
};

export default PermissionGrid;

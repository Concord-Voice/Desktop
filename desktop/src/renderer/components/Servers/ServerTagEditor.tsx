import React from 'react';
import { Lock } from 'lucide-react';
import type { ServerTag } from '../../types/server';
import ServerTagBadge from '../common/ServerTagBadge';
import {
  DEFAULT_SERVER_TAG_COLOR,
  DEFAULT_SERVER_TAG_ICON,
  SERVER_TAG_COLOR_PRESETS,
  SERVER_TAG_ICON_PRESETS,
  SERVER_TAG_MAX_RUNES,
  SERVER_TAG_MAX_UTF8_BYTES,
  countServerTagRunes,
  countServerTagUtf8Bytes,
} from '../../utils/ui/serverTagPresets';
import './ServerTagEditor.css';

export interface ServerTagEditorProps {
  /** Current saved tag on the server (used to show whether a tag exists to remove). */
  savedTag?: ServerTag | null;
  /** Draft tag currently shown in the editor, or `null` when cleared. */
  draft: ServerTag | null;
  /** True when the user has explicitly modified or cleared the tag in this form session. */
  dirty: boolean;
  /** Whether the server's tier allows configuring or editing a server tag (Mach 2+ / Self-Host). */
  allowServerTag: boolean;
  /** Whether the viewer has Manage Server permission. */
  canManageServer: boolean;
  /** True while a save request is in flight. */
  disabled?: boolean;
  /** Validation or server error for the server tag section. */
  error?: string;
  onChangeDraft: (next: ServerTag) => void;
  onRemoveTag: () => void;
}

const ServerTagEditor: React.FC<ServerTagEditorProps> = ({
  savedTag,
  draft,
  dirty,
  allowServerTag,
  canManageServer,
  disabled = false,
  error,
  onChangeDraft,
  onRemoveTag,
}) => {
  const editDisabled = disabled || !canManageServer || !allowServerTag;
  const textValue = draft?.text ?? '';
  const iconValue = draft?.icon ?? DEFAULT_SERVER_TAG_ICON;
  const colorValue = draft?.color ?? DEFAULT_SERVER_TAG_COLOR;
  const runeCount = countServerTagRunes(textValue);
  const byteCount = countServerTagUtf8Bytes(textValue);
  const canRemove =
    !disabled &&
    canManageServer &&
    (Boolean(savedTag) || Boolean(draft) || (!allowServerTag && !(dirty && draft === null)));

  const previewTag: ServerTag = {
    text: textValue || 'TAG',
    icon: iconValue,
    color: colorValue,
  };

  return (
    <div className="settings-section server-tag-editor" id="section-server-tag">
      <div className="server-tag-editor__header">
        <div>
          <h2 className="settings-section-title">Server Tag</h2>
          <p className="form-hint">
            A short badge shown on your server header and invites. Members can also opt in to wear
            it next to their name across Concord.
          </p>
        </div>
        <div className="server-tag-editor__preview" aria-live="polite">
          <span className="server-tag-editor__preview-label">Preview</span>
          <ServerTagBadge tag={previewTag} size="md" />
        </div>
      </div>

      {!allowServerTag && (
        <div className="server-tag-editor__lock-banner" role="note">
          <Lock size={14} aria-hidden="true" />
          <span>
            Server tags require <strong>Mach 2</strong> or higher. Saving other server settings will
            not clear a previously saved tag.
          </span>
        </div>
      )}

      {dirty && draft === null && (
        <div className="server-tag-editor__cleared-note" role="status">
          Server tag will be removed when you save changes.
        </div>
      )}

      <div className="form-group">
        <label htmlFor="server-tag-text-input" className="form-label">
          Tag Text
        </label>
        <input
          id="server-tag-text-input"
          type="text"
          className="form-input server-tag-editor__text-input"
          value={textValue}
          onChange={(e) =>
            onChangeDraft({
              text: e.target.value,
              icon: iconValue,
              color: colorValue,
            })
          }
          placeholder="e.g. APEX"
          maxLength={20}
          disabled={editDisabled}
          aria-describedby="server-tag-text-hint"
        />
        <span id="server-tag-text-hint" className="form-hint">
          {runeCount}/{SERVER_TAG_MAX_RUNES} characters ({byteCount}/{SERVER_TAG_MAX_UTF8_BYTES}{' '}
          UTF-8 bytes). 2–5 characters, no spaces or markup.
        </span>
      </div>

      <div className="form-group">
        <span className="form-label" id="server-tag-icon-label">
          Icon
        </span>
        <div
          className="server-tag-editor__icon-grid"
          role="group"
          aria-labelledby="server-tag-icon-label"
        >
          {SERVER_TAG_ICON_PRESETS.map(({ key, label, Icon }) => {
            const selected = iconValue === key;
            return (
              <button
                key={key}
                type="button"
                className={`server-tag-editor__icon-btn${selected ? ' is-selected' : ''}`}
                aria-label={label}
                aria-pressed={selected}
                title={label}
                disabled={editDisabled}
                onClick={() =>
                  onChangeDraft({
                    text: textValue,
                    icon: key,
                    color: colorValue,
                  })
                }
              >
                <Icon size={16} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </div>

      <div className="form-group">
        <span className="form-label" id="server-tag-color-label">
          Accent Color
        </span>
        <div
          className="server-tag-editor__color-grid"
          role="group"
          aria-labelledby="server-tag-color-label"
        >
          {SERVER_TAG_COLOR_PRESETS.map(({ key, label, swatch }) => {
            const selected = colorValue === key;
            return (
              <button
                key={key}
                type="button"
                className={`server-tag-editor__color-btn${selected ? ' is-selected' : ''}`}
                aria-label={label}
                aria-pressed={selected}
                title={label}
                disabled={editDisabled}
                style={{ '--swatch-color': swatch } as React.CSSProperties}
                onClick={() =>
                  onChangeDraft({
                    text: textValue,
                    icon: iconValue,
                    color: key,
                  })
                }
              />
            );
          })}
        </div>
      </div>

      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}

      {canRemove && (
        <div className="server-tag-editor__footer">
          <button
            type="button"
            className="server-tag-editor__remove-btn"
            onClick={onRemoveTag}
            disabled={disabled}
          >
            Remove Tag
          </button>
        </div>
      )}
    </div>
  );
};

export default ServerTagEditor;

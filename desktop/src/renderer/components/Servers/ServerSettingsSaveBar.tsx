import React from 'react';
import LoadingSpinner from '../Auth/LoadingSpinner';

export interface ServerSettingsSaveBarProps {
  dirty: boolean;
  isSubmitting: boolean;
  error?: string;
  successMessage: string | null;
  onReset: () => void;
  onSave: () => void;
}

/** The one save bar for every section that edits the server record. */
const ServerSettingsSaveBar: React.FC<ServerSettingsSaveBarProps> = ({
  dirty,
  isSubmitting,
  error,
  successMessage,
  onReset,
  onSave,
}) => (
  <div className={`server-settings-save-bar${dirty ? ' server-settings-save-bar--dirty' : ''}`}>
    {dirty && (
      <>
        {error ? (
          <span className="server-settings-save-bar__error" role="alert">
            {error}
          </span>
        ) : (
          <span className="server-settings-save-bar__text">You have unsaved changes.</span>
        )}
        <button
          type="button"
          className="server-settings-cancel-btn"
          aria-disabled={isSubmitting || undefined}
          onClick={() => {
            if (!isSubmitting) onReset();
          }}
        >
          Reset
        </button>
        {/* aria-disabled, never `disabled`: a disabled button drops focus to <body>. */}
        <button
          type="button"
          className="server-settings-submit-btn"
          aria-disabled={isSubmitting || undefined}
          onClick={() => {
            if (!isSubmitting) onSave();
          }}
        >
          {isSubmitting ? (
            <>
              Saving...
              <LoadingSpinner size="small" inline />
            </>
          ) : (
            'Save Changes'
          )}
        </button>
      </>
    )}
    {/* Always mounted: a live region announces a change only if it was there first. */}
    <output className="server-settings-save-bar__success">{successMessage ?? ''}</output>
  </div>
);

export default ServerSettingsSaveBar;

import React, { useState } from 'react';
import { Info, X } from 'lucide-react';
import { useAttachmentLimitSetting } from '../../stores/ui/clientConfigStore';
import { formatLimitBytes } from '../../utils/policy/entitlementLimits';
import './UpdateBanner.css';

const DISMISSED_KEY = 'concord:server-settings-notice-dismissed';

/** One sentence per operator-changed setting this build knows, or undefined when
 *  the server uses the defaults. Settings > Subscription repeats it for good. */
export function useServerSettingsCopy(): string | undefined {
  const upload = useAttachmentLimitSetting();
  if (!upload) return undefined;
  return (
    `This server sets its own file size limit: ${formatLimitBytes(upload.value)} per file. ` +
    `The default is ${formatLimitBytes(upload.default)}.`
  );
}

/**
 * Tells everyone on a self-hosted server that its operator changed a default they
 * would notice. Shown from the sign-in screen on, until dismissed. The dismissal
 * stores the sentence itself, so a new value brings the notice back. Each server
 * view has its own localStorage, so one server never silences another.
 *
 * The <output> stays mounted while empty so a sentence that arrives later is
 * announced (the AttachmentNotice live-region pattern).
 */
const ServerSettingsNotice: React.FC = () => {
  const copy = useServerSettingsCopy();
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY));

  return (
    <output className="server-settings-notice">
      {copy !== undefined && copy !== dismissed && (
        <span className="update-banner">
          <span className="update-banner__icon">
            <Info size={16} aria-hidden="true" />
          </span>
          <span className="update-banner__text">{copy}</span>
          <button
            type="button"
            className="update-banner__btn dismiss"
            aria-label="Dismiss"
            onClick={() => {
              localStorage.setItem(DISMISSED_KEY, copy);
              setDismissed(copy);
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </span>
      )}
    </output>
  );
};

export default ServerSettingsNotice;

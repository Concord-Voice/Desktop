import React, { useDeferredValue, useRef, useState } from 'react';
import { Info, X } from 'lucide-react';
import { getApiBase } from '../../services/system/runtimeServerBase';
import { useAttachmentLimitSetting } from '../../stores/ui/clientConfigStore';
import { formatLimitBytes } from '../../utils/policy/entitlementLimits';
import { focusTargetAfter } from '../../utils/ui/focusTargetAfter';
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
 * stores the server and the exact values, so a change on either brings it back.
 *
 * The <output> is always mounted, and its first render is empty, so the sentence
 * is announced even when it is already known (the AttachmentNotice live region).
 */
const ServerSettingsNotice: React.FC = () => {
  const upload = useAttachmentLimitSetting();
  const copy = useDeferredValue(useServerSettingsCopy(), undefined);
  const key = `${getApiBase()} ${upload?.value}/${upload?.default}`;
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY));
  const rootRef = useRef<HTMLOutputElement>(null);

  const handleDismiss = () => {
    if (rootRef.current) focusTargetAfter(rootRef.current)?.focus();
    localStorage.setItem(DISMISSED_KEY, key);
    setDismissed(key);
  };

  return (
    <output ref={rootRef} className="server-settings-notice">
      {copy !== undefined && key !== dismissed && (
        <span className="update-banner">
          <span className="update-banner__icon">
            <Info size={16} aria-hidden="true" />
          </span>
          <span className="update-banner__text">{copy}</span>
          <button
            type="button"
            className="update-banner__btn dismiss"
            aria-label="Dismiss"
            onClick={handleDismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </span>
      )}
    </output>
  );
};

export default ServerSettingsNotice;

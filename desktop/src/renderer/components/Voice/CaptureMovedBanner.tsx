import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Info } from 'lucide-react';
import { useVoiceStore } from '../../stores/voice/voiceStore';
import { CAPTURE_LEASE_COPY } from '../../services/voice/captureLeaseClient';
import { focusTargetAfter } from '../../utils/ui/focusTargetAfter';
import './CaptureMovedBanner.css';

// T0 row 7 (`BANNER_VISIBILITY_SIGNAL = 'visibilityState'`): a backgrounded connection's
// document reports `hidden` and receives `visibilitychange`, so text written while hidden
// would be announced into a document nobody is reading.
function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

function isDocumentVisible(): boolean {
  return document.visibilityState === 'visible';
}

/** Mounted only while the notice is set, so each notice starts with empty text. */
const CaptureMovedBannerBody: React.FC = () => {
  const visible = useSyncExternalStore(subscribeVisibility, isDocumentVisible);
  const [shown, setShown] = useState(false);
  const rootRef = useRef<HTMLOutputElement>(null);

  // #3394 pattern: the region is in the tree empty, and the text arrives one frame after
  // the document is visible. Latched, so hiding the document again does not clear it.
  // A `cancelled` flag rather than cancelAnimationFrame, which jsdom does not implement.
  useEffect(() => {
    if (!visible || shown) return undefined;
    let cancelled = false;
    requestAnimationFrame(() => {
      if (!cancelled) setShown(true);
    });
    return () => {
      cancelled = true;
    };
  }, [visible, shown]);

  const handleDismiss = () => {
    // Captured before the banner unmounts, so DOM order is still the banner's own.
    const banner = rootRef.current;
    const target = banner ? focusTargetAfter(banner) : null;
    target?.focus();
    useVoiceStore.getState().setCaptureMovedNotice(false);
  };

  return (
    <output ref={rootRef} className="capture-moved-banner">
      <span className="capture-moved-banner__message">
        <Info size={16} aria-hidden="true" className="capture-moved-banner__glyph" />
        <span className="capture-moved-banner__text">{shown ? CAPTURE_LEASE_COPY.banner : ''}</span>
      </span>
      <button type="button" className="capture-moved-banner__dismiss" onClick={handleDismiss}>
        {CAPTURE_LEASE_COPY.dismiss}
      </button>
    </output>
  );
};

/**
 * Shown after a `moved` revocation ended this connection's call (#87 §3.8). App mounts it
 * directly after UpdateBanner, outside the PiP window. No timer: it stays until dismissed,
 * a granted join clears it, or the account changes.
 */
const CaptureMovedBanner: React.FC = () => {
  const notice = useVoiceStore((s) => s.captureMovedNotice);
  return notice ? <CaptureMovedBannerBody /> : null;
};

export default CaptureMovedBanner;

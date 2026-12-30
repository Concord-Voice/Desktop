import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCodeCanvas from './QRCodeCanvas';
import { copyText } from '../../utils/ui/clipboard';

/** How long the key stays on screen before it is covered. */
const KEY_VISIBLE_MS = 60_000;

interface TOTPSetupKeyProps {
  secret: string;
  otpauthUrl: string;
  qrLabel: string;
}

function maskSecret(secret: string): string {
  if (secret.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(secret.length - 4, 16))}${secret.slice(-4)}`;
}

function windowInBackground(): boolean {
  return document.hidden || !document.hasFocus();
}

/**
 * Empties the clipboard. Outside the desktop app a page may write to the
 * clipboard only while focused, so a refused write is tried once more on return.
 */
function clearClipboard(): void {
  void copyText('').then(({ success }) => {
    if (success) return;
    globalThis.addEventListener('focus', () => void copyText(''), { once: true });
  });
}

/**
 * An authenticator app's QR code and setup key. The host mounts this only while
 * it holds the key, so unmounting is the end of the key's life: that is when a
 * copied key is cleared from the clipboard.
 *
 * Leaving the window covers the key but clears nothing, because the person
 * leaves in order to paste it into an authenticator app.
 */
export const TOTPSetupKey: React.FC<TOTPSetupKeyProps> = ({ secret, otpauthUrl, qrLabel }) => {
  // The answer can land while another window is in front, so it may open covered.
  const [covered, setCovered] = useState(windowInBackground);
  const [plain, setPlain] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const copiedRef = useRef(false);
  const mountedRef = useRef(false);

  const cover = useCallback(() => {
    setCovered(true);
    setPlain(false);
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) cover();
    };
    globalThis.addEventListener('blur', cover);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      globalThis.removeEventListener('blur', cover);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [cover]);

  useEffect(() => {
    if (covered) return;
    const timeout = globalThis.setTimeout(cover, KEY_VISIBLE_MS);
    return () => globalThis.clearTimeout(timeout);
  }, [covered, cover]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedRef.current) {
        copiedRef.current = false;
        clearClipboard();
      }
    };
  }, []);

  useEffect(() => {
    if (!copyStatus) return;
    const timeout = globalThis.setTimeout(() => setCopyStatus(''), 4000);
    return () => globalThis.clearTimeout(timeout);
  }, [copyStatus]);

  const handleCopy = async () => {
    const { success } = await copyText(secret);
    if (!mountedRef.current) {
      // The key was wiped while the write was running.
      if (success) clearClipboard();
      return;
    }
    if (success) copiedRef.current = true;
    setCopyStatus(success ? 'Setup key copied.' : 'Could not copy the setup key.');
  };

  return (
    <div className="mfa-setup-key">
      {covered ? (
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          onClick={() => setCovered(false)}
        >
          Show setup key
        </button>
      ) : (
        <>
          <div className="mfa-qr-container">
            <QRCodeCanvas value={otpauthUrl} ariaLabel={qrLabel} />
          </div>
          <div className="mfa-secret-row">
            <code className="mfa-secret-code" data-testid="totp-setup-key">
              {plain ? secret : maskSecret(secret)}
            </code>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => setPlain((shown) => !shown)}
            >
              {plain ? 'Hide' : 'Show'}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => void handleCopy()}
            >
              Copy
            </button>
          </div>
        </>
      )}
      <output className="mfa-modal-hint">
        {copyStatus || (covered ? 'The setup key is hidden for your security.' : '')}
      </output>
    </div>
  );
};

export default TOTPSetupKey;

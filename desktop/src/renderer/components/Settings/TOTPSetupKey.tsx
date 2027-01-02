import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCodeCanvas from './QRCodeCanvas';
import { copyText, readText } from '../../utils/ui/clipboard';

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
 * Empties the clipboard unless it is known to hold something other than
 * `secret`. Only the desktop app looks first: a browser would ask the person
 * for permission. A write is refused while another window or connection is in
 * front, so a refused one is tried again on return.
 */
async function clearClipboard(secret: string): Promise<void> {
  if (globalThis.electron) {
    const held = await readText();
    if (held.success && held.text !== secret) return;
  }
  const { success } = await copyText('');
  if (success) return;
  globalThis.addEventListener('focus', () => void clearClipboard(secret), { once: true });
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
  const rootRef = useRef<HTMLDivElement>(null);
  const moveFocusRef = useRef(false);

  const cover = useCallback(() => {
    moveFocusRef.current = rootRef.current?.contains(document.activeElement) ?? false;
    setCovered(true);
    setPlain(false);
  }, []);

  // Covering or showing the key removes the button that had focus.
  useEffect(() => {
    if (!moveFocusRef.current) return;
    moveFocusRef.current = false;
    rootRef.current?.querySelector('button')?.focus();
  }, [covered]);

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
        void clearClipboard(secret);
      }
    };
  }, [secret]);

  useEffect(() => {
    if (!copyStatus) return;
    const timeout = globalThis.setTimeout(() => setCopyStatus(''), 4000);
    return () => globalThis.clearTimeout(timeout);
  }, [copyStatus]);

  const handleCopy = async () => {
    const { success } = await copyText(secret);
    if (!mountedRef.current) {
      // The key was wiped while the write was running.
      if (success) void clearClipboard(secret);
      return;
    }
    if (success) copiedRef.current = true;
    setCopyStatus(success ? 'Setup key copied.' : 'Could not copy the setup key.');
  };

  return (
    <div ref={rootRef} className="mfa-setup-key">
      {covered ? (
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          onClick={() => {
            moveFocusRef.current = true;
            setCovered(false);
          }}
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

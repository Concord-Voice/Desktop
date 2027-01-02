import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink, ShieldAlert } from 'lucide-react';
import { buildRecoveryPortalUrl } from '../../services/auth/accountRecoveryApi';
import ConcordWordmark from './ConcordWordmark';
import './AccountRecoveryModeView.css';

export interface AccountRecoveryModeViewProps {
  apiBase: string | null;
  onReturnToLogin: () => void;
}

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    'then' in value &&
    typeof value.then === 'function'
  );
}

export const AccountRecoveryModeView: React.FC<AccountRecoveryModeViewProps> = ({
  apiBase,
  onReturnToLogin,
}) => {
  const portalUrl = apiBase ? buildRecoveryPortalUrl(apiBase) : null;
  const [openFailed, setOpenFailed] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        globalThis.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleOpenPortal = useCallback(async () => {
    if (!portalUrl) return;
    setOpenFailed(false);
    const api = (
      globalThis as unknown as {
        electron?: { openExternal?: (url: string) => Promise<unknown> | void };
      }
    ).electron;
    if (!api || typeof api.openExternal !== 'function') {
      setOpenFailed(true);
      return;
    }
    try {
      const result = api.openExternal(portalUrl);
      if (isPromiseLike(result)) {
        const settled = await result;
        if (
          mountedRef.current &&
          settled !== null &&
          typeof settled === 'object' &&
          'ok' in settled &&
          settled.ok === false
        ) {
          setOpenFailed(true);
        }
      }
    } catch {
      if (mountedRef.current) setOpenFailed(true);
    }
  }, [portalUrl]);

  const handleCopyUrl = useCallback(async () => {
    if (!portalUrl) return;
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(portalUrl);
      if (!mountedRef.current) return;
      setCopied(true);
      if (copyTimerRef.current !== null) {
        globalThis.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = globalThis.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopied(false);
      }, 2000);
    } catch {
      if (mountedRef.current) setCopyFailed(true);
    }
  }, [portalUrl]);

  return (
    <main className="recovery-mode-container" aria-labelledby="recovery-mode-title">
      <div className="recovery-mode-card">
        <header className="recovery-mode-header">
          <ConcordWordmark className="recovery-mode-logo" />
          <h1 id="recovery-mode-title" className="recovery-mode-title">
            Account in Recovery Mode
          </h1>
          <p className="recovery-mode-subtitle">
            For your protection, access from this app is paused until recovery is completed in the
            web recovery portal.
          </p>
        </header>

        <section className="recovery-mode-warning" role="alert">
          <ShieldAlert
            size={20}
            aria-hidden="true"
            focusable="false"
            className="recovery-mode-warning-icon"
          />
          <div className="recovery-mode-warning-body">
            <h2 className="recovery-mode-warning-title">Use a clean device and cellular network</h2>
            <p className="recovery-mode-warning-text">
              If this account may be compromised, stop using this device for recovery. Malware and
              info-stealers can intercept passwords, read your email, delete recovery codes, or
              create hidden forwarding rules. Open the recovery portal on a separate, trusted device
              over a cellular network.
            </p>
          </div>
        </section>

        {portalUrl ? (
          <section className="recovery-mode-portal" aria-label="Recovery portal">
            <button
              type="button"
              className="recovery-mode-primary-btn"
              onClick={() => void handleOpenPortal()}
            >
              <ExternalLink size={16} aria-hidden="true" focusable="false" />
              <span>Open Recovery Portal in Browser</span>
            </button>

            <div className="recovery-mode-url-box">
              <span className="recovery-mode-url-label">Recovery portal URL</span>
              <div className="recovery-mode-url-row">
                <code className="recovery-mode-url-value">{portalUrl}</code>
                <button
                  type="button"
                  className="recovery-mode-copy-btn"
                  onClick={() => void handleCopyUrl()}
                >
                  <Copy size={14} aria-hidden="true" focusable="false" />
                  <span>{copied ? 'Copied' : 'Copy URL'}</span>
                </button>
              </div>
              {openFailed && (
                <output className="recovery-mode-fallback-note">
                  Could not open your browser automatically. Copy the URL above and open it on a
                  trusted device.
                </output>
              )}
              {copyFailed && (
                <output className="recovery-mode-fallback-note">
                  Could not copy the URL automatically. Please select and copy it manually.
                </output>
              )}
            </div>
          </section>
        ) : (
          <output className="recovery-mode-fallback">
            <p>
              The recovery portal address is unavailable for this server configuration. Contact your
              server operator for recovery instructions.
            </p>
          </output>
        )}

        <footer className="recovery-mode-footer">
          <button type="button" className="recovery-mode-secondary-btn" onClick={onReturnToLogin}>
            Return to Sign In
          </button>
        </footer>
      </div>
    </main>
  );
};

export default AccountRecoveryModeView;

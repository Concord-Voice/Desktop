import { useState, type FormEvent } from 'react';
import {
  LINK_PREVIEW_LIMITS,
  type LinkPreviewPolicy,
  type LinkPreviewPolicyMode,
} from '../../../shared/linkPreview';
import { type LinkPreviewSyncStatus, useLinkPreviewStore } from '../../stores/ui/linkPreviewStore';
import './EmbeddedLinksPolicyControls.css';

const MODES: readonly {
  readonly mode: LinkPreviewPolicyMode;
  readonly shortLabel: string;
  readonly title: string;
  readonly description: string;
}[] = [
  {
    mode: 'deny_all',
    shortLabel: 'Deny All',
    title: 'Deny All (Default)',
    description:
      'No external link previews load automatically. Use "Preview link" on any message to load a single preview on demand.',
  },
  {
    mode: 'allow_exceptions',
    shortLabel: 'Allow Exceptions',
    title: 'Allow Exceptions',
    description:
      'Block all link previews by default, except for domains you add to your trusted allowlist below.',
  },
  {
    mode: 'deny_exceptions',
    shortLabel: 'Deny Exceptions',
    title: 'Deny Exceptions',
    description:
      'Auto-preview external links by default, except for domains you block in the denylist below.',
  },
  {
    mode: 'allow_all',
    shortLabel: 'Allow All',
    title: 'Allow All',
    description:
      'Automatically preview all public HTTPS links in messages (unless suppressed by server or moderator policy).',
  },
];

const EMBEDDED_LINKS_LABEL_ID = 'embedded-links-policy-label';

function PolicyDetails({ policy }: { readonly policy: LinkPreviewPolicy }) {
  return (
    <>
      <p>
        Mode: <strong>{MODES.find((entry) => entry.mode === policy.mode)?.title}</strong>
      </p>
      <p>Trusted domains: {policy.allowDomains.join(', ') || 'None'}</p>
      <p>Blocked domains: {policy.denyDomains.join(', ') || 'None'}</p>
      <p>Remove tracking parameters: {policy.stripTrackingParams === false ? 'Off' : 'On'}</p>
    </>
  );
}

function getSyncStatusCopy(
  status: LinkPreviewSyncStatus,
  localBackupWarning: boolean
): string | null {
  switch (status) {
    case 'checking':
      return 'Checking your saved setting. Automatic previews are blocked until it is verified.';
    case 'pending':
      return 'Saving your link-preview setting…';
    case 'local-only':
      return localBackupWarning
        ? 'This server does not support sync. This device could not save your setting. It applies only while the app stays open.'
        : 'This server does not support sync. Your setting stays on this device.';
    default:
      return null;
  }
}

function PolicySyncFeedback() {
  const syncStatus = useLinkPreviewStore((s) => s.syncStatus);
  const syncError = useLinkPreviewStore((s) => s.error);
  const conflictPolicy = useLinkPreviewStore((s) => s.conflictPolicy);
  const recoveryDraft = useLinkPreviewStore((s) => s.recoveryDraft);
  const localBackupWarning = useLinkPreviewStore((s) => s.localBackupWarning);
  const retrySync = useLinkPreviewStore((s) => s.retrySync);
  const restoreRecoveryDraft = useLinkPreviewStore((s) => s.restoreRecoveryDraft);
  const discardRecoveryDraft = useLinkPreviewStore((s) => s.discardRecoveryDraft);

  const syncStatusCopy = getSyncStatusCopy(syncStatus, localBackupWarning);
  return (
    <>
      {syncStatusCopy && (
        <output className="embedded-links-sync-status" aria-live="polite" aria-atomic="true">
          {syncStatusCopy}
        </output>
      )}

      {localBackupWarning && syncStatus !== 'local-only' && (
        <div className="embedded-links-backup-warning" role="status" aria-live="polite">
          This device could not keep a local recovery backup. Your saved setting may still be
          available on the server.
        </div>
      )}

      {syncError && (
        <div className="embedded-links-sync-error" role="alert">
          <span>{syncError}</span>
          <button type="button" onClick={retrySync}>
            Try again
          </button>
        </div>
      )}

      {recoveryDraft && (
        <div className="embedded-links-recovery" role="status" aria-live="polite">
          <span>
            {syncStatus === 'conflict'
              ? 'Your saved setting changed elsewhere. Automatic previews are blocked until you review it.'
              : 'A previous local setting is available to review and restore.'}
          </span>
          <details className="embedded-links-recovery-details">
            <summary>
              {syncStatus === 'conflict' ? 'Compare settings' : 'Review previous setting'}
            </summary>
            {syncStatus === 'conflict' && (
              <>
                <strong>Saved on your account</strong>
                {conflictPolicy ? (
                  <PolicyDetails policy={conflictPolicy} />
                ) : (
                  <p>{syncError ? 'Unavailable' : 'Checking…'}</p>
                )}
                <strong>Your draft</strong>
              </>
            )}
            <PolicyDetails policy={recoveryDraft} />
          </details>
          <span className="embedded-links-recovery-actions">
            <button
              type="button"
              onClick={restoreRecoveryDraft}
              disabled={syncStatus === 'conflict' && !conflictPolicy}
            >
              {syncStatus === 'conflict' ? 'Re-apply draft' : 'Restore setting'}
            </button>
            <button type="button" onClick={discardRecoveryDraft}>
              Discard
            </button>
          </span>
        </div>
      )}
    </>
  );
}

export const EmbeddedLinksPolicyControls = () => {
  const policy = useLinkPreviewStore((s) => s.policy);
  const setMode = useLinkPreviewStore((s) => s.setMode);
  const setStripTrackingParams = useLinkPreviewStore((s) => s.setStripTrackingParams);
  const addAllowDomain = useLinkPreviewStore((s) => s.addAllowDomain);
  const removeAllowDomain = useLinkPreviewStore((s) => s.removeAllowDomain);
  const addDenyDomain = useLinkPreviewStore((s) => s.addDenyDomain);
  const removeDenyDomain = useLinkPreviewStore((s) => s.removeDenyDomain);
  const [domainInput, setDomainInput] = useState('');
  const [domainError, setDomainError] = useState<string | null>(null);

  const activeIndex = Math.max(
    0,
    MODES.findIndex((m) => m.mode === policy.mode)
  );
  const activeMeta = MODES[activeIndex];

  const showAllowList = policy.mode === 'allow_exceptions';
  const showDenyList = policy.mode === 'deny_exceptions';
  const activeList = showAllowList ? policy.allowDomains : policy.denyDomains;
  const handleAddDomain = (e: FormEvent) => {
    e.preventDefault();
    const res = showAllowList ? addAllowDomain(domainInput) : addDenyDomain(domainInput);
    if (!res.ok) {
      setDomainError(res.error);
      return;
    }
    setDomainInput('');
    setDomainError(null);
  };

  return (
    <div className="settings-group embedded-links-controls">
      <PolicySyncFeedback />

      <fieldset className="settings-tier-slider-container" aria-label="Embedded Links">
        <span className="settings-row-label" id={EMBEDDED_LINKS_LABEL_ID}>
          Embedded Links
        </span>
        <span className="settings-row-hint">
          Link previews are fetched <strong>directly from your device</strong> — never through a
          Concord Voice proxy — so Concord servers never see the URLs in your encrypted messages.
          Because your device connects directly, any website you preview sees your IP address.{' '}
          <strong>GIFs from KLIPY are controlled separately below</strong> and are routed through
          Concord servers. Server moderators with Manage All Messages can also suppress embeds on
          individual messages regardless of this setting.
        </span>

        <div className="settings-tier-labels">
          {MODES.map((entry, idx) => (
            <button
              type="button"
              key={entry.mode}
              className={`settings-tier-label ${activeIndex === idx ? 'active' : ''}`}
              aria-pressed={activeIndex === idx}
              onClick={() => {
                setMode(entry.mode);
                setDomainError(null);
              }}
            >
              {entry.shortLabel}
            </button>
          ))}
        </div>

        <div className="settings-tier-track embedded-links-track">
          <div className="settings-tier-ticks">
            {MODES.map((entry, idx) => (
              <span
                key={entry.mode}
                className={`settings-tier-tick ${activeIndex === idx ? 'active' : ''}`}
              />
            ))}
          </div>
          <input
            type="range"
            className="settings-tier-slider"
            min={0}
            max={MODES.length - 1}
            step={1}
            value={activeIndex}
            aria-labelledby={EMBEDDED_LINKS_LABEL_ID}
            aria-valuetext={activeMeta.title}
            onChange={(e) => {
              const idx = Number(e.target.value);
              const next = MODES[idx];
              if (next) {
                setMode(next.mode);
                setDomainError(null);
              }
            }}
          />
        </div>

        <div className="settings-tier-description">
          <span>{activeMeta.title}</span>
          <span>{activeMeta.description}</span>
        </div>
      </fieldset>

      {(showAllowList || showDenyList) && (
        <div className="embedded-links-domain-editor">
          <div className="embedded-links-domain-header">
            <span className="settings-row-label">
              {showAllowList ? 'Trusted Domains (Allowlist)' : 'Blocked Domains (Denylist)'}
            </span>
            <span className="embedded-links-domain-count">
              {activeList.length} / {LINK_PREVIEW_LIMITS.maxDomainsPerList}
            </span>
          </div>

          <form className="embedded-links-domain-form" onSubmit={handleAddDomain}>
            <input
              type="text"
              className="embedded-links-domain-input"
              value={domainInput}
              onChange={(e) => {
                setDomainInput(e.target.value);
                if (domainError) setDomainError(null);
              }}
              placeholder="example.com (matches subdomains)"
              aria-label={showAllowList ? 'Add trusted domain' : 'Add blocked domain'}
            />
            <button type="submit" className="embedded-links-domain-add">
              Add
            </button>
          </form>

          {domainError && (
            <div role="alert" className="embedded-links-domain-error">
              {domainError}
            </div>
          )}

          {activeList.length === 0 ? (
            <div className="settings-row-hint">
              {showAllowList
                ? 'No trusted domains yet. Add a domain above or click "Trust all links from [domain]" on a message.'
                : 'No blocked domains yet.'}
            </div>
          ) : (
            <ul
              className="embedded-links-domain-list"
              aria-label={showAllowList ? 'Trusted domains' : 'Blocked domains'}
            >
              {activeList.map((domain) => (
                <li key={domain} className="embedded-links-domain-chip">
                  <span>{domain}</span>
                  <button
                    type="button"
                    className="embedded-links-domain-remove"
                    aria-label={`Remove ${domain}`}
                    onClick={() =>
                      showAllowList ? removeAllowDomain(domain) : removeDenyDomain(domain)
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="embedded-links-tracking-toggle">
        <input
          id="embedded-links-strip-tracking"
          type="checkbox"
          checked={policy.stripTrackingParams !== false}
          onChange={(e) => setStripTrackingParams(e.target.checked)}
        />
        <span className="embedded-links-tracking-copy">
          <label htmlFor="embedded-links-strip-tracking" className="settings-row-label">
            Strip tracking parameters from previewed links
          </label>
          <span className="settings-row-hint">
            Removes sharer-identifying query parameters (such as <code>si</code>, <code>igsh</code>,{' '}
            <code>utm_*</code>, and <code>fbclid</code>) before your device fetches link previews or
            media metadata.
          </span>
        </span>
      </div>
    </div>
  );
};

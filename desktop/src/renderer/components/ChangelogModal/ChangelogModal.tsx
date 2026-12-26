import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import changelogRaw from 'virtual:concord-changelog';
import { sanitizeSchema } from '../Markdown/sanitizeSchema';
import SafeLink from '../Markdown/SafeLink';
import {
  buildReleaseSummary,
  parseChangelog,
  sectionsBetween,
  compareSemver,
  decideChangelogAction,
  type ChangelogSection,
} from '../../services/system/changelog';
import { useChangelogStore } from '../../stores/ui/changelogStore';
import { useTopLayerDialog } from '../../hooks/ui/useTopLayerDialog';
import { useAuthStore } from '../../stores/auth/authStore';
import { useAttestationFailureStore } from '../../stores/auth/attestationFailureStore';
import { useClientConfigStore } from '../../stores/ui/clientConfigStore';
import './ChangelogModal.css';

/** Dedicated public CHANGELOG.md file on GitHub. */
const FULL_NOTES_URL = 'https://github.com/Concord-Voice/Desktop/blob/main/CHANGELOG.md';

// Module-scope anchor override (same shape as MarkdownContent's MarkdownA —
// defined at module scope so it isn't redeclared every render).
interface ChangelogAProps {
  href?: string;
  title?: string;
  children?: React.ReactNode;
}
const ChangelogA: React.FC<ChangelogAProps> = ({ href, title, children }) => (
  <SafeLink href={href} title={title}>
    {children}
  </SafeLink>
);

// Changelog-scoped Markdown pipeline: GFM + strict sanitize + SafeLink anchors.
// Deliberately OMITS the chat pipeline's mention/emoji/spoiler plugins so
// changelog prose like "@mention routing" is never tokenized into MentionChips.
// rehype-sanitize with the shared strict schema remains the XSS defense; no raw
// HTML passes through.
export function ChangelogMarkdown({
  content,
  categoryHeading = 'h3',
}: Readonly<{ content: string; categoryHeading?: 'h3' | 'h4' }>) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[[rehypeSanitize, sanitizeSchema]]}
      components={{ a: ChangelogA, h3: categoryHeading }}
    >
      {content}
    </ReactMarkdown>
  );
}

// ── Presentational component ───────────────────────────────────────────────

export interface ChangelogModalProps {
  currentVersion: string;
  sections: ChangelogSection[];
  onDismiss: () => void;
}

export function ChangelogModal({
  currentVersion,
  sections,
  onDismiss,
}: Readonly<ChangelogModalProps>) {
  // A top-layer modal dialog (mirrors AttestationFailedModal): focus trap,
  // ::backdrop, Escape-to-close, and reachable over Settings and any open
  // ui/Modal. The hook's showModal() runs first; initial focus then moves to
  // the close button imperatively — deterministic and avoids the autoFocus
  // a11y lint.
  const { dialogRef } = useTopLayerDialog(true);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeButtonRef.current?.focus();
  }, []);

  // Bridge the native 'close' event (Escape / dlg.close()) to onDismiss.
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    const handleClose = () => onDismiss();
    dlg.addEventListener('close', handleClose);
    return () => {
      dlg.removeEventListener('close', handleClose);
    };
  }, [dialogRef, onDismiss]);

  const summaryInfo = useMemo(
    () => buildReleaseSummary(sections, currentVersion),
    [sections, currentVersion]
  );
  const [detailsOpen, setDetailsOpen] = useState(false);

  return (
    <div className="changelog-modal-overlay">
      <dialog
        ref={dialogRef}
        aria-labelledby="changelog-modal-title"
        aria-describedby="changelog-modal-summary"
        className="changelog-modal"
      >
        <h2 id="changelog-modal-title">What&apos;s new in v{currentVersion}</h2>
        <section className="changelog-modal__summary-header" aria-label="Release summary">
          <p id="changelog-modal-summary">{summaryInfo.headline}</p>
          {(summaryInfo.counts.added > 0 ||
            summaryInfo.counts.changed > 0 ||
            summaryInfo.counts.fixed > 0 ||
            summaryInfo.counts.security > 0) && (
            <ul className="changelog-modal__highlights">
              {summaryInfo.counts.added > 0 && (
                <li>
                  {summaryInfo.counts.added} new{' '}
                  {summaryInfo.counts.added === 1 ? 'feature' : 'features'}
                </li>
              )}
              {summaryInfo.counts.changed > 0 && (
                <li>
                  {summaryInfo.counts.changed}{' '}
                  {summaryInfo.counts.changed === 1 ? 'change' : 'changes'}
                </li>
              )}
              {summaryInfo.counts.fixed > 0 && (
                <li>
                  {summaryInfo.counts.fixed} bug {summaryInfo.counts.fixed === 1 ? 'fix' : 'fixes'}
                </li>
              )}
              {summaryInfo.counts.security > 0 && (
                <li>
                  {summaryInfo.counts.security} security{' '}
                  {summaryInfo.counts.security === 1 ? 'update' : 'updates'}
                </li>
              )}
            </ul>
          )}
        </section>
        {sections.length > 0 && (
          <details
            className="changelog-modal__disclosure"
            open={detailsOpen}
            onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
          >
            <summary className="changelog-modal__disclosure-summary">View update details</summary>
            {detailsOpen && (
              <section className="changelog-modal__disclosure-body" aria-label="Release notes">
                {sections.map((section) => {
                  // Only the current release has its preamble in the summary above.
                  const { version, label, date, body, preamble } = section;
                  const content =
                    compareSemver(version, currentVersion) === 0 &&
                    preamble &&
                    body.startsWith(preamble)
                      ? body.slice(preamble.length).trimStart()
                      : body;
                  return (
                    <section key={label} className="changelog-modal__section">
                      <h3>
                        v{label}
                        {date && <span className="changelog-modal__date"> — {date}</span>}
                      </h3>
                      <ChangelogMarkdown content={content} categoryHeading="h4" />
                    </section>
                  );
                })}
              </section>
            )}
          </details>
        )}
        <div className="changelog-modal__actions">
          <SafeLink href={FULL_NOTES_URL} title="View full changelog">
            View full changelog
          </SafeLink>
          <button
            ref={closeButtonRef}
            type="button"
            className="btn btn-primary"
            onClick={onDismiss}
          >
            Got it
          </button>
        </div>
      </dialog>
    </div>
  );
}

// ── Store-connected host (default export) ──────────────────────────────────

/**
 * ChangelogModalHost — mounts once in App.tsx alongside the other global
 * overlays. Runs the design-spec §5.1 decision table on the authenticated
 * shell only, and yields to security-critical overlays (attestation failure,
 * force-update).
 */
export default function ChangelogModalHost() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const emailVerified = useAuthStore((s) => s.emailVerified);
  const attestationVisible = useAttestationFailureStore((s) => s.visible);
  const minVersion = useClientConfigStore((s) => s.minVersion);
  const lastSeenVersion = useChangelogStore((s) => s.lastSeenVersion);
  const markSeen = useChangelogStore((s) => s.markSeen);
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    // Optional-chain through the bridge call: when the preload bridge is
    // absent the whole chain short-circuits (no Promise in a conditional).
    globalThis.electron?.getVersion?.().then(setCurrentVersion, () => {
      // Version unavailable (bridge absent/failed) — modal stays hidden this session.
    });
  }, []);

  const authenticated = !!accessToken && emailVerified;
  const decision = useMemo(
    () => (currentVersion ? decideChangelogAction(lastSeenVersion, currentVersion) : null),
    [currentVersion, lastSeenVersion]
  );

  // 'record' rows write the seen version silently (fresh install, downgrade,
  // corrupt stored value) — an effect, not a render-time write.
  useEffect(() => {
    if (authenticated && currentVersion && decision?.kind === 'record') {
      markSeen(currentVersion);
    }
  }, [authenticated, currentVersion, decision, markSeen]);

  const sections = useMemo(() => {
    if (!currentVersion || decision?.kind !== 'show' || lastSeenVersion === null) return [];
    return sectionsBetween(parseChangelog(changelogRaw), lastSeenVersion, currentVersion);
  }, [currentVersion, decision, lastSeenVersion]);

  if (!authenticated) return null;
  if (attestationVisible) return null;
  // Force-update pending (current < minVersion): the mandatory-update overlay
  // owns the screen; never stack the changelog above it.
  if (currentVersion && minVersion && (compareSemver(currentVersion, minVersion) ?? 0) < 0) {
    return null;
  }
  if (dismissed || !currentVersion || decision?.kind !== 'show') {
    // Inert marker so tests can await "host settled, no modal".
    return <span data-testid="changelog-host-idle" hidden />;
  }

  return (
    <ChangelogModal
      currentVersion={currentVersion}
      sections={sections}
      onDismiss={() => {
        markSeen(currentVersion);
        setDismissed(true);
      }}
    />
  );
}

import React, { useCallback, useEffect, useId, useRef } from 'react';
import { AlertTriangle, Download, ExternalLink, RefreshCw, X } from 'lucide-react';
import { z } from 'zod';
import { useTopLayerDialog } from '../../hooks/ui/useTopLayerDialog';
import { useUpdateStatusStore } from '../../stores/ui/updateStatusStore';
import { ChangelogMarkdown } from '../ChangelogModal/ChangelogModal';
import { requestUpdateInstall } from '../../services/system/updateInstallGuard';
import SafeLink from '../Markdown/SafeLink';
import './UpdateModal.css';

const FULL_NOTES_URL = 'https://github.com/Concord-Voice/Desktop/blob/main/CHANGELOG.md';

const releaseDay = z.iso.date();
const releaseTimestamp = z.iso.datetime({ offset: true });

function formatReleaseDate(value: string | null): string | null {
  if (!value) return null;
  // Validate before Date can normalize an impossible day into the next month.
  const dateOnly = releaseDay.safeParse(value).success;
  if (!dateOnly && !releaseTimestamp.safeParse(value).success) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;

  // A calendar date has no instant to convert. Keep its day in every time zone.
  if (dateOnly) {
    return date.toLocaleDateString(undefined, { dateStyle: 'short', timeZone: 'UTC' });
  }
  return date.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}

function resolveUpdateModalHeading(phase: string, version: string): string {
  if (phase === 'rollback') return 'Update Issue';
  if (phase === 'checking') return 'Checking for Updates';
  if (phase === 'up-to-date') return "You're Up to Date";
  if (phase === 'downloaded') return version ? `v${version} Ready to Install` : 'Ready to Install';
  if (phase === 'downloading') return version ? `Downloading v${version}` : 'Downloading Update';
  return version ? `Update Available: v${version}` : 'Update Available';
}

function resolveUpdateModalNotes(
  version: string,
  remoteNotes: { version: string; summary: string; body: string } | null,
  feedReleaseNotes: string | null
): { notesSummary: string; notesBody: string; hasNotes: boolean } {
  const matchesVersion = remoteNotes?.version === version;
  const rawSummary = matchesVersion && remoteNotes.summary ? remoteNotes.summary : '';
  const notesBody =
    matchesVersion && remoteNotes.body ? remoteNotes.body : (feedReleaseNotes ?? '');
  const notesSummary =
    rawSummary && notesBody.trimStart().startsWith(rawSummary.trim()) ? '' : rawSummary;
  return { notesSummary, notesBody, hasNotes: notesSummary.length > 0 || notesBody.length > 0 };
}

export const UpdateModal: React.FC = () => {
  const isOpen = useUpdateStatusStore((s) => s.updateModalOpen);
  const phase = useUpdateStatusStore((s) => s.phase);
  const version = useUpdateStatusStore((s) => s.availableVersion);
  const releaseDate = useUpdateStatusStore((s) => s.releaseDate);
  const feedReleaseNotes = useUpdateStatusStore((s) => s.feedReleaseNotes);
  const remoteNotes = useUpdateStatusStore((s) => s.remoteNotes);
  const remoteNotesStatus = useUpdateStatusStore((s) => s.remoteNotesStatus);
  const progress = useUpdateStatusStore((s) => s.progress);
  const rollbackMessage = useUpdateStatusStore((s) => s.rollbackMessage);
  const errorMessage = useUpdateStatusStore((s) => s.errorMessage);
  const setUpdateModalOpen = useUpdateStatusStore((s) => s.setUpdateModalOpen);
  const setRemoteNotes = useUpdateStatusStore((s) => s.setRemoteNotes);
  const setRemoteNotesStatus = useUpdateStatusStore((s) => s.setRemoteNotesStatus);
  const dismissAvailableVersion = useUpdateStatusStore((s) => s.dismissAvailableVersion);

  const titleId = useId();
  const { dialogRef } = useTopLayerDialog(isOpen);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const attemptedFetchVersionRef = useRef<string | null>(null);

  const handleClose = useCallback(() => {
    setUpdateModalOpen(false);
  }, [setUpdateModalOpen]);

  useEffect(() => {
    if (!isOpen) return;
    closeButtonRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || !isOpen) return;
    const onClose = () => setUpdateModalOpen(false);
    dlg.addEventListener('close', onClose);
    return () => {
      dlg.removeEventListener('close', onClose);
    };
  }, [dialogRef, isOpen, setUpdateModalOpen]);

  useEffect(() => {
    if (!isOpen) {
      attemptedFetchVersionRef.current = null;
      return;
    }
    if (!version) return;
    if (remoteNotes?.version === version && remoteNotes.source !== 'unavailable') return;
    if (attemptedFetchVersionRef.current === version) return;
    attemptedFetchVersionRef.current = version;
    const getReleaseNotes = globalThis.electron?.getReleaseNotes;
    if (!getReleaseNotes) {
      setRemoteNotesStatus('unavailable');
      return;
    }

    let cancelled = false;
    setRemoteNotesStatus('loading');
    void getReleaseNotes(version)
      .then((result) => {
        if (cancelled) return;
        setRemoteNotes(result);
        setRemoteNotesStatus(result.source === 'unavailable' ? 'unavailable' : 'loaded');
      })
      .catch(() => {
        if (cancelled) return;
        setRemoteNotesStatus('unavailable');
      });

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    version,
    remoteNotes?.version,
    remoteNotes?.source,
    setRemoteNotes,
    setRemoteNotesStatus,
  ]);

  const handleDownload = useCallback(async () => {
    const downloadFn = globalThis.electron?.downloadUpdate;
    if (!downloadFn) {
      useUpdateStatusStore.getState().setError('Update download is unavailable.');
      return;
    }
    const store = useUpdateStatusStore.getState();
    store.setDownloadProgress({ percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 });
    try {
      await downloadFn();
    } catch {
      store.setError('Failed to download update. Please try again.');
    }
  }, []);

  const handleInstall = useCallback(() => {
    requestUpdateInstall();
  }, []);

  const handleRetry = useCallback(async () => {
    const checkFn = globalThis.electron?.checkForUpdates;
    if (!checkFn) {
      useUpdateStatusStore
        .getState()
        .setRollback('Update checks are unavailable. Please try again later.');
      return;
    }
    const store = useUpdateStatusStore.getState();
    store.setChecking();
    try {
      await checkFn();
    } catch {
      store.setRollback('Failed to check for updates. Please try again later.');
    }
  }, []);

  const handleLater = useCallback(() => {
    dismissAvailableVersion(version);
  }, [dismissAvailableVersion, version]);

  if (!isOpen) return null;

  const isRollback = phase === 'rollback';
  const isChecking = phase === 'checking';
  const isUpToDate = phase === 'up-to-date';
  const isDownloading = phase === 'downloading';
  const isDownloaded = phase === 'downloaded';
  const { notesSummary, notesBody, hasNotes } = resolveUpdateModalNotes(
    version,
    remoteNotes,
    feedReleaseNotes
  );
  const safePercent =
    progress && Number.isFinite(progress.percent)
      ? Math.min(100, Math.max(0, progress.percent))
      : 0;
  const heading = resolveUpdateModalHeading(phase, version);
  const released = isRollback ? null : formatReleaseDate(releaseDate);

  return (
    <div className="update-modal-overlay">
      <dialog
        ref={dialogRef}
        className="update-modal"
        aria-labelledby={titleId}
        data-testid="update-modal"
      >
        <div className="update-modal__header">
          <div className="update-modal__title-wrap">
            <span className={`update-modal__icon update-modal__icon--${phase}`} aria-hidden="true">
              {isRollback && <AlertTriangle size={18} />}
              {isDownloaded && <RefreshCw size={18} />}
              {!isRollback && !isDownloaded && <Download size={18} />}
            </span>
            <div>
              <h2 id={titleId} className="update-modal__title">
                {heading}
              </h2>
              {released && <p className="update-modal__subtitle">Released {released}</p>}
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="update-modal__close"
            onClick={handleClose}
            aria-label="Close update dialog"
          >
            <X size={16} />
          </button>
        </div>

        <div className="update-modal__body">
          {isRollback && (
            <p className="update-modal__message">
              {rollbackMessage || 'An update issue occurred. Please retry checking for updates.'}
            </p>
          )}

          {errorMessage && !isRollback && (
            <p className="update-modal__error" role="alert">
              {errorMessage}
            </p>
          )}

          {isDownloading && progress && (
            <div className="update-modal__progress-wrap">
              <div className="update-modal__progress-meta">
                <span>Downloading update...</span>
                <span>{Math.round(safePercent)}%</span>
              </div>
              <progress
                className="update-modal__progress"
                value={safePercent}
                max={100}
                aria-label="Update download progress"
              />
            </div>
          )}

          {isChecking && (
            <p className="update-modal__notes-muted">Checking for the latest version...</p>
          )}

          {isUpToDate && (
            <p className="update-modal__notes-muted">You are running the latest version.</p>
          )}

          {!isRollback && !isChecking && !isUpToDate && (
            <div className="update-modal__notes">
              <h3 className="update-modal__notes-heading">Release Notes</h3>
              {remoteNotesStatus === 'loading' && !hasNotes && (
                <p className="update-modal__notes-muted">Loading release notes...</p>
              )}
              {notesSummary && (
                <div className="update-modal__notes-summary">
                  <ChangelogMarkdown content={notesSummary} />
                </div>
              )}
              {notesBody && (
                <div className="update-modal__notes-content">
                  <ChangelogMarkdown content={notesBody} />
                </div>
              )}
              {!hasNotes && remoteNotesStatus !== 'loading' && (
                <p className="update-modal__notes-muted">
                  Release notes are unavailable right now. You can review the full history on
                  GitHub.
                </p>
              )}
            </div>
          )}

          <div className="update-modal__link-row">
            <span className="update-modal__link">
              <SafeLink href={FULL_NOTES_URL}>
                View full changelog
                <ExternalLink size={12} aria-hidden="true" />
              </SafeLink>
            </span>
          </div>
        </div>

        <div className="update-modal__footer">
          {!isRollback && !isDownloading && (
            <button type="button" className="update-modal__btn secondary" onClick={handleLater}>
              Later
            </button>
          )}
          {phase === 'available' && (
            <button type="button" className="update-modal__btn primary" onClick={handleDownload}>
              Download Update
            </button>
          )}
          {isDownloaded && (
            <button type="button" className="update-modal__btn primary" onClick={handleInstall}>
              Restart to Update
            </button>
          )}
          {isRollback && (
            <button type="button" className="update-modal__btn primary" onClick={handleRetry}>
              Retry
            </button>
          )}
        </div>
      </dialog>
    </div>
  );
};

export default UpdateModal;

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import Modal from '../ui/Modal';
import {
  COMMUNITY_POLICY_URL,
  MAX_DESCRIPTION_LEN,
  MAX_MESSAGE_DIGESTS,
  MAX_SCREENSHOT_DIGESTS,
  REPORT_CATEGORY_GROUPS,
  type ReportCategory,
} from '../../services/system/reporting/canonicalReport';
import {
  getMyReportingStatus,
  submitContentReport,
  type ReportingStatusValue,
} from '../../services/system/reporting/contentReportService';
import type { SnapshottedMessage } from '../../services/system/reporting/reportSnapshot';
import {
  REPORT_SCREENSHOT_ALLOWED_TYPES,
  useReportScreenshot,
} from '../../hooks/reporting/useReportScreenshot';
import type { ReportTarget, SnapshotStatus } from '../../stores/ui/contentReportStore';
import './ContentReportModal.css';

export interface ContentReportModalProps {
  isOpen: boolean;
  target: ReportTarget | null;
  snapshotStatus: SnapshotStatus;
  snapshots: ReadonlyArray<SnapshottedMessage>;
  skippedCount: number;
  preselectedIds: ReadonlyArray<string>;
  initialMessageMissing?: boolean;
  snapshotError: string | null;
  onClearSnapshot?: () => void;
  onClose: () => void;
}

type SubmitError = string | null;

interface RestrictionState {
  status: ReportingStatusValue;
  timeoutUntil?: string;
}

function openPolicyLink(event: React.MouseEvent<HTMLAnchorElement>): void {
  event.preventDefault();
  void globalThis.electron?.openExternal?.(COMMUNITY_POLICY_URL);
}

function formatTimeoutDate(raw?: string): string {
  if (!raw) return 'a future date';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function submitErrorMessage(code: string): string {
  switch (code) {
    case 'reporting_unsupported':
      return 'Content reporting is not enabled on this server.';
    case 'replayed_nonce':
      return 'That report request was already used. Please submit again.';
    case 'invalid_signature':
      return 'Could not verify your device signing key. Please sign out and back in.';
    case 'request_too_large':
      return 'Your report is too large. Reduce the description or selected messages.';
    case 'rate_limited':
      return 'You have submitted too many reports recently. Please try again later.';
    case 'invalid_request':
      return 'Please check your report details and try again.';
    default:
      return 'Could not submit your report right now. Please try again.';
  }
}

function reportTitleFor(target: ReportTarget): string {
  if (target.contextType === 'server') return 'Report Server';
  if (target.contextType === 'user') return 'Report User';
  if (target.contextType === 'dm') return 'Report Conversation';
  if (target.initialMessageId) return 'Report Message';
  return 'Report Channel';
}

function screenshotStatusLabel(status: 'uploading' | 'done' | 'error'): string {
  if (status === 'uploading') return 'Uploading…';
  if (status === 'error') return 'Failed';
  return 'Ready';
}

const PolicyLink: React.FC = () => (
  <a
    href={COMMUNITY_POLICY_URL}
    target="_blank"
    rel="noopener noreferrer"
    className="content-report-policy-link"
    onClick={openPolicyLink}
  >
    Community Policy
  </a>
);

const RestrictionBanner: React.FC<{ restriction: RestrictionState }> = ({ restriction }) => {
  if (restriction.status === 'active') return null;
  return (
    <div className="content-report-banner" role="alert">
      <strong>
        {restriction.status === 'revoked'
          ? 'Reporting access revoked'
          : 'Reporting temporarily paused'}
      </strong>
      <p>
        {restriction.status === 'revoked'
          ? 'Your ability to submit content reports has been revoked due to repeated policy violations. Normal chat and voice are unaffected.'
          : `You cannot submit reports until ${formatTimeoutDate(restriction.timeoutUntil)}. Normal chat and voice are unaffected.`}{' '}
        Review our <PolicyLink /> for details.
      </p>
    </div>
  );
};

const ContentReportModal: React.FC<ContentReportModalProps> = ({
  isOpen,
  target,
  snapshotStatus,
  snapshots,
  skippedCount,
  preselectedIds,
  initialMessageMissing = false,
  snapshotError,
  onClearSnapshot,
  onClose,
}) => {
  const [category, setCategory] = useState<ReportCategory | ''>('');
  const [description, setDescription] = useState('');
  const [selectionOverride, setSelectionOverride] = useState<ReadonlySet<string> | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [restriction, setRestriction] = useState<RestrictionState>({ status: 'active' });
  const [submitting, setSubmitting] = useState(false);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<SubmitError>(null);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);

  const selectedIds = selectionOverride ?? new Set(preselectedIds);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const categorySelectId = useId();
  const descriptionId = useId();
  const disclosureId = useId();

  const handleSuspended = useCallback((timeoutUntil?: string) => {
    setRestriction({ status: timeoutUntil ? 'timeout' : 'revoked', timeoutUntil });
  }, []);

  const screenshots = useReportScreenshot({
    onError: (msg) => setScreenshotError(msg),
    onSuspended: handleSuspended,
  });
  const clearScreenshots = screenshots.clear;

  // Check reporter eligibility each time the modal opens.
  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    void getMyReportingStatus(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        setRestriction({ status: result.status, timeoutUntil: result.timeoutUntil });
      }
    });
    return () => controller.abort();
  }, [isOpen]);

  const handleClose = useCallback(() => {
    clearScreenshots();
    setCategory('');
    setDescription('');
    setSelectionOverride(new Set());
    setConsentChecked(false);
    setErrorMessage(null);
    setScreenshotError(null);
    setSubmittedId(null);
    onClose();
  }, [clearScreenshots, onClose]);

  const toggleMessage = useCallback(
    (messageId: string) => {
      setSelectionOverride((prev) => {
        const next = new Set(prev ?? preselectedIds);
        if (next.has(messageId)) {
          next.delete(messageId);
        } else if (next.size < MAX_MESSAGE_DIGESTS) {
          next.add(messageId);
        }
        return next;
      });
    },
    [preselectedIds]
  );

  const isMessageContext = target?.contextType === 'channel' || target?.contextType === 'dm';
  const isRestricted = restriction.status !== 'active';
  const hasFailedScreenshot = screenshots.screenshots.some((s) => s.status === 'error');
  const hasContent =
    description.trim().length > 0 || selectedIds.size > 0 || screenshots.screenshots.length > 0;
  const canSubmit =
    Boolean(target) &&
    !isRestricted &&
    category !== '' &&
    consentChecked &&
    hasContent &&
    !screenshots.isUploading &&
    !hasFailedScreenshot &&
    !submitting;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!target || !category || !canSubmit) return;

    setSubmitting(true);
    setErrorMessage(null);

    const selectedMessages = snapshots.filter((m) => selectedIds.has(m.messageId));
    const result = await submitContentReport({
      contextType: target.contextType,
      contextId: target.contextId,
      targetUserId: target.targetUserId,
      category,
      description: description.trim(),
      selectedMessages,
      screenshotDigests: screenshots.uploadedDigests(),
    });

    setSubmitting(false);

    if (result.ok) {
      clearScreenshots();
      onClearSnapshot?.();
      setDescription('');
      setSelectionOverride(new Set());
      setSubmittedId(result.reportId || 'submitted');
      return;
    }

    if (result.code === 'reporting_suspended') {
      handleSuspended(result.timeoutUntil);
      return;
    }

    setErrorMessage(submitErrorMessage(result.code));
  };

  if (!isOpen || !target) return null;

  const titleLabel = reportTitleFor(target);

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={titleLabel}
      width="large"
      describedById={disclosureId}
    >
      {submittedId ? (
        <output className="content-report-success">
          <p>
            <strong>Report submitted.</strong> Thank you for helping keep the Concord Voice Network
            safe.
          </p>
          <p className="content-report-hint">
            Selected evidence has been cleared from memory. Your identity is not shared with the
            reported user or server.
          </p>
          <div className="content-report-actions">
            <button
              type="button"
              className="content-report-btn content-report-btn--primary"
              onClick={handleClose}
            >
              Done
            </button>
          </div>
        </output>
      ) : (
        <form className="content-report-form" onSubmit={handleSubmit}>
          {target.label && (
            <p className="content-report-target">
              Reporting: <strong>{target.label}</strong>
            </p>
          )}

          <RestrictionBanner restriction={restriction} />

          {errorMessage && (
            <div className="content-report-banner content-report-banner--error" role="alert">
              {errorMessage}
            </div>
          )}

          <div className="content-report-field">
            <label htmlFor={categorySelectId} className="content-report-label">
              Violation category
            </label>
            <select
              id={categorySelectId}
              className="content-report-select"
              value={category}
              disabled={isRestricted || submitting}
              onChange={(e) => setCategory(e.target.value as ReportCategory | '')}
              required
            >
              <option value="">Select a category…</option>
              {REPORT_CATEGORY_GROUPS.map((group) => (
                <optgroup key={group.id} label={group.label}>
                  {group.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          {isMessageContext && (
            <div className="content-report-field">
              <div className="content-report-label-row">
                <span className="content-report-label">
                  Message evidence (captured when you clicked Report)
                </span>
                <span className="content-report-counter">
                  {selectedIds.size} / {MAX_MESSAGE_DIGESTS} selected
                </span>
              </div>

              {snapshotStatus === 'loading' && (
                <p className="content-report-hint">Decrypting recent message snapshot locally…</p>
              )}

              {snapshotStatus === 'error' && (
                <p className="content-report-hint" role="alert">
                  {snapshotError ?? 'Could not capture message evidence.'}
                </p>
              )}

              {snapshotStatus === 'ready' && snapshots.length === 0 && (
                <p className="content-report-hint">No decryptable messages were captured.</p>
              )}

              {snapshotStatus === 'ready' && snapshots.length > 0 && (
                <fieldset className="content-report-evidence-list">
                  <legend className="sr-only">Snapshotted messages</legend>
                  {snapshots.map((msg) => (
                    <label key={msg.messageId} className="content-report-evidence-item">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(msg.messageId)}
                        disabled={isRestricted || submitting}
                        onChange={() => toggleMessage(msg.messageId)}
                      />
                      <div>
                        <div className="content-report-evidence-meta">
                          <span className="content-report-evidence-author">{msg.authorLabel}</span>
                          <span>{formatTimeoutDate(msg.createdAt)}</span>
                        </div>
                        {/* Plain-text rendering only (never dangerouslySetInnerHTML). */}
                        <p className="content-report-evidence-text">{msg.plaintext}</p>
                      </div>
                    </label>
                  ))}
                </fieldset>
              )}

              {skippedCount > 0 && (
                <p className="content-report-hint">
                  {skippedCount} message{skippedCount === 1 ? '' : 's'} could not be decrypted or
                  were system entries and were skipped.
                </p>
              )}

              {snapshotStatus === 'ready' && initialMessageMissing && (
                <p className="content-report-hint" role="alert">
                  The selected message was outside the recent captured window or could not be
                  decrypted. Describe the incident below or attach a screenshot.
                </p>
              )}
            </div>
          )}

          <div className="content-report-field">
            <div className="content-report-label-row">
              <label htmlFor={descriptionId} className="content-report-label">
                Description
              </label>
              <span className="content-report-counter">
                {description.length} / {MAX_DESCRIPTION_LEN}
              </span>
            </div>
            <textarea
              id={descriptionId}
              className="content-report-textarea"
              maxLength={MAX_DESCRIPTION_LEN}
              disabled={isRestricted || submitting}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Explain what happened and why it violates the Community Policy…"
            />
          </div>

          <div className="content-report-screenshots">
            <div className="content-report-label-row">
              <span className="content-report-label">Optional screenshots</span>
              <span className="content-report-counter">
                {screenshots.screenshots.length} / {MAX_SCREENSHOT_DIGESTS}
              </span>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept={REPORT_SCREENSHOT_ALLOWED_TYPES.join(',')}
              multiple
              disabled={isRestricted || submitting || !consentChecked || screenshots.atCapacity}
              onChange={(e) => {
                if (e.target.files) {
                  setScreenshotError(null);
                  screenshots.addFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
            {!consentChecked && !isRestricted && (
              <p className="content-report-hint">
                Confirm the disclosure notice below before attaching screenshots.
              </p>
            )}
            {screenshotError && (
              <p className="content-report-hint" role="alert">
                {screenshotError}
              </p>
            )}
            {screenshots.screenshots.length > 0 && (
              <div className="content-report-thumbs">
                {screenshots.screenshots.map((item) => (
                  <div key={item.id} className="content-report-thumb">
                    <img src={item.previewUrl} alt={item.file.name} />
                    <span>{screenshotStatusLabel(item.status)}</span>
                    <button
                      type="button"
                      className="content-report-thumb-remove"
                      onClick={() => screenshots.remove(item.id)}
                      aria-label={`Remove ${item.file.name}`}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="content-report-disclosure" id={disclosureId}>
            <p>
              <strong>End-to-end encryption notice:</strong> Only the messages and screenshots you
              explicitly select above will be sent decrypted to Concord Voice solely for policy
              review. Channel and DM encryption keys are never shared. Your reporter identity is not
              shared with the reported user or server. Filing frivolous or malicious reports
              violates the <PolicyLink />.
            </p>
            <label className="content-report-consent">
              <input
                type="checkbox"
                checked={consentChecked}
                disabled={isRestricted || submitting}
                onChange={(e) => setConsentChecked(e.target.checked)}
              />
              <span>
                I understand the selected evidence will be sent decrypted for policy review and
                confirm this report is made in good faith.
              </span>
            </label>
          </div>

          <div className="content-report-actions">
            <button
              type="button"
              className="content-report-btn content-report-btn--secondary"
              onClick={handleClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="content-report-btn content-report-btn--primary"
              disabled={!canSubmit}
            >
              {submitting ? 'Submitting…' : 'Submit Report'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
};

export default ContentReportModal;

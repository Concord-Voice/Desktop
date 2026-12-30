import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Check, Link2, Trash2 } from 'lucide-react';
import DangerousActionStepUpDialog, {
  type DangerousActionSendResult,
} from '../Auth/DangerousActionStepUpDialog';
import type { StepUpPurpose } from '../Auth/stepUpPurpose';
import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';
import LoadingSpinner from '../Auth/LoadingSpinner';
import LockedPerk from './LockedPerk';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  isAbortError,
  type ApiRequestContext,
} from '../../services/system/requestContext';
import {
  deleteVanityInvite,
  fetchVanityInvite,
  updateVanityInvite,
  VanityInviteApiError,
  vanityInviteStepUpSeed,
  type VanityInviteStatus,
} from '../../services/system/vanityInviteApi';
import { copyText } from '../../utils/ui/clipboard';
import {
  buildInviteUrl,
  INVITE_HOST,
  isValidVanitySlug,
  VANITY_SLUG_MAX_LENGTH,
} from '../../utils/messaging/inviteUrl';
import './VanityInviteEditor.css';

export interface VanityInviteEditorProps {
  serverId: string;
  allowVanityInvite: boolean;
  canManageServer: boolean;
  /** Given only when the viewer can buy a boost for this server. */
  onSeePlans?: () => void;
  onSetUpVerification?: (closeHost: () => void) => void;
}

interface PendingVanityStepUp {
  purpose: StepUpPurpose;
  seed: StepUpFactorRefusal;
  capture: ApiRequestContext;
  intro: string;
  primaryLabel: string;
  busyLabel: string;
  send: (mfaCode: string | undefined, ctx: ApiRequestContext) => Promise<DangerousActionSendResult>;
  onSuccess: () => void;
}

function formatDateLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function describeVanityFailure(status: number, body: unknown): string {
  if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
    return body.error;
  }
  return `Request failed (${status})`;
}

const ErrorNote: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <div className="form-error-banner" role="alert">
      <span>{message}</span>
    </div>
  ) : null;

/** Always mounted: a live region announces a change only if it was there first. */
const SuccessNote: React.FC<{ message: string | null }> = ({ message }) => (
  <output
    className={
      message
        ? 'vanity-invite-editor__success'
        : 'vanity-invite-editor__success vanity-invite-editor__success--empty'
    }
  >
    {message ?? ''}
  </output>
);

const GraceNote: React.FC<{ status: VanityInviteStatus | null }> = ({ status }) => {
  if (status?.paused_reason !== 'tier_downgraded' || !status.slug) return null;
  return (
    <output className="vanity-invite-editor__grace-banner">
      <Link2 size={14} aria-hidden="true" />
      <span>
        Your custom link <strong>{status.slug}</strong> is paused because the server is below Mach
        2.
        {status.grace_expires_at
          ? ` It stays reserved until ${formatDateLabel(status.grace_expires_at)} if you upgrade again.`
          : ''}
      </span>
    </output>
  );
};

const VanityInviteEditor: React.FC<VanityInviteEditorProps> = ({
  serverId,
  allowVanityInvite,
  canManageServer,
  onSeePlans,
  onSetUpVerification,
}) => {
  const [status, setStatus] = useState<VanityInviteStatus | null>(null);
  const [draftSlug, setDraftSlug] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [pendingStepUp, setPendingStepUp] = useState<PendingVanityStepUp | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const sectionRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const cooldownUntil = status?.cooldown_until ?? null;

  useEffect(() => {
    if (cooldownUntil === null) return;
    const expiresMs = Date.parse(cooldownUntil);
    if (Number.isNaN(expiresMs)) return;
    const remaining = expiresMs - Date.now();
    if (remaining <= 0) return;
    const delay = Math.min(remaining, 2_147_483_647);
    const timer = setTimeout(() => setNowMs(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [cooldownUntil]);

  const loadStatus = useCallback(async () => {
    const ctx = captureApiRequestContext();
    setIsLoading(true);
    setError(null);
    setSuccessMessage(null);
    setCopied(false);
    try {
      const next = await fetchVanityInvite(serverId, ctx);
      if (!isMountedRef.current || !apiRequestContextIsCurrent(ctx)) return;
      setNowMs(Date.now());
      setStatus(next);
      setDraftSlug(next.slug ?? '');
    } catch (err) {
      if (!isMountedRef.current || !apiRequestContextIsCurrent(ctx)) return;
      setError(err instanceof Error ? err.message : 'Failed to load custom invite link');
    } finally {
      if (isMountedRef.current && apiRequestContextIsCurrent(ctx)) setIsLoading(false);
    }
  }, [serverId]);

  // Again when the tier crosses the perk: that pauses the link, or brings it back.
  useEffect(() => {
    void loadStatus();
  }, [loadStatus, allowVanityInvite]);

  const normalizedDraft = draftSlug.trim().toLowerCase();
  const currentSlug = status?.slug ?? '';
  // A null or unreadable time parses to NaN, which is never later than now.
  const cooldownActive = Date.parse(cooldownUntil ?? '') > nowMs;
  const editDisabled = isBusy || !canManageServer || !allowVanityInvite || cooldownActive;
  const hasDraftSyntaxError =
    !editDisabled &&
    normalizedDraft.length > 0 &&
    normalizedDraft !== currentSlug &&
    !isValidVanitySlug(normalizedDraft);
  const canSave =
    !editDisabled &&
    normalizedDraft.length > 0 &&
    normalizedDraft !== currentSlug &&
    isValidVanitySlug(normalizedDraft);
  const canRemove = !isBusy && canManageServer && Boolean(status?.slug);

  const handleSave = async () => {
    if (!canSave) return;

    const ctx = captureApiRequestContext();
    setIsBusy(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const next = await updateVanityInvite(serverId, normalizedDraft, undefined, ctx);
      if (!isMountedRef.current || !apiRequestContextIsCurrent(ctx)) return;
      setNowMs(Date.now());
      setStatus(next);
      setDraftSlug(next.slug ?? '');
      setSuccessMessage('Custom invite link saved.');
    } catch (err) {
      if (!isMountedRef.current || !apiRequestContextIsCurrent(ctx)) return;
      const seed = vanityInviteStepUpSeed(err);
      if (seed) {
        let savedStatus: VanityInviteStatus | null = null;
        setPendingStepUp({
          purpose: 'servers.vanity_invite_set',
          seed,
          capture: ctx,
          intro: `Confirm your identity to set the custom invite link to ${normalizedDraft}.`,
          primaryLabel: 'Save Custom Link',
          busyLabel: 'Saving...',
          send: async (mfaCode, stepCtx) => {
            try {
              savedStatus = await updateVanityInvite(serverId, normalizedDraft, mfaCode, stepCtx);
              return { kind: 'ok' };
            } catch (e) {
              if (isAbortError(e)) return { kind: 'aborted' };
              if (e instanceof VanityInviteApiError) {
                return { kind: 'refused', status: e.status, body: e.rawBody };
              }
              return { kind: 'transport' };
            }
          },
          onSuccess: () => {
            if (!isMountedRef.current) return;
            setNowMs(Date.now());
            if (savedStatus !== null) {
              setStatus(savedStatus);
              setDraftSlug(savedStatus.slug ?? '');
            }
            setSuccessMessage('Custom invite link saved.');
          },
        });
        return;
      }
      if (err instanceof VanityInviteApiError && err.cooldownUntil) {
        const nextCooldown = err.cooldownUntil;
        setNowMs(Date.now());
        setStatus((prev) => (prev ? { ...prev, cooldown_until: nextCooldown } : prev));
      }
      setError(err instanceof Error ? err.message : 'Failed to save custom invite link');
    } finally {
      if (isMountedRef.current && apiRequestContextIsCurrent(ctx)) setIsBusy(false);
    }
  };

  const handleRemove = async () => {
    if (!canRemove) return;
    const ctx = captureApiRequestContext();
    setIsBusy(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const next = await deleteVanityInvite(serverId, undefined, ctx);
      if (!isMountedRef.current || !apiRequestContextIsCurrent(ctx)) return;
      setStatus(next);
      setDraftSlug('');
      setSuccessMessage('Custom invite link removed.');
    } catch (err) {
      if (!isMountedRef.current || !apiRequestContextIsCurrent(ctx)) return;
      const seed = vanityInviteStepUpSeed(err);
      if (seed) {
        let removedStatus: VanityInviteStatus | null = null;
        setPendingStepUp({
          purpose: 'servers.vanity_invite_delete',
          seed,
          capture: ctx,
          intro: 'Confirm your identity to remove this server’s custom invite link.',
          primaryLabel: 'Remove Custom Link',
          busyLabel: 'Removing...',
          send: async (mfaCode, stepCtx) => {
            try {
              removedStatus = await deleteVanityInvite(serverId, mfaCode, stepCtx);
              return { kind: 'ok' };
            } catch (e) {
              if (isAbortError(e)) return { kind: 'aborted' };
              if (e instanceof VanityInviteApiError) {
                return { kind: 'refused', status: e.status, body: e.rawBody };
              }
              return { kind: 'transport' };
            }
          },
          onSuccess: () => {
            if (!isMountedRef.current) return;
            if (removedStatus !== null) {
              setStatus(removedStatus);
            }
            setDraftSlug('');
            setSuccessMessage('Custom invite link removed.');
          },
        });
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to remove custom invite link');
    } finally {
      if (isMountedRef.current && apiRequestContextIsCurrent(ctx)) setIsBusy(false);
    }
  };

  const handleCopy = () => {
    if (!status?.active || !status.slug) return;
    void copyText(buildInviteUrl(status.slug)).then((result) => {
      if (isMountedRef.current && result.success) {
        setCopied(true);
        if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 2000);
      }
    });
  };

  const displayedError =
    error ??
    (hasDraftSyntaxError
      ? 'Custom invite links must be 3–32 characters using lowercase letters, numbers, and single hyphens (no leading, trailing, or consecutive hyphens).'
      : null);

  const removeButton = canRemove && (
    <button
      type="button"
      className="vanity-invite-editor__remove-btn"
      disabled={isBusy}
      onClick={() => void handleRemove()}
    >
      <Trash2 size={14} aria-hidden="true" />
      <span>Remove Custom Link</span>
    </button>
  );

  return (
    <div
      ref={sectionRef}
      tabIndex={-1}
      className="server-perk vanity-invite-editor"
      id="section-vanity-invite"
    >
      {allowVanityInvite ? (
        <>
          <div className="vanity-invite-editor__header">
            <div>
              <h3 className="server-perk__title">Custom Invite Link</h3>
              <p className="form-hint">
                Set a memorable link for your server that works alongside standard invite codes.
              </p>
            </div>
            {status?.active && status.slug && (
              <button type="button" className="vanity-invite-editor__copy-btn" onClick={handleCopy}>
                {copied ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                <span>{copied ? 'Copied!' : 'Copy Link'}</span>
              </button>
            )}
          </div>

          <GraceNote status={status} />

          {cooldownActive && cooldownUntil && (
            <output className="vanity-invite-editor__cooldown-banner">
              You can change your custom invite link again after {formatDateLabel(cooldownUntil)}.
            </output>
          )}

          {isLoading ? (
            <div className="vanity-invite-editor__loading">
              <LoadingSpinner size="small" inline />
              <span>Loading custom invite link...</span>
            </div>
          ) : (
            <>
              <div className="form-group">
                <label htmlFor="vanity-invite-slug-input" className="form-label">
                  Invite URL
                </label>
                <div className="vanity-invite-editor__input-wrap">
                  <span className="vanity-invite-editor__prefix" aria-hidden="true">
                    https://{INVITE_HOST}/
                  </span>
                  <input
                    id="vanity-invite-slug-input"
                    type="text"
                    className="form-input vanity-invite-editor__input"
                    value={draftSlug}
                    onChange={(e) => {
                      setDraftSlug(e.target.value.replaceAll(/[^a-zA-Z0-9-]/g, '').toLowerCase());
                      if (error) setError(null);
                      if (successMessage) setSuccessMessage(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (canSave) void handleSave();
                      }
                    }}
                    placeholder="my-server"
                    maxLength={VANITY_SLUG_MAX_LENGTH}
                    disabled={editDisabled}
                    autoComplete="off"
                    spellCheck={false}
                    aria-describedby="vanity-invite-slug-hint"
                  />
                </div>
                <span id="vanity-invite-slug-hint" className="form-hint">
                  3–32 characters: lowercase letters, numbers, and single hyphens. Can be changed
                  once every 24 hours.
                </span>
              </div>

              {status?.slug && typeof status.use_count === 'number' && (
                <div className="vanity-invite-editor__stats">
                  Uses via custom link: <strong>{status.use_count}</strong>
                </div>
              )}

              <ErrorNote message={displayedError} />
              <SuccessNote message={successMessage} />

              <div className="vanity-invite-editor__actions">
                <button
                  type="button"
                  className="server-settings-submit-btn"
                  disabled={!canSave}
                  onClick={() => void handleSave()}
                >
                  {isBusy ? 'Saving...' : 'Save Custom Link'}
                </button>
                {removeButton}
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <LockedPerk
            name="Custom Invite Link"
            benefit="A memorable link that works alongside your standard invite codes."
            flag="allowVanityInvite"
            onSeePlans={onSeePlans}
          />
          <GraceNote status={status} />
          <ErrorNote message={displayedError} />
          <SuccessNote message={successMessage} />
          {removeButton}
        </>
      )}

      <DangerousActionStepUpDialog
        isOpen={pendingStepUp !== null}
        purpose={pendingStepUp?.purpose ?? 'servers.vanity_invite_set'}
        seed={pendingStepUp?.seed}
        intro={pendingStepUp?.intro ?? ''}
        primaryLabel={pendingStepUp?.primaryLabel ?? 'Confirm'}
        busyLabel={pendingStepUp?.busyLabel ?? 'Confirming...'}
        send={pendingStepUp?.send ?? (async () => ({ kind: 'aborted' }))}
        capture={pendingStepUp?.capture}
        describeFailure={describeVanityFailure}
        onSuccess={() => {
          const handler = pendingStepUp?.onSuccess;
          setPendingStepUp(null);
          handler?.();
        }}
        onClose={() => setPendingStepUp(null)}
        onSetUpVerification={() => onSetUpVerification?.(() => setPendingStepUp(null))}
        focusFallback={() => sectionRef.current}
      />
    </div>
  );
};

export default VanityInviteEditor;

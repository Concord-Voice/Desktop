import React, { useState, useEffect, useRef } from 'react';
import { resolveMediaUrl } from '../../utils/ui/resolveMediaUrl';
import { AuthenticatedMediaImage } from '../common/AuthenticatedMediaImage';
import ServerTagBadge from '../common/ServerTagBadge';
import Modal from '../ui/Modal';
import LoadingSpinner from '../Auth/LoadingSpinner';
import { useInviteStore } from '../../stores/chat/inviteStore';
import { useIsServerMember } from '../../hooks/messaging/useIsServerMember';
import { apiFetch } from '../../services/system/apiClient';
import {
  isValidInviteCode,
  isValidServerInviteIdentifier,
  VANITY_SLUG_MIN_LENGTH,
} from '../../utils/messaging/inviteUrl';
import {
  MAX_SERVICE_CODE_LENGTH,
  parseServiceCode,
  serviceCodeKindLabel,
} from '../../../shared/serviceCodes';
import type { ServiceId } from '../../../shared/connectionIdentity';
import {
  OwningServiceSelector,
  connectionDisplayLabel,
  matchStructuredIssuer,
  openConnectionsOnboarding,
  routeActionToService,
  useOwningServicesCatalog,
} from '../Connections/OwningServiceSelector';
import { ServerWithRole, InviteInfoResponse } from '../../types/server';
import './JoinServerModal.css';

interface JoinServerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (server: ServerWithRole) => void;
  initialCode?: string | null;
}

const MAX_IDENTIFIER_LENGTH = MAX_SERVICE_CODE_LENGTH;

/**
 * A code that is not a valid invite may still be a FRIEND code — a different
 * feature with a different entry point — so the message names that rather than
 * saying "invalid" and leaving the user to guess.
 *
 * Lives at module scope rather than inside the preview effect deliberately.
 * Cognitive Complexity aggregates a nested function's branches into its
 * enclosing one, so the try/catch and its two arms counted against the effect
 * and pushed it to 16 against a limit of 15 (`typescript:S3776`). Hoisting is
 * the fix the rule is actually asking for; the alternatives were suppressing it
 * or tuning the threshold, both of which this repo forbids on AI-authored code.
 *
 * Returns the message instead of setting it, so it owns no React state and the
 * caller keeps sole responsibility for the currentness fence.
 */
async function describeUnknownCode(code: string): Promise<string> {
  try {
    const fcRes = await apiFetch(`/api/v1/friends/codes/${encodeURIComponent(code)}`);
    return fcRes.ok
      ? 'This looks like a friend code, not a server invite. Use the Add Friend button in Direct Messages to claim it.'
      : 'Invalid invite code';
  } catch {
    return 'Invalid invite code';
  }
}

function resolveInviteOwner(
  code: string,
  entries: Parameters<typeof OwningServiceSelector>[0]['entries'],
  effectiveServiceId: ServiceId | null,
  localServiceId: ServiceId | null,
  hasSelfHosted: boolean,
  catalogLoaded: boolean
) {
  const parsedCode = parseServiceCode(code, 'community_invite');
  const kindMismatchLabel =
    parsedCode.status === 'kind-mismatch' ? serviceCodeKindLabel(parsedCode.actualKind) : null;
  const issuerMatch =
    parsedCode.status === 'structured'
      ? matchStructuredIssuer(entries, parsedCode.serviceUuid)
      : { status: 'none' as const };
  const issuerEntry = issuerMatch.status === 'unique' ? issuerMatch.entry : null;
  const awaitingCatalog = !catalogLoaded && parsedCode.status === 'structured';
  const ambiguousIssuer =
    catalogLoaded && parsedCode.status === 'structured' && issuerMatch.status === 'ambiguous';
  const unapprovedIssuer =
    catalogLoaded && parsedCode.status === 'structured' && issuerMatch.status === 'none';
  const issuerMismatch =
    parsedCode.status === 'structured' &&
    issuerEntry !== null &&
    effectiveServiceId !== null &&
    issuerEntry.serviceId !== effectiveServiceId;
  const targetServiceId =
    parsedCode.status === 'structured' && issuerEntry !== null
      ? issuerEntry.serviceId
      : effectiveServiceId;
  const switchingService =
    hasSelfHosted && targetServiceId !== null && targetServiceId !== localServiceId;
  return {
    parsedCode,
    kindMismatchLabel,
    issuerEntry,
    awaitingCatalog,
    ambiguousIssuer,
    issuerMismatch,
    unapprovedIssuer,
    targetServiceId,
    switchingService,
  };
}

const JoinServerModal: React.FC<JoinServerModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  initialCode,
}) => {
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState<InviteInfoResponse | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const { localServiceId, entries, hasSelfHosted, catalogLoaded } =
    useOwningServicesCatalog(isOpen);
  const [selectedServiceId, setSelectedServiceId] = useState<ServiceId | null>(null);
  const effectiveServiceId = selectedServiceId ?? localServiceId;
  const {
    parsedCode,
    kindMismatchLabel,
    issuerEntry,
    awaitingCatalog,
    ambiguousIssuer,
    issuerMismatch,
    unapprovedIssuer,
    targetServiceId,
    switchingService,
  } = resolveInviteOwner(
    code,
    entries,
    effectiveServiceId,
    localServiceId,
    hasSelfHosted,
    catalogLoaded
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const previewTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monotonic preview generation. Clearing the timer below only stops a request
  // that has not STARTED; `getInviteInfo` is a plain await with no cancellation,
  // so a request already in flight for a superseded code still resolves and its
  // continuation must ask whether it is still the current one (CodeRabbit, #3353).
  const previewGenerationRef = useRef(0);

  const joinServer = useInviteStore((state) => state.joinServer);
  const getInviteInfo = useInviteStore((state) => state.getInviteInfo);

  // This modal is also where `concord://invite/<code>` deep links land —
  // App.tsx feeds them in as `initialCode` — so this guard covers the reporter's
  // "shouldn't be allowed to join a server they're already a member of ... via
  // the app:// link" half as well as manual code entry (#2372).
  //
  // Strictly `=== true`: `undefined` means the control plane sent no
  // `server_id` and we cannot tell, which must leave Join offered.
  const alreadyMember = useIsServerMember(preview?.server_id) === true;

  // Auto-focus input when modal opens
  useEffect(() => {
    if (!isOpen) return;
    const focusTimer = setTimeout(() => inputRef.current?.focus(), 100);
    return () => clearTimeout(focusTimer);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !initialCode) return;
    // Re-apply the input filter on deep-linked identifiers rather than trusting
    // the IPC payload unvalidated.
    //
    // The disable directive sits DIRECTLY above the call on purpose: it is
    // positional, so prose between it and `setCode` silently disarms it and
    // ESLint reports that only as a warning.
    // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: seeds the modal from a deep-link invite code when opened; not a render loop
    setCode(initialCode.replaceAll(/[^a-zA-Z0-9._-]/g, '').slice(0, MAX_IDENTIFIER_LENGTH));
    // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears stale join success when a new deep-link invite is loaded; not a render loop
    setSuccessMessage(null);
  }, [isOpen, initialCode]);

  // Reset form on close
  useEffect(() => {
    if (!isOpen) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets code when modal closes; not a render loop
      setCode('');
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears preview when modal closes; not a render loop
      setPreview(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets loading state when modal closes; not a render loop
      setIsLoadingPreview(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets joining state when modal closes; not a render loop
      setIsJoining(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears error when modal closes; not a render loop
      setError(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears success message when modal closes; not a render loop
      setSuccessMessage(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets selected owning service when modal closes; not a render loop
      setSelectedServiceId(null);
    }
  }, [isOpen]);

  // Auto-preview when the input matches a valid 8-char invite code or 3–32 char vanity slug
  useEffect(() => {
    if (previewTimeoutRef.current) {
      clearTimeout(previewTimeoutRef.current);
    }
    // Every run of this effect supersedes whatever preview work preceded it.
    previewGenerationRef.current += 1;
    const generation = previewGenerationRef.current;
    const isCurrentPreview = () => previewGenerationRef.current === generation;

    if (kindMismatchLabel !== null) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: immediately refuses wrong code kind with zero network calls
      setPreview(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: stops preview spinner on kind mismatch
      setIsLoadingPreview(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: surfaces explicit kind mismatch message
      setError(`This is a ${kindMismatchLabel}, not a server invite.`);
      return;
    }

    if (awaitingCatalog) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: wait for catalog before evaluating structured issuer
      setPreview(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: avoid spinner flash while catalog loads
      setIsLoadingPreview(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: suppress transient unapproved-issuer error
      setError(null);
      return;
    }

    if (ambiguousIssuer) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: block lookup on duplicate advertised service IDs
      setPreview(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: stop spinner on ambiguous issuer
      setIsLoadingPreview(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: surface ambiguity error
      setError(
        'Multiple approved services advertise this server ID. Remove duplicate approvals in Connections before joining.'
      );
      return;
    }

    if (unapprovedIssuer) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: blocks lookup for unapproved issuers
      setPreview(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: stops preview spinner for unapproved issuers
      setIsLoadingPreview(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: warns that issuer is not yet approved
      setError(
        'This invite belongs to a service that has not been approved on this device. Open Connections to add it first.'
      );
      return;
    }

    if (issuerMismatch || switchingService) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: never query the wrong service for a code
      setPreview(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: stops preview spinner when switching services
      setIsLoadingPreview(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears stale preview error
      setError(
        issuerMismatch && issuerEntry
          ? `Selected service does not match this invite's owner (${connectionDisplayLabel(issuerEntry)}).`
          : null
      );
      return;
    }

    const canPreview = parsedCode.status === 'structured' || isValidServerInviteIdentifier(code);
    if (canPreview) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: shows loading state while fetching invite preview; not a render loop
      setIsLoadingPreview(true);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears error when starting preview fetch; not a render loop
      setError(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears preview when starting a new fetch; not a render loop
      setPreview(null);

      previewTimeoutRef.current = setTimeout(async () => {
        const info = await getInviteInfo(code);
        // A superseded lookup writes NOTHING. Letting it through swapped the card
        // to the previous code's server while the input read the new one — and
        // since `alreadyMember` is derived from `preview.server_id`, the stale row
        // also aimed this modal's membership guard at the wrong server.
        if (!isCurrentPreview()) return;
        setIsLoadingPreview(false);
        if (info) {
          if (info.valid) {
            setPreview(info);
          } else {
            setError('This invite is no longer valid (expired, revoked, or used up)');
          }
        } else {
          const message =
            parsedCode.status === 'legacy' && isValidInviteCode(code)
              ? await describeUnknownCode(code)
              : 'Invalid or expired invite link';
          // Second await, so the fence is re-asked rather than assumed to hold
          // across it. It is asked HERE, once, rather than inside the helper:
          // the helper returns a value and touches no state, so there is exactly
          // one place a stale answer could be written and exactly one guard.
          if (!isCurrentPreview()) return;
          setError(message);
        }
      }, 300);
    } else {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears preview when code is incomplete; not a render loop
      setPreview(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears error when code is incomplete; not a render loop
      setError(null);
      // Required BY the fence above, not incidental to it: an in-flight lookup for
      // the previous complete code used to be what turned the spinner off on its
      // way past. Now that it is fenced out, nothing else would, and the modal sat
      // on "Looking up invite..." forever after a single backspace.
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: stops the spinner when the code is incomplete; not a render loop
      setIsLoadingPreview(false);
    }

    return () => {
      if (previewTimeoutRef.current) {
        clearTimeout(previewTimeoutRef.current);
      }
    };
  }, [
    code,
    getInviteInfo,
    parsedCode.status,
    kindMismatchLabel,
    awaitingCatalog,
    ambiguousIssuer,
    unapprovedIssuer,
    issuerMismatch,
    switchingService,
    issuerEntry,
  ]);

  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Allow legacy codes, vanity slugs, and structured cvci1./cvfc1./cvsi1. envelopes
    const value = e.target.value.replaceAll(/[^a-zA-Z0-9._-]/g, '').slice(0, MAX_IDENTIFIER_LENGTH);
    setCode(value);
    setSuccessMessage(null);
  };

  const handleJoin = async () => {
    if (
      awaitingCatalog ||
      ambiguousIssuer ||
      unapprovedIssuer ||
      issuerMismatch ||
      parsedCode.status === 'kind-mismatch'
    ) {
      return;
    }
    if (switchingService && targetServiceId) {
      const resolvedTarget =
        entries.find((e) => e.serviceId === targetServiceId) ?? entries[0] ?? null;
      setIsJoining(true);
      try {
        const routed = await routeActionToService(
          targetServiceId,
          'join-server',
          code,
          resolvedTarget?.isLive ?? false
        );
        if (routed) {
          onClose();
        } else {
          setError('Could not switch to the owning service. Open Connections to sign in first.');
        }
      } catch {
        setError('Could not switch to the owning service. Open Connections to sign in first.');
      } finally {
        setIsJoining(false);
      }
      return;
    }
    // The disabled button is the visible half; this is the half that survives a
    // form submit reaching here another way (Enter in the code input).
    const canJoin = parsedCode.status === 'structured' || isValidServerInviteIdentifier(code);
    if (!canJoin || !preview?.valid || alreadyMember) return;

    setIsJoining(true);
    setError(null);

    const outcome = await joinServer(code);
    if (outcome.status === 'joined') {
      const serverWithRole: ServerWithRole = {
        ...outcome.response.server,
        role: outcome.response.role as ServerWithRole['role'],
        member_count: 0,
        online_count: 0,
      };
      setSuccessMessage(`Joined ${outcome.response.server.name}!`);

      setTimeout(() => {
        onSuccess(serverWithRole);
        onClose();
      }, 800);
      return;
    }
    setIsJoining(false);
    // `abandoned` means a different account owns the session now — the join
    // happened for the ORIGINAL user, so say nothing to whoever is sitting here.
    //
    // The reason comes from the OUTCOME rather than `inviteStore.error`, which
    // this modal used to read back after its await. That was safe here only
    // because one modal exists at a time, which is an argument about the caller
    // rather than the store — and `InviteEmbed`, which renders one card per
    // invite link, broke it. Reading per call makes the safety structural
    // instead of circumstantial (Gitar, PR #3353).
    if (outcome.status === 'failed') {
      setError(outcome.reason);
      return;
    }
    if (outcome.status === 'abandoned') return;
    // Exhaustiveness sink. Without it a fourth JoinServerOutcome member compiles
    // cleanly here and produces a dead button press — spinner cleared, no error,
    // no success (code review, PR #3353).
    const unreachable: never = outcome;
    return unreachable;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handleJoin();
  };

  const targetEntry =
    targetServiceId !== null
      ? (entries.find((e) => e.serviceId === targetServiceId) ?? entries[0] ?? null)
      : null;
  const submittingLabel = switchingService ? 'Switching...' : 'Joining...';
  const submitLabel =
    switchingService && targetEntry
      ? `Continue on ${connectionDisplayLabel(targetEntry)}`
      : 'Join Server';

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Join a Server" width="medium">
      <form className="join-server-form" onSubmit={handleSubmit}>
        <OwningServiceSelector
          id="join-server-service"
          label="Join server on"
          entries={entries}
          selectedServiceId={effectiveServiceId}
          onSelect={setSelectedServiceId}
          disabled={isJoining}
        />

        {parsedCode.status === 'structured' && issuerEntry && (
          <div className="owning-service-notice">
            <span>
              Owning service: <strong>{connectionDisplayLabel(issuerEntry)}</strong> (
              {issuerEntry.origin})
            </span>
            {issuerMismatch && (
              <div className="owning-service-notice-actions">
                <button
                  type="button"
                  className="owning-service-action-btn"
                  onClick={() => setSelectedServiceId(issuerEntry.serviceId)}
                >
                  Use {connectionDisplayLabel(issuerEntry)}
                </button>
              </div>
            )}
          </div>
        )}

        {unapprovedIssuer && (
          <div className="owning-service-notice">
            <span>Add and approve this service in Connections before joining.</span>
            <div className="owning-service-notice-actions">
              <button
                type="button"
                className="owning-service-action-btn"
                onClick={() => {
                  onClose();
                  openConnectionsOnboarding();
                }}
              >
                Open Connections
              </button>
            </div>
          </div>
        )}

        <div className="form-group">
          <label htmlFor="join-server-code" className="form-label">
            Invite Code or Custom Link
          </label>
          <input
            id="join-server-code"
            ref={inputRef}
            type="text"
            className={`form-input join-code-input ${error ? 'error' : ''}`}
            placeholder="AbCd1234 or my-server"
            value={code}
            onChange={handleCodeChange}
            disabled={isJoining || !!successMessage}
            maxLength={MAX_IDENTIFIER_LENGTH}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="form-hint">
            {code.length}/{MAX_IDENTIFIER_LENGTH} characters
            {code.length > 0 && code.length < VANITY_SLUG_MIN_LENGTH && ' — keep typing'}
          </span>
        </div>

        {/* Loading preview */}
        {isLoadingPreview && (
          <div className="join-preview-loading">
            <LoadingSpinner size="small" inline />
            <span>Looking up invite...</span>
          </div>
        )}

        {/* Server preview */}
        {preview?.valid && (
          <div className="join-server-preview">
            <div className="join-preview-icon">
              {resolveMediaUrl(preview.server_icon) ? (
                <AuthenticatedMediaImage source={preview.server_icon} alt={preview.server_name} />
              ) : (
                <span className="join-preview-initial">
                  {preview.server_name.charAt(0).toUpperCase()}
                </span>
              )}
            </div>
            <div className="join-preview-info">
              <span className="join-preview-name">
                {preview.server_name}
                {preview.server_tag ? (
                  <>
                    {' '}
                    <ServerTagBadge tag={preview.server_tag} size="sm" />
                  </>
                ) : null}
              </span>
              <span className="join-preview-members">
                {preview.member_count} {preview.member_count === 1 ? 'member' : 'members'}
              </span>
            </div>
          </div>
        )}

        {/* Already a member — a statement of fact, not a failure, so it is a
            neutral note rather than the error banner. */}
        {alreadyMember && preview && !successMessage && (
          <div className="join-preview-note">
            You&apos;re already a member of {preview.server_name}.
          </div>
        )}

        {/* Error */}
        {error && (
          <div className="form-error-banner" role="alert">
            <span>{error}</span>
          </div>
        )}

        {/* Success */}
        {successMessage && (
          <div className="form-success-banner">
            <span>{successMessage}</span>
          </div>
        )}

        {/* Actions */}
        <div className="join-server-actions">
          <button
            type="button"
            className="join-server-cancel-btn"
            onClick={onClose}
            disabled={isJoining}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="join-server-submit-btn"
            disabled={
              awaitingCatalog ||
              ambiguousIssuer ||
              unapprovedIssuer ||
              issuerMismatch ||
              parsedCode.status === 'kind-mismatch' ||
              isJoining ||
              !!successMessage ||
              alreadyMember ||
              (!switchingService &&
                ((parsedCode.status !== 'structured' && !isValidServerInviteIdentifier(code)) ||
                  !preview?.valid))
            }
          >
            {isJoining ? (
              <>
                {submittingLabel}
                <LoadingSpinner size="small" inline />
              </>
            ) : (
              submitLabel
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
};

export default JoinServerModal;

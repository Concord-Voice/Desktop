import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Loader2, RotateCcw, WifiOff } from 'lucide-react';
import { useVoiceStore, type SoftDisconnectPromptState } from '../../stores/voice/voiceStore';
import { useSettingsOverlayStore } from '../../stores/ui/settingsOverlayStore';
import { useAuthStore } from '../../stores/auth/authStore';
import { isAcquirePending, subscribeAcquirePending } from '../../services/voice/captureLeaseClient';
import {
  dismissSoftDisconnectSlot,
  dismissUpdateRecoveryPrompt,
  executeSoftDisconnectRejoin,
  releaseAbandonedRejoinLease,
} from '../../services/voice/softDisconnectRejoin';
import './VoiceRejoinPrompt.css';

const MAX_COUNTDOWN_MS = 10_000;
const MIN_COUNTDOWN_GRACE_MS = 3_000;
const PASSIVE_NOTICE_DURATION_MS = 4_000;
const TICK_INTERVAL_MS = 100;

function getPromptTargetTitle(prompt: SoftDisconnectPromptState): string {
  if (prompt.scope === 'server_channel') {
    return prompt.channelName || 'Voice channel';
  }
  if (prompt.conversationName) {
    return prompt.conversationName;
  }
  return prompt.isGroup ? 'Group voice call' : 'Direct message call';
}

function getPromptContextLabel(prompt: SoftDisconnectPromptState): string | null {
  if (prompt.scope === 'server_channel') {
    return prompt.serverName || null;
  }
  if (prompt.conversationName) {
    return prompt.isGroup ? 'Group DM call' : 'Direct message';
  }
  return null;
}

function getPromptFullLabel(prompt: SoftDisconnectPromptState): string {
  if (prompt.scope === 'server_channel') {
    const channel = prompt.channelName || 'voice channel';
    return prompt.serverName ? `${channel} in ${prompt.serverName}` : channel;
  }
  if (prompt.conversationName) {
    return prompt.conversationName;
  }
  return prompt.isGroup ? 'Group voice call' : 'Direct message call';
}

function getPromptIdentity(prompt: SoftDisconnectPromptState): string {
  const scopeId = prompt.scope === 'server_channel' ? prompt.channelId : prompt.conversationId;
  let phase = 'active';
  if (prompt.mode === 'update_recovery' || prompt.fromUpdateRecovery) phase = 'update_recovery';
  else if (prompt.mode === 'expired_notice') phase = 'expired_notice';
  return `${prompt.authGeneration}:${prompt.scope}:${scopeId}:${phase}`;
}

function computeRemainingServerMs(disconnectExpiresAt: string, now: number): number {
  const expiresAtMs = Date.parse(disconnectExpiresAt);
  if (!Number.isFinite(expiresAtMs)) return 0;
  return Math.max(0, expiresAtMs - now);
}

interface VoiceRejoinPromptCardProps {
  prompt: SoftDisconnectPromptState;
  portalTarget: HTMLElement;
  inSettingsDialog: boolean;
}

const VoiceRejoinPromptCard: React.FC<VoiceRejoinPromptCardProps> = ({
  prompt,
  portalTarget,
  inSettingsDialog,
}) => {
  const acquirePending = useSyncExternalStore(subscribeAcquirePending, isAcquirePending);
  const [isFocusWithin, setIsFocusWithin] = useState(false);

  const [initialTiming] = useState(() => {
    const remainingServerMs = computeRemainingServerMs(prompt.disconnectExpiresAt, Date.now());
    const passiveNotice =
      prompt.mode === 'expired_notice' ||
      (prompt.mode === 'countdown' && remainingServerMs < MIN_COUNTDOWN_GRACE_MS);
    const budgetMs = passiveNotice
      ? PASSIVE_NOTICE_DURATION_MS
      : Math.min(MAX_COUNTDOWN_MS, remainingServerMs);
    return {
      passiveNotice,
      totalMs: Math.max(1, budgetMs),
      initialRemainingMs: budgetMs,
    };
  });

  const isUpdateRecovery = prompt.mode === 'update_recovery' || prompt.fromUpdateRecovery === true;
  const isPassiveNotice =
    !isUpdateRecovery && (initialTiming.passiveNotice || prompt.mode === 'expired_notice');
  const [remainingMs, setRemainingMs] = useState<number>(initialTiming.initialRemainingMs);
  const [announcement, setAnnouncement] = useState<string>('');

  const isRejoining = prompt.mode === 'rejoining';
  const isError = prompt.mode === 'error';
  const isPaused =
    !isUpdateRecovery &&
    !isPassiveNotice &&
    !isRejoining &&
    !isError &&
    (isFocusWithin || acquirePending);

  const pausedRef = useRef(isPaused);
  const focusWithinRef = useRef(isFocusWithin);
  const modeRef = useRef(prompt.mode);
  const expiresAtRef = useRef(prompt.disconnectExpiresAt);
  const authGenRef = useRef(prompt.authGeneration);
  const firedRef = useRef(false);

  pausedRef.current = isPaused;
  focusWithinRef.current = isFocusWithin;
  modeRef.current = prompt.mode;
  expiresAtRef.current = prompt.disconnectExpiresAt;
  authGenRef.current = prompt.authGeneration;

  // One-shot polite screen-reader announcement via rAF, respecting visibilityState.
  const fullLabel = getPromptFullLabel(prompt);
  const initialSeconds = Math.max(
    1,
    Math.min(10, Math.ceil(initialTiming.initialRemainingMs / 1000))
  );
  let oneShotMessage: string;
  if (isUpdateRecovery) {
    oneShotMessage = `Updated — reconnect to ${fullLabel}? You will rejoin muted.`;
  } else if (isPassiveNotice) {
    oneShotMessage = `You were disconnected from ${fullLabel}.`;
  } else {
    oneShotMessage = `Disconnected from ${fullLabel}. Rejoin within ${initialSeconds} seconds or leave.`;
  }

  useEffect(() => {
    let announced = false;
    let cancelled = false;
    let rafId: number | null = null;

    const scheduleAnnouncement = () => {
      if (announced || cancelled) return;
      if (document.visibilityState !== 'visible') return;
      announced = true;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (!cancelled) {
          setAnnouncement(oneShotMessage);
        }
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        scheduleAnnouncement();
      }
    };

    if (document.visibilityState === 'visible') {
      scheduleAnnouncement();
    } else {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
    };
  }, [oneShotMessage]);

  // Countdown / passive-notice timer strictly bounded by immutable server disconnectExpiresAt.
  useEffect(() => {
    if (isUpdateRecovery) return;
    let lastTickAt = Date.now();
    let currentRemainingMs = initialTiming.initialRemainingMs;

    const timer = globalThis.setInterval(() => {
      if (firedRef.current) return;
      const now = Date.now();
      const delta = Math.max(0, now - lastTickAt);
      lastTickAt = now;

      if (useAuthStore.getState().authGeneration !== authGenRef.current) {
        firedRef.current = true;
        globalThis.clearInterval(timer);
        return;
      }

      if (isPassiveNotice) {
        if (focusWithinRef.current) return;
        currentRemainingMs = Math.max(0, currentRemainingMs - delta);
        setRemainingMs(currentRemainingMs);
        if (currentRemainingMs <= 0) {
          firedRef.current = true;
          globalThis.clearInterval(timer);
          useVoiceStore.getState().clearSoftDisconnectPrompt({ keepCaptureLease: true });
          releaseAbandonedRejoinLease();
        }
        return;
      }

      const serverRemainingMs = computeRemainingServerMs(expiresAtRef.current, now);
      if (serverRemainingMs <= 0) {
        firedRef.current = true;
        globalThis.clearInterval(timer);
        setRemainingMs(0);
        void dismissSoftDisconnectSlot();
        useVoiceStore.getState().clearSoftDisconnectPrompt();
        return;
      }

      const currentMode = modeRef.current;
      if (currentMode === 'rejoining' || currentMode === 'error') {
        return;
      }

      if (pausedRef.current) {
        const clamped = Math.min(currentRemainingMs, serverRemainingMs);
        if (clamped !== currentRemainingMs) {
          currentRemainingMs = clamped;
          setRemainingMs(currentRemainingMs);
        }
        return;
      }

      currentRemainingMs = Math.max(0, Math.min(currentRemainingMs - delta, serverRemainingMs));
      setRemainingMs(currentRemainingMs);

      if (currentRemainingMs <= 0) {
        firedRef.current = true;
        globalThis.clearInterval(timer);
        void dismissSoftDisconnectSlot();
      }
    }, TICK_INTERVAL_MS);

    return () => {
      globalThis.clearInterval(timer);
    };
  }, [initialTiming.initialRemainingMs, isPassiveNotice, isUpdateRecovery]);

  const handleFocus = () => {
    setIsFocusWithin(true);
  };

  const handleBlur = (event: React.FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsFocusWithin(false);
    }
  };

  const handleClosePassiveNotice = () => {
    if (firedRef.current) return;
    firedRef.current = true;
    useVoiceStore.getState().clearSoftDisconnectPrompt({ keepCaptureLease: true });
    releaseAbandonedRejoinLease();
  };

  const displaySeconds = Math.max(0, Math.min(10, Math.ceil(remainingMs / 1000)));
  const totalSeconds = Math.max(1, Math.min(10, Math.ceil(initialTiming.totalMs / 1000)));
  const smoothRatio = Math.max(0, Math.min(1, remainingMs / initialTiming.totalMs));
  const steppedRatio = Math.max(0, Math.min(1, displaySeconds / totalSeconds));

  const targetTitle = getPromptTargetTitle(prompt);
  const contextLabel = getPromptContextLabel(prompt);

  const rootClassName = inSettingsDialog
    ? 'voice-rejoin-prompt voice-rejoin-prompt--in-settings'
    : 'voice-rejoin-prompt';

  const countdownStatusText = getCountdownStatusText(isRejoining, isPaused, displaySeconds);

  let bodyContent: React.ReactNode;
  if (isUpdateRecovery) {
    bodyContent = (
      <>
        <div className="voice-rejoin-prompt__body">
          <span className="voice-rejoin-prompt__icon-wrap" aria-hidden="true">
            <RotateCcw size={15} />
          </span>
          <div className="voice-rejoin-prompt__content">
            <p className="voice-rejoin-prompt__title" title={targetTitle}>
              Updated — reconnect to {targetTitle}?
            </p>
            <div className="voice-rejoin-prompt__meta">
              {contextLabel && (
                <>
                  <span className="voice-rejoin-prompt__context" title={contextLabel}>
                    {contextLabel}
                  </span>
                  <span className="voice-rejoin-prompt__sep" aria-hidden="true">
                    ·
                  </span>
                </>
              )}
              <span className="voice-rejoin-prompt__countdown">
                {isRejoining ? 'Rejoining…' : 'Rejoins muted'}
              </span>
            </div>
          </div>
          <div className="voice-rejoin-prompt__actions">
            <button
              type="button"
              className="voice-rejoin-prompt__btn voice-rejoin-prompt__btn--rejoin"
              disabled={isRejoining}
              aria-busy={isRejoining || undefined}
              onClick={() => {
                void executeSoftDisconnectRejoin();
              }}
            >
              {isRejoining ? (
                <>
                  <Loader2 size={13} aria-hidden="true" className="voice-rejoin-prompt__spinner" />
                  Rejoining…
                </>
              ) : (
                <>
                  <RotateCcw size={13} aria-hidden="true" />
                  Rejoin
                </>
              )}
            </button>
            <button
              type="button"
              className="voice-rejoin-prompt__btn voice-rejoin-prompt__btn--leave"
              disabled={isRejoining}
              onClick={() => {
                dismissUpdateRecoveryPrompt();
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
        {isError && prompt.errorMessage && (
          <div className="voice-rejoin-prompt__error" role="alert">
            <AlertCircle size={14} aria-hidden="true" className="voice-rejoin-prompt__error-icon" />
            <span>{prompt.errorMessage}</span>
          </div>
        )}
      </>
    );
  } else if (isPassiveNotice) {
    bodyContent = (
      <div className="voice-rejoin-prompt__body">
        <span className="voice-rejoin-prompt__icon-wrap" aria-hidden="true">
          <WifiOff size={15} />
        </span>
        <div className="voice-rejoin-prompt__content">
          <p className="voice-rejoin-prompt__notice-text">
            You were disconnected from {fullLabel}.
          </p>
        </div>
        <div className="voice-rejoin-prompt__actions">
          <button
            type="button"
            className="voice-rejoin-prompt__btn voice-rejoin-prompt__btn--leave"
            onClick={handleClosePassiveNotice}
          >
            Close
          </button>
        </div>
      </div>
    );
  } else {
    bodyContent = (
      <>
        <div className="voice-rejoin-prompt__body">
          <span className="voice-rejoin-prompt__icon-wrap" aria-hidden="true">
            <WifiOff size={15} />
          </span>

          <div className="voice-rejoin-prompt__content">
            <p className="voice-rejoin-prompt__title" title={targetTitle}>
              Disconnected from {targetTitle}
            </p>
            <div className="voice-rejoin-prompt__meta">
              {contextLabel && (
                <>
                  <span className="voice-rejoin-prompt__context" title={contextLabel}>
                    {contextLabel}
                  </span>
                  <span className="voice-rejoin-prompt__sep" aria-hidden="true">
                    ·
                  </span>
                </>
              )}
              <span className="voice-rejoin-prompt__countdown">{countdownStatusText}</span>
            </div>
          </div>

          <div className="voice-rejoin-prompt__actions">
            <button
              type="button"
              className="voice-rejoin-prompt__btn voice-rejoin-prompt__btn--rejoin"
              disabled={isRejoining}
              aria-busy={isRejoining || undefined}
              onClick={() => {
                void executeSoftDisconnectRejoin();
              }}
            >
              {isRejoining ? (
                <>
                  <Loader2 size={13} aria-hidden="true" className="voice-rejoin-prompt__spinner" />
                  Rejoining…
                </>
              ) : (
                <>
                  <RotateCcw size={13} aria-hidden="true" />
                  Rejoin
                </>
              )}
            </button>
            <button
              type="button"
              className="voice-rejoin-prompt__btn voice-rejoin-prompt__btn--leave"
              disabled={isRejoining}
              onClick={() => {
                firedRef.current = true;
                void dismissSoftDisconnectSlot();
              }}
            >
              Leave
            </button>
          </div>
        </div>

        {isError && prompt.errorMessage && (
          <div className="voice-rejoin-prompt__error" role="alert">
            <AlertCircle size={14} aria-hidden="true" className="voice-rejoin-prompt__error-icon" />
            <span>{prompt.errorMessage}</span>
          </div>
        )}

        <div className="voice-rejoin-prompt__progress-track" aria-hidden="true">
          <div
            className="voice-rejoin-prompt__progress-fill voice-rejoin-prompt__progress-fill--smooth"
            style={{ transform: `scaleX(${smoothRatio})` }}
          />
          <div
            className="voice-rejoin-prompt__progress-fill voice-rejoin-prompt__progress-fill--stepped"
            style={{ transform: `scaleX(${steppedRatio})` }}
          />
        </div>
      </>
    );
  }

  return createPortal(
    <section
      className={rootClassName}
      aria-label="Voice reconnect prompt"
      data-testid="voice-rejoin-prompt"
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <div className="voice-rejoin-prompt__sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
      {bodyContent}
    </section>,
    portalTarget
  );
};

function getCountdownStatusText(
  isRejoining: boolean,
  isPaused: boolean,
  displaySeconds: number
): string {
  if (isRejoining) return 'Rejoining…';
  if (isPaused) return 'Paused';
  return `${displaySeconds}s`;
}

const VoiceRejoinPrompt: React.FC = () => {
  const prompt = useVoiceStore((s) => s.softDisconnectPrompt);
  const settingsDialogEl = useSettingsOverlayStore((s) =>
    s.open !== null ? s.dialogElement : null
  );
  const [rejoinAnnouncement, setRejoinAnnouncement] = useState<{
    mounted: boolean;
    text: string;
  }>({ mounted: false, text: '' });

  useEffect(() => {
    let rafId: number | null = null;
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    let lastPrompt = useVoiceStore.getState().softDisconnectPrompt;

    const unsubscribe = useVoiceStore.subscribe((state) => {
      const prev = lastPrompt;
      lastPrompt = state.softDisconnectPrompt;

      if (
        prev?.mode === 'rejoining' &&
        prev.coldStart &&
        state.softDisconnectPrompt === null &&
        state.connectionState === 'connected' &&
        state.isMuted
      ) {
        const message = `Rejoined ${getPromptFullLabel(prev)} muted.`;
        if (rafId !== null) cancelAnimationFrame(rafId);
        if (clearTimer !== null) clearTimeout(clearTimer);
        setRejoinAnnouncement({ mounted: true, text: '' });
        rafId = requestAnimationFrame(() => {
          rafId = null;
          setRejoinAnnouncement({ mounted: true, text: message });
        });
        clearTimer = globalThis.setTimeout(() => {
          clearTimer = null;
          setRejoinAnnouncement({ mounted: false, text: '' });
        }, PASSIVE_NOTICE_DURATION_MS);
      }
    });

    return () => {
      unsubscribe();
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (clearTimer !== null) clearTimeout(clearTimer);
    };
  }, []);

  const portalTarget = settingsDialogEl ?? document.body;

  if (!prompt) {
    if (!rejoinAnnouncement.mounted) return null;
    return createPortal(
      <div className="voice-rejoin-prompt__sr-only" role="status" aria-live="polite">
        {rejoinAnnouncement.text}
      </div>,
      portalTarget
    );
  }

  return (
    <VoiceRejoinPromptCard
      key={getPromptIdentity(prompt)}
      prompt={prompt}
      portalTarget={portalTarget}
      inSettingsDialog={settingsDialogEl !== null}
    />
  );
};

export default VoiceRejoinPrompt;

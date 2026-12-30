import React, { useCallback, useEffect, useId, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTopLayerDialog } from '../../hooks/ui/useTopLayerDialog';
import { useChannelStore } from '../../stores/chat/channelStore';
import { useDMStore } from '../../stores/chat/dmStore';
import { useServerStore } from '../../stores/chat/serverStore';
import { useUpdateStatusStore } from '../../stores/ui/updateStatusStore';
import { useVoiceStore } from '../../stores/voice/voiceStore';
import { confirmUpdateInstallWithVoiceRecovery } from '../../services/system/updateInstallGuard';
import './VoiceRestartConfirmDialog.css';

function resolveActiveCallName(): string {
  const voice = useVoiceStore.getState();
  const activeChannelId = voice.activeChannelId;
  if (!activeChannelId) return 'your active voice call';
  if (voice.isDMCall) {
    const conv = useDMStore.getState().conversations.find((c) => c.id === activeChannelId);
    const activeCall = voice.activeDMCalls[activeChannelId];
    return conv?.name ?? (activeCall?.isGroup ? 'your group voice call' : 'your DM voice call');
  }
  const channel = useChannelStore.getState().channels.find((c) => c.id === activeChannelId);
  const serverId =
    voice.activeServerId ?? channel?.server_id ?? voice.channelServerById[activeChannelId] ?? '';
  const server = useServerStore.getState().servers.find((s) => s.id === serverId);
  const channelName = voice.activeChannelName ?? channel?.name;
  if (channelName && server?.name) return `${channelName} in ${server.name}`;
  return channelName ?? 'your voice channel';
}

export const VoiceRestartConfirmDialog: React.FC = () => {
  const isOpen = useUpdateStatusStore((s) => s.voiceRestartConfirmOpen);
  const setVoiceRestartConfirmOpen = useUpdateStatusStore((s) => s.setVoiceRestartConfirmOpen);
  const activeChannelId = useVoiceStore((s) => s.activeChannelId);

  const titleId = useId();
  const { dialogRef } = useTopLayerDialog(isOpen);
  const stayButtonRef = useRef<HTMLButtonElement>(null);

  const handleStay = useCallback(() => {
    setVoiceRestartConfirmOpen(false);
  }, [setVoiceRestartConfirmOpen]);

  const handleRestart = useCallback((e: React.MouseEvent) => {
    // This centered button can sit over the one that opened the prompt, so the
    // second click of a double-click there must not confirm it.
    if (e.detail > 1) return;
    void confirmUpdateInstallWithVoiceRecovery();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    stayButtonRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || !isOpen) return;
    const onClose = () => setVoiceRestartConfirmOpen(false);
    dlg.addEventListener('close', onClose);
    return () => {
      dlg.removeEventListener('close', onClose);
    };
  }, [dialogRef, isOpen, setVoiceRestartConfirmOpen]);

  if (!isOpen) return null;

  const callName = activeChannelId ? resolveActiveCallName() : 'your active voice call';

  return (
    <div className="voice-restart-dialog-overlay">
      <dialog
        ref={dialogRef}
        className="voice-restart-dialog"
        aria-labelledby={titleId}
        data-testid="voice-restart-confirm-dialog"
      >
        <div className="voice-restart-dialog__header">
          <span className="voice-restart-dialog__icon" aria-hidden="true">
            <AlertTriangle size={18} />
          </span>
          <h2 id={titleId} className="voice-restart-dialog__title">
            Restart while in a voice call?
          </h2>
        </div>

        <p className="voice-restart-dialog__body">
          You are currently connected to{' '}
          <strong>
            <bdi>{callName}</bdi>
          </strong>
          . Restarting to install the update will disconnect you from the call. After Concord Voice
          finishes updating, it will offer to reconnect you (muted by default).
        </p>

        <div className="voice-restart-dialog__actions">
          <button
            ref={stayButtonRef}
            type="button"
            className="voice-restart-dialog__btn secondary"
            onClick={handleStay}
          >
            Stay in Call
          </button>
          <button
            type="button"
            className="voice-restart-dialog__btn primary"
            onClick={handleRestart}
          >
            Restart &amp; Update
          </button>
        </div>
      </dialog>
    </div>
  );
};

export default VoiceRestartConfirmDialog;

import React, { useEffect, useRef } from 'react';
import { HeadphoneOff, MicOff } from 'lucide-react';
import { popoutWindows } from '../../services/voice/popoutWindows';
import { useVoiceStore } from '../../stores/voice/voiceStore';
import { watchedShares } from '../../utils/ui/popoutLayout';
import { PopoutFrame } from './PopoutFrame';
import { PopoutScreen } from './PopoutScreen';

/** Longer than the 3 s re-tune window that follows a codec change (voiceService). */
const SHARE_WAIT_MS = 5_000;

interface StreamPopoutProps {
  id: string;
  sharerUserId: string;
}

/** One person's screen share. It follows the person, because a codec change ends the share. */
export const StreamPopout: React.FC<StreamPopoutProps> = ({ id, sharerUserId }) => {
  const sharer = useVoiceStore((s) => s.participants[sharerUserId]);
  const share = useVoiceStore((s) =>
    watchedShares(s.activeScreenShares, s.tunedInScreenShares).find(
      (candidate) => candidate.userId === sharerUserId
    )
  );
  const reconnecting = useVoiceStore((s) => s.connectionState === 'reconnecting');
  const isMuted = useVoiceStore((s) => s.isMuted);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const statusRef = useRef<HTMLOutputElement>(null);

  const sharerLeft = !sharer && !reconnecting;
  useEffect(() => {
    if (sharerLeft) popoutWindows.close(id);
  }, [sharerLeft, id]);

  const waiting = !share && !reconnecting;
  useEffect(() => {
    // This window's timer: the main window's timers slow down while it is hidden.
    const view = statusRef.current?.ownerDocument.defaultView;
    if (!waiting || !view) return undefined;
    const timer = view.setTimeout(() => popoutWindows.close(id), SHARE_WAIT_MS);
    return () => view.clearTimeout(timer);
  }, [waiting, id]);

  const name = sharer?.displayName || sharer?.username || 'Unknown';

  let stage: React.ReactNode;
  if (reconnecting) {
    stage = <span className="popout__placeholder">Reconnecting…</span>;
  } else if (share) {
    stage = (
      <PopoutScreen
        sharerUserId={sharerUserId}
        sharerName={name}
        stream={sharer?.screenStream}
        remotePaused={share.paused ?? false}
      />
    );
  } else {
    stage = <span className="popout__placeholder">{`Waiting for ${name}'s screen`}</span>;
  }

  return (
    <PopoutFrame
      id={id}
      kind="screen"
      title={`${name}'s screen`}
      rootLabel={`Screen pop-out, ${name}'s screen`}
      headerStatus={
        // There is no mic button here, so this is what shows that the shortcut worked.
        <>
          {isMuted && <MicOff className="popout__glyph" role="img" aria-label="You're muted" />}
          {isDeafened && (
            <HeadphoneOff className="popout__glyph" role="img" aria-label="You're deafened" />
          )}
        </>
      }
    >
      {() => (
        // An <output> is a polite status region. It takes spans and the video, not blocks.
        <output ref={statusRef} className="popout__status">
          {stage}
        </output>
      )}
    </PopoutFrame>
  );
};

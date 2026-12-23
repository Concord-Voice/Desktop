import React, { useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  HeadphoneOff,
  Headphones,
  Mic,
  MicOff,
  MonitorOff,
  PhoneOff,
  Video,
  VideoOff,
} from 'lucide-react';
import { popoutWindows } from '../../services/voice/popoutWindows';
import { useUserStore } from '../../stores/auth/userStore';
import { useNotificationNavigationStore } from '../../stores/ui/notificationNavigationStore';
import {
  useVoiceStore,
  type ActiveScreenShare,
  type VoiceParticipant,
} from '../../stores/voice/voiceStore';
import {
  featuredShare,
  gridFor,
  orderPeople,
  pickVisible,
  stripCells,
  type HeldSpeaker,
} from '../../utils/ui/popoutLayout';
import { PopoutButton, PopoutFrame, type PopoutLayout } from './PopoutFrame';
import { PopoutParticipantCard } from './PopoutParticipantCard';
import { PopoutScreen } from './PopoutScreen';
import {
  MIC_PAUSED_TITLE,
  deafenTitle,
  getVoiceService,
  leaveVoice,
  muteTitle,
  toggleCamera,
  toggleDeafen,
  toggleMute,
} from './voiceControlActions';
import './CallPopout.css';

type VoiceSnapshot = ReturnType<typeof useVoiceStore.getState>;

/** The one status line. The first row that applies wins; '' means there is nothing to say. */
function statusText(s: VoiceSnapshot): string {
  if (s.connectionState === 'reconnecting') return 'Reconnecting…';
  if (s.mediaPolicyPaused.mic !== undefined) return MIC_PAUSED_TITLE;
  if (s.videoSlotError) return s.videoSlotError;
  if (s.mediaPolicyPaused.camera !== undefined) {
    return 'Your camera was paused. Turn it off and on to try again.';
  }
  if (s.mediaPolicyPaused.screen !== undefined) {
    return 'Your screen share was paused. Stop it, then share again from the main window.';
  }
  if (s.screenAudio.mode === 'interrupted' || s.mediaPolicyPaused['screen-audio'] !== undefined) {
    return 'Shared sound stopped. Check the main window.';
  }
  return s.isScreenSharing ? "You're sharing your screen" : '';
}

function callName(s: VoiceSnapshot): string {
  const named = s.activeChannelName?.trim();
  if (named) return named;
  if (s.isDMCall) return s.isGroupDM ? 'Group voice call' : 'Direct message call';
  return 'Voice call';
}

async function stopSharing(): Promise<void> {
  const voiceService = await getVoiceService();
  // The same call starts a share when none is running.
  if (useVoiceStore.getState().isScreenSharing) await voiceService.toggleScreenShare();
}

/** Show the call in the main window, then close the pop-out. */
async function returnToCall(id: string): Promise<void> {
  const { isDMCall, dmConversationId, activeChannelId, activeServerId, setVideoSlotError } =
    useVoiceStore.getState();
  const { setPendingNavigation } = useNotificationNavigationStore.getState();
  if (isDMCall && dmConversationId) {
    setPendingNavigation({ type: 'dm', targetId: dmConversationId });
  } else if (activeChannelId && activeServerId) {
    setPendingNavigation({ type: 'channel', targetId: activeChannelId, serverId: activeServerId });
  }
  let shown = false;
  try {
    shown = (await globalThis.electron?.pip?.returnToCall(id)) === true;
  } catch {
    /* reported below */
  }
  if (shown) popoutWindows.close(id);
  else setVideoSlotError("Couldn't switch to the call. Open Concord Voice and select it there.");
}

const CallControls: React.FC = () => {
  const isMuted = useVoiceStore((s) => s.isMuted);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const isVideoOn = useVoiceStore((s) => s.isVideoOn);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const micPoliced = useVoiceStore((s) => s.mediaPolicyPaused.mic !== undefined);
  const reconnecting = useVoiceStore((s) => s.connectionState === 'reconnecting');
  const localUserId = useUserStore((s) => s.user?.id);
  const isServerMuted = useVoiceStore(
    (s) => !!localUserId && s.participants[localUserId]?.serverMuted === true
  );
  const isServerDeafened = useVoiceStore(
    (s) => !!localUserId && s.participants[localUserId]?.serverDeafened === true
  );
  const groupRef = useRef<HTMLFieldSetElement>(null);

  // When Stop Sharing goes away while it has focus, keep the keyboard user in the controls.
  // Not on another button: a repeated key press must not toggle a device.
  useEffect(() => {
    const group = groupRef.current;
    if (isScreenSharing || !group) return;
    const { activeElement, body } = group.ownerDocument;
    if (activeElement === body) group.focus();
  }, [isScreenSharing]);

  const micOff = isMuted || isServerMuted || micPoliced;
  const soundOff = isDeafened || isServerDeafened;
  const cameraLabel = isVideoOn ? 'Stop Video' : 'Start Video';

  return (
    <fieldset
      ref={groupRef}
      className="call-popout__controls"
      aria-label="Call controls"
      tabIndex={-1}
    >
      <PopoutButton
        label={muteTitle(micPoliced, isServerMuted, isMuted)}
        icon={micOff ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
        on={micOff}
        locked={isServerMuted || micPoliced}
        onClick={() => {
          void toggleMute();
        }}
      />
      <PopoutButton
        label={deafenTitle(isServerDeafened, isDeafened)}
        icon={soundOff ? <HeadphoneOff aria-hidden="true" /> : <Headphones aria-hidden="true" />}
        on={soundOff}
        locked={isServerDeafened}
        onClick={() => {
          void toggleDeafen();
        }}
      />
      <PopoutButton
        label={cameraLabel}
        title={reconnecting ? 'Reconnecting…' : cameraLabel}
        icon={isVideoOn ? <VideoOff aria-hidden="true" /> : <Video aria-hidden="true" />}
        on={isVideoOn}
        locked={reconnecting}
        onClick={toggleCamera}
      />
      {isScreenSharing && (
        <PopoutButton
          label="Stop Sharing"
          icon={<MonitorOff aria-hidden="true" />}
          onClick={stopSharing}
        />
      )}
      <PopoutButton
        label="Leave Voice"
        icon={<PhoneOff aria-hidden="true" />}
        danger
        onClick={leaveVoice}
      />
    </fieldset>
  );
};

interface CallStageProps {
  layout: PopoutLayout;
  people: readonly VoiceParticipant[];
  share: ActiveScreenShare | undefined;
}

/** How many cards the stage shows, and in how many columns. */
function stageSlots(
  { tier, width, height }: PopoutLayout,
  count: number,
  sharing: boolean
): { columns: number; slots: number } {
  if (tier === 'mini') {
    // One featured card, or both people of a two-person call. Never a "+N" cell.
    const both = count === 2 ? 2 : 1;
    return { columns: both, slots: both };
  }
  const grid = gridFor(count, width, height);
  const cells = sharing ? stripCells(count, width, tier) : grid.cells;
  // The last cell becomes "+N" when people do not fit.
  return { columns: grid.columns, slots: count > cells ? Math.max(1, cells - 1) : cells };
}

/** The featured share with a strip of cards, or the cards alone. */
const CallStage: React.FC<CallStageProps> = ({ layout, people, share }) => {
  const { tier } = layout;
  const activeSpeakerId = useVoiceStore((s) => s.activeSpeakerId);
  const activeScreenShares = useVoiceStore((s) => s.activeScreenShares);
  const localUserId = useUserStore((s) => s.user?.id);
  const [held, setHeld] = useState<HeldSpeaker | null>(null);

  const { columns, slots } = stageSlots(layout, people.length, share !== undefined);
  // eslint-disable-next-line @eslint-react/purity -- intentional: a speaker's 3 s hold is checked against the clock whenever the store changes, so no timer is needed; a second render with the returned `held` picks the same people
  const picked = pickVisible(people, slots, activeSpeakerId, held, Date.now());
  if (picked.held !== held) setHeld(picked.held);

  let size: React.ComponentProps<typeof PopoutParticipantCard>['size'] = 'cell';
  if (share) size = 'strip';
  else if (slots === 1) size = 'featured';

  const sharers = new Set(Object.values(activeScreenShares).map(({ userId }) => userId));
  const hiddenCount = tier === 'mini' ? 0 : picked.hidden.length;
  const cards = (
    <ul
      className={share ? 'call-popout__strip' : 'call-popout__grid'}
      aria-label="People in this call"
      style={share ? undefined : { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {picked.visible.map((person) => (
        <PopoutParticipantCard
          key={person.userId}
          participant={person}
          isLocal={person.userId === localUserId}
          isSharing={sharers.has(person.userId)}
          size={size}
        />
      ))}
      {hiddenCount > 0 && (
        <li className={`popout-card popout-card--${size} call-popout__more`}>
          <span aria-hidden="true">+{hiddenCount}</span>
          <span className="popout__sr-only">
            {`${hiddenCount} more ${hiddenCount === 1 ? 'person' : 'people'}: ${picked.hidden
              .map((person) => person.displayName || person.username)
              .join(', ')}`}
          </span>
        </li>
      )}
    </ul>
  );
  if (!share) return cards;

  const sharer = people.find((person) => person.userId === share.userId);
  const sharerName = share.displayName || share.username;
  const speaker = people.find((person) => person.userId === activeSpeakerId);
  const speakerName = speaker?.displayName || speaker?.username;
  return (
    <div className="call-popout__with-share">
      <div className="call-popout__share">
        <PopoutScreen
          sharerUserId={share.userId}
          sharerName={sharerName}
          stream={sharer?.screenStream}
          remotePaused={share.paused ?? false}
        />
        <div className="call-popout__chips">
          <span className="popout__chip" title={`${sharerName}'s screen`}>
            <span className="popout__chip-text">{`${sharerName}'s screen`}</span>
          </span>
          {tier === 'mini' && speakerName && (
            <span className="popout__chip" title={speakerName}>
              <AudioLines size={12} aria-hidden="true" />
              <span className="popout__chip-text">{speakerName}</span>
              <span className="popout__sr-only">, speaking</span>
            </span>
          )}
        </div>
      </div>
      {tier !== 'mini' && cards}
    </div>
  );
};

/** The call in a small window. It only displays: the main window keeps the call and audio. */
export const CallPopout: React.FC<{ id: string }> = ({ id }) => {
  const participants = useVoiceStore((s) => s.participants);
  const share = useVoiceStore((s) =>
    featuredShare(s.dominantScreenShareId, s.activeScreenShares, s.tunedInScreenShares)
  );
  const reconnecting = useVoiceStore((s) => s.connectionState === 'reconnecting');
  const name = useVoiceStore(callName);
  const status = useVoiceStore(statusText);
  const localUserId = useUserStore((s) => s.user?.id);

  // While reconnecting the streams are dead, so everyone shows an avatar.
  const people = orderPeople(participants, localUserId).map((person) =>
    reconnecting ? { ...person, videoStream: undefined } : person
  );
  const canReturn = typeof globalThis.electron?.pip?.returnToCall === 'function';

  return (
    <PopoutFrame
      id={id}
      kind="call"
      title={name}
      rootLabel={`Call pop-out, ${name}`}
      onReturn={canReturn ? () => returnToCall(id) : undefined}
      footer={
        <footer className="call-popout__footer">
          <output className="call-popout__status" title={status || undefined}>
            {status}
          </output>
          <CallControls />
        </footer>
      }
    >
      {(layout) => (
        <CallStage layout={layout} people={people} share={reconnecting ? undefined : share} />
      )}
    </PopoutFrame>
  );
};

const mockReleaseVoiceJoin = vi.fn();
vi.mock('@/renderer/services/voice/captureLeaseClient', () => ({
  releaseVoiceJoinWhenCapturesSettle: (...args: unknown[]) => mockReleaseVoiceJoin(...args),
}));

import {
  useVoiceStore,
  MAX_TUNED_SCREEN_SHARES,
  VOICE_EVENT_RANK,
  channelVoiceMemberFromApi,
  type VoiceParticipant,
  type SoftDisconnectPromptState,
} from '@/renderer/stores/voice/voiceStore';
import type { VoiceRosterSnapshotPayload } from '@/renderer/types/ws-events';
import { resetAllStores } from '../../helpers/store-helpers';

beforeEach(() => {
  mockReleaseVoiceJoin.mockReset();
  resetAllStores();
  useVoiceStore.getState().reset();
  // Clear fields that reset() preserves (device IDs, layout prefs)
  useVoiceStore.setState({
    audioInputDeviceId: null,
    audioOutputDeviceId: null,
    videoDeviceId: null,
    qualityTier: 'standard',
    effectiveQualityTier: 'standard',
    voiceTextChatHeight: 300,
    voiceTextChatWidth: 350,
    voiceTextChatLayout: 'horizontal',
    keepActiveWhileUnfocused: false,
    channelVoiceMembers: {},
    serverVoiceCounts: {},
    voiceControlsPinned: false,
    voiceControlsPoppedOut: false,
  });
  localStorage.clear();
});

const mockParticipant: VoiceParticipant = {
  userId: 'user-1',
  username: 'alice',
  isMuted: false,
  isDeafened: false,
  isVideoOn: false,
  isScreenSharing: false,
  isSpeaking: false,
  serverMuted: false,
  serverDeafened: false,
};

describe('voiceStore', () => {
  describe('channel management', () => {
    it('sets active channel', () => {
      useVoiceStore.getState().setActiveChannel('voice-1', 'General', 'server-1');
      expect(useVoiceStore.getState().activeChannelId).toBe('voice-1');
    });

    it('reset clears voice state', () => {
      useVoiceStore.getState().setActiveChannel('voice-1', 'General', 'server-1');
      useVoiceStore.getState().addParticipant(mockParticipant);
      useVoiceStore.getState().setJoinError('Choose another microphone and try again.');

      useVoiceStore.getState().reset();

      const state = useVoiceStore.getState();
      expect(state.activeChannelId).toBeNull();
      expect(Object.keys(state.participants)).toHaveLength(0);
      expect(state.connectionState).toBe('disconnected');
      expect(state.joinError).toBeNull();
    });
  });

  describe('self state toggles', () => {
    it('toggles muted', () => {
      useVoiceStore.getState().setMuted(true);
      expect(useVoiceStore.getState().isMuted).toBe(true);

      useVoiceStore.getState().setMuted(false);
      expect(useVoiceStore.getState().isMuted).toBe(false);
    });

    it('toggles deafened', () => {
      useVoiceStore.getState().setDeafened(true);
      expect(useVoiceStore.getState().isDeafened).toBe(true);
    });

    it('toggles video', () => {
      useVoiceStore.getState().setVideoOn(true);
      expect(useVoiceStore.getState().isVideoOn).toBe(true);
    });

    it('toggles screen sharing', () => {
      useVoiceStore.getState().setScreenSharing(true);
      expect(useVoiceStore.getState().isScreenSharing).toBe(true);
    });
  });

  describe('participant management', () => {
    it('adds participant', () => {
      useVoiceStore.getState().addParticipant(mockParticipant);
      expect(Object.keys(useVoiceStore.getState().participants)).toHaveLength(1);
      expect(useVoiceStore.getState().participants['user-1']?.username).toBe('alice');
    });

    it('updates participant', () => {
      useVoiceStore.getState().addParticipant(mockParticipant);
      useVoiceStore.getState().updateParticipant('user-1', { isMuted: true, isSpeaking: true });

      const p = useVoiceStore.getState().participants['user-1'];
      expect(p?.isMuted).toBe(true);
      expect(p?.isSpeaking).toBe(true);
    });

    it('removes participant', () => {
      useVoiceStore.getState().addParticipant(mockParticipant);
      useVoiceStore.getState().removeParticipant('user-1');
      expect(Object.keys(useVoiceStore.getState().participants)).toHaveLength(0);
    });
  });

  describe('connection state', () => {
    it('transitions connection state', () => {
      useVoiceStore.getState().setConnectionState('connecting');
      expect(useVoiceStore.getState().connectionState).toBe('connecting');

      useVoiceStore.getState().setConnectionState('connected');
      expect(useVoiceStore.getState().connectionState).toBe('connected');

      useVoiceStore.getState().setConnectionState('failed');
      expect(useVoiceStore.getState().connectionState).toBe('failed');
    });
  });

  describe('audio quality tiers', () => {
    it('sets quality tier', () => {
      useVoiceStore.getState().setQualityTier('hifi');
      expect(useVoiceStore.getState().qualityTier).toBe('hifi');
    });
  });

  describe('device selection', () => {
    it('sets audio input device', () => {
      useVoiceStore.getState().setAudioInputDevice('mic-1');
      expect(useVoiceStore.getState().audioInputDeviceId).toBe('mic-1');
    });

    it('sets audio output device', () => {
      useVoiceStore.getState().setAudioOutputDevice('speaker-1');
      expect(useVoiceStore.getState().audioOutputDeviceId).toBe('speaker-1');
    });

    it('sets video device', () => {
      useVoiceStore.getState().setVideoDevice('cam-1');
      expect(useVoiceStore.getState().videoDeviceId).toBe('cam-1');
    });

    it.each([
      {
        kind: 'input',
        setDevice: 'setAudioInputDevice' as const,
        field: 'audioInputDeviceId' as const,
      },
      {
        kind: 'output',
        setDevice: 'setAudioOutputDevice' as const,
        field: 'audioOutputDeviceId' as const,
      },
    ])('normalizes the literal default alias from the $kind setter', ({ setDevice, field }) => {
      useVoiceStore.setState({
        audioInputDeviceId: 'mic-usb',
        audioOutputDeviceId: 'speaker-usb',
        videoDeviceId: 'camera-usb',
        qualityTier: 'hifi',
      });

      useVoiceStore.getState()[setDevice]('default');

      const state = useVoiceStore.getState();
      const persisted = JSON.parse(localStorage.getItem('concord:voice-settings') ?? '{}');
      expect(state[field]).toBe('');
      expect(persisted[field]).toBe('');
      expect(persisted.videoDeviceId).toBe('camera-usb');
      expect(persisted.qualityTier).toBe('hifi');
      expect(
        persisted[field === 'audioInputDeviceId' ? 'audioOutputDeviceId' : 'audioInputDeviceId']
      ).toBe(field === 'audioInputDeviceId' ? 'speaker-usb' : 'mic-usb');
    });

    it('preserves communications device choices when audio setters persist selection', () => {
      useVoiceStore.getState().setAudioInputDevice('communications');
      useVoiceStore.getState().setAudioOutputDevice('communications');

      const state = useVoiceStore.getState();
      const persisted = JSON.parse(localStorage.getItem('concord:voice-settings') ?? '{}');
      expect(state.audioInputDeviceId).toBe('communications');
      expect(state.audioOutputDeviceId).toBe('communications');
      expect(persisted.audioInputDeviceId).toBe('communications');
      expect(persisted.audioOutputDeviceId).toBe('communications');
    });
  });

  // ===== Screen share management =====

  describe('screen share management', () => {
    it('adds available screen share', () => {
      useVoiceStore.getState().addAvailableScreenShare({
        producerId: 'p1',
        userId: 'u1',
        username: 'alice',
      });
      expect(useVoiceStore.getState().availableScreenShares).toHaveLength(1);
    });

    it('prevents duplicate screen shares', () => {
      const share = { producerId: 'p1', userId: 'u1', username: 'alice' };
      useVoiceStore.getState().addAvailableScreenShare(share);
      useVoiceStore.getState().addAvailableScreenShare(share);
      expect(useVoiceStore.getState().availableScreenShares).toHaveLength(1);
    });

    it('removes screen share by producerId', () => {
      useVoiceStore.getState().addAvailableScreenShare({
        producerId: 'p1',
        userId: 'u1',
        username: 'alice',
      });
      useVoiceStore.getState().removeAvailableScreenShare('p1');
      expect(useVoiceStore.getState().availableScreenShares).toHaveLength(0);
    });

    it('clears all screen shares', () => {
      useVoiceStore
        .getState()
        .addAvailableScreenShare({ producerId: 'p1', userId: 'u1', username: 'alice' });
      useVoiceStore
        .getState()
        .addAvailableScreenShare({ producerId: 'p2', userId: 'u2', username: 'bob' });
      useVoiceStore.getState().clearAvailableScreenShares();
      expect(useVoiceStore.getState().availableScreenShares).toHaveLength(0);
    });
  });

  // ===== Channel voice members =====

  describe('channel voice members', () => {
    it('sets members for a channel', () => {
      useVoiceStore.getState().setChannelVoiceMembers('ch1', [
        { userId: 'u1', username: 'alice' },
        { userId: 'u2', username: 'bob' },
      ]);
      expect(useVoiceStore.getState().channelVoiceMembers['ch1']).toHaveLength(2);
    });

    it('adds member and prevents duplicates', () => {
      useVoiceStore.getState().addChannelVoiceMember('ch1', { userId: 'u1', username: 'alice' });
      useVoiceStore.getState().addChannelVoiceMember('ch1', { userId: 'u1', username: 'alice' });
      expect(useVoiceStore.getState().channelVoiceMembers['ch1']).toHaveLength(1);
    });

    it('removes member and cleans up empty channels', () => {
      useVoiceStore.getState().addChannelVoiceMember('ch1', { userId: 'u1', username: 'alice' });
      useVoiceStore.getState().removeChannelVoiceMember('ch1', 'u1');
      expect(useVoiceStore.getState().channelVoiceMembers['ch1']).toBeUndefined();
    });

    it('clears all channel voice members', () => {
      useVoiceStore.getState().addChannelVoiceMember('ch1', { userId: 'u1', username: 'alice' });
      useVoiceStore.getState().addChannelVoiceMember('ch2', { userId: 'u2', username: 'bob' });
      useVoiceStore.getState().clearAllChannelVoiceMembers();
      expect(Object.keys(useVoiceStore.getState().channelVoiceMembers)).toHaveLength(0);
    });
  });

  // ===== Voice text chat =====

  describe('voice text chat', () => {
    it('toggles voice text chat', () => {
      expect(useVoiceStore.getState().showVoiceTextChat).toBe(false);
      useVoiceStore.getState().toggleVoiceTextChat();
      expect(useVoiceStore.getState().showVoiceTextChat).toBe(true);
      useVoiceStore.getState().toggleVoiceTextChat();
      expect(useVoiceStore.getState().showVoiceTextChat).toBe(false);
    });

    it('sets voice text chat height and persists', () => {
      useVoiceStore.getState().setVoiceTextChatHeight(500);
      expect(useVoiceStore.getState().voiceTextChatHeight).toBe(500);
      expect(localStorage.getItem('concord:voice-text-chat-height')).toBe('500');
    });

    it('sets voice text chat layout and persists', () => {
      useVoiceStore.getState().setVoiceTextChatLayout('vertical');
      expect(useVoiceStore.getState().voiceTextChatLayout).toBe('vertical');
      expect(localStorage.getItem('concord:voice-text-chat-layout')).toBe('vertical');
    });

    it('toggles voice text chat layout', () => {
      expect(useVoiceStore.getState().voiceTextChatLayout).toBe('horizontal');
      useVoiceStore.getState().toggleVoiceTextChatLayout();
      expect(useVoiceStore.getState().voiceTextChatLayout).toBe('vertical');
      useVoiceStore.getState().toggleVoiceTextChatLayout();
      expect(useVoiceStore.getState().voiceTextChatLayout).toBe('horizontal');
    });

    it('sets voice text chat width and persists', () => {
      useVoiceStore.getState().setVoiceTextChatWidth(400);
      expect(useVoiceStore.getState().voiceTextChatWidth).toBe(400);
      expect(localStorage.getItem('concord:voice-text-chat-width')).toBe('400');
    });
  });

  // ===== Server voice counts =====

  describe('server voice counts', () => {
    it('sets server voice count', () => {
      useVoiceStore.getState().setServerVoiceCount('s1', 5);
      expect(useVoiceStore.getState().serverVoiceCounts['s1']).toBe(5);
    });

    it('increments server voice count', () => {
      useVoiceStore.getState().setServerVoiceCount('s1', 3);
      useVoiceStore.getState().incrementServerVoiceCount('s1');
      expect(useVoiceStore.getState().serverVoiceCounts['s1']).toBe(4);
    });

    it('increments from zero when no previous count', () => {
      useVoiceStore.getState().incrementServerVoiceCount('s2');
      expect(useVoiceStore.getState().serverVoiceCounts['s2']).toBe(1);
    });

    it('decrements server voice count', () => {
      useVoiceStore.getState().setServerVoiceCount('s1', 3);
      useVoiceStore.getState().decrementServerVoiceCount('s1');
      expect(useVoiceStore.getState().serverVoiceCounts['s1']).toBe(2);
    });

    it('does not go below zero', () => {
      useVoiceStore.getState().setServerVoiceCount('s1', 0);
      useVoiceStore.getState().decrementServerVoiceCount('s1');
      expect(useVoiceStore.getState().serverVoiceCounts['s1']).toBe(0);
    });
  });

  // ===== Multi-stream screen share =====

  describe('multi-stream screen share', () => {
    it('tuneIn adds mapping and recalculates slots', () => {
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      expect(useVoiceStore.getState().tunedInScreenShares['prod-1']).toBe('cons-1');
      expect(useVoiceStore.getState().maxVideoSlots).toBe(45); // 50 - 5
    });

    it('first tuneIn while front-center enters the stage with focus + a valid dominant', () => {
      // Pills / auto-tune / a preserved default 'front-center' mode reach the
      // stage without toggleVoiceViewMode or handleFocusStream. A persisted
      // 'equal' stageLayout (or null dominant) would otherwise render an equal
      // grid with no dominant / no ←→ cycling.
      useVoiceStore.setState({
        voiceViewMode: 'front-center',
        stageLayout: 'equal',
        dominantScreenShareId: null,
      });

      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');

      const s = useVoiceStore.getState();
      expect(s.stageLayout).toBe('focus');
      expect(s.dominantScreenShareId).toBe('prod-1');
    });

    it('first tuneIn while in tile view leaves stage layout + dominant untouched', () => {
      useVoiceStore.setState({
        voiceViewMode: 'tile',
        stageLayout: 'equal',
        dominantScreenShareId: null,
      });

      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');

      const s = useVoiceStore.getState();
      expect(s.stageLayout).toBe('equal');
      expect(s.dominantScreenShareId).toBeNull();
    });

    it('subsequent tuneIns preserve a user-chosen equal stage layout', () => {
      useVoiceStore.setState({ voiceViewMode: 'front-center' });
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1'); // enters stage -> focus
      // User switches to the equal sub-layout once a second share exists.
      useVoiceStore.getState().tuneIn('prod-2', 'cons-2');
      useVoiceStore.setState({ stageLayout: 'equal' });

      useVoiceStore.getState().tuneIn('prod-3', 'cons-3');

      const s = useVoiceStore.getState();
      expect(s.stageLayout).toBe('equal'); // not clobbered by a non-entry tuneIn
      expect(s.dominantScreenShareId).toBe('prod-1'); // unchanged
    });

    it('tuneOut removes mapping', () => {
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.getState().tuneOut('prod-1');
      expect(useVoiceStore.getState().tunedInScreenShares['prod-1']).toBeUndefined();
      expect(useVoiceStore.getState().maxVideoSlots).toBe(50);
    });

    it('tuneOut updates dominant when removing dominant share', () => {
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.getState().tuneIn('prod-2', 'cons-2');
      useVoiceStore.getState().setDominantScreenShare('prod-1');

      useVoiceStore.getState().tuneOut('prod-1');
      // Dominant should switch to remaining share
      expect(useVoiceStore.getState().dominantScreenShareId).toBe('prod-2');
    });

    it('setDominantScreenShare accepts a tuned-in id', () => {
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.getState().setDominantScreenShare('prod-1');
      expect(useVoiceStore.getState().dominantScreenShareId).toBe('prod-1');
    });

    it('recalculateMaxVideoSlots', () => {
      useVoiceStore.getState().tuneIn('p1', 'c1');
      useVoiceStore.getState().tuneIn('p2', 'c2');
      useVoiceStore.getState().recalculateMaxVideoSlots();
      expect(useVoiceStore.getState().maxVideoSlots).toBe(40); // 50 - (2 * 5)
    });
  });

  // ===== Layout sections =====

  describe('layout sections', () => {
    it('toggles user frame bar', () => {
      const initial = useVoiceStore.getState().showUserFrameBar;
      useVoiceStore.getState().toggleUserFrameBar();
      expect(useVoiceStore.getState().showUserFrameBar).toBe(!initial);
    });

    it('toggles stream bar', () => {
      const initial = useVoiceStore.getState().showStreamBar;
      useVoiceStore.getState().toggleStreamBar();
      expect(useVoiceStore.getState().showStreamBar).toBe(!initial);
    });

    it('sets user frame bar height', () => {
      useVoiceStore.getState().setUserFrameBarHeight(200);
      expect(useVoiceStore.getState().userFrameBarHeight).toBe(200);
    });

    it('sets stream bar height', () => {
      useVoiceStore.getState().setStreamBarHeight(150);
      expect(useVoiceStore.getState().streamBarHeight).toBe(150);
    });

    it('sets and toggles stage layout', () => {
      useVoiceStore.getState().setStageLayout('focus');
      expect(useVoiceStore.getState().stageLayout).toBe('focus');

      useVoiceStore.getState().toggleStageLayout();
      expect(useVoiceStore.getState().stageLayout).toBe('equal');
    });

    it('sets and toggles voice view mode', () => {
      useVoiceStore.getState().setVoiceViewMode('front-center');
      useVoiceStore.getState().toggleVoiceViewMode();
      expect(useVoiceStore.getState().voiceViewMode).toBe('tile');

      useVoiceStore.getState().toggleVoiceViewMode();
      expect(useVoiceStore.getState().voiceViewMode).toBe('front-center');
    });

    it('toggling into front-center forces focus layout + a valid dominant', () => {
      // Streams tuned in via pills (no explicit focus) with a persisted 'equal'
      // layout must not leave the front-center view rendering an equal grid with
      // no dominant / no ←→ cycling.
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.getState().tuneIn('prod-2', 'cons-2');
      useVoiceStore.setState({
        voiceViewMode: 'tile',
        stageLayout: 'equal',
        dominantScreenShareId: null,
      });

      useVoiceStore.getState().toggleVoiceViewMode();

      const s = useVoiceStore.getState();
      expect(s.voiceViewMode).toBe('front-center');
      expect(s.stageLayout).toBe('focus');
      expect(s.dominantScreenShareId).toBe('prod-1'); // first tuned-in share
    });

    it('toggling into front-center preserves an already-valid dominant', () => {
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.getState().tuneIn('prod-2', 'cons-2');
      useVoiceStore.getState().setDominantScreenShare('prod-2');
      useVoiceStore.setState({ voiceViewMode: 'tile', stageLayout: 'equal' });

      useVoiceStore.getState().toggleVoiceViewMode();

      const s = useVoiceStore.getState();
      expect(s.voiceViewMode).toBe('front-center');
      expect(s.stageLayout).toBe('focus');
      expect(s.dominantScreenShareId).toBe('prod-2');
    });

    it('setVoiceViewMode into front-center forces focus + a valid dominant (VoiceViewSwitch path)', () => {
      // The VoiceViewSwitch buttons call setVoiceViewMode directly, not
      // toggleVoiceViewMode, so the front-center entry invariant must hold on
      // this path too — otherwise clicking the switch renders an equal grid
      // with no dominant / no ←→ cycling.
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.getState().tuneIn('prod-2', 'cons-2');
      useVoiceStore.setState({
        voiceViewMode: 'tile',
        stageLayout: 'equal',
        dominantScreenShareId: null,
      });

      useVoiceStore.getState().setVoiceViewMode('front-center');

      const s = useVoiceStore.getState();
      expect(s.voiceViewMode).toBe('front-center');
      expect(s.stageLayout).toBe('focus');
      expect(s.dominantScreenShareId).toBe('prod-1'); // first tuned-in share
    });

    it('setVoiceViewMode into front-center preserves an already-valid dominant', () => {
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.getState().tuneIn('prod-2', 'cons-2');
      useVoiceStore.getState().setDominantScreenShare('prod-2');
      useVoiceStore.setState({ voiceViewMode: 'tile', stageLayout: 'equal' });

      useVoiceStore.getState().setVoiceViewMode('front-center');

      const s = useVoiceStore.getState();
      expect(s.voiceViewMode).toBe('front-center');
      expect(s.stageLayout).toBe('focus');
      expect(s.dominantScreenShareId).toBe('prod-2');
    });

    it('setVoiceViewMode to tile leaves the stage layout untouched', () => {
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.setState({ voiceViewMode: 'front-center', stageLayout: 'equal' });

      useVoiceStore.getState().setVoiceViewMode('tile');

      const s = useVoiceStore.getState();
      expect(s.voiceViewMode).toBe('tile');
      expect(s.stageLayout).toBe('equal');
    });

    it('re-confirming the already-active front-center is idempotent (keeps an equal stage sublayout)', () => {
      // In front-center the user can pick the 'equal' stage sublayout via the
      // VoiceStage layout toggle. Re-clicking the already-active Front 'n Center
      // segment must not run the entry repair and clobber that choice to 'focus'
      // — the repair fires only on an actual transition into front-center.
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.getState().setDominantScreenShare('prod-1');
      useVoiceStore.setState({ voiceViewMode: 'front-center', stageLayout: 'equal' });

      useVoiceStore.getState().setVoiceViewMode('front-center');

      const s = useVoiceStore.getState();
      expect(s.voiceViewMode).toBe('front-center');
      expect(s.stageLayout).toBe('equal'); // preserved, not forced to 'focus'
      expect(s.dominantScreenShareId).toBe('prod-1');
    });

    it('toggling to tile view leaves the stage layout untouched', () => {
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.setState({ voiceViewMode: 'front-center', stageLayout: 'equal' });

      useVoiceStore.getState().toggleVoiceViewMode();

      const s = useVoiceStore.getState();
      expect(s.voiceViewMode).toBe('tile');
      expect(s.stageLayout).toBe('equal');
    });

    it('preserves voiceViewMode across reset (layout preference)', () => {
      useVoiceStore.getState().setVoiceViewMode('tile');
      useVoiceStore.getState().reset();
      expect(useVoiceStore.getState().voiceViewMode).toBe('tile');
      // Restore the default so state does not leak into later tests
      useVoiceStore.getState().setVoiceViewMode('front-center');
    });

    it('setDominantScreenShare ignores ids that are not tuned in (producer-close race)', () => {
      useVoiceStore.getState().tuneIn('prod-1', 'cons-1');
      useVoiceStore.getState().setDominantScreenShare('prod-1');
      // A stale focus click for an already-closed producer must not stick.
      useVoiceStore.getState().setDominantScreenShare('prod-ghost');
      expect(useVoiceStore.getState().dominantScreenShareId).toBe('prod-1');
      useVoiceStore.getState().setDominantScreenShare(null);
      expect(useVoiceStore.getState().dominantScreenShareId).toBeNull();
    });
  });

  // ===== PiP windows =====

  describe('PiP windows', () => {
    it('adds PiP window', () => {
      useVoiceStore.getState().addPipWindow('pip-1');
      expect(useVoiceStore.getState().pipWindows).toContain('pip-1');
    });

    it('prevents duplicate PiP windows', () => {
      useVoiceStore.getState().addPipWindow('pip-1');
      useVoiceStore.getState().addPipWindow('pip-1');
      expect(useVoiceStore.getState().pipWindows).toHaveLength(1);
    });

    it('removes PiP window', () => {
      useVoiceStore.getState().addPipWindow('pip-1');
      useVoiceStore.getState().removePipWindow('pip-1');
      expect(useVoiceStore.getState().pipWindows).toHaveLength(0);
    });
  });

  // ===== Stream focus =====

  describe('stream focus', () => {
    it('sets keepActiveWhileUnfocused and persists', () => {
      useVoiceStore.getState().setKeepActiveWhileUnfocused(true);
      expect(useVoiceStore.getState().keepActiveWhileUnfocused).toBe(true);
      expect(localStorage.getItem('concord:keep-active-unfocused')).toBe('true');
    });

    it('sets local stream paused', () => {
      useVoiceStore.getState().setLocalStreamPaused(true);
      expect(useVoiceStore.getState().localStreamPaused).toBe(true);
    });
  });

  // ===== Persistent voice controls =====

  describe('persistent voice controls', () => {
    it('toggles voice controls pinned', () => {
      expect(useVoiceStore.getState().voiceControlsPinned).toBe(false);
      useVoiceStore.getState().toggleVoiceControlsPinned();
      expect(useVoiceStore.getState().voiceControlsPinned).toBe(true);
    });

    it('sets voice controls popped out', () => {
      useVoiceStore.getState().setVoiceControlsPoppedOut(true);
      expect(useVoiceStore.getState().voiceControlsPoppedOut).toBe(true);
    });

    it('sets persistent text chat height', () => {
      useVoiceStore.getState().setPersistentTextChatHeight(250);
      expect(useVoiceStore.getState().persistentTextChatHeight).toBe(250);
    });
  });

  // ===== DM voice calls =====

  describe('DM voice calls', () => {
    it('sets DM call state', () => {
      useVoiceStore.getState().setDMCall(true, 'conv-1');
      expect(useVoiceStore.getState().isDMCall).toBe(true);
      expect(useVoiceStore.getState().dmConversationId).toBe('conv-1');
    });

    it('clears DM call state', () => {
      useVoiceStore.getState().setDMCall(true, 'conv-1');
      useVoiceStore.getState().setDMCall(false);
      expect(useVoiceStore.getState().isDMCall).toBe(false);
      expect(useVoiceStore.getState().dmConversationId).toBeNull();
    });
  });

  // ===== Bandwidth saving =====

  describe('bandwidth saving', () => {
    it('sets solo bandwidth saving', () => {
      useVoiceStore.getState().setSoloBandwidthSaving(true);
      expect(useVoiceStore.getState().isSoloBandwidthSaving).toBe(true);
    });

    it('sets solo bandwidth notification', () => {
      useVoiceStore.getState().setSoloBandwidthNotification(true);
      expect(useVoiceStore.getState().soloBandwidthNotification).toBe(true);
    });
  });

  // ===== Codec management =====

  describe('codec management', () => {
    it('sets codec floor', () => {
      useVoiceStore.getState().setCodecFloor(['video/VP8', 'video/VP9']);
      expect(useVoiceStore.getState().codecFloor).toEqual(['video/VP8', 'video/VP9']);
    });

    it('sets active camera codec', () => {
      useVoiceStore.getState().setActiveCameraCodec('video/h264');
      expect(useVoiceStore.getState().activeCameraCodec).toBe('video/h264');
    });

    it('sets active screen codec', () => {
      useVoiceStore.getState().setActiveScreenCodec('video/av1');
      expect(useVoiceStore.getState().activeScreenCodec).toBe('video/av1');
    });
  });

  // ===== Packet loss & health =====

  describe('packet loss and health', () => {
    it('sets packet loss without warning', () => {
      useVoiceStore.getState().setPacketLoss(2.5);
      expect(useVoiceStore.getState().packetLossPercent).toBe(2.5);
      expect(useVoiceStore.getState().packetLossWarning).toBe(false);
    });

    it('sets packet loss with warning threshold', () => {
      useVoiceStore.getState().setPacketLoss(10, 5);
      expect(useVoiceStore.getState().packetLossPercent).toBe(10);
      expect(useVoiceStore.getState().packetLossWarning).toBe(true);
    });

    it('clears warning when below threshold', () => {
      useVoiceStore.getState().setPacketLoss(10, 5);
      useVoiceStore.getState().setPacketLoss(3, 5);
      expect(useVoiceStore.getState().packetLossWarning).toBe(false);
    });

    it('sets decoder health', () => {
      useVoiceStore.getState().setDecoderHealth('red');
      expect(useVoiceStore.getState().decoderHealth).toBe('red');
    });
  });

  // ===== Video slot error =====

  describe('video slot error', () => {
    it('sets error message', () => {
      useVoiceStore.getState().setVideoSlotError('Max slots reached');
      expect(useVoiceStore.getState().videoSlotError).toBe('Max slots reached');
    });

    it('clears error', () => {
      useVoiceStore.getState().setVideoSlotError('error');
      useVoiceStore.getState().setVideoSlotError(null);
      expect(useVoiceStore.getState().videoSlotError).toBeNull();
    });
  });

  // ===== Active speaker =====

  describe('active speaker', () => {
    it('sets active speaker', () => {
      useVoiceStore.getState().setActiveSpeaker('user-1');
      expect(useVoiceStore.getState().activeSpeakerId).toBe('user-1');
    });

    it('clears active speaker', () => {
      useVoiceStore.getState().setActiveSpeaker('user-1');
      useVoiceStore.getState().setActiveSpeaker(null);
      expect(useVoiceStore.getState().activeSpeakerId).toBeNull();
    });
  });

  // ===== setParticipants + clearParticipants =====

  describe('bulk participant operations', () => {
    it('sets multiple participants at once', () => {
      useVoiceStore.getState().setParticipants([
        { ...mockParticipant, userId: 'u1', username: 'alice' },
        { ...mockParticipant, userId: 'u2', username: 'bob' },
      ]);
      expect(Object.keys(useVoiceStore.getState().participants)).toHaveLength(2);
    });

    it('clears all participants', () => {
      useVoiceStore.getState().addParticipant(mockParticipant);
      useVoiceStore.getState().clearParticipants();
      expect(Object.keys(useVoiceStore.getState().participants)).toHaveLength(0);
    });
  });

  // ===== Reset preserves preferences =====

  describe('reset preserves preferences', () => {
    it('preserves device settings on reset', () => {
      useVoiceStore.getState().setAudioInputDevice('my-mic');
      useVoiceStore.getState().setAudioOutputDevice('my-speaker');
      useVoiceStore.getState().setVideoDevice('my-cam');
      useVoiceStore.getState().setQualityTier('hifi');

      useVoiceStore.getState().reset();

      const state = useVoiceStore.getState();
      expect(state.audioInputDeviceId).toBe('my-mic');
      expect(state.audioOutputDeviceId).toBe('my-speaker');
      expect(state.videoDeviceId).toBe('my-cam');
      expect(state.qualityTier).toBe('hifi');
    });

    it('preserves layout settings on reset', () => {
      useVoiceStore.getState().setVoiceTextChatHeight(500);
      useVoiceStore.getState().setVoiceTextChatWidth(400);
      useVoiceStore.getState().setKeepActiveWhileUnfocused(true);

      useVoiceStore.getState().reset();

      const state = useVoiceStore.getState();
      expect(state.voiceTextChatHeight).toBe(500);
      expect(state.voiceTextChatWidth).toBe(400);
      expect(state.keepActiveWhileUnfocused).toBe(true);
    });

    it('clears transient state on reset', () => {
      useVoiceStore.getState().setConnectionState('connected');
      useVoiceStore.getState().setActiveChannel('ch1', 'General', 's1');
      useVoiceStore.getState().setMuted(true);
      useVoiceStore.getState().addParticipant(mockParticipant);
      useVoiceStore.getState().setSoloBandwidthSaving(true);
      useVoiceStore.getState().setCodecFloor(['video/VP8']);

      useVoiceStore.getState().reset();

      const state = useVoiceStore.getState();
      expect(state.connectionState).toBe('disconnected');
      expect(state.activeChannelId).toBeNull();
      expect(state.isMuted).toBe(false);
      expect(Object.keys(state.participants)).toHaveLength(0);
      expect(state.isSoloBandwidthSaving).toBe(false);
      expect(state.codecFloor).toBeNull();
    });
  });

  // ===== Effective quality tier =====

  describe('effective quality tier', () => {
    it('sets effective quality tier independently', () => {
      useVoiceStore.getState().setQualityTier('low');
      useVoiceStore.getState().setEffectiveQualityTier('high');
      expect(useVoiceStore.getState().qualityTier).toBe('low');
      expect(useVoiceStore.getState().effectiveQualityTier).toBe('high');
    });
  });

  // ===== Server voice counts batch =====

  describe('server voice counts batch', () => {
    it('sets all server voice counts at once', () => {
      useVoiceStore.getState().setServerVoiceCounts({ s1: 3, s2: 7 });
      expect(useVoiceStore.getState().serverVoiceCounts).toEqual({ s1: 3, s2: 7 });
    });
  });

  // ===== Server enforcement =====

  describe('server enforcement', () => {
    it('should update participant serverMuted via updateParticipant', () => {
      useVoiceStore.getState().addParticipant({
        ...mockParticipant,
        userId: 'user-1',
        username: 'alice',
      });
      useVoiceStore.getState().updateParticipant('user-1', { serverMuted: true });
      expect(useVoiceStore.getState().participants['user-1']?.serverMuted).toBe(true);
    });

    it('should update participant serverDeafened via updateParticipant', () => {
      useVoiceStore.getState().addParticipant({
        ...mockParticipant,
        userId: 'user-1',
        username: 'alice',
      });
      useVoiceStore.getState().updateParticipant('user-1', { serverDeafened: true });
      expect(useVoiceStore.getState().participants['user-1']?.serverDeafened).toBe(true);
    });

    it('should update channel voice member enforcement state', () => {
      useVoiceStore.getState().setChannelVoiceMembers('ch-1', [
        {
          userId: 'user-1',
          username: 'alice',
          isMuted: false,
          serverMuted: false,
          serverDeafened: false,
        },
      ]);
      useVoiceStore.getState().updateChannelVoiceMember('ch-1', 'user-1', { serverMuted: true });
      const members = useVoiceStore.getState().channelVoiceMembers['ch-1'];
      expect(members?.[0]?.serverMuted).toBe(true);
    });

    it('should not modify other members when updating one', () => {
      useVoiceStore.getState().setChannelVoiceMembers('ch-1', [
        {
          userId: 'user-1',
          username: 'alice',
          isMuted: false,
          serverMuted: false,
          serverDeafened: false,
        },
        {
          userId: 'user-2',
          username: 'bob',
          isMuted: false,
          serverMuted: false,
          serverDeafened: false,
        },
      ]);
      useVoiceStore.getState().updateChannelVoiceMember('ch-1', 'user-1', { serverMuted: true });
      const members = useVoiceStore.getState().channelVoiceMembers['ch-1'];
      expect(members?.[1]?.serverMuted).toBe(false);
    });

    it('should handle updateChannelVoiceMember for non-existent channel', () => {
      // Should not throw
      useVoiceStore
        .getState()
        .updateChannelVoiceMember('nonexistent', 'user-1', { serverMuted: true });
      expect(useVoiceStore.getState().channelVoiceMembers['nonexistent']).toBeUndefined();
    });

    it('should set and clear group DM info', () => {
      useVoiceStore.getState().setGroupDMInfo(true, 'admin');
      expect(useVoiceStore.getState().isGroupDM).toBe(true);
      expect(useVoiceStore.getState().callerDMRole).toBe('admin');

      useVoiceStore.getState().setGroupDMInfo(false, null);
      expect(useVoiceStore.getState().isGroupDM).toBe(false);
      expect(useVoiceStore.getState().callerDMRole).toBeNull();
    });

    it('should set effective permissions', () => {
      useVoiceStore.getState().setEffectivePermissions(0x40000n);
      expect(useVoiceStore.getState().effectivePermissions).toBe(0x40000n);
    });
  });

  // ===== Active DM calls roster (#1219 R4) =====

  describe('activeDMCalls roster', () => {
    it('applyDMVoiceState reduces joined/left/room_empty', () => {
      const s = useVoiceStore.getState();
      s.applyDMVoiceState('CONV', 'joined', 'u1', 5);
      s.applyDMVoiceState('CONV', 'joined', 'u2', 5);
      expect(useVoiceStore.getState().activeDMCalls['CONV']).toEqual({
        callId: null,
        isGroup: true,
        participantIds: ['u1', 'u2'],
        participants: {},
        total: 5,
      });
      s.applyDMVoiceState('CONV', 'left', 'u1', 5);
      expect(useVoiceStore.getState().activeDMCalls['CONV']?.participantIds).toEqual(['u2']);
      s.applyDMVoiceState('CONV', 'room_empty', undefined, 5);
      expect(useVoiceStore.getState().activeDMCalls['CONV']).toBeUndefined();
    });

    it('applyDMVoiceState does not duplicate a re-joining user', () => {
      const s = useVoiceStore.getState();
      s.applyDMVoiceState('CONV', 'joined', 'u1', 3);
      s.applyDMVoiceState('CONV', 'joined', 'u1', 3);
      expect(useVoiceStore.getState().activeDMCalls['CONV']?.participantIds).toEqual(['u1']);
    });

    it('applyDMVoiceState deletes the entry when the last participant leaves', () => {
      const s = useVoiceStore.getState();
      s.applyDMVoiceState('CONV', 'joined', 'u1', 3);
      s.applyDMVoiceState('CONV', 'left', 'u1', 3);
      expect(useVoiceStore.getState().activeDMCalls['CONV']).toBeUndefined();
    });

    it('applyDMVoiceState ignores joined/left with no userId', () => {
      const s = useVoiceStore.getState();
      s.applyDMVoiceState('CONV', 'joined', undefined, 3);
      expect(useVoiceStore.getState().activeDMCalls['CONV']).toBeUndefined();
    });

    it('seedActiveDMCall hydrates the roster', () => {
      useVoiceStore.getState().seedActiveDMCall('CONV', ['u1', 'u2'], 5);
      expect(useVoiceStore.getState().activeDMCalls['CONV']).toEqual({
        callId: null,
        isGroup: true,
        participantIds: ['u1', 'u2'],
        participants: {},
        total: 5,
      });
    });

    it('clearActiveDMCall removes the roster entry', () => {
      useVoiceStore.getState().seedActiveDMCall('CONV', ['u1'], 5);
      useVoiceStore.getState().clearActiveDMCall('CONV');
      expect(useVoiceStore.getState().activeDMCalls['CONV']).toBeUndefined();
    });

    it('reset preserves activeDMCalls across call leave', () => {
      useVoiceStore.getState().seedActiveDMCall('CONV', ['u1'], 5);
      useVoiceStore.getState().reset();
      expect(useVoiceStore.getState().activeDMCalls['CONV']?.participantIds).toEqual(['u1']);
    });
  });

  // ===== Realtime voice rosters & soft-presence (Task 2) =====

  describe('realtime voice rosters and soft-presence', () => {
    const serverChannelId = '11111111-1111-4111-8111-111111111111';
    const serverId = '22222222-2222-4222-8222-222222222222';
    const dmConvId = '33333333-3333-4333-8333-333333333333';
    const dmCallId = '44444444-4444-4444-8444-444444444444';
    const aliceId = '550e8400-e29b-41d4-a716-446655440001';
    const bobId = '550e8400-e29b-41d4-a716-446655440002';

    const buildSnapshot = (
      selfSoftDisconnect: VoiceRosterSnapshotPayload['self_soft_disconnect'],
      snapshotTsUs = Date.now() * 1000
    ): VoiceRosterSnapshotPayload => ({
      snapshot_ts_us: snapshotTsUs,
      server_channels: {
        [serverChannelId]: {
          server_id: serverId,
          participants: [
            {
              user_id: aliceId,
              username: 'alice',
              display_name: 'Alice',
              avatar_url: '/api/v1/media/avatars/alice',
              is_muted: true,
              is_deafened: false,
              is_video_on: false,
              is_screen_sharing: false,
              server_muted: false,
              server_deafened: false,
              joined_at: '2026-12-10T20:55:00.000000Z',
              connection_state: 'connected',
              disconnected_at: null,
              disconnect_expires_at: null,
              event_ts_us: 1_796_936_100_000_000,
            },
            {
              user_id: bobId,
              username: 'bob',
              display_name: null,
              avatar_url: null,
              is_muted: false,
              is_deafened: true,
              is_video_on: false,
              is_screen_sharing: false,
              server_muted: false,
              server_deafened: false,
              joined_at: '2026-12-10T20:56:00.000000Z',
              connection_state: 'soft_disconnected',
              disconnected_at: '2026-12-10T20:57:00.000000Z',
              disconnect_expires_at: '2026-12-10T20:58:00.000000Z',
              event_ts_us: 1_796_936_200_000_000,
            },
          ],
        },
      },
      dm_calls: {
        [dmConvId]: {
          call_id: dmCallId,
          is_group: true,
          participants: [
            {
              user_id: aliceId,
              username: 'alice',
              display_name: 'Alice',
              avatar_url: '/api/v1/media/avatars/alice',
              is_muted: false,
              is_deafened: false,
              is_video_on: false,
              is_screen_sharing: false,
              server_muted: false,
              server_deafened: false,
              joined_at: '2026-12-10T20:55:30.000000Z',
              connection_state: 'connected',
              disconnected_at: null,
              disconnect_expires_at: null,
              event_ts_us: 1_796_936_150_000_000,
            },
          ],
        },
      },
      self_soft_disconnect: selfSoftDisconnect,
    });

    it('applyVoiceRosterSnapshot seeds channelVoiceMembers, activeDMCalls, voiceEventCursor, hasVoiceRosterSnapshot, and countdown prompt', () => {
      vi.useFakeTimers();
      try {
        const now = new Date('2026-12-10T20:57:04.000Z').getTime();
        vi.setSystemTime(now);
        const disconnectedAt = new Date(now - 5_000).toISOString();
        const disconnectExpiresAt = new Date(now + 55_000).toISOString();

        useVoiceStore.getState().applyVoiceRosterSnapshot(
          buildSnapshot(
            {
              scope: 'server_channel',
              server_id: serverId,
              server_name: 'Ops',
              channel_id: serverChannelId,
              channel_name: 'Standup',
              disconnected_at: disconnectedAt,
              disconnect_expires_at: disconnectExpiresAt,
            },
            now * 1000
          ),
          7
        );

        const state = useVoiceStore.getState();
        expect(state.hasVoiceRosterSnapshot).toBe(true);

        const chMembers = state.channelVoiceMembers[serverChannelId];
        expect(chMembers).toHaveLength(2);
        expect(chMembers?.[0]).toMatchObject({
          userId: aliceId,
          username: 'alice',
          displayName: 'Alice',
          avatarUrl: '/api/v1/media/avatars/alice',
          isMuted: true,
          connectionState: 'connected',
          disconnectedAt: null,
          disconnectExpiresAt: null,
          eventTsUs: 1_796_936_100_000_000,
        });
        expect(chMembers?.[1]).toMatchObject({
          userId: bobId,
          username: 'bob',
          isDeafened: true,
          connectionState: 'soft_disconnected',
          disconnectedAt: '2026-12-10T20:57:00.000000Z',
          disconnectExpiresAt: '2026-12-10T20:58:00.000000Z',
          eventTsUs: 1_796_936_200_000_000,
        });

        const dmCall = state.activeDMCalls[dmConvId];
        expect(dmCall).toMatchObject({
          callId: dmCallId,
          isGroup: true,
          participantIds: [aliceId],
          total: 1,
        });
        expect(dmCall?.participants[aliceId]).toMatchObject({
          userId: aliceId,
          username: 'alice',
          connectionState: 'connected',
        });

        expect(state.voiceEventCursor[serverChannelId]?.[aliceId]).toEqual({
          tsUs: 1_796_936_100_000_000,
          rank: VOICE_EVENT_RANK.joined,
        });
        expect(state.voiceEventCursor[serverChannelId]?.[bobId]).toEqual({
          tsUs: 1_796_936_200_000_000,
          rank: VOICE_EVENT_RANK.soft_disconnected,
        });
        expect(state.voiceEventCursor[dmConvId]?.[aliceId]).toEqual({
          tsUs: 1_796_936_150_000_000,
          rank: VOICE_EVENT_RANK.joined,
        });

        expect(state.softDisconnectPrompt).toEqual({
          scope: 'server_channel',
          serverId,
          serverName: 'Ops',
          channelId: serverChannelId,
          channelName: 'Standup',
          disconnectedAt,
          disconnectExpiresAt,
          coldStart: true,
          privacyIntent: null,
          authGeneration: 7,
          mode: 'countdown',
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('applyVoiceRosterSnapshot sets expired_notice mode when < 3s of server grace remains', () => {
      vi.useFakeTimers();
      try {
        const now = new Date('2026-12-10T20:57:04.000Z').getTime();
        vi.setSystemTime(now);
        const disconnectedAt = new Date(now - 58_000).toISOString();
        const disconnectExpiresAt = new Date(now + 2_000).toISOString();

        useVoiceStore.getState().applyVoiceRosterSnapshot(
          buildSnapshot(
            {
              scope: 'dm_call',
              conversation_id: dmConvId,
              conversation_name: 'Design Sync',
              is_group: true,
              call_id: dmCallId,
              disconnected_at: disconnectedAt,
              disconnect_expires_at: disconnectExpiresAt,
            },
            now * 1000
          ),
          9
        );

        expect(useVoiceStore.getState().softDisconnectPrompt).toEqual({
          scope: 'dm_call',
          conversationId: dmConvId,
          conversationName: 'Design Sync',
          isGroup: true,
          callId: dmCallId,
          disconnectedAt,
          disconnectExpiresAt,
          coldStart: true,
          privacyIntent: null,
          authGeneration: 9,
          mode: 'expired_notice',
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('markParticipantSoftDisconnected updates participants, channelVoiceMembers, activeDMCalls, and clears speaking/activeSpeakerId', () => {
      const s = useVoiceStore.getState();
      s.setActiveChannel(serverChannelId, 'Standup', serverId);
      s.addParticipant({
        ...mockParticipant,
        userId: aliceId,
        username: 'alice',
        isSpeaking: true,
      });
      s.setActiveSpeaker(aliceId);
      s.setChannelVoiceMembers(serverChannelId, [
        channelVoiceMemberFromApi({
          user_id: aliceId,
          username: 'alice',
          is_muted: false,
          connection_state: 'connected',
        }),
      ]);
      s.seedActiveDMCall(dmConvId, [bobId], 2, {
        callId: dmCallId,
        isGroup: false,
        participants: [
          channelVoiceMemberFromApi({
            user_id: bobId,
            username: 'bob',
            is_muted: false,
            connection_state: 'connected',
          }),
        ],
      });

      const disconnectedAt = '2026-12-10T21:00:00.000Z';
      const disconnectExpiresAt = '2026-12-10T21:01:00.000Z';

      s.markParticipantSoftDisconnected(
        serverChannelId,
        aliceId,
        disconnectedAt,
        disconnectExpiresAt,
        false
      );

      const afterServer = useVoiceStore.getState();
      expect(afterServer.participants[aliceId]?.connectionState).toBe('soft_disconnected');
      expect(afterServer.participants[aliceId]?.disconnectedAt).toBe(disconnectedAt);
      expect(afterServer.participants[aliceId]?.disconnectExpiresAt).toBe(disconnectExpiresAt);
      expect(afterServer.participants[aliceId]?.isSpeaking).toBe(false);
      expect(afterServer.activeSpeakerId).toBeNull();
      expect(afterServer.channelVoiceMembers[serverChannelId]?.[0]).toMatchObject({
        userId: aliceId,
        connectionState: 'soft_disconnected',
        disconnectedAt,
        disconnectExpiresAt,
      });

      s.markParticipantSoftDisconnected(dmConvId, bobId, disconnectedAt, disconnectExpiresAt, true);

      const afterDM = useVoiceStore.getState();
      expect(afterDM.activeDMCalls[dmConvId]?.participants[bobId]).toMatchObject({
        userId: bobId,
        connectionState: 'soft_disconnected',
        disconnectedAt,
        disconnectExpiresAt,
      });
    });

    it('shouldAcceptVoiceEvent and recordVoiceEventCursor enforce (tsUs, rank) total ordering', () => {
      const s = useVoiceStore.getState();

      expect(s.shouldAcceptVoiceEvent(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.joined)).toBe(
        true
      );
      s.recordVoiceEventCursor(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.joined);

      // Same tsUs, same rank -> rejected
      expect(s.shouldAcceptVoiceEvent(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.joined)).toBe(
        false
      );
      // Same tsUs, higher rank (soft_disconnected=2 > joined=1) -> accepted
      expect(
        s.shouldAcceptVoiceEvent(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.soft_disconnected)
      ).toBe(true);
      s.recordVoiceEventCursor(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.soft_disconnected);

      // Same tsUs, higher rank (left=3 > soft_disconnected=2) -> accepted
      expect(s.shouldAcceptVoiceEvent(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.left)).toBe(
        true
      );
      s.recordVoiceEventCursor(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.left);

      // Same tsUs, lower rank (joined=1 < left=3) -> rejected
      expect(s.shouldAcceptVoiceEvent(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.joined)).toBe(
        false
      );
      // Older tsUs even with high rank -> rejected
      expect(s.shouldAcceptVoiceEvent(serverChannelId, aliceId, 99, VOICE_EVENT_RANK.left)).toBe(
        false
      );
      // Newer tsUs even with lowest rank (joined=1) -> accepted
      expect(s.shouldAcceptVoiceEvent(serverChannelId, aliceId, 101, VOICE_EVENT_RANK.joined)).toBe(
        true
      );
    });

    it('voiceStore.reset() preserves channelVoiceMembers, activeDMCalls, softDisconnectPrompt, hasVoiceRosterSnapshot, and voiceEventCursor', () => {
      const prompt: SoftDisconnectPromptState = {
        scope: 'server_channel',
        serverId,
        serverName: 'Ops',
        channelId: serverChannelId,
        channelName: 'Standup',
        disconnectedAt: '2026-12-10T21:00:00.000Z',
        disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: 4,
        mode: 'countdown',
      };

      const s = useVoiceStore.getState();
      s.setActiveChannel(serverChannelId, 'Standup', serverId);
      s.setChannelVoiceMembers(serverChannelId, [
        channelVoiceMemberFromApi({ user_id: aliceId, username: 'alice' }),
      ]);
      s.seedActiveDMCall(dmConvId, [bobId], 2);
      s.setSoftDisconnectPrompt(prompt);
      s.setHasVoiceRosterSnapshot(true);
      s.recordVoiceEventCursor(serverChannelId, aliceId, 500, VOICE_EVENT_RANK.joined);

      s.reset();

      const after = useVoiceStore.getState();
      expect(after.activeChannelId).toBeNull();
      expect(after.channelVoiceMembers[serverChannelId]).toHaveLength(1);
      expect(after.activeDMCalls[dmConvId]?.participantIds).toEqual([bobId]);
      expect(after.softDisconnectPrompt).toEqual(prompt);
      expect(after.hasVoiceRosterSnapshot).toBe(true);
      expect(after.voiceEventCursor[serverChannelId]?.[aliceId]).toEqual({
        tsUs: 500,
        rank: VOICE_EVENT_RANK.joined,
      });
    });

    it('applyVoiceRosterSnapshot preserves in-process privacyIntent when matching soft-disconnect arrives', () => {
      vi.useFakeTimers();
      try {
        const now = new Date('2026-12-10T20:57:04.000Z').getTime();
        vi.setSystemTime(now);
        const disconnectedAt = new Date(now - 2_000).toISOString();
        const disconnectExpiresAt = new Date(now + 58_000).toISOString();

        useVoiceStore.getState().setSoftDisconnectPrompt({
          scope: 'server_channel',
          serverId,
          serverName: '',
          channelId: serverChannelId,
          channelName: '',
          disconnectedAt,
          disconnectExpiresAt: new Date(now + 60_000).toISOString(),
          coldStart: false,
          privacyIntent: { joinType: 'channel', isMuted: true, isDeafened: false },
          authGeneration: 12,
          mode: 'countdown',
        });

        useVoiceStore.getState().applyVoiceRosterSnapshot(
          buildSnapshot(
            {
              scope: 'server_channel',
              server_id: serverId,
              server_name: 'Ops',
              channel_id: serverChannelId,
              channel_name: 'Standup',
              disconnected_at: disconnectedAt,
              disconnect_expires_at: disconnectExpiresAt,
            },
            now * 1000
          ),
          12
        );

        expect(useVoiceStore.getState().softDisconnectPrompt).toEqual({
          scope: 'server_channel',
          serverId,
          serverName: 'Ops',
          channelId: serverChannelId,
          channelName: 'Standup',
          disconnectedAt,
          disconnectExpiresAt,
          coldStart: false,
          privacyIntent: { joinType: 'channel', isMuted: true, isDeafened: false },
          authGeneration: 12,
          mode: 'countdown',
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('pruneServerVoiceMembers drops revoked channels, cursors, and matching softDisconnectPrompt', () => {
      const otherChannelId = '99999999-9999-4999-8999-999999999999';
      const s = useVoiceStore.getState();
      s.setChannelVoiceMembers(serverChannelId, [
        channelVoiceMemberFromApi({ user_id: aliceId, username: 'alice' }),
      ]);
      s.setChannelVoiceMembers(otherChannelId, [
        channelVoiceMemberFromApi({ user_id: bobId, username: 'bob' }),
      ]);
      s.recordVoiceEventCursor(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.joined);
      s.recordVoiceEventCursor(otherChannelId, bobId, 200, VOICE_EVENT_RANK.joined);
      s.setSoftDisconnectPrompt({
        scope: 'server_channel',
        serverId,
        serverName: 'Ops',
        channelId: serverChannelId,
        channelName: 'Standup',
        disconnectedAt: '2026-12-10T21:00:00.000Z',
        disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: 1,
        mode: 'countdown',
      });

      s.pruneServerVoiceMembers([serverChannelId]);

      const after = useVoiceStore.getState();
      expect(after.channelVoiceMembers[serverChannelId]).toBeUndefined();
      expect(after.channelVoiceMembers[otherChannelId]).toHaveLength(1);
      expect(after.voiceEventCursor[serverChannelId]).toBeUndefined();
      expect(after.voiceEventCursor[otherChannelId]?.[bobId]).toEqual({
        tsUs: 200,
        rank: VOICE_EVENT_RANK.joined,
      });
      expect(after.softDisconnectPrompt).toBeNull();
    });

    it('updateSoftDisconnectPrompt patches mode and errorMessage for both server_channel and dm_call scopes', () => {
      const s = useVoiceStore.getState();
      s.setSoftDisconnectPrompt({
        scope: 'server_channel',
        serverId,
        serverName: 'Ops',
        channelId: serverChannelId,
        channelName: 'Standup',
        disconnectedAt: '2026-12-10T21:00:00.000Z',
        disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: 1,
        mode: 'countdown',
      });

      s.updateSoftDisconnectPrompt({ mode: 'error', errorMessage: 'Access denied' });
      expect(useVoiceStore.getState().softDisconnectPrompt).toMatchObject({
        scope: 'server_channel',
        mode: 'error',
        errorMessage: 'Access denied',
      });

      s.setSoftDisconnectPrompt({
        scope: 'dm_call',
        conversationId: dmConvId,
        conversationName: null,
        isGroup: false,
        callId: null,
        disconnectedAt: '2026-12-10T21:00:00.000Z',
        disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: 2,
        mode: 'countdown',
      });

      s.updateSoftDisconnectPrompt({ mode: 'rejoining', conversationName: 'Alice' });
      expect(useVoiceStore.getState().softDisconnectPrompt).toMatchObject({
        scope: 'dm_call',
        mode: 'rejoining',
        conversationName: 'Alice',
      });
    });

    it('applyDMVoiceState handles enriched joined, soft_disconnected, and left transitions', () => {
      const s = useVoiceStore.getState();
      const aliceMember = channelVoiceMemberFromApi({
        user_id: aliceId,
        username: 'alice',
        display_name: 'Alice',
      });
      s.applyDMVoiceState(dmConvId, 'joined', aliceId, 2, {
        callId: dmCallId,
        isGroup: false,
        participant: aliceMember,
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          userId: aliceId,
          connectionState: 'connected',
        }
      );

      s.applyDMVoiceState(dmConvId, 'soft_disconnected', aliceId, 2, {
        participant: {
          ...aliceMember,
          connectionState: 'soft_disconnected',
          disconnectedAt: '2026-12-10T21:00:00.000Z',
          disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        },
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          connectionState: 'soft_disconnected',
          disconnectedAt: '2026-12-10T21:00:00.000Z',
        }
      );

      // Reclaim via joined clears soft_disconnected
      s.applyDMVoiceState(dmConvId, 'joined', aliceId, 2);
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          connectionState: 'connected',
          disconnectedAt: null,
          disconnectExpiresAt: null,
        }
      );
    });

    it('applyDMVoiceState updates moderation/mute flags without options.participant while preserving soft_disconnected state and timestamps', () => {
      const s = useVoiceStore.getState();
      const disconnectedAt = '2026-12-10T21:00:00.000Z';
      const disconnectExpiresAt = '2026-12-10T21:01:00.000Z';
      const eventTsUs = 1_796_936_200_000_000;

      s.seedActiveDMCall(dmConvId, [aliceId, bobId], 3, {
        callId: dmCallId,
        isGroup: true,
        participants: [
          channelVoiceMemberFromApi({
            user_id: aliceId,
            username: 'alice',
            display_name: 'Alice',
            is_muted: false,
            is_deafened: false,
            server_muted: false,
            server_deafened: false,
            connection_state: 'soft_disconnected',
            disconnected_at: disconnectedAt,
            disconnect_expires_at: disconnectExpiresAt,
            event_ts_us: eventTsUs,
          }),
          channelVoiceMemberFromApi({
            user_id: bobId,
            username: 'bob',
            connection_state: 'connected',
            event_ts_us: 1_796_936_100_000_000,
          }),
        ],
      });

      const preservedSoftDisconnect = {
        connectionState: 'soft_disconnected' as const,
        disconnectedAt,
        disconnectExpiresAt,
        eventTsUs,
      };

      s.applyDMVoiceState(dmConvId, 'server_muted', aliceId, 3);
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          serverMuted: true,
          serverDeafened: false,
          isMuted: false,
        }
      );

      s.applyDMVoiceState(dmConvId, 'server_unmuted', aliceId, 3);
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          serverMuted: false,
          serverDeafened: false,
        }
      );

      s.applyDMVoiceState(dmConvId, 'server_deafened', aliceId, 3);
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          serverMuted: true,
          serverDeafened: true,
        }
      );

      s.applyDMVoiceState(dmConvId, 'server_undeafened', aliceId, 3);
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          serverMuted: false,
          serverDeafened: false,
        }
      );

      s.applyDMVoiceState(dmConvId, 'muted', aliceId, 3);
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          isMuted: true,
        }
      );

      s.applyDMVoiceState(dmConvId, 'unmuted', aliceId, 3);
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          isMuted: false,
        }
      );

      s.applyDMVoiceState(dmConvId, 'video_on', aliceId, 3);
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          isMuted: false,
          serverMuted: false,
          serverDeafened: false,
        }
      );
    });

    it('applyDMVoiceState preserves soft_disconnected state and timestamps over stale options.participant on non-lifecycle actions', () => {
      const s = useVoiceStore.getState();
      const disconnectedAt = '2026-12-10T21:00:00.000Z';
      const disconnectExpiresAt = '2026-12-10T21:01:00.000Z';
      const eventTsUs = 1_796_936_200_000_000;

      const aliceBase = channelVoiceMemberFromApi({
        user_id: aliceId,
        username: 'alice',
        display_name: 'Alice',
        is_muted: false,
        is_deafened: false,
        server_muted: false,
        server_deafened: false,
        connection_state: 'soft_disconnected',
        disconnected_at: disconnectedAt,
        disconnect_expires_at: disconnectExpiresAt,
        event_ts_us: eventTsUs,
      });

      s.seedActiveDMCall(dmConvId, [aliceId, bobId], 3, {
        callId: dmCallId,
        isGroup: true,
        participants: [aliceBase],
      });

      const staleParticipant = {
        ...aliceBase,
        connectionState: 'connected' as const,
        disconnectedAt: null,
        disconnectExpiresAt: null,
        eventTsUs: undefined,
        isMuted: false,
        serverMuted: false,
        serverDeafened: false,
      };

      const preservedSoftDisconnect = {
        connectionState: 'soft_disconnected' as const,
        disconnectedAt,
        disconnectExpiresAt,
        eventTsUs,
      };

      s.applyDMVoiceState(dmConvId, 'server_muted', aliceId, 3, {
        participant: staleParticipant,
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          serverMuted: true,
          serverDeafened: false,
        }
      );

      s.applyDMVoiceState(dmConvId, 'server_unmuted', aliceId, 3, {
        participant: { ...staleParticipant, serverMuted: true },
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          serverMuted: false,
          serverDeafened: false,
        }
      );

      s.applyDMVoiceState(dmConvId, 'server_deafened', aliceId, 3, {
        participant: staleParticipant,
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          serverDeafened: true,
          serverMuted: true,
        }
      );

      s.applyDMVoiceState(dmConvId, 'server_undeafened', aliceId, 3, {
        participant: { ...staleParticipant, serverDeafened: true, serverMuted: true },
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          serverDeafened: false,
          serverMuted: false,
        }
      );

      s.applyDMVoiceState(dmConvId, 'muted', aliceId, 3, {
        participant: staleParticipant,
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          isMuted: true,
        }
      );

      s.applyDMVoiceState(dmConvId, 'unmuted', aliceId, 3, {
        participant: { ...staleParticipant, isMuted: true },
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          isMuted: false,
        }
      );

      s.applyDMVoiceState(dmConvId, 'video_on', aliceId, 3, {
        participant: staleParticipant,
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[aliceId]).toMatchObject(
        {
          ...preservedSoftDisconnect,
          isMuted: false,
          serverMuted: false,
          serverDeafened: false,
        }
      );
    });

    it('applyDMVoiceState no-ops on non-lifecycle actions for unknown participant or inactive DM call', () => {
      const s = useVoiceStore.getState();
      const inactiveDmId = '77777777-7777-4777-8777-777777777777';
      const aliceMember = channelVoiceMemberFromApi({
        user_id: aliceId,
        username: 'alice',
      });
      const bobMember = channelVoiceMemberFromApi({
        user_id: bobId,
        username: 'bob',
      });

      // Inactive DM call: neither bare nor enriched non-lifecycle action fabricates an entry
      s.applyDMVoiceState(inactiveDmId, 'server_muted', aliceId, 3);
      s.applyDMVoiceState(inactiveDmId, 'server_deafened', aliceId, 3, {
        participant: aliceMember,
      });
      expect(useVoiceStore.getState().activeDMCalls[inactiveDmId]).toBeUndefined();

      // Active DM call with alice only: non-lifecycle action for unknown bob does not fabricate bob
      s.seedActiveDMCall(dmConvId, [aliceId], 3, {
        callId: dmCallId,
        isGroup: true,
        participants: [aliceMember],
      });
      s.applyDMVoiceState(dmConvId, 'server_muted', bobId, 3);
      s.applyDMVoiceState(dmConvId, 'server_deafened', bobId, 3, {
        participant: bobMember,
      });
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participantIds).toEqual([aliceId]);
      expect(useVoiceStore.getState().activeDMCalls[dmConvId]?.participants[bobId]).toBeUndefined();
    });

    it('applyVoiceRosterSnapshot populates channelServerById and increments voiceRosterSnapshotSeq; reset() preserves both', () => {
      const s = useVoiceStore.getState();
      expect(s.voiceRosterSnapshotSeq).toBe(0);
      expect(s.channelServerById).toEqual({});

      s.applyVoiceRosterSnapshot(buildSnapshot(null), 5);
      const afterSnap = useVoiceStore.getState();
      expect(afterSnap.channelServerById[serverChannelId]).toBe(serverId);
      expect(afterSnap.voiceRosterSnapshotSeq).toBe(1);

      afterSnap.reset();
      const afterReset = useVoiceStore.getState();
      expect(afterReset.channelServerById[serverChannelId]).toBe(serverId);
      expect(afterReset.voiceRosterSnapshotSeq).toBe(1);
    });

    it('pruneChannelVoiceState removes channelVoiceMembers, voiceEventCursor, channelServerById, and matching server_channel prompt while preserving others', () => {
      const otherChannelId = '99999999-9999-4999-8999-999999999999';
      const s = useVoiceStore.getState();
      s.recordChannelServer(serverChannelId, serverId);
      s.recordChannelServer(otherChannelId, serverId);
      s.setChannelVoiceMembers(serverChannelId, [
        channelVoiceMemberFromApi({ user_id: aliceId, username: 'alice' }),
      ]);
      s.setChannelVoiceMembers(otherChannelId, [
        channelVoiceMemberFromApi({ user_id: bobId, username: 'bob' }),
      ]);
      s.recordVoiceEventCursor(serverChannelId, aliceId, 100, VOICE_EVENT_RANK.joined);
      s.recordVoiceEventCursor(otherChannelId, bobId, 200, VOICE_EVENT_RANK.joined);
      s.setSoftDisconnectPrompt({
        scope: 'server_channel',
        serverId,
        serverName: 'Ops',
        channelId: serverChannelId,
        channelName: 'Standup',
        disconnectedAt: '2026-12-10T21:00:00.000Z',
        disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: 1,
        mode: 'countdown',
      });

      s.pruneChannelVoiceState(serverChannelId);

      const after = useVoiceStore.getState();
      expect(after.channelVoiceMembers[serverChannelId]).toBeUndefined();
      expect(after.voiceEventCursor[serverChannelId]).toBeUndefined();
      expect(after.channelServerById[serverChannelId]).toBeUndefined();
      expect(after.softDisconnectPrompt).toBeNull();
      // Sibling channel preserved
      expect(after.channelVoiceMembers[otherChannelId]).toHaveLength(1);
      expect(after.voiceEventCursor[otherChannelId]?.[bobId]).toBeDefined();
      expect(after.channelServerById[otherChannelId]).toBe(serverId);
    });

    it('pruneServerVoiceState prunes channels from both channelServerById and knownChannelIds, serverVoiceCounts, and matching prompt', () => {
      const unviewedChannelId = '77777777-7777-4777-8777-777777777777';
      const knownOnlyChannelId = '88888888-8888-4888-8888-888888888888';
      const otherServerId = '66666666-6666-4666-8666-666666666666';
      const otherChannelId = '99999999-9999-4999-8999-999999999999';
      const s = useVoiceStore.getState();

      s.recordChannelServer(unviewedChannelId, serverId);
      s.recordChannelServer(otherChannelId, otherServerId);
      s.setChannelVoiceMembers(unviewedChannelId, [
        channelVoiceMemberFromApi({ user_id: aliceId, username: 'alice' }),
      ]);
      s.setChannelVoiceMembers(knownOnlyChannelId, [
        channelVoiceMemberFromApi({ user_id: bobId, username: 'bob' }),
      ]);
      s.setChannelVoiceMembers(otherChannelId, [
        channelVoiceMemberFromApi({ user_id: bobId, username: 'bob' }),
      ]);
      s.recordVoiceEventCursor(unviewedChannelId, aliceId, 100, VOICE_EVENT_RANK.joined);
      s.recordVoiceEventCursor(knownOnlyChannelId, bobId, 150, VOICE_EVENT_RANK.joined);
      s.recordVoiceEventCursor(otherChannelId, bobId, 200, VOICE_EVENT_RANK.joined);
      s.setServerVoiceCounts({ [serverId]: 2, [otherServerId]: 1 });
      s.setSoftDisconnectPrompt({
        scope: 'server_channel',
        serverId,
        serverName: 'Ops',
        channelId: unviewedChannelId,
        channelName: 'Secret Room',
        disconnectedAt: '2026-12-10T21:00:00.000Z',
        disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: 1,
        mode: 'countdown',
      });

      s.pruneServerVoiceState(serverId, [knownOnlyChannelId]);

      const after = useVoiceStore.getState();
      expect(after.channelVoiceMembers[unviewedChannelId]).toBeUndefined();
      expect(after.channelVoiceMembers[knownOnlyChannelId]).toBeUndefined();
      expect(after.voiceEventCursor[unviewedChannelId]).toBeUndefined();
      expect(after.voiceEventCursor[knownOnlyChannelId]).toBeUndefined();
      expect(after.channelServerById[unviewedChannelId]).toBeUndefined();
      expect(after.serverVoiceCounts[serverId]).toBeUndefined();
      expect(after.softDisconnectPrompt).toBeNull();
      // Other server preserved
      expect(after.channelVoiceMembers[otherChannelId]).toHaveLength(1);
      expect(after.channelServerById[otherChannelId]).toBe(otherServerId);
      expect(after.serverVoiceCounts[otherServerId]).toBe(1);
    });

    it('pruneDMVoiceState drops activeDMCalls, voiceEventCursor, and matching dm_call prompt while preserving others', () => {
      const otherDmId = '77777777-7777-4777-8777-777777777777';
      const s = useVoiceStore.getState();
      s.seedActiveDMCall(dmConvId, [aliceId], 2);
      s.seedActiveDMCall(otherDmId, [bobId], 2);
      s.recordVoiceEventCursor(dmConvId, aliceId, 300, VOICE_EVENT_RANK.joined);
      s.recordVoiceEventCursor(otherDmId, bobId, 400, VOICE_EVENT_RANK.joined);
      s.setSoftDisconnectPrompt({
        scope: 'dm_call',
        conversationId: dmConvId,
        conversationName: 'Alice',
        isGroup: false,
        callId: dmCallId,
        disconnectedAt: '2026-12-10T21:00:00.000Z',
        disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        coldStart: true,
        privacyIntent: null,
        authGeneration: 1,
        mode: 'countdown',
      });

      s.pruneDMVoiceState(dmConvId);

      const after = useVoiceStore.getState();
      expect(after.activeDMCalls[dmConvId]).toBeUndefined();
      expect(after.voiceEventCursor[dmConvId]).toBeUndefined();
      expect(after.softDisconnectPrompt).toBeNull();
      expect(after.activeDMCalls[otherDmId]?.participantIds).toEqual([bobId]);
      expect(after.voiceEventCursor[otherDmId]?.[bobId]).toBeDefined();
    });

    it('reconciles active in-call participants on applyVoiceRosterSnapshot: prunes expired soft-disconnected peers and restores reconnected peers (D-4)', () => {
      const expiredPeerId = '550e8400-e29b-41d4-a716-446655440099';
      const s = useVoiceStore.getState();
      s.setActiveChannel(serverChannelId, 'Standup', serverId);
      s.setConnectionState('connected');
      s.setParticipants([
        {
          ...mockParticipant,
          userId: aliceId,
          username: 'alice',
          connectionState: 'soft_disconnected',
          disconnectedAt: '2026-12-10T20:56:30.000Z',
          disconnectExpiresAt: '2026-12-10T20:57:30.000Z',
        },
        {
          ...mockParticipant,
          userId: expiredPeerId,
          username: 'expired',
          connectionState: 'soft_disconnected',
          disconnectedAt: '2026-12-10T20:55:00.000Z',
          disconnectExpiresAt: '2026-12-10T20:56:00.000Z',
        },
      ]);
      s.setActiveSpeaker(expiredPeerId);

      // Snapshot contains alice as connected, bob as soft_disconnected, and does NOT contain expiredPeerId
      s.applyVoiceRosterSnapshot(buildSnapshot(null), 1);

      const after = useVoiceStore.getState();
      expect(after.participants[expiredPeerId]).toBeUndefined();
      expect(after.activeSpeakerId).toBeNull();
      expect(after.participants[aliceId]).toMatchObject({
        userId: aliceId,
        connectionState: 'connected',
        disconnectedAt: null,
        disconnectExpiresAt: null,
        isMuted: true,
      });
    });

    it('releases retained capture lease when pruning or snapshot-clearing an open softDisconnectPrompt while disconnected, but NOT while in an active call (D-5)', () => {
      const makePrompt = (): SoftDisconnectPromptState => ({
        scope: 'server_channel',
        serverId,
        serverName: 'Ops',
        channelId: serverChannelId,
        channelName: 'Standup',
        disconnectedAt: '2026-12-10T21:00:00.000Z',
        disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        coldStart: false,
        privacyIntent: { joinType: 'channel', isMuted: false, isDeafened: false },
        authGeneration: 1,
        mode: 'countdown',
      });

      // 1. pruneChannelVoiceState while disconnected -> releases lease
      useVoiceStore.getState().setSoftDisconnectPrompt(makePrompt());
      useVoiceStore.getState().pruneChannelVoiceState(serverChannelId);
      expect(mockReleaseVoiceJoin).toHaveBeenCalledTimes(1);

      // 2. pruneServerVoiceState while disconnected -> releases lease
      mockReleaseVoiceJoin.mockClear();
      useVoiceStore.getState().setSoftDisconnectPrompt(makePrompt());
      useVoiceStore.getState().pruneServerVoiceState(serverId);
      expect(mockReleaseVoiceJoin).toHaveBeenCalledTimes(1);

      // 3. pruneDMVoiceState while disconnected -> releases lease
      mockReleaseVoiceJoin.mockClear();
      useVoiceStore.getState().setSoftDisconnectPrompt({
        scope: 'dm_call',
        conversationId: dmConvId,
        conversationName: 'Alice',
        isGroup: false,
        callId: dmCallId,
        disconnectedAt: '2026-12-10T21:00:00.000Z',
        disconnectExpiresAt: '2026-12-10T21:01:00.000Z',
        coldStart: false,
        privacyIntent: null,
        authGeneration: 1,
        mode: 'countdown',
      });
      useVoiceStore.getState().pruneDMVoiceState(dmConvId);
      expect(mockReleaseVoiceJoin).toHaveBeenCalledTimes(1);

      // 4. applyVoiceRosterSnapshot clearing existing prompt -> releases lease
      mockReleaseVoiceJoin.mockClear();
      useVoiceStore.getState().setSoftDisconnectPrompt(makePrompt());
      useVoiceStore.getState().applyVoiceRosterSnapshot(buildSnapshot(null), 1);
      expect(mockReleaseVoiceJoin).toHaveBeenCalledTimes(1);

      // 5. While actively connected to a voice channel -> MUST NOT release lease
      mockReleaseVoiceJoin.mockClear();
      useVoiceStore.getState().setActiveChannel(serverChannelId, 'Standup', serverId);
      useVoiceStore.getState().setConnectionState('connected');
      useVoiceStore.getState().setSoftDisconnectPrompt(makePrompt());
      useVoiceStore.getState().pruneChannelVoiceState(serverChannelId);
      expect(mockReleaseVoiceJoin).not.toHaveBeenCalled();
    });

    it('offsets server clock skew via snapshot_ts_us so a +60s skewed client clock still enters countdown with full server grace (D-6)', () => {
      vi.useFakeTimers();
      try {
        const serverNowMs = new Date('2026-12-10T20:57:00.000Z').getTime();
        const clientNowMs = serverNowMs + 60_000; // Client clock is +60s ahead of server!
        vi.setSystemTime(clientNowMs);

        // Server says 55s of grace remains relative to serverNowMs
        const serverDisconnectedAt = new Date(serverNowMs - 5_000).toISOString();
        const serverExpiresAt = new Date(serverNowMs + 55_000).toISOString();

        useVoiceStore.getState().applyVoiceRosterSnapshot(
          buildSnapshot(
            {
              scope: 'server_channel',
              server_id: serverId,
              server_name: 'Ops',
              channel_id: serverChannelId,
              channel_name: 'Standup',
              disconnected_at: serverDisconnectedAt,
              disconnect_expires_at: serverExpiresAt,
            },
            serverNowMs * 1000
          ),
          5
        );

        const prompt = useVoiceStore.getState().softDisconnectPrompt;
        expect(prompt).not.toBeNull();
        expect(prompt?.mode).toBe('countdown');
        // Adjusted local deadline must preserve the true 55s remaining grace in client Date.now() coordinates
        expect(Date.parse(prompt!.disconnectExpiresAt) - clientNowMs).toBe(55_000);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('active screen-share metadata seam (#2088)', () => {
  const share = {
    producerId: 'prod-1',
    userId: 'user-1',
    username: 'alice',
    displayName: 'Alice',
    isLocal: false,
  };

  it('exports MAX_TUNED_SCREEN_SHARES = 5', () => {
    expect(MAX_TUNED_SCREEN_SHARES).toBe(5);
  });

  it('registers an active screen share keyed by producerId', () => {
    useVoiceStore.getState().registerActiveScreenShare(share);
    expect(useVoiceStore.getState().activeScreenShares['prod-1']).toEqual(share);
  });

  it('overwrites an existing registration for the same producerId', () => {
    useVoiceStore.getState().registerActiveScreenShare(share);
    useVoiceStore.getState().registerActiveScreenShare({ ...share, username: 'alice2' });
    expect(useVoiceStore.getState().activeScreenShares['prod-1'].username).toBe('alice2');
  });

  it('unregisters by producerId and no-ops on unknown ids', () => {
    useVoiceStore.getState().registerActiveScreenShare(share);
    useVoiceStore.getState().unregisterActiveScreenShare('prod-1');
    useVoiceStore.getState().unregisterActiveScreenShare('prod-unknown');
    expect(useVoiceStore.getState().activeScreenShares).toEqual({});
  });

  it('reset() clears activeScreenShares and autoTuneSuppressedProducers', () => {
    useVoiceStore.getState().registerActiveScreenShare(share);
    useVoiceStore.getState().suppressAutoTune('prod-1');
    useVoiceStore.getState().reset();
    expect(useVoiceStore.getState().activeScreenShares).toEqual({});
    expect(useVoiceStore.getState().autoTuneSuppressedProducers).toEqual({});
  });
});

describe('auto-tune suppression set (#2088)', () => {
  it('suppressAutoTune records the producerId', () => {
    useVoiceStore.getState().suppressAutoTune('prod-9');
    expect(useVoiceStore.getState().autoTuneSuppressedProducers['prod-9']).toBe(true);
  });

  it('clearAutoTuneSuppression removes it and no-ops when absent', () => {
    useVoiceStore.getState().suppressAutoTune('prod-9');
    useVoiceStore.getState().clearAutoTuneSuppression('prod-9');
    useVoiceStore.getState().clearAutoTuneSuppression('prod-9');
    expect(useVoiceStore.getState().autoTuneSuppressedProducers).toEqual({});
  });
});

describe('resetScreenShareConsumption (#2088)', () => {
  it('drops consumption, metadata, suppression, dominant, slot, and error state', () => {
    const s = useVoiceStore.getState();
    s.registerActiveScreenShare({
      producerId: 'p1',
      userId: 'u1',
      username: 'alice',
      isLocal: false,
    });
    s.suppressAutoTune('p2');
    s.tuneIn('p1', 'c1');
    s.setDominantScreenShare('p1');
    s.setVideoSlotError('Maximum 5 screen shares reached. Tune out of one first.');

    s.resetScreenShareConsumption();

    const after = useVoiceStore.getState();
    expect(after.activeScreenShares).toEqual({});
    expect(after.autoTuneSuppressedProducers).toEqual({});
    expect(after.tunedInScreenShares).toEqual({});
    expect(after.dominantScreenShareId).toBeNull();
    expect(after.maxVideoSlots).toBe(50);
    expect(after.videoSlotError).toBeNull();
  });

  describe('screenShareMuted intent (#2162)', () => {
    it('toggles per-sharer mute and clears on reset', () => {
      const s = useVoiceStore.getState();
      s.setScreenShareMuted('sharer-1', true);
      expect(useVoiceStore.getState().screenShareMuted['sharer-1']).toBe(true);
      s.setScreenShareMuted('sharer-1', false);
      expect(useVoiceStore.getState().screenShareMuted['sharer-1']).toBe(false);
      s.setScreenShareMuted('sharer-2', true);
      useVoiceStore.getState().reset();
      expect(useVoiceStore.getState().screenShareMuted).toEqual({});
    });
  });
});

import React from 'react';
import { act, render, screen, fireEvent } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import type { UseRenderStateReporterOptions } from '@/renderer/hooks/voice/useRenderStateReporter';

const reporter = vi.hoisted(() => ({
  /** Every call's options, in order. */
  calls: vi.fn(),
  /** The element the reporter's effect found when it first ran enabled. */
  attached: vi.fn(),
}));

vi.mock('@/renderer/hooks/voice/useRenderStateReporter', async () => {
  const { useEffect } = await import('react');
  return {
    // Like the real hook, read the element once in an effect keyed on these values:
    // an element that mounts later is never picked up. The role is not one of them: the
    // real hook reports a new role in place, without attaching again.
    useRenderStateReporter: (options: UseRenderStateReporterOptions) => {
      reporter.calls(options);
      const { enabled, userId, tileId, source, elementRef } = options;
      useEffect(() => {
        if (enabled) reporter.attached(elementRef.current);
      }, [enabled, userId, tileId, source, elementRef]);
    },
  };
});
vi.mock('@/renderer/components/Voice/PopoutParticipantCard.css', () => ({}));
vi.mock('@/renderer/components/Voice/VoiceDisconnectBadge.css', () => ({}));

import { PopoutParticipantCard } from '@/renderer/components/Voice/PopoutParticipantCard';
import type { VoiceParticipant } from '@/renderer/stores/voice/voiceStore';
import { useAudioSettingsStore } from '@/renderer/stores/audio/audioSettingsStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';

type CardProps = React.ComponentProps<typeof PopoutParticipantCard>;
type Members = ReturnType<typeof useMemberStore.getState>['members'];

const fakeStream = (id: string) => ({ id }) as unknown as MediaStream;

const makeParticipant = (overrides: Partial<VoiceParticipant> = {}): VoiceParticipant => ({
  userId: 'user-1',
  username: 'testuser',
  displayName: 'Test User',
  isMuted: false,
  isDeafened: false,
  isVideoOn: false,
  isScreenSharing: false,
  isSpeaking: false,
  serverMuted: false,
  serverDeafened: false,
  ...overrides,
});

const withCamera = (
  stream: MediaStream,
  overrides: Partial<VoiceParticipant> = {}
): VoiceParticipant => makeParticipant({ isVideoOn: true, videoStream: stream, ...overrides });

const card = (participant: VoiceParticipant, props: Partial<CardProps> = {}) => (
  <PopoutParticipantCard
    participant={participant}
    isLocal={false}
    isSharing={false}
    size="cell"
    {...props}
  />
);

const renderCard = (participant: VoiceParticipant, props: Partial<CardProps> = {}) =>
  render(card(participant, props));

const video = (container: HTMLElement) => container.querySelector('video');
const avatar = (container: HTMLElement) => container.querySelector('.popout-card__avatar');
const srText = (container: HTMLElement) =>
  container.querySelector('.popout__sr-only')?.textContent ?? null;
const badges = (container: HTMLElement) => container.querySelector('.popout-card__badges')!;
const lastReport = () => reporter.calls.mock.lastCall![0] as UseRenderStateReporterOptions;

describe('PopoutParticipantCard', () => {
  let play: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetAllStores();
    reporter.calls.mockClear();
    reporter.attached.mockClear();
    play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });

  afterEach(() => {
    play.mockRestore();
  });

  describe('camera video', () => {
    it('mounts the video and enables the reporter before any frame, with the avatar on top', () => {
      const stream = fakeStream('a');
      const { container } = renderCard(withCamera(stream));

      const el = video(container);
      expect(el).not.toBeNull();
      expect(el!.srcObject).toBe(stream);
      expect(avatar(container)).not.toBeNull();
      // The avatar comes after the video in the DOM, so it paints over it.
      expect(el!.compareDocumentPosition(avatar(container)!)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      );
      expect(reporter.calls.mock.calls[0][0].enabled).toBe(true);
      expect(reporter.attached).toHaveBeenCalledTimes(1);
      expect(reporter.attached).toHaveBeenCalledWith(el);
    });

    it('removes the avatar after loadeddata and keeps the video and reporter', () => {
      const stream = fakeStream('a');
      const { container } = renderCard(withCamera(stream));
      const el = video(container)!;
      expect(avatar(container)).not.toBeNull();

      fireEvent.loadedData(el);

      expect(avatar(container)).toBeNull();
      expect(video(container)).toBe(el);
      expect(el.srcObject).toBe(stream);
      expect(lastReport().enabled).toBe(true);
    });

    it('brings the avatar back when the stream is replaced, until the new one loads', () => {
      const first = fakeStream('a');
      const second = fakeStream('b');
      const { container, rerender } = renderCard(withCamera(first));
      fireEvent.loadedData(video(container)!);
      expect(avatar(container)).toBeNull();

      rerender(card(withCamera(second)));

      expect(avatar(container)).not.toBeNull();
      expect(video(container)!.srcObject).toBe(second);
      expect(lastReport().enabled).toBe(true);

      fireEvent.loadedData(video(container)!);
      expect(avatar(container)).toBeNull();
    });

    it('covers a stream again when it returns after the camera was off', () => {
      const stream = fakeStream('a');
      const { container, rerender } = renderCard(withCamera(stream));
      fireEvent.loadedData(video(container)!);

      rerender(card(makeParticipant()));
      expect(avatar(container)).not.toBeNull();

      rerender(card(withCamera(stream)));
      expect(video(container)).not.toBeNull();
      expect(avatar(container)).not.toBeNull();
    });

    it('plays a muted, autoplaying, inline video', () => {
      const { container } = renderCard(withCamera(fakeStream('a')));
      const el = video(container)!;

      expect(el.muted).toBe(true);
      expect(el.autoplay).toBe(true);
      expect(el).toHaveAttribute('playsinline');
      expect(play).toHaveBeenCalledTimes(1);
      expect(container.querySelector('audio')).toBeNull();
    });

    it('keeps the card and its avatar when play() is refused', async () => {
      play.mockRejectedValue(new Error('not allowed'));
      const stream = fakeStream('a');
      const { container } = renderCard(withCamera(stream));

      // Let the rejection settle: an unhandled one would fail the run.
      await act(async () => {});

      expect(play).toHaveBeenCalled();
      expect(video(container)!.srcObject).toBe(stream);
      expect(avatar(container)).not.toBeNull();
    });

    it('takes the camera stream, never the screen stream', () => {
      const camera = fakeStream('camera');
      const screenShare = fakeStream('screen');
      const { container } = renderCard(
        withCamera(camera, { isScreenSharing: true, screenStream: screenShare }),
        { isSharing: true }
      );

      expect(video(container)!.srcObject).toBe(camera);
    });

    it('shows no video for someone who only shares a screen', () => {
      const { container } = renderCard(
        makeParticipant({ isScreenSharing: true, screenStream: fakeStream('screen') }),
        { isSharing: true }
      );

      expect(video(container)).toBeNull();
      expect(avatar(container)).not.toBeNull();
      expect(lastReport().enabled).toBe(false);
    });

    it.each([
      ['the camera is off', { isVideoOn: false, videoStream: fakeStream('a') }],
      ['there is no stream yet', { isVideoOn: true }],
    ])('shows the avatar only and stays unreported when %s', (_name, overrides) => {
      const { container } = renderCard(makeParticipant(overrides));

      expect(video(container)).toBeNull();
      expect(avatar(container)).not.toBeNull();
      expect(lastReport().enabled).toBe(false);
      expect(reporter.attached).not.toHaveBeenCalled();
    });

    it('clears srcObject on unmount', () => {
      const stream = fakeStream('a');
      const { container, unmount } = renderCard(withCamera(stream));
      const el = video(container)!;
      expect(el.srcObject).toBe(stream);

      unmount();

      expect(el.srcObject).toBeNull();
    });

    it('clears srcObject and drops the video when the stream goes away', () => {
      const stream = fakeStream('a');
      const { container, rerender } = renderCard(withCamera(stream));
      const el = video(container)!;
      expect(el.srcObject).toBe(stream);

      rerender(card(makeParticipant({ isVideoOn: true })));

      expect(video(container)).toBeNull();
      expect(el.srcObject).toBeNull();
      expect(lastReport().enabled).toBe(false);
    });

    it('renders a paused camera exactly like a camera that is off', () => {
      const stream = fakeStream('a');
      const off = renderCard(makeParticipant()).container.innerHTML;
      const live = renderCard(withCamera(stream)).container.innerHTML;
      reporter.attached.mockClear();

      const { container } = renderCard(withCamera(stream, { isCameraPaused: true }));

      expect(live).not.toBe(off);
      expect(container.innerHTML).toBe(off);
      expect(video(container)).toBeNull();
      expect(avatar(container)).not.toBeNull();
      expect(lastReport().enabled).toBe(false);
      expect(reporter.attached).not.toHaveBeenCalled();
    });

    it('removes the video when a live camera is paused', () => {
      const stream = fakeStream('a');
      const { container, rerender } = renderCard(withCamera(stream));
      const el = video(container)!;
      fireEvent.loadedData(el);

      rerender(card(withCamera(stream, { isCameraPaused: true })));

      expect(video(container)).toBeNull();
      expect(el.srcObject).toBeNull();
      expect(avatar(container)).not.toBeNull();
    });
  });

  describe('render-state reporter', () => {
    it('reports the camera of this user for the video element', () => {
      const { container } = renderCard(withCamera(fakeStream('a')));

      expect(lastReport()).toEqual({
        userId: 'user-1',
        tileId: expect.stringMatching(/.+/),
        source: 'camera',
        elementRef: { current: video(container) },
        role: 'grid',
        enabled: true,
      });
    });

    it.each([
      ['strip', 'thumbnail'],
      ['cell', 'grid'],
      ['featured', 'grid'],
    ] as const)('uses the role for size %s: %s', (size, role) => {
      renderCard(withCamera(fakeStream('a')), { size });

      expect(lastReport().role).toBe(role);
    });

    it('keeps one tile id per card and gives each card its own', () => {
      const participant = withCamera(fakeStream('a'));
      const { rerender } = renderCard(participant);
      const first = lastReport().tileId;
      rerender(card({ ...participant, isSpeaking: true }));
      expect(lastReport().tileId).toBe(first);

      reporter.calls.mockClear();
      render(
        <ul>
          {card(participant)}
          {card(participant)}
        </ul>
      );
      const ids = new Set(
        reporter.calls.mock.calls.map((c) => (c[0] as UseRenderStateReporterOptions).tileId)
      );
      expect(ids.size).toBe(2);
    });

    it('shows the local camera but never reports it', () => {
      const stream = fakeStream('a');
      const { container } = renderCard(withCamera(stream), { isLocal: true });

      expect(video(container)!.srcObject).toBe(stream);
      expect(lastReport().enabled).toBe(false);
      expect(reporter.attached).not.toHaveBeenCalled();
    });
  });

  describe('disconnected participant', () => {
    it.each([
      ['soft disconnected', { connectionState: 'soft_disconnected' as const }],
      ['stamped with a disconnect time', { disconnectedAt: '2026-01-01T00:00:00Z' }],
    ])('shows no video and is not speaking when %s', (_name, overrides) => {
      const { container } = renderCard(
        withCamera(fakeStream('a'), { isSpeaking: true, ...overrides })
      );

      expect(video(container)).toBeNull();
      expect(lastReport().enabled).toBe(false);
      expect(screen.getByRole('listitem')).not.toHaveAttribute('data-speaking');
      expect(srText(container)).toBeNull();
      expect(container.querySelector('.lucide-audio-lines')).toBeNull();
      expect(container.querySelector('[data-disconnected="true"]')).not.toBeNull();
      expect(container.querySelectorAll('.lucide-wifi-off')).toHaveLength(1);
      expect(screen.getByText('(disconnected)')).toBeInTheDocument();
      expect(screen.getByTitle(/ — Disconnected — waiting to reconnect…$/)).toBeInTheDocument();
    });
  });

  describe('speaking', () => {
    it('marks a connected speaker and says so in text', () => {
      const { container } = renderCard(makeParticipant({ isSpeaking: true }));

      expect(screen.getByRole('listitem')).toHaveAttribute('data-speaking', 'true');
      expect(srText(container)).toBe(', speaking');
      expect(container.querySelector('.lucide-audio-lines')).toHaveAttribute('aria-hidden', 'true');
    });

    it('has no marker or text while silent', () => {
      const { container } = renderCard(makeParticipant({ isSpeaking: false }));

      expect(screen.getByRole('listitem')).not.toHaveAttribute('data-speaking');
      expect(srText(container)).toBeNull();
      expect(container.querySelector('.lucide-audio-lines')).toBeNull();
    });
  });

  describe('audio state', () => {
    const all = { serverDeafened: true, serverMuted: true, isDeafened: true, isMuted: true };

    it.each([
      ['server deafened', all, 'deafened by a moderator', 'locked', 'headphone-off'],
      [
        'server muted',
        { ...all, serverDeafened: false },
        'muted by a moderator',
        'locked',
        'mic-off',
      ],
      ['self deafened', { isDeafened: true, isMuted: true }, 'deafened', 'muted', 'headphone-off'],
      ['self muted', { isMuted: true }, 'muted', 'muted', 'mic-off'],
    ])('shows only %s as the winning state', (_name, overrides, text, kind, icon) => {
      const { container } = renderCard(makeParticipant(overrides));

      expect(srText(container)).toBe(`, ${text}`);
      const shown = badges(container).querySelectorAll('.popout-card__badge');
      expect(shown).toHaveLength(1);
      expect(shown[0]).toHaveClass(`popout-card__badge--${kind}`);
      expect(shown[0].querySelector(`.lucide-${icon}`)).not.toBeNull();
      expect(shown[0].querySelector('.lucide-lock') !== null).toBe(kind === 'locked');
    });

    it('has no badge or text for an unmuted participant', () => {
      const { container } = renderCard(makeParticipant());

      expect(badges(container)).toBeEmptyDOMElement();
      expect(srText(container)).toBeNull();
    });

    it('says "muted by you" when this participant volume is exactly 0', () => {
      useAudioSettingsStore.setState({ perParticipantVolume: { 'user-1': 0 } });
      const { container } = renderCard(makeParticipant());

      expect(srText(container)).toBe(', muted by you');
      expect(badges(container).querySelector('.lucide-volume-x')).not.toBeNull();
    });

    it.each<[string, Record<string, number>]>([
      ['no stored volume', {}],
      ['a low volume', { 'user-1': 1 }],
      ['the default volume', { 'user-1': 100 }],
      ['another user at 0', { 'user-2': 0 }],
    ])('does not say "muted by you" with %s', (_name, perParticipantVolume) => {
      useAudioSettingsStore.setState({ perParticipantVolume });
      const { container } = renderCard(makeParticipant());

      expect(srText(container)).toBeNull();
      expect(badges(container).querySelector('.lucide-volume-x')).toBeNull();
    });

    it('follows a volume change while mounted', () => {
      const { container } = renderCard(makeParticipant());

      act(() => useAudioSettingsStore.setState({ perParticipantVolume: { 'user-1': 0 } }));

      expect(srText(container)).toBe(', muted by you');
    });
  });

  describe('sharing and text equivalents', () => {
    it('says "sharing a screen" and shows the monitor badge', () => {
      const { container } = renderCard(makeParticipant(), { isSharing: true });

      expect(srText(container)).toBe(', sharing a screen');
      expect(badges(container).querySelector('.lucide-monitor')).not.toBeNull();
    });

    it('takes sharing from the isSharing prop', () => {
      const { container } = renderCard(makeParticipant({ isScreenSharing: true }));

      expect(srText(container)).toBeNull();
      expect(badges(container).querySelector('.lucide-monitor')).toBeNull();
    });

    it('hides the badges from assistive technology and states the same facts as text', () => {
      useAudioSettingsStore.setState({ perParticipantVolume: { 'user-1': 0 } });
      const { container } = renderCard(makeParticipant({ isMuted: true, isSpeaking: true }), {
        isSharing: true,
      });

      expect(badges(container)).toHaveAttribute('aria-hidden', 'true');
      expect(badges(container).querySelectorAll('.popout-card__badge')).toHaveLength(3);
      expect(srText(container)).toBe(', speaking, muted, muted by you, sharing a screen');
      expect(container.querySelector('.popout__sr-only')!.closest('[aria-hidden]')).toBeNull();
    });
  });

  describe('identity', () => {
    it('shows the display name, also as the chip title', () => {
      renderCard(makeParticipant());

      expect(screen.getByText('Test User')).toBeInTheDocument();
      expect(screen.getByTitle('Test User')).toBeInTheDocument();
      expect(screen.queryByText('testuser')).not.toBeInTheDocument();
    });

    it.each([undefined, ''])('falls back to the username for display name %j', (displayName) => {
      renderCard(makeParticipant({ displayName }));

      expect(screen.getByText('testuser')).toBeInTheDocument();
      expect(screen.getByTitle('testuser')).toBeInTheDocument();
    });

    it('marks the local user', () => {
      renderCard(makeParticipant(), { isLocal: true });

      expect(screen.getByText('Test User (You)')).toBeInTheDocument();
    });

    it.each([
      ['featured', '56'],
      ['cell', '44'],
      ['strip', '24'],
    ] as const)('sizes the %s card and its avatar', (size, pixels) => {
      const { container } = renderCard(makeParticipant(), { size });

      expect(screen.getByRole('listitem')).toHaveClass('popout-card', `popout-card--${size}`);
      expect(avatar(container)!.firstElementChild).toHaveAttribute('data-size', pixels);
    });

    it('colors the initial from this member color scheme only', () => {
      const color_scheme = JSON.stringify({
        scheme: 'custom',
        accentPrimary: '#112233',
        accentSecondary: '#445566',
      });
      const initial = (c: HTMLElement) => c.querySelector<HTMLElement>('.popout-card__initial')!;

      useMemberStore.setState({ members: [{ user_id: 'user-2', color_scheme }] as Members });
      const other = renderCard(makeParticipant());
      expect(initial(other.container).getAttribute('style')).toBeNull();
      other.unmount();

      useMemberStore.setState({ members: [{ user_id: 'user-1', color_scheme }] as Members });
      const own = renderCard(makeParticipant());
      expect(initial(own.container).style.background).not.toBe('');
    });
  });
});

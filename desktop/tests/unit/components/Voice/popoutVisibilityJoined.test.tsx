/**
 * The pop-out card, the render-state reporter and the voice service, joined: a card in a
 * second window keeps a camera running while the main window is hidden. Only the SFU socket,
 * the mediasoup consumer and the two windows' observers and visibility are faked.
 */
import { createPortal } from 'react-dom';
import { cleanup, render, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { PopoutParticipantCard } from '@/renderer/components/Voice/PopoutParticipantCard';
import { voiceService } from '@/renderer/services/voice/voiceService';
import type { VoiceParticipant } from '@/renderer/stores/voice/voiceStore';

type Answer = (entries: Array<{ isIntersecting: boolean }>) => void;

const participant: VoiceParticipant = {
  userId: 'user-a',
  username: 'user-a',
  isMuted: false,
  isDeafened: false,
  serverMuted: false,
  serverDeafened: false,
  isVideoOn: true,
  videoStream: { id: 'camera-a' } as unknown as MediaStream,
  isScreenSharing: false,
  isSpeaking: false,
};

function fakeCameraConsumer() {
  const consumer = {
    id: 'cam-1',
    kind: 'video' as const,
    paused: false,
    pause: vi.fn(() => {
      consumer.paused = true;
    }),
    resume: vi.fn(() => {
      consumer.paused = false;
    }),
  };
  return consumer;
}

describe('a pop-out card while the main window is hidden', () => {
  const svc = voiceService as any;
  const emit = vi.fn();
  let frame: HTMLIFrameElement;

  function reset() {
    svc.unregisterDocumentVisibilityListener();
    svc.consumers.clear();
    svc.consumerMeta.clear();
    svc.pauseCoordinator.reset();
  }

  beforeEach(() => {
    resetAllStores();
    reset();
    emit.mockClear();
    svc.socket = { emit };
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  });

  afterEach(() => {
    cleanup();
    reset();
    svc.socket = null;
    frame?.remove();
    vi.restoreAllMocks();
  });

  it('pauses the camera, resumes it for the shown card and pauses it again after', async () => {
    const consumer = fakeCameraConsumer();
    svc.consumers.set(consumer.id, consumer);
    svc.consumerMeta.set(consumer.id, {
      source: 'camera',
      producerUserId: participant.userId,
      producerId: 'p-cam-1',
    });
    const paused = () => svc.pauseCoordinator.hasReason(consumer.id, 'visibility');
    svc.registerDocumentVisibilityListener();
    svc.applyInitialVisibilityReason(consumer.id, participant.userId);
    expect(paused()).toBe(true);
    expect(consumer.paused).toBe(true);

    frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const view = frame.contentWindow as Window & typeof globalThis;
    const observed: Array<{ element: Element; answer: Answer }> = [];
    Object.defineProperty(view, 'IntersectionObserver', {
      configurable: true,
      value: class {
        constructor(private readonly answer: Answer) {}
        observe(element: Element) {
          observed.push({ element, answer: this.answer });
        }
        unobserve() {}
        disconnect() {}
      },
    });
    Object.defineProperty(view.document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    vi.spyOn(view.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);

    const { unmount } = render(
      createPortal(
        <PopoutParticipantCard
          participant={participant}
          isLocal={false}
          isSharing={false}
          size="cell"
        />,
        view.document.body
      )
    );
    // Observing starts once the reporter's lazy service import resolves.
    await waitFor(() => expect(observed).toHaveLength(1));
    expect(observed[0].element).toBe(view.document.querySelector('video'));
    // Mounting alone shows nothing.
    expect(paused()).toBe(true);
    emit.mockClear();

    act(() => observed[0].answer([{ isIntersecting: true }]));

    expect(paused()).toBe(false);
    expect(consumer.resume).toHaveBeenCalledTimes(1);
    expect(consumer.paused).toBe(false);
    expect(emit).toHaveBeenCalledWith('resume-consumer', { consumerId: consumer.id });
    emit.mockClear();

    unmount();

    expect(paused()).toBe(true);
    expect(consumer.paused).toBe(true);
    expect(emit).toHaveBeenCalledWith('pause-consumer', { consumerId: consumer.id });
  });
});

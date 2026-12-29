import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PopoutScreen } from '../../../../src/renderer/components/Voice/PopoutScreen';
import { useScreenTileVideo } from '../../../../src/renderer/hooks/voice/useScreenTileVideo';

// The real hook, wrapped so that its arguments can be read.
vi.mock('../../../../src/renderer/hooks/voice/useScreenTileVideo', async (importOriginal) => {
  type Actual = typeof import('../../../../src/renderer/hooks/voice/useScreenTileVideo');
  const actual = (await importOriginal()) as Actual;
  return { useScreenTileVideo: vi.fn(actual.useScreenTileVideo) };
});

// Demand reporting has its own suite; here it would only load the voice service.
vi.mock('../../../../src/renderer/hooks/voice/useRenderStateReporter', () => ({
  useRenderStateReporter: vi.fn(),
}));

const NAME = 'Robin';
const LOADING = `Loading ${NAME}'s screen`;
const streamA = { id: 'screen-a' } as unknown as MediaStream;
const streamB = { id: 'screen-b' } as unknown as MediaStream;

function element(stream: MediaStream | undefined, remotePaused: boolean) {
  return (
    <PopoutScreen
      sharerUserId="peer"
      sharerName={NAME}
      stream={stream}
      remotePaused={remotePaused}
    />
  );
}

const video = () => screen.queryByLabelText<HTMLVideoElement>(`${NAME}'s screen`);

const lastHookArgs = () => vi.mocked(useScreenTileVideo).mock.lastCall?.[0];

describe('PopoutScreen', () => {
  beforeEach(() => {
    vi.mocked(useScreenTileVideo).mockClear();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a muted, inline, autoplaying video named after the sharer', () => {
    render(element(streamA, false));

    const el = video() as HTMLVideoElement;
    expect(el.tagName).toBe('VIDEO');
    expect(el.muted).toBe(true);
    expect(el.autoplay).toBe(true);
    expect(el).toHaveAttribute('playsinline');
    expect(el.srcObject).toBe(streamA);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    expect(screen.queryByText('Screen share paused')).toBeNull();
  });

  it('gives the hook the live stream, the sharer id and the focus role', () => {
    render(element(streamA, false));

    expect(lastHookArgs()).toStrictEqual({
      sharerUserId: 'peer',
      stream: streamA,
      isPaused: false,
      role: 'focus',
    });
  });

  it('shows the paused text and no video while the share is paused', () => {
    const { container } = render(element(streamA, true));

    expect(screen.getByText('Screen share paused')).toBeInTheDocument();
    expect(container.querySelector('video')).toBeNull();
    expect(screen.queryByText(LOADING)).toBeNull();
  });

  it('withholds the stream from the hook while paused', () => {
    render(element(streamA, true));

    expect(lastHookArgs()).toStrictEqual({
      sharerUserId: 'peer',
      stream: undefined,
      isPaused: true,
      role: 'focus',
    });
  });

  it('pauses, resumes and re-attaches the same stream to a fresh video', () => {
    const { container, rerender } = render(element(streamA, false));
    const before = video() as HTMLVideoElement;
    expect(before.srcObject).toBe(streamA);

    rerender(element(streamA, true));
    expect(container.querySelector('video')).toBeNull();

    rerender(element(streamA, false));
    const after = video() as HTMLVideoElement;
    expect(after).not.toBe(before);
    expect(after.srcObject).toBe(streamA);
  });

  it('attaches the stream when a share that started paused is resumed', () => {
    const { rerender } = render(element(streamA, true));

    rerender(element(streamA, false));

    expect((video() as HTMLVideoElement).srcObject).toBe(streamA);
  });

  it('shows the loading text over the video until a frame has loaded', () => {
    render(element(streamA, false));
    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect(video()).not.toBeNull();

    fireEvent.loadedData(video() as HTMLVideoElement);

    expect(screen.queryByText(LOADING)).toBeNull();
    expect(video()).not.toBeNull();
  });

  it('shows the loading text again when the stream object is replaced', () => {
    const { rerender } = render(element(streamA, false));
    fireEvent.loadedData(video() as HTMLVideoElement);
    expect(screen.queryByText(LOADING)).toBeNull();

    rerender(element(streamB, false));

    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect((video() as HTMLVideoElement).srcObject).toBe(streamB);
    fireEvent.loadedData(video() as HTMLVideoElement);
    expect(screen.queryByText(LOADING)).toBeNull();
  });

  it('loads again after a pause, even for the same stream', () => {
    const { rerender } = render(element(streamA, false));
    fireEvent.loadedData(video() as HTMLVideoElement);
    expect(screen.queryByText(LOADING)).toBeNull();

    rerender(element(streamA, true));
    rerender(element(streamA, false));

    expect(screen.getByText(LOADING)).toBeInTheDocument();
  });

  it('keeps the loading text while there is no stream yet, then attaches it', () => {
    const { rerender } = render(element(undefined, false));
    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect((video() as HTMLVideoElement).srcObject).toBeNull();

    rerender(element(streamA, false));

    expect((video() as HTMLVideoElement).srcObject).toBe(streamA);
  });
});

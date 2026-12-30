import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AuthenticatedMediaImage } from '@/renderer/components/common/AuthenticatedMediaImage';
import { ReactionEmoji } from '@/renderer/components/Chat/ReactionEmoji';
import { clearImageContrastBackdropCache } from '@/renderer/hooks/ui/useImageContrastBackdrop';

vi.mock('@/renderer/hooks/ui/useAuthenticatedMediaUrl', () => ({
  useAuthenticatedMediaUrl: (source?: string | null) => source ?? undefined,
}));

const DARK_LOGO = [0, 0, 0, 0, 12, 12, 16, 255];
const OPAQUE = [12, 12, 16, 255, 12, 12, 16, 255];
const LIGHT_NEUTRAL = 'rgb(240, 242, 245)';
const source = 'blob:https://app.example.test/icon';

let getContext: ReturnType<typeof vi.spyOn>;
const getImageData = vi.fn();
const drawImage = vi.fn();

function samplePixels(pixels: number[]) {
  getImageData.mockReturnValue({ data: new Uint8ClampedArray(pixels) });
}

describe('AuthenticatedMediaImage adaptive backdrop', () => {
  beforeEach(() => {
    clearImageContrastBackdropCache();
    getImageData.mockReset();
    drawImage.mockReset();
    getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ clearRect: vi.fn(), drawImage, getImageData } as never);
  });
  afterEach(() => getContext.mockRestore());

  it('puts a contrasting backdrop behind a transparent image and still calls onLoad', () => {
    samplePixels(DARK_LOGO);
    const onLoad = vi.fn();
    render(<AuthenticatedMediaImage source={source} alt="icon" onLoad={onLoad} />);
    const img = screen.getByAltText('icon');
    expect(img.style.backgroundColor).toBe('');
    fireEvent.load(img);
    expect(img.style.backgroundColor).toBe(LIGHT_NEUTRAL);
    expect(drawImage).toHaveBeenCalledWith(img, 0, 0, 32, 32);
    expect(onLoad).toHaveBeenCalledOnce();
  });

  it('samples each image once and reuses the result', () => {
    samplePixels(DARK_LOGO);
    render(
      <>
        <AuthenticatedMediaImage source={source} alt="first" />
        <AuthenticatedMediaImage source={source} alt="second" />
      </>
    );
    fireEvent.load(screen.getByAltText('first'));
    fireEvent.load(screen.getByAltText('second'));
    expect(screen.getByAltText('second').style.backgroundColor).toBe(LIGHT_NEUTRAL);
    expect(getImageData).toHaveBeenCalledOnce();
  });

  it('samples again when the image is replaced', () => {
    samplePixels(DARK_LOGO);
    const { rerender } = render(<AuthenticatedMediaImage source={source} alt="icon" />);
    fireEvent.load(screen.getByAltText('icon'));
    samplePixels(OPAQUE);
    rerender(<AuthenticatedMediaImage source={`${source}-2`} alt="icon" />);
    expect(screen.getByAltText('icon').style.backgroundColor).toBe('');
    fireEvent.load(screen.getByAltText('icon'));
    expect(screen.getByAltText('icon').style.backgroundColor).toBe('');
    expect(getImageData).toHaveBeenCalledTimes(2);
  });

  it('gives an inline data: image a backdrop without caching it', () => {
    samplePixels(DARK_LOGO);
    const inline = 'data:image/png;base64,AAAA';
    const first = render(<AuthenticatedMediaImage source={inline} alt="inline" />);
    fireEvent.load(screen.getByAltText('inline'));
    expect(screen.getByAltText('inline').style.backgroundColor).toBe(LIGHT_NEUTRAL);
    first.unmount();
    render(<AuthenticatedMediaImage source={inline} alt="inline" />);
    expect(screen.getByAltText('inline').style.backgroundColor).toBe('');
  });

  it('leaves opaque and unreadable images alone', () => {
    samplePixels(OPAQUE);
    const { unmount } = render(<AuthenticatedMediaImage source={source} alt="opaque" />);
    fireEvent.load(screen.getByAltText('opaque'));
    expect(screen.getByAltText('opaque').style.backgroundColor).toBe('');
    unmount();

    clearImageContrastBackdropCache();
    getImageData.mockImplementation(() => {
      throw new DOMException('tainted', 'SecurityError');
    });
    render(<AuthenticatedMediaImage source={source} alt="tainted" />);
    fireEvent.load(screen.getByAltText('tainted'));
    expect(screen.getByAltText('tainted').style.backgroundColor).toBe('');
  });

  it('keeps an explicit background color', () => {
    samplePixels(DARK_LOGO);
    render(
      <AuthenticatedMediaImage source={source} alt="set" style={{ backgroundColor: 'red' }} />
    );
    fireEvent.load(screen.getByAltText('set'));
    expect(screen.getByAltText('set').style.backgroundColor).toBe('red');
  });

  it('never paints a box behind a custom reaction emoji', () => {
    samplePixels(DARK_LOGO);
    const { container } = render(
      <ReactionEmoji
        reaction={{ emoji: 'x', custom_emoji: { name: 'logo', url: source } } as never}
      />
    );
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    fireEvent.load(img as HTMLImageElement);
    expect(img?.style.backgroundColor).toBe('');
    expect(getImageData).not.toHaveBeenCalled();
  });
});

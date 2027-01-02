import {
  copyImage,
  copyText,
  readText,
  cutSelection,
  selectAll,
} from '@/renderer/utils/ui/clipboard';

describe('clipboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- copyText ---

  describe('copyText', () => {
    it('copies text to clipboard and returns success', async () => {
      const result = await copyText('hello');
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('hello');
      expect(result.success).toBe(true);
    });

    it('returns error when clipboard write is denied', async () => {
      vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(
        new DOMException('Write denied')
      );
      const result = await copyText('hello');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/clipboard access denied/i);
    });

    it('prefers electron.writeClipboard when available', async () => {
      const mockWriteClipboard = vi.fn().mockResolvedValue(undefined);
      const origElectron = globalThis.electron;
      globalThis.electron = { ...origElectron, writeClipboard: mockWriteClipboard };

      const result = await copyText('electron text');
      expect(mockWriteClipboard).toHaveBeenCalledWith('electron text');
      expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
      expect(result.success).toBe(true);

      globalThis.electron = origElectron;
    });

    it('returns error when electron.writeClipboard fails', async () => {
      const mockWriteClipboard = vi.fn().mockRejectedValue(new Error('IPC failed'));
      const origElectron = globalThis.electron;
      globalThis.electron = { ...origElectron, writeClipboard: mockWriteClipboard };

      const result = await copyText('fail');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/clipboard access denied/i);

      globalThis.electron = origElectron;
    });
  });

  // --- readText ---

  describe('readText', () => {
    it('reads text from clipboard', async () => {
      vi.mocked(navigator.clipboard.readText).mockResolvedValueOnce('pasted');
      const result = await readText();
      expect(result.success).toBe(true);
      expect(result.text).toBe('pasted');
    });

    it('returns null text when clipboard read is denied', async () => {
      vi.mocked(navigator.clipboard.readText).mockRejectedValueOnce(
        new DOMException('Read denied')
      );
      const result = await readText();
      expect(result.success).toBe(false);
      expect(result.text).toBeNull();
      expect(result.error).toMatch(/clipboard access denied/i);
    });
  });

  // --- cutSelection ---

  describe('cutSelection', () => {
    it('cuts selected text from input', async () => {
      const input = document.createElement('input');
      input.value = 'hello world';
      input.selectionStart = 0;
      input.selectionEnd = 5;
      document.body.appendChild(input);

      const result = await cutSelection(input);
      expect(result.success).toBe(true);
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('hello');
      // Selected text should be removed via setRangeText
      expect(input.value).toBe(' world');

      input.remove();
    });

    it('returns error when nothing is selected', async () => {
      const input = document.createElement('input');
      input.value = 'hello';
      input.selectionStart = 3;
      input.selectionEnd = 3;

      const result = await cutSelection(input);
      expect(result.success).toBe(false);
      expect(result.error).toBe('No text selected');
    });

    it('does not delete if copy fails', async () => {
      const input = document.createElement('input');
      input.value = 'hello world';
      input.selectionStart = 0;
      input.selectionEnd = 5;
      document.body.appendChild(input);

      vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new DOMException('denied'));

      const result = await cutSelection(input);
      expect(result.success).toBe(false);
      // Text should not have been removed
      expect(input.value).toBe('hello world');

      input.remove();
    });

    it('does not delete the selection when the Electron bridge rejects', async () => {
      const original = globalThis.electron;
      globalThis.electron = {
        ...original,
        writeClipboard: vi.fn().mockRejectedValue(new Error('denied')),
      };
      try {
        const input = document.createElement('input');
        input.value = 'sensitive draft';
        input.setSelectionRange(0, 9);
        document.body.appendChild(input);
        expect((await cutSelection(input)).success).toBe(false);
        expect(input.value).toBe('sensitive draft');
        input.remove();
      } finally {
        globalThis.electron = original;
      }
    });

    it('works with textarea elements', async () => {
      const textarea = document.createElement('textarea');
      textarea.value = 'line one\nline two';
      textarea.selectionStart = 0;
      textarea.selectionEnd = 8;
      document.body.appendChild(textarea);

      const result = await cutSelection(textarea);
      expect(result.success).toBe(true);
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('line one');

      textarea.remove();
    });
  });

  // --- selectAll ---

  describe('selectAll', () => {
    it('selects all text in an input element', () => {
      const input = document.createElement('input');
      input.value = 'hello world';
      document.body.appendChild(input);

      const selectSpy = vi.spyOn(input, 'select');
      selectAll(input);
      expect(selectSpy).toHaveBeenCalled();

      input.remove();
    });

    it('selects all text in a textarea element', () => {
      const textarea = document.createElement('textarea');
      textarea.value = 'hello world';
      document.body.appendChild(textarea);

      const selectSpy = vi.spyOn(textarea, 'select');
      selectAll(textarea);
      expect(selectSpy).toHaveBeenCalled();

      textarea.remove();
    });

    it('selects all content in a contenteditable element', () => {
      const div = document.createElement('div');
      div.setAttribute('contenteditable', 'true');
      div.textContent = 'editable content';
      document.body.appendChild(div);

      selectAll(div);

      // Verify selection was created around the element's contents
      const sel = globalThis.getSelection();
      expect(sel?.rangeCount).toBeGreaterThan(0);

      div.remove();
    });

    it('does nothing for non-editable elements', () => {
      const div = document.createElement('div');
      div.textContent = 'plain text';
      // Should not throw on a plain non-editable node
      expect(() => selectAll(div)).not.toThrow();
    });
  });

  describe('copyImage', () => {
    const drawImage = vi.fn();
    const write = vi.fn();
    let toBlob: ReturnType<typeof vi.spyOn>;
    const createBitmap = vi.fn();
    const close = vi.fn();
    let loadEvent: 'load' | 'error';
    let size: [number, number];

    beforeEach(() => {
      drawImage.mockReset();
      write.mockReset();
      // Like Chromium: the write settles with the promise inside the item.
      write.mockImplementation(async ([item]: [{ data: Record<string, Promise<Blob>> }]) => {
        await item.data['image/png'];
      });
      close.mockReset();
      createBitmap.mockReset();
      createBitmap.mockResolvedValue({ width: 640, height: 480, close });
      vi.stubGlobal('createImageBitmap', createBitmap);
      loadEvent = 'load';
      size = [640, 480];
      vi.stubGlobal(
        'ClipboardItem',
        class {
          constructor(readonly data: Record<string, Promise<Blob>>) {}
        }
      );
      vi.stubGlobal(
        'Image',
        class {
          private url = '';
          private readonly listeners: Record<string, () => void> = {};
          get src() {
            return this.url;
          }
          set src(url: string) {
            this.url = url;
            queueMicrotask(() => this.listeners[loadEvent]?.());
          }
          addEventListener(type: string, listener: () => void) {
            this.listeners[type] = listener;
          }
          naturalWidth = size[0];
          naturalHeight = size[1];
        }
      );
      vi.stubGlobal('navigator', { clipboard: { write } });
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        drawImage,
      } as unknown as CanvasRenderingContext2D);
      toBlob = vi
        .spyOn(HTMLCanvasElement.prototype, 'toBlob')
        .mockImplementation((cb, type) => cb(new Blob(['px'], { type })));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('writes the redrawn image as PNG, and nothing else', async () => {
      expect(await copyImage('blob:pic', 'image/jpeg')).toEqual({ success: true });
      const [item] = write.mock.calls[0][0];
      expect(Object.keys(item.data)).toEqual(['image/png']);
      expect((await item.data['image/png']).type).toBe('image/png');
      expect(drawImage).toHaveBeenCalledOnce();
      expect(createBitmap.mock.calls[0][0].src).toBe('blob:pic');
      expect(close).toHaveBeenCalledOnce();
    });

    it('fails with a message when the image cannot be loaded', async () => {
      loadEvent = 'error';
      expect(await copyImage('blob:gone', 'image/jpeg')).toEqual({
        success: false,
        error: 'Could not copy the image',
      });
    });

    it('fails when the image cannot be decoded', async () => {
      createBitmap.mockRejectedValue(new Error('bad data'));
      expect((await copyImage('blob:bad', 'image/jpeg')).success).toBe(false);
    });

    it('refuses an image over the pixel limit before it is decoded', async () => {
      size = [10_001, 10_000];
      expect((await copyImage('blob:huge', 'image/jpeg')).success).toBe(false);
      expect(createBitmap).not.toHaveBeenCalled();
    });

    it('refuses an image whose resolution tags hide its true size', async () => {
      createBitmap.mockResolvedValue({ width: 10_001, height: 10_000, close });
      expect((await copyImage('blob:tagged', 'image/jpeg')).success).toBe(false);
      expect(drawImage).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledOnce();
    });

    it('refuses an SVG, which can draw differently at another size', async () => {
      expect((await copyImage('blob:svg', 'image/SVG+xml')).success).toBe(false);
      expect(write).not.toHaveBeenCalled();
    });

    it('fails when there is no canvas context', async () => {
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
      expect((await copyImage('blob:pic', 'image/jpeg')).success).toBe(false);
    });

    it('fails when the canvas cannot encode', async () => {
      toBlob.mockImplementation((cb: BlobCallback) => cb(null));
      expect((await copyImage('blob:pic', 'image/jpeg')).success).toBe(false);
    });

    it('fails when the clipboard refuses the write', async () => {
      write.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
      createBitmap.mockRejectedValue(new Error('bad data')); // Must not surface as unhandled.
      expect((await copyImage('blob:pic', 'image/jpeg')).success).toBe(false);
    });
  });
});

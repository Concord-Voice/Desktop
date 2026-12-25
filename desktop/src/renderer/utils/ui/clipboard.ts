/**
 * Clipboard operations with error handling.
 *
 * Text writes use Electron's IPC-backed clipboard (navigator.clipboard.writeText
 * is blocked in Electron renderers), and fall back to the Web Clipboard API
 * outside Electron. Image writes and all reads use the Web Clipboard API, which
 * the main process allows only for the foreground connection's main frame.
 */

export interface ClipboardResult {
  success: boolean;
  /** If denied, a human-readable message the UI can display. */
  error?: string;
}

/**
 * Copy text to the system clipboard.
 * Prefers Electron IPC (writeClipboard) since navigator.clipboard.writeText
 * is blocked in Electron renderers.
 */
export async function copyText(text: string): Promise<ClipboardResult> {
  try {
    if (globalThis.electron?.writeClipboard) {
      await globalThis.electron.writeClipboard(text);
    } else {
      await navigator.clipboard.writeText(text);
    }
    return { success: true };
  } catch {
    return {
      success: false,
      error: 'Clipboard access denied. Check your OS privacy settings.',
    };
  }
}

/** The sender picks the size. Each decoded copy costs 4 bytes per pixel, and a copy makes at least two. */
const COPY_IMAGE_MAX_PIXELS = 100_000_000;

function assertCopyableSize(width: number, height: number): void {
  if (width * height > COPY_IMAGE_MAX_PIXELS) throw new Error('Image too large to copy');
}

/** Redraw an image url as PNG, the only bitmap format the web clipboard accepts. */
async function imageUrlToPng(url: string): Promise<Blob> {
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.addEventListener('load', resolve);
    img.addEventListener('error', () => reject(new Error('Image could not be loaded')));
    img.src = url;
  });
  const { naturalWidth, naturalHeight } = img;
  assertCopyableSize(naturalWidth, naturalHeight);
  // A file's resolution tags can shrink the natural size, so the bitmap has the true one.
  const bitmap = await createImageBitmap(img);
  const canvas = document.createElement('canvas');
  try {
    assertCopyableSize(bitmap.width, bitmap.height);
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No canvas context');
    // An animated image draws its first frame.
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = 0; // Frees the decrypted pixels now, not at the next garbage collection.
  if (!png) throw new Error('Image could not be encoded');
  return png;
}

/**
 * Copy the picture at an already-decrypted blob url to the system clipboard.
 * The redraw means the clipboard holds pixels only: no file metadata and no url.
 * An SVG is refused: it can draw one picture at the size shown and another at its own.
 */
export async function copyImage(url: string, mimeType: string): Promise<ClipboardResult> {
  if (/svg/i.test(mimeType)) return { success: false, error: 'Could not copy the image' };
  try {
    // The item takes the promise, so the write starts inside the user's click.
    const png = imageUrlToPng(url);
    png.catch(() => undefined); // A refused write never reads it, so nothing else would.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return { success: true };
  } catch {
    return { success: false, error: 'Could not copy the image' };
  }
}

/**
 * Read text from the system clipboard.
 */
export async function readText(): Promise<{ text: string | null } & ClipboardResult> {
  try {
    const text = await navigator.clipboard.readText();
    return { success: true, text };
  } catch {
    return {
      success: false,
      text: null,
      error: 'Clipboard access denied. Check your OS privacy settings.',
    };
  }
}

/**
 * Cut the current selection in an input/textarea element:
 * copies selected text to clipboard, then deletes the selection.
 */
export async function cutSelection(
  element: HTMLInputElement | HTMLTextAreaElement
): Promise<ClipboardResult> {
  const start = element.selectionStart ?? 0;
  const end = element.selectionEnd ?? 0;
  const selected = element.value.substring(start, end);

  if (!selected) return { success: false, error: 'No text selected' };

  const result = await copyText(selected);
  if (result.success) {
    // Remove the selected text by replacing it with empty string
    element.focus();
    element.setRangeText('', start, end, 'end');
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return result;
}

/**
 * Select all text within an input, textarea, or contentEditable element.
 */
export function selectAll(element: HTMLElement): void {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    element.select();
  } else if (element.isContentEditable || element.getAttribute('contenteditable') === 'true') {
    const range = document.createRange();
    range.selectNodeContents(element);
    const sel = globalThis.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }
}

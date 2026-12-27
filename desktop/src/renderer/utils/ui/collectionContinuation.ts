import type { CollectionPageRequest } from '../../services/system/collectionPages';
import { apiRequestContextIsCurrent } from '../../services/system/requestContext';
import { onRuntimeServerSelectionChange } from '../../services/system/runtimeServerBase';
import { useAuthStore } from '../../stores/auth/authStore';
import './collectionContinuation.css';

const names: Record<string, string> = {
  conversations: 'conversations',
  channels: 'channels',
  channel_groups: 'channel groups',
  overrides: 'permission overrides',
};

// A native dialog also works while a settings editor owns the browser top layer.
// Keep the cursor and staged rows in the waiting walk, outside render state.
export async function confirmCollectionContinuation({
  field,
  signal,
  context,
}: CollectionPageRequest<unknown>): Promise<void> {
  const dialog = document.createElement('dialog');
  const title = document.createElement('h2');
  const explanation = document.createElement('p');
  const cancel = document.createElement('button');
  const more = document.createElement('button');
  dialog.className = 'collection-continuation';
  title.textContent = `Load more ${names[field] ?? 'items'}?`;
  dialog.setAttribute('aria-label', title.textContent);
  explanation.textContent =
    'This list is long. Continue to load the next batch. The list will update once all items are ready.';
  cancel.textContent = 'Cancel';
  more.textContent = 'Continue loading';
  dialog.append(title, explanation, cancel, more);

  const previousFocus = document.activeElement;
  const dismiss = () => dialog.close();
  // The settings Modal handles Escape in document capture and Tab in bubble.
  // Intercept only our own dialog's keys before either reaches that editor.
  const handleKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' && event.key !== 'Tab') return;
    if (!(event.target instanceof Node) || !dialog.contains(event.target)) return;
    event.stopPropagation();
    event.preventDefault();
    if (event.key === 'Escape') dismiss();
    // With two controls, Tab and Shift+Tab both move to the other button.
    else if (event.target === cancel) more.focus();
    else cancel.focus();
  };
  const checkAccount = () => {
    if (!apiRequestContextIsCurrent(context)) dismiss();
  };
  const stopAuth = useAuthStore.subscribe(checkAccount);
  const stopServer = onRuntimeServerSelectionChange(dismiss);
  signal.addEventListener('abort', dismiss, { once: true });
  try {
    if (signal.aborted || !apiRequestContextIsCurrent(context)) {
      throw new DOMException('Collection request changed', 'AbortError');
    }
    document.body.append(dialog);
    await new Promise<void>((resolve, reject) => {
      dialog.onclose = () => reject(new DOMException('Loading cancelled', 'AbortError'));
      cancel.onclick = dismiss;
      more.onclick = () => resolve();
      globalThis.addEventListener('keydown', handleKey, true);
      dialog.showModal();
      cancel.focus();
    });
  } finally {
    stopAuth();
    stopServer();
    signal.removeEventListener('abort', dismiss);
    globalThis.removeEventListener('keydown', handleKey, true);
    dialog.onclose = null;
    dialog.close();
    dialog.remove();
    // Leave native focus restoration, or a newer overlay's focus, intact.
    if (document.activeElement === document.body && previousFocus instanceof HTMLElement) {
      previousFocus.focus();
    }
  }
}

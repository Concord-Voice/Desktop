/**
 * One main-owned native modal at a time, across ceremony kinds (#87 R13).
 *
 * Main raises these modals: the self-hosted approval (`selfHosted:probeServer`
 * and `connection:create`), the capture move (`captureCeremony.ts`), the security-key
 * window (`ipc/webauthn.ts`), the billing sheet (`ipc/billing.ts`), the Save dialog for
 * an image (`ipc/saveImage.ts`), the forget question (`ipc/connectionCatalogHandlers.ts`)
 * and the server identity questions (`ipc/credential.ts`). The first three
 * are rationed, but modals stacked on one window would let a compromised renderer pair a
 * prompt it controls with one the user is already reading: it can close the security-key
 * window as the user clicks, and the click lands on the one below. So whichever kind is
 * open, the others are refused, before a dialog spends a token.
 *
 * Rejecting, not queueing: a caller that finds the slot taken answers its own busy
 * shape at once. Synchronous by construction, so a burst in one tick cannot all
 * observe a free slot.
 */
export type ModalKind =
  | 'billing'
  | 'capture'
  | 'connection-forget'
  | 'credential'
  | 'save-dialog'
  | 'security-key'
  | 'self-hosted-approval';

interface Hold {
  readonly kind: ModalKind;
}

let held: Hold | null = null;
const listeners = new Set<(inFlight: boolean) => void>();

/** Subscribe to the slot being taken (true) and freed (false). Returns the unsubscribe. */
export function onModalChange(listener: (inFlight: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Runs inside acquire and release, so a listener that throws must not break either. */
function notify(inFlight: boolean): void {
  for (const listener of listeners) {
    try {
      listener(inFlight);
    } catch {
      console.warn('[modalMutex] a listener threw');
    }
  }
}

/**
 * Takes the slot for `kind` and returns its release, or null while ANY kind is held.
 * The release is idempotent and frees only its own hold, so a stale release can never
 * free a successor's.
 */
export function tryAcquireModal(kind: ModalKind): (() => void) | null {
  if (held !== null) return null;
  const hold: Hold = { kind };
  held = hold;
  notify(true);
  return () => {
    if (held !== hold) return;
    held = null;
    notify(false);
  };
}

/** The kind currently holding the slot, or null when it is free. */
export function modalInFlight(): ModalKind | null {
  return held?.kind ?? null;
}

export function _resetModalMutexForTesting(): void {
  held = null;
  listeners.clear();
}

/**
 * `webauthn:ceremony` and `webauthn:cancel` (IPC contract v43).
 *
 * Only the foreground primary may open the security-key window: it is a modal child
 * of the shared shell, so a hidden connection must not raise it over another one. The
 * relying party comes from the sender's own service; the renderer cannot choose it.
 * No `await` may come between admission and `runCeremony`, which builds the window
 * synchronously. The window closes when its connection leaves the foreground, reloads
 * or goes away.
 */
import type { BaseWindow } from 'electron';

import type { ConnectionId } from '../../shared/connectionIdentity';
import type { WebAuthnCeremonyResult } from '../../shared/webauthnCeremony';
import { onForegroundChanged, onGenerationAdvanced } from '../connectionRegistry';
import { tryAcquireModal } from '../modalMutex';
import {
  cancelCeremony,
  ceremonyError,
  ceremonyTargetFor,
  parseCeremonyRequest,
  runCeremony,
} from '../webauthnCeremony';

import { CHANNEL_CLASSES } from './channelClassification';
import { registerIpc } from './registry';

// Bounds a renderer that reopens the shell-blocking window in a loop. A sign-in on a Mac
// can take two windows per try (`getAssertion`'s Touch ID retry).
const WINDOWS_PER_PERIOD = 8;
const PERIOD_MS = 60_000;
let openedAt: number[] = [];

let owner: ConnectionId | null = null;

/** Counts one window against the budget, or returns false without counting it. */
function spendWindow(): boolean {
  const now = performance.now();
  openedAt = openedAt.filter((t) => now - t < PERIOD_MS);
  if (openedAt.length >= WINDOWS_PER_PERIOD) return false;
  openedAt.push(now);
  return true;
}

export function _resetWebAuthnBudgetForTesting(): void {
  openedAt = [];
}

function cancelFor(connectionId: ConnectionId): void {
  if (owner === connectionId) cancelCeremony();
}

export function registerWebAuthnIpc(getMainWindow: () => BaseWindow | null): void {
  registerIpc(
    'webauthn:ceremony',
    CHANNEL_CLASSES['webauthn:ceremony'],
    async (sender, _event, input: unknown): Promise<WebAuthnCeremonyResult> => {
      const request = parseCeremonyRequest(input);
      if (!request) {
        // Fixed text: the payload carries the challenge.
        console.warn('webauthn:ceremony rejected malformed options');
        return ceremonyError('TypeError', 'Server returned invalid WebAuthn options.');
      }
      const target = ceremonyTargetFor(sender.service.origin);
      if (!target) {
        return ceremonyError(
          'NotSupportedError',
          'Security keys need a server with an https address.'
        );
      }
      const rpId = request.kind === 'create' ? request.options.rp.id : request.options.rpId;
      if (rpId !== target.rpId) {
        console.warn('webauthn:ceremony refused a relying party of another server');
        return ceremonyError(
          'SecurityError',
          "This server's security key settings do not match its address."
        );
      }
      // One main-owned modal at a time (#87 R13): this window covers a native consent
      // dialog, and its owner can close it as the user clicks.
      const releaseModal = tryAcquireModal('security-key');
      if (!releaseModal) {
        return ceremonyError('InvalidStateError', 'Another prompt is already open.');
      }
      try {
        if (!spendWindow()) {
          return ceremonyError(
            'InvalidStateError',
            'Too many security key requests. Wait a minute, then try again.'
          );
        }
        owner = sender.ref.connectionId;
        return await runCeremony(getMainWindow(), sender.service.session, target, request);
      } finally {
        owner = null;
        releaseModal();
      }
    },
    {
      refusal: () =>
        Promise.resolve(ceremonyError('NotAllowedError', 'This window cannot use a security key.')),
    }
  );

  registerIpc(
    'webauthn:cancel',
    CHANNEL_CLASSES['webauthn:cancel'],
    (sender): void => cancelFor(sender.ref.connectionId),
    { refusal: () => undefined }
  );

  onGenerationAdvanced((id, _from, _to, reason) => {
    // A credential change alone is not the end of the document that asked.
    if (reason === 'document' || reason === 'renderer-gone' || reason === 'disposed') cancelFor(id);
  });
  onForegroundChanged((_prev, next) => {
    if (owner !== null && next?.connectionId !== owner) cancelCeremony();
  });
}

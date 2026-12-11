/**
 * softPresenceApi — control-plane API helpers for voice soft-presence lifecycle.
 *
 * Calls `POST /api/v1/voice/soft-presence/dismiss` fenced on `authGeneration`
 * so a delayed UI dismissal or 10-second prompt timeout from Account A can
 * NEVER dismiss Account B's soft-presence slot across logout or account switch.
 */
import { apiFetch } from '../system/apiClient';
import { captureAuthLifecycle, isSameAuthLifecycle } from '../system/postLoginHydrationLifecycle';
import { useVoiceStore } from '../../stores/voice/voiceStore';

export interface DismissSoftPresenceOptions {
  scope?: 'server_channel' | 'dm_call';
  channelId?: string;
  conversationId?: string;
  expectedAuthGeneration?: number;
}

function buildDismissBody(opts?: DismissSoftPresenceOptions): Record<string, string> {
  const body: Record<string, string> = {};
  if (opts?.scope) {
    body.scope = opts.scope;
  }
  if (opts?.channelId) {
    body.channel_id = opts.channelId;
  }
  if (opts?.conversationId) {
    body.conversation_id = opts.conversationId;
  }
  return body;
}

/**
 * Dismiss a caller-owned unexpired soft-disconnect voice slot on the control plane.
 *
 * Returns `true` when the server confirmed dismissal, `false` when fenced off,
 * already expired/absent, or failed over the network. Never throws into UI handlers.
 */
export async function dismissSoftPresence(opts?: DismissSoftPresenceOptions): Promise<boolean> {
  const currentLifecycle = captureAuthLifecycle();
  if (
    opts?.expectedAuthGeneration !== undefined &&
    currentLifecycle.authGeneration !== opts.expectedAuthGeneration
  ) {
    return false;
  }

  const expectedLifecycle =
    opts?.expectedAuthGeneration !== undefined
      ? { authGeneration: opts.expectedAuthGeneration }
      : currentLifecycle;

  const body = buildDismissBody(opts);

  try {
    const res = await apiFetch(
      '/api/v1/voice/soft-presence/dismiss',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      {
        authoritative: false,
        assertBeforeDispatch: () => {
          if (!isSameAuthLifecycle(expectedLifecycle)) {
            throw new DOMException(
              'Auth lifecycle changed before soft-presence dismiss',
              'AbortError'
            );
          }
        },
      }
    );

    if (!isSameAuthLifecycle(expectedLifecycle)) {
      return false;
    }

    if (!res.ok) {
      console.warn('[Voice] soft-presence dismiss returned status:', res.status);
      return false;
    }

    const parsed = (await res.json().catch(() => null)) as { dismissed?: unknown } | null;
    if (parsed && typeof parsed.dismissed === 'boolean') {
      return parsed.dismissed;
    }
    return true;
  } catch (err: unknown) {
    if (!isSameAuthLifecycle(expectedLifecycle)) {
      return false;
    }
    console.warn(
      '[Voice] soft-presence dismiss failed:',
      err instanceof Error ? err.name || 'request_failed' : 'request_failed'
    );
    return false;
  }
}

/**
 * Clear an active soft-disconnect prompt superseded by a manual join or incoming-call accept.
 * Fires a background `/dismiss` when targeting a different channel or DM conversation.
 */
export function dismissSupersededSoftDisconnectPrompt(
  targetId: string,
  joinType: 'channel' | 'dm'
): void {
  const prompt = useVoiceStore.getState().softDisconnectPrompt;
  if (!prompt) return;

  // Fence against a stale prompt from a superseded auth lifecycle.
  if (prompt.authGeneration !== captureAuthLifecycle().authGeneration) return;

  const isSameTarget =
    joinType === 'channel'
      ? prompt.scope === 'server_channel' && prompt.channelId === targetId
      : prompt.scope === 'dm_call' && prompt.conversationId === targetId;

  // Keep `mode: 'rejoining'` intact when this join was initiated by executeSoftDisconnectRejoin()
  // for the same target; executeSoftDisconnectRejoin clears on success or transitions to 'error'.
  if (isSameTarget && prompt.mode === 'rejoining') return;

  // Keep any retained capture lease because the caller is initiating a new voice join.
  useVoiceStore.getState().clearSoftDisconnectPrompt({ keepCaptureLease: true });

  if (!isSameTarget) {
    void dismissSoftPresence(
      prompt.scope === 'server_channel'
        ? {
            scope: 'server_channel',
            channelId: prompt.channelId,
            expectedAuthGeneration: prompt.authGeneration,
          }
        : {
            scope: 'dm_call',
            conversationId: prompt.conversationId,
            expectedAuthGeneration: prompt.authGeneration,
          }
    );
  }
}

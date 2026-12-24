import { useEffect } from 'react';
import { useDMStore } from '../../stores/chat/dmStore';
import { apiFetch, safeJson } from '../../services/system/apiClient';
import {
  captureAuthLifecycle,
  isSameAuthLifecycle,
} from '../../services/system/postLoginHydrationLifecycle';
import { DMCallEventRowSchema } from '../../types/ws-events';
import type { LiveCall } from '../../utils/messaging/liveCall';

async function syncLiveCall(conversationId: string): Promise<void> {
  const lifecycle = captureAuthLifecycle();
  const seen = useDMStore.getState().liveCalls[conversationId];
  const res = await apiFetch(`/api/v1/dm/conversations/${conversationId}/voice/participants`);
  if (!res.ok) return;
  const { call_event: event } = await safeJson<{ call_event?: unknown }>(res);
  // An absent field means the server cannot say, so keep what the events reported.
  if (event === undefined || !isSameAuthLifecycle(lifecycle)) return;
  if (event === null) {
    useDMStore.getState().confirmNoLiveCall(conversationId, seen);
    return;
  }
  const parsed = DMCallEventRowSchema.safeParse(event);
  if (!parsed.success) return;
  const { message_id: id, created_at: createdAt, call_event_payload: payload } = parsed.data;
  useDMStore.getState().applyCallEvent(conversationId, { id, createdAt, payload });
}

/**
 * The conversation's live call (#98). WebSocket events drive it; a snapshot on open
 * and after a reconnect covers the events this client missed.
 */
export function useLiveCall(conversationId: string | undefined): LiveCall | undefined {
  useEffect(() => {
    if (!conversationId) return;
    const sync = () => {
      // Best effort: later events still move the row.
      syncLiveCall(conversationId).catch(() => undefined);
    };
    sync();
    globalThis.addEventListener('connection-recovered', sync);
    return () => globalThis.removeEventListener('connection-recovered', sync);
  }, [conversationId]);

  return useDMStore((s) => (conversationId ? s.liveCalls[conversationId] : undefined));
}

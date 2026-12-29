import { useEffect, useMemo, useState } from 'react';
import { useDMStore, type DMConversation } from '../../stores/chat/dmStore';
import { apiFetch, safeJson } from '../../services/system/apiClient';
import {
  captureAuthLifecycle,
  isSameAuthLifecycle,
} from '../../services/system/postLoginHydrationLifecycle';
import { DMCallEventRowSchema } from '../../types/ws-events';
import type { MessageWithStatus } from '../../types/chat';
import { withLiveCall, type CallEventRow } from '../../utils/messaging/liveCall';

// Two snapshots of one conversation can answer out of order; only the newer one counts.
let lastRequest = 0;
const newestAnswer = new Map<string, number>();

async function syncLiveCall(conversationId: string): Promise<void> {
  const lifecycle = captureAuthLifecycle();
  const request = ++lastRequest;
  const seen = useDMStore.getState().liveCalls[conversationId];
  const res = await apiFetch(`/api/v1/dm/conversations/${conversationId}/voice/participants`);
  if (!res.ok) return;
  const { call_event: event } = await safeJson<{ call_event?: unknown }>(res);
  // An absent field means the server cannot say, so keep what the events reported.
  if (event === undefined || !isSameAuthLifecycle(lifecycle)) return;
  if (request < (newestAnswer.get(conversationId) ?? 0)) return;
  newestAnswer.set(conversationId, request);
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
export function useLiveCall(conversationId: string | undefined): CallEventRow | undefined {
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

/**
 * The messages to draw for one DM: its history plus the live call's row. Only a
 * message list may use it, because every other reader works on stored rows.
 */
export function useCallTimeline(
  conversation: DMConversation | undefined,
  messages: MessageWithStatus[],
  isHistoryReady: boolean
): MessageWithStatus[] {
  const liveCall = useLiveCall(conversation?.isPersonal ? undefined : conversation?.id);
  // The row waits for the first history, so it never reads as the thread's first
  // arrival. It then stays through a refetch, so it never reads as a second one.
  const [readyId, setReadyId] = useState<string>();
  if (isHistoryReady && conversation && conversation.id !== readyId) setReadyId(conversation.id);
  const isReady = conversation !== undefined && conversation.id === readyId;
  return useMemo(
    () => (isReady ? withLiveCall(messages, liveCall, conversation) : messages),
    [isReady, messages, liveCall, conversation]
  );
}

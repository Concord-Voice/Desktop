// Live DM call rows (Desktop #98). The server reports a rung call as `started`
// and `answered` on the wire only; the stored call_event row replaces the live
// one under the same ID when the call ends.
import type { CallEventPayload, CallEventStatus, MessageWithStatus } from '../../types/chat';
import type { DMConversation } from '../../stores/chat/dmStore';

/** One entry from a `dm_call_event` frame or the participants snapshot. */
export interface CallEventRow {
  /** The call ID, which is also the stored row's message ID. */
  readonly id: string;
  readonly createdAt: string;
  readonly payload: CallEventPayload;
}

/** The live-call part of the DM store. */
export interface LiveCallState {
  /** The newest live call of each conversation. */
  readonly liveCalls: Record<string, CallEventRow>;
  /** Calls known to have ended, so a late or repeated event cannot reopen one. */
  readonly endedCallIds: Record<string, true>;
}

export function isLiveCallStatus(
  status: CallEventStatus | undefined
): status is 'started' | 'answered' {
  return status === 'started' || status === 'answered';
}

const startTime = (row: CallEventRow): number => Date.parse(row.payload.started_at);

/** Applies one server event. A stale event changes nothing. */
export function advanceLiveCall(
  state: LiveCallState,
  conversationId: string,
  row: CallEventRow
): Partial<LiveCallState> {
  const { status } = row.payload;
  if (!isLiveCallStatus(status)) {
    return endLiveCall(state, conversationId, row.id, startTime(row));
  }
  if (state.endedCallIds[row.id]) return {};
  const current = state.liveCalls[conversationId];
  if (current?.id === row.id) {
    if (status === 'started' || current.payload.status === 'answered') return {};
    // The row keeps its place in the timeline when the call is answered.
    row = { ...row, createdAt: current.createdAt };
  } else if (current && startTime(row) < startTime(current)) {
    return {};
  }
  return { liveCalls: { ...state.liveCalls, [conversationId]: row } };
}

/**
 * Ends one call. Another live call stays, unless the ended call is known to have
 * started later: then this client missed the end of the older one.
 */
export function endLiveCall(
  state: LiveCallState,
  conversationId: string,
  callId: string,
  startedAt?: number
): Partial<LiveCallState> {
  const endedCallIds = { ...state.endedCallIds, [callId]: true as const };
  const { [conversationId]: current, ...liveCalls } = state.liveCalls;
  const isOver =
    current?.id === callId ||
    (current !== undefined && startedAt !== undefined && startedAt > startTime(current));
  return isOver ? { endedCallIds, liveCalls } : { endedCallIds };
}

/** Builds the timeline row for a server call event, live or stored. */
export function callEventMessage(
  conversationId: string,
  row: CallEventRow,
  conversation: DMConversation | undefined
): MessageWithStatus {
  const callerId = row.payload.caller_user_id ?? '';
  const caller = conversation?.participants.find((p) => p.userId === callerId);
  return {
    id: row.id,
    channel_id: conversationId,
    user_id: callerId,
    username: caller?.username ?? '',
    display_name: caller?.displayName,
    avatar_url: caller?.avatarUrl,
    content: '',
    type: 'call_event',
    call_event_payload: row.payload,
    created_at: row.createdAt,
    updated_at: row.createdAt,
    status: 'delivered',
  };
}

/** Puts a call's row at its place in the timeline. A finished call's row can arrive
 *  after a message that was sent later than the call ended. The search starts at the
 *  end because the user's own rows carry this device's clock: a fast one must not
 *  pull the call above the rows that follow it. */
export function insertByTime(
  messages: MessageWithStatus[],
  row: MessageWithStatus
): MessageWithStatus[] {
  const createdAt = Date.parse(row.created_at);
  let at = messages.length;
  while (at > 0 && Date.parse(messages[at - 1].created_at) > createdAt) at--;
  return [...messages.slice(0, at), row, ...messages.slice(at)];
}

/** Adds the live call's row at its place in the timeline, unless its stored row is there. */
export function withLiveCall(
  messages: MessageWithStatus[],
  row: CallEventRow | undefined,
  conversation: DMConversation | undefined
): MessageWithStatus[] {
  if (!row || !conversation) return messages;
  if (messages.some((m) => m.id === row.id || m.call_event_payload?.ring_id === row.id)) {
    return messages;
  }
  return insertByTime(messages, callEventMessage(conversation.id, row, conversation));
}

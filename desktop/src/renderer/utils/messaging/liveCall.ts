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

/**
 * The newest call known for one conversation. `ended` entries draw nothing: they
 * stay as a fence, so a late or repeated event cannot reopen a finished call.
 */
export interface LiveCall {
  readonly id: string;
  readonly phase: 'started' | 'answered' | 'ended';
  /** Server start time in ms; 0 when only the end was seen. */
  readonly startedAt: number;
  readonly row?: CallEventRow;
}

const PHASE_ORDER = { started: 0, answered: 1, ended: 2 } as const;

export function isLiveCallStatus(status: CallEventStatus): status is 'started' | 'answered' {
  return status === 'started' || status === 'answered';
}

/** Applies one server event. Returns `current` unchanged when the event is stale. */
export function advanceLiveCall(current: LiveCall | undefined, row: CallEventRow): LiveCall {
  const { status, started_at } = row.payload;
  if (!isLiveCallStatus(status)) return endLiveCall(current, row.id, Date.parse(started_at));

  const next: LiveCall = { id: row.id, phase: status, startedAt: Date.parse(started_at), row };
  if (!current) return next;
  if (current.id !== row.id) return next.startedAt >= current.startedAt ? next : current;
  if (PHASE_ORDER[status] <= PHASE_ORDER[current.phase]) return current;
  // The row keeps its place in the timeline when the call is answered.
  return { ...next, row: { ...row, createdAt: current.row?.createdAt ?? row.createdAt } };
}

/** Ends one call. The end of another call never touches a live one. */
export function endLiveCall(
  current: LiveCall | undefined,
  id: string,
  startedAt: number = 0
): LiveCall {
  if (!current) return { id, phase: 'ended', startedAt };
  if (current.id === id) {
    return current.phase === 'ended'
      ? current
      : { id, phase: 'ended', startedAt: current.startedAt };
  }
  const isNewer = current.phase === 'ended' && startedAt >= current.startedAt;
  return isNewer ? { id, phase: 'ended', startedAt } : current;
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

/** Adds the live call's row at its place in the timeline, unless its stored row is there. */
export function withLiveCall(
  messages: MessageWithStatus[],
  call: LiveCall | undefined,
  conversation: DMConversation | undefined
): MessageWithStatus[] {
  const row = call?.row;
  if (!row || !conversation) return messages;
  if (messages.some((m) => m.id === row.id || m.call_event_payload?.ring_id === row.id)) {
    return messages;
  }
  const createdAt = Date.parse(row.createdAt);
  const next = messages.findIndex((m) => Date.parse(m.created_at) > createdAt);
  const at = next === -1 ? messages.length : next;
  const live = callEventMessage(conversation.id, row, conversation);
  return [...messages.slice(0, at), live, ...messages.slice(at)];
}

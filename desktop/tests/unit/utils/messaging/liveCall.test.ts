import { useChatStore } from '@/renderer/stores/chat/chatStore';
import type { DMConversation } from '@/renderer/stores/chat/dmStore';
import type { CallEventStatus, MessageWithStatus } from '@/renderer/types/chat';
import {
  advanceLiveCall,
  callEventMessage,
  endLiveCall,
  insertByTime,
  withLiveCall,
  type CallEventRow,
  type LiveCallState,
} from '@/renderer/utils/messaging/liveCall';

const T0 = '2026-12-24T12:00:00Z';
const T1 = '2026-12-24T12:05:00Z';

function row(id: string, status: CallEventStatus, startedAt = T0, createdAt = startedAt) {
  return {
    id,
    createdAt,
    payload: {
      ring_id: id,
      caller_user_id: 'user-1',
      started_at: startedAt,
      status,
      duration_seconds: 0,
    },
  } satisfies CallEventRow;
}

const EMPTY: LiveCallState = { liveCalls: {}, endedCallIds: {} };
const step = (state: LiveCallState, next: CallEventRow): LiveCallState => ({
  ...state,
  ...advanceLiveCall(state, 'conv-1', next),
});
const apply = (...rows: CallEventRow[]) => rows.reduce(step, EMPTY);
const live = (state: LiveCallState) => state.liveCalls['conv-1'];

const conversation = {
  id: 'conv-1',
  participants: [{ userId: 'user-1', username: 'alice', displayName: 'Alice' }],
} as DMConversation;

const message = (id: string, createdAt: string, extra: Partial<MessageWithStatus> = {}) =>
  ({ id, created_at: createdAt, ...extra }) as MessageWithStatus;

describe('advanceLiveCall', () => {
  it('moves one call from started to answered and keeps its place in the timeline', () => {
    expect(live(apply(row('a', 'started'), row('a', 'answered', T0, T1)))).toMatchObject({
      id: 'a',
      createdAt: T0,
      payload: { status: 'answered' },
    });
  });

  it('ignores a repeated or late state', () => {
    const answered = apply(row('a', 'started'), row('a', 'answered'));
    expect(advanceLiveCall(answered, 'conv-1', row('a', 'started'))).toEqual({});
    expect(advanceLiveCall(answered, 'conv-1', row('a', 'answered'))).toEqual({});
  });

  it.each(['completed', 'missed', 'declined', 'canceled', 'failed'] as const)(
    'never reopens a call that ended as %s',
    (status) => {
      const ended = apply(row('a', 'started'), row('a', status));
      expect(ended).toEqual({ liveCalls: {}, endedCallIds: { a: true } });
      expect(advanceLiveCall(ended, 'conv-1', row('a', 'started'))).toEqual({});
      expect(advanceLiveCall(ended, 'conv-1', row('a', 'answered'))).toEqual({});
    }
  );

  it('remembers an end that arrives before its start, whatever else is live', () => {
    expect(live(apply(row('a', 'canceled'), row('a', 'started')))).toBeUndefined();
    expect(
      live(apply(row('a', 'missed'), row('b', 'canceled', T1), row('b', 'started', T1)))
    ).toBeUndefined();
    expect(
      live(apply(row('a', 'answered'), row('b', 'canceled', T1), row('b', 'started', T1)))
    ).toBeUndefined();
  });

  it('lets only a later call replace the current one', () => {
    const second = apply(row('a', 'started'), row('b', 'started', T1));
    expect(live(second)?.id).toBe('b');
    expect(live(step(second, row('a', 'answered')))?.id).toBe('b');
    expect(live(step(second, row('a', 'completed')))?.id).toBe('b');
  });

  it('drops a call whose end was missed when a later call ends', () => {
    expect(live(apply(row('a', 'answered'), row('b', 'missed', T1)))).toBeUndefined();
  });
});

describe('endLiveCall', () => {
  it('ends the call it names and leaves another live call alone', () => {
    const state = apply(row('a', 'started'));
    expect(endLiveCall(state, 'conv-1', 'b')).toEqual({ endedCallIds: { b: true } });
    expect(endLiveCall(state, 'conv-1', 'a')).toEqual({
      liveCalls: {},
      endedCallIds: { a: true },
    });
  });
});

describe('withLiveCall', () => {
  const call = row('a', 'started', T0);

  it('places the row by time and names the caller', () => {
    const before = message('m1', '2026-12-24T11:59:00Z');
    const after = message('m2', T1);
    const result = withLiveCall([before, after], call, conversation);
    expect(result.map((m) => m.id)).toEqual(['m1', 'a', 'm2']);
    expect(result[1]).toMatchObject({ type: 'call_event', content: '', display_name: 'Alice' });
    expect(withLiveCall([before], call, conversation).map((m) => m.id)).toEqual(['m1', 'a']);
  });

  it('gives way to the stored row, by message ID or by ring ID', () => {
    const byId = [message('a', T0)];
    const byRing = [
      message('old-server-row', T0, { call_event_payload: row('a', 'missed').payload }),
    ];
    expect(withLiveCall(byId, call, conversation)).toBe(byId);
    expect(withLiveCall(byRing, call, conversation)).toBe(byRing);
  });

  it('adds nothing without a call or a conversation', () => {
    const messages = [message('m1', T0)];
    expect(withLiveCall(messages, undefined, conversation)).toBe(messages);
    expect(withLiveCall(messages, call, undefined)).toBe(messages);
  });
});

it('callEventMessage copes with a caller who is no longer a participant', () => {
  expect(callEventMessage('conv-1', row('a', 'missed'), undefined)).toMatchObject({
    id: 'a',
    channel_id: 'conv-1',
    user_id: 'user-1',
    username: '',
  });
});

describe('a stored call row that arrives late', () => {
  it('goes before a message sent after the call ended', () => {
    const ended = callEventMessage('conv-1', row('call-1', 'completed', T0, T0), conversation);
    const store = useChatStore.getState();
    store.addMessage('conv-1', message('later', T1));
    store.addMessage('conv-1', ended);
    const ids = useChatStore
      .getState()
      .messagesByChannel.get('conv-1')
      ?.map((m) => m.id);
    expect(ids).toEqual(['call-1', 'later']);
  });

  it('stays below earlier rows when an own row carries a fast device clock', () => {
    const rows = [message('own-fast', '2026-12-24T12:09:00Z'), message('before', T0)];
    const ended = callEventMessage('conv-1', row('call-1', 'completed', T0, T1), conversation);
    expect(insertByTime(rows, ended).map((m) => m.id)).toEqual(['own-fast', 'before', 'call-1']);
  });
});

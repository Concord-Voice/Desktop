import type { DMConversation } from '@/renderer/stores/chat/dmStore';
import type { CallEventStatus, MessageWithStatus } from '@/renderer/types/chat';
import {
  advanceLiveCall,
  callEventMessage,
  endLiveCall,
  withLiveCall,
  type CallEventRow,
  type LiveCall,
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

const apply = (...rows: CallEventRow[]) =>
  rows.reduce<LiveCall | undefined>((call, next) => advanceLiveCall(call, next), undefined);

const conversation = {
  id: 'conv-1',
  participants: [{ userId: 'user-1', username: 'alice', displayName: 'Alice' }],
} as DMConversation;

const message = (id: string, createdAt: string, extra: Partial<MessageWithStatus> = {}) =>
  ({ id, created_at: createdAt, ...extra }) as MessageWithStatus;

describe('advanceLiveCall', () => {
  it('moves one call from started to answered and keeps its place in the timeline', () => {
    const call = apply(row('a', 'started'), row('a', 'answered', T0, T1));
    expect(call).toMatchObject({ id: 'a', phase: 'answered' });
    expect(call?.row).toMatchObject({ createdAt: T0, payload: { status: 'answered' } });
  });

  it('ignores a repeated or late state', () => {
    const answered = apply(row('a', 'started'), row('a', 'answered'));
    expect(advanceLiveCall(answered, row('a', 'started'))).toBe(answered);
    expect(advanceLiveCall(answered, row('a', 'answered'))).toBe(answered);
  });

  it.each(['completed', 'missed', 'declined', 'canceled', 'failed'] as const)(
    'never reopens a call that ended as %s',
    (status) => {
      const ended = apply(row('a', 'started'), row('a', status));
      expect(ended).toMatchObject({ id: 'a', phase: 'ended' });
      expect(ended?.row).toBeUndefined();
      expect(advanceLiveCall(ended, row('a', 'started'))).toBe(ended);
      expect(advanceLiveCall(ended, row('a', 'answered'))).toBe(ended);
      expect(advanceLiveCall(ended, row('a', status))).toBe(ended);
    }
  );

  it('remembers an end that arrives before its start', () => {
    expect(apply(row('a', 'canceled'), row('a', 'started'))?.phase).toBe('ended');
    expect(
      apply(row('a', 'missed'), row('b', 'canceled', T1), row('b', 'started', T1))
    ).toMatchObject({ id: 'b', phase: 'ended' });
  });

  it('lets only a later call replace the current one', () => {
    const second = apply(row('a', 'started'), row('b', 'started', T1));
    expect(second).toMatchObject({ id: 'b', phase: 'started' });
    expect(advanceLiveCall(second, row('a', 'answered'))).toBe(second);
    expect(advanceLiveCall(second, row('a', 'completed'))).toBe(second);
  });

  it('keeps the newest end, so a repeated old end cannot unlock it', () => {
    const ended = apply(row('a', 'missed'), row('b', 'missed', T1), row('a', 'missed'));
    expect(ended).toMatchObject({ id: 'b', phase: 'ended' });
  });
});

describe('endLiveCall', () => {
  it('ends the call it names and leaves another live call alone', () => {
    const live = apply(row('a', 'started'));
    expect(endLiveCall(live, 'b')).toBe(live);
    expect(endLiveCall(live, 'a')).toMatchObject({ id: 'a', phase: 'ended' });
    expect(endLiveCall(undefined, 'a')).toMatchObject({ id: 'a', phase: 'ended' });
  });
});

describe('withLiveCall', () => {
  const live = apply(row('a', 'started', T0));

  it('places the row by time and names the caller', () => {
    const before = message('m1', '2026-12-24T11:59:00Z');
    const after = message('m2', T1);
    const result = withLiveCall([before, after], live, conversation);
    expect(result.map((m) => m.id)).toEqual(['m1', 'a', 'm2']);
    expect(result[1]).toMatchObject({ type: 'call_event', content: '', display_name: 'Alice' });
    expect(withLiveCall([before], live, conversation).map((m) => m.id)).toEqual(['m1', 'a']);
  });

  it('gives way to the stored row, by message ID or by ring ID', () => {
    const byId = [message('a', T0)];
    const byRing = [
      message('old-server-row', T0, { call_event_payload: row('a', 'missed').payload }),
    ];
    expect(withLiveCall(byId, live, conversation)).toBe(byId);
    expect(withLiveCall(byRing, live, conversation)).toBe(byRing);
  });

  it('adds nothing for an ended call or without a conversation', () => {
    const messages = [message('m1', T0)];
    expect(withLiveCall(messages, apply(row('a', 'missed')), conversation)).toBe(messages);
    expect(withLiveCall(messages, undefined, conversation)).toBe(messages);
    expect(withLiveCall(messages, live, undefined)).toBe(messages);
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

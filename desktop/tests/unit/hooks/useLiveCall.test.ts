import { act, renderHook, waitFor } from '@testing-library/react';
import { resetAllStores } from '../../helpers/store-helpers';
import type { MessageWithStatus } from '@/renderer/types/chat';
import { useDMStore, type DMConversation } from '@/renderer/stores/chat/dmStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useCallTimeline, useLiveCall } from '@/renderer/hooks/messaging/useLiveCall';

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  safeJson: async (res: { json: () => Promise<unknown> }) => res.json(),
  API_BASE: 'http://localhost:8080',
}));

const CONV = '11111111-1111-4111-8111-111111111111';
const CALL = '22222222-2222-4222-8222-222222222222';
const CALLER = '33333333-3333-4333-8333-333333333333';
const STARTED_AT = '2026-12-24T12:00:00Z';

const payload = (status: 'started' | 'answered') => ({
  ring_id: CALL,
  caller_user_id: CALLER,
  participant_user_ids: [CALLER],
  started_at: STARTED_AT,
  status,
  duration_seconds: 0,
});
const snapshot = (status: 'started' | 'answered') => ({
  message_id: CALL,
  created_at: STARTED_AT,
  call_event_payload: payload(status),
});
const respond = (body: unknown, ok = true) => ({ ok, json: async () => body });
const ringing = () =>
  useDMStore
    .getState()
    .applyCallEvent(CONV, { id: CALL, createdAt: STARTED_AT, payload: payload('started') });

describe('useLiveCall', () => {
  beforeEach(() => {
    resetAllStores();
    mockApiFetch.mockReset();
  });

  it('loads a call in progress when the conversation opens', async () => {
    mockApiFetch.mockResolvedValue(respond({ participants: [], call_event: snapshot('answered') }));
    const { result } = renderHook(() => useLiveCall(CONV));
    await waitFor(() => expect(result.current?.payload.status).toBe('answered'));
    expect(mockApiFetch).toHaveBeenCalledWith(
      `/api/v1/dm/conversations/${CONV}/voice/participants`
    );
  });

  it('drops a stale row when a reconnect confirms no call', async () => {
    mockApiFetch.mockResolvedValue(respond({ participants: [] }));
    ringing();
    const { result } = renderHook(() => useLiveCall(CONV));
    await act(async () => {});
    expect(result.current?.payload.status).toBe('started');

    mockApiFetch.mockResolvedValue(respond({ participants: [], call_event: null }));
    act(() => void globalThis.dispatchEvent(new CustomEvent('connection-recovered')));
    await waitFor(() => expect(result.current).toBeUndefined());
  });

  it('keeps a call that started while an older "no call" answer was on its way', async () => {
    let answer: (value: unknown) => void = () => {};
    mockApiFetch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = renderHook(() => useLiveCall(CONV));
    act(ringing);
    await act(async () => answer(respond({ participants: [], call_event: null })));
    expect(result.current?.payload.status).toBe('started');
  });

  it('ignores an older answer that arrives after a newer one', async () => {
    const answers: ((value: unknown) => void)[] = [];
    mockApiFetch.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const { result } = renderHook(() => useLiveCall(CONV));
    act(() => void globalThis.dispatchEvent(new CustomEvent('connection-recovered')));
    await act(async () => answers[1](respond({ call_event: null })));
    await act(async () => answers[0](respond({ call_event: snapshot('answered') })));
    expect(result.current).toBeUndefined();
  });

  it.each([
    ['an older server that omits the field', respond({ participants: [] })],
    ['a refused request', respond({ call_event: null }, false)],
    ['a malformed entry', respond({ call_event: { message_id: 'nope' } })],
  ])('keeps what the events reported for %s', async (_name, response) => {
    mockApiFetch.mockResolvedValue(response);
    ringing();
    const { result } = renderHook(() => useLiveCall(CONV));
    await act(async () => {});
    expect(result.current?.payload.status).toBe('started');
  });

  it('survives a failed request', async () => {
    mockApiFetch.mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useLiveCall(CONV));
    await act(async () => {});
    expect(result.current).toBeUndefined();
  });

  it('does not write an answer into the next account', async () => {
    let answer: (value: unknown) => void = () => {};
    mockApiFetch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderHook(() => useLiveCall(CONV));
    act(() => useAuthStore.getState().clearAccessToken());
    await act(async () => answer(respond({ call_event: snapshot('started') })));
    expect(useDMStore.getState().liveCalls).toEqual({});
  });

  it('asks nothing without a conversation', () => {
    const { result } = renderHook(() => useLiveCall(undefined));
    expect(result.current).toBeUndefined();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});

describe('useCallTimeline', () => {
  const conversation = (id: string) =>
    ({ id, isPersonal: false, participants: [] }) as unknown as DMConversation;
  const history = [{ id: 'm1', created_at: '2026-12-24T11:00:00Z' }] as MessageWithStatus[];

  beforeEach(() => {
    resetAllStores();
    mockApiFetch.mockReset().mockResolvedValue(respond({}));
  });

  it('waits for the first history, then keeps the row through a refetch', async () => {
    ringing();
    const { result, rerender } = renderHook(
      ({ id, ready }) => useCallTimeline(conversation(id), history, ready),
      { initialProps: { id: CONV, ready: false } }
    );
    await act(async () => {});
    const ids = () => result.current.map((m) => m.id);
    expect(ids()).toEqual(['m1']);
    rerender({ id: CONV, ready: true });
    expect(ids()).toEqual(['m1', CALL]);
    rerender({ id: CONV, ready: false });
    expect(ids()).toEqual(['m1', CALL]);
    rerender({ id: 'other', ready: true });
    expect(ids()).toEqual(['m1']);
    rerender({ id: CONV, ready: false });
    expect(ids()).toEqual(['m1']);
  });

  it.each([
    ['personal notes', { ...conversation(CONV), isPersonal: true }],
    ['a server channel', undefined],
  ])('asks nothing for %s', (_name, target) => {
    const { result } = renderHook(() => useCallTimeline(target, history, true));
    expect(result.current).toBe(history);
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});

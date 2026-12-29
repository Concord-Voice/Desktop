import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatStore } from '@/renderer/stores/chat/chatStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { mockMessage } from '../../mocks/fixtures';
import { deferred } from '../../helpers/deferred';
import {
  refreshReactionSummary,
  toggleMessageReaction,
} from '@/renderer/services/messaging/messageReactions';
import {
  toggleReaction,
  getNegotiatedReactions,
} from '@/renderer/services/messaging/reactionService';

vi.mock('@/renderer/services/messaging/reactionService', () => ({
  toggleReaction: vi.fn(),
  getNegotiatedReactions: vi.fn(),
}));

const initial = { emoji: '🌞', count: 2, me: false };
const added = { ...initial, count: 3, me: true };
const message = { ...mockMessage, reactions: [initial] };
const press = () => toggleMessageReaction(message.channel_id, message.id, initial.emoji, true);
const read = () =>
  useChatStore.getState().messagesByChannel.get(message.channel_id)?.[0]?.reactions;

describe('negotiated message reaction updates', () => {
  beforeEach(() => {
    resetAllStores();
    vi.resetAllMocks();
    useAuthStore.getState().setAccessToken('test-token');
    useChatStore.getState().setMessages(message.channel_id, [message]);
  });

  it('coalesces simultaneous chip and picker writes and accepts the absolute response', async () => {
    vi.mocked(toggleReaction).mockResolvedValueOnce({ action: 'added', reaction: added });
    await Promise.all([press(), press()]);
    expect(toggleReaction).toHaveBeenCalledTimes(1);
    expect(read()).toEqual([added]);
  });

  it('adds a summary for a newly-used emoji', async () => {
    const newSummary = { emoji: '✨', count: 1, me: true };
    vi.mocked(toggleReaction).mockResolvedValueOnce({
      action: 'added',
      reaction: newSummary,
    });

    await toggleMessageReaction(message.channel_id, message.id, newSummary.emoji, true);

    expect(read()).toEqual([initial, newSummary]);
  });

  it('removes a summary when a negotiated toggle reports removal', async () => {
    vi.mocked(toggleReaction).mockResolvedValueOnce({ action: 'removed' });

    await press();

    expect(read()).toEqual([]);
  });

  it('does not overwrite an echo and a later count with an older HTTP result', async () => {
    const reply = deferred<Awaited<ReturnType<typeof toggleReaction>>>();
    vi.mocked(toggleReaction).mockReturnValueOnce(reply.promise);
    const pending = press();
    const newCount = { ...added, count: 4 };
    useChatStore
      .getState()
      .updateMessage(message.channel_id, message.id, { reactions: [newCount] });
    reply.resolve({ action: 'added', reaction: added });
    await pending;
    expect(read()).toEqual([newCount]);
    expect(getNegotiatedReactions).not.toHaveBeenCalled();
  });

  it('performs one read and never writes again after an ambiguous response', async () => {
    vi.mocked(toggleReaction).mockRejectedValueOnce(new TypeError('network'));
    vi.mocked(getNegotiatedReactions).mockResolvedValueOnce({
      reactions: [added],
      nextCursor: 'more',
    });
    await expect(press()).rejects.toThrow('network');
    expect(read()).toEqual([added]);
    expect(toggleReaction).toHaveBeenCalledTimes(1);
    expect(getNegotiatedReactions).toHaveBeenCalledTimes(1);
  });

  it('reconciles the missing summary while preserving live edits, additions and removals', async () => {
    const peer = { emoji: '👀', count: 2, me: true };
    const removed = { emoji: '🐢', count: 1, me: false };
    const live = { ...peer, count: 3 };
    const created = { emoji: '✨', count: 1, me: false };
    const store = useChatStore.getState();
    store.updateMessage(message.channel_id, message.id, { reactions: [initial, peer, removed] });
    const reply = deferred<Awaited<ReturnType<typeof getNegotiatedReactions>>>();
    vi.mocked(getNegotiatedReactions).mockReturnValueOnce(reply.promise);
    const pending = refreshReactionSummary(message.channel_id, message.id);
    store.updateMessage(message.channel_id, message.id, { reactions: [initial, live, created] });
    reply.resolve({ reactions: [added, peer, removed], nextCursor: 'more' });
    await pending;
    expect(read()).toEqual([added, live, created]);
    expect(getNegotiatedReactions).toHaveBeenCalledTimes(1);
  });

  it('keeps a newer absolute count for the same emoji during a refresh', async () => {
    const reply = deferred<Awaited<ReturnType<typeof getNegotiatedReactions>>>();
    vi.mocked(getNegotiatedReactions).mockReturnValueOnce(reply.promise);
    const pending = refreshReactionSummary(message.channel_id, message.id);
    const live = { ...added, count: 4 };
    useChatStore.getState().updateMessage(message.channel_id, message.id, { reactions: [live] });
    reply.resolve({ reactions: [added], nextCursor: null });
    await pending;
    expect(read()).toEqual([live]);
  });

  it('coalesces missing summaries during a read into one follow-up and skips the stale snapshot', async () => {
    const first = deferred<Awaited<ReturnType<typeof getNegotiatedReactions>>>();
    const second = deferred<Awaited<ReturnType<typeof getNegotiatedReactions>>>();
    vi.mocked(getNegotiatedReactions)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const refresh = () => refreshReactionSummary(message.channel_id, message.id);
    const pending = refresh();
    expect(refresh()).toBe(pending);
    expect(refresh()).toBe(pending);
    expect(getNegotiatedReactions).toHaveBeenCalledTimes(1);
    first.resolve({ reactions: [], nextCursor: null });
    await first.promise;
    expect(read()).toEqual([initial]);
    expect(getNegotiatedReactions).toHaveBeenCalledTimes(2);
    second.resolve({ reactions: [added], nextCursor: null });
    await pending;
    expect(read()).toEqual([added]);
    expect(getNegotiatedReactions).toHaveBeenCalledTimes(2);
  });

  it('discards a queued follow-up when the message disappears', async () => {
    const reply = deferred<Awaited<ReturnType<typeof getNegotiatedReactions>>>();
    vi.mocked(getNegotiatedReactions).mockReturnValueOnce(reply.promise);
    const pending = refreshReactionSummary(message.channel_id, message.id);
    expect(refreshReactionSummary(message.channel_id, message.id)).toBe(pending);
    useChatStore.getState().clearMessages(message.channel_id);
    reply.resolve({ reactions: [added], nextCursor: null });
    await pending;
    expect(read()).toBeUndefined();
    expect(getNegotiatedReactions).toHaveBeenCalledTimes(1);
  });

  it('does not reconcile a terminal refusal or change any chips', async () => {
    vi.mocked(toggleReaction).mockRejectedValueOnce(
      Object.assign(new Error('full'), { status: 409 })
    );
    await expect(press()).rejects.toThrow('full');
    expect(read()).toEqual([initial]);
    expect(getNegotiatedReactions).not.toHaveBeenCalled();
  });
});

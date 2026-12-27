import { vi, describe, it, expect, beforeEach } from 'vitest';
import {
  getNegotiatedReactions,
  getReactionUsers,
  getReactions,
  ReactionRequestError,
  toggleReaction,
} from '@/renderer/services/messaging/reactionService';

// Mock apiClient
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn(),
  safeJson: vi.fn(),
}));

import { apiFetch, safeJson } from '@/renderer/services/system/apiClient';

const mockApiFetch = apiFetch as ReturnType<typeof vi.fn>;
const mockSafeJson = safeJson as ReturnType<typeof vi.fn>;

describe('reactionService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('toggleReaction', () => {
    it('sends PUT with emoji in body', async () => {
      mockApiFetch.mockResolvedValue({ ok: true });
      mockSafeJson.mockResolvedValue({
        action: 'added',
        reaction: { emoji: '👍', count: 1, users: [], me: true },
      });

      await toggleReaction('msg-1', '👍');

      expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/messages/msg-1/reactions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji: '👍' }),
      });
    });

    it('returns parsed response on success', async () => {
      const expected = {
        action: 'added',
        reaction: { emoji: '❤️', count: 1, users: [], me: true },
      };
      mockApiFetch.mockResolvedValue({ ok: true });
      mockSafeJson.mockResolvedValue(expected);

      const result = await toggleReaction('msg-1', '❤️');
      expect(result).toEqual(expected);
    });

    it('throws on error response', async () => {
      mockApiFetch.mockResolvedValue({ ok: false });
      mockSafeJson.mockResolvedValue({ error: 'Invalid emoji' });

      await expect(toggleReaction('msg-1', 'bad')).rejects.toThrow('Invalid emoji');
    });

    it('preserves the collection-limit refusal for an existing reaction chip', async () => {
      mockApiFetch.mockResolvedValue({ ok: false, status: 409, headers: new Headers() });
      mockSafeJson.mockResolvedValue({
        error: 'Too many reaction symbols',
        code: 'collection_limit',
        collection: 'message_reactions',
        limit: 20,
      });

      await expect(toggleReaction('msg-1', 'new-symbol')).rejects.toMatchObject({
        name: 'ReactionRequestError',
        status: 409,
        code: 'collection_limit',
        collection: 'message_reactions',
        limit: 20,
      } satisfies Partial<ReactionRequestError>);
    });
  });

  describe('getReactions', () => {
    it('sends GET to correct URL', async () => {
      mockApiFetch.mockResolvedValue({ ok: true });
      mockSafeJson.mockResolvedValue({ reactions: [] });

      await getReactions('msg-1');

      expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/messages/msg-1/reactions');
    });

    it('returns parsed reactions array', async () => {
      const reactions = [{ emoji: '👍', count: 1, users: [], me: true }];
      mockApiFetch.mockResolvedValue({ ok: true });
      mockSafeJson.mockResolvedValue({ reactions });

      const result = await getReactions('msg-1');
      expect(result).toEqual(reactions);
    });

    it('throws on error response', async () => {
      mockApiFetch.mockResolvedValue({ ok: false });

      await expect(getReactions('msg-1')).rejects.toThrow('Failed to fetch reactions');
    });
  });

  describe('getNegotiatedReactions', () => {
    it('requests the negotiated summary page and preserves its opaque continuation', async () => {
      const signal = new AbortController().signal;
      const reactions = [{ emoji: '👍', count: 37, me: true }];
      mockApiFetch.mockResolvedValue({ ok: true });
      mockSafeJson.mockResolvedValue({ reactions, next_cursor: 'opaque-next' });

      const result = await getNegotiatedReactions('msg-1', { cursor: 'opaque-start', signal });

      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/messages/msg-1/reactions',
        { signal },
        { query: { page: 'v1', cursor: 'opaque-start' } }
      );
      expect(result).toEqual({ reactions, nextCursor: 'opaque-next' });
    });

    it('preserves typed refusal data for a negotiated summary page', async () => {
      mockApiFetch.mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '12' }),
      });
      mockSafeJson.mockResolvedValue({ error: 'wait', code: 'rate_limited' });

      await expect(getNegotiatedReactions('msg-1', {})).rejects.toMatchObject({
        name: 'ReactionRequestError',
        status: 429,
        code: 'rate_limited',
        retryAfter: '12',
      } satisfies Partial<ReactionRequestError>);
    });

    it.each([
      [{ reactions: [] }, 'missing its continuation'],
      [{ reactions: [], next_cursor: '  ' }, 'invalid continuation'],
      [{ reactions: [], next_cursor: ' padded ' }, 'invalid continuation'],
      [
        { reactions: [{ emoji: '👍', count: '1', me: true }], next_cursor: null },
        'invalid envelope',
      ],
    ])('rejects malformed negotiated page %o', async (payload, message) => {
      mockApiFetch.mockResolvedValue({ ok: true });
      mockSafeJson.mockResolvedValue(payload);

      await expect(getNegotiatedReactions('msg-1', {})).rejects.toThrow(message);
    });
  });

  describe('getReactionUsers', () => {
    it('requests people only after an emoji is selected and URL-encodes it', async () => {
      const users = [{ user_id: 'user-1', username: 'Sam' }];
      mockApiFetch.mockResolvedValue({ ok: true });
      mockSafeJson.mockResolvedValue({ users, next_cursor: null });

      const result = await getReactionUsers('msg-1', '❤️', { cursor: 'opaque-next' });

      expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/messages/msg-1/reactions', undefined, {
        query: { page: 'v1', view: 'users', emoji: '❤️', cursor: 'opaque-next' },
      });
      expect(result).toEqual({ users, nextCursor: null });
    });

    it('rejects a failed selected-emoji people page', async () => {
      mockApiFetch.mockResolvedValue({ ok: false, status: 404, headers: new Headers() });
      mockSafeJson.mockResolvedValue({ error: 'not_found' });

      await expect(getReactionUsers('msg-1', '👍', {})).rejects.toThrow('not_found');
    });

    it('requires an explicit terminal null and validated people', async () => {
      mockApiFetch.mockResolvedValue({ ok: true });
      mockSafeJson.mockResolvedValue({ users: [{ user_id: 'user-1' }], next_cursor: null });

      await expect(getReactionUsers('msg-1', '👍', {})).rejects.toThrow('invalid envelope');
    });
  });
});

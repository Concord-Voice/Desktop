import type { ReactionSummary } from '../../types/chat';
import { useChatStore } from '../../stores/chat/chatStore';
import { apiRequestContextIsCurrent, captureApiRequestContext } from '../system/requestContext';
import { getNegotiatedReactions, toggleReaction } from './reactionService';

function findMessage(channelId: string, messageId: string) {
  return useChatStore
    .getState()
    .messagesByChannel.get(channelId)
    ?.find((row) => row.id === messageId);
}

function updatedReactionRows(
  rows: ReactionSummary[],
  emoji: string,
  latest: ReactionSummary | undefined,
  summary: ReactionSummary | undefined
): ReactionSummary[] {
  if (!summary) return rows.filter((row) => row.emoji !== emoji);
  if (latest) return rows.map((row) => (row.emoji === emoji ? summary : row));
  return [...rows, summary];
}

// One request per symbol per message across the chip row and picker. An ambiguous PUT
// must never be repeated automatically: the operation would toggle it back.
const pending = new Map<string, Promise<void>>();
const refreshing = new Map<string, { request: Promise<void>; again: boolean }>();

// A peer event replaces the count but only copies the viewer's selection.
// Track that source through consecutive peer events, without retaining a chain
// of old rows. A self event or toggle supplies a new selection of its own.
const inherited = new WeakMap<ReactionSummary, ReactionSummary | undefined>();
function selectionSource(row?: ReactionSummary) {
  return row && inherited.has(row) ? inherited.get(row) : row;
}

export function inheritReactionSelection(row: ReactionSummary, prior?: ReactionSummary) {
  if (refreshing.size) inherited.set(row, selectionSource(prior));
}

// Realtime updates replace only the affected row. Overlay those edits and
// removals without discarding the entire refresh when a different emoji changes.
function mergeReactionPage(
  page: ReactionSummary[],
  before: ReactionSummary[] = [],
  current: ReactionSummary[] = []
): ReactionSummary[] {
  if (current === before) return page;
  const prior = new Map(before.map((row) => [row.emoji, row]));
  const merged = new Map(page.map((row) => [row.emoji, row]));
  for (const row of current) {
    const previous = prior.get(row.emoji);
    if (previous !== row) {
      const fresh = merged.get(row.emoji);
      merged.set(
        row.emoji,
        fresh && selectionSource(previous) === selectionSource(row) ? { ...row, me: fresh.me } : row
      );
    }
    prior.delete(row.emoji);
  }
  for (const removed of prior.keys()) merged.delete(removed);
  return [...merged.values()];
}

export function refreshReactionSummary(channelId: string, messageId: string): Promise<void> {
  const context = captureApiRequestContext();
  const key = JSON.stringify([context.authLifecycle.authGeneration, channelId, messageId]);
  const active = refreshing.get(key);
  if (active) {
    active.again = true;
    return active.request;
  }
  let before = findMessage(channelId, messageId);
  if (!before) return Promise.resolve();
  const entry = { request: read(), again: false };
  refreshing.set(key, entry);
  return entry.request;

  async function read(): Promise<void> {
    try {
      while (before) {
        const page = await getNegotiatedReactions(messageId);
        const current = findMessage(channelId, messageId);
        if (!current || !apiRequestContextIsCurrent(context)) return;
        // Coalesce all missing aggregates since dispatch into one fresh read.
        if (entry.again) {
          entry.again = false;
          before = current;
          continue;
        }
        useChatStore.getState().updateMessage(channelId, messageId, {
          reactions: mergeReactionPage(page.reactions, before.reactions, current.reactions),
          reactions_next_cursor: page.nextCursor,
        });
        return;
      }
    } finally {
      refreshing.delete(key);
    }
  }
}

export function toggleMessageReaction(
  channelId: string | undefined,
  messageId: string,
  emoji: string,
  negotiated: boolean
): Promise<void> {
  if (!negotiated) return toggleReaction(messageId, emoji).then(() => undefined);
  const context = captureApiRequestContext();
  const key = JSON.stringify([context.authLifecycle.authGeneration, channelId, messageId, emoji]);
  const active = pending.get(key);
  if (active) return active;
  const original = channelId ? findMessage(channelId, messageId) : undefined;
  const request = toggleReaction(messageId, emoji, { reactionSummary: true })
    .then(
      async (result) => {
        if (!channelId || !original || !apiRequestContextIsCurrent(context)) return;
        const current = findMessage(channelId, messageId);
        if (!current) return;
        // Absolute event counts win over an older HTTP response. A different
        // symbol changing on the same message need not invalidate this one.
        const prior = original.reactions?.find((row) => row.emoji === emoji);
        const latest = current.reactions?.find((row) => row.emoji === emoji);
        if (prior !== latest) {
          if (Boolean(latest?.me) !== (result.action === 'added')) {
            await refreshReactionSummary(channelId, messageId);
          }
          return;
        }
        const summary = result.reaction;
        if ((!summary && result.action !== 'removed') || (summary && summary.emoji !== emoji)) {
          await refreshReactionSummary(channelId, messageId);
          return;
        }
        const rows = current.reactions ?? [];
        const reactions = updatedReactionRows(rows, emoji, latest, summary);
        useChatStore.getState().updateMessage(channelId, messageId, { reactions });
      },
      async (error: unknown) => {
        const refused =
          error instanceof Error &&
          'status' in error &&
          typeof error.status === 'number' &&
          error.status >= 400 &&
          error.status < 500;
        if (channelId && original && !refused && apiRequestContextIsCurrent(context)) {
          await refreshReactionSummary(channelId, messageId).catch(() => undefined);
        }
        throw error;
      }
    )
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

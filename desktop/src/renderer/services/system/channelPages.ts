import type { ChannelGroup } from '../../types/chat';
import { apiPath } from './apiPath';
import { collectPages, readCollectionPage, type CollectionPageRequest } from './collectionPages';
import { MAX_PAGE_ROWS, isInvalidCollectionPageError } from './collectionPageContract';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isChannelGroup(value: unknown): value is ChannelGroup {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.server_id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.position === 'number' &&
    typeof value.created_at === 'string' &&
    typeof value.updated_at === 'string'
  );
}

function metadataString(metadata: Record<string, unknown>, field: string): string | null {
  const value = metadata[field];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function metadataCursor(
  metadata: Record<string, unknown>,
  field: string
): string | null | undefined {
  const value = metadata[field];
  return value === null || (typeof value === 'string' && value.length > 0 && value.trim() === value)
    ? value
    : undefined;
}

function metadataGroups(metadata: Record<string, unknown>): ChannelGroup[] | null {
  const groups = metadata.channel_groups;
  return Array.isArray(groups) && groups.length <= MAX_PAGE_ROWS && groups.every(isChannelGroup)
    ? groups
    : null;
}

export async function readChannelPages<T extends { id: string }>(
  request: CollectionPageRequest<T>,
  serverId: string,
  continuation: AbortSignal
): Promise<{ rows: T[]; groups: ChannelGroup[]; revision: string }> {
  const channelBudget = { pages: 0 };
  const groupBudget = { pages: 0 };
  const { context } = request;

  for (let attempt = 0; ; attempt++) {
    // The first request has no cursor. Only a continuation can restart the traversal.
    const page = await readCollectionPage(request);
    const firstGroups = metadataGroups(page.metadata);
    const groupCursor = metadataCursor(page.metadata, 'channel_groups_next_cursor');
    const revision = metadataString(page.metadata, 'channel_groups_order_revision');
    if (firstGroups === null || groupCursor === undefined || revision === null) {
      throw new Error('Failed to load channel groups');
    }
    try {
      const rows = await collectPages({ ...request, signal: continuation }, page, channelBudget);
      const groups = await collectPages<ChannelGroup>(
        {
          path: apiPath`/api/v1/servers/${serverId}/channel-groups`,
          field: 'channel_groups',
          context,
          signal: continuation,
          validateItem: isChannelGroup,
        },
        { items: firstGroups, nextCursor: groupCursor },
        groupBudget,
        (metadata) => {
          if (metadata.order_revision !== revision) {
            throw new Error('Channel group order changed while loading');
          }
        }
      );
      return { rows, groups, revision };
    } catch (error) {
      if (continuation.aborted || attempt > 0 || !isInvalidCollectionPageError(error)) throw error;
    }
  }
}

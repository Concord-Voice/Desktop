import type { ServiceId, ServiceKind } from '../../../shared/connectionIdentity';
import { entityCompositeKey, type PresentationDmEntry } from '../../../shared/presentationIndex';
import type { DMConversation } from '../../stores/chat/dmStore';

export interface LocalConversationRow {
  readonly kind: 'local';
  readonly key: string;
  readonly serviceId: ServiceId | null;
  readonly lastActivityMs: number;
  readonly displayName: string;
  readonly conversation: DMConversation;
}

export interface ForeignConversationRow {
  readonly kind: 'foreign';
  readonly key: string;
  readonly serviceId: ServiceId;
  readonly serviceKind: ServiceKind;
  readonly serviceLabel: string;
  readonly lastActivityMs: number;
  readonly displayName: string;
  readonly entry: PresentationDmEntry;
}

export type UnifiedConversationRow = LocalConversationRow | ForeignConversationRow;

function localDisplayName(conv: DMConversation, currentUserId: string): string {
  if (conv.isGroup) {
    return conv.name || conv.participants.map((p) => p.displayName || p.username).join(', ');
  }
  const other = conv.participants.find((p) => p.userId !== currentUserId);
  return other?.displayName || other?.username || 'Unknown';
}

function localLastActivityMs(conv: DMConversation): number {
  const raw = conv.lastMessage?.createdAt ?? conv.createdAt;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export interface MergeConversationsInput {
  readonly localConversations: readonly DMConversation[];
  readonly foreignDms: readonly PresentationDmEntry[];
  readonly localServiceId: ServiceId | null;
  readonly currentUserId: string;
  readonly searchQuery: string;
}

/**
 * Merge local and foreign service-owned DMs into a single deterministically sorted
 * list keyed by injective composite keys `(serviceId, localId)`.
 */
export function mergeAndSortConversations(
  input: MergeConversationsInput
): UnifiedConversationRow[] {
  const query = input.searchQuery.trim().toLowerCase();
  const rows: UnifiedConversationRow[] = [];

  for (const conv of input.localConversations) {
    if (conv.isPersonal) continue;
    const displayName = localDisplayName(conv, input.currentUserId);
    if (query.length > 0 && !displayName.toLowerCase().includes(query)) continue;
    rows.push({
      kind: 'local',
      key: input.localServiceId ? entityCompositeKey(input.localServiceId, conv.id) : conv.id,
      serviceId: input.localServiceId,
      lastActivityMs: localLastActivityMs(conv),
      displayName,
      conversation: conv,
    });
  }

  for (const entry of input.foreignDms) {
    if (input.localServiceId !== null && entry.serviceId === input.localServiceId) continue;
    if (query.length > 0 && !entry.name.toLowerCase().includes(query)) continue;
    rows.push({
      kind: 'foreign',
      key: entityCompositeKey(entry.serviceId, entry.id),
      serviceId: entry.serviceId,
      serviceKind: entry.kind,
      serviceLabel: entry.serviceLabel,
      lastActivityMs: entry.lastActivityMs,
      displayName: entry.name,
      entry,
    });
  }

  rows.sort((a, b) => {
    if (a.lastActivityMs !== b.lastActivityMs) return b.lastActivityMs - a.lastActivityMs;
    const nameCmp = compareText(a.displayName.toLowerCase(), b.displayName.toLowerCase());
    if (nameCmp !== 0) return nameCmp;
    return compareText(a.key, b.key);
  });

  return rows;
}

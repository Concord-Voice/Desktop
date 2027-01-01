// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ServiceId } from '../../../src/shared/connectionIdentity';
import type { PresentationDmEntry } from '../../../src/shared/presentationIndex';
import type { DMConversation } from '../../../src/renderer/stores/chat/dmStore';
import { mergeAndSortConversations } from '../../../src/renderer/components/DirectMessages/unifiedConversations';

const SAAS = 'saas' as ServiceId;
const HOST_A = 'selfhost-aaaaaaaaaaaaaaaa' as ServiceId;
const HOST_B = 'selfhost-bbbbbbbbbbbbbbbb' as ServiceId;

function makeLocal(id: string, name: string, createdAt: string): DMConversation {
  return {
    id,
    name,
    isGroup: true,
    isPersonal: false,
    participants: [],
    unreadCount: 0,
    createdAt,
    lastMessage: null,
  } as unknown as DMConversation;
}

function makeForeign(
  serviceId: ServiceId,
  serviceLabel: string,
  id: string,
  name: string,
  lastActivityMs: number
): PresentationDmEntry {
  return {
    serviceId,
    kind: 'selfhost',
    serviceLabel,
    id,
    name,
    unreadCount: 1,
    hasMention: false,
    muted: false,
    lastActivityMs,
    isGroup: false,
    state: 'online',
  };
}

describe('mergeAndSortConversations', () => {
  it('merges 3 services with identical IDs and names using composite keys sorted by activity', () => {
    const rows = mergeAndSortConversations({
      localConversations: [makeLocal('same', 'Alex', '2027-01-01T00:00:01.000Z')],
      foreignDms: [
        makeForeign(HOST_A, 'Guild A', 'same', 'Alex', Date.parse('2027-01-01T00:00:03.000Z')),
        makeForeign(HOST_B, 'Guild B', 'same', 'Alex', Date.parse('2027-01-01T00:00:02.000Z')),
      ],
      localServiceId: SAAS,
      currentUserId: 'me',
      searchQuery: '',
    });

    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.key)).size).toBe(3);
    expect(rows.map((r) => r.serviceId)).toEqual([HOST_A, HOST_B, SAAS]);
  });

  it('filters across local and foreign rows and skips local duplicates', () => {
    const rows = mergeAndSortConversations({
      localConversations: [makeLocal('1', 'Design', '2027-01-01T00:00:01.000Z')],
      foreignDms: [
        makeForeign(SAAS, 'Concord Voice', '1', 'Design', 9999),
        makeForeign(HOST_A, 'Guild A', '2', 'Design Ops', 5000),
      ],
      localServiceId: SAAS,
      currentUserId: 'me',
      searchQuery: 'design',
    });

    expect(rows.map((r) => `${r.kind}:${r.serviceId}:${r.displayName}`)).toEqual([
      `local:${SAAS}:Design`,
      `foreign:${HOST_A}:Design Ops`,
    ]);
  });
});

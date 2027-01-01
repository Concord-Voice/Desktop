// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionId, Generation, ServiceId } from '../../../src/shared/connectionIdentity';
import {
  getPresentationSnapshot,
  handlePresentationGeneration,
  presentationEntryCount,
  publishPresentation,
  resetPresentationIndexForTesting,
} from '../../../src/main/presentationIndex';

const SAAS = 'saas' as ServiceId;
const HOST_A = 'selfhost-aaaaaaaaaaaaaaaa' as ServiceId;
const HOST_B = 'selfhost-bbbbbbbbbbbbbbbb' as ServiceId;
const CONN_SAAS = 'aaaaaaaaaaaaaaaaaaaaaa' as ConnectionId;
const CONN_A = 'bbbbbbbbbbbbbbbbbbbbbb' as ConnectionId;
const CONN_B = 'cccccccccccccccccccccc' as ConnectionId;
const GEN_1 = 1 as Generation;
const GEN_2 = 2 as Generation;

describe('main/presentationIndex', () => {
  beforeEach(() => {
    resetPresentationIndexForTesting();
  });

  it('keeps identical community and DM IDs/names isolated across 3 services', () => {
    publishPresentation(
      {
        connectionId: CONN_SAAS,
        generation: GEN_1,
        serviceId: SAAS,
        kind: 'saas',
        label: 'Concord Voice',
      },
      {
        v: 1,
        state: 'online',
        communities: [
          { id: 'same', name: 'General', unreadCount: 1, hasMention: false, muted: false },
        ],
        dms: [
          {
            id: 'dm-same',
            name: 'Alex',
            unreadCount: 0,
            hasMention: false,
            muted: false,
            lastActivityMs: 100,
            isGroup: false,
          },
        ],
      }
    );
    publishPresentation(
      {
        connectionId: CONN_A,
        generation: GEN_1,
        serviceId: HOST_A,
        kind: 'selfhost',
        label: 'Guild A',
      },
      {
        v: 1,
        state: 'online',
        communities: [
          { id: 'same', name: 'General', unreadCount: 0, hasMention: false, muted: false },
        ],
        dms: [
          {
            id: 'dm-same',
            name: 'Alex',
            unreadCount: 3,
            hasMention: false,
            muted: false,
            lastActivityMs: 300,
            isGroup: false,
          },
        ],
      }
    );
    publishPresentation(
      {
        connectionId: CONN_B,
        generation: GEN_1,
        serviceId: HOST_B,
        kind: 'selfhost',
        label: 'Guild B',
      },
      {
        v: 1,
        state: 'offline',
        communities: [
          { id: 'same', name: 'General', unreadCount: 2, hasMention: true, muted: false },
        ],
        dms: [
          {
            id: 'dm-same',
            name: 'Alex',
            unreadCount: 1,
            hasMention: false,
            muted: true,
            lastActivityMs: 200,
            isGroup: false,
          },
        ],
      }
    );

    const snap = getPresentationSnapshot(SAAS);
    expect(snap.services).toHaveLength(3);
    expect(snap.services.map((s) => s.serviceId)).toEqual([SAAS, HOST_A, HOST_B]);
    expect(snap.services[0].isForeground).toBe(true);
    expect(snap.services[2].state).toBe('offline');
    expect(snap.communities).toHaveLength(3);
    expect(snap.dms.map((d) => d.serviceId)).toEqual([HOST_A, HOST_B, SAAS]);
  });

  it('retains entries on credential refresh/document advance and drops on renderer-gone/disposed', () => {
    publishPresentation(
      {
        connectionId: CONN_A,
        generation: GEN_1,
        serviceId: HOST_A,
        kind: 'selfhost',
        label: 'Guild A',
      },
      { v: 1, state: 'online', communities: [], dms: [] }
    );
    expect(handlePresentationGeneration(CONN_A, GEN_2, 'credential-end')).toBe(false);
    expect(presentationEntryCount()).toBe(1);
    expect(handlePresentationGeneration(CONN_A, GEN_2, 'renderer-gone')).toBe(true);
    expect(presentationEntryCount()).toBe(0);
  });
});

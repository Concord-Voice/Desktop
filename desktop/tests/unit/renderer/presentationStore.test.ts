// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ServiceId } from '../../../src/shared/connectionIdentity';
import type { PresentationSnapshot } from '../../../src/shared/presentationIndex';
import {
  selectAnyForeignUnreadDMs,
  selectForeignCommunities,
  selectForeignDMs,
  selectOfflineServices,
} from '../../../src/renderer/stores/ui/presentationStore';

const SAAS = 'saas' as ServiceId;
const HOST_A = 'selfhost-aaaaaaaaaaaaaaaa' as ServiceId;

const snapshot: PresentationSnapshot = {
  v: 1,
  services: [
    { serviceId: SAAS, kind: 'saas', label: 'Concord Voice', state: 'online', isForeground: true },
    {
      serviceId: HOST_A,
      kind: 'selfhost',
      label: 'Guild A',
      state: 'offline',
      isForeground: false,
    },
  ],
  communities: [
    {
      serviceId: SAAS,
      kind: 'saas',
      serviceLabel: 'Concord Voice',
      id: 'c1',
      name: 'Local',
      unreadCount: 0,
      hasMention: false,
      muted: false,
      state: 'online',
    },
    {
      serviceId: HOST_A,
      kind: 'selfhost',
      serviceLabel: 'Guild A',
      id: 'c1',
      name: 'Remote',
      unreadCount: 2,
      hasMention: true,
      muted: false,
      state: 'offline',
    },
  ],
  dms: [
    {
      serviceId: HOST_A,
      kind: 'selfhost',
      serviceLabel: 'Guild A',
      id: 'd1',
      name: 'Alice',
      unreadCount: 1,
      hasMention: false,
      muted: false,
      lastActivityMs: 100,
      isGroup: false,
      state: 'offline',
    },
    {
      serviceId: HOST_A,
      kind: 'selfhost',
      serviceLabel: 'Guild A',
      id: 'd2',
      name: 'Muted',
      unreadCount: 5,
      hasMention: false,
      muted: true,
      lastActivityMs: 50,
      isGroup: false,
      state: 'offline',
    },
  ],
};

describe('presentationStore selectors', () => {
  it('selects only foreign communities, foreign DMs, offline services, and unmuted foreign unread', () => {
    expect(selectForeignCommunities(snapshot, SAAS).map((c) => c.name)).toEqual(['Remote']);
    expect(selectForeignDMs(snapshot, SAAS).map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(selectOfflineServices(snapshot).map((s) => s.serviceId)).toEqual([HOST_A]);
    expect(selectAnyForeignUnreadDMs(snapshot, SAAS)).toBe(true);
    expect(selectAnyForeignUnreadDMs({ ...snapshot, dms: [snapshot.dms[1]] }, SAAS)).toBe(false);
  });
});

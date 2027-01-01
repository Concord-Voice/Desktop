import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type { ServiceId } from '../../../shared/connectionIdentity';
import type {
  PresentationActionEvent,
  PresentationCommunityEntry,
  PresentationDmEntry,
  PresentationServiceSummary,
  PresentationSnapshot,
} from '../../../shared/presentationIndex';
import { wrapStore } from '../../utils/runtime/createStore';

export const EMPTY_PRESENTATION_SNAPSHOT: PresentationSnapshot = Object.freeze({
  v: 1,
  services: [],
  communities: [],
  dms: [],
});

interface PresentationState {
  snapshot: PresentationSnapshot;
  pendingAction: PresentationActionEvent | null;
  setSnapshot: (snapshot: PresentationSnapshot) => void;
  setPendingAction: (action: PresentationActionEvent | null) => void;
  clearPendingAction: () => void;
  reset: () => void;
}

export const usePresentationStore = wrapStore(
  create<PresentationState>()(
    devtools(
      (set) => ({
        snapshot: EMPTY_PRESENTATION_SNAPSHOT,
        pendingAction: null,
        setSnapshot: (snapshot) => set({ snapshot }),
        setPendingAction: (pendingAction) => set({ pendingAction }),
        clearPendingAction: () => set({ pendingAction: null }),
        reset: () => set({ snapshot: EMPTY_PRESENTATION_SNAPSHOT, pendingAction: null }),
      }),
      { name: 'PresentationStore' }
    )
  )
);

/** Communities owned by services other than `localServiceId`. */
export function selectForeignCommunities(
  snapshot: PresentationSnapshot,
  localServiceId: ServiceId | null
): PresentationCommunityEntry[] {
  if (localServiceId === null) return [];
  return snapshot.communities.filter((entry) => entry.serviceId !== localServiceId);
}

/** DMs owned by services other than `localServiceId`. */
export function selectForeignDMs(
  snapshot: PresentationSnapshot,
  localServiceId: ServiceId | null
): PresentationDmEntry[] {
  if (localServiceId === null) return [];
  return snapshot.dms.filter((entry) => entry.serviceId !== localServiceId);
}

/** Services currently reporting offline in the shared presentation index. */
export function selectOfflineServices(
  snapshot: PresentationSnapshot
): PresentationServiceSummary[] {
  return snapshot.services.filter((service) => service.state === 'offline');
}

/** True when any unmuted DM owned by another service has unread messages. */
export function selectAnyForeignUnreadDMs(
  snapshot: PresentationSnapshot,
  localServiceId: ServiceId | null
): boolean {
  if (localServiceId === null) return false;
  return snapshot.dms.some(
    (entry) => entry.serviceId !== localServiceId && entry.unreadCount > 0 && !entry.muted
  );
}

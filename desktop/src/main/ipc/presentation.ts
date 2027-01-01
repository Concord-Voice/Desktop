// IPC handlers for the unified owner-tagged presentation index (Desktop#89, contract v55–v58).
//
//   presentation:publish        connection-bound  -> boolean (rate-limited, exact-key validated)
//   presentation:clear          connection-bound  -> boolean (zero-arg sign-out cleanup for sender)
//   presentation:getSnapshot    connection-bound  -> PresentationSnapshot
//   presentation:activateTarget app-global-mutate -> boolean (foreground-only, switches + navigates)
//   presentation:routeAction    app-global-mutate -> boolean (foreground-only, modal action handoff)
//   presentation:notify         connection-bound  -> boolean (native OS notification; click-only focus/activate, optional community channelId)
//
// Pushes:
//   presentation:updated  -> PresentationSnapshot (broadcast to live primaries)
//   presentation:navigate -> PresentationNavigateEvent (to the owning connection only, generation-fenced; optional channelId from presentation:notify)
//   presentation:action   -> PresentationActionEvent (to the owning connection only, generation-fenced)

import { Notification, type IpcMainInvokeEvent } from 'electron';
import type {
  ConnectionId,
  ConnectionRef,
  Generation,
  GenerationReason,
} from '../../shared/connectionIdentity';
import {
  MAX_NOTIFICATION_TITLE_LENGTH,
  PRESENTATION_ACTION,
  PRESENTATION_ACTIVATE_TARGET,
  PRESENTATION_CLEAR,
  PRESENTATION_GET_SNAPSHOT,
  PRESENTATION_NAVIGATE,
  PRESENTATION_NOTIFY,
  PRESENTATION_PUBLISH,
  PRESENTATION_ROUTE_ACTION,
  PRESENTATION_UPDATED,
  sanitizePresentationText,
  validatePresentationActivateTarget,
  validatePresentationNotify,
  validatePresentationPublish,
  validatePresentationRouteAction,
  type PresentationActionEvent,
  type PresentationNavigateEvent,
  type PresentationNotifyTarget,
  type PresentationSnapshot,
} from '../../shared/presentationIndex';
import { bindOwner, isOwnerCurrent } from '../connectionCapability';
import {
  foreground,
  liveConnections,
  onForegroundChanged,
  onGenerationAdvanced,
  refOf,
  type ServiceRecord,
} from '../connectionRegistry';
import {
  clearPresentation,
  getPresentationSnapshot,
  handlePresentationGeneration,
  presentationEntryCount,
  publishPresentation,
  resetPresentationIndexForTesting,
} from '../presentationIndex';
import { CHANNEL_CLASSES } from './channelClassification';
import type { ConnectionSender } from './connectionSender';
import { registerIpc } from './registry';
import { createTokenBucket } from './trayStatus';

const PUBLISH_RATE_PER_SEC = 20;
const NOTIFY_RATE_PER_SEC = 10;
const MAX_ACTIVE_NOTIFICATIONS_PER_CONNECTION = 20;

export interface PresentationIpcDeps {
  activateConnection(serviceId: ServiceRecord['serviceId']): boolean;
  focusShellWindow(): void;
  readServiceLabel(service: ServiceRecord): string;
  sendToConnection(ref: ConnectionRef, channel: string, payload: unknown): boolean;
  broadcast(channel: string, payload: unknown): void;
}

const publishBuckets = new Map<ConnectionId, () => boolean>();
const notifyBuckets = new Map<ConnectionId, () => boolean>();
const activeNotificationsByConnection = new Map<ConnectionId, Set<Notification>>();
let unsubscribers: Array<() => void> = [];
let emitUpdatedFn: (() => void) | null = null;

function trackNotification(connectionId: ConnectionId, notification: Notification): void {
  let set = activeNotificationsByConnection.get(connectionId);
  if (!set) {
    set = new Set<Notification>();
    activeNotificationsByConnection.set(connectionId, set);
  }
  while (set.size >= MAX_ACTIVE_NOTIFICATIONS_PER_CONNECTION) {
    const oldest = set.values().next().value;
    if (!oldest) break;
    set.delete(oldest);
    try {
      oldest.close?.();
    } catch {
      /* best-effort eviction */
    }
  }
  set.add(notification);
}

function untrackNotification(connectionId: ConnectionId, notification: Notification): void {
  const set = activeNotificationsByConnection.get(connectionId);
  if (!set) return;
  set.delete(notification);
  if (set.size === 0) activeNotificationsByConnection.delete(connectionId);
}

function clearNotificationsFor(connectionId: ConnectionId): void {
  const set = activeNotificationsByConnection.get(connectionId);
  if (!set) return;
  for (const notification of set) {
    try {
      notification.close?.();
    } catch {
      /* best-effort cleanup */
    }
  }
  activeNotificationsByConnection.delete(connectionId);
}

function getBucket(
  buckets: Map<ConnectionId, () => boolean>,
  connectionId: ConnectionId,
  ratePerSec: number
): () => boolean {
  let allow = buckets.get(connectionId);
  if (!allow) {
    allow = createTokenBucket(ratePerSec, () => Date.now());
    buckets.set(connectionId, allow);
  }
  return allow;
}

function currentSnapshot(): PresentationSnapshot {
  return getPresentationSnapshot(foreground()?.serviceId ?? null);
}

function formatNotificationTitle(title: string, service: ServiceRecord, label: string): string {
  if (service.kind !== 'selfhost') return title;
  const cleanLabel = sanitizePresentationText(label, 40);
  if (cleanLabel.length === 0) return title;
  const prefix = `[${cleanLabel}] `;
  if (title.startsWith(prefix)) return title;
  return sanitizePresentationText(`${prefix}${title}`, MAX_NOTIFICATION_TITLE_LENGTH);
}

function wireNotificationClick(
  notification: Notification,
  deps: PresentationIpcDeps,
  sender: ConnectionSender,
  target: PresentationNotifyTarget | undefined
): void {
  const owner = bindOwner('notification', sender.ref);
  const cleanup = (): void => {
    untrackNotification(sender.record.connectionId, notification);
  };
  notification.on('close', cleanup);
  notification.on('failed', cleanup);
  notification.on('click', () => {
    const active = activeNotificationsByConnection.get(sender.record.connectionId);
    if (!active?.has(notification)) return;
    cleanup();
    if (!isOwnerCurrent(owner)) return;
    deps.focusShellWindow();
    if (!deps.activateConnection(sender.service.serviceId)) return;
    if (target) {
      const payload: PresentationNavigateEvent = {
        serviceId: sender.service.serviceId,
        kind: target.kind,
        entityId: target.entityId,
        ...(target.channelId !== undefined ? { channelId: target.channelId } : {}),
      };
      deps.sendToConnection(owner.ref, PRESENTATION_NAVIGATE, payload);
    }
  });
}

function clearActiveNotifications(): void {
  for (const set of activeNotificationsByConnection.values()) {
    for (const notification of set) {
      try {
        notification.close?.();
      } catch {
        /* best-effort cleanup */
      }
    }
  }
  activeNotificationsByConnection.clear();
}

function clearSubscriptions(): void {
  for (const unsubscribe of unsubscribers) unsubscribe();
  unsubscribers = [];
  emitUpdatedFn = null;
}

/**
 * Close active OS notifications for a connection, remove its presentation entry,
 * and broadcast an updated snapshot only if an entry was actually removed.
 * Safe and idempotent to call across overlapping sign-out edges.
 */
export function clearPresentationForConnection(connectionId: ConnectionId): boolean {
  clearNotificationsFor(connectionId);
  const removed = clearPresentation(connectionId);
  if (removed) emitUpdatedFn?.();
  return removed;
}

/** Register the `presentation:*` IPC channels and lifecycle broadcasts. */
export function registerPresentationIpc(deps: PresentationIpcDeps): void {
  clearSubscriptions();
  publishBuckets.clear();
  notifyBuckets.clear();
  clearActiveNotifications();
  resetPresentationIndexForTesting();

  const emitUpdated = (): void => {
    deps.broadcast(PRESENTATION_UPDATED, currentSnapshot());
  };
  emitUpdatedFn = emitUpdated;

  const onGeneration = (
    connectionId: ConnectionId,
    _from: Generation,
    to: Generation,
    reason: GenerationReason
  ): void => {
    const removed = handlePresentationGeneration(connectionId, to, reason);
    if (reason === 'disposed' || reason === 'renderer-gone') {
      publishBuckets.delete(connectionId);
      notifyBuckets.delete(connectionId);
      clearNotificationsFor(connectionId);
    } else if (reason === 'credential-end') {
      clearNotificationsFor(connectionId);
    }
    if (removed) emitUpdated();
  };

  unsubscribers = [
    onForegroundChanged(() => {
      if (presentationEntryCount() > 0) emitUpdated();
    }),
    onGenerationAdvanced(onGeneration),
  ];

  registerIpc(
    PRESENTATION_PUBLISH,
    CHANNEL_CLASSES[PRESENTATION_PUBLISH],
    (sender: ConnectionSender, _event: IpcMainInvokeEvent, raw: unknown): boolean => {
      const allow = getBucket(publishBuckets, sender.record.connectionId, PUBLISH_RATE_PER_SEC);
      if (!allow()) return false;
      if (sender.custody.getCredentialCustodyState?.().credentialOwner === null) {
        return false;
      }
      const payload = validatePresentationPublish(raw);
      if (payload === null) return false;
      publishPresentation(
        {
          connectionId: sender.record.connectionId,
          generation: sender.record.generation,
          serviceId: sender.service.serviceId,
          kind: sender.service.kind,
          label: deps.readServiceLabel(sender.service),
        },
        payload
      );
      emitUpdated();
      return true;
    },
    { refusal: () => false }
  );

  registerIpc(
    PRESENTATION_CLEAR,
    CHANNEL_CLASSES[PRESENTATION_CLEAR],
    (sender: ConnectionSender): boolean => {
      clearPresentationForConnection(sender.record.connectionId);
      return true;
    },
    { refusal: () => false }
  );

  registerIpc(
    PRESENTATION_GET_SNAPSHOT,
    CHANNEL_CLASSES[PRESENTATION_GET_SNAPSHOT],
    (): PresentationSnapshot => currentSnapshot(),
    { refusal: (): PresentationSnapshot => ({ v: 1, services: [], communities: [], dms: [] }) }
  );

  registerIpc(
    PRESENTATION_ACTIVATE_TARGET,
    CHANNEL_CLASSES[PRESENTATION_ACTIVATE_TARGET],
    (_sender: ConnectionSender, _event: IpcMainInvokeEvent, raw: unknown): boolean => {
      const target = validatePresentationActivateTarget(raw);
      if (target === null) return false;
      const live = liveConnections().find(
        (record) => record.serviceId === target.serviceId && record.state !== 'disposed'
      );
      if (!live) return false;
      const activated = deps.activateConnection(target.serviceId);
      if (!activated) return false;
      const event: PresentationNavigateEvent = {
        serviceId: target.serviceId,
        kind: target.kind,
        entityId: target.entityId,
      };
      deps.sendToConnection(refOf(live), PRESENTATION_NAVIGATE, event);
      return true;
    },
    { refusal: () => false }
  );

  registerIpc(
    PRESENTATION_ROUTE_ACTION,
    CHANNEL_CLASSES[PRESENTATION_ROUTE_ACTION],
    (_sender: ConnectionSender, _event: IpcMainInvokeEvent, raw: unknown): boolean => {
      const payload = validatePresentationRouteAction(raw);
      if (payload === null) return false;
      const live = liveConnections().find(
        (record) => record.serviceId === payload.serviceId && record.state !== 'disposed'
      );
      if (!live) return false;
      if (!deps.activateConnection(payload.serviceId)) return false;
      const event: PresentationActionEvent = {
        serviceId: payload.serviceId,
        action: payload.action,
        ...(payload.code !== undefined ? { code: payload.code } : {}),
      };
      deps.sendToConnection(refOf(live), PRESENTATION_ACTION, event);
      return true;
    },
    { refusal: () => false }
  );

  registerIpc(
    PRESENTATION_NOTIFY,
    CHANNEL_CLASSES[PRESENTATION_NOTIFY],
    (sender: ConnectionSender, _event: IpcMainInvokeEvent, raw: unknown): boolean => {
      const allow = getBucket(notifyBuckets, sender.record.connectionId, NOTIFY_RATE_PER_SEC);
      if (!allow()) return false;
      if (typeof Notification.isSupported === 'function' && !Notification.isSupported()) {
        return false;
      }
      const payload = validatePresentationNotify(raw);
      if (payload === null) return false;
      const title = formatNotificationTitle(
        payload.title,
        sender.service,
        deps.readServiceLabel(sender.service)
      );
      const notification = new Notification({
        title,
        body: payload.body,
        silent: true,
      });
      trackNotification(sender.record.connectionId, notification);
      wireNotificationClick(notification, deps, sender, payload.target);
      notification.show();
      return true;
    },
    { refusal: () => false }
  );
}

export function resetPresentationIpcForTesting(): void {
  clearSubscriptions();
  publishBuckets.clear();
  notifyBuckets.clear();
  clearActiveNotifications();
  resetPresentationIndexForTesting();
}

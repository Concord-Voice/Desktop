// Main-process owner-tagged presentation index (Desktop#89).
//
// Pure Node (Electron-free) store holding bounded, display-only navigation metadata
// published by each live connection's renderer. Every entry is stamped with the
// authoritative owning service identity and label derived in main — never from the
// renderer payload.
//
// Shared presentation never grants shared authority: this index drives the unified
// ServerBar and ConversationList and never holds tokens, cookies, media URLs, or
// message bodies.

import type {
  ConnectionId,
  Generation,
  GenerationReason,
  ServiceId,
  ServiceKind,
} from '../shared/connectionIdentity';
import {
  MAX_PRESENTATION_LABEL_LENGTH,
  sanitizePresentationText,
  type PresentationCommunityEntry,
  type PresentationDmEntry,
  type PresentationPublishCommunity,
  type PresentationPublishDm,
  type PresentationPublishPayload,
  type PresentationServiceState,
  type PresentationServiceSummary,
  type PresentationSnapshot,
} from '../shared/presentationIndex';

export interface PresentationOwnerMeta {
  readonly connectionId: ConnectionId;
  readonly generation: Generation;
  readonly serviceId: ServiceId;
  readonly kind: ServiceKind;
  readonly label: string;
}

interface StoredPresentationEntry {
  readonly serviceId: ServiceId;
  readonly kind: ServiceKind;
  readonly label: string;
  readonly generation: Generation;
  readonly state: PresentationServiceState;
  readonly communities: readonly PresentationPublishCommunity[];
  readonly dms: readonly PresentationPublishDm[];
}

const entries = new Map<ConnectionId, StoredPresentationEntry>();

function normalizeLabel(label: string, kind: ServiceKind): string {
  const cleaned = sanitizePresentationText(label, MAX_PRESENTATION_LABEL_LENGTH);
  if (cleaned.length > 0) return cleaned;
  return kind === 'saas' ? 'Concord Voice' : 'Self-hosted';
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareServiceOrder(
  aKind: ServiceKind,
  bKind: ServiceKind,
  aLabel: string,
  bLabel: string,
  aId: string,
  bId: string
): number {
  if (aKind !== bKind) return aKind === 'saas' ? -1 : 1;
  const labelCmp = compareText(aLabel, bLabel);
  if (labelCmp !== 0) return labelCmp;
  return compareText(aId, bId);
}

/**
 * Store or replace a connection's bounded presentation payload, stamped with
 * main-authoritative owner identity and label.
 */
export function publishPresentation(
  owner: PresentationOwnerMeta,
  payload: PresentationPublishPayload
): void {
  const label = normalizeLabel(owner.label, owner.kind);
  entries.set(owner.connectionId, {
    serviceId: owner.serviceId,
    kind: owner.kind,
    label,
    generation: owner.generation,
    state: payload.state,
    communities: payload.communities.map((community) => ({ ...community })),
    dms: payload.dms.map((dm) => ({ ...dm })),
  });
}

/**
 * Remove a connection's presentation entry immediately.
 * Returns true if an entry existed and was removed.
 */
export function clearPresentation(connectionId: ConnectionId): boolean {
  return entries.delete(connectionId);
}

/**
 * Keep the index aligned with connection lifecycle transitions.
 * - `disposed` / `renderer-gone` / `credential-end`: forget immediately (returns true if removed).
 * - `document` / `credential-start`: keep under the new generation so cancelled navigations
 *   or credential-start transitions do not blank the unified chrome. Token refresh rotates
 *   in place without emitting `credential-end`.
 */
export function handlePresentationGeneration(
  connectionId: ConnectionId,
  to: Generation,
  reason: GenerationReason
): boolean {
  if (reason === 'disposed' || reason === 'renderer-gone' || reason === 'credential-end') {
    return clearPresentation(connectionId);
  }
  const existing = entries.get(connectionId);
  if (!existing) return false;
  entries.set(connectionId, { ...existing, generation: to });
  return false;
}

/**
 * Build a deterministic, owner-tagged snapshot across all indexed connections.
 */
export function getPresentationSnapshot(
  foregroundServiceId: ServiceId | null
): PresentationSnapshot {
  const services: PresentationServiceSummary[] = [];
  const communities: PresentationCommunityEntry[] = [];
  const dms: PresentationDmEntry[] = [];

  for (const entry of entries.values()) {
    services.push({
      serviceId: entry.serviceId,
      kind: entry.kind,
      label: entry.label,
      state: entry.state,
      isForeground: foregroundServiceId === entry.serviceId,
    });
    for (const community of entry.communities) {
      communities.push({
        serviceId: entry.serviceId,
        kind: entry.kind,
        serviceLabel: entry.label,
        id: community.id,
        name: community.name,
        unreadCount: community.unreadCount,
        hasMention: community.hasMention,
        muted: community.muted,
        state: entry.state,
      });
    }
    for (const dm of entry.dms) {
      dms.push({
        serviceId: entry.serviceId,
        kind: entry.kind,
        serviceLabel: entry.label,
        id: dm.id,
        name: dm.name,
        unreadCount: dm.unreadCount,
        hasMention: dm.hasMention,
        muted: dm.muted,
        lastActivityMs: dm.lastActivityMs,
        isGroup: dm.isGroup,
        state: entry.state,
      });
    }
  }

  services.sort((a, b) =>
    compareServiceOrder(a.kind, b.kind, a.label, b.label, a.serviceId, b.serviceId)
  );
  communities.sort((a, b) => {
    const svc = compareServiceOrder(
      a.kind,
      b.kind,
      a.serviceLabel,
      b.serviceLabel,
      a.serviceId,
      b.serviceId
    );
    if (svc !== 0) return svc;
    const nameCmp = compareText(a.name, b.name);
    return nameCmp !== 0 ? nameCmp : compareText(a.id, b.id);
  });
  dms.sort((a, b) => {
    if (a.lastActivityMs !== b.lastActivityMs) return b.lastActivityMs - a.lastActivityMs;
    const svc = compareServiceOrder(
      a.kind,
      b.kind,
      a.serviceLabel,
      b.serviceLabel,
      a.serviceId,
      b.serviceId
    );
    if (svc !== 0) return svc;
    const nameCmp = compareText(a.name, b.name);
    return nameCmp !== 0 ? nameCmp : compareText(a.id, b.id);
  });

  return { v: 1, services, communities, dms };
}

export function presentationEntryCount(): number {
  return entries.size;
}

export function resetPresentationIndexForTesting(): void {
  entries.clear();
}

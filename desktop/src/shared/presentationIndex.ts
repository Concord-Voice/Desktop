// Shared presentation index contract (Desktop#89, IPC contract v55–v58).
//
// Carries bounded, display-only navigation metadata across service-owned views so the
// desktop shell can render one unified ServerBar and ConversationList without sharing
// sessions, cookies, tokens, media fetches, or mutating authority.
//
// Shared by main, preload, and renderer. This module MUST stay runtime-import-free so
// the preload bundle inlines it without adding external requires.

import type { ServiceId, ServiceKind } from './connectionIdentity';

export const PRESENTATION_PUBLISH = 'presentation:publish';
export const PRESENTATION_CLEAR = 'presentation:clear';
export const PRESENTATION_GET_SNAPSHOT = 'presentation:getSnapshot';
export const PRESENTATION_ACTIVATE_TARGET = 'presentation:activateTarget';
export const PRESENTATION_NOTIFY = 'presentation:notify';
export const PRESENTATION_UPDATED = 'presentation:updated';
export const PRESENTATION_NAVIGATE = 'presentation:navigate';
export const PRESENTATION_ROUTE_ACTION = 'presentation:routeAction';
export const PRESENTATION_ACTION = 'presentation:action';

export const MAX_PRESENTATION_COMMUNITIES = 100;
export const MAX_PRESENTATION_DMS = 200;
export const MAX_PRESENTATION_SERVICES = 8;
export const MAX_PRESENTATION_ID_LENGTH = 128;
export const MAX_PRESENTATION_NAME_LENGTH = 80;
export const MAX_PRESENTATION_LABEL_LENGTH = 64;
export const MAX_PRESENTATION_COUNT = 9999;
export const MAX_NOTIFICATION_TITLE_LENGTH = 120;
export const MAX_NOTIFICATION_BODY_LENGTH = 240;
export const MAX_NOTIFICATION_TAG_LENGTH = 128;

export type PresentationServiceState = 'online' | 'offline';
export type PresentationTargetKind = 'community' | 'dm';

export interface PresentationPublishCommunity {
  readonly id: string;
  readonly name: string;
  readonly unreadCount: number;
  readonly hasMention: boolean;
  readonly muted: boolean;
}

export interface PresentationPublishDm {
  readonly id: string;
  readonly name: string;
  readonly unreadCount: number;
  readonly hasMention: boolean;
  readonly muted: boolean;
  readonly lastActivityMs: number;
  readonly isGroup: boolean;
}

export interface PresentationPublishPayload {
  readonly v: 1;
  readonly state: PresentationServiceState;
  readonly communities: readonly PresentationPublishCommunity[];
  readonly dms: readonly PresentationPublishDm[];
}

export interface PresentationServiceSummary {
  readonly serviceId: ServiceId;
  readonly kind: ServiceKind;
  readonly label: string;
  readonly state: PresentationServiceState;
  readonly isForeground: boolean;
}

export interface PresentationCommunityEntry {
  readonly serviceId: ServiceId;
  readonly kind: ServiceKind;
  readonly serviceLabel: string;
  readonly id: string;
  readonly name: string;
  readonly unreadCount: number;
  readonly hasMention: boolean;
  readonly muted: boolean;
  readonly state: PresentationServiceState;
}

export interface PresentationDmEntry {
  readonly serviceId: ServiceId;
  readonly kind: ServiceKind;
  readonly serviceLabel: string;
  readonly id: string;
  readonly name: string;
  readonly unreadCount: number;
  readonly hasMention: boolean;
  readonly muted: boolean;
  readonly lastActivityMs: number;
  readonly isGroup: boolean;
  readonly state: PresentationServiceState;
}

export interface PresentationSnapshot {
  readonly v: 1;
  readonly services: readonly PresentationServiceSummary[];
  readonly communities: readonly PresentationCommunityEntry[];
  readonly dms: readonly PresentationDmEntry[];
}

export interface PresentationActivateTarget {
  readonly serviceId: ServiceId;
  readonly kind: PresentationTargetKind;
  readonly entityId: string;
}

export interface PresentationNavigateEvent {
  readonly serviceId: ServiceId;
  readonly kind: PresentationTargetKind;
  readonly entityId: string;
  readonly channelId?: string;
}

export type PresentationActionKind = 'create-server' | 'join-server' | 'add-friend';

export interface PresentationRouteActionPayload {
  readonly serviceId: ServiceId;
  readonly action: PresentationActionKind;
  readonly code?: string;
}

export interface PresentationActionEvent {
  readonly serviceId: ServiceId;
  readonly action: PresentationActionKind;
  readonly code?: string;
}

export interface PresentationNotifyTarget {
  readonly kind: PresentationTargetKind;
  readonly entityId: string;
  readonly channelId?: string;
}

export interface PresentationNotifyPayload {
  readonly v: 1;
  readonly title: string;
  readonly body: string;
  readonly tag: string;
  readonly target?: PresentationNotifyTarget;
}

const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const CONTROL_OR_BIDI_TEST_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const SELFHOST_SERVICE_ID_RE = /^selfhost-[0-9a-f]{16}$/;

const PUBLISH_KEYS = ['v', 'state', 'communities', 'dms'] as const;
const PUBLISH_COMMUNITY_KEYS = ['id', 'name', 'unreadCount', 'hasMention', 'muted'] as const;
const PUBLISH_DM_KEYS = [
  'id',
  'name',
  'unreadCount',
  'hasMention',
  'muted',
  'lastActivityMs',
  'isGroup',
] as const;
const TARGET_KEYS = ['serviceId', 'kind', 'entityId'] as const;
const NAVIGATE_REQUIRED_KEYS = ['serviceId', 'kind', 'entityId'] as const;
const NAVIGATE_ALL_KEYS = new Set<string>([...NAVIGATE_REQUIRED_KEYS, 'channelId']);
const NOTIFY_TARGET_REQUIRED_KEYS = ['kind', 'entityId'] as const;
const NOTIFY_TARGET_ALL_KEYS = new Set<string>([...NOTIFY_TARGET_REQUIRED_KEYS, 'channelId']);
const NOTIFY_REQUIRED_KEYS = ['v', 'title', 'body', 'tag'] as const;
const NOTIFY_ALL_KEYS = new Set<string>([...NOTIFY_REQUIRED_KEYS, 'target']);
const SNAPSHOT_KEYS = ['v', 'services', 'communities', 'dms'] as const;
const SERVICE_SUMMARY_KEYS = ['serviceId', 'kind', 'label', 'state', 'isForeground'] as const;
const SNAPSHOT_COMMUNITY_KEYS = [
  'serviceId',
  'kind',
  'serviceLabel',
  'id',
  'name',
  'unreadCount',
  'hasMention',
  'muted',
  'state',
] as const;
const SNAPSHOT_DM_KEYS = [
  'serviceId',
  'kind',
  'serviceLabel',
  'id',
  'name',
  'unreadCount',
  'hasMention',
  'muted',
  'lastActivityMs',
  'isGroup',
  'state',
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactOwnKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Reflect.ownKeys(record);
  if (own.length !== keys.length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(record, key)) return false;
    const desc = Object.getOwnPropertyDescriptor(record, key);
    if (!desc || !('value' in desc)) return false;
  }
  return true;
}

function hasAllowedDataKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  allowed: ReadonlySet<string>
): boolean {
  const own = Reflect.ownKeys(record);
  for (const key of own) {
    if (typeof key !== 'string' || !allowed.has(key)) return false;
    const desc = Object.getOwnPropertyDescriptor(record, key);
    if (!desc || !('value' in desc)) return false;
  }
  return required.every((key) => Object.hasOwn(record, key));
}

function isServiceIdLocal(value: unknown): value is ServiceId {
  return value === 'saas' || (typeof value === 'string' && SELFHOST_SERVICE_ID_RE.test(value));
}

function isServiceKindLocal(value: unknown): value is ServiceKind {
  return value === 'saas' || value === 'selfhost';
}

function isServiceState(value: unknown): value is PresentationServiceState {
  return value === 'online' || value === 'offline';
}

function isTargetKind(value: unknown): value is PresentationTargetKind {
  return value === 'community' || value === 'dm';
}

function isBoundedId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PRESENTATION_ID_LENGTH &&
    !value.includes('\0') &&
    !CONTROL_OR_BIDI_TEST_RE.test(value)
  );
}

function isBoundedCount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_PRESENTATION_COUNT
  );
}

function isTimestampMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readSafeId(value: unknown): string | null {
  return isBoundedId(value) ? value : null;
}

/**
 * Strip control and bidi override characters, trim whitespace, and cap length.
 * Safe for display in shared navigation chrome and OS notifications.
 */
export function sanitizePresentationText(raw: string, maxLen: number): string {
  return raw.replaceAll(CONTROL_OR_BIDI_RE, '').trim().slice(0, maxLen);
}

/**
 * Injective composite key over `(serviceId, localId)`. Uses NUL as separator
 * because `ServiceId` never contains NUL and `localId` with NUL is rejected.
 */
export function entityCompositeKey(serviceId: ServiceId, localId: string): string {
  if (!isServiceIdLocal(serviceId)) {
    throw new TypeError('entityCompositeKey: invalid ServiceId');
  }
  if (localId.length === 0 || localId.includes('\0')) {
    throw new TypeError('entityCompositeKey: invalid localId');
  }
  return `${serviceId}\0${localId}`;
}

function validatePublishCommunity(value: unknown): PresentationPublishCommunity | null {
  if (!isPlainRecord(value) || !hasExactOwnKeys(value, PUBLISH_COMMUNITY_KEYS)) return null;
  const id = readSafeId(value.id);
  if (id === null || typeof value.name !== 'string') return null;
  if (!isBoundedCount(value.unreadCount)) return null;
  if (typeof value.hasMention !== 'boolean' || typeof value.muted !== 'boolean') return null;
  return {
    id,
    name: sanitizePresentationText(value.name, MAX_PRESENTATION_NAME_LENGTH),
    unreadCount: value.unreadCount,
    hasMention: value.hasMention,
    muted: value.muted,
  };
}

function validatePublishDm(value: unknown): PresentationPublishDm | null {
  if (!isPlainRecord(value) || !hasExactOwnKeys(value, PUBLISH_DM_KEYS)) return null;
  const id = readSafeId(value.id);
  if (id === null || typeof value.name !== 'string') return null;
  if (!isBoundedCount(value.unreadCount)) return null;
  if (typeof value.hasMention !== 'boolean' || typeof value.muted !== 'boolean') return null;
  if (!isTimestampMs(value.lastActivityMs) || typeof value.isGroup !== 'boolean') return null;
  return {
    id,
    name: sanitizePresentationText(value.name, MAX_PRESENTATION_NAME_LENGTH),
    unreadCount: value.unreadCount,
    hasMention: value.hasMention,
    muted: value.muted,
    lastActivityMs: value.lastActivityMs,
    isGroup: value.isGroup,
  };
}

export function validatePresentationPublish(value: unknown): PresentationPublishPayload | null {
  if (!isPlainRecord(value) || !hasExactOwnKeys(value, PUBLISH_KEYS)) return null;
  if (value.v !== 1 || !isServiceState(value.state)) return null;
  if (
    !Array.isArray(value.communities) ||
    value.communities.length > MAX_PRESENTATION_COMMUNITIES
  ) {
    return null;
  }
  if (!Array.isArray(value.dms) || value.dms.length > MAX_PRESENTATION_DMS) return null;

  const seenCommunityIds = new Set<string>();
  const communities: PresentationPublishCommunity[] = [];
  for (const item of value.communities) {
    const parsed = validatePublishCommunity(item);
    if (parsed === null || seenCommunityIds.has(parsed.id)) return null;
    seenCommunityIds.add(parsed.id);
    communities.push(parsed);
  }
  const seenDmIds = new Set<string>();
  const dms: PresentationPublishDm[] = [];
  for (const item of value.dms) {
    const parsed = validatePublishDm(item);
    if (parsed === null || seenDmIds.has(parsed.id)) return null;
    seenDmIds.add(parsed.id);
    dms.push(parsed);
  }
  return { v: 1, state: value.state, communities, dms };
}

function validateTargetRecord(value: unknown): PresentationActivateTarget | null {
  if (!isPlainRecord(value) || !hasExactOwnKeys(value, TARGET_KEYS)) return null;
  if (!isServiceIdLocal(value.serviceId) || !isTargetKind(value.kind)) return null;
  const entityId = readSafeId(value.entityId);
  if (entityId === null) return null;
  return { serviceId: value.serviceId, kind: value.kind, entityId };
}

export function validatePresentationActivateTarget(
  value: unknown
): PresentationActivateTarget | null {
  return validateTargetRecord(value);
}

export function validatePresentationNavigateEvent(
  value: unknown
): PresentationNavigateEvent | null {
  if (
    !isPlainRecord(value) ||
    !hasAllowedDataKeys(value, NAVIGATE_REQUIRED_KEYS, NAVIGATE_ALL_KEYS)
  ) {
    return null;
  }
  if (!isServiceIdLocal(value.serviceId) || !isTargetKind(value.kind)) return null;
  const entityId = readSafeId(value.entityId);
  if (entityId === null) return null;
  if (!Object.hasOwn(value, 'channelId') || value.channelId === undefined) {
    return { serviceId: value.serviceId, kind: value.kind, entityId };
  }
  if (value.kind !== 'community') return null;
  const channelId = readSafeId(value.channelId);
  if (channelId === null) return null;
  return { serviceId: value.serviceId, kind: value.kind, entityId, channelId };
}

const ACTION_REQUIRED_KEYS = ['serviceId', 'action'] as const;
const ACTION_ALL_KEYS = new Set<string>([...ACTION_REQUIRED_KEYS, 'code']);

function isActionKind(value: unknown): value is PresentationActionKind {
  return value === 'create-server' || value === 'join-server' || value === 'add-friend';
}

function validateActionRecord(value: unknown): PresentationActionEvent | null {
  if (!isPlainRecord(value) || !hasAllowedDataKeys(value, ACTION_REQUIRED_KEYS, ACTION_ALL_KEYS)) {
    return null;
  }
  if (!isServiceIdLocal(value.serviceId) || !isActionKind(value.action)) return null;
  if (!Object.hasOwn(value, 'code') || value.code === undefined) {
    return { serviceId: value.serviceId, action: value.action };
  }
  if (value.action === 'create-server') return null;
  const code = readSafeId(value.code);
  if (code === null) return null;
  return { serviceId: value.serviceId, action: value.action, code };
}

export function validatePresentationRouteAction(
  value: unknown
): PresentationRouteActionPayload | null {
  return validateActionRecord(value);
}

export function validatePresentationActionEvent(value: unknown): PresentationActionEvent | null {
  return validateActionRecord(value);
}

function validateNotifyTarget(value: unknown): PresentationNotifyTarget | null {
  if (
    !isPlainRecord(value) ||
    !hasAllowedDataKeys(value, NOTIFY_TARGET_REQUIRED_KEYS, NOTIFY_TARGET_ALL_KEYS)
  ) {
    return null;
  }
  if (!isTargetKind(value.kind)) return null;
  const entityId = readSafeId(value.entityId);
  if (entityId === null) return null;
  if (!Object.hasOwn(value, 'channelId') || value.channelId === undefined) {
    return { kind: value.kind, entityId };
  }
  if (value.kind !== 'community') return null;
  const channelId = readSafeId(value.channelId);
  if (channelId === null) return null;
  return { kind: value.kind, entityId, channelId };
}

export function validatePresentationNotify(value: unknown): PresentationNotifyPayload | null {
  if (!isPlainRecord(value) || !hasAllowedDataKeys(value, NOTIFY_REQUIRED_KEYS, NOTIFY_ALL_KEYS)) {
    return null;
  }
  if (value.v !== 1) return null;
  if (typeof value.title !== 'string' || typeof value.body !== 'string') return null;
  if (typeof value.tag !== 'string') return null;
  const title = sanitizePresentationText(value.title, MAX_NOTIFICATION_TITLE_LENGTH);
  const body = sanitizePresentationText(value.body, MAX_NOTIFICATION_BODY_LENGTH);
  const tag = sanitizePresentationText(value.tag, MAX_NOTIFICATION_TAG_LENGTH);
  if (title.length === 0) return null;

  if (!Object.hasOwn(value, 'target') || value.target === undefined) {
    return { v: 1, title, body, tag };
  }
  const target = validateNotifyTarget(value.target);
  if (target === null) return null;
  return { v: 1, title, body, tag, target };
}

function validateServiceSummary(value: unknown): PresentationServiceSummary | null {
  if (!isPlainRecord(value) || !hasExactOwnKeys(value, SERVICE_SUMMARY_KEYS)) return null;
  if (!isServiceIdLocal(value.serviceId) || !isServiceKindLocal(value.kind)) return null;
  if (typeof value.label !== 'string' || !isServiceState(value.state)) return null;
  if (typeof value.isForeground !== 'boolean') return null;
  return {
    serviceId: value.serviceId,
    kind: value.kind,
    label: sanitizePresentationText(value.label, MAX_PRESENTATION_LABEL_LENGTH),
    state: value.state,
    isForeground: value.isForeground,
  };
}

function validateSnapshotCommunity(value: unknown): PresentationCommunityEntry | null {
  if (!isPlainRecord(value) || !hasExactOwnKeys(value, SNAPSHOT_COMMUNITY_KEYS)) return null;
  if (!isServiceIdLocal(value.serviceId) || !isServiceKindLocal(value.kind)) return null;
  if (typeof value.serviceLabel !== 'string' || !isServiceState(value.state)) return null;
  const id = readSafeId(value.id);
  if (id === null || typeof value.name !== 'string') return null;
  if (!isBoundedCount(value.unreadCount)) return null;
  if (typeof value.hasMention !== 'boolean' || typeof value.muted !== 'boolean') return null;
  return {
    serviceId: value.serviceId,
    kind: value.kind,
    serviceLabel: sanitizePresentationText(value.serviceLabel, MAX_PRESENTATION_LABEL_LENGTH),
    id,
    name: sanitizePresentationText(value.name, MAX_PRESENTATION_NAME_LENGTH),
    unreadCount: value.unreadCount,
    hasMention: value.hasMention,
    muted: value.muted,
    state: value.state,
  };
}

function validateSnapshotDm(value: unknown): PresentationDmEntry | null {
  if (!isPlainRecord(value) || !hasExactOwnKeys(value, SNAPSHOT_DM_KEYS)) return null;
  if (!isServiceIdLocal(value.serviceId) || !isServiceKindLocal(value.kind)) return null;
  if (typeof value.serviceLabel !== 'string' || !isServiceState(value.state)) return null;
  const id = readSafeId(value.id);
  if (id === null || typeof value.name !== 'string') return null;
  if (!isBoundedCount(value.unreadCount)) return null;
  if (typeof value.hasMention !== 'boolean' || typeof value.muted !== 'boolean') return null;
  if (!isTimestampMs(value.lastActivityMs) || typeof value.isGroup !== 'boolean') return null;
  return {
    serviceId: value.serviceId,
    kind: value.kind,
    serviceLabel: sanitizePresentationText(value.serviceLabel, MAX_PRESENTATION_LABEL_LENGTH),
    id,
    name: sanitizePresentationText(value.name, MAX_PRESENTATION_NAME_LENGTH),
    unreadCount: value.unreadCount,
    hasMention: value.hasMention,
    muted: value.muted,
    lastActivityMs: value.lastActivityMs,
    isGroup: value.isGroup,
    state: value.state,
  };
}

export function validatePresentationSnapshot(value: unknown): PresentationSnapshot | null {
  if (!isPlainRecord(value) || !hasExactOwnKeys(value, SNAPSHOT_KEYS)) return null;
  if (value.v !== 1) return null;
  if (!Array.isArray(value.services) || value.services.length > MAX_PRESENTATION_SERVICES) {
    return null;
  }
  const maxCommunities = MAX_PRESENTATION_COMMUNITIES * MAX_PRESENTATION_SERVICES;
  const maxDms = MAX_PRESENTATION_DMS * MAX_PRESENTATION_SERVICES;
  if (!Array.isArray(value.communities) || value.communities.length > maxCommunities) return null;
  if (!Array.isArray(value.dms) || value.dms.length > maxDms) return null;

  const services: PresentationServiceSummary[] = [];
  for (const item of value.services) {
    const parsed = validateServiceSummary(item);
    if (parsed === null) return null;
    services.push(parsed);
  }
  const communities: PresentationCommunityEntry[] = [];
  for (const item of value.communities) {
    const parsed = validateSnapshotCommunity(item);
    if (parsed === null) return null;
    communities.push(parsed);
  }
  const dms: PresentationDmEntry[] = [];
  for (const item of value.dms) {
    const parsed = validateSnapshotDm(item);
    if (parsed === null) return null;
    dms.push(parsed);
  }
  return { v: 1, services, communities, dms };
}

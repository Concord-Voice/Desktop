import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { ServiceId } from '../shared/connectionIdentity';

export const PENDING_VOICE_REJOIN_TTL_MS = 10 * 60 * 1000;
const FILENAME = 'pending-voice-rejoin.json';
const STORE_VERSION = 1;
const MAX_SERVICES = 16;

const MAX_ID_LEN = 128;
const MAX_NAME_LEN = 256;
const MAX_VERSION_LEN = 64;

export type PendingVoiceRejoinInput =
  | {
      userId: string;
      scope: 'server_channel';
      serverId: string;
      serverName: string;
      channelId: string;
      channelName: string;
      targetVersion: string;
    }
  | {
      userId: string;
      scope: 'dm_call';
      conversationId: string;
      conversationName: string | null;
      isGroup: boolean;
      callId: string | null;
      targetVersion: string;
    };

export type PendingVoiceRejoinRecord = PendingVoiceRejoinInput & {
  serviceId: ServiceId;
  savedAt: number;
};

interface PendingVoiceRejoinStore {
  version: typeof STORE_VERSION;
  byService: Record<string, PendingVoiceRejoinRecord>;
}

function filePath(): string {
  return path.join(app.getPath('userData'), FILENAME);
}

function isNonEmptyBounded(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLen;
}

function isBoundedString(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.length <= maxLen;
}

function isNullableBounded(value: unknown, maxLen: number): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= maxLen);
}

function validateInput(raw: unknown): PendingVoiceRejoinInput | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyBounded(r.userId, MAX_ID_LEN)) return null;
  if (!isNonEmptyBounded(r.targetVersion, MAX_VERSION_LEN)) return null;

  if (r.scope === 'server_channel') {
    if (
      !isNonEmptyBounded(r.serverId, MAX_ID_LEN) ||
      !isBoundedString(r.serverName, MAX_NAME_LEN) ||
      !isNonEmptyBounded(r.channelId, MAX_ID_LEN) ||
      !isNonEmptyBounded(r.channelName, MAX_NAME_LEN)
    ) {
      return null;
    }
    return {
      userId: r.userId,
      scope: 'server_channel',
      serverId: r.serverId,
      serverName: r.serverName,
      channelId: r.channelId,
      channelName: r.channelName,
      targetVersion: r.targetVersion,
    };
  }

  if (r.scope === 'dm_call') {
    if (
      !isNonEmptyBounded(r.conversationId, MAX_ID_LEN) ||
      !isNullableBounded(r.conversationName, MAX_NAME_LEN) ||
      typeof r.isGroup !== 'boolean' ||
      !isNullableBounded(r.callId, MAX_ID_LEN)
    ) {
      return null;
    }
    return {
      userId: r.userId,
      scope: 'dm_call',
      conversationId: r.conversationId,
      conversationName: r.conversationName,
      isGroup: r.isGroup,
      callId: r.callId,
      targetVersion: r.targetVersion,
    };
  }

  return null;
}

function validateStoredRecord(raw: unknown): PendingVoiceRejoinRecord | null {
  const input = validateInput(raw);
  if (!input) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyBounded(r.serviceId, MAX_ID_LEN)) return null;
  if (typeof r.savedAt !== 'number' || !Number.isFinite(r.savedAt) || r.savedAt < 0) return null;
  return {
    ...input,
    serviceId: r.serviceId as ServiceId,
    savedAt: r.savedAt,
  };
}

function isExpired(record: PendingVoiceRejoinRecord, now: number): boolean {
  return now - record.savedAt > PENDING_VOICE_REJOIN_TTL_MS || record.savedAt > now + 60_000;
}

function safeUnlink(target: string): void {
  try {
    fs.unlinkSync(target);
  } catch {
    // Already gone or inaccessible.
  }
}

function readPrunedMap(now: number): {
  map: Record<string, PendingVoiceRejoinRecord>;
  changed: boolean;
  hadFile: boolean;
} {
  const target = filePath();
  let rawText: string;
  try {
    rawText = fs.readFileSync(target, 'utf-8');
  } catch {
    return { map: {}, changed: false, hadFile: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    safeUnlink(target);
    return { map: {}, changed: false, hadFile: false };
  }

  const map = Object.create(null) as Record<string, PendingVoiceRejoinRecord>;
  let changed = false;

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    safeUnlink(target);
    return {
      map: Object.create(null) as Record<string, PendingVoiceRejoinRecord>,
      changed: false,
      hadFile: false,
    };
  }

  const obj = parsed as Record<string, unknown>;
  if (
    obj.version === STORE_VERSION &&
    typeof obj.byService === 'object' &&
    obj.byService !== null &&
    !Array.isArray(obj.byService)
  ) {
    const entries = obj.byService as Record<string, unknown>;
    for (const [key, value] of Object.entries(entries)) {
      const record = validateStoredRecord(value);
      if (!record || record.serviceId !== key || isExpired(record, now)) {
        changed = true;
        continue;
      }
      map[key] = record;
    }
    return { map, changed, hadFile: true };
  }

  // Legacy single-record migration: validate and migrate into keyed map.
  const legacy = validateStoredRecord(parsed);
  if (legacy && !isExpired(legacy, now)) {
    map[legacy.serviceId] = legacy;
    return { map, changed: true, hadFile: true };
  }

  safeUnlink(target);
  return {
    map: Object.create(null) as Record<string, PendingVoiceRejoinRecord>,
    changed: false,
    hadFile: false,
  };
}

function writeMapAtomic(map: Record<string, PendingVoiceRejoinRecord>): boolean {
  const target = filePath();
  const keys = Object.keys(map);
  if (keys.length === 0) {
    safeUnlink(target);
    return true;
  }

  // Enforce MAX_SERVICES by evicting the oldest entries.
  if (keys.length > MAX_SERVICES) {
    keys.sort((a, b) => map[a].savedAt - map[b].savedAt);
    const toDrop = keys.length - MAX_SERVICES;
    for (let i = 0; i < toDrop; i++) {
      delete map[keys[i]];
    }
  }

  const payload: PendingVoiceRejoinStore = {
    version: STORE_VERSION,
    byService: map,
  };
  const tmpPath = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    safeUnlink(tmpPath);
    fs.writeFileSync(tmpPath, JSON.stringify(payload), { encoding: 'utf-8', mode: 0o600 });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, target);
    return true;
  } catch {
    safeUnlink(tmpPath);
    return false;
  }
}

/**
 * Persist a single-use, TTL-bounded voice rejoin intent for post-update recovery,
 * keyed by `serviceId` so background connections cannot clobber another service's slot.
 * `serviceId` is always supplied authoritatively by the main process from the sender's binding.
 */
export function savePendingVoiceRejoin(
  serviceId: ServiceId,
  rawInput: unknown,
  now: number = Date.now()
): boolean {
  if (!isNonEmptyBounded(serviceId, MAX_ID_LEN)) return false;
  const validated = validateInput(rawInput);
  if (!validated) return false;

  const { map } = readPrunedMap(now);
  map[serviceId] = {
    ...validated,
    serviceId,
    savedAt: now,
  };
  return writeMapAtomic(map);
}

/**
 * Consume and delete a matching unexpired pending voice rejoin intent for `serviceId`.
 * - Expired or corrupt entries are pruned.
 * - Valid entries belonging to other `serviceId`s (or a different `userId` on the same
 *   `serviceId`) are left untouched.
 */
export function consumePendingVoiceRejoin(
  serviceId: ServiceId,
  userId: unknown,
  now: number = Date.now()
): PendingVoiceRejoinRecord | null {
  if (!isNonEmptyBounded(serviceId, MAX_ID_LEN) || !isNonEmptyBounded(userId, MAX_ID_LEN)) {
    return null;
  }

  const { map, changed, hadFile } = readPrunedMap(now);
  if (!hadFile) return null;

  const candidate = Object.hasOwn(map, serviceId) ? map[serviceId] : undefined;
  if (candidate?.userId !== userId) {
    if (changed) writeMapAtomic(map);
    return null;
  }

  delete map[serviceId];
  writeMapAtomic(map);
  return candidate;
}

export function clearPendingVoiceRejoin(): void {
  safeUnlink(filePath());
}

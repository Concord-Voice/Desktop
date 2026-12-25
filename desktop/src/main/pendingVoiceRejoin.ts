import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { ServiceId } from '../shared/connectionIdentity';

export const PENDING_VOICE_REJOIN_TTL_MS = 10 * 60 * 1000;
const FILENAME = 'pending-voice-rejoin.json';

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

function safeUnlink(target: string): void {
  try {
    fs.unlinkSync(target);
  } catch {
    // Already gone or inaccessible.
  }
}

/**
 * Persist a single-use, TTL-bounded voice rejoin intent for post-update recovery.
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

  const record: PendingVoiceRejoinRecord = {
    ...validated,
    serviceId,
    savedAt: now,
  };
  const target = filePath();
  const tmpPath = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(record), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, target);
    return true;
  } catch {
    safeUnlink(tmpPath);
    return false;
  }
}

/**
 * Consume and delete a matching unexpired pending voice rejoin intent.
 * - Expired or corrupt records are deleted and return `null`.
 * - Valid records belonging to a different `serviceId` or `userId` are left untouched and return `null`.
 */
export function consumePendingVoiceRejoin(
  serviceId: ServiceId,
  userId: unknown,
  now: number = Date.now()
): PendingVoiceRejoinRecord | null {
  if (!isNonEmptyBounded(serviceId, MAX_ID_LEN) || !isNonEmptyBounded(userId, MAX_ID_LEN)) {
    return null;
  }
  const target = filePath();
  let rawText: string;
  try {
    rawText = fs.readFileSync(target, 'utf-8');
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    safeUnlink(target);
    return null;
  }

  const record = validateStoredRecord(parsed);
  if (!record) {
    safeUnlink(target);
    return null;
  }

  if (now - record.savedAt > PENDING_VOICE_REJOIN_TTL_MS || record.savedAt > now + 60_000) {
    safeUnlink(target);
    return null;
  }

  if (record.serviceId !== serviceId || record.userId !== userId) {
    return null;
  }

  safeUnlink(target);
  return record;
}

export function clearPendingVoiceRejoin(): void {
  safeUnlink(filePath());
}

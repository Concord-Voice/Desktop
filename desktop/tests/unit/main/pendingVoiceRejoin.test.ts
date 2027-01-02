// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let tmpDir = '';
vi.mock('electron', () => ({
  app: { getPath: () => tmpDir },
}));

import {
  clearPendingVoiceRejoin,
  consumePendingVoiceRejoin,
  PENDING_VOICE_REJOIN_TTL_MS,
  savePendingVoiceRejoin,
} from '@/main/pendingVoiceRejoin';
import { SAAS_SERVICE_ID } from '@/shared/connectionIdentity';

describe('pendingVoiceRejoin', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'concord-rejoin-'));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const serverInput = {
    userId: 'user-1',
    scope: 'server_channel' as const,
    serverId: 'srv-1',
    serverName: 'Alpha',
    channelId: 'ch-1',
    channelName: 'Lobby',
    targetVersion: '0.7.0',
  };

  it('saves atomically with 0o600 and consumes once for matching serviceId + userId', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, serverInput, 1000)).toBe(true);
    const file = path.join(tmpDir, 'pending-voice-rejoin.json');
    expect(fs.existsSync(file)).toBe(true);
    const consumed = consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 2000);
    expect(consumed).toMatchObject({ ...serverInput, serviceId: SAAS_SERVICE_ID, savedAt: 1000 });
    expect(fs.existsSync(file)).toBe(false);
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 2500)).toBeNull();
  });

  it('supports dm_call records and ignores caller-supplied serviceId', () => {
    const dmInput = {
      userId: 'user-1',
      scope: 'dm_call' as const,
      conversationId: 'conv-1',
      conversationName: 'Alice',
      isGroup: false,
      callId: 'call-1',
      targetVersion: '0.7.0',
      serviceId: 'attacker-service',
    };
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, dmInput, 1000)).toBe(true);
    const consumed = consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 2000);
    expect(consumed).toMatchObject({
      scope: 'dm_call',
      conversationId: 'conv-1',
      serviceId: SAAS_SERVICE_ID,
      savedAt: 1000,
    });
  });

  it('does not leak or delete another user or service record', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, serverInput, 1000)).toBe(true);
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-2', 2000)).toBeNull();
    expect(
      consumePendingVoiceRejoin('other-service' as typeof SAAS_SERVICE_ID, 'user-1', 2000)
    ).toBeNull();
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 2500)?.userId).toBe('user-1');
  });

  it('deletes expired records and returns null', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, serverInput, 1000)).toBe(true);
    const expiredAt = 1000 + PENDING_VOICE_REJOIN_TTL_MS + 1;
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', expiredAt)).toBeNull();
    expect(fs.existsSync(path.join(tmpDir, 'pending-voice-rejoin.json'))).toBe(false);
  });

  it('rejects malformed or oversized payloads and cleans up corrupt JSON', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, { ...serverInput, userId: '' })).toBe(false);
    expect(
      savePendingVoiceRejoin(SAAS_SERVICE_ID, { ...serverInput, channelName: 'x'.repeat(257) })
    ).toBe(false);
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, null)).toBe(false);
    fs.writeFileSync(path.join(tmpDir, 'pending-voice-rejoin.json'), '{broken', 'utf-8');
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1')).toBeNull();
    expect(fs.existsSync(path.join(tmpDir, 'pending-voice-rejoin.json'))).toBe(false);
  });

  it('clears explicitly via clearPendingVoiceRejoin', () => {
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, serverInput, 1000)).toBe(true);
    clearPendingVoiceRejoin();
    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 1500)).toBeNull();
  });

  it('isolates records across distinct serviceIds without clobbering', () => {
    const otherService = 'self-hosted-1' as typeof SAAS_SERVICE_ID;
    expect(savePendingVoiceRejoin(SAAS_SERVICE_ID, serverInput, 1000)).toBe(true);
    expect(savePendingVoiceRejoin(otherService, { ...serverInput, channelId: 'ch-2' }, 1100)).toBe(
      true
    );

    expect(consumePendingVoiceRejoin(SAAS_SERVICE_ID, 'user-1', 1500)?.channelId).toBe('ch-1');
    expect(consumePendingVoiceRejoin(otherService, 'user-1', 1600)?.channelId).toBe('ch-2');
    expect(fs.existsSync(path.join(tmpDir, 'pending-voice-rejoin.json'))).toBe(false);
  });
});

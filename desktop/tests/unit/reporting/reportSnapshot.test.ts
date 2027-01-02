import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureInitiationSnapshot } from '../../../src/renderer/services/system/reporting/reportSnapshot';
import { useClientConfigStore } from '../../../src/renderer/stores/ui/clientConfigStore';
import { useChatStore } from '../../../src/renderer/stores/chat/chatStore';
import * as apiClient from '../../../src/renderer/services/system/apiClient';
import { e2eeService } from '../../../src/renderer/services/e2ee/e2eeService';

const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const MSG_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR_ID = '44444444-4444-4444-8444-444444444444';

function setReportingSupported(supported: boolean): void {
  useClientConfigStore.getState().setServerCapabilities({
    auth: { oauthProviders: [] },
    features: { contentReportingSupported: supported },
  });
}

describe('captureInitiationSnapshot', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setReportingSupported(true);
    useChatStore.getState().reset();
  });

  it('fails closed with zero network calls when contentReportingSupported is false', async () => {
    setReportingSupported(false);
    const fetchSpy = vi.spyOn(apiClient, 'apiFetch');
    const result = await captureInitiationSnapshot({
      contextType: 'channel',
      contextId: CHANNEL_ID,
    });
    expect(result).toEqual({
      ok: false,
      code: 'reporting_unsupported',
      message: 'Content reporting is not enabled on this server.',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('uses decryptForChannelWithVersion for epoch 1, freezes snapshot, and ignores post-open edits/deletes', async () => {
    const fetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          messages: [
            {
              id: MSG_ID,
              user_id: AUTHOR_ID,
              display_name: 'Alice',
              content: 'cipher-v1',
              created_at: '2026-12-29T12:00:00.500Z',
              key_version: 1,
            },
            {
              id: '55555555-5555-4555-8555-555555555555',
              user_id: AUTHOR_ID,
              content: 'sys',
              created_at: '2026-12-29T12:01:00Z',
              message_type: 'system',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const decryptVersionSpy = vi
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('original abusive text');
    vi.spyOn(e2eeService, 'sha256Hex').mockImplementation(async (bytes) => {
      const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    });

    const result = await captureInitiationSnapshot({
      contextType: 'channel',
      contextId: CHANNEL_ID,
      initialMessageId: MSG_ID.toUpperCase(),
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(decryptVersionSpy).toHaveBeenCalledWith(CHANNEL_ID, 'cipher-v1', 1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.skippedCount).toBe(1);
    expect(result.preselectedIds).toEqual([MSG_ID]);
    expect(result.initialMessageMissing).toBe(false);
    const snap = result.items[0];
    const originalHash = snap.sha256;
    expect(Object.isFrozen(snap)).toBe(true);
    expect(snap.plaintext).toBe('original abusive text');

    // Simulate concurrent edit/delete arriving in chatStore after report open.
    useChatStore.getState().setMessages(CHANNEL_ID, [
      {
        id: MSG_ID,
        channel_id: CHANNEL_ID,
        user_id: AUTHOR_ID,
        content: 'edited benign text',
        created_at: '2026-12-29T12:00:00Z',
        key_version: 1,
        status: 'delivered',
      },
    ]);
    useChatStore.getState().clearMessages(CHANNEL_ID);

    expect(snap.plaintext).toBe('original abusive text');
    expect(snap.sha256).toBe(originalHash);
  });

  it('uses DM endpoint for dm context and returns error on HTTP failure', async () => {
    const fetchSpy = vi
      .spyOn(apiClient, 'apiFetch')
      .mockResolvedValue(new Response('{}', { status: 500 }));
    const result = await captureInitiationSnapshot({
      contextType: 'dm',
      contextId: CHANNEL_ID,
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      `/api/v1/dm/conversations/${CHANNEL_ID}/messages`,
      expect.any(Object),
      { query: { limit: '25' } }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('unavailable');
    }
  });

  it('uses decryptForChannel when key_version is absent, handles author labels and decrypt errors', async () => {
    const fetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          messages: [
            {
              id: MSG_ID,
              user_id: AUTHOR_ID,
              username: 'bob_handle',
              content: 'cipher-unlabelled',
              created_at: '2026-12-29T12:00:00Z',
            },
            {
              id: '66666666-6666-4666-8666-666666666666',
              user_id: AUTHOR_ID,
              content: 'cipher-id-only',
              created_at: '2026-12-29T12:01:00Z',
            },
            {
              id: '77777777-7777-4777-8777-777777777777',
              user_id: AUTHOR_ID,
              content: 'broken',
              created_at: '2026-12-29T12:02:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const decryptSpy = vi
      .spyOn(e2eeService, 'decryptForChannel')
      .mockResolvedValueOnce('unlabelled text')
      .mockResolvedValueOnce('id-only text')
      .mockRejectedValueOnce(new Error('decrypt failed'));
    vi.spyOn(e2eeService, 'sha256Hex').mockResolvedValue('c'.repeat(64));

    const result = await captureInitiationSnapshot({
      contextType: 'channel',
      contextId: CHANNEL_ID,
      limit: 999,
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      `/api/v1/channels/${CHANNEL_ID}/messages`,
      expect.any(Object),
      { query: { limit: '50' } }
    );
    expect(decryptSpy).toHaveBeenCalledTimes(3);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skippedCount).toBe(1);
    expect(result.items[0].authorLabel).toBe('bob_handle');
    expect(result.items[1].authorLabel).toBe(AUTHOR_ID.slice(0, 8));
  });

  it('returns unavailable on network throw, malformed JSON, or null payload', async () => {
    vi.spyOn(apiClient, 'apiFetch')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(
        new Response('not json', { status: 200, headers: { 'Content-Type': 'application/json' } })
      )
      .mockResolvedValueOnce(
        new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } })
      );

    expect(
      (await captureInitiationSnapshot({ contextType: 'channel', contextId: CHANNEL_ID })).ok
    ).toBe(false);
    expect(
      (await captureInitiationSnapshot({ contextType: 'channel', contextId: CHANNEL_ID })).ok
    ).toBe(false);
    expect(
      (await captureInitiationSnapshot({ contextType: 'channel', contextId: CHANNEL_ID })).ok
    ).toBe(false);
  });

  it('skips null rows, enforces limit locally, and flags missing initialMessageId', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          messages: [
            null,
            {
              id: MSG_ID,
              user_id: AUTHOR_ID,
              content: 'cipher-1',
              created_at: '2026-12-29T12:00:00Z',
            },
            {
              id: '88888888-8888-4888-8888-888888888888',
              user_id: AUTHOR_ID,
              content: 'cipher-2',
              created_at: '2026-12-29T12:01:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.spyOn(e2eeService, 'decryptForChannel').mockResolvedValue('hello');
    vi.spyOn(e2eeService, 'sha256Hex').mockResolvedValue('d'.repeat(64));

    const result = await captureInitiationSnapshot({
      contextType: 'channel',
      contextId: CHANNEL_ID,
      initialMessageId: '99999999-9999-4999-9999-999999999999',
      limit: 2,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items).toHaveLength(1);
    expect(result.skippedCount).toBe(1);
    expect(result.preselectedIds).toEqual([]);
    expect(result.initialMessageMissing).toBe(true);
  });
});

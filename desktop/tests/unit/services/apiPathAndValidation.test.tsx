import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '../../test-utils';
import {
  apiPath,
  assertSafeApiPath,
  buildApiUrl,
  serializeApiQuery,
} from '@/renderer/services/system/apiPath';
import { apiFetch } from '@/renderer/services/system/apiClient';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import {
  disconnectVoiceParticipant,
  moveVoiceParticipant,
} from '@/renderer/services/voice/voiceParticipantApi';
import { EnforcementMenuItems } from '@/renderer/components/ui/EnforcementMenuItems';
import { resetRuntimeServerBase } from '@/renderer/services/system/runtimeServerBase';
import { API_BASE } from '@/renderer/config';

const VALID_SERVER_ID = '11111111-1111-4111-8111-111111111111';
const VALID_CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const VALID_CONV_ID = '33333333-3333-4333-8333-333333333333';

describe('apiPath and apiFetch route validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRuntimeServerBase();
    localStorage.clear();
    useAuthStore.getState().beginAuthLifecycle('test-access-token', 'test-session-id', API_BASE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetRuntimeServerBase();
    localStorage.clear();
  });

  describe('assertSafeApiPath', () => {
    it('accepts clean relative /api/v1/ routes', () => {
      expect(() => assertSafeApiPath('/api/v1/users/me')).not.toThrow();
      expect(() =>
        assertSafeApiPath(`/api/v1/servers/${VALID_SERVER_ID}/channels/${VALID_CHANNEL_ID}/read`)
      ).not.toThrow();
    });

    it.each([
      '/api/v2/users/me',
      'https://evil.example/api/v1/users/me',
      '/api/v1/users/me\\..\\admin',
      '/api/v1/users/me\nX-Injected: 1',
      '/api/v1/users/me?foo=bar',
      '/api/v1/users/me#frag',
      '/api/v1/channels/./read',
      '/api/v1/channels/../admin/ban',
      '/api/v1/channels/%2e%2e/admin/ban',
      '/api/v1/channels/%2E/read',
      '/api/v1/media/dm-icons/group%2Fwith%3Fsegments',
      '/api/v1/media/dm-icons/group%2fsegments',
      '/api/v1/media/dm-icons/group%5csegments',
      '/api/v1/channels/%252e%252e/admin/ban',
      '/api/v1/channels/%252f/admin/ban',
      '/api/v1/channels/bad%0aheader/read',
    ])('rejects unsafe path %s', (badPath) => {
      expect(() => assertSafeApiPath(badPath)).toThrow();
    });
  });

  describe('apiPath', () => {
    it('builds valid paths for UUID and alphanumeric IDs', () => {
      expect(apiPath`/api/v1/servers/${VALID_SERVER_ID}/voice/${'user-1'}/disconnect`).toBe(
        `/api/v1/servers/${VALID_SERVER_ID}/voice/user-1/disconnect`
      );
      expect(apiPath`/api/v1/e2ee/keys/${VALID_CHANNEL_ID}`).toBe(
        `/api/v1/e2ee/keys/${VALID_CHANNEL_ID}`
      );
    });

    it.each([
      '',
      '.',
      '..',
      '../../../servers/srv-1/members/victim-user/ban?reason=x&',
      'srv-1/members/@me/leave?x=',
      'foo#bar',
      'foo?bar',
      'foo%bar',
      'foo\\bar',
    ])('rejects untrusted segment %j', (segment) => {
      expect(() => apiPath`/api/v1/channels/${segment}/read`).toThrow();
    });
  });

  describe('serializeApiQuery and buildApiUrl', () => {
    it('serializes plain objects skipping null/undefined and URLSearchParams directly', () => {
      expect(serializeApiQuery(undefined)).toBe('');
      expect(serializeApiQuery({ limit: 50, before: undefined, after: null, ok: true })).toBe(
        'limit=50&ok=true'
      );
      expect(serializeApiQuery(new URLSearchParams({ q: 'hello world' }))).toBe('q=hello+world');
    });

    it('attaches structured query parameters without allowing injection in path', () => {
      const url = buildApiUrl(API_BASE, '/api/v1/users/search', { q: 'alice bob' });
      expect(url.pathname).toBe('/api/v1/users/search');
      expect(url.searchParams.get('q')).toBe('alice bob');
      expect(() => buildApiUrl(API_BASE, '/api/v1/users/search?q=raw')).toThrow();
    });
  });

  describe('apiFetch structured query and traversal refusal', () => {
    it('dispatches structured opts.query on the request URL', async () => {
      const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      await apiFetch('/api/v1/users/search', undefined, { query: { q: 'a&b=c' } });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      const parsed = new URL(url);
      expect(parsed.pathname).toBe('/api/v1/users/search');
      expect(parsed.searchParams.get('q')).toBe('a&b=c');
    });

    it('rejects raw traversal/query/fragment paths before calling fetch', async () => {
      const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        apiFetch('/api/v1/channels/../servers/srv-1/members/@me/leave?x=', { method: 'POST' })
      ).rejects.toThrow();
      await expect(
        apiFetch('/api/v1/servers/srv-1/members/@me/leave?x=', { method: 'GET' })
      ).rejects.toThrow();
      await expect(apiFetch('/api/v1/dm/conversations/abc#frag')).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('voice participant API path-injection regression tests', () => {
    it('disconnectVoiceParticipant rejects traversal payloads without calling fetch', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        disconnectVoiceParticipant(
          VALID_SERVER_ID,
          '../../../servers/srv-1/members/victim-user/ban?reason=x&'
        )
      ).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('moveVoiceParticipant rejects traversal payloads without calling fetch', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        moveVoiceParticipant(
          VALID_SERVER_ID,
          '../../../servers/srv-1/members/victim-user/ban?reason=x&',
          VALID_CHANNEL_ID
        )
      ).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('EnforcementMenuItems renders nothing and dispatches no fetch for traversal targetUserId', () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const traversalTargetUserId = '../../../servers/srv-1/members/victim-user/ban?reason=x&';

      render(
        <EnforcementMenuItems
          targetUserId={traversalTargetUserId}
          targetServerMuted={false}
          targetServerDeafened={false}
          targetIsMuted={false}
          targetIsInVoice={true}
          context={{
            type: 'server',
            serverId: VALID_SERVER_ID,
            canMute: true,
            canDeafen: true,
            canModerate: true,
          }}
          onClose={() => undefined}
        />
      );

      expect(screen.queryByText('Mute')).not.toBeInTheDocument();
      fireEvent.click(document.body);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('persisted chat store rehydration UUID validation', () => {
    it('drops planted non-UUID ids on rehydrate across serverStore, channelStore, and dmStore', async () => {
      localStorage.setItem(
        'concord-servers',
        JSON.stringify({
          state: { activeServerId: 'srv-1/members/@me/leave?x=' },
          version: 0,
        })
      );
      localStorage.setItem(
        'concord:dm-store',
        JSON.stringify({
          state: { activeConversationId: '../../servers/srv-1/members/@me/leave?x=' },
          version: 0,
        })
      );
      localStorage.setItem(
        'concord-channels',
        JSON.stringify({
          state: {
            activeChannelId: '../servers/srv-1/members/@me/leave?x=',
            currentServerId: 'not-a-uuid',
            lastChannelByServer: {
              [VALID_SERVER_ID]: VALID_CHANNEL_ID,
              bad: VALID_CHANNEL_ID,
              [VALID_CONV_ID]: '../bad',
            },
            collapsedGroups: ['uncategorized', '../bad', 'bad?key'],
          },
          version: 0,
        })
      );

      await useServerStore.persist.rehydrate();
      await useDMStore.persist.rehydrate();
      await useChannelStore.persist.rehydrate();

      expect(useServerStore.getState().activeServerId).toBeNull();
      expect(useDMStore.getState().activeConversationId).toBeNull();
      expect(useChannelStore.getState().activeChannelId).toBeNull();
      expect(useChannelStore.getState().currentServerId).toBeNull();
      expect(useChannelStore.getState().lastChannelByServer).toEqual({
        [VALID_SERVER_ID]: VALID_CHANNEL_ID,
      });
      expect(useChannelStore.getState().collapsedGroups).toEqual(['uncategorized']);
    });

    it('keeps valid UUIDs on rehydrate across all three persisted stores', async () => {
      localStorage.setItem(
        'concord-servers',
        JSON.stringify({ state: { activeServerId: VALID_SERVER_ID }, version: 0 })
      );
      localStorage.setItem(
        'concord:dm-store',
        JSON.stringify({ state: { activeConversationId: VALID_CONV_ID }, version: 0 })
      );
      localStorage.setItem(
        'concord-channels',
        JSON.stringify({
          state: {
            activeChannelId: VALID_CHANNEL_ID,
            currentServerId: VALID_SERVER_ID,
          },
          version: 0,
        })
      );

      await useServerStore.persist.rehydrate();
      await useDMStore.persist.rehydrate();
      await useChannelStore.persist.rehydrate();

      expect(useServerStore.getState().activeServerId).toBe(VALID_SERVER_ID);
      expect(useDMStore.getState().activeConversationId).toBe(VALID_CONV_ID);
      expect(useChannelStore.getState().activeChannelId).toBe(VALID_CHANNEL_ID);
      expect(useChannelStore.getState().currentServerId).toBe(VALID_SERVER_ID);
    });
  });
});

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '../../test-utils';
import { resetAllStores } from '../../helpers/store-helpers';
import { useFriendOrgStore } from '@/renderer/stores/chat/friendOrgStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { BASE_PERMISSIONS, ADMIN_PERMISSIONS } from '@/renderer/utils/policy/permissions';
import { parseCreationOptions, sanitizeCreationOptions } from '@/renderer/utils/webauthnOptions';
import {
  isSafeRelativeMediaPath,
  mediaUrl,
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import { MediaURL } from '@/renderer/types/ws-events';
import type { Channel } from '@/renderer/types/chat';

const mockMove = vi.fn().mockResolvedValue({ ok: true });
vi.mock('@/renderer/services/voice/voiceParticipantApi', () => ({
  moveVoiceParticipant: (...args: unknown[]) => mockMove(...args),
  disconnectVoiceParticipant: vi.fn(),
}));

import ChannelList from '@/renderer/components/Channels/ChannelList';
import WebAuthnPrompt from '@/renderer/components/Auth/WebAuthnPrompt';

const SERVER_ID = 'server-1';
const SOURCE_VC = 'voice-source';
const TARGET_VC = 'voice-target';
const PARTICIPANT_MIME = 'application/concord-voice-participant';

const sourceVoice: Channel = {
  id: SOURCE_VC,
  server_id: SERVER_ID,
  name: 'Source Voice',
  type: 'voice',
  position: 0,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};
const targetVoice: Channel = {
  id: TARGET_VC,
  server_id: SERVER_ID,
  name: 'Target Voice',
  type: 'voice',
  position: 1,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

function makeDataTransfer(seed: Record<string, string> = {}) {
  const store: Record<string, string> = { ...seed };
  return {
    dropEffect: 'none',
    effectAllowed: 'none',
    get types() {
      return Object.keys(store);
    },
    setData: (type: string, val: string) => {
      store[type] = val;
    },
    getData: (type: string) => store[type] ?? '',
    setDragImage: vi.fn(),
  } as unknown as DataTransfer;
}

describe('IPC and UI edge cases', () => {
  const mockCreate = vi.fn();

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'credentials', {
      value: { create: mockCreate, get: vi.fn() },
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    resetRuntimeServerBase();
  });

  describe('friendOrgStore.removeFriend', () => {
    it('removes only the specified friend without wiping other members', () => {
      const catId = useFriendOrgStore.getState().createCategory('Squad', '', null);
      useFriendOrgStore.getState().assignFriend('u-1', catId);
      useFriendOrgStore.getState().assignFriend('u-2', catId);

      useFriendOrgStore.getState().removeFriend('u-1');

      const cat = useFriendOrgStore.getState().categories.find((c) => c.id === catId);
      expect(cat?.memberIds).toEqual(['u-2']);
    });
  });

  describe('ChannelList participant drop binding', () => {
    function seedSidebar(perms: bigint = ADMIN_PERMISSIONS, selfId = 'user-self') {
      useServerStore.setState({ activeServerId: SERVER_ID });
      useUserStore.setState({ user: { id: selfId, username: 'me' } as never });
      usePermissionStore.setState({ serverPermissions: { [SERVER_ID]: perms } });
      useChannelStore.setState({
        channels: [sourceVoice, targetVoice],
        channelGroups: [],
        isLoading: false,
        error: null,
        fetchChannels: vi.fn() as unknown as (id: string) => Promise<void>,
        clearChannels: vi.fn() as unknown as () => void,
      });
      useVoiceStore.setState({
        channelVoiceMembers: {
          [SOURCE_VC]: [
            {
              userId: 'user-target',
              username: 'target',
              displayName: 'Target User',
              isMuted: false,
              serverMuted: false,
              serverDeafened: false,
            },
          ],
        },
      });
    }

    const renderList = () =>
      render(
        <ChannelList
          onContextMenu={vi.fn()}
          onEmptyContextMenu={vi.fn()}
          onCategoryContextMenu={vi.fn()}
        />
      );

    it('rejects a forged external drop when no in-window drag occurred', () => {
      seedSidebar();
      renderList();
      const dt = makeDataTransfer({
        [PARTICIPANT_MIME]: JSON.stringify({
          participantUserId: 'user-victim',
          sourceChannelId: SOURCE_VC,
          sourceServerId: SERVER_ID,
        }),
      });
      const targetRow = screen.getByText('Target Voice').closest('.channel-item')!;
      fireEvent.drop(targetRow, { dataTransfer: dt });
      expect(mockMove).not.toHaveBeenCalled();
    });

    it('rejects a drop whose transferred payload mismatches the in-window drag', () => {
      seedSidebar();
      renderList();
      const dt = makeDataTransfer();
      fireEvent.dragStart(screen.getByText('Target User'), { dataTransfer: dt });
      dt.setData(
        PARTICIPANT_MIME,
        JSON.stringify({
          participantUserId: 'user-other',
          sourceChannelId: SOURCE_VC,
          sourceServerId: SERVER_ID,
        })
      );
      const targetRow = screen.getByText('Target Voice').closest('.channel-item')!;
      fireEvent.drop(targetRow, { dataTransfer: dt });
      expect(mockMove).not.toHaveBeenCalled();
    });

    it('rejects a drop when MOVE_MEMBERS permission is revoked before drop', () => {
      seedSidebar(ADMIN_PERMISSIONS, 'user-mod');
      renderList();
      const dt = makeDataTransfer();
      fireEvent.dragStart(screen.getByText('Target User'), { dataTransfer: dt });
      usePermissionStore.setState({ serverPermissions: { [SERVER_ID]: BASE_PERMISSIONS } });
      const targetRow = screen.getByText('Target Voice').closest('.channel-item')!;
      fireEvent.drop(targetRow, { dataTransfer: dt });
      expect(mockMove).not.toHaveBeenCalled();
    });
  });

  describe('WebAuthn creation option RP binding', () => {
    const validRaw = {
      publicKey: {
        challenge: 'AQIDBA',
        rp: { id: 'homelab.lan', name: 'Homelab' },
        user: { id: 'BQYHCA', name: 'alice', displayName: 'Alice' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        extensions: { appid: 'https://evil.example' },
        extraField: 'dropped',
      },
    };

    it('accepts matching RP, strips extensions/unknown keys, and supports official mapping', () => {
      const parsed = parseCreationOptions(validRaw, 'https://homelab.lan');
      expect(parsed.rp.id).toBe('homelab.lan');
      expect('extensions' in parsed).toBe(false);
      expect('extraField' in parsed).toBe(false);

      const official = parseCreationOptions(
        {
          publicKey: {
            ...validRaw.publicKey,
            rp: { id: 'concordvoice.chat', name: 'Concord' },
          },
        },
        'https://api.concordvoice.chat'
      );
      expect(official.rp.id).toBe('concordvoice.chat');
    });

    it('rejects foreign RP id and oversized excludeCredentials', () => {
      expect(() => parseCreationOptions(validRaw, 'https://other.example')).toThrow(
        /another server/
      );

      const tooManyCreds = Array.from({ length: 65 }, (_, i) => ({
        type: 'public-key' as const,
        id: `cred-${i}`,
      }));
      expect(() =>
        parseCreationOptions(
          { publicKey: { ...validRaw.publicKey, excludeCredentials: tooManyCreds } },
          'https://homelab.lan'
        )
      ).toThrow(/invalid WebAuthn options/);
    });

    it('blocks WebAuthnPrompt from calling credentials.create for a foreign RP', async () => {
      const onError = vi.fn();
      const opts = {
        challenge: new ArrayBuffer(16),
        rp: { id: 'evil.example', name: 'Evil' },
        user: { id: new ArrayBuffer(8), name: 'alice', displayName: 'Alice' },
        pubKeyCredParams: [{ type: 'public-key' as const, alg: -7 }],
        extensions: { credProps: true },
      } as PublicKeyCredentialCreationOptions;

      expect(() => sanitizeCreationOptions(opts, 'http://localhost:8080')).toThrow(
        /another server/
      );

      render(<WebAuthnPrompt creationOptions={opts} onSuccess={vi.fn()} onError={onError} />);
      await waitFor(() =>
        expect(onError).toHaveBeenCalledWith(expect.stringMatching(/another server/))
      );
      expect(mockCreate).not.toHaveBeenCalled();
    });
  });

  describe('relative media path allowlisting', () => {
    it('rejects non-media leading-slash paths, queries, fragments, and traversal', () => {
      setRuntimeServerBase('https://homelab.lan');
      const badPaths = [
        '/api/v1/auth/logout',
        '/api/v1/users/me?x=1',
        '/api/v1/media/avatars/abc?foo=bar',
        '/api/v1/media/avatars/abc#frag',
        '/api/v1/media/../auth/logout',
        '/api/v1/media/%2e%2e/auth/logout',
        '/api/v1/media//avatars/abc',
        '//evil.example/avatar.png',
      ];
      for (const bad of badPaths) {
        expect(isSafeRelativeMediaPath(bad), bad).toBe(false);
        expect(mediaUrl(bad), bad).toBeUndefined();
        expect(MediaURL.safeParse(bad).success, bad).toBe(false);
      }

      expect(
        isSafeRelativeMediaPath('/api/v1/media/avatars/11111111-1111-4111-8111-111111111111')
      ).toBe(true);
      expect(mediaUrl('/api/v1/media/avatars/abc.png')).toBe(
        'https://homelab.lan/api/v1/media/avatars/abc.png'
      );
      expect(mediaUrl('https://cdn.example/avatar.png')).toBe('https://cdn.example/avatar.png');
      expect(mediaUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
      expect(mediaUrl('blob:app://concord/avatar')).toBe('blob:app://concord/avatar');
      expect(MediaURL.safeParse('/api/v1/media/avatars/abc.png').success).toBe(true);
    });
  });
});

// @vitest-environment node
/** A pending key request is served only for a user who is in the conversation. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  exportPublicKey,
  generateChannelKey,
  wrapChannelKey,
} from '@/renderer/utils/crypto/crypto';
import { generateRegistrationKeys } from '../../helpers/legacyKeys';
import { e2eeService } from '@/renderer/services/e2ee/e2eeService';
import { checkPendingKeyMembership } from '@/renderer/services/e2ee/pendingKeyMembership';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import type { Channel } from '@/renderer/types/chat';
import { useMemberStore, type ServerMember } from '@/renderer/stores/chat/memberStore';
import { useDMStore, type DMConversation } from '@/renderer/stores/chat/dmStore';

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn(),
  safeJson: async (res: { json: () => Promise<unknown> }) => res.json(),
  API_BASE: 'http://localhost:8080',
}));

// The real stores need a DOM; the membership check reads only these fields.
vi.mock('@/renderer/stores/chat/channelStore', async () => {
  const { create } = await import('zustand');
  return { useChannelStore: create(() => ({ channels: [], channelIdsByServer: {} })) };
});
vi.mock('@/renderer/stores/chat/dmStore', async () => {
  const { create } = await import('zustand');
  return { useDMStore: create(() => ({ conversations: [] })) };
});

import { apiFetch } from '@/renderer/services/system/apiClient';

const PENDING = '/api/v1/e2ee/pending-keys';
const CHANNEL = '/api/v1/channels/conv-1';
const MEMBERS = '/api/v1/servers/server-1/members';
const DM = '/api/v1/dm/conversations/conv-1';

const reply = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, headers: new Headers(), json: async () => body }) as Response;
const members = (...ids: string[]) => ({ members: ids.map((user_id) => ({ user_id })) });
const dm = (...ids: string[]) => ({
  conversation: { participants: ids.map((user_id) => ({ user_id })) },
});

describe('pending key request membership', () => {
  let keys: Awaited<ReturnType<typeof generateRegistrationKeys>>;
  let publicKey: string;
  let wrappedKey: string;
  let requests: Array<{ user_id: string; channel_id: string }>;
  /** Replies for the lookup endpoints; a missing one answers 404. */
  let lookups: Record<string, () => Response>;

  const paths = () => vi.mocked(apiFetch).mock.calls.map(([path]) => String(path));
  const count = (path: string) => paths().filter((called) => called === path).length;
  const uploadedTo = () =>
    vi
      .mocked(apiFetch)
      .mock.calls.filter(([, init]) => init?.method === 'POST')
      .flatMap(([, init]) => Object.keys(JSON.parse(String(init?.body)).wrapped_keys));
  const servedNobody = () => {
    expect(paths().some((path) => path.endsWith('/public-key'))).toBe(false);
    expect(paths().some((path) => path.startsWith('/api/v1/e2ee/keys/'))).toBe(false);
  };

  beforeAll(async () => {
    keys = await generateRegistrationKeys('TestPassword123!');
    publicKey = await exportPublicKey(keys.publicKey);
    wrappedKey = await wrapChannelKey(await generateChannelKey(), keys.publicKey);
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    e2eeService.clearKeys();
    await e2eeService.initialize(
      'TestPassword123!',
      keys.wrappedPrivateKey,
      keys.keyDerivationSalt
    );

    requests = [{ user_id: 'recipient', channel_id: 'conv-1' }];
    lookups = {};
    vi.mocked(apiFetch).mockReset();
    vi.mocked(apiFetch).mockImplementation(async (path, init) => {
      const url = String(path);
      if (url === PENDING) return reply({ pending_requests: requests });
      if (url.endsWith('/public-key')) return reply({ public_key: publicKey, key_version: 1 });
      if (url.startsWith('/api/v1/e2ee/keys/')) {
        return init?.method === 'POST'
          ? reply({})
          : reply({ key: { wrapped_key: wrappedKey, key_version: 1 } });
      }
      return lookups[url]?.() ?? reply({}, 404);
    });
    useChannelStore.setState({ channels: [], channelIdsByServer: {} });
    useDMStore.setState({ conversations: [] });
  });

  afterEach(() => {
    e2eeService.clearKeys();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const knowChannel = () =>
    useChannelStore.setState({ channelIdsByServer: { 'server-1': ['conv-1'] } });
  const knowDM = (...ids: string[]) =>
    useDMStore.setState({
      conversations: [
        { id: 'conv-1', participants: ids.map((userId) => ({ userId })) },
      ] as unknown as DMConversation[],
    });

  it('serves a channel member and a DM participant', async () => {
    knowChannel();
    lookups[MEMBERS] = () => reply(members('recipient'));
    await e2eeService.processPendingKeyRequests();
    expect(uploadedTo()).toEqual(['recipient']);

    useChannelStore.setState({ channelIdsByServer: {} });
    knowDM('recipient');
    lookups[DM] = () => reply(dm('recipient'));
    await e2eeService.processPendingKeyRequests();
    expect(uploadedTo()).toEqual(['recipient', 'recipient']);
    expect(count(CHANNEL)).toBe(0);
  });

  it.each([
    [
      'a known channel',
      () => {
        knowChannel();
        lookups[MEMBERS] = () => reply(members('someone-else'));
      },
    ],
    [
      'a DM they have left, though the loaded list still names them',
      () => {
        knowDM('someone-else', 'recipient');
        lookups[DM] = () => reply(dm('someone-else'));
      },
    ],
    [
      'a channel the client has not opened',
      () => {
        lookups[CHANNEL] = () => reply({ channel: { server_id: 'server-1' } });
        lookups[MEMBERS] = () => reply(members('someone-else'));
      },
    ],
    [
      'a server this account has left',
      () => {
        knowChannel();
        lookups[MEMBERS] = () => reply({}, 403);
      },
    ],
    ['a conversation this account cannot see', () => {}],
  ])('refuses a user outside %s and does not retry', async (_, arrange) => {
    arrange();
    await e2eeService.processPendingKeyRequests();
    servedNobody();

    await vi.advanceTimersByTimeAsync(120_000);
    expect(count(PENDING)).toBe(1);
  });

  it.each([
    [
      'joined a known DM after it loaded',
      () => {
        knowDM('someone-else');
        lookups[DM] = () => reply(dm('someone-else', 'recipient'));
      },
    ],
    [
      'is in a DM that is hidden from the list',
      () => {
        lookups[DM] = () => reply(dm('recipient'));
      },
    ],
  ])('serves a recipient who %s', async (_, arrange) => {
    arrange();
    await e2eeService.processPendingKeyRequests();
    expect(uploadedTo()).toEqual(['recipient']);
  });

  it('fetches a member list once per sweep, and serves the rest after a refusal', async () => {
    knowChannel();
    requests = [
      { user_id: 'outsider', channel_id: 'conv-1' },
      { user_id: 'recipient', channel_id: 'conv-1' },
    ];
    lookups[MEMBERS] = () => reply(members('recipient'));
    await e2eeService.processPendingKeyRequests();
    expect(uploadedTo()).toEqual(['recipient']);
    expect(count(MEMBERS)).toBe(1);

    await e2eeService.processPendingKeyRequests();
    expect(count(MEMBERS)).toBe(2);
  });

  it.each([
    ['a server error', () => reply({}, 500)],
    ['an expired session', () => reply({}, 401)],
    ['a rate limit', () => reply({}, 429)],
    ['a malformed member list', () => reply({ members: 'x' })],
    [
      'a network failure',
      () => {
        throw new TypeError('network unavailable');
      },
    ],
  ])('serves nobody after %s, then retries', async (_, failure) => {
    knowChannel();
    lookups[MEMBERS] = failure;
    await e2eeService.processPendingKeyRequests();
    servedNobody();

    lookups[MEMBERS] = () => reply(members('recipient'));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(uploadedTo()).toEqual(['recipient']));
  });

  it.each([
    ['a server error', () => reply({}, 500)],
    ['a rate limit', () => reply({}, 429)],
    ['no server id', () => reply({ channel: {} })],
  ])('retries when the channel lookup returns %s', async (_, failure) => {
    lookups[CHANNEL] = failure;
    await e2eeService.processPendingKeyRequests();
    servedNobody();
    expect(count(DM)).toBe(0);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(count(PENDING)).toBe(2);
  });

  it('uploads nothing when a member is removed after the list was read, and checks again', async () => {
    knowChannel();
    requests = [
      { user_id: 'first', channel_id: 'conv-1' },
      { user_id: 'recipient', channel_id: 'conv-1' },
    ];
    lookups[MEMBERS] = () => reply(members('first', 'recipient'));
    const answer = vi.mocked(apiFetch).getMockImplementation()!;
    let removed = false;
    const sent: string[][] = [];
    vi.mocked(apiFetch).mockImplementation(async (path, init, options) => {
      if (init?.method === 'POST') {
        if (!removed) {
          // The removal rotates the key while the real apiFetch prepares the send.
          removed = true;
          lookups[MEMBERS] = () => reply(members('first'));
          e2eeService.invalidateChannelKey('conv-1');
        }
        options?.assertBeforeDispatch?.();
        sent.push(Object.keys(JSON.parse(String(init.body)).wrapped_keys));
      }
      return answer(path, init);
    });

    await e2eeService.processPendingKeyRequests();
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(sent).toEqual([['first']]));
    expect(count(MEMBERS)).toBe(2);
  });

  const uploads = () =>
    vi
      .mocked(apiFetch)
      .mock.calls.filter(([, init]) => init?.method === 'POST')
      .map(([path, init]) => ({
        path: String(path),
        body: JSON.parse(String(init?.body)) as {
          wrapped_keys: Record<string, string>;
          wrapped_key_versions: Record<string, number>;
          key_fingerprint: string;
          key_version?: number;
        },
      }));

  it('serves a full group with one upload per requested version', async () => {
    const others = Array.from({ length: 24 }, (_, index) => `user-${index}`);
    knowDM(...others);
    lookups[DM] = () => reply(dm(...others));
    requests = [
      ...others.map((user_id) => ({ user_id, channel_id: 'conv-1', key_version: 1 })),
      { user_id: 'outsider', channel_id: 'conv-1', key_version: 1 },
      { user_id: 'user-0', channel_id: 'conv-1', key_version: 2 },
    ];
    const answer = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (path, init) =>
      String(path) === '/api/v1/e2ee/keys/conv-1?version=2'
        ? reply({ key: { wrapped_key: wrappedKey, key_version: 2 } })
        : answer(path, init)
    );

    await e2eeService.processPendingKeyRequests();

    const [full, second, ...rest] = uploads();
    expect(rest).toEqual([]);
    expect(full.path).toBe('/api/v1/e2ee/keys/conv-1');
    expect(Object.keys(full.body.wrapped_keys)).toEqual(others);
    expect(Object.keys(full.body.wrapped_key_versions)).toEqual(others);
    expect(full.body.key_version).toBe(1);
    expect(Object.keys(second.body.wrapped_keys)).toEqual(['user-0']);
    expect(second.body.key_version).toBe(2);
    expect(count(DM)).toBe(1);
  });

  it('sends the recipients already checked when a public key read is rate limited', async () => {
    knowDM('first', 'second', 'third');
    lookups[DM] = () => reply(dm('first', 'second', 'third'));
    requests = ['first', 'second', 'third'].map((user_id) => ({ user_id, channel_id: 'conv-1' }));
    const answer = vi.mocked(apiFetch).getMockImplementation()!;
    let limited = true;
    vi.mocked(apiFetch).mockImplementation(async (path, init) =>
      limited && String(path) === '/api/v1/users/second/public-key'
        ? reply({}, 429)
        : answer(path, init)
    );

    await e2eeService.processPendingKeyRequests();
    expect(uploadedTo()).toEqual(['first']);
    // The request names no version. The upload still names the key's epoch, so the
    // server can refuse a key that has been replaced.
    expect(uploads()[0].body.key_version).toBe(1);
    expect(count('/api/v1/users/third/public-key')).toBe(0);

    // Backed off: a new signal starts nothing until the timer fires.
    await e2eeService.processPendingKeyRequests();
    expect(count(PENDING)).toBe(1);

    limited = false;
    requests = requests.slice(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(uploadedTo()).toEqual(['first', 'second', 'third']));
    expect(uploads()).toHaveLength(2);
  });

  it('sends nothing when the key changes between two wraps, then starts again', async () => {
    knowDM('first', 'second');
    lookups[DM] = () => reply(dm('first', 'second'));
    requests = ['first', 'second'].map((user_id) => ({ user_id, channel_id: 'conv-1' }));
    let wraps = 0;
    vi.spyOn(
      e2eeService as unknown as {
        wrapKeyForMemberWithFingerprint: () => Promise<unknown>;
      },
      'wrapKeyForMemberWithFingerprint'
    ).mockImplementation(async () => {
      wraps += 1;
      return {
        wrappedKey: `wrap-${wraps}`,
        keyFingerprint: wraps === 1 ? 'old' : 'new',
        keyVersion: 1,
      };
    });

    await e2eeService.processPendingKeyRequests();
    expect(uploads()).toEqual([]);

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() =>
      expect(uploads().map(({ body }) => [body.key_fingerprint, body.wrapped_keys])).toEqual([
        ['new', { first: 'wrap-3', second: 'wrap-4' }],
      ])
    );
  });

  it('fetches the newest key and starts again when the server has replaced the cached one', async () => {
    knowDM('first', 'second');
    lookups[DM] = () => reply(dm('first', 'second'));
    requests = ['first', 'second'].map((user_id) => ({ user_id, channel_id: 'conv-1' }));
    await e2eeService.getChannelKey('conv-1');

    // The key rotates while this device is away.
    const answer = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (path, init) => {
      if (String(path) !== '/api/v1/e2ee/keys/conv-1') return answer(path, init);
      if (init?.method !== 'POST') {
        return reply({ key: { wrapped_key: wrappedKey, key_version: 2 } });
      }
      return JSON.parse(String(init.body)).key_version === 2
        ? reply({})
        : reply({ current_version: 2 }, 409);
    });

    await e2eeService.processPendingKeyRequests();
    expect(uploads().map(({ body }) => body.key_version)).toEqual([1]);

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(uploads().map(({ body }) => body.key_version)).toEqual([1, 2]));
    expect(Object.keys(uploads()[1].body.wrapped_keys)).toEqual(['first', 'second']);
  });

  it('stops at a rate-limited upload', async () => {
    knowDM('first');
    lookups[DM] = () => reply(dm('first'));
    requests = [
      { user_id: 'first', channel_id: 'conv-1', key_version: 1 },
      { user_id: 'first', channel_id: 'conv-1' },
    ];
    const answer = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (path, init) =>
      init?.method === 'POST' ? reply({}, 429) : answer(path, init)
    );
    await e2eeService.processPendingKeyRequests();
    await e2eeService.processPendingKeyRequests();
    expect(uploads()).toHaveLength(1);
    expect(count(PENDING)).toBe(1);
  });

  it('stops the sweep and backs off when a member lookup is rate limited', async () => {
    useChannelStore.setState({
      channelIdsByServer: { 'server-1': ['conv-1'], 'server-2': ['conv-2'] },
    });
    requests = [
      { user_id: 'recipient', channel_id: 'conv-1' },
      { user_id: 'recipient', channel_id: 'conv-2' },
    ];
    lookups[MEMBERS] = () => reply({}, 429);
    await e2eeService.processPendingKeyRequests();
    await e2eeService.processPendingKeyRequests();
    expect(count('/api/v1/servers/server-2/members')).toBe(0);
    expect(count(PENDING)).toBe(1);
  });

  it('retries when the DM lookup fails', async () => {
    knowDM();
    lookups[DM] = () => reply({ conversation: { participants: 'x' } });
    await e2eeService.processPendingKeyRequests();
    servedNobody();

    lookups[DM] = () => reply(dm('recipient'));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(uploadedTo()).toEqual(['recipient']));
  });

  it('ignores a loaded server member list that still names someone who left', async () => {
    useChannelStore.setState({
      channels: [{ id: 'conv-1', server_id: 'server-1' }] as Channel[],
    });
    useMemberStore.setState({
      membersServerId: 'server-1',
      members: [{ user_id: 'recipient' }] as ServerMember[],
    });
    lookups[MEMBERS] = () => reply(members('someone-else'));
    await e2eeService.processPendingKeyRequests();
    servedNobody();
    expect(count(MEMBERS)).toBe(1);
    expect(count(CHANNEL)).toBe(0);
  });

  it('sends no lookup when the session ends before the first', async () => {
    let ended = false;
    const isCurrent = () => !ended;
    const check = checkPendingKeyMembership('conv-1', 'recipient', new Map(), isCurrent);
    ended = true;
    await expect(check).resolves.toBe('unavailable');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends no second lookup when the session ends during the first', async () => {
    lookups[CHANNEL] = () => {
      e2eeService.clearKeys();
      return reply({ channel: { server_id: 'server-1' } });
    };
    await e2eeService.processPendingKeyRequests();
    expect(count(CHANNEL)).toBe(1);
    expect(count(MEMBERS)).toBe(0);
    servedNobody();
  });

  it('stops when the session ends during the check', async () => {
    knowChannel();
    lookups[MEMBERS] = () => {
      e2eeService.clearKeys();
      return reply(members('recipient'));
    };
    await e2eeService.processPendingKeyRequests();
    servedNobody();
  });
});

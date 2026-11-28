// Voice any-rank (Security#71): the store records `voice_any_rank` from the role
// list and from both override list GETs, and reads one target's effective
// permissions from `overrides/effective`.
//
// Bitfields travel as decimal strings only. 60129542144 is bits 33-35
// (2^33 + 2^34 + 2^35), above 2^32 where a Number-based decode would drift.
import { http, HttpResponse } from 'msw';
import {
  effectivePermissionsKey,
  usePermissionStore,
  type OverrideScope,
  type OverrideTarget,
} from '@/renderer/stores/chat/permissionStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { resetAllStores } from '../../helpers/store-helpers';
import { server } from '../../mocks/server';

const API_BASE = 'http://localhost:8080';

const BITS_33_35 = '60129542144';
const BIT_33 = '8589934592';

const channelScope: OverrideScope = { kind: 'channel', id: 'ch-1' };
const categoryScope: OverrideScope = { kind: 'category', id: 'cat-1' };
const roleTarget: OverrideTarget = { type: 'role', id: 'role-1' };

const CHANNEL_EFFECTIVE = `${API_BASE}/api/v1/channels/ch-1/overrides/effective`;
const CATEGORY_EFFECTIVE = `${API_BASE}/api/v1/categories/cat-1/overrides/effective`;

const state = () => usePermissionStore.getState();
const readEffective = (scope: OverrideScope = channelScope, target: OverrideTarget = roleTarget) =>
  state().fetchEffectivePermissions(scope, target);
const entry = (scope: OverrideScope = channelScope, target: OverrideTarget = roleTarget) =>
  state().effectivePermissions[effectivePermissionsKey(scope, target)];

const okBody = (without: string, withOverride: string, ignored = false) => ({
  without_override: without,
  with_override: withOverride,
  overrides_ignored: ignored,
});

/** A promise settled from outside. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * Answers the effective read per request number (1-based). An answer with a
 * `hold` waits for it before replying. `received[n]` settles once request n
 * reached the server, so a test can act while it is in flight. Requests past
 * the script repeat its last answer.
 */
function scriptEffective(
  url: string,
  answers: Array<{ body: unknown; hold?: Promise<void> }>
): { requests: () => number; received: Array<Promise<void>> } {
  const arrivals = answers.map(() => deferred());
  let calls = 0;
  server.use(
    http.get(url, async () => {
      const index = Math.min(calls, answers.length - 1);
      calls += 1;
      arrivals[index].resolve();
      const answer = answers[index];
      if (answer.hold) await answer.hold;
      return HttpResponse.json(answer.body as Record<string, unknown>);
    })
  );
  return { requests: () => calls, received: arrivals.map((a) => a.promise) };
}

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

beforeEach(() => {
  resetAllStores();
  useAuthStore.getState().beginAuthLifecycle('token-a', 'session-a');
  state().reset();
});

describe('fetchRoles records capabilities.voice_any_rank', () => {
  const rolesFor = (serverId: string, capabilities?: unknown) =>
    http.get(`${API_BASE}/api/v1/servers/${serverId}/roles`, () =>
      HttpResponse.json({ roles: [], ...(capabilities === undefined ? {} : { capabilities }) })
    );

  it('starts empty', () => {
    expect(state().roleVoiceAnyRank).toEqual({});
  });

  it('stores true when the response advertises it', async () => {
    server.use(rolesFor('srv-1', { voice_any_rank: true }));
    await state().fetchRoles('srv-1');
    expect(state().roleVoiceAnyRank).toEqual({ 'srv-1': true });
  });

  it('clears the flag when a later response lacks it', async () => {
    server.use(rolesFor('srv-1', { voice_any_rank: true }));
    await state().fetchRoles('srv-1');
    server.use(rolesFor('srv-1'));
    await state().fetchRoles('srv-1');
    expect(state().roleVoiceAnyRank).toEqual({});
  });

  it('clears the flag when a later response sends capabilities without it', async () => {
    server.use(rolesFor('srv-1', { voice_any_rank: true }));
    await state().fetchRoles('srv-1');
    server.use(rolesFor('srv-1', { channel_scoped_management: true }));
    await state().fetchRoles('srv-1');
    expect(state().roleVoiceAnyRank).toEqual({});
  });

  it.each([
    ['false', false],
    ['the string "true"', 'true'],
    ['the number 1', 1],
    ['an object', {}],
    ['null', null],
  ])('records nothing for %s', async (_label, value) => {
    server.use(rolesFor('srv-1', { voice_any_rank: value }));
    await state().fetchRoles('srv-1');
    expect(state().roleVoiceAnyRank).toEqual({});
  });

  it('keeps each server apart', async () => {
    server.use(rolesFor('srv-1', { voice_any_rank: true }), rolesFor('srv-2', {}));
    await state().fetchRoles('srv-1');
    await state().fetchRoles('srv-2');
    expect(state().roleVoiceAnyRank).toEqual({ 'srv-1': true });

    server.use(rolesFor('srv-2', { voice_any_rank: true }), rolesFor('srv-1'));
    await state().fetchRoles('srv-2');
    expect(state().roleVoiceAnyRank).toEqual({ 'srv-1': true, 'srv-2': true });
    await state().fetchRoles('srv-1');
    expect(state().roleVoiceAnyRank).toEqual({ 'srv-2': true });
  });

  it('leaves the flag alone when the request fails', async () => {
    server.use(rolesFor('srv-1', { voice_any_rank: true }));
    await state().fetchRoles('srv-1');
    server.use(
      http.get(
        `${API_BASE}/api/v1/servers/srv-1/roles`,
        () => new HttpResponse(null, { status: 500 })
      )
    );
    await state().fetchRoles('srv-1');
    expect(state().roleVoiceAnyRank).toEqual({ 'srv-1': true });
  });
});

describe('override list GETs record overrideCapabilities', () => {
  const channelList = (capabilities?: unknown) =>
    http.get(`${API_BASE}/api/v1/channels/ch-1/overrides`, () =>
      HttpResponse.json({ overrides: [], ...(capabilities === undefined ? {} : { capabilities }) })
    );
  const categoryList = (capabilities?: unknown) =>
    http.get(`${API_BASE}/api/v1/categories/cat-1/overrides`, () =>
      HttpResponse.json({ overrides: [], ...(capabilities === undefined ? {} : { capabilities }) })
    );

  it('starts empty', () => {
    expect(state().overrideCapabilities).toEqual({});
  });

  it('records both flags for a channel under its id', async () => {
    server.use(channelList({ voice_any_rank: true, effective_permissions: true }));
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCapabilities).toEqual({
      'ch-1': { voiceAnyRank: true, effectivePermissions: true },
    });
  });

  it('records both flags for a category under category:<id>', async () => {
    server.use(categoryList({ voice_any_rank: true, effective_permissions: true }));
    await state().fetchCategoryOverrides('cat-1');
    expect(state().overrideCapabilities).toEqual({
      'category:cat-1': { voiceAnyRank: true, effectivePermissions: true },
    });
  });

  it('records each flag on its own', async () => {
    server.use(
      channelList({ voice_any_rank: true }),
      categoryList({ effective_permissions: true })
    );
    await state().fetchChannelOverrides('ch-1');
    await state().fetchCategoryOverrides('cat-1');
    expect(state().overrideCapabilities).toEqual({
      'ch-1': { voiceAnyRank: true, effectivePermissions: false },
      'category:cat-1': { voiceAnyRank: false, effectivePermissions: true },
    });
  });

  it('replaces a channel entry with false when a later response lacks the flags', async () => {
    server.use(channelList({ voice_any_rank: true, effective_permissions: true }));
    await state().fetchChannelOverrides('ch-1');
    server.use(channelList());
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCapabilities['ch-1']).toEqual({
      voiceAnyRank: false,
      effectivePermissions: false,
    });
  });

  it('replaces a category entry with false when a later response lacks the flags', async () => {
    server.use(categoryList({ voice_any_rank: true, effective_permissions: true }));
    await state().fetchCategoryOverrides('cat-1');
    server.use(categoryList({}));
    await state().fetchCategoryOverrides('cat-1');
    expect(state().overrideCapabilities['category:cat-1']).toEqual({
      voiceAnyRank: false,
      effectivePermissions: false,
    });
  });

  it('treats a non-boolean truthy flag as false', async () => {
    server.use(channelList({ voice_any_rank: 'true', effective_permissions: 1 }));
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCapabilities['ch-1']).toEqual({
      voiceAnyRank: false,
      effectivePermissions: false,
    });
  });

  it('leaves the entry alone when the list request fails', async () => {
    server.use(channelList({ voice_any_rank: true, effective_permissions: true }));
    await state().fetchChannelOverrides('ch-1');
    server.use(
      http.get(
        `${API_BASE}/api/v1/channels/ch-1/overrides`,
        () => new HttpResponse(null, { status: 500 })
      )
    );
    await state().fetchChannelOverrides('ch-1');
    expect(state().overrideCapabilities['ch-1']).toEqual({
      voiceAnyRank: true,
      effectivePermissions: true,
    });
  });

  it('is not touched by fetchChannelPermissions', async () => {
    server.use(channelList({ voice_any_rank: true, effective_permissions: true }));
    await state().fetchChannelOverrides('ch-1');
    const before = state().overrideCapabilities;

    server.use(
      http.get(`${API_BASE}/api/v1/channels/ch-1/permissions`, () =>
        HttpResponse.json({
          permissions: '8',
          capabilities: { voice_any_rank: false, effective_permissions: false },
        })
      )
    );
    await state().fetchChannelPermissions('ch-1');

    expect(state().channelPermissions['ch-1']).toBe(8n);
    expect(state().overrideCapabilities).toBe(before);
    expect(state().overrideCapabilities['ch-1']).toEqual({
      voiceAnyRank: true,
      effectivePermissions: true,
    });
  });

  it('does not create an entry from fetchChannelPermissions', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/channels/ch-1/permissions`, () =>
        HttpResponse.json({
          permissions: '8',
          capabilities: { voice_any_rank: true, effective_permissions: true },
        })
      )
    );
    await state().fetchChannelPermissions('ch-1');
    expect(state().overrideCapabilities).toEqual({});
  });
});

describe('fetchEffectivePermissions', () => {
  describe('success', () => {
    it('decodes exact bigints, including a bit-33+ value', async () => {
      server.use(
        http.get(CHANNEL_EFFECTIVE, () => HttpResponse.json(okBody(BITS_33_35, BIT_33, true)))
      );
      await readEffective();
      expect(entry()).toEqual({
        status: 'ok',
        without: 60129542144n,
        with: 8589934592n,
        overridesIgnored: true,
      });
    });

    it('stores overrides_ignored false as false', async () => {
      server.use(http.get(CHANNEL_EFFECTIVE, () => HttpResponse.json(okBody('0', '1024', false))));
      await readEffective();
      expect(entry()).toEqual({
        status: 'ok',
        without: 0n,
        with: 1024n,
        overridesIgnored: false,
      });
    });

    it('requests the channel path with target_type and target_id', async () => {
      let url: URL | undefined;
      server.use(
        http.get(CHANNEL_EFFECTIVE, ({ request }) => {
          url = new URL(request.url);
          return HttpResponse.json(okBody('1', '2'));
        })
      );
      await readEffective(channelScope, { type: 'role', id: 'role-1' });
      expect(url?.pathname).toBe('/api/v1/channels/ch-1/overrides/effective');
      expect(url?.searchParams.get('target_type')).toBe('role');
      expect(url?.searchParams.get('target_id')).toBe('role-1');
    });

    it('requests the category path with target_type and target_id', async () => {
      let url: URL | undefined;
      server.use(
        http.get(CATEGORY_EFFECTIVE, ({ request }) => {
          url = new URL(request.url);
          return HttpResponse.json(okBody('1', '2'));
        })
      );
      await readEffective(categoryScope, { type: 'user', id: 'user-9' });
      expect(url?.pathname).toBe('/api/v1/categories/cat-1/overrides/effective');
      expect(url?.searchParams.get('target_type')).toBe('user');
      expect(url?.searchParams.get('target_id')).toBe('user-9');
      expect(state().effectivePermissions['category:cat-1|user:user-9']?.status).toBe('ok');
    });

    it('encodes the target id in the query string', async () => {
      let url: URL | undefined;
      server.use(
        http.get(CHANNEL_EFFECTIVE, ({ request }) => {
          url = new URL(request.url);
          return HttpResponse.json(okBody('1', '2'));
        })
      );
      await readEffective(channelScope, { type: 'user', id: 'a b&c=d' });
      expect(url?.search).toContain('target_id=a+b%26c%3Dd');
      expect(url?.searchParams.get('target_id')).toBe('a b&c=d');
    });

    it('keys entries by scope and target', async () => {
      server.use(
        http.get(CHANNEL_EFFECTIVE, ({ request }) => {
          const id = new URL(request.url).searchParams.get('target_id');
          return HttpResponse.json(okBody(id === 'role-1' ? '1' : '2', '0'));
        }),
        http.get(CATEGORY_EFFECTIVE, () => HttpResponse.json(okBody('3', '0')))
      );
      await readEffective(channelScope, { type: 'role', id: 'role-1' });
      await readEffective(channelScope, { type: 'role', id: 'role-2' });
      await readEffective(categoryScope, { type: 'role', id: 'role-1' });
      expect(Object.keys(state().effectivePermissions).sort()).toEqual([
        'category:cat-1|role:role-1',
        'ch-1|role:role-1',
        'ch-1|role:role-2',
      ]);
      expect(entry(channelScope, { type: 'role', id: 'role-2' })).toMatchObject({ without: 2n });
    });
  });

  describe('errors', () => {
    it.each([
      ['403', () => new HttpResponse(null, { status: 403 })],
      ['404', () => new HttpResponse(null, { status: 404 })],
      ['500', () => new HttpResponse(null, { status: 500 })],
      ['a network error', () => HttpResponse.error()],
    ])('stores error for %s', async (_label, respond) => {
      server.use(http.get(CHANNEL_EFFECTIVE, respond));
      await readEffective();
      expect(entry()).toEqual({ status: 'error' });
    });

    it.each([
      [
        'a number instead of a string',
        { without_override: 1024, with_override: '1', overrides_ignored: false },
      ],
      [
        'a number in with_override',
        { without_override: '1', with_override: 1024, overrides_ignored: false },
      ],
      [
        'a non-decimal string',
        { without_override: '12x', with_override: '1', overrides_ignored: false },
      ],
      [
        'a non-decimal with_override',
        { without_override: '1', with_override: '0x10', overrides_ignored: false },
      ],
      ['a missing without_override', { with_override: '1', overrides_ignored: false }],
      ['a missing with_override', { without_override: '1', overrides_ignored: false }],
      ['a missing overrides_ignored', { without_override: '1', with_override: '2' }],
      [
        'a non-boolean overrides_ignored',
        { without_override: '1', with_override: '2', overrides_ignored: 'false' },
      ],
      ['a null body', null],
    ])('stores error for a 200 with %s', async (_label, body) => {
      server.use(http.get(CHANNEL_EFFECTIVE, () => HttpResponse.json(body)));
      await readEffective();
      expect(entry()).toEqual({ status: 'error' });
    });

    it('replaces an earlier ok with error when a later read fails', async () => {
      server.use(http.get(CHANNEL_EFFECTIVE, () => HttpResponse.json(okBody('1', '2'))));
      await readEffective();
      expect(entry()?.status).toBe('ok');
      server.use(http.get(CHANNEL_EFFECTIVE, () => new HttpResponse(null, { status: 403 })));
      await readEffective();
      expect(entry()).toEqual({ status: 'error' });
    });
  });

  describe('loading', () => {
    it('shows loading for a first read until it settles', async () => {
      const gate = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('1', '2'), hold: gate.promise },
      ]);
      const pending = readEffective();
      await s.received[0];
      expect(entry()).toEqual({ status: 'loading' });
      gate.resolve();
      await pending;
      expect(entry()).toMatchObject({ status: 'ok', without: 1n, with: 2n });
    });

    it('keeps the previous ok entry while a re-read is in flight', async () => {
      server.use(http.get(CHANNEL_EFFECTIVE, () => HttpResponse.json(okBody('1', '2'))));
      await readEffective();
      const previous = entry();

      server.resetHandlers();
      const gate = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('7', '8'), hold: gate.promise },
      ]);
      const pending = readEffective();
      await s.received[0];
      expect(entry()).toBe(previous);
      expect(entry()?.status).toBe('ok');

      gate.resolve();
      await pending;
      expect(entry()).toMatchObject({ status: 'ok', without: 7n, with: 8n });
    });

    it('keeps a previous error entry while a re-read is in flight', async () => {
      server.use(http.get(CHANNEL_EFFECTIVE, () => new HttpResponse(null, { status: 500 })));
      await readEffective();
      server.resetHandlers();
      const gate = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('1', '2'), hold: gate.promise },
      ]);
      const pending = readEffective();
      await s.received[0];
      expect(entry()).toEqual({ status: 'error' });
      gate.resolve();
      await pending;
      expect(entry()?.status).toBe('ok');
    });
  });

  describe('account lifecycle', () => {
    it('writes nothing when the account changes while a re-read is out', async () => {
      server.use(http.get(CHANNEL_EFFECTIVE, () => HttpResponse.json(okBody('1', '2'))));
      await readEffective();
      const previous = entry();

      server.resetHandlers();
      const gate = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('7', '8'), hold: gate.promise },
      ]);
      const pending = readEffective();
      await s.received[0];
      useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
      gate.resolve();
      await pending;

      expect(entry()).toBe(previous);
    });

    it('writes nothing when the account changes while a failing read is out', async () => {
      server.use(http.get(CHANNEL_EFFECTIVE, () => HttpResponse.json(okBody('1', '2'))));
      await readEffective();
      const previous = entry();

      server.resetHandlers();
      const gate = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [{ body: { bogus: true }, hold: gate.promise }]);
      const pending = readEffective();
      await s.received[0];
      useAuthStore.getState().beginAuthLifecycle('token-b', 'session-b');
      gate.resolve();
      await pending;

      expect(entry()).toBe(previous);
    });

    it('control: the same read lands when the account is unchanged', async () => {
      const gate = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('7', '8'), hold: gate.promise },
      ]);
      const pending = readEffective();
      await s.received[0];
      gate.resolve();
      await pending;
      expect(entry()).toMatchObject({ status: 'ok', without: 7n });
    });
  });

  describe('read ordering', () => {
    it('keeps the newer answer when the older read resolves last', async () => {
      const first = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('1', '1'), hold: first.promise },
        { body: okBody('2', '2') },
      ]);
      const older = readEffective();
      await s.received[0];
      await readEffective();
      expect(entry()).toMatchObject({ status: 'ok', without: 2n });

      first.resolve();
      await older;
      expect(entry()).toMatchObject({ status: 'ok', without: 2n });
      expect(s.requests()).toBe(2);
    });

    it('does not let an older error replace a newer ok', async () => {
      const first = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: { bogus: true }, hold: first.promise },
        { body: okBody('2', '2') },
      ]);
      const older = readEffective();
      await s.received[0];
      await readEffective();
      first.resolve();
      await older;
      expect(entry()).toMatchObject({ status: 'ok', without: 2n });
    });

    it('lets the newer read land when it resolves last', async () => {
      const second = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('1', '1') },
        { body: okBody('2', '2'), hold: second.promise },
      ]);
      await readEffective();
      const newer = readEffective();
      await s.received[1];
      second.resolve();
      await newer;
      expect(entry()).toMatchObject({ status: 'ok', without: 2n });
    });
  });

  describe('write floor', () => {
    const upsertBody = { target_type: 'role' as const, target_id: 'role-1', allow: '1', deny: '0' };
    const mockChannelWrite = (channelId: string) =>
      server.use(
        http.put(`${API_BASE}/api/v1/channels/${channelId}/overrides`, () =>
          HttpResponse.json({ override: {} })
        ),
        http.get(`${API_BASE}/api/v1/channels/${channelId}/overrides`, () =>
          HttpResponse.json({ overrides: [] })
        )
      );
    const mockCategoryWrite = () =>
      server.use(
        http.put(`${API_BASE}/api/v1/categories/cat-1/overrides`, () =>
          HttpResponse.json({ override: {} })
        ),
        http.get(`${API_BASE}/api/v1/categories/cat-1/overrides`, () =>
          HttpResponse.json({ overrides: [] })
        )
      );

    it('re-reads after a confirmed write in the same channel and lands the re-read', async () => {
      mockChannelWrite('ch-1');
      const first = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('1', '1'), hold: first.promise },
        { body: okBody('9', '9') },
      ]);
      const pending = readEffective();
      await s.received[0];

      await expect(state().upsertChannelOverride('ch-1', upsertBody)).resolves.toEqual({
        ok: true,
      });
      expect(entry()).toEqual({ status: 'loading' });

      first.resolve();
      await pending;

      expect(s.requests()).toBe(2);
      expect(entry()).toMatchObject({ status: 'ok', without: 9n, with: 9n });
    });

    it('re-reads after a confirmed delete in the same channel', async () => {
      server.use(
        http.delete(
          `${API_BASE}/api/v1/channels/ch-1/overrides/o-1`,
          () => new HttpResponse(null, { status: 204 })
        )
      );
      const first = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('1', '1'), hold: first.promise },
        { body: okBody('9', '9') },
      ]);
      const pending = readEffective();
      await s.received[0];
      await state().deleteChannelOverride('ch-1', 'o-1');
      first.resolve();
      await pending;
      expect(s.requests()).toBe(2);
      expect(entry()).toMatchObject({ without: 9n });
    });

    it('re-reads after a confirmed write in the same category', async () => {
      mockCategoryWrite();
      const first = deferred();
      const s = scriptEffective(CATEGORY_EFFECTIVE, [
        { body: okBody('1', '1'), hold: first.promise },
        { body: okBody('9', '9') },
      ]);
      const pending = readEffective(categoryScope);
      await s.received[0];

      await expect(state().upsertCategoryOverride('cat-1', upsertBody)).resolves.toEqual({
        ok: true,
      });
      first.resolve();
      await pending;

      expect(s.requests()).toBe(2);
      expect(entry(categoryScope)).toMatchObject({ status: 'ok', without: 9n });
    });

    it('does not re-read after a write in a different channel', async () => {
      mockChannelWrite('ch-2');
      const first = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('1', '1'), hold: first.promise },
        { body: okBody('9', '9') },
      ]);
      const pending = readEffective();
      await s.received[0];

      await expect(state().upsertChannelOverride('ch-2', upsertBody)).resolves.toEqual({
        ok: true,
      });
      first.resolve();
      await pending;

      expect(s.requests()).toBe(1);
      expect(entry()).toMatchObject({ status: 'ok', without: 1n });
    });

    it('does not re-read a channel read after a write in a category', async () => {
      mockCategoryWrite();
      const first = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('1', '1'), hold: first.promise },
        { body: okBody('9', '9') },
      ]);
      const pending = readEffective();
      await s.received[0];
      await state().upsertCategoryOverride('cat-1', upsertBody);
      first.resolve();
      await pending;
      expect(s.requests()).toBe(1);
      expect(entry()).toMatchObject({ without: 1n });
    });

    it('does not re-read when the write is refused', async () => {
      server.use(
        http.put(
          `${API_BASE}/api/v1/channels/ch-1/overrides`,
          () => new HttpResponse(JSON.stringify({ error: 'no' }), { status: 403 })
        )
      );
      const first = deferred();
      const s = scriptEffective(CHANNEL_EFFECTIVE, [
        { body: okBody('1', '1'), hold: first.promise },
        { body: okBody('9', '9') },
      ]);
      const pending = readEffective();
      await s.received[0];
      const outcome = await state().upsertChannelOverride('ch-1', upsertBody);
      expect(outcome.ok).toBe(false);
      first.resolve();
      await pending;
      expect(s.requests()).toBe(1);
      expect(entry()).toMatchObject({ without: 1n });
    });

    it('lands a read begun after the write without a re-read', async () => {
      mockChannelWrite('ch-1');
      await state().upsertChannelOverride('ch-1', upsertBody);
      const s = scriptEffective(CHANNEL_EFFECTIVE, [{ body: okBody('4', '4') }]);
      await readEffective();
      expect(s.requests()).toBe(1);
      expect(entry()).toMatchObject({ without: 4n });
    });
  });
});

describe('reset', () => {
  it('clears roleVoiceAnyRank, overrideCapabilities and effectivePermissions', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/servers/srv-1/roles`, () =>
        HttpResponse.json({ roles: [], capabilities: { voice_any_rank: true } })
      ),
      http.get(`${API_BASE}/api/v1/channels/ch-1/overrides`, () =>
        HttpResponse.json({
          overrides: [],
          capabilities: { voice_any_rank: true, effective_permissions: true },
        })
      ),
      http.get(CHANNEL_EFFECTIVE, () => HttpResponse.json(okBody('1', '2')))
    );
    await state().fetchRoles('srv-1');
    await state().fetchChannelOverrides('ch-1');
    await readEffective();
    expect(state().roleVoiceAnyRank).not.toEqual({});
    expect(state().overrideCapabilities).not.toEqual({});
    expect(state().effectivePermissions).not.toEqual({});

    state().reset();

    expect(state().roleVoiceAnyRank).toEqual({});
    expect(state().overrideCapabilities).toEqual({});
    expect(state().effectivePermissions).toEqual({});
  });
});

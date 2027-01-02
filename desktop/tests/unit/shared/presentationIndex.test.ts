// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ServiceId } from '../../../src/shared/connectionIdentity';
import {
  entityCompositeKey,
  sanitizePresentationText,
  validatePresentationActivateTarget,
  validatePresentationNavigateEvent,
  validatePresentationNotify,
  validatePresentationPublish,
  validatePresentationSnapshot,
} from '../../../src/shared/presentationIndex';

const SAAS = 'saas' as ServiceId;
const HOST_A = 'selfhost-aaaaaaaaaaaaaaaa' as ServiceId;
const HOST_B = 'selfhost-bbbbbbbbbbbbbbbb' as ServiceId;

describe('shared/presentationIndex', () => {
  it('builds injective composite keys across services with identical local IDs', () => {
    const kSaas = entityCompositeKey(SAAS, 'shared-id');
    const kA = entityCompositeKey(HOST_A, 'shared-id');
    const kB = entityCompositeKey(HOST_B, 'shared-id');
    expect(new Set([kSaas, kA, kB]).size).toBe(3);
    expect(() => entityCompositeKey(SAAS, 'bad\0id')).toThrow(TypeError);
    expect(() => entityCompositeKey('invalid' as ServiceId, 'ok')).toThrow(TypeError);
  });

  it('strips control and bidi override characters and trims length', () => {
    expect(sanitizePresentationText(' \u202eAlice\u0007\u200f ', 10)).toBe('Alice');
    expect(sanitizePresentationText('abcdefghijk', 5)).toBe('abcde');
  });

  it('validates exact-key publish payloads and rejects extra keys or bad counts', () => {
    const valid = validatePresentationPublish({
      v: 1,
      state: 'online',
      communities: [
        { id: 'c1', name: 'Ops\u202e', unreadCount: 2, hasMention: true, muted: false },
      ],
      dms: [
        {
          id: 'd1',
          name: 'Alice',
          unreadCount: 1,
          hasMention: false,
          muted: false,
          lastActivityMs: 1000,
          isGroup: false,
        },
      ],
    });
    expect(valid).not.toBeNull();
    expect(valid?.communities[0].name).toBe('Ops');

    expect(
      validatePresentationPublish({
        v: 1,
        state: 'online',
        communities: [],
        dms: [],
        extra: true,
      })
    ).toBeNull();
    expect(
      validatePresentationPublish({
        v: 1,
        state: 'online',
        communities: [{ id: 'c1', name: 'Ops', unreadCount: -1, hasMention: false, muted: false }],
        dms: [],
      })
    ).toBeNull();
  });

  it('validates activateTarget and notify payloads strictly', () => {
    expect(
      validatePresentationActivateTarget({ serviceId: HOST_A, kind: 'dm', entityId: 'dm-1' })
    ).toEqual({ serviceId: HOST_A, kind: 'dm', entityId: 'dm-1' });
    expect(
      validatePresentationActivateTarget({
        serviceId: 'bad-id',
        kind: 'dm',
        entityId: 'dm-1',
      })
    ).toBeNull();

    expect(
      validatePresentationNotify({
        v: 1,
        title: 'Alice',
        body: 'Hello',
        tag: 'dm:1',
        target: { kind: 'dm', entityId: '1' },
      })
    ).toEqual({
      v: 1,
      title: 'Alice',
      body: 'Hello',
      tag: 'dm:1',
      target: { kind: 'dm', entityId: '1' },
    });
    expect(validatePresentationNotify({ v: 1, title: '', body: 'x', tag: 't' })).toBeNull();
    expect(
      validatePresentationNotify({ v: 1, title: 'Alice', body: 'x', tag: 't', extra: 1 })
    ).toBeNull();
  });

  it('validates presentation snapshots', () => {
    const snap = validatePresentationSnapshot({
      v: 1,
      services: [
        {
          serviceId: SAAS,
          kind: 'saas',
          label: 'Concord Voice',
          state: 'online',
          isForeground: true,
        },
      ],
      communities: [
        {
          serviceId: SAAS,
          kind: 'saas',
          serviceLabel: 'Concord Voice',
          id: 'c1',
          name: 'General',
          unreadCount: 1,
          hasMention: false,
          muted: false,
          state: 'online',
        },
      ],
      dms: [
        {
          serviceId: HOST_A,
          kind: 'selfhost',
          serviceLabel: 'Guild A',
          id: 'd1',
          name: 'Alice',
          unreadCount: 2,
          hasMention: true,
          muted: false,
          lastActivityMs: 1234,
          isGroup: true,
          state: 'offline',
        },
      ],
    });
    expect(snap).not.toBeNull();
    expect(snap?.communities).toHaveLength(1);
    expect(snap?.dms).toHaveLength(1);

    // Invalid snapshot shapes
    expect(
      validatePresentationSnapshot({ v: 2, services: [], communities: [], dms: [] })
    ).toBeNull();
    expect(validatePresentationSnapshot(null)).toBeNull();
    expect(
      validatePresentationSnapshot({ v: 1, services: 'bad', communities: [], dms: [] })
    ).toBeNull();
    expect(
      validatePresentationSnapshot({ v: 1, services: [], communities: 'bad', dms: [] })
    ).toBeNull();
    expect(
      validatePresentationSnapshot({ v: 1, services: [], communities: [], dms: 'bad' })
    ).toBeNull();
    expect(
      validatePresentationSnapshot({
        v: 1,
        services: [
          { serviceId: 'bad', kind: 'saas', label: 'x', state: 'online', isForeground: true },
        ],
        communities: [],
        dms: [],
      })
    ).toBeNull();
    expect(
      validatePresentationSnapshot({
        v: 1,
        services: [],
        communities: [{ bad: true }],
        dms: [],
      })
    ).toBeNull();
    expect(
      validatePresentationSnapshot({
        v: 1,
        services: [],
        communities: [],
        dms: [{ bad: true }],
      })
    ).toBeNull();
  });

  it('rejects non-plain objects, accessors, and invalid nested items', () => {
    const withGetter = {};
    Object.defineProperty(withGetter, 'v', { get: () => 1, enumerable: true });
    expect(validatePresentationPublish(withGetter)).toBeNull();
    expect(validatePresentationPublish([])).toBeNull();
    expect(
      validatePresentationPublish({ v: 1, state: 'online', communities: 'nope', dms: [] })
    ).toBeNull();
    expect(
      validatePresentationPublish({ v: 1, state: 'online', communities: [], dms: 'nope' })
    ).toBeNull();
    expect(
      validatePresentationPublish({
        v: 1,
        state: 'online',
        communities: [],
        dms: [
          {
            id: 'd1',
            name: 'A',
            unreadCount: 0,
            hasMention: false,
            muted: false,
            lastActivityMs: -1,
            isGroup: false,
          },
        ],
      })
    ).toBeNull();
    expect(validatePresentationNotify({ v: 1, title: 'Hi', body: 'Body', tag: 't' })).toEqual({
      v: 1,
      title: 'Hi',
      body: 'Body',
      tag: 't',
    });
    expect(
      validatePresentationNotify({
        v: 1,
        title: 'Hi',
        body: 'Body',
        tag: 't',
        target: { kind: 'bad', entityId: '1' },
      })
    ).toBeNull();
    expect(
      validatePresentationPublish({
        v: 1,
        state: 'online',
        communities: [
          { id: 'dup', name: 'A', unreadCount: 0, hasMention: false, muted: false },
          { id: 'dup', name: 'B', unreadCount: 0, hasMention: false, muted: false },
        ],
        dms: [],
      })
    ).toBeNull();
    expect(
      validatePresentationPublish({
        v: 1,
        state: 'online',
        communities: [],
        dms: [
          {
            id: 'dup-dm',
            name: 'A',
            unreadCount: 0,
            hasMention: false,
            muted: false,
            lastActivityMs: 0,
            isGroup: false,
          },
          {
            id: 'dup-dm',
            name: 'B',
            unreadCount: 0,
            hasMention: false,
            muted: false,
            lastActivityMs: 0,
            isGroup: false,
          },
        ],
      })
    ).toBeNull();
    expect(
      validatePresentationActivateTarget({
        serviceId: HOST_A,
        kind: 'dm',
        entityId: 'bad\u0000id',
      })
    ).toBeNull();
  });

  it('validates optional channelId on notify target and navigate event for community only', () => {
    const notifyWithChannel = validatePresentationNotify({
      v: 1,
      title: '#general',
      body: 'Hi',
      tag: 'channel:ch-1',
      target: { kind: 'community', entityId: 'srv-1', channelId: 'ch-1' },
    });
    expect(notifyWithChannel).toEqual({
      v: 1,
      title: '#general',
      body: 'Hi',
      tag: 'channel:ch-1',
      target: { kind: 'community', entityId: 'srv-1', channelId: 'ch-1' },
    });

    const notifyWithoutChannel = validatePresentationNotify({
      v: 1,
      title: '#general',
      body: 'Hi',
      tag: 'channel:srv-1',
      target: { kind: 'community', entityId: 'srv-1' },
    });
    expect(notifyWithoutChannel?.target).toEqual({ kind: 'community', entityId: 'srv-1' });
    expect('channelId' in notifyWithoutChannel!.target!).toBe(false);

    const notifyUndefinedChannel = validatePresentationNotify({
      v: 1,
      title: '#general',
      body: 'Hi',
      tag: 'channel:srv-1',
      target: { kind: 'community', entityId: 'srv-1', channelId: undefined },
    });
    expect(notifyUndefinedChannel?.target).toEqual({ kind: 'community', entityId: 'srv-1' });
    expect('channelId' in notifyUndefinedChannel!.target!).toBe(false);

    // Rejected on dm and invalid values/keys/accessors
    const targetWithGetter: Record<string, unknown> = { kind: 'community', entityId: 'srv-1' };
    Object.defineProperty(targetWithGetter, 'channelId', { get: () => 'ch-1', enumerable: true });
    for (const badTarget of [
      { kind: 'dm', entityId: 'dm-1', channelId: 'ch-1' },
      { kind: 'community', entityId: 'srv-1', channelId: '' },
      { kind: 'community', entityId: 'srv-1', channelId: 'bad\0id' },
      { kind: 'community', entityId: 'srv-1', channelId: 'bad\u202eid' },
      { kind: 'community', entityId: 'srv-1', channelId: 'a'.repeat(129) },
      { kind: 'community', entityId: 'srv-1', channelId: 123 },
      { kind: 'community', entityId: 'srv-1', channelId: 'ch-1', extra: true },
      targetWithGetter,
    ]) {
      expect(
        validatePresentationNotify({
          v: 1,
          title: 'T',
          body: 'B',
          tag: 't',
          target: badTarget,
        })
      ).toBeNull();
    }

    // Navigate event accepts valid community channelId and omits absent/undefined
    expect(
      validatePresentationNavigateEvent({
        serviceId: HOST_A,
        kind: 'community',
        entityId: 'srv-1',
        channelId: 'ch-1',
      })
    ).toEqual({
      serviceId: HOST_A,
      kind: 'community',
      entityId: 'srv-1',
      channelId: 'ch-1',
    });

    const navWithout = validatePresentationNavigateEvent({
      serviceId: HOST_A,
      kind: 'community',
      entityId: 'srv-1',
    });
    expect(navWithout).toEqual({ serviceId: HOST_A, kind: 'community', entityId: 'srv-1' });
    expect('channelId' in navWithout!).toBe(false);

    const navUndefined = validatePresentationNavigateEvent({
      serviceId: HOST_A,
      kind: 'community',
      entityId: 'srv-1',
      channelId: undefined,
    });
    expect(navUndefined).toEqual({ serviceId: HOST_A, kind: 'community', entityId: 'srv-1' });
    expect('channelId' in navUndefined!).toBe(false);

    const navWithGetter: Record<string, unknown> = {
      serviceId: HOST_A,
      kind: 'community',
      entityId: 'srv-1',
    };
    Object.defineProperty(navWithGetter, 'channelId', { get: () => 'ch-1', enumerable: true });
    for (const badNav of [
      { serviceId: HOST_A, kind: 'dm', entityId: 'dm-1', channelId: 'ch-1' },
      { serviceId: HOST_A, kind: 'community', entityId: 'srv-1', channelId: '' },
      { serviceId: HOST_A, kind: 'community', entityId: 'srv-1', channelId: 'bad\0id' },
      { serviceId: HOST_A, kind: 'community', entityId: 'srv-1', channelId: 'bad\u202eid' },
      { serviceId: HOST_A, kind: 'community', entityId: 'srv-1', channelId: 'a'.repeat(129) },
      { serviceId: HOST_A, kind: 'community', entityId: 'srv-1', channelId: 123 },
      { serviceId: HOST_A, kind: 'community', entityId: 'srv-1', channelId: 'ch-1', extra: true },
      navWithGetter,
    ]) {
      expect(validatePresentationNavigateEvent(badNav)).toBeNull();
    }

    // activateTarget remains strict 3-key and rejects channelId
    expect(
      validatePresentationActivateTarget({
        serviceId: HOST_A,
        kind: 'community',
        entityId: 'srv-1',
        channelId: 'ch-1',
      })
    ).toBeNull();
  });
});

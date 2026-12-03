// @vitest-environment node
// Voice any-rank (Security#71, spec §3.4): which voice actions a viewer is
// offered on a member.
import { describe, expect, it } from 'vitest';
import {
  ADMINISTRATOR,
  DEAFEN_MEMBERS,
  DEAFEN_MEMBERS_ANY_RANK,
  MOVE_MEMBERS,
  MOVE_MEMBERS_ANY_RANK,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
} from '@/renderer/utils/policy/permissions';
import {
  voiceActionReach,
  type VoiceReach,
  type VoiceReachInput,
} from '@/renderer/utils/policy/voiceActionReach';

const PARENTS = MUTE_MEMBERS | DEAFEN_MEMBERS | MOVE_MEMBERS;
const ALL_ANY = MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK | MOVE_MEMBERS_ANY_RANK;
const FULL = PARENTS | ALL_ANY;

const ACTIONS = [
  'sessionMute',
  'sessionDeafen',
  'serverMute',
  'serverDeafen',
  'move',
  'disconnect',
] as const;

function input(over: Partial<VoiceReachInput> = {}): VoiceReachInput {
  return {
    viewerId: 'viewer',
    targetId: 'target',
    ownerId: 'owner',
    viewerServerPerms: PARENTS,
    viewerChannelPerms: PARENTS,
    viewerRank: { kind: 'bounded', maxRolePosition: 5 },
    targetMaxPosition: 5,
    ...over,
  };
}

const shown = (r: VoiceReach) => ACTIONS.filter((a) => r[a] === 'show');
const ALL_SHOWN = [...ACTIONS];

describe('voiceActionReach: self', () => {
  it('hides every action on oneself, whatever the permissions', () => {
    const r = voiceActionReach(
      input({
        viewerId: 'me',
        targetId: 'me',
        viewerServerPerms: ADMINISTRATOR,
        viewerChannelPerms: ADMINISTRATOR,
        viewerRank: { kind: 'owner' },
      })
    );
    for (const a of ACTIONS) expect(r[a]).toBe('hide');
  });

  it('hides every action on oneself when permissions are unknown', () => {
    const r = voiceActionReach(
      input({ viewerId: 'me', targetId: 'me', viewerServerPerms: null, viewerChannelPerms: null })
    );
    expect(shown(r)).toEqual([]);
  });
});

describe('voiceActionReach: rank matrix', () => {
  // 'parent': the parents alone show every action. 'parent+any': the parents
  // alone show nothing and only the parents with the any-rank bits show all.
  type Need = 'parent' | 'parent+any';
  const cases: [string, Partial<VoiceReachInput>, Need][] = [
    [
      'Owner viewer by rank kind against a higher target',
      { viewerRank: { kind: 'owner' }, targetMaxPosition: 99 },
      'parent',
    ],
    [
      'Owner viewer by id against a higher target',
      {
        viewerId: 'owner',
        viewerRank: { kind: 'bounded', maxRolePosition: 0 },
        targetMaxPosition: 99,
      },
      'parent',
    ],
    [
      'Owner viewer by id with unknown rank',
      { viewerId: 'owner', viewerRank: { kind: 'unknown' }, targetMaxPosition: null },
      'parent',
    ],
    [
      'Administrator viewer against a normal higher target',
      {
        viewerServerPerms: PARENTS | ADMINISTRATOR,
        viewerRank: { kind: 'bounded', maxRolePosition: 1 },
        targetMaxPosition: 99,
      },
      'parent',
    ],
    [
      'Administrator viewer against the Owner target',
      { viewerServerPerms: PARENTS | ADMINISTRATOR, targetId: 'owner', targetMaxPosition: 0 },
      'parent+any',
    ],
    [
      'bounded viewer against the Owner target',
      { targetId: 'owner', targetMaxPosition: 0 },
      'parent+any',
    ],
    [
      'bounded viewer against the Owner target of unknown position',
      { targetId: 'owner', targetMaxPosition: null },
      'parent+any',
    ],
    [
      'unknown viewer rank against the Owner target',
      { targetId: 'owner', viewerRank: { kind: 'unknown' } },
      'parent+any',
    ],
    ['equal positions', { targetMaxPosition: 5 }, 'parent'],
    ['lower target', { targetMaxPosition: 2 }, 'parent'],
    ['higher target', { targetMaxPosition: 6 }, 'parent+any'],
    ['unknown viewer rank', { viewerRank: { kind: 'unknown' }, targetMaxPosition: 99 }, 'parent'],
    ['unknown target position', { targetMaxPosition: null }, 'parent'],
    ['unknown owner id, equal positions', { ownerId: null }, 'parent'],
    ['unknown owner id, higher target', { ownerId: null, targetMaxPosition: 6 }, 'parent+any'],
  ];

  it.each(cases)('%s', (_name, over, need) => {
    // Preserve any Administrator bit the case put in the server perms.
    const extra = over.viewerServerPerms ?? 0n;
    const withParents = voiceActionReach(
      input({ ...over, viewerServerPerms: extra | PARENTS, viewerChannelPerms: PARENTS })
    );
    const withAny = voiceActionReach(
      input({ ...over, viewerServerPerms: extra | FULL, viewerChannelPerms: FULL })
    );
    expect(shown(withAny)).toEqual(ALL_SHOWN);
    expect(shown(withParents)).toEqual(need === 'parent' ? ALL_SHOWN : []);
  });

  it('an Administrator bit in the channel perms alone satisfies the channel need', () => {
    const r = voiceActionReach(
      input({ targetMaxPosition: 99, viewerServerPerms: FULL, viewerChannelPerms: ADMINISTRATOR })
    );
    expect(shown(r)).toEqual(ALL_SHOWN);
  });
});

describe('voiceActionReach: each sub-bit against a higher target', () => {
  const run = (perms: bigint) =>
    shown(
      voiceActionReach(
        input({ targetMaxPosition: 9, viewerServerPerms: perms, viewerChannelPerms: perms })
      )
    );

  it('Mute plus Mute any rank shows only session and server mute', () => {
    expect(run(MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)).toEqual(['sessionMute', 'serverMute']);
  });

  it('Deafen plus Deafen any rank shows only session and server deafen', () => {
    expect(run(DEAFEN_MEMBERS | DEAFEN_MEMBERS_ANY_RANK)).toEqual([
      'sessionDeafen',
      'serverDeafen',
    ]);
  });

  it('Move plus Move any rank shows move and disconnect', () => {
    expect(run(MOVE_MEMBERS | MOVE_MEMBERS_ANY_RANK)).toEqual(['move', 'disconnect']);
  });

  it('the parents without any-rank bits show nothing', () => {
    expect(run(PARENTS)).toEqual([]);
  });

  it('Mute alone against an equal-rank target shows session and server mute', () => {
    const r = voiceActionReach(
      input({
        targetMaxPosition: 5,
        viewerServerPerms: MUTE_MEMBERS,
        viewerChannelPerms: MUTE_MEMBERS,
      })
    );
    expect(shown(r)).toEqual(['sessionMute', 'serverMute']);
  });
});

describe('voiceActionReach: all-of', () => {
  it.each([
    ['Mute any rank', MUTE_MEMBERS_ANY_RANK],
    ['Deafen any rank', DEAFEN_MEMBERS_ANY_RANK],
    ['Move any rank', MOVE_MEMBERS_ANY_RANK],
    ['all three any-rank bits', ALL_ANY],
  ])('%s without its parent shows nothing on a higher target', (_n, perms) => {
    const r = voiceActionReach(
      input({ targetMaxPosition: 9, viewerServerPerms: perms, viewerChannelPerms: perms })
    );
    expect(shown(r)).toEqual([]);
  });

  it('any-rank bits without parents show nothing on an equal-rank target either', () => {
    const r = voiceActionReach(input({ viewerServerPerms: ALL_ANY, viewerChannelPerms: ALL_ANY }));
    expect(shown(r)).toEqual([]);
  });

  it('a sub-bit does not stand in for another action parent', () => {
    const perms = MUTE_MEMBERS | DEAFEN_MEMBERS_ANY_RANK;
    const r = voiceActionReach(
      input({ targetMaxPosition: 9, viewerServerPerms: perms, viewerChannelPerms: perms })
    );
    expect(shown(r)).toEqual([]);
  });
});

describe('voiceActionReach: which permissions decide', () => {
  it('session actions, move and disconnect use the channel perms, not the server perms', () => {
    const r = voiceActionReach(input({ viewerServerPerms: 0n, viewerChannelPerms: PARENTS }));
    expect(r.sessionMute).toBe('show');
    expect(r.sessionDeafen).toBe('show');
    expect(r.move).toBe('show');
    expect(r.disconnect).toBe('show');
    expect(r.serverMute).toBe('hide');
    expect(r.serverDeafen).toBe('hide');
  });

  it('a channel-only Mute grant shows session mute and hides server mute', () => {
    const r = voiceActionReach(input({ viewerServerPerms: 0n, viewerChannelPerms: MUTE_MEMBERS }));
    expect(r.sessionMute).toBe('show');
    expect(r.serverMute).toBe('hide');
    expect(shown(r)).toEqual(['sessionMute']);
  });

  it('server perms alone, with known empty channel perms, show nothing', () => {
    const r = voiceActionReach(input({ viewerServerPerms: PARENTS, viewerChannelPerms: 0n }));
    expect(shown(r)).toEqual([]);
  });

  it('server mute and deafen need both the server grant and the channel grant', () => {
    const both = voiceActionReach(
      input({ viewerServerPerms: PARENTS, viewerChannelPerms: PARENTS })
    );
    expect(both.serverMute).toBe('show');
    expect(both.serverDeafen).toBe('show');
  });

  it('server mute against a higher target needs the any-rank bit in both scopes', () => {
    const need = MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK;
    const run = (server: bigint, channel: bigint) =>
      voiceActionReach(
        input({ targetMaxPosition: 9, viewerServerPerms: server, viewerChannelPerms: channel })
      ).serverMute;
    expect(run(need, MUTE_MEMBERS)).toBe('hide');
    expect(run(MUTE_MEMBERS, need)).toBe('hide');
    expect(run(need, need)).toBe('show');
  });
});

describe('voiceActionReach: unknown permissions', () => {
  it('shows everything when both are null', () => {
    const r = voiceActionReach(input({ viewerServerPerms: null, viewerChannelPerms: null }));
    expect(shown(r)).toEqual(ALL_SHOWN);
  });

  it('shows everything when both are null even against a higher target', () => {
    const r = voiceActionReach(
      input({ viewerServerPerms: null, viewerChannelPerms: null, targetMaxPosition: 9 })
    );
    expect(shown(r)).toEqual(ALL_SHOWN);
  });

  it('null channel perms leave the server grant to decide server mute', () => {
    const r = voiceActionReach(
      input({ viewerServerPerms: MUTE_MEMBERS, viewerChannelPerms: null })
    );
    expect(r.serverMute).toBe('show');
    expect(r.serverDeafen).toBe('hide');
    expect(r.sessionMute).toBe('show');
    expect(r.move).toBe('show');
  });

  it('known server perms without the need hide server mute when channel perms are null', () => {
    const r = voiceActionReach(input({ viewerServerPerms: 0n, viewerChannelPerms: null }));
    expect(r.serverMute).toBe('hide');
    expect(r.serverDeafen).toBe('hide');
  });

  it('null server perms with known channel perms lacking the need hides server mute', () => {
    const r = voiceActionReach(
      input({ viewerServerPerms: null, viewerChannelPerms: DEAFEN_MEMBERS })
    );
    expect(r.serverMute).toBe('hide');
    expect(r.sessionMute).toBe('hide');
    expect(r.serverDeafen).toBe('show');
    expect(r.sessionDeafen).toBe('show');
  });

  it('null server perms with channel perms holding the need shows server mute', () => {
    const r = voiceActionReach(
      input({ viewerServerPerms: null, viewerChannelPerms: MUTE_MEMBERS })
    );
    expect(r.serverMute).toBe('show');
  });

  it('an unknown rank does not override known missing permissions', () => {
    const r = voiceActionReach(
      input({ viewerRank: { kind: 'unknown' }, viewerServerPerms: 0n, viewerChannelPerms: 0n })
    );
    expect(shown(r)).toEqual([]);
  });
});

describe('voiceActionReach: result shape', () => {
  it('has the six actions and no revokeTemp field', () => {
    const r = voiceActionReach(input());
    expect(Object.keys(r).sort()).toEqual([...ACTIONS].sort());
    expect(r).not.toHaveProperty('revokeTemp');
  });

  it('has no revokeTemp field on the self result', () => {
    expect(voiceActionReach(input({ targetId: 'viewer' }))).not.toHaveProperty('revokeTemp');
  });
});

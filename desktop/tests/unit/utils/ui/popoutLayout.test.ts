// The call pop-out's layout rules (.claude/rules/domains/frontend.md § "Call pop-out").
import type { ActiveScreenShare, VoiceParticipant } from '@/renderer/stores/voice/voiceStore';
import {
  SPEAKER_HOLD_MS,
  featuredShare,
  gridFor,
  orderPeople,
  pickVisible,
  stripCells,
  tierFor,
  watchedShares,
  type HeldSpeaker,
} from '@/renderer/utils/ui/popoutLayout';

function person(userId: string, extra: Partial<VoiceParticipant> = {}): VoiceParticipant {
  return {
    userId,
    username: userId,
    isMuted: false,
    isDeafened: false,
    serverMuted: false,
    serverDeafened: false,
    isVideoOn: false,
    isScreenSharing: false,
    isSpeaking: false,
    ...extra,
  };
}

function record(...people: VoiceParticipant[]): Record<string, VoiceParticipant> {
  return Object.fromEntries(people.map((p) => [p.userId, p]));
}

const ids = (people: readonly { userId: string }[]) => people.map((p) => p.userId);

describe('tierFor', () => {
  it.each([
    [319, 1000, 'mini'],
    [1000, 239, 'mini'],
    [319, 239, 'mini'],
    [320, 240, 'standard'],
    [320, 1000, 'standard'],
    [1000, 240, 'standard'],
    [559, 400, 'standard'],
    [560, 399, 'standard'],
    [560, 400, 'large'],
    [1920, 1080, 'large'],
  ] as const)('a %i by %i window is %s', (width, height, tier) => {
    expect(tierFor(width, height)).toBe(tier);
  });
});

describe('gridFor', () => {
  it.each([
    [1, 1, 1],
    [5, 5, 3],
    [16, 16, 4],
    [17, 16, 4],
    [40, 16, 4],
  ])(
    'before layout, %i people get %i cells in %i columns, on either zero axis',
    (count, cells, columns) => {
      expect(gridFor(count, 0, 0)).toEqual({ cells, columns });
      expect(gridFor(count, 0, 600)).toEqual({ cells, columns });
      expect(gridFor(count, 800, 0)).toEqual({ cells, columns });
    }
  );

  it('keeps one column when there is nobody', () => {
    expect(gridFor(0, 0, 0)).toEqual({ columns: 1, cells: 0 });
    expect(gridFor(0, 800, 600)).toEqual({ columns: 1, cells: 0 });
  });

  it('never gives more than 16 cells, however large the box', () => {
    expect(gridFor(50, 4000, 3000).cells).toBe(16);
  });

  it('gives one person one cell', () => {
    expect(gridFor(1, 800, 600)).toEqual({ columns: 1, cells: 1 });
  });

  it.each([
    // width, height, cells that fit of 16
    [195, 72, 1],
    [196, 72, 2],
    [96, 147, 1],
    [96, 148, 2],
    [196, 148, 4],
  ])(
    'a %i by %i box holds %i cells of at least 96 by 72 with 4 px gaps',
    (width, height, cells) => {
      expect(gridFor(16, width, height).cells).toBe(cells);
    }
  );

  it('never makes a cell smaller than 96 by 72, and lays out every cell it promises', () => {
    const problems: string[] = [];
    for (let count = 1; count <= 20; count++) {
      for (let width = 96; width <= 1700; width += 37) {
        for (let height = 72; height <= 1300; height += 31) {
          const { columns, cells } = gridFor(count, width, height);
          const rows = Math.ceil(cells / columns);
          const cellWidth = (width - 4 * (columns - 1)) / columns;
          const cellHeight = (height - 4 * (rows - 1)) / rows;
          if (cells < 1 || cells > Math.min(count, 16) || cellWidth < 96 || cellHeight < 72) {
            problems.push(`${count} in ${width}x${height}: ${columns} columns, ${cells} cells`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it.each([
    // count, width, height, columns with the largest 4:3 cell
    [4, 400, 300, 2],
    [2, 800, 300, 2],
    [2, 300, 800, 1],
    [2, 400, 500, 1],
    [9, 640, 480, 3],
  ])('puts %i people in a %i by %i box in %i columns', (count, width, height, columns) => {
    expect(gridFor(count, width, height)).toEqual({ columns, cells: count });
  });

  it('uses a single row in a very wide box', () => {
    expect(gridFor(4, 1000, 90)).toEqual({ columns: 4, cells: 4 });
    expect(gridFor(16, 500, 72)).toEqual({ columns: 5, cells: 5 });
  });

  it('uses a single column in a very tall box', () => {
    expect(gridFor(4, 100, 1000)).toEqual({ columns: 1, cells: 4 });
    expect(gridFor(30, 100, 1000)).toEqual({ columns: 1, cells: 13 });
  });
});

describe('stripCells', () => {
  it.each([
    ['standard', 179, 1],
    ['standard', 180, 2],
    ['standard', 364, 4],
    ['large', 259, 1],
    ['large', 260, 2],
    ['large', 524, 4],
  ] as const)('a %s strip %i px wide holds %i cards', (tier, width, cards) => {
    expect(stripCells(16, width, tier)).toBe(cards);
  });

  it.each(['standard', 'large'] as const)('%s: keeps one card in a tiny strip', (tier) => {
    expect(stripCells(5, 10, tier)).toBe(1);
  });

  it.each(['standard', 'large'] as const)('%s: gives everyone a card before layout', (tier) => {
    expect(stripCells(23, 0, tier)).toBe(23);
  });

  it('never shows more cards than there are people', () => {
    expect(stripCells(2, 2000, 'standard')).toBe(2);
    expect(stripCells(0, 2000, 'large')).toBe(0);
  });
});

describe('orderPeople', () => {
  it('sorts camera-on first, then by name, with the local user last even with the camera on', () => {
    const people = record(
      person('me', { displayName: 'Aaron', isVideoOn: true }),
      person('u-zed', { displayName: 'Zed', isVideoOn: true }),
      person('u-bea', { displayName: 'Bea' }),
      person('u-cal', { displayName: 'Cal', isVideoOn: true }),
      person('u-abe', { displayName: 'Abe' })
    );

    expect(ids(orderPeople(people, 'me'))).toEqual(['u-cal', 'u-zed', 'u-abe', 'u-bea', 'me']);
  });

  it('falls back to the username when there is no display name', () => {
    const people = record(
      person('1', { username: 'zoe', displayName: 'Ann' }),
      person('2', { username: 'bob' }),
      person('3', { username: 'cat', displayName: '' })
    );

    expect(ids(orderPeople(people, undefined))).toEqual(['1', '2', '3']);
  });

  it('returns nobody for an empty call', () => {
    expect(orderPeople({}, 'me')).toEqual([]);
  });
});

describe('pickVisible', () => {
  const people = [person('a'), person('b'), person('c'), person('d')];
  const T = 100_000;

  it('holds a speaker for three seconds', () => {
    expect(SPEAKER_HOLD_MS).toBe(3_000);
  });

  it('shows everyone when they fit, and passes the held speaker through', () => {
    const held: HeldSpeaker = { userId: 'b', since: T };
    const picked = pickVisible(people, 4, 'd', held, T + 10);

    expect(ids(picked.visible)).toEqual(['a', 'b', 'c', 'd']);
    expect(picked.hidden).toEqual([]);
    expect(picked.held).toBe(held);
  });

  it('shows the first people in order when nobody is speaking', () => {
    const picked = pickVisible(people, 2, null, null, T);

    expect(ids(picked.visible)).toEqual(['a', 'b']);
    expect(ids(picked.hidden)).toEqual(['c', 'd']);
    expect(picked.held).toBeNull();
  });

  it('gives a hidden speaker the last place, and hides exactly the rest', () => {
    const picked = pickVisible(people, 3, 'd', null, T);

    expect(ids(picked.visible)).toEqual(['a', 'b', 'd']);
    expect(ids(picked.hidden)).toEqual(['c']);
    expect(picked.held).toEqual({ userId: 'd', since: T });
  });

  it('does not move anyone for a speaker who is already shown', () => {
    const picked = pickVisible(people, 2, 'b', null, T);

    expect(ids(picked.visible)).toEqual(['a', 'b']);
    expect(picked.held).toBeNull();
  });

  it('keeps the held speaker against another hidden speaker until exactly the hold ends', () => {
    const first = pickVisible(people, 2, 'd', null, T);

    const early = pickVisible(people, 2, 'c', first.held, T + SPEAKER_HOLD_MS - 1);
    expect(ids(early.visible)).toEqual(['a', 'd']);
    expect(ids(early.hidden)).toEqual(['b', 'c']);
    expect(early.held).toBe(first.held);

    const due = pickVisible(people, 2, 'c', early.held, T + SPEAKER_HOLD_MS);
    expect(ids(due.visible)).toEqual(['a', 'c']);
    expect(ids(due.hidden)).toEqual(['b', 'd']);
    expect(due.held).toEqual({ userId: 'c', since: T + SPEAKER_HOLD_MS });
  });

  it('keeps the held speaker in view after they stop speaking', () => {
    const first = pickVisible(people, 2, 'd', null, T);
    const later = pickVisible(people, 2, null, first.held, T + 60_000);

    expect(ids(later.visible)).toEqual(['a', 'd']);
    expect(later.held).toBe(first.held);
  });

  it('does not restart the hold while the held speaker keeps speaking', () => {
    const first = pickVisible(people, 2, 'd', null, T);
    const again = pickVisible(people, 2, 'd', first.held, T + 2_000);
    expect(again.held).toBe(first.held);

    const other = pickVisible(people, 2, 'c', again.held, T + SPEAKER_HOLD_MS);
    expect(ids(other.visible)).toEqual(['a', 'c']);
  });

  it('lets a single slot follow the speaker at once, inside the hold', () => {
    const first = pickVisible(people, 1, 'c', null, T);
    expect(ids(first.visible)).toEqual(['c']);

    const next = pickVisible(people, 1, 'd', first.held, T + 1);
    expect(ids(next.visible)).toEqual(['d']);
    expect(ids(next.hidden)).toEqual(['a', 'b', 'c']);
    expect(next.held).toEqual({ userId: 'd', since: T + 1 });

    const back = pickVisible(people, 1, 'a', next.held, T + 2);
    expect(ids(back.visible)).toEqual(['a']);
  });

  it('keeps the last speaker in a single slot through silence', () => {
    const first = pickVisible(people, 1, 'c', null, T);
    const quiet = pickVisible(people, 1, null, first.held, T + 60_000);

    expect(ids(quiet.visible)).toEqual(['c']);
    expect(quiet.held).toBe(first.held);
  });

  it('frees the place at once when the held speaker leaves the call', () => {
    const held: HeldSpeaker = { userId: 'd', since: T };
    const remaining = people.slice(0, 3);

    const picked = pickVisible(remaining, 2, 'c', held, T + 1);

    expect(ids(picked.visible)).toEqual(['a', 'c']);
    expect(picked.held).toEqual({ userId: 'c', since: T + 1 });
  });

  it('falls back to the first people when the held speaker left and nobody speaks', () => {
    const picked = pickVisible(people.slice(0, 3), 2, null, { userId: 'd', since: T }, T + 1);

    expect(ids(picked.visible)).toEqual(['a', 'b']);
    expect(ids(picked.hidden)).toEqual(['c']);
  });

  it('ignores a speaker who is not among the people', () => {
    const picked = pickVisible(people, 2, 'stranger', null, T);

    expect(ids(picked.visible)).toEqual(['a', 'b']);
    expect(picked.held).toBeNull();
  });
});

const share = (
  producerId: string,
  userId: string,
  isLocal = false
): [string, ActiveScreenShare] => [producerId, { producerId, userId, username: userId, isLocal }];

const shares = Object.fromEntries([
  share('p1', 'ann'),
  share('p2', 'bob'),
  share('p3', 'me', true),
]);

const producers = (list: ActiveScreenShare[]) => list.map((s) => s.producerId);

describe('watchedShares', () => {
  it('lists only tuned-in shares, in the order you tuned in', () => {
    expect(producers(watchedShares(shares, { p2: 'bob' }))).toEqual(['p2']);
    expect(producers(watchedShares(shares, { p2: 'bob', p1: 'ann' }))).toEqual(['p2', 'p1']);
    expect(producers(watchedShares(shares, { p1: 'ann', p2: 'bob' }))).toEqual(['p1', 'p2']);
  });

  it('never lists your own share', () => {
    expect(producers(watchedShares(shares, { p3: 'me', p1: 'ann' }))).toEqual(['p1']);
  });

  it('skips a tuned-in producer that no longer has a share', () => {
    expect(producers(watchedShares(shares, { gone: 'cat', p2: 'bob' }))).toEqual(['p2']);
  });

  it('is empty when you are tuned in to nothing', () => {
    expect(watchedShares(shares, {})).toEqual([]);
  });
});

describe('featuredShare', () => {
  const tunedIn = { p2: 'bob', p1: 'ann' };

  it('features the dominant share when you watch it', () => {
    expect(featuredShare('p1', shares, tunedIn)?.producerId).toBe('p1');
  });

  it.each([null, 'gone', 'p3'])(
    'features the first watched share when the dominant one is %s',
    (dominant) => {
      expect(featuredShare(dominant, shares, { ...tunedIn, p3: 'me' })?.producerId).toBe('p2');
    }
  );

  it('does not feature a dominant share you are not tuned in to', () => {
    expect(featuredShare('p2', shares, { p1: 'ann' })?.producerId).toBe('p1');
  });

  it('features nothing when you watch nothing', () => {
    expect(featuredShare('p1', shares, {})).toBeUndefined();
    expect(featuredShare('p3', shares, { p3: 'me' })).toBeUndefined();
  });
});

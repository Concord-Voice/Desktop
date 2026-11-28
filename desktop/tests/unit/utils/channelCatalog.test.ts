// @vitest-environment node
// #326: the channel and category override catalog, its pin to the control
// plane's literals (SH#452 §6), and the names used in refusal copy.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ANY_RANK_PERMISSIONS,
  CATEGORY_OVERRIDABLE,
  MANAGE_CHANNEL_PERMISSIONS,
  PERMISSION_CATEGORIES,
  TEXT_CHANNEL_OVERRIDABLE,
  VIEW_TEXT_CHANNELS,
  VOICE_CHANNEL_OVERRIDABLE,
  categoryCatalog,
  channelCatalog,
  overridableMask,
  parseExactPermissions,
  parsePermissions,
  permissionNames,
  type PermissionCategory,
} from '@/renderer/utils/policy/permissions';

const pin = JSON.parse(
  readFileSync(new URL('../../fixtures/sh452-channel-catalog.json', import.meta.url), 'utf8')
) as { text: string; voice: string; category: string };

const TEXT_ROWS = [
  'SEND_MESSAGES',
  'READ_MESSAGE_HISTORY',
  'ATTACH_FILES',
  'PIN_MESSAGES',
  'MANAGE_OWN_MESSAGES',
  'MANAGE_ALL_MESSAGES',
  'MENTION_EVERYONE',
  'MENTION_ROLES',
  'MENTION_USERS',
];
const VOICE_ROWS = [
  'JOIN_VOICE',
  'SPEAK',
  'VIDEO',
  'SCREEN_SHARE',
  'MUTE_MEMBERS',
  'DEAFEN_MEMBERS',
  'MOVE_MEMBERS',
];

const shape = (groups: PermissionCategory[]) =>
  groups.map((g) => ({ name: g.name, keys: g.permissions.map((p) => p.key) }));
const allBits = (groups: PermissionCategory[]) =>
  groups.flatMap((g) => g.permissions).reduce((acc, p) => acc | p.bit, 0n);

describe('catalog pin (SH#452 section 6)', () => {
  it('the text constant equals the fixture literal', () => {
    expect(TEXT_CHANNEL_OVERRIDABLE).toBe(BigInt(pin.text));
  });

  it('the voice constant equals the fixture literal', () => {
    expect(VOICE_CHANNEL_OVERRIDABLE).toBe(BigInt(pin.voice));
  });

  it('the category constant equals the fixture literal', () => {
    expect(CATEGORY_OVERRIDABLE).toBe(BigInt(pin.category));
  });

  it('the fixture holds decimal strings', () => {
    expect(pin).toEqual({ text: '1296104456', voice: '61698210312', category: '61698211336' });
  });

  it('carries bit 30 in every constant, which only the fallback mask removes', () => {
    for (const set of [TEXT_CHANNEL_OVERRIDABLE, VOICE_CHANNEL_OVERRIDABLE, CATEGORY_OVERRIDABLE]) {
      expect(set & MANAGE_CHANNEL_PERMISSIONS).toBe(MANAGE_CHANNEL_PERMISSIONS);
    }
  });

  it('every row of every catalog sits inside the constant it is built from', () => {
    for (const type of ['text', 'bulletin'] as const) {
      expect(
        allBits(channelCatalog(type, TEXT_CHANNEL_OVERRIDABLE)) & ~TEXT_CHANNEL_OVERRIDABLE
      ).toBe(0n);
    }
    expect(
      allBits(channelCatalog('voice', VOICE_CHANNEL_OVERRIDABLE)) & ~VOICE_CHANNEL_OVERRIDABLE
    ).toBe(0n);
    expect(allBits(categoryCatalog(CATEGORY_OVERRIDABLE)) & ~CATEGORY_OVERRIDABLE).toBe(0n);
  });

  it('the voice set leaves out View Text Channels (SH#452 D-M12)', () => {
    expect(VOICE_CHANNEL_OVERRIDABLE & VIEW_TEXT_CHANNELS).toBe(0n);
    expect(overridableMask('voice') & VIEW_TEXT_CHANNELS).toBe(0n);
  });

  it('the category set is the union of the text and voice sets', () => {
    expect(CATEGORY_OVERRIDABLE).toBe(TEXT_CHANNEL_OVERRIDABLE | VOICE_CHANNEL_OVERRIDABLE);
  });
});

describe('overridableMask', () => {
  it('prefers the advertised mask, even one that adds or drops bits', () => {
    expect(overridableMask('text', 5n)).toBe(5n);
    expect(overridableMask('category', 0n)).toBe(0n);
  });

  it.each(['text', 'bulletin'] as const)('falls back to the text set minus bit 30 for %s', (s) => {
    expect(overridableMask(s)).toBe(TEXT_CHANNEL_OVERRIDABLE & ~MANAGE_CHANNEL_PERMISSIONS);
  });

  it('falls back to the voice set minus bit 30 and the any-rank bits for voice', () => {
    expect(overridableMask('voice')).toBe(
      VOICE_CHANNEL_OVERRIDABLE & ~(MANAGE_CHANNEL_PERMISSIONS | ANY_RANK_PERMISSIONS)
    );
  });

  it('falls back to the category set minus bit 30 and the any-rank bits for category', () => {
    expect(overridableMask('category')).toBe(
      CATEGORY_OVERRIDABLE & ~(MANAGE_CHANNEL_PERMISSIONS | ANY_RANK_PERMISSIONS)
    );
  });
});

describe('channelCatalog', () => {
  it.each(['text', 'bulletin'] as const)('%s rows from an advertised mask, with bit 30', (type) => {
    expect(shape(channelCatalog(type, TEXT_CHANNEL_OVERRIDABLE))).toEqual([
      {
        name: 'General',
        keys: ['VIEW_TEXT_CHANNELS', 'MANAGE_CHANNELS', 'MANAGE_CHANNEL_PERMISSIONS'],
      },
      { name: 'Text', keys: TEXT_ROWS },
    ]);
  });

  it('text rows from the fallback hide Manage Permissions', () => {
    expect(shape(channelCatalog('text'))).toEqual([
      { name: 'General', keys: ['VIEW_TEXT_CHANNELS', 'MANAGE_CHANNELS'] },
      { name: 'Text', keys: TEXT_ROWS },
    ]);
  });

  it('voice rows from an advertised mask, with bit 30', () => {
    const groups = channelCatalog('voice', VOICE_CHANNEL_OVERRIDABLE);
    expect(shape(groups)).toEqual([
      {
        name: 'General',
        keys: ['VIEW_VOICE_CHANNELS', 'MANAGE_CHANNELS', 'MANAGE_CHANNEL_PERMISSIONS'],
      },
      { name: 'Voice', keys: VOICE_ROWS },
      { name: 'Voice Chat', keys: TEXT_ROWS },
    ]);
    expect(groups[2].note).toBe('Voice channels include a text chat, so these apply here too.');
  });

  it('voice rows from the fallback hide Manage Permissions', () => {
    expect(shape(channelCatalog('voice'))[0]).toEqual({
      name: 'General',
      keys: ['VIEW_VOICE_CHANNELS', 'MANAGE_CHANNELS'],
    });
  });

  it('uses channel copy for View Channel, Manage Channel and the mute rows', () => {
    const rows = channelCatalog('voice', VOICE_CHANNEL_OVERRIDABLE).flatMap((g) => g.permissions);
    const byKey = (k: string) => rows.find((p) => p.key === k);
    expect(byKey('VIEW_VOICE_CHANNELS')?.label).toBe('View Channel');
    expect(byKey('VIEW_VOICE_CHANNELS')?.description).toContain('encryption keys');
    expect(byKey('MANAGE_CHANNELS')?.label).toBe('Manage Channel');
    expect(byKey('MUTE_MEMBERS')?.description).toContain('session mute only');
    expect(byKey('DEAFEN_MEMBERS')?.description).toContain('session deafen only');
  });

  it('marks Manage Channel, Manage Permissions and Manage All Messages dangerous, and no other row', () => {
    const rows = channelCatalog('voice', VOICE_CHANNEL_OVERRIDABLE).flatMap((g) => g.permissions);
    const marked = new Set(rows.filter((p) => p.dangerous).map((p) => p.key));
    expect(marked).toEqual(
      new Set(['MANAGE_CHANNELS', 'MANAGE_CHANNEL_PERMISSIONS', 'MANAGE_ALL_MESSAGES'])
    );
  });

  it('drops a group whose rows the advertised mask all removes', () => {
    const generalOnly = (1n << 9n) | MANAGE_CHANNEL_PERMISSIONS;
    expect(shape(channelCatalog('voice', generalOnly))).toEqual([
      { name: 'General', keys: ['VIEW_VOICE_CHANNELS', 'MANAGE_CHANNEL_PERMISSIONS'] },
    ]);
    expect(channelCatalog('text', 0n)).toEqual([]);
  });

  it('does not mutate the role catalog', () => {
    const before = PERMISSION_CATEGORIES.flatMap((c) => c.permissions).map((p) => p.label);
    channelCatalog('voice', VOICE_CHANNEL_OVERRIDABLE);
    expect(PERMISSION_CATEGORIES.flatMap((c) => c.permissions).map((p) => p.label)).toEqual(before);
  });
});

describe('categoryCatalog', () => {
  it('rows from an advertised mask, with bit 30', () => {
    const groups = categoryCatalog(CATEGORY_OVERRIDABLE);
    expect(shape(groups)).toEqual([
      {
        name: 'General',
        keys: [
          'VIEW_TEXT_CHANNELS',
          'VIEW_VOICE_CHANNELS',
          'MANAGE_CHANNELS',
          'MANAGE_CHANNEL_PERMISSIONS',
        ],
      },
      { name: 'Text', keys: TEXT_ROWS },
      { name: 'Voice', keys: VOICE_ROWS },
    ]);
  });

  it('rows from the fallback hide Manage Permissions', () => {
    expect(shape(categoryCatalog())[0].keys).toEqual([
      'VIEW_TEXT_CHANNELS',
      'VIEW_VOICE_CHANNELS',
      'MANAGE_CHANNELS',
    ]);
  });

  it('says what each group reaches', () => {
    const [general, text, voice] = categoryCatalog(CATEGORY_OVERRIDABLE);
    expect(general.note).toBe(
      'Applies to every channel in this category unless a channel overrides it.'
    );
    expect(text.note).toBe('Also applies to the chat in voice channels.');
    expect(voice.note).toBeUndefined();
  });

  it('describes the view rows by the channels they reach', () => {
    const rows = categoryCatalog(CATEGORY_OVERRIDABLE)[0].permissions;
    expect(rows[0].description).toMatch(/text and bulletin channels in this category/);
    expect(rows[1].description).toMatch(/voice channels in this category/);
  });

  it('has no separate Voice Chat group', () => {
    expect(categoryCatalog(CATEGORY_OVERRIDABLE).map((g) => g.name)).not.toContain('Voice Chat');
  });
});

describe('role catalog', () => {
  it('carries Manage Permissions right after Manage Channels, marked dangerous', () => {
    const general = PERMISSION_CATEGORIES[0].permissions.map((p) => p.key);
    const at = general.indexOf('MANAGE_CHANNELS');
    expect(general[at + 1]).toBe('MANAGE_CHANNEL_PERMISSIONS');
    const row = PERMISSION_CATEGORIES[0].permissions[at + 1];
    expect(row.label).toBe('Manage Permissions');
    expect(row.description).toBe('Change channel and category permission overrides');
    expect(row.dangerous).toBe(true);
  });
});

describe('permissionNames', () => {
  it('names known bits in ascending bit order', () => {
    expect(permissionNames(MANAGE_CHANNEL_PERMISSIONS | (1n << 10n))).toEqual([
      'View Text Channels',
      'Manage Permissions',
    ]);
  });

  it('names an unknown bit by its index', () => {
    expect(permissionNames(1n << 40n)).toEqual(['Unknown permission (bit 40)']);
  });

  it('returns nothing for zero and for a negative value', () => {
    expect(permissionNames(0n)).toEqual([]);
    expect(permissionNames(-1n)).toEqual([]);
  });
});

describe('decimal bitfield decoding is bounded to 20 digits', () => {
  const twentyDigits = '18446744073709551615'; // 2^64 - 1
  const twentyOneDigits = '184467440737095516150';

  it('accepts a 20-digit string exactly', () => {
    expect(parseExactPermissions(twentyDigits)).toBe(18446744073709551615n);
    expect(parsePermissions(twentyDigits)).toBe(18446744073709551615n);
  });

  it('rejects a 21-digit string: exact is null, lenient is 0n', () => {
    expect(parseExactPermissions(twentyOneDigits)).toBeNull();
    expect(parsePermissions(twentyOneDigits)).toBe(0n);
  });

  it('rejects an empty string and a long run of zeros past the bound', () => {
    expect(parseExactPermissions('')).toBeNull();
    expect(parseExactPermissions('0'.repeat(21))).toBeNull();
  });
});

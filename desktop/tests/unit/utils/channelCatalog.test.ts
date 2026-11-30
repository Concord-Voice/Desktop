import { describe, expect, it } from 'vitest';
import {
  ADMINISTRATOR,
  VIEW_TEXT_CHANNELS,
  categoryCatalog,
  channelCatalog,
  overridableMask,
} from '@/renderer/utils/policy/permissions';

function catalogBits(scope: 'text' | 'voice'): bigint {
  return channelCatalog(scope)
    .flatMap((category) => category.permissions)
    .reduce((bits, permission) => bits | permission.bit, 0n);
}

function categoryBits(): bigint {
  return categoryCatalog()
    .flatMap((category) => category.permissions)
    .reduce((bits, permission) => bits | permission.bit, 0n);
}

describe('channel override catalogs', () => {
  it('keeps View Text Channels for text but hides it for voice', () => {
    expect(catalogBits('text') & VIEW_TEXT_CHANNELS).toBe(VIEW_TEXT_CHANNELS);
    expect(catalogBits('voice') & VIEW_TEXT_CHANNELS).toBe(0n);
  });

  it('matches each catalog to the bits accepted on save', () => {
    expect(catalogBits('text')).toBe(overridableMask('text'));
    expect(catalogBits('voice')).toBe(overridableMask('voice'));
    expect(overridableMask('bulletin')).toBe(overridableMask('text'));
    expect(categoryBits()).toBe(overridableMask('category'));
    expect(overridableMask('category') & ADMINISTRATOR).toBe(0n);
  });
});

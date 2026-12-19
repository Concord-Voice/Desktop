import { describe, it, expect } from 'vitest';
import {
  AIRSPACE_LANGUAGES,
  AIRSPACE_TAGS,
  countRunes,
  validateDirectoryDescription,
  validateDirectoryKeywords,
  validateDirectoryTags,
  validateSingleKeyword,
} from '@/renderer/services/directory/directoryValidation';

describe('directoryValidation', () => {
  it('defines 20 standardized tags and 40 primary languages', () => {
    expect(AIRSPACE_TAGS).toHaveLength(20);
    expect(AIRSPACE_LANGUAGES).toHaveLength(40);
  });

  it('counts Unicode codepoints accurately including multi-byte emoji', () => {
    expect(countRunes('🚀🌟')).toBe(2);
    expect(validateDirectoryDescription('a'.repeat(240))).toBeNull();
    expect(validateDirectoryDescription('🚀'.repeat(240))).toBeNull();
    expect(validateDirectoryDescription('🚀'.repeat(241))).toMatch(/240 characters or fewer/);
  });

  it('enforces 2..5 topic tags when listed and <= 5 when unlisted', () => {
    expect(validateDirectoryTags(['gaming'], false)).toBeNull();
    expect(validateDirectoryTags(['gaming'], true)).toMatch(/at least 2/);
    expect(validateDirectoryTags(['gaming', 'community'], true)).toBeNull();
    expect(
      validateDirectoryTags(['gaming', 'community', 'social', 'education', 'art', 'music'], true)
    ).toMatch(/at most 5/);
    expect(validateDirectoryTags(['unknown-tag', 'gaming'], true)).toMatch(/Unsupported/);
  });

  it('validates keywords (0..4, 2..45 runes, case-insensitive deduplication)', () => {
    expect(validateSingleKeyword('a')).toMatch(/2–45/);
    expect(validateSingleKeyword('x'.repeat(46))).toMatch(/2–45/);
    expect(validateSingleKeyword('Rust', ['rust'])).toMatch(/already added/i);
    expect(validateSingleKeyword('TypeScript', ['rust'])).toBeNull();

    expect(validateDirectoryKeywords(['a', 'b', 'c', 'd', 'e'])).toMatch(/at most 4/);
    expect(validateDirectoryKeywords(['Rust', 'rust'])).toMatch(/unique/i);
    expect(validateDirectoryKeywords(['Rust', 'Go', '🎮'])).toMatch(/2–45/);
    expect(validateDirectoryKeywords(['Rust', 'Go', '🎮🎮'])).toBeNull();
  });
});

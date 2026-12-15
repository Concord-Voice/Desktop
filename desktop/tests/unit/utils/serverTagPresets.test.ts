import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SERVER_TAG_COLOR,
  DEFAULT_SERVER_TAG_ICON,
  SERVER_TAG_COLOR_KEYS,
  SERVER_TAG_COLOR_PRESETS,
  SERVER_TAG_ICON_KEYS,
  SERVER_TAG_ICON_PRESETS,
  countServerTagRunes,
  countServerTagUtf8Bytes,
  getServerTagColorPreset,
  getServerTagIconPreset,
  isServerTagColorKey,
  isServerTagIconKey,
  validateServerTagTextDraft,
} from '@/renderer/utils/ui/serverTagPresets';

describe('serverTagPresets', () => {
  it('exposes the 16 curated icons and 12 curated WCAG AA colors', () => {
    expect(SERVER_TAG_ICON_KEYS).toHaveLength(16);
    expect(SERVER_TAG_ICON_PRESETS).toHaveLength(16);
    expect(SERVER_TAG_COLOR_KEYS).toHaveLength(12);
    expect(SERVER_TAG_COLOR_PRESETS).toHaveLength(12);

    for (const key of SERVER_TAG_ICON_KEYS) {
      expect(isServerTagIconKey(key)).toBe(true);
      expect(getServerTagIconPreset(key).key).toBe(key);
    }
    for (const key of SERVER_TAG_COLOR_KEYS) {
      expect(isServerTagColorKey(key)).toBe(true);
      expect(getServerTagColorPreset(key).key).toBe(key);
    }
  });

  it('guards lookups with Object.hasOwn against prototype and unknown keys', () => {
    for (const bad of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'unknown', '']) {
      expect(isServerTagIconKey(bad)).toBe(false);
      expect(getServerTagIconPreset(bad).key).toBe(DEFAULT_SERVER_TAG_ICON);
      expect(isServerTagColorKey(bad)).toBe(false);
      expect(getServerTagColorPreset(bad).key).toBe(DEFAULT_SERVER_TAG_COLOR);
    }
    expect(getServerTagIconPreset(undefined).key).toBe(DEFAULT_SERVER_TAG_ICON);
    expect(getServerTagColorPreset(undefined).key).toBe(DEFAULT_SERVER_TAG_COLOR);
  });

  it('validates Unicode rune length, UTF-8 byte ceiling, whitespace, delimiters, and combining marks', () => {
    expect(validateServerTagTextDraft('APEX')).toBeNull();
    expect(validateServerTagTextDraft('日本語')).toBeNull();
    expect(countServerTagRunes('日本語')).toBe(3);
    expect(countServerTagUtf8Bytes('日本語')).toBe(9);

    expect(validateServerTagTextDraft('A')).toMatch(/2–5 characters/);
    expect(validateServerTagTextDraft('ABCDEF')).toMatch(/2–5 characters/);
    expect(validateServerTagTextDraft('AB CD')).toMatch(/spaces|whitespace/i);
    expect(validateServerTagTextDraft('<tag>')).toMatch(/markup|quote/i);
    expect(validateServerTagTextDraft('a\u0301b')).toBeNull(); // NFC composes á to 2 runes
    expect(validateServerTagTextDraft('a\u0301\u0302b')).toMatch(/invisible|combining/i);
    expect(validateServerTagTextDraft('AB\u200BC')).toMatch(/invisible|combining/i);
  });
});

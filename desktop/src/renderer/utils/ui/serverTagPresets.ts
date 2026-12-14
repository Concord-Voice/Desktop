import {
  type LucideIcon,
  Shield,
  Star,
  Flame,
  Zap,
  Crown,
  Swords,
  Compass,
  Rocket,
  Gem,
  Leaf,
  Heart,
  Music,
  Gamepad2,
  Code,
  Globe,
  Sparkles,
} from 'lucide-react';

/**
 * Curated server-tag icon and color registries (#2477).
 *
 * Mirrors the authoritative control-plane allowlists in
 * `services/control-plane/internal/servertag/servertag.go`. Lookups use
 * `Object.hasOwn` so prototype keys (e.g. `toString`, `__proto__`) or unknown
 * future keys fail safely to the default icon/color without throwing.
 */

export const SERVER_TAG_MIN_RUNES = 2;
export const SERVER_TAG_MAX_RUNES = 5;
export const SERVER_TAG_MAX_UTF8_BYTES = 20;

export const SERVER_TAG_ICON_KEYS = [
  'shield',
  'star',
  'flame',
  'zap',
  'crown',
  'swords',
  'compass',
  'rocket',
  'gem',
  'leaf',
  'heart',
  'music',
  'gamepad',
  'code',
  'globe',
  'sparkles',
] as const;

export type ServerTagIconKey = (typeof SERVER_TAG_ICON_KEYS)[number];

export interface ServerTagIconPreset {
  readonly key: ServerTagIconKey;
  readonly label: string;
  readonly Icon: LucideIcon;
}

export const SERVER_TAG_ICON_PRESETS: readonly ServerTagIconPreset[] = Object.freeze([
  { key: 'shield', label: 'Shield', Icon: Shield },
  { key: 'star', label: 'Star', Icon: Star },
  { key: 'flame', label: 'Flame', Icon: Flame },
  { key: 'zap', label: 'Bolt', Icon: Zap },
  { key: 'crown', label: 'Crown', Icon: Crown },
  { key: 'swords', label: 'Swords', Icon: Swords },
  { key: 'compass', label: 'Compass', Icon: Compass },
  { key: 'rocket', label: 'Rocket', Icon: Rocket },
  { key: 'gem', label: 'Gem', Icon: Gem },
  { key: 'leaf', label: 'Leaf', Icon: Leaf },
  { key: 'heart', label: 'Heart', Icon: Heart },
  { key: 'music', label: 'Music', Icon: Music },
  { key: 'gamepad', label: 'Gamepad', Icon: Gamepad2 },
  { key: 'code', label: 'Code', Icon: Code },
  { key: 'globe', label: 'Globe', Icon: Globe },
  { key: 'sparkles', label: 'Sparkles', Icon: Sparkles },
]);

const ICON_BY_KEY: Readonly<Record<string, ServerTagIconPreset>> = Object.freeze(
  Object.fromEntries(SERVER_TAG_ICON_PRESETS.map((preset) => [preset.key, preset]))
);

export const DEFAULT_SERVER_TAG_ICON: ServerTagIconKey = 'shield';

export function isServerTagIconKey(key: string): key is ServerTagIconKey {
  return Object.hasOwn(ICON_BY_KEY, key);
}

export function getServerTagIconPreset(key: string | undefined): ServerTagIconPreset {
  if (key && Object.hasOwn(ICON_BY_KEY, key)) {
    return ICON_BY_KEY[key];
  }
  return ICON_BY_KEY[DEFAULT_SERVER_TAG_ICON];
}

export const SERVER_TAG_COLOR_KEYS = [
  'rose',
  'crimson',
  'ember',
  'amber',
  'lime',
  'emerald',
  'teal',
  'sky',
  'cobalt',
  'indigo',
  'violet',
  'slate',
] as const;

export type ServerTagColorKey = (typeof SERVER_TAG_COLOR_KEYS)[number];

export interface ServerTagColorPreset {
  readonly key: ServerTagColorKey;
  readonly label: string;
  /** Representative swatch fill used in the Settings color picker. */
  readonly swatch: string;
}

export const SERVER_TAG_COLOR_PRESETS: readonly ServerTagColorPreset[] = Object.freeze([
  { key: 'rose', label: 'Rose', swatch: '#f43f5e' },
  { key: 'crimson', label: 'Crimson', swatch: '#dc2626' },
  { key: 'ember', label: 'Ember', swatch: '#ea580c' },
  { key: 'amber', label: 'Amber', swatch: '#d97706' },
  { key: 'lime', label: 'Lime', swatch: '#65a30d' },
  { key: 'emerald', label: 'Emerald', swatch: '#059669' },
  { key: 'teal', label: 'Teal', swatch: '#0d9488' },
  { key: 'sky', label: 'Sky', swatch: '#0284c7' },
  { key: 'cobalt', label: 'Cobalt', swatch: '#2563eb' },
  { key: 'indigo', label: 'Indigo', swatch: '#4f46e5' },
  { key: 'violet', label: 'Violet', swatch: '#7c3aed' },
  { key: 'slate', label: 'Slate', swatch: '#64748b' },
]);

const COLOR_BY_KEY: Readonly<Record<string, ServerTagColorPreset>> = Object.freeze(
  Object.fromEntries(SERVER_TAG_COLOR_PRESETS.map((preset) => [preset.key, preset]))
);

export const DEFAULT_SERVER_TAG_COLOR: ServerTagColorKey = 'slate';

export function isServerTagColorKey(key: string): key is ServerTagColorKey {
  return Object.hasOwn(COLOR_BY_KEY, key);
}

export function getServerTagColorPreset(key: string | undefined): ServerTagColorPreset {
  if (key && Object.hasOwn(COLOR_BY_KEY, key)) {
    return COLOR_BY_KEY[key];
  }
  return COLOR_BY_KEY[DEFAULT_SERVER_TAG_COLOR];
}

const FORBIDDEN_DELIMITERS = /[<>&"'`/\\]/;
const WHITESPACE_RE = /\s/;
const CONTROL_OR_COMBINING_RE =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Mn}\p{Me}\p{Mc}\u115F\u1160\u2800\u3164\uFFA0]/u;

/** Count Unicode code points (runes), matching Go `utf8.RuneCountInString`. */
export function countServerTagRunes(text: string): number {
  return Array.from(text.normalize('NFC')).length;
}

/** Count UTF-8 bytes of the NFC-normalized string, matching Go `len(nfcText)`. */
export function countServerTagUtf8Bytes(text: string): number {
  return new TextEncoder().encode(text.normalize('NFC')).length;
}

/**
 * Lightweight client-side pre-validation for instant form feedback.
 * The control plane remains the sole authority (including reserved-word folding).
 */
export function validateServerTagTextDraft(raw: string): string | null {
  const normalized = raw.normalize('NFC');
  const runes = Array.from(normalized);
  if (runes.length < SERVER_TAG_MIN_RUNES || runes.length > SERVER_TAG_MAX_RUNES) {
    return `Tag must be ${SERVER_TAG_MIN_RUNES}–${SERVER_TAG_MAX_RUNES} characters.`;
  }
  if (countServerTagUtf8Bytes(normalized) > SERVER_TAG_MAX_UTF8_BYTES) {
    return `Tag must be at most ${SERVER_TAG_MAX_UTF8_BYTES} UTF-8 bytes.`;
  }
  if (WHITESPACE_RE.test(normalized)) {
    return 'Tag cannot contain spaces or whitespace.';
  }
  if (FORBIDDEN_DELIMITERS.test(normalized)) {
    return 'Tag cannot contain markup or quote characters.';
  }
  if (CONTROL_OR_COMBINING_RE.test(normalized)) {
    return 'Tag cannot contain invisible or combining characters.';
  }
  return null;
}

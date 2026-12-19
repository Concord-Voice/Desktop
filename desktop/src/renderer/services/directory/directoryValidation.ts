export interface AirspaceTagOption {
  slug: string;
  label: string;
}

export const AIRSPACE_TAGS: readonly AirspaceTagOption[] = [
  { slug: 'gaming', label: 'Gaming' },
  { slug: 'community', label: 'Community' },
  { slug: 'social', label: 'Social' },
  { slug: 'education', label: 'Education' },
  { slug: 'professional', label: 'Professional' },
  { slug: 'creative', label: 'Creative' },
  { slug: 'art', label: 'Art' },
  { slug: 'music', label: 'Music' },
  { slug: 'technology', label: 'Technology' },
  { slug: 'programming', label: 'Programming' },
  { slug: 'science', label: 'Science' },
  { slug: 'sports', label: 'Sports' },
  { slug: 'fitness', label: 'Fitness' },
  { slug: 'anime', label: 'Anime' },
  { slug: 'movies-tv', label: 'Movies & TV' },
  { slug: 'books', label: 'Books' },
  { slug: 'tabletop', label: 'Tabletop' },
  { slug: 'food-cooking', label: 'Food & Cooking' },
  { slug: 'travel', label: 'Travel' },
  { slug: 'support', label: 'Support' },
] as const;

const TAG_LABEL_MAP = new Map(AIRSPACE_TAGS.map((t) => [t.slug, t.label]));

export function getAirspaceTagLabel(slug: string): string {
  return TAG_LABEL_MAP.get(slug) ?? slug;
}

export interface AirspaceLanguageOption {
  code: string;
  label: string;
}

export const AIRSPACE_LANGUAGES: readonly AirspaceLanguageOption[] = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
  { code: 'nl', label: 'Dutch' },
  { code: 'pl', label: 'Polish' },
  { code: 'ru', label: 'Russian' },
  { code: 'uk', label: 'Ukrainian' },
  { code: 'tr', label: 'Turkish' },
  { code: 'ar', label: 'Arabic' },
  { code: 'hi', label: 'Hindi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'id', label: 'Indonesian' },
  { code: 'vi', label: 'Vietnamese' },
  { code: 'th', label: 'Thai' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'sv', label: 'Swedish' },
  { code: 'no', label: 'Norwegian' },
  { code: 'da', label: 'Danish' },
  { code: 'fi', label: 'Finnish' },
  { code: 'cs', label: 'Czech' },
  { code: 'el', label: 'Greek' },
  { code: 'he', label: 'Hebrew' },
  { code: 'hu', label: 'Hungarian' },
  { code: 'ro', label: 'Romanian' },
  { code: 'bg', label: 'Bulgarian' },
  { code: 'hr', label: 'Croatian' },
  { code: 'sk', label: 'Slovak' },
  { code: 'sl', label: 'Slovenian' },
  { code: 'sr', label: 'Serbian' },
  { code: 'ca', label: 'Catalan' },
  { code: 'ms', label: 'Malay' },
  { code: 'tl', label: 'Tagalog' },
  { code: 'fa', label: 'Persian' },
  { code: 'ur', label: 'Urdu' },
  { code: 'multi', label: 'Multilingual' },
] as const;

const LANGUAGE_LABEL_MAP = new Map(AIRSPACE_LANGUAGES.map((l) => [l.code, l.label]));

export function getAirspaceLanguageLabel(code: string): string {
  return LANGUAGE_LABEL_MAP.get(code) ?? code;
}

export type AirspaceSort = 'newest' | 'members_desc' | 'name_asc';

export const AIRSPACE_SORT_OPTIONS: ReadonlyArray<{ value: AirspaceSort; label: string }> = [
  { value: 'newest', label: 'Newest' },
  { value: 'members_desc', label: 'Most Members' },
  { value: 'name_asc', label: 'A–Z' },
] as const;

export const MAX_DESCRIPTION_RUNES = 240;
export const MIN_TAGS_LISTED = 2;
export const MAX_TAGS = 5;
export const MAX_KEYWORDS = 4;
export const MIN_KEYWORD_RUNES = 2;
export const MAX_KEYWORD_RUNES = 45;
export const MAX_KEYWORD_BYTES = 180;
export const MAX_SERVER_TAG_FILTER_RUNES = 16;

export function countRunes(input: string): number {
  return [...input.normalize('NFC')].length;
}

export function utf8ByteLength(input: string): number {
  return new TextEncoder().encode(input).length;
}

export function validateDirectoryDescription(raw: string): string | null {
  const trimmed = raw.trim().normalize('NFC');
  if (countRunes(trimmed) > MAX_DESCRIPTION_RUNES) {
    return `Description must be ${MAX_DESCRIPTION_RUNES} characters or fewer.`;
  }
  return null;
}

export function validateDirectoryTags(tags: readonly string[], isListed: boolean): string | null {
  const allowed = new Set<string>(AIRSPACE_TAGS.map((t) => t.slug));
  for (const tag of tags) {
    if (!allowed.has(tag)) {
      return `Unsupported topic tag: ${tag}.`;
    }
  }
  if (isListed && tags.length < MIN_TAGS_LISTED) {
    return `Select at least ${MIN_TAGS_LISTED} topic tags to list in Airspace.`;
  }
  if (tags.length > MAX_TAGS) {
    return `Select at most ${MAX_TAGS} topic tags.`;
  }
  return null;
}

export function normalizeKeywordCandidate(raw: string): string {
  return raw.trim().normalize('NFC');
}

export function validateSingleKeyword(
  raw: string,
  existing: readonly string[] = []
): string | null {
  const normalized = normalizeKeywordCandidate(raw);
  const runes = countRunes(normalized);
  if (runes < MIN_KEYWORD_RUNES || runes > MAX_KEYWORD_RUNES) {
    return `Each keyword must be ${MIN_KEYWORD_RUNES}–${MAX_KEYWORD_RUNES} characters.`;
  }
  if (utf8ByteLength(normalized) > MAX_KEYWORD_BYTES) {
    return `Keyword exceeds the ${MAX_KEYWORD_BYTES}-byte limit.`;
  }
  const lower = normalized.toLowerCase();
  if (existing.some((k) => k.toLowerCase() === lower)) {
    return 'That keyword is already added.';
  }
  return null;
}

export function validateDirectoryKeywords(keywords: readonly string[]): string | null {
  if (keywords.length > MAX_KEYWORDS) {
    return `Add at most ${MAX_KEYWORDS} keywords.`;
  }
  const seen = new Set<string>();
  for (const kw of keywords) {
    const err = validateSingleKeyword(kw);
    if (err) return err;
    const lower = normalizeKeywordCandidate(kw).toLowerCase();
    if (seen.has(lower)) {
      return 'Keywords must be unique.';
    }
    seen.add(lower);
  }
  return null;
}

// Pure changelog parsing/selection shared by main (remote release notes) and
// renderer (post-update ChangelogModal #1857).
// Zero DOM, React, Electron, or IO imports — safe for tsconfig.main.json and browser bundles.

export interface ChangelogSection {
  /** Comparable numeric triple parsed from the heading label, e.g. '0.2.0'. */
  version: string;
  /** Raw heading token inside the brackets, e.g. '0.2.0-Beta'. */
  label: string;
  /** ISO date from the heading when present. */
  date: string | null;
  /** Markdown body between this heading and the next version heading. */
  body: string;
  /**
   * The brand-voice summary zone: body text ABOVE the first `### ` category
   * heading. Empty string when a section has no preamble.
   */
  preamble: string;
}

export interface ReleaseSummary {
  headline: string;
  highlights: string[];
  counts: { added: number; changed: number; fixed: number; security: number };
}

export type ChangelogDecision = { kind: 'none' } | { kind: 'record' } | { kind: 'show' };

// Matches: ## [0.2.48] - 2026-10-04 (Keep a Changelog 1.1; optional trailing annotation)
// Dash variants tolerated: em/en dash or hyphen.
const HEADING_RE = /^## \[([^\]]+)\](?:\s*[—–-]+\s*(\d{4}-\d{2}-\d{2}))?/;
const UNRELEASED_HEADING_RE = /^## \[(?:prerelease|unreleased)\](?:\s|$)/i;
const VERSION_PREFIX_RE = /^(\d+\.\d+\.\d+)/;
const NORMALIZE_TRIPLE_RE = /^v?(\d+\.\d+\.\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const CATEGORY_PREFIX = '### ';
const BLOCKQUOTE_RE = /^\s*>/;
// CommonMark fence opener — up to three leading spaces, then ``` or ~~~.
const FENCE_RE = /^\s{0,3}(```|~~~)/;

function updateFenceMarker(current: string | null, line: string): string | null {
  const marker = FENCE_RE.exec(line)?.[1];
  if (!marker) return current;
  if (current === null) return marker;
  return current === marker ? null : current;
}

/**
 * Extract the leading numeric `X.Y.Z` triple from standard, prerelease, or pilot
 * versions (e.g. `0.7.0-pilot.1` -> `0.7.0`, `v1.2.3` -> `1.2.3`).
 */
export function normalizeSemverTriple(version: string): string | null {
  const match = NORMALIZE_TRIPLE_RE.exec(version.trim());
  return match ? match[1] : null;
}

function resolveSkippingState(
  line: string,
  skipping: boolean
): { skipping: boolean; skipLine: boolean } {
  if (UNRELEASED_HEADING_RE.test(line)) {
    return { skipping: true, skipLine: true };
  }
  if (skipping && HEADING_RE.test(line)) {
    return { skipping: false, skipLine: false };
  }
  return { skipping, skipLine: skipping };
}

/**
 * Fence-aware removal of any `## [Prerelease]` or `## [Unreleased]` section
 * (case-insensitive) up to the next `## [...]` heading or EOF.
 */
export function stripUnreleasedSections(raw: string): string {
  const out: string[] = [];
  let fenceMarker: string | null = null;
  let skipping = false;

  for (const line of raw.split('\n')) {
    const nextFence = updateFenceMarker(fenceMarker, line);
    if (nextFence !== fenceMarker) {
      fenceMarker = nextFence;
      if (!skipping) out.push(line);
      continue;
    }

    if (fenceMarker === null) {
      const state = resolveSkippingState(line, skipping);
      skipping = state.skipping;
      if (state.skipLine) continue;
    }

    if (!skipping) out.push(line);
  }

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function findCategoryBoundary(bodyLines: readonly string[]): number {
  let fenceMarker: string | null = null;
  for (let i = 0; i < bodyLines.length; i++) {
    const nextFence = updateFenceMarker(fenceMarker, bodyLines[i]);
    if (nextFence !== fenceMarker) {
      fenceMarker = nextFence;
      continue;
    }
    if (fenceMarker === null && bodyLines[i].startsWith(CATEGORY_PREFIX)) return i;
  }
  return -1;
}

function extractPreamble(bodyLines: readonly string[]): string {
  const boundary = findCategoryBoundary(bodyLines);
  if (boundary === -1) return '';
  const zone = bodyLines.slice(0, boundary);
  const hasProse = zone.some((l) => l.trim() !== '' && !BLOCKQUOTE_RE.test(l));
  return hasProse ? zone.join('\n').trim() : '';
}

function parseSectionHeading(line: string): { matched: boolean; section: ChangelogSection | null } {
  const heading = HEADING_RE.exec(line);
  if (!heading) return { matched: false, section: null };
  const versionMatch = VERSION_PREFIX_RE.exec(heading[1]);
  if (!versionMatch) return { matched: true, section: null };
  return {
    matched: true,
    section: {
      version: versionMatch[1],
      label: heading[1],
      date: heading[2] ?? null,
      body: '',
      preamble: '',
    },
  };
}

export function parseChangelog(raw: string): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  let current: ChangelogSection | null = null;
  let fenceMarker: string | null = null;
  const bodyLines: string[] = [];

  const flush = () => {
    if (current) {
      current.body = bodyLines.join('\n').trim();
      current.preamble = extractPreamble(bodyLines);
      sections.push(current);
    }
    bodyLines.length = 0;
  };

  for (const line of raw.split('\n')) {
    const nextFence = updateFenceMarker(fenceMarker, line);
    if (nextFence !== fenceMarker) {
      fenceMarker = nextFence;
      if (current) bodyLines.push(line);
      continue;
    }
    if (fenceMarker === null) {
      const parsed = parseSectionHeading(line);
      if (parsed.matched) {
        flush();
        current = parsed.section;
        continue;
      }
    }
    if (current) bodyLines.push(line);
  }
  flush();
  return sections;
}

/**
 * Compare two semver strings numerically using their normalized `X.Y.Z` triples.
 * Accepts prerelease/pilot suffixes (e.g. `0.7.0-pilot.1` compares as `0.7.0`).
 * Returns negative when a < b, 0 when equal, positive when a > b, or null when unparseable.
 */
export function compareSemver(a: string, b: string): number | null {
  const na = normalizeSemverTriple(a);
  const nb = normalizeSemverTriple(b);
  if (!na || !nb) return null;
  const pa = na.split('.').map(Number);
  const pb = nb.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * Sections with sinceExclusive < version <= untilInclusive, preserving the
 * file's newest-first order. Sections whose version fails to compare are skipped.
 */
export function sectionsBetween(
  sections: ChangelogSection[],
  sinceExclusive: string,
  untilInclusive: string
): ChangelogSection[] {
  return sections.filter((s) => {
    const aboveSince = compareSemver(s.version, sinceExclusive);
    const atOrBelowUntil = compareSemver(s.version, untilInclusive);
    return aboveSince !== null && atOrBelowUntil !== null && aboveSince > 0 && atOrBelowUntil <= 0;
  });
}

/**
 * Startup decision table (spec §5.1): null lastSeen -> record silently;
 * equal -> nothing; upgrade -> show; downgrade or unparseable -> record silently.
 */
export function decideChangelogAction(lastSeen: string | null, current: string): ChangelogDecision {
  if (compareSemver(current, current) === null) return { kind: 'none' };
  if (lastSeen === null) return { kind: 'record' };
  const cmp = compareSemver(lastSeen, current);
  if (cmp === null) return { kind: 'record' };
  if (cmp === 0) return { kind: 'none' };
  if (cmp > 0) return { kind: 'record' };
  return { kind: 'show' };
}

type CategoryKey = 'added' | 'changed' | 'fixed' | 'security';

const CATEGORY_MAP: Record<string, CategoryKey> = {
  added: 'added',
  changed: 'changed',
  fixed: 'fixed',
  security: 'security',
};

function scanSectionCategories(
  body: string,
  counts: { added: number; changed: number; fixed: number; security: number },
  highlights: string[]
): void {
  let activeCategory: CategoryKey | null = null;
  let fenceMarker: string | null = null;

  for (const line of body.split('\n')) {
    const nextFence = updateFenceMarker(fenceMarker, line);
    if (nextFence !== fenceMarker) {
      fenceMarker = nextFence;
      continue;
    }
    if (fenceMarker !== null) continue;

    if (line.startsWith(CATEGORY_PREFIX)) {
      const heading = line.slice(CATEGORY_PREFIX.length).trim().toLowerCase();
      activeCategory = CATEGORY_MAP[heading] ?? null;
      continue;
    }
    if (activeCategory && line.startsWith('- ')) {
      counts[activeCategory] += 1;
      if (highlights.length < 4) {
        highlights.push(line.slice(2).trim());
      }
    }
  }
}

/**
 * Always produces a non-empty summary header covering major features, changes,
 * and bug fixes for the post-update changelog modal.
 */
export function buildReleaseSummary(
  sections: readonly ChangelogSection[],
  currentVersion: string,
  fallbackSections?: readonly ChangelogSection[]
): ReleaseSummary {
  const counts = { added: 0, changed: 0, fixed: 0, security: 0 };
  const highlights: string[] = [];

  let effectiveSections: readonly ChangelogSection[];
  if (sections.length > 0) {
    effectiveSections = sections;
  } else if (fallbackSections) {
    effectiveSections = fallbackSections.slice(0, 1);
  } else {
    effectiveSections = [];
  }

  for (const section of effectiveSections) {
    scanSectionCategories(section.body, counts, highlights);
  }

  const firstPreamble = effectiveSections.find((s) => s.preamble.trim().length > 0)?.preamble;
  let headline: string;
  if (sections.length > 0 && firstPreamble) {
    headline = firstPreamble;
  } else if (sections.length > 0) {
    const releaseWord = sections.length === 1 ? 'release' : 'releases';
    headline = `Highlights from ${sections.length} ${releaseWord} up to v${currentVersion}.`;
  } else if (firstPreamble) {
    headline = `Updated to v${currentVersion}. Latest documented release highlights: ${firstPreamble}`;
  } else {
    headline = `You've been updated to v${currentVersion}. Review the latest features, changes, and bug fixes in the changelog below.`;
  }

  return { headline, highlights, counts };
}

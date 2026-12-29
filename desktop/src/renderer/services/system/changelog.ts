// Re-export the pure shared changelog parser so renderer imports stay unchanged.
export {
  buildReleaseSummary,
  compareSemver,
  decideChangelogAction,
  normalizeSemverTriple,
  parseChangelog,
  sectionsBetween,
  stripUnreleasedSections,
  type ChangelogDecision,
  type ChangelogSection,
  type ReleaseSummary,
} from '../../../shared/changelog';

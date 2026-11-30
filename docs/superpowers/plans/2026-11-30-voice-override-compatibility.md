# Voice override compatibility plan

1. Define pinned text, voice, and category override masks and derive their catalogs.
2. Let the override panel render a supplied catalog and mask outgoing masks before upserts.
3. Wire channel and category modals to their matching fallback catalog.
4. Add regression coverage, update `[Prerelease]`, and validate the narrow test, lint, and typecheck checks.

Hosted follow-up: after this Desktop revision merges to `main`, resolve and pin that merged revision; do not pin this implementation branch.

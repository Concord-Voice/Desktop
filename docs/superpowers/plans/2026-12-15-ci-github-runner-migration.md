# Desktop GitHub-hosted runner migration plan

See [the design](../specs/2026-12-15-ci-github-runner-migration-design.md).

1. Move the Desktop coverage matrix to `ubuntu-24.04` and pass a four-way
   shard value to Vitest.
2. Add the two new artifact downloads and fail the coverage merge if any of
   the four inputs or its merged output is empty.
3. Remove retired custom runner labels from actionlint and add a structural
   workflow test for the four-shard gate.
4. Run the focused protected-workflow test, actionlint, and a YAML parse of the
   modified workflow. Review the protected workflow pins only after this change
   is on `main`.

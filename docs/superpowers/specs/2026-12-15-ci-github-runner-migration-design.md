# Desktop GitHub-hosted runner migration

Date: 2026-12-15

## Decision

The remaining public Desktop coverage job moves from an 8-vCPU managed runner
to GitHub's standard `ubuntu-24.04` runner. Public standard Linux runners have
four vCPUs, so the existing two-way Vitest split becomes four shards. The
workflow keeps one formatting, build, and dependency-audit execution on shard
one, and each shard retains its own coverage artifact.

The merge job downloads and requires all four nonempty reports before producing
the unchanged `desktop-coverage` artifact. A missing or empty report fails the
merge job and withholds partial coverage from Sonar.

## Boundaries

- The protected required-workflow pins stay unchanged. They can only move after
  this revision is reviewed and reachable from `main`.
- macOS, Windows, arm64, signing, release, and native-probe workflows are
  unchanged.
- This public-repository runner label is supplied by GitHub and needs no custom
  actionlint registration.

## Acceptance criteria

1. No Desktop workflow uses a Blacksmith runner label.
2. The coverage matrix has four GitHub-hosted `ubuntu-24.04` shards.
3. The merge job downloads, checks, and merges all four reports.
4. The protected Sonar workflow test and actionlint pass.

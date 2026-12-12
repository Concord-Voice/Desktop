# Desktop OSV remediation design

**Date:** 2026-12-12
**Branch:** `fix/desktop-osv-dec12`
**Scope:** Desktop development dependency resolution, scanner policy, and dependency compatibility tests.

## Goal

Resolve the OSV findings for `minimatch` and `tar` without widening the
application runtime dependency surface or weakening the repository's normal
seven-day package release-age policy.

## Decisions

| Area | Decision | Rationale |
| --- | --- | --- |
| `minimatch` | Resolve modern callers at `11.0.10`, including the private legacy adapter's upstream alias and the isolated license-checker lockfile. | `11.0.10` fixes the reported `11.0.9` advisory while retaining the tested legacy adapter boundary for old callers. |
| Direct native builds | Upgrade Desktop's direct `node-gyp` to `13.2.0`. | This release uses tar 8's asynchronous input contract for header extraction. The one-release age exception applies only to this package version. |
| Electron rebuild | Override the `@electron/rebuild@4.2.1` nested `node-gyp` dependency to `13.2.0`. | The shipped Electron rebuild release still declares node-gyp 12, whose header-download path expects tar's former stream API. The override must be recorded as an explicit range skew. |
| Packaging | Override the `app-builder-lib@26.18.0` nested `tar` dependency to `8.1.3`. | Its file-based archive operations use tar's retained promise API. Keep this override scoped to the known consumer. |
| Tar resolution | Resolve `tar` at `8.1.3` for the direct node-gyp path and the scoped packaging path. | It clears the tar OSV findings and is outside the affected tar 8.0.0 through 8.0.1 range. |
| Exceptions | Remove tar-specific npm-audit allowlist entries and the `tar@7.5.24` OSV package override only after the candidate resolves tar 8 and scans clean. | A scanner exception must not outlive the fixed package graph. |

The existing release-age setting stays at seven days. The `node-gyp@13.2.0`
exception is documented in the package rationale and is not a general bypass
for newer transitive versions.

## Compatibility boundary

`tar` 8 removes the Node stream returned by the tar 7 extraction API. The
candidate must prove both affected paths:

1. A cold `node-gyp install --ensure` downloads, verifies and extracts ordinary
   Node or Electron headers with direct node-gyp and the Electron rebuild path.
2. `app-builder-lib` creates and extracts a normal toolset archive using its
   file, working-directory and strip options, then Desktop completes native
   rebuild and packaging.

The legacy glob and minimatch adapters remain packed local dependencies. Their
public call contracts do not change.

## Acceptance criteria

- Clean installs resolve `minimatch@11.0.10`, `node-gyp@13.2.0` on both
  affected paths, and `tar@8.1.3` for all affected consumers.
- `npm run test:dependency-compat`, the isolated license-checker test,
  override-range lint, registry validation, supply-chain IOC checks, typecheck,
  native rebuild, application build and unsigned local packaging pass.
- Recursive OSV scanning has no finding for minimatch or tar. The
  allowlist-aware npm audit gate passes with removed tar entries.
- Check native Windows and Linux results independently where CI supplies them.
  Record any gaps before merge. A macOS build covers only macOS.

## Rollback

Revert the dependency migration and its lockfile and test changes together if
a supported build regresses. Keep the tar findings visible during rollback.
Reinstating an expired exception requires a separate security decision.

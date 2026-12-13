# Desktop dependency and screen picker quality gate

The [main analysis](https://github.com/Concord-Voice/Desktop/runs/151227990247)
on `0c2ecbab` flagged 28 open dependency rows and one critical maintainability
issue. Sonar counts a vulnerability against each affected package version.
Undici accounts for 26 rows (12 Medium and 14 Low) across two versions.

## Dependency choices

Keep the ranges declared by the three development tools. Resolve
`@electron/get`'s optional `^7.24.4` to 7.30.5, and resolve jsdom's
`^8.12.3` and node-gyp's `^8.4.1` to 8.14.1. Both releases were published
on December 4 and meet the seven-day minimum. A lockfile update preserves
the existing majors without adding an override or changing runtime dependencies.
Verify the installed tree and exercise the header download and jsdom paths.

Two Low rows for CVE-2026-138148 remain on picomatch 4.0.4 and 4.0.7.
Sonar listed no fix on December 13. The dependency appears in the Desktop
build and test graph and the Concord Bridge lockfile. Recheck both graphs
when a fixed release is published. Keep the findings open and preserve the
existing scanner policies. A passing PR check alone cannot establish the
result on main.

## Screen sharing

Sonar rule typescript:S3776 measured cognitive complexity of 16 against a
limit of 15 in ScreenSharePicker. Move the audio preference decision into
one file-local pure function. Use the live choice, including an explicit
opt-out, only when a share is active and its verdict offers audio. Otherwise
use the saved choice. Keep the same store subscriptions, initial state and
synchronization until the first local edit. Leave the modal, tabs, keyboard
behavior, accessibility attributes and platform capabilities unchanged.

## Verification and rollback

Exercise the live override, unsupported target and saved preference paths.
Require a clean install, dependency compatibility checks, renderer tests,
type checking and the PR quality gate. Verify the next main analysis
separately for both Undici lines and the picker rule. Each change can be
reverted independently. Reverting the lockfile restores the flagged versions.

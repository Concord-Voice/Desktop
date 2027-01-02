# Cutting a Desktop release

Desktop builds release artifacts but never signs or publishes them. Release-Ops does both
(runbook step D2).

1. Merge a PR that promotes `[Prerelease]` in `CHANGELOG.md` and bumps
   `desktop/package.json`:
   `./.github/scripts/promote-unreleased-changelog.sh <next> && cd desktop && npm version <next> --no-git-tag-version`.
2. Main CI checks for an untagged version nightly at 07:00 UTC. A `risk: hotfix`
   merge can start the same gates immediately. After the checks and SHA-bound
   build pass, Release-Ops creates the protected tag `v<next>` at that SHA.
3. `.github/workflows/release.yml` checks that the tag matches the version and that the
   commit is on `main`. It builds the six unsigned legs on GitHub-hosted runners, uploads
   them, and attests each uploaded file's build provenance. It holds no secret and writes
   no release.
4. When that run succeeds, the Release Trigger App starts Release-Ops' verify. Verify
   checks every file's attestation against `release.yml` at the tag and SHA, then creates
   the draft release here.
5. The Release Trigger App starts signing in Release-Ops after verification passes.
   Publish-back uploads the signed assets and update manifests and publishes the release.

`verify-unsigned-desktop.py` (run by `lint-pr-release-trust.sh`) keeps `release.yml` to
attestation permissions only. It fails when the release packaging steps drift from
`build-desktop.yml`'s, or when an uploaded path is not attested.

## High-risk staged rollouts

For high-risk releases (Electron, Chromium, or `mediasoup` major bumps, native
capture ABI changes, or updater/fuses changes), follow the
[Desktop Staged-Rollout Playbook](runbooks/staged-rollout-playbook.md):

1. Set `DESKTOP_INITIAL_STAGING_PERCENTAGE=5` in `Release-Ops` before tagging so
   `sign-desktop.yml` emits `stagingPercentage: 5` in `latest*.yml`.
2. Step the rollout (`5 → 25 → 50 → 100`) or halt (`0`) via `Release-Ops`'s
   `desktop-rollout.yml` workflow, which updates `rollout-policy.json` on the
   `rollout-policy` branch.
3. Never raise `CLIENT_MIN_VERSION` to a version below 100%, and never attempt
   to downgrade — always roll forward (`vX.Y.(Z+1)`).

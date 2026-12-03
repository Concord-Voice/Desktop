# GIF previews on approved custom Self-Hosted servers

1. Extend the packaged-index regression in `desktop/tests/unit/main/connectionSession.test.ts`. Run it against the published v0.4.2 policy and confirm that it fails because the approved origin is absent from the image sources.
2. Update `desktop/src/main/connectionSession.ts` to append the active API origin to `img-src` and `media-src` in the existing self-hosted document rewrite. Require unique directives and cover missing and duplicate cases. Keep the routing and authorization checks at their current boundaries.
3. Record the user-facing change in `CHANGELOG.md`. Rerun the packaged-index, request guard, broker, and policy checks. Verify that a local Chromium fixture reaches the approved server for image and video requests while an unrelated server remains blocked.

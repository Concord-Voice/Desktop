# Queued erasure and Airspace pagination — design

> **Update 2026-12-19:** `main` fixed the queued erasure first (#450, as the `erasure_in_progress` result kind), so this branch dropped its erasure change. Only the Airspace items below ship here.

## Problems

1. **Queued account erasure shows an error.** Self-Hosted v0.5.0 can accept an erasure and
   finish it in a background job. It answers `202 {"status":"erasure_in_progress"}` after it
   has disabled the account and revoked its tokens. `eraseAccount` accepts only `204` and the
   email-confirmation `202`, so it throws, and the dialog shows an error while the account is
   already gone.
2. **Airspace hides Load more on an empty page.** A tag-filtered directory search scans up to
   five database pages. It can keep no listings and still return `next_cursor`. The page then
   shows the "no results" state and drops the Load more button.
3. **Airspace is offered on servers without the directory.** Self-Hosted v0.5.0 and earlier
   have no `GET /api/v1/directory/servers` route.

## Design

1. `eraseAccount` returns `{ kind: 'erased' }` for a `202` whose body has
   `status: "erasure_in_progress"`, because the account is already disabled and
   de-authorized. `AccountErasureSection` then runs the normal sign-out and cleanup flow. Any
   other unrecognized `202` still throws.
2. Show the empty state only when there is no `nextCursor`. With a cursor, the page keeps the
   Load more button and says no matches were found in this batch yet. A failed search clears
   `nextCursor`, so a cursor from the previous query is never replayed under new filters.
3. Read the new `features.airspaceSupported` capability (added in Self-Hosted). Hide the
   server bar Airspace button and the "Explore Airspace" modal choice when the capabilities
   payload has loaded without `airspaceSupported: true`. While capabilities load, the entry
   point stays visible, like the vanity-invite gate. The page itself leaves for `/app` and runs
   no search when the server is confirmed unsupported.

## Acceptance

- A queued erasure resolves to `erased`, so the section logs out.
- An unrecognized `202` body still raises `PrivacyApiError`.
- An empty first page with a cursor shows Load more, and clicking it loads the next page.
- The Airspace entry points are hidden for a server that does not advertise the capability.

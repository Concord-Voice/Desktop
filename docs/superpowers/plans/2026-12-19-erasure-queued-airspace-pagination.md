# Queued erasure and Airspace pagination — plan

1. Add failing tests in `tests/unit/renderer/api/privacy.test.ts` for the queued `202` and for
   an unrecognized `202`. Map the queued `202` to `{ kind: 'erased' }`.
2. (No section change needed: it already logs out on `erased`.)
3. Add a failing `AirspacePage` test for an empty page with a cursor. Gate the empty state on
   `!nextCursor` and show a short "no matches in this batch yet" line. Clear `nextCursor` when
   `search()` fails.
4. Add `airspaceSupported` to `ServerCapabilitiesSchema`, plus `isAirspaceUnsupported` and
   `useAirspaceUnsupported`. Hide the server bar button and the modal choice when unsupported.
   Redirect the page to `/app` and skip the search when unsupported. Test the predicate, the
   modal and the page.
5. Run typecheck, lint and the unit suite. Add changelog entries.

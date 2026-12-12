# Legacy Voice Join Refresh Plan

**Date:** 2026-12-11
**Design:** `docs/superpowers/specs/2026-12-11-legacy-voice-join-refresh-design.md`

1. Extend the existing joined-event legacy predicate to include an absent `connection_state`.
2. Replace the former username-only no-fetch test with a failing named-legacy repro that proves the REST response replaces provisional roster fields.
3. Add the complete-event no-fetch regression test and run the focused hook suite, lint, and typecheck.

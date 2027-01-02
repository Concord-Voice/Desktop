# Restore disappearing Airspace — plan

1. Add failing regression tests in `desktop/tests/unit/services/clientConfigService.test.ts` inside `describe('refreshServiceDescriptor', ...)`:
   - Preserves `features.airspaceSupported: true` and keeps `isAirspaceUnsupported(...)` `false`.
   - Preserves `features.airspaceSupported: false` and sets `isAirspaceUnsupported(...)` `true`.
   - Concurrent `fetch()` where `/api/v1/server/capabilities` resolves first with `airspaceSupported: true` and `/api/v1/service/descriptor` resolves second with `airspaceSupported: true`: assert `features.airspaceSupported === true` and `isAirspaceUnsupported(...) === false`.
2. Run `vitest` on `tests/unit/services/clientConfigService.test.ts` before the fix to confirm the reproduction fails (red). Commit the red test.
3. Add `airspaceSupported: descriptor.capabilities.airspaceSupported,` to `features` in `ClientConfigService.refreshServiceDescriptor()` (`desktop/src/renderer/services/system/clientConfigService.ts`).
4. Add a `### Fixed` bullet under `## [Prerelease]` in `CHANGELOG.md`.
5. Run validation: targeted Airspace/capability Vitest suites, `npm run typecheck`, `npm run lint`, `npm run format:check`, `verify-changelog.sh`, and `npm run test:unit`.
6. Commit the fix, push `fix/restore-disappearing-airspace`, open a draft PR, monitor CI, run Phase 7.5 bot waits and Phase 8 reviews/dispositions, and stop at Phase 9 for merge approval.

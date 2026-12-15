# Desktop implementation plan for independent link-preview sync

2026-12-14 · Ad hoc · [Design and protocol](../specs/2026-12-14-link-preview-policy-sync-design.md)

Work under `desktop/` unless specified. Use synthetic domains and inert request doubles. Keep live network fetches and account data out of the fixture. Implementation starts after design approval.

## 1. Pin the behavior — test writer

- [ ] Replace the assertion in `tests/unit/stores/ui/linkPreviewStore.test.ts` that promotes the privacy bit to Allow All. Include both values of the flag and a persisted ambiguous legacy Allow All. Assert Deny All, empty lists, tracking removal, no automatic fetch and no implicit write.
- [ ] Add an in-memory two-resource fixture around the actual sync services. Save each exception mode with distinct active and inactive lists and tracking disabled. Simulate Desktop v0.4.3 by replacing only the encrypted v1 settings and layout. Reset the renderer, clear the fixture backup, hydrate again and compare the entire policy. Assert general changes still sync and policy edits never flush general preferences.
- [ ] Exercise missing, malformed, undecryptable and unsupported responses separately. Include a bad deny entry, too many domains, unknown document versions, missing tracking in legacy input, maximum valid lists and a new explicit Allow All.

## 2. Implement policy reads and writes — frontend developer

- [ ] In `src/renderer/stores/ui/clientConfigStore.ts` and `services/system/clientConfigService.ts` under the renderer, parse the optional feature. Distinguish a successful legacy response from unavailable discovery. Build a strict document parser beside existing policy utilities. Keep the shared preload-safe domain helpers import-free.
- [ ] Add `src/renderer/services/system/linkPreviewPolicySync.ts`. Reuse the existing encryption API and version-aware patterns in `presenceOverrideSync.ts`. Validate reads and acknowledgements, serialize writes, and guard every continuation by scope, generation and sequence. Exercise lost responses, stale completions, conflicts and retry.
- [ ] In `preferencesSync.ts` and `postLoginHydration.ts`, pass a one-time legacy candidate and its source version to migration. Prevent a general push from losing the source during initial hydration. Drop policy from the general writer, watcher and normal apply path. Test both orderings of concurrent migration and an old general save.
- [ ] Update `stores/ui/linkPreviewStore.ts` to separate explicit edits, remote application, recovery drafts and temporary defaults. Persist only encrypted, service/account-scoped backups in sequence. Never upload a fallback. Cover edits before hydration, rapid changes, failed local storage, and stale backup completion.
- [ ] Register and validate the new notification in `types/ws-events.ts` and `hooks/messaging/useWebSocketMessages.ts`. Unsubscribe on teardown. Cancel policy work from `resetService.ts` and user session cleanup. Assert that a different account or service never receives a late write or cached choice.

## 3. Password changes and settings — frontend developer

- [ ] Extend `stores/auth/userStore.ts` assembly, pause/resume, version verification and recovery using the existing rotation transport. Test supported, unsupported, unknown and changed capabilities in `tests/unit/stores/userStore.changePassword.test.ts`. Include missing acknowledgement, zero, preserve, rotate, rollback and upgrade-required outcomes. No unconditional recovery PUT.
- [ ] Implement the design's inline exceptional states in `components/Settings/EmbeddedLinksPolicyControls.tsx` and its scoped CSS. Display only truthful save status. Verify keyboard use, status announcements, explicit restore, retry, conflict resolution and selector agreement with runtime behavior. Capture every shipped theme before publication.

## 4. Verification and handoff — orchestrator and docs writer

- [ ] Update `docs/privacy-settings.md` and `docs/architecture.md` from the repository root. Explain the one-time consent decision, local-only state, old password client limitation and the limit of recovery once every copy is gone.
- [ ] Run the focused store, preferences, hydration, WebSocket, settings, preview and password suites, then project typecheck, lint, build and applicable quality checks. Exercise the two-client fixture against the agreed API response shapes. Record counts, failures and missing evidence.
- [ ] Obtain independent correctness, scope, documentation, frontend and security coverage, including the repository's required encryption review. Verify the companion server contract before claiming cross-device support. Keep review, merge and live release evidence separate.

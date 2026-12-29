# Complete collection reads, atomic group moves and reaction details — implementation plan

[Desktop #578](https://github.com/Concord-Voice/Desktop/issues/578) · [Design](../specs/2026-12-26-578-collection-pagination-design.md) · 26 December 2026

## Delivery order

Paths below are relative to `desktop/` unless a repository path is given. Start with the API contract and fixtures. Then the channels, overrides, conversations and reaction work can proceed in parallel. The renderer integration owner coordinates changes in shared types, socket dispatch and startup. Commit each test with the behavior that makes it pass. Preserve existing access checks and session resets.

### 1. Discovery and traversal · renderer infrastructure and tests

- [ ] Add paired fixtures to `tests/unit/services/clientConfigService.test.ts` and a new collection reader suite. Cover missing, false and true capability, an in-flight legacy startup request, server change, sign-out and same-login refresh.
- [ ] Extend `src/renderer/stores/ui/clientConfigStore.ts` and `services/system/clientConfigService.ts` under the renderer. Check `App.tsx` and `services/system/postLoginHydration.ts` ordering. Do not persist a capability across origins or let a late discovery result retarget an in-flight request.
- [ ] Add a small typed page reader beside `services/system/requestContext.ts`. Accept a route-specific decoder, context, signal and the existing query values. Return a validated page and explicit continuation. Leave scope checks, journal ownership and atomic publication with the stores. Reuse `apiFetchInContext`. Never assemble a URL by interpolating a cursor.
- [ ] Test terminal null, a short nonterminal page, empty results, tied keys, missing fields, a cursor loop, cancellation, retry at page two, 429 backoff and one bounded invalid-cursor restart. Simulate a legacy-shaped response mid-traversal. Require a new confirmed mode before restarting. No unbounded automatic retry.

### 2. Channels and group ordering · channel owner, after 1

- [ ] Extend `tests/unit/stores/channelStore.test.ts` and `channelStore.extended.test.ts`. Use more than 100 channels, a hidden prefix, a channel whose group arrives later, and both orders of stream completion. Assert a failed group continuation does not trigger missing-access cleanup.
- [ ] In `src/renderer/stores/chat/channelStore.ts` extend the existing fetch journal and `parseFetchedChannels`. Collect independent groups and channels, preserve invalid expiration-policy IDs and call `buildFetchedChannelCommit` only after complete reconciliation. Track group order readiness separately from the presence of cached rows.
- [ ] Exercise create, update, delete and reorder events in `hooks/messaging/useWebSocketMessages.ts` during traversal. An actual revocation purges immediately. Deletion wins over an old page. Structural changes invalidate a stale revision and coalesce one refresh.
- [ ] Extend `tests/unit/components/Channels/ChannelList.reorder.test.tsx` before modifying `components/Channels/ChannelList.tsx`. Assert one PATCH at 500 groups, correct full-list rank in both directions, no write on no-op or ambiguous order, and the old-server branch. Test skipped responses, event before HTTP, late HTTP, changed revision and preserving focus.
- [ ] Handle `collection_limit` in `CreateCategoryModal.tsx` and the existing write paths. Test deduplication of create acknowledgement and event, and continued removals for an oversized historical collection.

### 3. Permission editors · permissions owner, after 1

- [ ] Extend `permissionStore.staleRead.test.ts`, `permissionStore.overrideCatalog.test.ts`, `permissionStore.accountFence.test.ts` and `permissionStore.writeConfirmation.test.ts` in `tests/unit/stores/`. Put the target on the last page. Inject an intervening write, a changed role and a catalog disagreement.
- [ ] In `src/renderer/stores/chat/permissionStore.ts` apply one ticket per full channel or category read. Validate list metadata across pages. Preserve the existing keys for each scope. Discard a superseded result and honor newer write confirmation.
- [ ] In `components/Channels/ChannelSettingsModal.tsx` and `CategorySettingsModal.tsx` distinguish loading, stale, failed, complete-empty and complete-nonempty. Gate editing on completeness and access. Offer keyboard-accessible retry. Show a capacity error without removing authorized reductions or obscuring authorization failures.

### 4. Conversations and preview recovery · messaging owner, after 1

- [ ] Add a 51-plus conversation fixture to `tests/unit/stores/dmStore.test.ts`. Include a deferred latest preview on an old thread, hidden group, failed second page, live invite, unread event, leave and simultaneous expiration lookup.
- [ ] In `src/renderer/stores/chat/dmStore.ts` span all pages with the existing fetch journal. Preserve participant binding, visibility, pending refetch and expiration-policy readers. Resolve queued readers only at completion or explicit cancellation/failure. Preserve server ordering when a preview is absent by design.
- [ ] Carry the deferred marker through the conversation type and `components/DirectMessages/ConversationList.tsx`. Render a distinct preview hint. On opening use normal authorized history and existing decryption checks. Test zero eager preview requests and no replay of a stale preview after loss of access.
- [ ] Run `tests/integration/dmParticipantAdded.integration.test.ts` and `tests/unit/hooks/useExpirationPolicy.test.ts`. Include reconnection and competing tab refreshes.

### 5. Message summaries and live state · reaction owner, after 1

- [ ] Extend `useMessageFetch.test.ts`, `pinService.test.ts`, `reactionService.test.ts` and `useWebSocketMessages.reactions.test.ts`. Include channel and DM history, older pages, pins, null or missing summaries, custom emoji, another actor and the self echo arriving in either order.
- [ ] Update `src/renderer/types/chat.ts` and `types/ws-events.ts`. Validate both supported shapes at dispatch. Keep the per-message overflow cursor separate from history. Reconcile counts by message and exact emoji identity. Never use another actor’s `me` for the current user.
- [ ] In `hooks/messaging/useMessageFetch.ts`, `services/messaging/pinService.ts` and `reactionService.ts` negotiate summaries without changing existing message cursors. Add selected-emoji people and symbol-page requests with independent continuations. Preserve typed capacity errors at the UI boundary.
- [ ] In `hooks/messaging/useWebSocketMessages.ts` handle affected-list invalidation, count collapse and access changes. A toggle with an uncertain outcome schedules reconciliation, never a second automatic PUT.

### 6. Accessible reaction popover · UI owner, after 5

- [ ] Extend `tests/unit/components/Chat/ReactionBar.test.tsx` and add viewer tests. Include both pin panels, channel and DM messages, rapid selection changes and a removed message while loading.
- [ ] Update `components/Chat/ReactionBar.tsx`, `Message.tsx` and `MessageContextMenu.tsx`. Remove names from tooltips. Add a single shared controller for the visible action and context shortcut. Keep picker and chip errors visible. Preserve the difference between inspecting and toggling.
- [ ] Add the popover and scoped styles beside the reaction bar. Exercise Enter, Space, Escape, outside dismissal, focus return, high zoom, reduced motion, shipped themes and assistive announcements. Verify zero people requests on hover or opening, one on selection, separate continuation retry and no late names after dismissal.

### 7. Validate the combined renderer · integration and QA owners, after 2–6

Run from `desktop/` with the repository’s toolchain and isolated test accounts.

```sh
npm run typecheck
npm run lint
npm run test:unit
npm run test:integration
npm run build:web
npm run verify:web
```

- [ ] Run the existing Electron build and `npm run test:e2e:electron` with its normal prerequisites. Verify compiled Electron and web views separately. Check the web artifact actually consumed by the release pipeline before claiming browser compatibility.
- [ ] Reinventory existing list consumers. Record ban and audit reads as absent only if still verified. Update renderer behavior and testing documentation with the code. Submit the exact diff for the repository’s frontend, code, scope, test, documentation and applicable authorization reviews.
- [ ] Compare legacy and negotiated server fixtures with small, near-capacity and overflow data. For each route capture build IDs, requests, bytes, throttles, first and complete decode time and peak memory. Use aggregates only. Verify Stable, previous minor and active Pilot independently, including an older client on a transitional server. Identify unavailable builds explicitly.
- [ ] Demonstrate rollback by withdrawing the capability and starting a fresh legacy read on a compatible test server. Ensure no partial replacement, lost access cleanup or automatic write retry. Record source CI and runtime acceptance separately. No release or server switch is part of this plan.

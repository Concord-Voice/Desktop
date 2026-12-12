# Group DM Mute & Deafen Soft-Presence Preservation — Implementation Plan

**Spec:** `docs/superpowers/specs/2026-12-11-group-dm-mute-deafen-connection-state-design.md`  
**Branch:** `fix/group-dm-mute-deafen-connection-state`  
**Approach:** Dynamic (`--approach=dynamic --mode=automated`, test-first reproduction via `test-writer` for D3 isolation, inline production fixes via D0)

## Tasks

### Task 1: Write failing reproduction tests (`test-writer` — D3 isolation)
- **Files:**
  - `desktop/tests/unit/stores/voiceStore.test.ts`
  - `desktop/tests/unit/hooks/useWebSocketMessages.test.ts`
- **Scope:**
  - Add focused tests reproducing:
    1. `voiceStore.applyDMVoiceState` with `server_muted`, `server_unmuted`, `server_deafened`, `server_undeafened`, `muted`, `unmuted`, and media-toggle actions on a `soft_disconnected` Group DM participant — both without `options.participant` and with a stale `options.participant` carrying `connectionState: 'connected'` / `null` timestamps / `eventTsUs: undefined`.
    2. `useWebSocketMessages` `dm_voice_state_update` with Self-Hosted #595 wire payloads (`{ conversation_id, user_id, action }`) for `server_muted`, `server_unmuted`, `server_deafened`, `server_undeafened`, `muted`, `unmuted`, and `video_on` targeting a `soft_disconnected` participant:
       - Verifies `activeDMCalls[convId].participants[userId]` updates moderation flags while preserving `connectionState: 'soft_disconnected'`, `disconnectedAt`, `disconnectExpiresAt`, and `eventTsUs`.
       - Verifies `voiceStore.participants[userId]` updates moderation flags while preserving soft-disconnect state when in that DM call, and is NOT mutated when the local user is in a different call.
       - Verifies non-lifecycle events for an unknown participant remain a no-op and subsequent `joined` reclaim still transitions back to `'connected'` and clears timestamps.
- **Verification:** Run targeted vitest files and confirm the new tests fail on current `origin/main` code (proving non-vacuous reproduction).

### Task 2: Fix `voiceStore.ts` DM roster reducer (inline — D0)
- **File:** `desktop/src/renderer/stores/voice/voiceStore.ts`
- **Changes:**
  - Add `DM_VOICE_ACTION_MEMBER_UPDATES` and `mergeDMNonLifecycleParticipant`.
  - Update `reduceDMCallEntry` non-lifecycle branch to apply action-derived flags and preserve `connectionState`, `disconnectedAt`, `disconnectExpiresAt`, and `eventTsUs`.
- **Verification:** `desktop/tests/unit/stores/voiceStore.test.ts` passes.

### Task 3: Fix `useWebSocketMessages.ts` DM voice builder & enforcement scoping (inline — D0)
- **File:** `desktop/src/renderer/hooks/messaging/useWebSocketMessages.ts`
- **Changes:**
  - Add `extractDMVoiceActionMemberPatch` and `resolveDMParticipantConnectionFields`.
  - Update `buildDMVoiceParticipant` to apply action-derived flags and preserve existing soft-disconnect state/timestamps/`eventTsUs` on non-lifecycle actions.
  - Scope `voiceStore.updateParticipant` in `handleDMVoiceEnforcement` to `isInThisDMCall`.
- **Verification:** `desktop/tests/unit/hooks/useWebSocketMessages.test.ts` passes.

### Task 4: Full local validation (Phase 4)
- Run targeted unit tests, full unit suite (or affected suites), `npm run typecheck`, `npm run lint`, and check git diff cleanliness.

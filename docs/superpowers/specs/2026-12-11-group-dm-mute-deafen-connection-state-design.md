# Group DM Mute & Deafen Soft-Presence Preservation — Design Spec

**Date:** 2026-12-11  
**Mode:** Ad-hoc (`issueless: ad-hoc`, `--approach=dynamic --mode=automated`)  
**Related PRs:** `Concord-Voice/Self-Hosted#595`, `Concord-Voice/Desktop#383`

## Problem Statement

In Group DM voice calls, server-emitted moderation events (`server_muted`, `server_unmuted`, `server_deafened`, `server_undeafened`) and other non-lifecycle `dm_voice_state_update` events (`muted`, `unmuted`, `video_on`, `video_off`, `screen_on`, `screen_off`) omit lifecycle fields (`connection_state`, `disconnected_at`, `disconnect_expires_at`, `event_ts_us`) and boolean moderation flags (`server_muted`, `server_deafened`, `is_muted`) — matching `dmBroadcastVoiceState` in `Concord-Voice/Self-Hosted` (`{ conversation_id, user_id, action }`).

Two interacting regressions in Desktop cause these events to make `soft_disconnected` participants appear reconnected while dropping moderation flags from the DM call roster:

1. **`desktop/src/renderer/hooks/messaging/useWebSocketMessages.ts` (`buildDMVoiceParticipant`, `handleDMVoiceEnforcement`)**
   - `buildDMVoiceParticipant` defaults every non-`soft_disconnected` action to `connectionState: data.connection_state ?? 'connected'`, `disconnectedAt: null`, `disconnectExpiresAt: null`, and `eventTsUs: data.event_ts_us` (`undefined`), clobbering existing soft-disconnect state and timestamps.
   - `buildDMVoiceParticipant` does not derive moderation/mute flags (`serverMuted`, `serverDeafened`, `isMuted`) from `data.action` when the server omits explicit boolean fields.
   - `handleDMVoiceEnforcement` calls `voiceStore.updateParticipant(userId, update)` without checking `isInThisDMCall`, allowing a Group DM moderation event to mutate `voiceStore.participants[userId]` for a different active call.

2. **`desktop/src/renderer/stores/voice/voiceStore.ts` (`reduceDMCallEntry`)**
   - The non-lifecycle fallback branch spreads `options.participant` directly over `curParticipants[userId]`, allowing `connectionState`, `disconnectedAt`, `disconnectExpiresAt`, and `eventTsUs` to be overwritten on a soft-disconnected participant.
   - Calling `applyDMVoiceState` directly with a moderation/mute action and no `options.participant` returns `{ changed: false }` without updating `serverMuted`, `serverDeafened`, or `isMuted`.

## Design

### 1. `desktop/src/renderer/stores/voice/voiceStore.ts`

- Define `DM_VOICE_ACTION_MEMBER_UPDATES` mapping non-lifecycle actions that affect `ChannelVoiceMember` flags:
  - `muted` → `{ isMuted: true }`
  - `unmuted` → `{ isMuted: false }`
  - `server_muted` → `{ serverMuted: true }`
  - `server_unmuted` → `{ serverMuted: false }`
  - `server_deafened` → `{ serverDeafened: true, serverMuted: true }`
  - `server_undeafened` → `{ serverDeafened: false, serverMuted: false }`
- Extract `mergeDMNonLifecycleParticipant(current, actionPatch, incomingParticipant)`:
  - Merges `current`, `incomingParticipant`, and `actionPatch`.
  - Unconditionally preserves `connectionState`, `disconnectedAt`, `disconnectExpiresAt`, and `eventTsUs` from `current` (matching server-channel `updateChannelVoiceMember` parity: non-lifecycle actions never alter soft-presence state or lifecycle timestamps).
- In `reduceDMCallEntry`, enter the non-lifecycle branch when `existing && curParticipants[userId] && (actionPatch || options?.participant)`.
- Unknown participants / inactive DM calls continue to return `{ changed: false }`.

### 2. `desktop/src/renderer/hooks/messaging/useWebSocketMessages.ts`

- Extract a helper `extractDMVoiceActionMemberPatch(action)` that projects `isMuted`, `serverMuted`, and `serverDeafened` from `VOICE_PARTICIPANT_UPDATES[action]`.
- Extract `resolveDMParticipantConnectionFields(data, existingMember)` in `buildDMVoiceParticipant`:
  - `soft_disconnected`: sets `connectionState: 'soft_disconnected'`, preserves/applies `disconnectedAt` and `disconnectExpiresAt`, and updates `eventTsUs` when provided.
  - `joined`: sets `connectionState: data.connection_state ?? 'connected'`, clears `disconnectedAt` / `disconnectExpiresAt` to `null`, and updates `eventTsUs` when provided.
  - All other (non-lifecycle) actions: preserves `existingMember?.connectionState ?? data.connection_state ?? 'connected'`, `existingMember?.disconnectedAt ?? null`, `existingMember?.disconnectExpiresAt ?? null`, and `existingMember?.eventTsUs`.
- Apply flag precedence in `buildDMVoiceParticipant`: explicit wire boolean (`data.*`) → action-derived flag → `existingMember` → `false`.
- Scope `voiceStore.updateParticipant(userId, update)` inside `handleDMVoiceEnforcement` to `isInThisDMCall`, while still logging/notifying when `userId === localUserId`.

## Acceptance Criteria

1. Focused unit tests reproduce both regressions against committed Self-Hosted #595 payload shapes (`{ conversation_id, user_id, action }`) and pass after the fix.
2. All four Group DM enforcement actions (`server_muted`, `server_unmuted`, `server_deafened`, `server_undeafened`) plus `muted`/`unmuted` and media-toggle actions (`video_on`/`video_off`/`screen_on`/`screen_off`) preserve `connectionState: 'soft_disconnected'`, `disconnectedAt`, `disconnectExpiresAt`, and `eventTsUs` while applying moderation/mute flags to both `activeDMCalls` and (when in-call) `participants`.
3. Direct `applyDMVoiceState` calls both with and without `options.participant` enforce the invariant.
4. Cross-call isolation holds: a Group DM enforcement event does not mutate `voiceStore.participants[userId]` for a different active channel/DM.
5. Reclaim (`joined`) still clears soft-disconnect state and timestamps while keeping moderation flags unless overridden by the `joined` payload.
6. `npm run test:unit`, `npm run typecheck`, and `npm run lint` pass with zero errors.
7. Live client verification remains explicitly noted as open in the PR description.

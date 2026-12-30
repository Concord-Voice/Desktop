# Realtime Voice Participant Tracking & Soft-Presence (`Desktop`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade Concord Voice Desktop so Server VCs, 1:1 DMs, and Group DMs track voice participants in real time with zero rapid join→leave self-ghosting, render a unified disconnect overlay across all 4 voice surfaces, display live participant avatars in pre-join `VoiceView`, and present a non-interfering 10-second rejoin prompt on client return.

**Architecture:** Desktop opts into `?voice_roster_v2=1` on `/api/v1/ws`, seeds `voiceStore` globally from `voice_roster_snapshot`, deletes the 2-second `scheduleVoiceRefetch` race, and fences deltas via `(event_ts_us, rank)` + `voiceActionGeneration`. Shared `<VoiceDisconnectAvatar />` and `<VoiceDisconnectNameChip />` primitives render across `ChannelItem`/`ChannelList`, `ConversationList`/`DMChatArea`, `VoiceView` (`JoinPrompt`), and `ParticipantTile`, while a top-center non-modal `<VoiceRejoinPrompt />` dynamically portals into `SettingsOverlayHost`'s `<dialog>` (when open) or `document.body` (outside inert `#root`).

**Tech Stack:** Electron 45.5, React 19.3, TypeScript, Zustand 5.1 (`useShallow`), Zod 4.6, Lucide React 1.81 (`WifiOff`, `Volume2`, `PhoneCall`, `RotateCcw`, `Loader2`, `AlertCircle`), Vitest + Testing Library + MSW.

**Spec:** `docs/superpowers/specs/2026-12-10-realtime-voice-participant-tracking-design.md`

**Superseded in part (2026-12-30):** the disconnect visuals below (name chip, dashed ring, disc, tile border, caption, all-disconnected call badge) were replaced by one icon on the avatar and `<VoiceDisconnectName />`. See UI-1 and section 5.3 of the spec.

## Global Constraints

- **Zero new Zustand stores**: Stay strictly at **45 stores** (extend `voiceStore.ts` and add non-persisted `dialogElement` to `settingsOverlayStore.ts`; update `tests/helpers/store-helpers.ts` for all new preserved fields).
- **Zero new CSS custom properties & zero hardcoded color literals**: Reuse existing verified tokens (`var(--text-warning-strong)` ≥4.60:1 across all 34 themes, `var(--brand-fill)` / `var(--on-brand)` for primary CTAs, `var(--bg-secondary)` / `var(--bg-tertiary)` / `var(--border-color)`).
- **`#3514` contrast invariant**: Desaturation `filter` applies **ONLY** to `<img>`, `.participant-tile__banner`, and `<video>` — NEVER to card containers, text nodes, or initial-fallback avatar circles.
- **No `aria-live="polite"` on fast-changing voice rosters or counts** (prevents SR chatter); one-shot `requestAnimationFrame` + `visibilityState` live-region announcements on `VoiceRejoinPrompt` only.
- **Non-interfering prompt contract**: NEVER call `showModal()`, NEVER steal or trap focus, NEVER bind global `Escape`/`Enter`, NEVER render in PiP windows (`!isPipWindow`), ALWAYS fence async callbacks on `authGeneration` and `getVoiceActionGeneration()`.
- **No client-side channel-permission mirror**: `< 3s` late-return passive notice shows `"Close"` only (no Join CTA).
- **Zero protected edits**: All edits stay within `desktop/src/renderer/**`, `desktop/tests/**`, and `docs/architecture.md`.
- **No competitor brand names** anywhere in code, comments, tests, commits, or docs.
- **Commits**: Bare Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`) with `Co-Authored-By: Antigravity <noreply@google.com>`; never `--no-verify`.

## Review Focus

1. **Rapid join → immediate leave self-ghosting**: Clicking Join and clicking Leave 200ms later (before `voice_state_update(joined)` or a legacy REST fetch returns) must immediately remove the local user from `channelVoiceMembers` and reject any stale `joined` frame whose `event_ts_us` / `voiceActionGeneration` predates the leave (pinned in Task 3).
2. **Stale `voice_roster_snapshot` / cross-account leak on logout or account switch**: `voiceStore.reset()` (call leave) must preserve global `channelVoiceMembers`, `activeDMCalls`, and `softDisconnectPrompt`, whereas `resetService.gracefulReset()` (logout/switch) must wipe all of them AND cancel any active 10s prompt timer so Account B never sees Account A's channel name or fires Account A's `/dismiss` (pinned in Task 2 & Task 7).
3. **Socket.IO `'user-left'` with `disconnectKind === 'unclean'` vs `'explicit'` inside an active call**: When a peer drops uncleanly, `voiceService.handleUserLeft` must immediately tear down WebRTC consumers/tracks and rotate E2EE epoch, while keeping the participant in `voiceStore.participants` marked `connectionState: 'soft_disconnected'` with `isSpeaking: false` and `hasVideo: false` instead of deleting the tile prematurely (pinned in Task 3 & Task 6).
4. **10-second prompt timeout vs WCAG 2.2.1 pause-on-focus vs server 60s ceiling**: Leaving the prompt untouched for 10s MUST call `POST /api/v1/voice/soft-presence/dismiss` and clear the prompt; moving keyboard focus inside the prompt MUST pause the 10s local countdown (displaying `"Paused"`) until blur OR server `disconnectExpiresAt` (whichever comes first); manually joining another VC or accepting an `IncomingCallBanner` MUST immediately clear the prompt and dismiss the old slot (pinned in Task 3 & Task 7).
5. **Top-layer reachability when `SettingsOverlayHost` (`<dialog showModal()>`) or `ui/Modal` (`#root` inert) is open**: `VoiceRejoinPrompt` MUST portal inside `SettingsOverlayHost`'s `<dialog>` while Settings is open and inside `document.body` (sibling of inert `#root`) when a `ui/Modal` is open, remaining clickable without calling `showModal()` or stealing focus (pinned in Task 7).

---

### Task 1: Protocol Schemas (`ws-events.ts` 85 → 86) & WS `?voice_roster_v2=1`

**Files:**
- Modify: `desktop/src/renderer/types/ws-events.ts:15,199-213,934-1000,2014-2190`
- Modify: `desktop/src/renderer/services/messaging/websocketService.ts:975-986`
- Modify: `desktop/tests/unit/types/ws-events.test.ts:531-620,2588`
- Modify: `desktop/tests/unit/services/websocketService.test.ts`

**Interfaces:**
- Consumes: Existing Zod v4 primitives (`UUID`, `MediaURL`, `ISOTimestamp`) in `ws-events.ts` and `createConnection` in `websocketService.ts`.
- Produces:
  - `VoiceConnectionStateSchema = z.enum(['connected', 'soft_disconnected'])`
  - `VoiceRosterParticipantSchema`, `SelfSoftDisconnectSchema`, `VoiceRosterSnapshotSchema` (`VoiceRosterSnapshotPayload`)
  - Extended `VoiceActionSchema` (`+ 'soft_disconnected'`), `VoiceStateUpdateSchema`, `DMVoiceStateUpdateSchema`
  - `finalUrl.searchParams.set('voice_roster_v2', '1')` on WS upgrade URL.

- [ ] **Step 1: Write failing schema & WS URL tests**

In `desktop/tests/unit/types/ws-events.test.ts`:
- Update `expect(WebSocketEventSchema.options).toHaveLength(86)` (`L2588`).
- Add tests parsing:
  - `voice_roster_snapshot` with `server_channels`, `dm_calls`, `self_soft_disconnect` (`server_channel`, `dm_call`, and `null`), rejecting `avatar_url: ""`.
  - `voice_state_update` and `dm_voice_state_update` with `action: 'soft_disconnected'`, `connection_state: 'soft_disconnected'`, `disconnected_at`, `disconnect_expires_at`, `reclaimed: true`, `event_ts_us`, `avatar_url`, and mute/deafen flags — plus legacy minimal payloads without the new optional fields.
In `desktop/tests/unit/services/websocketService.test.ts`:
- Assert the constructed WebSocket URL includes `voice_roster_v2=1` alongside `activity_rich_presence=1`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix desktop test -- tests/unit/types/ws-events.test.ts tests/unit/services/websocketService.test.ts`
Expected: FAIL (85 vs 86 schemas, `voice_roster_snapshot` rejected, `voice_roster_v2` missing).

- [ ] **Step 3: Update `ws-events.ts` and `websocketService.ts`**

1. In `desktop/src/renderer/types/ws-events.ts`:
   - Update header comment `85 schemas total: 81 subscriber` → `86 schemas total: 82 subscriber`.
   - Add `'soft_disconnected'` to `VoiceActionSchema` (`L199-213`).
   - Define `VoiceConnectionStateSchema`, `VoiceRosterParticipantSchema`, `SelfSoftDisconnectSchema` (discriminated union on `scope: 'server_channel' | 'dm_call'`), and `VoiceRosterSnapshotSchema` (do NOT put `.default()` inside `.optional()` per Zod v4).
   - Add optional additive fields (`avatar_url: MediaURL.nullable().optional()`, `is_muted`, `is_deafened`, `is_video_on`, `is_screen_sharing`, `server_muted`, `server_deafened`, `joined_at`, `connection_state`, `disconnected_at`, `disconnect_expires_at`, `reclaimed`, `event_ts_us`) to `VoiceStateUpdateSchema` and `DMVoiceStateUpdateSchema`.
   - Register `VoiceRosterSnapshotSchema` in `WebSocketEventSchema` and export `VoiceRosterSnapshotPayload`.
2. In `desktop/src/renderer/services/messaging/websocketService.ts:981`:
   - Add `finalUrl.searchParams.set('voice_roster_v2', '1');` right below `activity_rich_presence`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm --prefix desktop test -- tests/unit/types/ws-events.test.ts tests/unit/services/websocketService.test.ts && npm --prefix desktop run typecheck`
Expected: PASS, 0 type errors.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/types/ws-events.ts desktop/src/renderer/services/messaging/websocketService.ts desktop/tests/unit/types/ws-events.test.ts desktop/tests/unit/services/websocketService.test.ts
git commit -m "feat: add voice roster v2 schemas and websocket capability flag" -m "Co-Authored-By: Antigravity <noreply@google.com>"
```

---

### Task 2: Store Extensions (`voiceStore`, `settingsOverlayStore`, `resetService`, Test Helpers)

**Files:**
- Modify: `desktop/src/renderer/stores/voice/voiceStore.ts:123-280,446,518-589,736,956-1255`
- Modify: `desktop/src/renderer/stores/ui/settingsOverlayStore.ts:69-100`
- Modify: `desktop/src/renderer/services/system/resetService.ts:154-160`
- Modify: `desktop/tests/helpers/store-helpers.ts:95-102`
- Modify: `desktop/tests/unit/stores/voiceStore.test.ts`
- Modify: `desktop/tests/unit/services/resetService.test.ts`

**Interfaces:**
- Consumes: `VoiceRosterSnapshotPayload`, `VoiceRejoinState` (`connectionStore.ts:19-23`).
- Produces (zero new Zustand stores — remains 45):
  - `VoiceConnectionStatus = 'connected' | 'soft_disconnected'`
  - `VoiceParticipant` & `ChannelVoiceMember` extended with `connectionState: VoiceConnectionStatus`, `disconnectedAt?: string | null`, `disconnectExpiresAt?: string | null`, `eventTsUs?: number`
  - `ActiveDMCallEntry = { callId: string | null; isGroup: boolean; participantIds: string[]; participants: Record<string, ChannelVoiceMember>; total: number }`
  - `SoftDisconnectPromptState` (discriminated on `scope: 'server_channel' | 'dm_call'`, carrying `serverId?`, `serverName?`, `channelId?`, `channelName?`, `conversationId?`, `conversationName?`, `isGroup?`, `disconnectedAt`, `disconnectExpiresAt`, `coldStart`, `privacyIntent`, `authGeneration`, `mode: 'countdown' | 'expired_notice' | 'rejoining' | 'error'`, `errorMessage?`)
  - Actions on `useVoiceStore`: `applyVoiceRosterSnapshot`, `markParticipantSoftDisconnected`, `applyVoiceEventCursor` / `shouldAcceptVoiceEvent(scopeId, userId, tsUs, rank)`, `setSoftDisconnectPrompt`, `updateSoftDisconnectPrompt`, `clearSoftDisconnectPrompt`, `clearAllActiveDMCalls`, `setHasVoiceRosterSnapshot`, `clearVoiceEventCursor`, `pruneServerVoiceMembers(channelIdsToDrop)`
  - `useSettingsOverlayStore`: `dialogElement: HTMLDialogElement | null`, `setDialogElement(el)`

- [ ] **Step 1: Write failing store & reset-boundary tests (Review Focus #2)**

In `desktop/tests/unit/stores/voiceStore.test.ts`:
- Assert `applyVoiceRosterSnapshot` seeds `channelVoiceMembers`, `activeDMCalls`, `voiceEventCursor`, `hasVoiceRosterSnapshot: true`, and `softDisconnectPrompt` (with `coldStart: true`).
- Assert `markParticipantSoftDisconnected` sets `connectionState: 'soft_disconnected'`, clears `isSpeaking: false`, and clears `activeSpeakerId` when matching.
- Assert `voiceStore.reset()` (call leave) **preserves** `channelVoiceMembers`, `activeDMCalls`, `softDisconnectPrompt`, `hasVoiceRosterSnapshot`, and `voiceEventCursor`.
- Assert `shouldAcceptVoiceEvent` enforces `(tsUs, rank)` ordering (`joined=1 < soft_disconnected=2 < left=3`).
In `desktop/tests/unit/services/resetService.test.ts`:
- Assert `gracefulReset()` clears `channelVoiceMembers`, `activeDMCalls`, `softDisconnectPrompt`, `hasVoiceRosterSnapshot`, and `voiceEventCursor` (Review Focus #2).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix desktop test -- tests/unit/stores/voiceStore.test.ts tests/unit/services/resetService.test.ts tests/unit/stores/store-reset-coverage.test.ts`
Expected: FAIL (`applyVoiceRosterSnapshot` and new state fields undefined).

- [ ] **Step 3: Implement store & reset updates**

1. Update `desktop/src/renderer/stores/voice/voiceStore.ts`:
   - Add `connectionState`, `disconnectedAt`, `disconnectExpiresAt`, `eventTsUs` to `VoiceParticipant`, `ChannelVoiceMember`, `ApiVoiceParticipant`, and `channelVoiceMemberFromApi`.
   - Upgrade `activeDMCalls` to `Record<string, ActiveDMCallEntry>`, preserving backward compatibility in `applyDMVoiceState` and `seedActiveDMCall` (accepting optional enriched participant objects).
   - Add `hasVoiceRosterSnapshot`, `voiceEventCursor`, `softDisconnectPrompt`, and the actions listed under **Produces**.
   - In `reset()`, preserve `channelVoiceMembers`, `activeDMCalls`, `softDisconnectPrompt`, `hasVoiceRosterSnapshot`, and `voiceEventCursor`.
2. Update `desktop/src/renderer/stores/ui/settingsOverlayStore.ts`:
   - Add non-persisted `dialogElement: HTMLDialogElement | null` and `setDialogElement`, clearing `dialogElement: null` in `close()` and `closeForLogout()`.
3. Update `desktop/src/renderer/services/system/resetService.ts:154`:
   - Call `clearAllChannelVoiceMembers()`, `clearAllActiveDMCalls()`, `clearSoftDisconnectPrompt()`, `setHasVoiceRosterSnapshot(false)`, and `clearVoiceEventCursor()` in `gracefulReset()`.
4. Update `desktop/tests/helpers/store-helpers.ts:95-102` to reset all new preserved `useVoiceStore` fields and `useSettingsOverlayStore.getState().setDialogElement(null)`.

- [ ] **Step 4: Run store, reset, and store-reset-coverage tests**

Run: `npm --prefix desktop test -- tests/unit/stores/voiceStore.test.ts tests/unit/services/resetService.test.ts tests/unit/stores/store-reset-coverage.test.ts`
Expected: PASS (still 45 stores, `store-reset-coverage` green).

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/stores/voice/voiceStore.ts desktop/src/renderer/stores/ui/settingsOverlayStore.ts desktop/src/renderer/services/system/resetService.ts desktop/tests/helpers/store-helpers.ts desktop/tests/unit/stores/voiceStore.test.ts desktop/tests/unit/services/resetService.test.ts
git commit -m "feat: extend voiceStore and resetService for realtime rosters and soft-presence" -m "Co-Authored-By: Antigravity <noreply@google.com>"
```

---

### Task 3: WS Ingestion, Rapid Join→Leave Fencing, Socket.IO `disconnectKind`, & Rejoin Services

**Files:**
- Create: `desktop/src/renderer/services/voice/softPresenceApi.ts`
- Create: `desktop/src/renderer/services/voice/softDisconnectRejoin.ts`
- Modify: `desktop/src/renderer/hooks/messaging/useWebSocketMessages.ts:87,400-620,827-930,2083-2094,2564-2620`
- Modify: `desktop/src/renderer/services/voice/voiceService.ts:734-737,4116-4231,4639-4686,11552-11559`
- Modify: `desktop/src/renderer/services/voice/voiceService/callStateMachine.ts:582-614`
- Modify: `desktop/src/renderer/hooks/voice/useConnectionRecovery.ts:234-287`
- Test: `desktop/tests/unit/services/softDisconnectRejoin.test.ts`
- Modify: `desktop/tests/unit/hooks/useWebSocketMessages.test.ts`
- Modify: `desktop/tests/unit/hooks/useConnectionRecovery.test.ts`
- Modify: `desktop/tests/unit/services/voiceService.test.ts`

**Interfaces:**
- Consumes: Task 1 schemas, Task 2 store actions, `captureAuthLifecycle` / `isSameAuthLifecycle`, `getVoiceActionGeneration`, `useNotificationNavigationStore`, `useSettingsOverlayStore`, `releaseVoiceJoinWhenCapturesSettle`.
- Produces:
  - `dismissSoftPresence(opts?: { scope?: 'server_channel' | 'dm_call'; channelId?: string; conversationId?: string; expectedAuthGeneration?: number }): Promise<boolean>`
  - `executeSoftDisconnectRejoin(): Promise<void>`
  - `dismissSoftDisconnectSlot(): Promise<void>`
  - Enriched real-time WS handlers (no 2s `scheduleVoiceRefetch`), `(event_ts_us, rank)` fencing, Socket.IO `handleUserLeft` preserving tile on `disconnectKind === 'unclean'`.

- [ ] **Step 1: Write failing tests covering Review Focus #1, #3, #4**

1. Create `desktop/tests/unit/services/softDisconnectRejoin.test.ts`:
   - `executeSoftDisconnectRejoin` shifts navigation (`useNotificationNavigationStore`), closes Settings if unblocked, joins muted (`isMuted: true`) on `coldStart: true`, restores `privacyIntent` on `coldStart: false`, handles `403` by setting `mode: 'error'` with `"Couldn't rejoin … — access is no longer available."`, and aborts if `authGeneration` changed.
   - `dismissSoftDisconnectSlot` calls `POST /api/v1/voice/soft-presence/dismiss`, calls `releaseAbandonedRejoinLease`, and clears `softDisconnectPrompt`.
2. In `desktop/tests/unit/hooks/useWebSocketMessages.test.ts`:
   - `voice_roster_snapshot` hydrates `channelVoiceMembers`, `activeDMCalls`, and `softDisconnectPrompt`.
   - Enriched `voice_state_update(joined)` populates `avatarUrl` immediately with **zero** 2s REST refetch timer.
   - Rapid join→leave: after `left` at `event_ts_us = 200` (or tie with `joined`), a late `joined` at `event_ts_us = 100` is dropped (Review Focus #1).
   - `soft_disconnected` marks participant disconnected without playing `user-leave` chime; `joined` with `reclaimed: true` clears disconnect without playing `user-join` chime.
   - `channel_access_revoked` prunes `channelVoiceMembers[channelId]` and clears matching `softDisconnectPrompt`.
   - Multi-device `joined`/`left` for `selfId` clears `softDisconnectPrompt`.
3. In `desktop/tests/unit/services/voiceService.test.ts`:
   - `handleUserLeft({ userId, e2eeEpoch, disconnectKind: 'unclean' })` closes consumers and rotates E2EE epoch while marking `participants[userId]` as `soft_disconnected` (clearing `isSpeaking: false` and `videoStream: undefined`) instead of deleting the participant (Review Focus #3).
   - `handleUserLeft({ userId, e2eeEpoch, disconnectKind: 'explicit' })` deletes the participant immediately.
   - Manual `joinChannel` on Channel B while `softDisconnectPrompt` targets Channel A clears prompt and fires background `dismissSoftPresence` for Channel A (Review Focus #4).
4. In `desktop/tests/unit/hooks/useConnectionRecovery.test.ts`:
   - Sustained outage recovery (`schedulePendingVoiceRejoin`) populates `softDisconnectPrompt` (preserving `privacyIntent`, `coldStart: false`) instead of silently calling `voiceService.joinChannel`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix desktop test -- tests/unit/services/softDisconnectRejoin.test.ts tests/unit/hooks/useWebSocketMessages.test.ts tests/unit/hooks/useConnectionRecovery.test.ts tests/unit/services/voiceService.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement API/rejoin services, WS handlers, Socket.IO `user-left`, and recovery routing**

1. Create `desktop/src/renderer/services/voice/softPresenceApi.ts`:
   - `dismissSoftPresence(opts)` calls `apiClient.post('/api/v1/voice/soft-presence/dismiss', body)` fenced by `expectedAuthGeneration` / `isSameAuthLifecycle`, returning `boolean` and catching network errors without throwing into UI handlers.
2. Create `desktop/src/renderer/services/voice/softDisconnectRejoin.ts`:
   - `executeSoftDisconnectRejoin()`: reads `softDisconnectPrompt`, fences on `authGeneration` and `getVoiceActionGeneration()`, transitions `mode: 'rejoining'`, sets `useNotificationNavigationStore.getState().setPendingNavigation(...)`, closes `SettingsOverlayHost` if `!isSettingsOverlayDismissBlocked`, calls `voiceService.joinChannel(targetId, joinType, { privacyIntent: prompt.coldStart ? { isMuted: true, isDeafened: false } : prompt.privacyIntent, expectedAuthGeneration: prompt.authGeneration })`. On `403`, sets `mode: 'error'`, `errorMessage: "Couldn't rejoin ${name} — access is no longer available."`. On success, clears `softDisconnectPrompt`.
   - `dismissSoftDisconnectSlot()`: captures prompt, clears it optimistically, calls `dismissSoftPresence(...)` and `releaseAbandonedRejoinLease()`.
3. Update `desktop/src/renderer/hooks/messaging/useWebSocketMessages.ts`:
   - Subscribe to `voice_roster_snapshot` → `useVoiceStore.getState().applyVoiceRosterSnapshot(msg.data, currentAuthGen)`.
   - Delete `voiceRefetchTimers` / 2s `scheduleVoiceRefetch` (keep single-channel fallback ONLY when `action === 'joined'` omits `username`).
   - Apply `(event_ts_us, rank)` fencing (`joined=1`, `soft_disconnected=2`, `left=3`) on `voice_state_update` and `dm_voice_state_update`.
   - Handle `action === 'soft_disconnected'` via `markParticipantSoftDisconnected` (no sound). Suppress join sound when `msg.data.reclaimed === true` or participant was already `soft_disconnected`.
   - In `handleChannelAccessRevoked`, prune `channelVoiceMembers[channelId]` and clear matching `softDisconnectPrompt`.
   - Clear `softDisconnectPrompt` whenever `userId === localUserId` receives `joined` or `left`.
4. Update `desktop/src/renderer/services/voice/voiceService.ts` & `callStateMachine.ts`:
   - Extend `UserLeftEvent` with `disconnectKind?: 'explicit' | 'forced' | 'unclean'`. In `handleUserLeft`: cancel pending consumes, close remote peer consumers/streams, `checkSoloBandwidthSaving()`, `rotateE2EEAfterUserLeft(e2eeEpoch)`; if `disconnectKind === 'unclean'`, call `markParticipantSoftDisconnected(channelId, userId, ...)` instead of `removeParticipant(userId)`.
   - In `leaveChannel()`: atomically remove self from `channelVoiceMembers` / `activeDMCalls` and advance cursor at `Date.now() * 1000` (`rank = 3`) so late in-flight join responses never ghost self back in (Review Focus #1).
   - In `joinChannel()` and `acceptIncomingCall()`: clear any active `softDisconnectPrompt`, firing background `dismissSoftPresence` if joining a different channel/DM.
5. Update `desktop/src/renderer/hooks/voice/useConnectionRecovery.ts`:
   - Replace silent `voiceService.joinChannel(...)` in `schedulePendingVoiceRejoin()` with populating/merging `softDisconnectPrompt` (carrying `privacyIntent`, `coldStart: false`, `authGeneration`, and server `disconnectExpiresAt` if already received or `now + 60s` fallback until snapshot arrives).

- [ ] **Step 4: Run all affected unit tests**

Run: `npm --prefix desktop test -- tests/unit/services/softDisconnectRejoin.test.ts tests/unit/hooks/useWebSocketMessages.test.ts tests/unit/hooks/useConnectionRecovery.test.ts tests/unit/services/voiceService.test.ts tests/unit/services/voiceService/callStateMachine.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/services/voice/ desktop/src/renderer/hooks/ desktop/tests/unit/
git commit -m "feat: wire realtime voice roster ingestion, join-leave fencing, and soft-presence rejoin" -m "Co-Authored-By: Antigravity <noreply@google.com>"
```

---

### Task 4: Shared Disconnect Primitives & Channel List Surfaces

**Files:**
- Create: `desktop/src/renderer/components/Voice/VoiceDisconnectBadge.tsx`
- Create: `desktop/src/renderer/components/Voice/VoiceDisconnectBadge.css`
- Modify: `desktop/src/renderer/components/Channels/ChannelItem.tsx:18-35,99-246`
- Modify: `desktop/src/renderer/components/Channels/ChannelList.tsx:277-300,540-573,975-1005,1209-1213`
- Modify: `desktop/src/renderer/components/Channels/ChannelList.css:83-134,624-737`
- Test: `desktop/tests/unit/components/Voice/VoiceDisconnectBadge.test.tsx`
- Modify: `desktop/tests/unit/components/Channels/ChannelItem.test.tsx`
- Modify: `desktop/tests/unit/components/Channels/ChannelList.test.tsx`

**Interfaces:**
- Consumes: `ChannelVoiceMember` (`connectionState`, `disconnectedAt`), `AuthenticatedMediaImage`, `resolveMediaUrl`, `identityInitialStyle`.
- Produces:
  - `<VoiceDisconnectAvatar size={16|18|24|36|44|56} avatarUrl displayName userColors disconnected />`
  - `<VoiceDisconnectNameChip displayName disconnected isLocal? compact? />`
  - Persistent cross-server `channelVoiceMembers` in `ChannelList` (no server-switch wipe; REST fallback gated on `!hasVoiceRosterSnapshot`).

- [ ] **Step 1: Write failing component tests**

1. Create `desktop/tests/unit/components/Voice/VoiceDisconnectBadge.test.tsx`:
   - Renders `WifiOff` overlay + dashed warning class on both `<VoiceDisconnectAvatar />` and `<VoiceDisconnectNameChip />` when `disconnected={true}`, includes `<span className="sr-only"> (disconnected)</span>`, and omits overlay when `disconnected={false}`.
2. Update `desktop/tests/unit/components/Channels/ChannelItem.test.tsx` & `ChannelList.test.tsx`:
   - Soft-disconnected participant in `ChannelItem` renders avatar overlay + name chip, suppresses `.speaking`, and keeps tooltip `"… — Disconnected — waiting to reconnect…"`.
   - `CollapsedVoiceAvatars` renders disconnect overlay for disconnected members.
   - Switching `activeServerId` in `ChannelList` does **not** clear `channelVoiceMembers` when `hasVoiceRosterSnapshot === true`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix desktop test -- tests/unit/components/Voice/VoiceDisconnectBadge.test.tsx tests/unit/components/Channels/ChannelItem.test.tsx tests/unit/components/Channels/ChannelList.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Create `VoiceDisconnectBadge` and update `ChannelItem` & `ChannelList`**

1. Create `VoiceDisconnectBadge.tsx` + `VoiceDisconnectBadge.css`:
   - Zero hardcoded color literals; uses `var(--text-warning-strong)`, `color-mix(in srgb, var(--bg-primary) ...)`, opaque `var(--bg-secondary)` disc at `36–56px`, and `var(--text-primary)` on `.voice-disconnect-name-chip`.
   - Desaturates ONLY `<img>` (never text or initial-fallback circle per `#3514`).
   - Honors `@media (prefers-reduced-motion: reduce)` and `[data-reduce-animations='true']`.
2. Update `ChannelItem.tsx`, `ChannelList.tsx`, `ChannelList.css`:
   - Add `connectionState?: 'connected' | 'soft_disconnected'` / `disconnectedAt?: string | null` to `VoiceMemberInfo`.
   - Use `<VoiceDisconnectAvatar size={18} />` + `<VoiceDisconnectNameChip />` in `VoiceSubItems` and `<VoiceDisconnectAvatar size={16} />` in `CollapsedVoiceAvatars`.
   - Remove `clearAllChannelVoiceMembers()` from `ChannelList.tsx:568-573`; gate the REST fetch `useEffect` (`L540-565`) on `!useVoiceStore.getState().hasVoiceRosterSnapshot`.

- [ ] **Step 4: Run tests**

Run: `npm --prefix desktop test -- tests/unit/components/Voice/VoiceDisconnectBadge.test.tsx tests/unit/components/Channels/ChannelItem.test.tsx tests/unit/components/Channels/ChannelList.test.tsx tests/unit/components/Channels/ChannelItem.voiceInteractivity.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/components/Voice/VoiceDisconnectBadge.* desktop/src/renderer/components/Channels/ desktop/tests/unit/components/
git commit -m "feat: add voice disconnect overlay primitives and live channel sidebar indicators" -m "Co-Authored-By: Antigravity <noreply@google.com>"
```

---

### Task 5: DM & Group DM Live Call Participant Surfaces

**Files:**
- Modify: `desktop/src/renderer/components/DirectMessages/ConversationList.tsx:344-354,478-627,799-806,1156-1157`
- Modify: `desktop/src/renderer/components/DirectMessages/DMChatArea.tsx:89-127,196-292,485-595`
- Modify: `desktop/src/renderer/components/DirectMessages/DirectMessages.css:240-255,307-326,1707-1734`
- Modify: `desktop/tests/unit/components/DirectMessages/ConversationList.test.tsx`
- Modify: `desktop/tests/unit/components/DirectMessages/DMChatArea.test.tsx`

**Interfaces:**
- Consumes: `activeDMCalls` (`ActiveDMCallEntry`), `<VoiceDisconnectAvatar />`, `<VoiceDisconnectNameChip />`.
- Produces:
  - Inline `<ConversationCallParticipants />` under active 1:1 and Group DM rows in `ConversationList` (wrapped inside `.conversation-row-group` sibling to `<button>`, zero nested `<button>`s) + compact-rail disconnect-aware call indicator.
  - `<DMCallRosterBar />` directly beneath `.dm-chat-header` when `activeCall && !isInThisCall`.
  - Validated theme tokens (`var(--brand-fill)` / `var(--on-brand)`) on `.dm-chat-header-join-call-btn`.

- [ ] **Step 1: Write failing DM/Group DM call roster tests**

1. In `ConversationList.test.tsx`:
   - 1:1 DM and Group DM rows with `activeDMCalls[conv.id]` render `<ConversationCallParticipants />` immediately (without opening the thread), showing avatar + name and disconnect overlay on soft-disconnected participants.
   - Compact mode renders disconnect-aware call indicator and includes `", 1 disconnected"` in `aria-label`.
2. In `DMChatArea.test.tsx`:
   - Viewing a DM/Group DM with an active call while not in it renders `<DMCallRosterBar />` with live participant chips and disconnect overlays.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix desktop test -- tests/unit/components/DirectMessages/ConversationList.test.tsx tests/unit/components/DirectMessages/DMChatArea.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `ConversationCallParticipants`, `DMCallRosterBar`, and CSS token fixes**

1. `ConversationList.tsx`:
   - Wrap `StandardConversationItem` and sibling `<ConversationCallParticipants />` in `<div className="conversation-row-group">`.
   - Replace raw `🔊` emoji in `ConversationCallBadge` with `lucide-react` `<Volume2 size={12} aria-hidden="true" />` (or `<WifiOff size={12} aria-hidden="true" />` when all participants are soft-disconnected).
   - Render `<VoiceDisconnectAvatar size={18} />` + `<VoiceDisconnectNameChip />` for each participant in `activeDMCalls[conv.id]`, clicking opens `MemberProfileCard`.
   - Update `CompactConversationItem` with disconnect-aware badge and `aria-label`.
2. `DMChatArea.tsx`:
   - Render `<DMCallRosterBar />` below `.dm-chat-header` when `activeCall && !isInThisCall` with `24px` `<VoiceDisconnectAvatar />` + `<VoiceDisconnectNameChip />` chips and live count.
   - Update open-time REST probe (`L263-292`) to pass full `ApiVoiceParticipant` objects (preserving `disconnectedAt`/`disconnectExpiresAt`).
3. `DirectMessages.css`:
   - Style `.conversation-row-group`, `.conversation-call-participants`, `.dm-call-roster-bar`.
   - Fix `.dm-chat-header-join-call-btn` (`L1707-1724`) from broken `var(--accent)` / `var(--text-on-accent)` to `background: var(--brand-fill); color: var(--on-brand);`.

- [ ] **Step 4: Run tests**

Run: `npm --prefix desktop test -- tests/unit/components/DirectMessages/ConversationList.test.tsx tests/unit/components/DirectMessages/DMChatArea.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/components/DirectMessages/ desktop/tests/unit/components/DirectMessages/
git commit -m "feat: show realtime call participants and disconnect overlays in DM lists and headers" -m "Co-Authored-By: Antigravity <noreply@google.com>"
```

---

### Task 6: Upgraded Pre-Join `VoiceView` Avatar Roster & In-Call `ParticipantTile` Disconnect State

**Files:**
- Modify: `desktop/src/renderer/components/Voice/VoiceView.tsx:50-104,464-474`
- Modify: `desktop/src/renderer/components/Voice/VoiceView.css:202-297`
- Modify: `desktop/src/renderer/components/Voice/ParticipantTile.tsx:105-248,384`
- Modify: `desktop/src/renderer/components/Voice/ParticipantTile.css:3-224`
- Modify: `desktop/tests/unit/components/Voice/VoiceView.test.tsx`
- Modify: `desktop/tests/unit/components/Voice/ParticipantTile.test.tsx`

**Interfaces:**
- Consumes: `channelVoiceMembers` (with stable `EMPTY_MEMBERS` fallback), `VoiceParticipant.connectionState`, `<VoiceDisconnectAvatar />`, `<VoiceDisconnectNameChip />`, `MemberProfileCard`.
- Produces:
  - Pre-join `JoinPrompt` displaying `76px` `<PreJoinParticipantCard />` mini-cards (`44px` avatar + truncated name chip), `MAX_VISIBLE = 8` (7 + inline `+N` expand/collapse), click → `MemberProfileCard`, live count without `aria-live="polite"`, `"Switch to Voice"` + `"You'll leave [ActiveChannel]"` when already in another VC.
  - `ParticipantTile` forcing `hasVideo = false`, clearing active-speaker ring, desaturating ONLY `<img>`/banner, rendering `<VoiceDisconnectAvatar />` + `<VoiceDisconnectNameChip />` (+ `"Disconnected"` caption when `!compact`).

- [ ] **Step 1: Write failing tests for pre-join `VoiceView` & in-call `ParticipantTile` (Review Focus #3)**

1. In `VoiceView.test.tsx`:
   - 0 members renders empty state (`"No one is in this voice channel yet."`).
   - 3 members (1 soft-disconnected) renders 3 mini-cards with avatars, names, disconnect overlay on the disconnected member, live count `"3 users in this channel · 1 disconnected"` (without `aria-live="polite"`), and clicking a card opens `MemberProfileCard`.
   - 10 members renders 7 cards + `"+3"` native `<button aria-expanded="false">`, expanding to all 10 on click.
   - Already connected to another VC adapts CTA to `"Switch to Voice"` with `"You'll leave …"` hint.
2. In `ParticipantTile.test.tsx`:
   - Soft-disconnected participant with `isVideoOn: true`, `videoStream`, `isSpeaking: true` renders avatar frame (NOT `<video>`), suppresses `.participant-tile--active-speaker`, displays disconnect overlay on avatar & name, and shows `"Disconnected"` caption in full mode (omitted in `compact` mode).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix desktop test -- tests/unit/components/Voice/VoiceView.test.tsx tests/unit/components/Voice/ParticipantTile.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `VoiceView` pre-join roster & `ParticipantTile` disconnect overlay**

1. Update `VoiceView.tsx` & `VoiceView.css`:
   - Pass `members = channelVoiceMembers[channelId] ?? EMPTY_MEMBERS` (constant array reference) and active channel metadata into `JoinPrompt`.
   - Render `<PreJoinParticipantCard />` grid (`.voice-view__join-roster`, `76px` wide, `44px` `<VoiceDisconnectAvatar />` + `<VoiceDisconnectNameChip />`), `MAX_VISIBLE = 8` (7 + inline `+N` button with `aria-expanded` & `"Show less"` toggle), `MemberProfileCard` on click, no `aria-live="polite"`, and `"Switch to Voice"` + `aria-describedby` hint when connected elsewhere.
   - Add `:focus-visible` ring on `.voice-view__join-btn`.
2. Update `ParticipantTile.tsx` & `ParticipantTile.css`:
   - `const isDisconnected = participant.connectionState === 'soft_disconnected' || Boolean(participant.disconnectedAt);`
   - `const hasVideo = !isDisconnected && participant.isVideoOn && !!participant.videoStream && !participant.isCameraPaused;`
   - Suppress `.participant-tile--active-speaker` when `isDisconnected`; apply `.participant-tile--disconnected` inset warning border; desaturate ONLY `.participant-tile__banner` and `<img>`.
   - Render `<VoiceDisconnectAvatar size={compact ? 36 : 56} />`, `<VoiceDisconnectNameChip />`, and `.participant-tile__disconnect-caption` (`"Disconnected"`) when `!compact`.

- [ ] **Step 4: Run tests**

Run: `npm --prefix desktop test -- tests/unit/components/Voice/VoiceView.test.tsx tests/unit/components/Voice/ParticipantTile.test.tsx tests/unit/components/Voice/ParticipantTile.visibility.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/components/Voice/VoiceView.* desktop/src/renderer/components/Voice/ParticipantTile.* desktop/tests/unit/components/Voice/
git commit -m "feat: add pre-join voice avatar roster and in-call soft-disconnect tile state" -m "Co-Authored-By: Antigravity <noreply@google.com>"
```

---

### Task 7: Non-Interfering `VoiceRejoinPrompt`, Dynamic Settings Portal, `App.tsx` Mount, & Docs

**Files:**
- Create: `desktop/src/renderer/components/Voice/VoiceRejoinPrompt.tsx`
- Create: `desktop/src/renderer/components/Voice/VoiceRejoinPrompt.css`
- Modify: `desktop/src/renderer/components/Settings/SettingsOverlayHost.tsx:72-75,105-113`
- Modify: `desktop/src/renderer/App.tsx:723-727`
- Modify: `docs/architecture.md`
- Test: `desktop/tests/unit/components/Voice/VoiceRejoinPrompt.test.tsx`
- Modify: `desktop/tests/unit/components/Settings/SettingsOverlayHost.test.tsx`

**Interfaces:**
- Consumes: `useVoiceStore((s) => s.softDisconnectPrompt)`, `useSettingsOverlayStore((s) => s.open !== null ? s.dialogElement : null)`, `subscribeAcquirePending` / `isAcquirePending` (`captureLeaseClient.ts`), `executeSoftDisconnectRejoin`, `dismissSoftDisconnectSlot`.
- Produces:
  - Non-modal top-center `<VoiceRejoinPrompt />` mounted in `App.tsx` (authenticated, non-PiP), portaling into `SettingsOverlayHost`'s `<dialog>` when open else `document.body`.
  - Updated `docs/architecture.md` describing realtime voice rosters and soft-presence rejoin prompt (confirming 45 stores).

- [ ] **Step 1: Write failing tests covering Review Focus #2, #4, #5**

Create `desktop/tests/unit/components/Voice/VoiceRejoinPrompt.test.tsx`:
1. Renders nothing when `softDisconnectPrompt === null`.
2. When `remainingServerGraceMs >= 3000`: renders top-center non-modal card (NOT `<dialog>` / zero `showModal()`), does NOT steal focus from a focused `<textarea>`, shows channel + server name (or DM name), countdown clamped to `min(10, remainingSec)`, `"Rejoin"` and `"Leave"` buttons, and announces once via `requestAnimationFrame` polite live region.
3. Clicking `"Rejoin"` invokes `executeSoftDisconnectRejoin()`; clicking `"Leave"` invokes `dismissSoftDisconnectSlot()`.
4. **10s timeout** (using `vi.useFakeTimers()`): calls `dismissSoftDisconnectSlot()` automatically when 10s elapses (Review Focus #4).
5. **WCAG 2.2.1 pause-on-focus**: focusing `"Rejoin"` pauses the 10s local timer (shows `"Paused"`); blurring resumes; still terminates if server `disconnectExpiresAt` passes (Review Focus #4).
6. **Late return `< 3000ms`**: skips countdown and renders passive 4s `"You were disconnected from …"` notice with `"Close"` button only (no Join CTA).
7. **Dynamic portal over Settings & `ui/Modal`** (Review Focus #5): when `settingsOverlayStore.dialogElement` is set, portals inside that `<dialog>`; otherwise portals into `document.body` (outside `#root`).
8. **Global key safety**: pressing `Escape` or `Enter` while focus is outside the prompt does NOT accept or dismiss it.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix desktop test -- tests/unit/components/Voice/VoiceRejoinPrompt.test.tsx tests/unit/components/Settings/SettingsOverlayHost.test.tsx`
Expected: FAIL (`VoiceRejoinPrompt.tsx` not found).

- [ ] **Step 3: Implement `VoiceRejoinPrompt`, `SettingsOverlayHost` sync, `App.tsx` mount, & `docs/architecture.md`**

1. Create `desktop/src/renderer/components/Voice/VoiceRejoinPrompt.tsx` + `VoiceRejoinPrompt.css`:
   - Portals into `settingsDialogEl ?? document.body`.
   - Uses `top: 44px` in `document.body` (`top: 16px` inside Settings `<dialog>`), `left: 50%; transform: translateX(-50%)`, uniform `1px solid var(--border-color)` perimeter (zero side-tab), `var(--brand-fill)`/`var(--on-brand)` `"Rejoin"`, `var(--bg-tertiary)`/`var(--text-primary)` `"Leave"`, GPU `scaleX` countdown bar with discrete 1s step fallback under `prefers-reduced-motion` / `[data-reduce-animations='true']`.
   - Implements `>= 3s` countdown vs `< 3s` passive 4s notice, WCAG 2.2.1 `onFocus`/`onBlur` pause bounded by `disconnectExpiresAt`, `#87` `isAcquirePending` pause, one-shot `requestAnimationFrame` + `document.visibilityState` SR announcement, and inline `role="alert"` error state.
2. Update `desktop/src/renderer/components/Settings/SettingsOverlayHost.tsx`:
   - Sync `useSettingsOverlayStore.getState().setDialogElement(visibleOpen ? dialogRef.current : null)` in the `visibleOpen` effect (and cleanup to `null`).
3. Update `desktop/src/renderer/App.tsx:723-727`:
   - Mount `{!isPipWindow && accessToken && !e2eeUnlockPending && !needsSSOUnlock && <VoiceRejoinPrompt />}` beside `<SettingsOverlayHost />`.
4. Update `docs/architecture.md`:
   - Add concise section note under "Voice, video, and screen sharing" covering `?voice_roster_v2=1` live voice roster bootstrap, 4-surface soft-disconnect indicators, and the non-interfering 10s rejoin prompt (45 Zustand stores unchanged).

- [ ] **Step 4: Run full Desktop unit test suite, typecheck, and lint**

Run: `npm --prefix desktop test -- tests/unit/components/Voice/VoiceRejoinPrompt.test.tsx tests/unit/components/Settings/SettingsOverlayHost.test.tsx && npm --prefix desktop run typecheck && npm --prefix desktop run lint`
Expected: PASS, 0 type errors, 0 lint errors.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/renderer/components/Voice/VoiceRejoinPrompt.* desktop/src/renderer/components/Settings/SettingsOverlayHost.tsx desktop/src/renderer/App.tsx docs/architecture.md desktop/tests/unit/components/
git commit -m "feat: add non-interfering voice rejoin prompt with settings portal support" -m "Co-Authored-By: Antigravity <noreply@google.com>"
```

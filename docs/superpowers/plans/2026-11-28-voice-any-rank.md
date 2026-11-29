# Voice "any rank" sub-permissions — Plan (voice-any-rank)

Spec: `docs/superpowers/specs/2026-11-28-voice-any-rank-design.md`. Tracker: https://github.com/Concord-Voice/Security/issues/71.
Branch `feature/voice-any-rank`, stacked on PR #327. Paths are under `desktop/` unless they start with `docs/` or `.claude/`. `R/` is `src/renderer/`, `T/` is `tests/`.

| Task | What | Owner | Depends on | Parallel with |
|---|---|---|---|---|
| T1 | Constants and helpers | frontend-developer | — | — |
| T2 | Capabilities and the effective read | frontend-developer | T1 | T3, T7 |
| T3 | Sub-toggle in `PermissionGrid` | frontend-developer | T1 | T2, T7 |
| T4 | Role editor wiring and its typed errors | frontend-developer | T1, T2, T3 | T5, T8 |
| T5 | Override editor wiring and its typed errors | frontend-developer | T1, T2, T3 | T4 |
| T6 | Inherited line | frontend-developer | T2, T5 | — |
| T7 | `voiceActionReach` | frontend-developer | T1 | T2, T3 |
| T8 | Rank-aware menus | frontend-developer | T2, T7 | T4, T5 |
| T9 | Docs, captures, quality gate | orchestrator | T1-T8 | — |

Every task ships its tests with its source. MSW fixtures carry bitfields as decimal strings only.

## T1 — Constants and helpers (`R/utils/policy/permissions.ts`)

1. Add `MUTE_MEMBERS_ANY_RANK = 1n << 33n`, `DEAFEN_MEMBERS_ANY_RANK = 1n << 34n`, `MOVE_MEMBERS_ANY_RANK = 1n << 35n`, `ANY_RANK_PERMISSIONS` (their union) and `ANY_RANK_PARENT: ReadonlyMap<bigint, bigint>`.
2. Add an optional `anyRank` entry (bit, label, helper) on the Mute, Deafen and Move role rows; the channel rows inherit it through `inChannel`.
3. Widen `VOICE_CHANNEL_OVERRIDABLE` to `61698210312n`; `CATEGORY_OVERRIDABLE` follows as the union (`61698211336n`).
4. `overridableMask` fallback leaves out bits 30 and 33-35 (spec D2).
5. `permissionNames` names bits 33-35.
6. Add `hasAllPermissions(p, need)`: all-of, and bit 62 passes as in `hasPermission`, because the client's permission values may carry bit 62 unexpanded. "Newly granted" is `next & ~stored` inline; no helper.
7. Tests: update the fixture (`T/fixtures/sh452-channel-catalog.json`) and `T/unit/utils/channelCatalog.test.ts`; add bit-33-35 cases to `T/unit/renderer/utils/parsePermissions.test.ts`; unit tests for the two helpers and the fallback mask.

## T2 — Capabilities and the effective read (`R/stores/chat/permissionStore.ts`)

1. `fetchRoles` records `capabilities.voice_any_rank` in `roleVoiceAnyRank[serverId]` (stored as `true`; cleared when absent).
2. Both override list GETs record `voice_any_rank` and `effective_permissions` in `overrideCapabilities[scopeKey]`, beside `withCatalog`. `GET /channels/{id}/permissions` does not touch them (spec D1).
3. New `fetchEffectivePermissions(scope, target)` for both endpoints, with the lifecycle fence and read sequencing the other reads use; results keyed by scope and target; decoded with `parseExactPermissions`, unreadable values recorded as an error.
4. Initial state and `reset()` include the new fields.
5. Tests (MSW): flags recorded and cleared per source; the channel-permissions read leaves them alone; effective read success, 403, 404, malformed body, stale-lifecycle drop.

## T3 — Sub-toggle in `PermissionGrid` (`R/components/Permissions/PermissionGrid.tsx`, `.css`)

1. Props: `anyRankEnabled: boolean`, `overrideNote?: boolean` (adds "Off follows the role; it never denies."), and `invalidBits` in role mode too.
2. Render the sub-toggle inside `.permission-info` for rows with `anyRank`, when enabled and the parent is on (role) or Allow (override). Small switch: a 28x16 variant of `.permission-toggle`.
3. Parent off or leaving Allow clears the sub-bit in the same update. A polite live region announces "Mute any rank turned off" and "Mute any rank option available". Focus never moves.
4. CSS: the two-block row, the 150 ms `grid-template-rows` expand, a reduced-motion block last, colours from tokens (no `opacity` dimming). Add the new selectors to the contrast ratchet.
5. Tests: mount rules, clearing, announcements, `aria-checked`, keyboard (Space toggles), no `deny` ever set, role-mode `aria-invalid` marking.

## T4 — Role editor (`R/components/Servers/RoleEditorPanel.tsx`, `ServerSettingsPage.tsx`)

1. Read `roleVoiceAnyRank[serverId] === true` and pass `anyRankEnabled` to the grid.
2. Step-up intro per spec D6 from the frozen payload against the stored role.
3. Typed refusals (`sub_permission_without_parent`, escalation per D8) in a small `R/components/Servers/roleRefusal.ts`; mark and focus rows; other refusals keep `failureTextOf`.
4. Tests: the request body carries `"34360786944"` for Move plus Move any rank (exact string at the MSW seam); no toggle without the capability; step-up re-send carries the frozen payload; each typed refusal's copy and marking.

## T5 — Override editor (`R/components/Permissions/OverridePanel.tsx`, `overrideRefusal.ts`, both modals)

1. Modals pass `anyRankEnabled` from `overrideCapabilities[scopeKey]` (voice channels and categories only).
2. `describeOverrideRefusal` adds `sub_permission_without_parent`, `sub_permission_deny` and the D8 escalation wording.
3. Step-up intro per D6; the focus-first-invalid selector also finds `[role="switch"]` (spec D4).
4. Tests: as T4 for the override write (`"8590196736"` for Mute plus Mute any rank); text and bulletin channels never show the toggle; #327's write locks, stale bits and step-up still pass.

## T6 — Inherited line (`OverridePanel.tsx`, `PermissionGrid.tsx`)

1. With `effective_permissions`, fetch on target select and switch, after save success and after a step-up re-send.
2. Per-row line from `without_override` (spec §3.2); `overrides_ignored` pane line; "Inherited value unavailable" for loading, error or no capability.
3. Tests: each state, the ", any rank" suffix, refetch triggers, no source name, a role target and a member target.

## T7 — `voiceActionReach` (`R/utils/policy/voiceActionReach.ts`)

1. Pure function per spec §3.4. Inputs: viewer server and channel permissions (either may be unknown), viewer rank (`owner | bounded | unknown`), the viewer's and target's IDs, the target's max position (or unknown), the Owner ID. No capability input: callers use it only with the capability and keep today's gating otherwise (tested in T8).
2. Tests: the rank matrix (Owner, Administrator, self, Owner target, equal, lower, higher) × with and without each sub-bit; channel-only grants; unknown inputs show; all-of semantics (a sub-bit without its parent does nothing).

## T8 — Rank-aware menus

1. `VoiceParticipantContextMenu.tsx` replaces its server-scope gates with `voiceActionReach` when the capability is present. It reads the Owner ID from `serverStore` (D12), the target's roles only for the active server (D11), and cached channel permissions, starting a background fetch when they are missing (D10).
2. `EnforcementMenuItems.tsx` and `MemberContextMenu.tsx` take the reach result (D13).
3. Voice actions read their response; the hierarchy 403 shows the inline alert (D9).
4. Tests: per-menu show and hide from the reach result; today's gating without the capability; DM menus unchanged; the inline alert; freeze-at-open holds.

## T9 — Docs, captures, quality gate

1. `.claude/rules/domains/frontend.md` (spec §5) and the changelog lines.
2. Captures: the harness renders the role row and the override row with the sub-toggle on and the inherited line, in all 15 schemes × dark and light, composed into contact sheets under `docs/ci/evidence/`.
3. Typecheck, lint, format, full suite with coverage, Semgrep on changed files; then the draft PR.

## T10 — Security#71 contract change (2026-11-28, after the PR opened)

The server changed the model before shipping: any rank is a flag only the Owner or an Administrator sets or clears, and the parent only decides whether a set flag takes effect. Spec §2, §3.1, §3.3, D4, D6 and D17-D20 carry the new rules; T3's mount rule, clearing, expand and their tests (items 2-5), and the `sub_permission_without_parent` refusals in T4 item 3 and T5 item 2, are superseded.

1. `PermissionGrid`: remove the auto-clear in both modes; always show the switch with the capability; `anyRankEditable` gates it; the new notes and live-region copy.
2. `useAnyRankEditable` for the three hosts (D17); never strip bits 33-35 on save (D18); the Remove lock (D19).
3. `anyRankRefusal.ts`: delete `describeWithoutParent`; add `describeAdminRefusal` and `ANY_RANK_ADMIN_COPY` for save, delete, sync and move. `setCategorySync` returns a `PermissionWriteOutcome`; the sync alert; `EditChannelModal`'s move copy; the drag reorder awaits its response and re-reads on failure (D20).
4. Tests replaced for the removed behaviour, with mutation checks; docs, changelog and captures refreshed.

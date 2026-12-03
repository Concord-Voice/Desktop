# Channel-scoped override editor — Implementation Plan (Issue #326)

- **Spec:** `docs/superpowers/specs/2026-11-28-326-channel-scoped-override-editor-design.md`
- **Approach:** dynamic. **Mode:** on-the-loop (gates at plan, final review, merge).
- **Branch:** `feature/326-channel-scoped-override-editor`. The Security#71 Desktop PR (https://github.com/Concord-Voice/Security/issues/71) stacks on it.
- **Paths:** relative to `desktop/`.

Every task ends with `npm run typecheck`, `npx eslint <changed files>` and the touched suites under `npx vitest run`.

| # | Task | Owner | Depends on |
|---|---|---|---|
| T1 | Catalog in `permissions.ts` | inline | — |
| T2 | Store: catalog, capability, typed delete | inline | T1 |
| T3 | `PermissionGrid`: `categories` prop, radio group, group notes | frontend-developer | T1 |
| T4 | `overrideRefusal.ts` copy map | inline | T1 |
| T5 | `OverridePanel` layout A, `Modal` `wide` | frontend-developer | T2, T3, T4 |
| T6 | Settings modals pass the catalog; delegated sync switch | inline | T5 |
| T7 | Entry-point gating (`channelManagement.ts`, menu, MessageInput, EditChannelModal) | inline | T2 |
| T8 | Tests for T1-T7 | test-writer | each task |
| T9 | Docs: `frontend.md` grid contract | inline | T5, T7 |
| T10 | Visual captures, headless renderer harness (not committed) | inline | T6 |

## T1 — Catalog (`src/renderer/utils/policy/permissions.ts`)

1. Add `MANAGE_CHANNEL_PERMISSIONS = 1n << 30n` to the constants and to `Permissions`. Add the role row after Manage Channels in General: "Manage Permissions", "Change channel and category permission overrides", `dangerous: true`. Leave the presets alone (SH#452 D-P14: only the Admin and Owner presets on the server get it).
2. Add `TEXT_CHANNEL_OVERRIDABLE = 1296104456n`, `VOICE_CHANNEL_OVERRIDABLE = 1568668168n` (no bit 10, SH#452 D-M12) and `CATEGORY_OVERRIDABLE`, their union (`1568669192n`).
3. Build the channel rows from the role rows with spread copy (spec §5). Export `channelCatalog(type, advertised?)`, `categoryCatalog(advertised?)` and `overridableMask(scope, advertised?)`. Without `advertised`, the mask is the constant `& ~MANAGE_CHANNEL_PERMISSIONS` (spec D2). Rows outside the mask are dropped, and so are empty groups.
4. Add `PermissionCategory.note?: string`.
5. Export `permissionNames(bits)`.

Tests: rows per surface (exact keys and order), the role catalog equals today's plus bit 30, the mask logic with and without `advertised`, and `permissionNames` with an unknown bit. Pin test: `tests/fixtures/sh452-channel-catalog.json` holds the SH#452 §6 decimal literals. The test fails if either constant differs, or if any channel row's bit is outside the constant.

## T2 — Store (`src/renderer/stores/chat/permissionStore.ts`)

1. State `overrideCatalog: Record<scopeKey, bigint>` and `channelScopedManagement: Record<serverId, true>`. Both reset in `reset()`.
2. In `fetchChannelOverrides` and `fetchCategoryOverrides`, on commit, decode `overridable_permissions` with `parseExactPermissions`. Store it if it decodes; otherwise delete the key. In those two and in `fetchChannelPermissions`, set the capability when `capabilities.channel_scoped_management === true`. The server id comes from `useChannelStore` (the channel's `server_id`, or the group's `server_id`). If neither is known, record nothing.
3. Deletes go through `sendWrite` and return `PermissionWriteOutcome`. Update the call sites (`OverridePanel`, both modals).

Tests: a GET with the fields records both (and the permissions GET records the capability), a GET without them records neither (and clears an earlier catalog), a malformed catalog counts as absent, `reset()` clears both, and the delete outcome kinds.

## T3 — `PermissionGrid` (`src/renderer/components/Permissions/PermissionGrid.tsx`, `.css`)

1. Add `categories?: PermissionCategory[]`, defaulting to `PERMISSION_CATEGORIES`. Render `category.note` under the header.
2. Override mode: one `role="radiogroup"` per row with `aria-labelledby` set to the label id. Three `role="radio"` buttons ("✓ Allow", "– Inherit", "✕ Deny") with `aria-checked` and a roving `tabIndex`. Arrow keys, Home and End move and select; Space and Enter select. The checked option has a 2 px border and bold text, using the existing token colours.
3. Role mode does not change.

Tests: default categories, a custom `categories`, the group note, one Tab stop per row, arrow and Home/End behaviour, the accessible names (`getByRole('radiogroup', {name})`), and the allow/deny bit maths, unknown bits included.

## T4 — Refusal copy (`src/renderer/components/Permissions/overrideRefusal.ts`)

`describeOverrideRefusal(failure, op: 'save' | 'delete') → OverrideRefusal` (`{ message, invalidBits?: bigint }`). It always returns a refusal. The step-up case never reaches it, because `stepUpSeedOf` screens it out first. It implements the spec §7 table.

Tests: one case per row, plus a non-JSON body and an undecodable `invalid_bits`.

## T5 — `OverridePanel` layout A (`src/renderer/components/Permissions/OverridePanel.tsx`, `.css`; `src/renderer/components/ui/Modal.tsx`, `.css`)

New props: `catalog: PermissionCategory[]`, `acceptedMask: bigint`, `serverId`, `delegated: boolean`. `onDelete` returns `PermissionWriteOutcome`.

1. Rail, Add picker, pane, footer, discard bar, narrow switcher and empty state, as in spec §6.
2. State: `selectedKey` (`role:<id>` or `user:<id>`), `draft {allow, deny}`, `drafts` for unsaved new targets, and `pendingSwitch` for the discard bar.
3. Save sends `allow = draft.allow & acceptedMask`, and `deny = (draft.deny & acceptedMask) | (draft.deny & ADMINISTRATOR)` (spec D7). Stale bits are computed from the loaded override, not the draft.
4. Keep the #3406 and #3456 machinery: operation tokens, `savesInFlight`, inherited writes, `locked`, `onWritePendingChange`, the unreadable-mask notice, and the step-up dialog with its frozen request and focus fallback.
5. Errors go through `describeOverrideRefusal`. When the refusal names bits, mark the matching rows and focus the first one.
6. D12 locks use `roleViewer` from the store.
7. `Modal` gains `width="wide"` (`width: min(880px, 92vw)`).

Tests: port the behaviour cases of `OverridePanel.test.tsx` and `OverridePanel.stepUp.test.tsx` to the new structure (select, edit, save, cancel and discard, add a draft, remove, write locks, inherited writes, unreadable mask, step-up re-send). Add: the stale section and the save mask (bit-62 deny kept), typed errors with row marking, D12 locks, the narrow switcher, and the empty state.

## T6 — Settings modals

`ChannelSettingsModal` passes `channelCatalog(channel.type, overrideCatalog[channel.id])` and `overridableMask(channel.type, …)`. `CategorySettingsModal` does the same with the category builders and `overridableMask('category', …)`. Both use `width="wide"`. The channel modal renders the sync switch only for a server-scope manager. A delegated manager sees "On" or "Off" as text, with the hint "Only a server manager can change this."

Tests: update both suites and `SettingsModalReopenWriteLock.test.tsx` for the new structure. Add: the catalog per type, and the delegated sync text.

## T7 — Gating

1. `src/renderer/utils/policy/channelManagement.ts`: pure `canManageChannel` and `canManageChannelPermissions`. `src/renderer/hooks/messaging/useChannelManagement.ts`: `useChannelManagement(serverId, channelId)`.
2. `ChannelContextMenu`: fetch channel permissions on mount when they are not cached; that read also records the capability (spec D9). Gate Edit and Delete on `canManageChannel` and Channel Permissions on `canManageChannelPermissions`.
3. `MessageInput`: `canViewChannelOverrides = canManageChannelPermissions(…)`.
4. `EditChannelModal`: disable the category select for a delegated manager, with a hint: "Only a server manager can move this channel to another category."

Tests: the gating matrix (server manager; delegated with the capability, both bits, one bit; no capability; another channel; Administrator), the capability recorded from the permissions GET, the MessageInput warm-up, and the disabled category select.

## T9 — Docs

Add a short `frontend.md` section, "Channel override editor (#326)": the catalog prop and fallback rule, the stale-bit strip and its bit-62 exception, capability gating (read from the permissions GET), and the radio-group pattern.

## T10 — Visual captures

A throwaway harness under the scratchpad mounts `ChannelSettingsModal` and `CategorySettingsModal` with a seeded store (text, voice, category, delegated with stale bits, a refusal). Vite serves it, and the in-app browser pane captures it (no Electron window). Captures: dark and light × the default scheme plus two others (for example `concord` and `morky`), each editor, and the narrow switcher at 600 px. Save them outside the worktree and attach them to the PR. The harness is not committed.

## Validation (Phase 4)

`npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test:coverage` (at least 80% on new code), and the Semgrep check from `desktop-tests.md` on changed test files. The PR is risk: security, so it needs the independent `security-reviewer` before publication.

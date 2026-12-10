# Channel-scoped override editor — Final Spec (Issue #326)

- **Status:** Implemented in PR #327.
- **Base:** `origin/main` @ `5f8f3fb76`, branch `feature/326-channel-scoped-override-editor`.
- **Server half:** https://github.com/Concord-Voice/Self-Hosted/issues/452. Its final spec (2026-11-28) defines every contract below. None of it is merged yet, so every server-facing feature here is gated on a field the current server does not send.
- **Stacked follow-up:** the Desktop PR for https://github.com/Concord-Voice/Security/issues/71 ("any rank" sub-permissions) stacks on this branch.
- **Paths:** relative to `desktop/src/renderer/` unless they start with `desktop/` or `docs/`.

## 1. Design inputs and panel coverage

The Phase 2 panel is covered by evidence that already exists. No seat was re-run.

| Seat | Source |
|---|---|
| UI | Issue #326 Design Dossier, UI seat; the layout pass of 2026-11-28 (three layouts, both seats recommended A) |
| UX | Issue #326 Design Dossier, UX seat; same layout pass |
| Architect | Issue #326 Design Dossier, architect seat; SH#452 final spec §3, §6, §7.2 |
| Frontend designer (reconciliation) | This document, §3 |
| Maintainer | Dossier decisions of 2026-11-28; the lead chose **layout A** |

If the maintainer wants a fresh panel run, say so at the gate. The spec changes only where a seat disagrees.

## 2. Split with the Security#71 Desktop PR

The Security#71 work does not place the layout restructure, so **layout A lands here**, because this PR already reworks the editor.

| This PR (#326) | Security#71 Desktop PR |
|---|---|
| Per-type catalog from the list GET, with a pinned fallback | The "any rank" sub-permission work (see the stacked follow-up link above) |
| Layout A: rail, pane, widened modal, narrow switcher | |
| Accessible three-way control (radio group) | |
| Manage Permissions (bit 30) row in both editors | |
| Per-channel entry-point gating (`channel_scoped_management`) | |
| Typed refusals for #452's contract | |
| Channel copy for Mute and Deafen ("session mute only") | |

## 3. Decisions

| ID | Decision | Why |
|---|---|---|
| D1 | Layout A lands in #326 (see §2). | The Security#71 work does not place it; #326 owns the editor rework. |
| D2 | The catalog comes from `overridable_permissions` on the list GET (decimal string, decoded with `parseExactPermissions`). Without it, the client uses a hand-synced constant **minus bit 30**. | A server that does not send the field cannot honour bit 30: PR 1 refuses it with a 400 and older servers ignore it. So the Manage Permissions row stays hidden until the server advertises it. The constant still carries bit 30 so the pin test can compare it to the server literal. |
| D3 | `PermissionGrid` takes a `categories` prop that defaults to `PERMISSION_CATEGORIES`. Role mode is unchanged apart from the bit-30 row. | Dossier UI seat: pass the catalog in, do not filter inside the grid. |
| D4 | Channel rows are their own `PermissionInfo` objects, spread from the role ones with channel copy. No channel row carries `dangerous`, and neither does the new role row Manage Permissions. | The role editor must render as before plus one row (issue AC), shown when the server advertises `channel_scoped_management`. The MFA note says a grant needs MFA confirmation. Bits 3, 14 and 30 are in the server's use-time mask (SH#452 §6) but not in its grant step-up set (SH#452 D-P13), so no override save and no grant of bit 30 asks for a code. |
| D5 | A category shows General, Text and Voice. The Text group says it also applies to the chat in voice channels. There is no separate Voice Chat group in a category. | The issue lists "Text, Voice and Voice Chat" for categories. Voice Chat rows are the same bits as Text rows, so two groups would put two controls on one bit. |
| D6 | Mute and Deafen stay in the voice catalog (SH#452 D-M10). Their channel copy says the grant is a session mute or deafen only. | The issue's "drop" row was superseded on 2026-11-28. |
| D7 | Bits outside the catalog show in a collapsed, read-only "Settings that no longer apply here (N)" section. Save removes them, **except an Administrator (bit 62) deny**, which is kept. | Removing a stale allow only narrows access. Removing a stale deny is inert for every non-catalog bit except bit 62: a role override's bit-62 allow can survive beside a user override's bit-62 deny, and removing the deny makes that member a channel superuser on an older server (SH#452 D-P1). On a PR 1 server the kept deny is refused with `invalid_bits`, but only until the server's own cleanup removes it, about 30 s after boot. |
| D8 | The capability `capabilities.channel_scoped_management === true` is recorded per server from `GET /channels/{id}/permissions` and from either list GET. Per-channel gating applies only when it is recorded. | Without the flag, gating stays server-scoped (dossier security note; issue AC). |
| D9 | The channel menu learns the capability from the channel-permissions GET it already makes for the right-clicked channel. There is no probe. | SH#452 amended D-P7 on 2026-11-28 (`a5169e33`) at this session's request: the permissions GET serves every member, so a bit-3-only holder learns the flag there too. |
| D10 | Delete returns `PermissionWriteOutcome` like the upserts, so its refusals are typed too. | A 409 (synced) or 403 is permanent; "Try again" is wrong for both. |
| D11 | One editable target at a time. Adding a target creates an unsaved draft in the rail; Save upserts it. | Layout A. It removes the separate add form and the add-path write races. |
| D12 | Rail locks ("Above your rank") show only for a delegated manager (no server-scope Manage Channels). With a bounded `viewer` block from `GET /roles`, a role at or above `max_role_position` is locked; until the viewer is bounded, every role is locked. Members are never locked client-side. | R7 binds only the delegated path (SH#452 §7.2). The server decides R6 for members, and the typed 403 explains a refusal. |
| D13 | View Channel rows say that taking the permission away also revokes the member's encryption keys for the channel. | Dossier E2EE note: saving can change the channel's audience. |

## 4. API contract consumed (SH#452 §7.2, PR 2)

- `GET /channels/{id}/permissions` adds `capabilities.channel_scoped_management` (D-P7 as amended).
- `GET /channels/{id}/overrides` and `GET /categories/{id}/overrides` add `overridable_permissions` (decimal string) and `capabilities.channel_scoped_management` (boolean). The category GET also adds `overridable_permissions_by_type` (`{text, bulletin, voice}`, decimal strings). This PR ignores the map: the group notes already say which types a group reaches.
- `PUT …/overrides` may answer:
  - 400 `{"invalid_override_bits": true, "invalid_bits": "<decimal>"}`;
  - 403 `{"error": "Cannot grant permissions you do not have"}` (escalation);
  - 403 `{"error": "Insufficient permissions"}` (delegated refusal, byte-identical);
  - 403 MFA step-up or `mfa_enrollment_required` (existing handling);
  - 409 `{"permissions_synced": true}` (delegated write to a synced channel).
- `DELETE …/overrides/{id}` may answer the same 403 and 409.

A PR 1 server sends no new GET fields. A pre-#452 server accepts every bit. Both read as "capability absent".

## 5. Catalog and layout

Fallback constants (pinned to SH#452 §6 by a fixture test):

| Constant | Value |
|---|---|
| `TEXT_CHANNEL_OVERRIDABLE` (text, bulletin) | `1296104456n` (bits 3, 10-15, 22, 24, 26, 27, 30) |
| `VOICE_CHANNEL_OVERRIDABLE` (voice) | `1568668168n` (bits 3, 9, 11-22, 24, 26-28, 30; no bit 10, because every voice view check uses bit 9, SH#452 D-M12) |
| `CATEGORY_OVERRIDABLE` (category) | `1568669192n`, the union of the two |

Rows a catalog does not hold are left out. Rows are listed in display order.

| Surface | Groups and rows |
|---|---|
| Text or bulletin channel | **General:** View Channel (bit 10), Manage Channel, Manage Permissions. **Text:** Send Messages, Read Message History, Attach Files, Pin Messages, Manage Own Messages, Manage All Messages, Mention All and Here, Mention Roles, Mention Users. |
| Voice channel | **General:** View Channel (bit 9), Manage Channel, Manage Permissions. **Voice:** Join Voice, Speak, Video, Screen Share, Mute Members, Deafen Members, Move Members. **Voice Chat** (note: "Voice channels include a text chat, so these apply here too."): the Text rows. |
| Category | Note: "Applies to every channel in this category unless a channel overrides it." **General:** View Text Channels, View Voice Channels, Manage Channel, Manage Permissions. **Text** (note: "Also applies to the chat in voice channels."): the Text rows. **Voice:** the Voice rows. |
| Role editor | As today, plus Manage Permissions after Manage Channels in General, only when the server advertises `channel_scoped_management`. Without it the row is hidden and a stored bit 30 is saved back unchanged. |

Channel copy:

| Row | Description |
|---|---|
| View Channel | See this channel. Taking this away also revokes their encryption keys. |
| Manage Channel | Edit this channel's name, topic and settings, and delete it. |
| Manage Permissions | Change who can do what in this channel. |
| Manage Own Messages | Edit and delete their own messages. |
| Manage All Messages | Delete any message in this channel. |
| Mute Members | Mute members in this channel. This is a session mute only, not the server-wide one. |
| Deafen Members | Deafen members in this channel. This is a session deafen only, not the server-wide one. |
| Move Members | Move members into and out of this channel. |
| Others | The role copy with "in channels" or "in voice channels" replaced by "in this channel". |

Role-editor copy for Manage Permissions: "Change channel and category permission overrides".

## 6. Component design

- **`utils/policy/permissions.ts`.** `MANAGE_CHANNEL_PERMISSIONS = 1n << 30n`. The two constants above. `channelCatalog(type, advertised?)` and `categoryCatalog(advertised?)` return `PermissionCategory[]` (with an optional group `note`). `overridableMask(scope, advertised?)` returns the accepted mask. `permissionNames(bits)` names bits for refusals, and an unknown bit reads "Unknown permission (bit N)".
- **`stores/chat/permissionStore.ts`.** The list GETs store `overrideCatalog[scopeKey]` (the decoded mask, or absent). The list GETs and the channel-permissions GET set `channelScopedManagement[serverId] = true`. The server id comes from the channel or category in `channelStore`. Deletes return `PermissionWriteOutcome` through `sendWrite`.
- **`utils/policy/channelManagement.ts`.** `canManageChannel(…)` and `canManageChannelPermissions(…)` are pure functions: server-scope bit 3, or (capability and channel-scope bit 3 or bit 30). The hook `useChannelManagement(serverId, channelId)` in `hooks/messaging/useChannelManagement.ts` reads the store. Its `delegated` flag means no server-scope Manage Channels, so it holds when the channel's cached permissions are evicted.
- **`components/Permissions/PermissionGrid.tsx`.** `categories` prop. Override mode renders each row as a `radiogroup` (§8). Group notes render under the group header.
- **`components/Permissions/OverridePanel.tsx`.** Layout A:
  - **Rail** ("Who this applies to"): Roles by position, highest first, then Members. Each entry is a target with an override or an unsaved draft. It shows a colour dot, the name, a "✓N ✕M" chip and an unsaved marker. With D12, a ceiling line "Above your rank" and a lock icon appear.
  - **"+ Add role or member"** opens a native `<select>` with Roles and Members option groups. It lists only targets without an override. Choosing one adds a draft and selects it.
  - **Pane:** a target header (name, "Role" or "Member"), the grid for the catalog, the stale section (D7), the error slot, and a footer with "Remove overrides for {name}" (saved targets only), "Unsaved changes" and Save.
  - **Leaving a dirty target** shows an inline bar instead of switching: "Discard unsaved changes for {name}?" with Discard and Keep editing.
  - **Below 720 px** the rail is hidden. A top switcher ("Editing permissions for" `<select>`, plus Add) takes its place.
  - **Empty state:** "No overrides yet. Add a role or member to change what they can do here."
  - **Kept from #3406 and #3456:** the `locked` prop, inherited writes in flight, the operation tokens, the unreadable-mask notice and the step-up dialog with its frozen request.
- **`components/Permissions/overrideRefusal.ts`.** Maps a `PermissionWriteFailure` to copy (§7).
- **`components/ui/Modal.tsx`.** A new `width="wide"`: `min(880px, 92vw)`.
- **Modals.** Both settings modals pass their catalog and use `wide`. In the channel modal, the sync switch renders only for server-scope managers, because the sync toggle is server-scoped. A delegated manager sees the sync state as text.
- **Entry points.** `ChannelContextMenu` fetches the right-clicked channel's permissions when they are not cached (which also records the capability), and gates Edit and Delete on `canManageChannel` and Channel Permissions on `canManageChannelPermissions`. `MessageInput`'s override warm-up uses `canManageChannelPermissions`. `EditChannelModal` disables its category select for a delegated manager, because a category move is server-scoped. `CategoryContextMenu` and `CategorySettingsModal` do not change.

## 7. Refusal copy

| Response | Message |
|---|---|
| 400 `invalid_override_bits` | "These permissions can't be set here: {names}. Remove them, then save again." |
| 400 `invalid_override_bits` naming only bit 62 (the kept Administrator deny, D7) | "The server is still removing an old Administrator setting from this override. Try again in a minute." Bit 62 is left out of {names} above, because it has no row. |
| 400 `invalid_override_bits` with an undecodable or zero `invalid_bits` | "Some of these permissions can't be set here. Reopen the editor, then save again." |
| Verification refusal whose session has changed (save or delete) | The existing session-changed message, `FIRST_SEND_SESSION_CHANGED`: "Your session has expired. Sign in again to continue." No dialog opens. |
| Verification refusal on a delete, same session | "This server asks for MFA to remove overrides, and that isn't available here yet." Deletes have no step-up dialog. |
| 403 "Cannot grant permissions you do not have" | "You can't grant a permission you don't have." |
| 403, any other body | "You don't have permission to change this override." |
| 409 `permissions_synced` | "This channel follows its category's permissions. A server manager must turn off sync before it can be changed here." |
| MFA step-up, enrollment | Unchanged: the existing step-up dialog. |
| Network, 5xx, unknown | "Couldn't save this override. Your changes are still here. Try again." (Delete: "Couldn't remove this override. Try again.") |

Permanent refusals never say "try again".

## 8. Accessibility

- Each override row is `role="radiogroup"` with `aria-labelledby` set to the row label's id and `aria-describedby` set to its description and MFA note.
- Three `role="radio"` buttons, "Allow", "Inherit" and "Deny", each with `aria-checked`. Only the checked one is in the Tab order (roving `tabIndex`), so a row costs one Tab stop.
- Arrow keys move focus and selection (Left and Up go back, Right and Down go forward, with wrap-around). Home and End go to the first and last. Space and Enter select. This is the WAI-ARIA radio group pattern.
- The state has a non-colour cue. Each option shows an icon and a word (✓ Allow, – Inherit, ✕ Deny), and the checked option has a 2 px border and bold text. Colour is an extra cue only.
- Rail entries are buttons with `aria-pressed`, inside a `nav` with the label "Who this applies to". The unsaved marker has visually hidden text.
- No new colour literals. The editor uses theme tokens only.

## 9. Security considerations

- **OWASP A01:** client gating is convenience only, and the server decides every write. Gating never widens: without the capability it is today's server-scope check (D8).
- **Stale-bit strip:** D7 never removes a bit-62 deny.
- **Wire form:** every bitfield crosses as a decimal string. `invalid_bits` and the catalog decode with `parseExactPermissions`, and an undecodable value counts as absent (fallback catalog, no names).
- **E2EE:** D13 copy. Saving through the existing store path keeps the server's revocation path.

## 10. Acceptance criteria

- [ ] A text, voice or bulletin channel and a category each render exactly the rows in §5. Role mode renders as before plus the bit-30 row (component tests).
- [ ] A pin test fails when either fallback constant drifts from a fixture of SH#452 §6.
- [ ] With the capability recorded, a member with Manage Channel and Manage Permissions on one channel only can open that channel's settings and permissions, and no other channel's. Without it, the gating matches today's.
- [ ] Each refusal type shows its §7 message. The MFA path still opens the step-up dialog.
- [ ] The radio groups pass keyboard-only operation and a screen-reader label check.
- [ ] Stale bits render read-only and are removed on save, except a bit-62 deny.
- [ ] The #3406 write-lock behaviour still holds: inherited writes, a save in flight and a delete in flight each lock what they did before.
- [ ] Tests cover happy and error paths per `.claude/rules/domains/desktop-tests.md`.
- [ ] Visual verification: the channel, voice and category editors, captured in dark and light and in at least two colour schemes, plus the narrow switcher. Captures are attached to the PR.
- [ ] Docs: `.claude/rules/domains/frontend.md` records the grid contract (catalog prop, radio group, stale-bit rule, capability gating). No user-facing doc in this repo lists override rows.
- [ ] Quality gate: 0 new blocker or critical issues, 0 new high-confidence security hotspots, and at least 80% coverage on new code.

## 11. Known gaps and follow-ups

- **E2E:** the delegated-manager flow needs a PR 2 server, which does not exist yet. Component tests mock the API instead.
- **Merge:** wait until SH#452 PR 1 and PR 2 are on Self-Hosted `main`.

# Voice "any rank" sub-permissions — Desktop Spec (voice-any-rank)

- **Status:** Approved; amended 2026-11-28 for the Security#71 contract change (plan T10).
- **Tracker:** https://github.com/Concord-Voice/Security/issues/71. Its final spec defines every server contract below.
- **Base:** branch `feature/voice-any-rank`, stacked on `feature/326-channel-scoped-override-editor` at `57e916e` (PR #327). Rebase if #327 changes before it merges.
- **Server half:** three Self-Hosted PRs, stacked on https://github.com/Concord-Voice/Self-Hosted/issues/452. None exists yet, so every feature here is gated on a capability the current server does not send, and the tests mock the API.
- **Merge:** after #327, and after the server PRs that send `voice_any_rank` and `effective_permissions` are on Self-Hosted `main`.
- **Paths:** relative to `desktop/src/renderer/` unless they start with `desktop/` or `docs/`.

## 1. Design inputs and panel coverage

The Phase 2 panel is covered by evidence that already exists. No seat was re-run.

| Seat | Source |
|---|---|
| Architect | The tracker's final spec (lead-approved 2026-11-28), and the Phase 1 blast-radius scout of this branch (2026-11-28) |
| UI and UX | The tracker's chosen editor design (layout A with in-row sub-toggles) and its trade-off record; #326's layout pass |
| Frontend designer (reconciliation) | This document, §4 |
| Maintainer | The tracker's lead decisions of 2026-11-28 |

## 2. What the server will do

Three new bits, each the "any rank" reach of a voice control:

| Bit | Wire value | Label | Parent |
|---|---|---|---|
| 33 | `8589934592` | Mute any rank | Mute Members (18) |
| 34 | `17179869184` | Deafen any rank | Deafen Members (19) |
| 35 | `34359738368` | Move any rank | Move Members (20) |

- Without the sub-bit, Mute, Deafen, Move and Disconnect reach members of equal or lower rank. With it, they reach anyone, the Owner included. Kick, ban and timeout do not change.
- The bits are voice-only. The voice set becomes `61698210312` and the category set `61698211336`. The text set (`1296104456`) does not change.
- **The flag model (amended 2026-11-28, Security#71 contract change).** A sub-bit is a flag, set or not set, and only the Owner or an Administrator (bit 62) changes it, on or off, on any role or override. The parent is a separate switch, held by whoever may edit the role or override; it only decides whether a set flag has any effect. Turning the parent off or on never changes the flag. Deleting a role, channel or category deletes its flags with it, and a channel type change across the voice boundary strips them, both without the gate. An override `deny` of a sub-bit gets a typed 400 (`sub_permission_deny`). The `sub_permission_without_parent` 400 no longer exists.
- Anyone else gets 403 `{"error": "...", "any_rank_requires_administrator": true, "invalid_bits": "<decimal>"}` when they change a flag in a role or override save (a stale re-send included), delete an override row that carries one, or enable sync (directly, or by an Edit Channel move or drag reorder) where that would delete an unsynced channel's own rows that carry a flag. On a delete or a cascade, `invalid_bits` is the union over the affected rows. A synced channel follows its category: copying a category's rows onto synced channels is not a flag change, so category saves and deletes never get this 403 because of their children, moving an already synced channel never does, and copies never prompt for MFA. Turning sync off keeps the copied rows, flags included, as the channel's own.
- Newly setting a flag asks for an MFA step-up on servers that enforce MFA, through the existing grant gate, whether its parent is on or off. Turning a parent on or off never does, and neither does using one.
- Capabilities: `capabilities.voice_any_rank` on both override list GETs and on `GET /servers/{id}/roles`; `capabilities.effective_permissions` on both override list GETs.
- Effective values: `GET /channels/{id}/overrides/effective` and `GET /categories/{id}/overrides/effective`, with `target_type` and `target_id` query parameters. The response carries `without_override`, `with_override` (decimal strings) and `overrides_ignored`. They are authorized like the matching list GET.
- A voice action on a member out of reach answers 403 `{"error":"Cannot moderate a member with equal or higher role position"}`, byte-identical to today's hierarchy refusal. A missing parent answers the existing insufficient-permissions 403.

## 3. Client scope

1. **Constants.** The three bits, a parent map, labels, and the widened voice set in `utils/policy/permissions.ts`. All arithmetic in `BigInt`; no `Number` bitwise operator ever sees these values. No preset gains them.
2. **Sub-toggle.** Inside the Mute, Deafen and Move rows of the role editor and the override editor (voice channels and categories only), after the parent control. It shows whenever the capability is present, and only the Owner or an Administrator can operate it (D17).
3. **Inherited line.** Per row in the override editor, from the effective endpoint, when the capability is present.
4. **Typed errors** for the new refusals.
5. **Rank-aware voice menus** through a new pure `voiceActionReach` in `utils/policy/`.

### 3.1 Sub-toggle

- Control: a small switch (`role="switch"`, 28x16, a size variant of `.permission-toggle`). Label "Mute any rank" (and so on). Helper "Also act on members ranked above them, including the Owner." In the override editor the helper adds "Off follows the role; it never denies." Then the existing `MFA_NOTE` line.
- Off clears the sub-bit from `allow`. It never sets `deny`. In override mode the flag lives only in `allow`, whatever the parent's state.
- The parent never touches the flag, in either direction and in either mode, and a save never strips bits 33-35 from `allow`, even outside the accepted mask (D18).
- The switch is operable when the viewer is the Owner or an Administrator, with the parent in any state. Otherwise it is `aria-disabled`, stays focusable, and shows its state. Notes under the helper, linked by `aria-describedby` in this order:
  - Not editable: "Only the Owner or an Administrator can change this."
  - Parent off (role), flag set: "Move any rank is set. It takes effect only while Move Members is on." Flag unset: "Takes effect only while Move Members is on."
  - Parent not Allow (override): the same with "is set to Allow".
- A polite live region speaks only when the flag is set: "Move any rank stays set. It takes effect only while Move Members is on." (override: "is set to Allow") and "Move any rank is in effect." when the parent returns. Focus does not move.
- Unknown bits from a newer server are still preserved on save.

### 3.2 Inherited line

- Fetched for the selected target when the list GET carried `effective_permissions`. Refetched after each save, after a step-up re-send, and on target switch.
- Inherit selected: "✓ Allowed" or "✕ Denied" from `without_override`. When the parent and its sub-bit are both allowed, append ", any rank".
- Allow or Deny selected: "Without this override: Allowed" or "Without this override: Denied".
- `overrides_ignored`: one pane-level line, "Owners and Administrators are not affected by channel overrides.", and no per-row lines.
- Loading, an error, or no capability: "Inherited value unavailable". Never a guess, never a source name, and never a client-side fold (frontend.md: there is no client channel-permission mirror).

### 3.3 Typed errors

One sentence on what happened, one on what to do.

| Response | Message | UI |
|---|---|---|
| 403 `any_rank_requires_administrator`, role or override save | "Only the Owner or an Administrator can change "any rank". Reload and try again." | Mark the `invalid_bits` rows; focus the first. |
| 403 `any_rank_requires_administrator`, override delete | "Only the Owner or an Administrator can remove an override that includes any rank." | The delete's error slot. |
| 403 `any_rank_requires_administrator`, sync enable | "Turning on sync would change "any rank" on this channel. Only the Owner or an Administrator can do that." | `role="alert"` under the sync row. |
| 403 `any_rank_requires_administrator`, channel move or reorder | "Moving this channel there would change its "any rank" permissions. Only the Owner or an Administrator can do that." | Edit Channel's error slot; a drag reorder re-reads the list and shows a dismissible `role="alert"` above it. |
| 400 `sub_permission_deny` | "Any rank can't be denied. Turn it off instead." | Generic slot; this client never sends it. |
| 400 `invalid_override_bits` | #326 copy | Unchanged. |
| 403 MFA code required | The step-up dialog, intro "Granting \"any rank\" needs your second factor." (D6) | Re-send the frozen payload, as today. |
| 403 `mfa_enrollment_required` | The step-up dialog's existing enrollment path (D7) | Unchanged. |
| 403 escalation | "You can only grant permissions you hold yourself. Remove Mute any rank, then save again." (D8) | Mark the inferred rows. |
| 403 escalation on a role assign (the server counts the role's any-rank flags, and those on its channel and category rows, whatever the parent's state) | "You can only give someone a role whose permissions you hold yourself, including its "any rank" settings." A rank 403 ("Cannot assign/unassign a role with equal or higher position than your own"): "You can only give someone a role ranked below your own highest role." / "You can only remove a role ranked below your own highest role." Any other assign or unassign failure: "Couldn't add the role. Try again." / "Couldn't remove the role. Try again." (D21) | `role="alert"` in the member menu's Assign Role section, or in that member's roles cell in Server Settings. |
| 403 voice hierarchy | "That member is ranked above you." (D9) | Inline in the menu. |

### 3.4 `voiceActionReach`

- Output: `{ sessionMute, sessionDeafen, serverMute, serverDeafen, move, disconnect }`, each `'show' | 'hide'`.
- Rank, in this order: the viewer is the Owner → at or above; the viewer holds Administrator (bit 62) → below only for an Owner target; the viewer is the target → hidden (as today); the target is the Owner → below; otherwise `viewerMax >= targetMax`.
- Needs: `parent` when at or above, `parent | sub` when below, tested all-of (never `hasPermission`, which is any-of and passes on bit 62 alone). Session actions, Move and Disconnect use the viewer's channel permissions for the target's current channel. Server mute and deafen use the server permissions and also the channel permissions for that channel.
- Without the capability (an older server) the menus keep today's gating. When a rank input is unknown, the action shows and the server decides.

## 4. Decisions

| ID | Decision | Why |
|---|---|---|
| D1 | `voice_any_rank` from `GET /roles` is stored per server; `voice_any_rank` and `effective_permissions` from the override list GETs are stored per scope key, beside `overrideCatalog`. Neither is read from `GET /channels/{id}/permissions`. | The #326 `withCapability` helper clears a flag when a response omits it, and that read does not carry these flags, so sharing it would wipe them. |
| D2 | The fallback mask (a server that advertises no catalog) leaves out bits 33-35 as well as bit 30. | Such a server predates both changes and gives the bits no meaning, so their rows stay hidden. A stored value is still kept on save (D18). |
| D3 | The catalog pin fixture is updated in place to the widened literals. | It pins the client to the server's literals, whichever change set them last. |
| D4 | The sub-toggle is the row's last block, after the parent control in the DOM, and wraps onto its own line under the label. The editor's focus-first-invalid selector also finds `role="switch"`. The `allow-active`, `neutral-active` and `deny-active` class names stay. | Tab and reading order reach the switch right after its parent (WCAG 2.4.3). The radio group stays one Tab stop; the switch is always its own stop, disabled or not, because its state must stay readable. |
| D5 | No second "session mute only" sentence on the channel Mute and Deafen rows. | #326 already says it on those rows. |
| D6 | The any-rank step-up intro is used when the save newly sets a flag (`next & ~stored`, bit-level) and nothing else the grant gate covers (bits 4, 25, 62). Otherwise the existing intro stays. Turning a parent back on over a set flag is not a grant and never prompts. | One intro per dialog; the broader grant keeps its own words. The step-up belongs to the explicit choice of setting the flag. |
| D7 | `mfa_enrollment_required` keeps today's route: the step-up dialog's enrollment path, which already hands off to verification setup. | It already does what an inline message with a setup link would do, in the place users already see it. |
| D8 | The escalation 403 names no bits, so the client marks the bits this save newly grants that the viewer does not hold (channel permissions for a channel when known, else server permissions). If none can be inferred, it shows the existing escalation copy and marks nothing. | "Mark the row" needs the client to infer the row; an empty inference must not mark a wrong one. |
| D9 | Voice-action responses are read. A 403 whose `error` equals the hierarchy text keeps the menu open and shows "That member is ranked above you." in a `role="alert"` line. Every other result keeps today's behaviour. | Today the menus ignore the response, so there is no message to keep; this adds the one message the change creates. |
| D10 | The menus are computed at open from cached data (#1241 freeze-at-open). If the viewer's permissions for the target's channel are not cached, they are fetched in the background for the next open, and this open treats them as unknown. | Items must not change after paint. |
| D11 | The target's roles count as known only when `memberStore` holds the menu's server's members; the store records the server its list was loaded for (`membersServerId`). | `memberStore` holds one server's members at a time, and server settings can load another server's list while the active server is unchanged, so the active server is not proof; another server's roles would rank the wrong member. |
| D12 | The Owner ID is read from `serverStore` by `serverId` inside the menus. A DM menu (`serverId === ''`) keeps today's gating. | Neither voice-menu call site passes `ownerUserId` today. |
| D13 | `MemberContextMenu`'s rule that hides mute and deafen for an Owner target goes through `voiceActionReach` when the capability is present. | An Administrator now reaches the Owner; without the capability nothing changes. |
| D14 | The Move submenu still lists every voice channel; the destination check stays on the server. | Checking each destination would need every channel's permissions at open. |
| D15 | No Revoke Temporary Access output. | Desktop has no revoke UI. Add the field with one. |
| D16 | The role editor keeps its current load path. | It already preserves unknown bits on re-save (the payload is the loaded value with only clicked bits changed). |
| D17 | `hooks/messaging/useAnyRankEditable.ts` decides who may operate the switch: `roleViewer` kind `owner`, the server's `owner_id` equal to the signed-in user, or bit 62 in `serverPermissions`. Every editor passes its answer to the grid as `anyRankEditable`. | One rule for three hosts. It is UX only; the server re-authorizes every write. |
| D18 | Bits 33-35 in `allow` are never stripped on save and never count as stale. In `deny` they are invalid, so they are dropped. | Stripping them from `allow` would be a change to the flag, which only the Owner or an Administrator may make; the server refuses them in `deny`. |
| D19 | For anyone else, "Remove overrides for …" is disabled on a target whose stored `allow` or `deny` carries bits 33-35, with the delete copy as its note. Role delete stays ungated. | The server refuses that delete. Deleting a role removes its scope rather than clearing a flag. |
| D20 | A channel drag reorder awaits its response; a refusal or a network error re-reads the list. | Before this, a refused reorder left the optimistic order on screen until the next read. |
| D21 | `assignRole` and `unassignRole` return a `PermissionWriteOutcome`, and both hosts show `describeAssignRefusal`'s copy. A rank 403 that matches `ASSIGN_RANK_ERROR` or `UNASSIGN_RANK_ERROR` exactly (the control plane's assign and unassign hierarchy texts) gets its own plain copy. | Assign failures were silent, and the any-rank rule makes the escalation reachable for a moderator. A rank refusal is the more common one, and "Try again" does not help with it. |

## 5. Docs

- `.claude/rules/domains/frontend.md` § "Channel override editor (#326)": the capability sources (D1), the sub-toggle rules, the inherited line, the widened pins, and a bullet that `voiceActionReach` is the only place that combines rank with voice bits.
- The changelog lines the repo uses for user-visible changes.

## 6. Acceptance criteria

- [ ] Only the Owner or an Administrator can operate the sub-toggle, with the parent in any state; the parent never changes the flag; a save never strips it; off never writes `deny`.
- [ ] Each `any_rank_requires_administrator` 403 in §3.3 shows its copy; a non-admin's Remove is disabled on a row that carries any rank.
- [ ] No sub-toggle without `voice_any_rank`, or on text and bulletin channels.
- [ ] A save request carries bits above 31 as exact decimal strings (asserted on the request body at the MSW seam).
- [ ] Each typed error in §3.3 renders its message and marks the right rows.
- [ ] The inherited line reads from the endpoint, shows "Inherited value unavailable" on error or without the capability, and never shows a source name.
- [ ] `voiceActionReach` is tested over the rank cases (Owner, Administrator, self, Owner target, equal, lower, higher) and over channel-only grants; the menus hide refused actions and keep today's gating on an older server.
- [ ] Captures of the sub-toggle and the inherited line in all 15 schemes, dark and light, attached to the PR as contact sheets.
- [ ] Quality gate: 0 new blocker or critical issues, 0 new high-confidence hotspots, at least 80% coverage on new code.

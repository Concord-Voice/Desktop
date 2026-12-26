# Server Member List

**Design for approval · Desktop · 26 December 2026**

## Evidence and outcome

At `7887cc5b8`, the Settings host opens a modal dialog and provides `ModalPortalHostContext`. The Add Role menu portals to the body. In a Chrome fixture with the actual dropdown and styles, the button expanded and the menu mounted. The dialog intercepted the hit test and focus failed. Both checks succeeded with a nonmodal control. See [the dialog behavior](https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/showModal) and [React portals](https://react.dev/reference/react-dom/createPortal).

The X takes a different path. It sends DELETE, surfaces refusals and refreshes the roster. Isolated server checks verified that the role binding disappeared and the permissions granted solely by that role returned to baseline. Keep that path. A permission supplied by a second role can remain effective.

The small control before the avatar opens a context menu. The row has no presence indicator and its profile passes a constant Offline value. Search currently implements a three-character prefix match shared with other surfaces. Keep changes to search local to Settings.

## Daily workflow

- Preserve the Settings shell. Put the member count and secondary **Prune members…** action in the section header. Keep the action separate from list filters.
- Offer Members directly from the server menu and action bar for eligible moderators without Manage Server. Open the Members section and keep unrelated settings behind their own grants. Preserve the existing settings path for managers. Remove a disallowed section from view immediately on permission loss.
- Match case-insensitive substrings from the first character in display names, handles with optional leading @ and IDs. Combine status, role including No custom role, and activity basis and period filters. Provide result count, clear and retry. Search all rows before display. The server currently advertises 500 members per server. Local ordering avoids splitting a live roster across stale pages.
- Use a semantic table with sortable headers for Member, Status, Roles, Joined, Account created, Last visibly online and **Last Server Activity**. Pin the opaque header to the top of the roster scroll area. Keep it aligned with rows and below open menus and dialogs. A focused row action must remain in view below it. Repeating a header reverses direction. Use one active `aria-sort`, visible direction and explicit direction labels. Start with name A–Z. Compare displayed name then handle, status in Online/DND/Offline order, roles by alphabetized custom role names, dates by timestamp. Break ties by stable ID. Unknown dates stay last in either direction. Show Now for visible peers and self as appropriate.
- At the screenshot width, keep all four dates, member identity, roles and User ID controls visible. Put presence text beside the handle with a distinct glyph on the avatar. Remove the per-row Details dropdown. When the columns fit, the header buttons handle sorting directly. Below about 860 CSS pixels of panel width, move the dates into a labeled second line and show a compact Sort control for fields without headers. Wrap the dates into two pairs on smaller screens. Display each value once. Preserve precise date access, long badge wrapping, font scaling, themes and reduced motion.
- Resolve self from `selfStatus` and peers from the same status map and online-ID fallback as the ordinary member sidebar. Reuse this logic in the row, profile and filters. Reflect reconnect and server changes. Preserve a distinct loading state while presence is unavailable. Never persist history locally.

## User ID and screen sharing

Place two keyboard-accessible actions beside each other under **User ID**. The eye button reveals just that member's UUID on activation. Copy works immediately with the UUID hidden, and a Copy button also sits beside the revealed value. Use Desktop's existing `copyText` helper. Announce success or failure without the UUID. A denied copy leaves a hidden ID hidden. Allow explicit reveal and manual selection.

Use the member name in accessible action labels. Exclude the UUID from the default rendered text, hover hints, accessible names, toasts and prune preview rows. Keep ID matching available for a query supplied by the moderator. Never reveal on focus or hover. Allow only one temporary reveal. Dismiss on Hide, Escape, outside interaction, scroll, focus leaving the control, window blur, navigation, filtering, sorting or a 15-second timeout. Return keyboard focus when appropriate. Clear the visible string on close. This reduces accidental disclosure while screen sharing. It does not change who can access the underlying roster.

## Editing roles

Use the modal host for the fixed-position popup, falling back to the body outside Settings. Clamp to the viewport, flip near the lower edge and scroll long menus internally. Handle outside clicks, ancestor scroll, focus transfer, arrows, Enter, Space, Tab and Escape. Dismissing the menu leaves Settings open. Return focus to its trigger or the member row if the trigger is gone. Keep a named member menu button distinct from the status icon.

Show assigned badges independently from whether they are editable. Only offer permitted non-default actions, explaining protected or empty states. Mark one outstanding change per member and suppress repeat clicks. Restore authoritative roles with a fresh fetch after either outcome. On a failed refresh show an unconfirmed state and a refresh action. Preserve typed refusals, stop stale responses crossing accounts or servers and announce outcomes even when filtering moves the row.

## Profile quick view

Clicking a member name or avatar opens the same mini profile card used by the member sidebar. The card receives the resolved live presence, quick profile details, and friend-request eligibility. When the member is eligible, it exposes the existing friend-request action. Its Send Message action uses the Settings discard guard before opening the direct message and closing Settings. A declined discard prompt leaves the card and Settings open.

The row keeps a separate context menu and role controls. Opening the card does not reveal User ID or change a role. Keyboard triggers for name and avatar carry the member name in their accessible label.

## Shared contract

The base roster stays at `GET /api/v1/servers/:id/members`. Keep its audience and response intact. The existing capability response advertises `features.memberManagement` as version `1` when the additional routes are usable. Treat omission, an unsupported version or a missing grant as unavailable. Existing roles, live presence, name search and join dates work on older servers.

All routes below are relative to `/api/v1/servers/:id`. Require current authenticated membership, check effective permissions on the server, bind results to this account and server, and return private, non-cacheable responses.

| Route | Purpose |
| --- | --- |
| `GET /member-management` | One bulk supplement for the loaded roster. Return server time, allowed fields and prune bases, coverage by basis and rows keyed by `user_id` and `joined_at`. Include `account_created_at` and, when authorized, `last_visible_online_at` and `last_server_activity_at`. |
| `POST /member-prune/preview` | Accept only `basis` and `period`. Return the actor-bound preview ID, expiry, frozen cutoff, eligible total, exclusion counts and up to 25 candidates with their ID, membership join date, display identity and qualifying date. No memberships change. |
| `POST /member-prune/confirm` | Accept the preview ID and an explicit nonempty subset of distinct candidate IDs. Return results per selected member and summary counts. A repeated confirmation with the same selection returns the recorded outcome. |
| `GET /member-prune/:preview_id` | Recover the authorized execution status after an interruption without initiating work. An expired or unavailable result requires a roster refresh and a fresh preview before any further removal. |

Use **User ID** for the existing account UUID in `user_id`. The roster hides this value until an explicit reveal and offers copying while hidden. Label `last_server_activity_at` and the `server_activity` criterion **Last Server Activity**. These presentation choices require no change to the wire fields or identifier format.

Use `visible_online` or `server_activity` with exactly `7d`, `15d`, `30d`, `60d`, `90d`, `6mo` or `1y`. Server UTC is authoritative. Days are elapsed 24-hour periods. Subtract six calendar months or one calendar year, clamping to the last valid day. A date exactly on the cutoff stays. Dates travel as RFC 3339 instants, preserving subsecond precision for membership comparison. Use local display dates and show the full cutoff with time zone before confirmation.

| Authority | Available actions |
| --- | --- |
| Assign Roles, Kick Members or View Member Activity | Enter Members and use the base roster, join and account dates. Keep the usual owner and Administrator semantics. |
| Assign Roles | Edit server-permitted assignments through the existing POST and DELETE operations. A separate Manage Roles grant still governs editing role definitions. |
| View Member Activity | Read and filter visible-online and all-channel aggregate dates. The proposed new server-only grant is available to the owner and Administrator, and otherwise requires explicit delegation. |
| View Member Activity **and** Kick Members | Preview and confirm pruning for supported bases, subject to current target hierarchy and normal moderation restrictions. |

Never expose a peer's private `last_seen`, private Activity History, hidden status, channel names, event type or message content in the supplement, sorting, counts or outcomes. Online and DND count as visible online. Invisible and Offline look identical to other members. A member using Invisible can still send a message or join voice. That counts only as server activity. No observed event means **Unknown**. Exclude unknown dates, insufficient coverage, self, owner, administrators, equal or higher ranks and currently visibly online members from pruning for either basis. Exclude members currently in server voice without revealing the channel. Treat missing evidence as a reason to keep a member.

Pruning removes server membership only. It retains messages, does not ban or delete accounts and never runs automatically. List filters never define removal scope.

## Prune interaction

Open a separate dialog with **Last Server Activity** selected by default, 30 days, and no preselected members. Explain that any server channel counts. For **Last visibly online**, explain that members using Invisible can be active. Show the actual available observation period. Disable unsupported windows individually. Changing a setting discards the preview and all selections.

Review the server-wide preview with names, dates, eligible and protected counts. Make the exclusion of unknown dates explicit. Allow individual choices and Select this batch. For a large list, describe how many of the total are in this batch. Require a distinct **Remove N members** action with the criterion, cutoff and retention reminder adjacent. Never automatically continue to another batch. Keep existing verification and permission prompts reachable.

Show removed, skipped, failed and unconfirmed outcomes. Distinguish a committed removal with delayed delivery from a failed removal. Refresh the roster, keep the result open for review and return focus on Done. Query status after a transport failure. Do not repeat removals on reconnect. Cancel before confirmation has no effect.

## Acceptance

Demonstrate pointer and keyboard role changes inside a real Settings modal, live self and peer status updates, accessible sorting in both directions and usable narrow layouts. Test delay, denial, refresh failure, account changes and unsupported capabilities. Verify all periods and both bases, partial results, expired previews and unconfirmed responses. Use synthetic accounts and preserve evidence for every shipped theme. The interactive design fixture uses sample records and simulates changes only.

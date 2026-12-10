# Gate the role editor's Manage Permissions row on the server capability

Ad-hoc fix, no issue. Slug: `gate-role-manage-permissions`.

## Problem

Server Settings > Roles shows a **Manage Permissions** switch (bit 30,
`MANAGE_CHANNEL_PERMISSIONS`) on every server. The role grid renders the full
`PERMISSION_CATEGORIES` list, and the role editor never reads
`channelScopedManagement`. A server that does not advertise
`capabilities.channel_scoped_management` refuses or ignores bit 30, so the
switch is a control that does nothing there. The override editor already hides
bit 30 on such servers (#326, D2).

Hosted and Self-Hosted have both merged channel-scoped management. Older
servers, and servers that have not sent the capability yet, still need the row
hidden.

## Where the capability comes from

Both servers send `capabilities.channel_scoped_management` only on
`GET /channels/{id}/permissions` and the two override list GETs.
`GET /servers/{id}/roles` returns `roles` and `viewer` and no capabilities
block. Desktop records the flag per server in
`usePermissionStore().channelScopedManagement`, and a response without it
clears the flag.

The role editor must not record the flag from `GET /roles`. If it did, every
roles GET would clear the flag that a channel GET recorded.

## Design

1. **Hide when absent.** When `channelScopedManagement[serverId]` is not true,
   the role grid gets the catalog without the Manage Permissions row. When it
   is true, the grid is unchanged. The row is hidden, not disabled, and there
   is no note (UX panel: a disabled row advertises a control that does nothing).
2. **A hidden bit goes back as loaded.** The request sends
   `(draft & ~hidden) | (stored & hidden)`, where `hidden` is bit 30 when the
   capability is absent and 0 otherwise. A name, colour or other permission
   edit on a role that holds bit 30 keeps the bit. This is the rule the
   override editor uses for the any-rank bits 33-35.
3. **The dirty check and the escalation delta use the request value.**
   `formIsDirty` and `newlyGranted` compare the pinned value with the stored
   role. A bit-30 toggle made while the row was visible, followed by a
   capability loss, is discarded, Save stays a no-op, and a refusal cannot
   mark a row that is not rendered.
4. **The capability can change while the editor is open.** The page reads the
   flag with a store selector, so the row appears or disappears live. Absent to
   true shows the row with the draft value. True to absent hides it and pins
   the stored value.
5. **The decision is a pure function** in `utils/policy/channelManagement.ts`,
   the only place that combines the capability with permission bits.
   `PERMISSION_CATEGORIES`, `PermissionGrid`, the override editor and the store
   do not change.

## Design panel

UI and UX panels agree: omit the row with no placeholder, disabled row or
note. Filter by key, never by index; build a new array and do not mutate
`PERMISSION_CATEGORIES`; keep the catalog referentially stable. Removing the
middle row of General leaves dividers and spacing intact. Out of scope, noted
for later: announcing the row when it appears mid-edit, and moving focus when
a focused row disappears. Both need a capability change while the editor is
open, which is rare.

## Known limitation

The store cannot tell "unknown" from "absent". If Server Settings opens for a
server whose channel permissions were never loaded, the row stays hidden on a
capable server until a channel GET records the flag. This fails closed. The
fix is for both servers to advertise the capability on `GET /roles`; the
client can then read it there. That is a follow-up and is not in this change.

## Acceptance criteria

- Capability present: the Manage Permissions switch is shown and saves.
- Capability absent: the switch is not rendered. Saving a role that holds
  bit 30 after an unrelated edit sends bit 30. Saving a role without it does
  not add it.
- Capability true to absent mid-edit, after turning bit 30 on: the save sends
  the stored value, not the toggle.
- Capability absent to true mid-edit: the switch appears with the role's value.
- `.claude/rules/domains/frontend.md` and the #326 spec's Role editor row say
  the row is gated. `CHANGELOG.md` has a Fixed entry.
- Focused Vitest suites pass; lint and type-check pass.

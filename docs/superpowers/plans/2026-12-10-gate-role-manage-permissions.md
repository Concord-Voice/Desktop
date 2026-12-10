# Plan: gate the role editor's Manage Permissions row

Spec: `docs/superpowers/specs/2026-12-10-gate-role-manage-permissions-design.md`.
Branch: `fix/gate-role-manage-permissions`. Approach: dynamic. Mode: automated.

## Task 1: failing tests (test-writer)

New file `desktop/tests/unit/components/Servers/ServerSettingsPage.channelScoped.test.tsx`,
modelled on `ServerSettingsPage.anyRank.test.tsx` (real page, real store, MSW).
Cases:

1. Capability present (`channelScopedManagement: { 'server-1': true }`): the
   Manage Permissions switch is shown.
2. Capability absent: the switch is not rendered; the other General rows are.
3. Absent, role holds bit 30, edit the name, save: PATCH body keeps bit 30.
4. Absent, role without bit 30, toggle another permission, save: bit 30 is
   not added.
5. Present, toggle bit 30 on, then the store clears the capability, then save:
   PATCH body carries the stored value (no bit 30).
6. Absent, then the store sets the capability: the switch appears with the
   role's value.

Pure test for the new helpers in `channelManagement.ts`.

## Task 2: implementation (inline)

- `utils/policy/channelManagement.ts`: `roleHiddenBits(capability)`,
  `ROLE_CATALOG_WITHOUT_CHANNEL_SCOPE` (filtered by key, built once),
  `roleCatalog(capability)` and `roleRequestBits(draft, stored, hidden)`.
- `RoleEditorPanel.tsx`: prop `channelScopedManagement?: boolean` (default
  false); pass the catalog; compute the request value once and use it for the
  PATCH body, `newlyGranted` and `formIsDirty`.
- `ServerSettingsPage.tsx`: selector on `channelScopedManagement[serverId]`.

## Task 3: docs

- `.claude/rules/domains/frontend.md`: role-editor gate, hidden bit as loaded,
  unknown-at-open limitation.
- `docs/superpowers/specs/2026-11-28-326-channel-scoped-override-editor-design.md`:
  Role editor row gated on the capability.
- `CHANGELOG.md` `[Prerelease]`: summary plus a Fixed line.

## Verification

Focused Vitest suites for the new and touched files, then lint and type-check
in `desktop/`.

# Member List implementation plan

[Design](../specs/2026-12-26-server-member-management-design.md) · `fix/server-member-management`

## Delivery order

The first three tasks work on current servers. Metadata and pruning depend on the companion control-plane contract. Keep unsupported features unavailable until a supporting server advertises them. The fixes remain usable if that rollout takes longer.

| Task and owner | Dependencies | Changes and proof |
| --- | --- | --- |
| 1. Reproduce and repair Add Role · test writer and frontend developer | None | Exercise the real modal host, `MemberListPanel.tsx` and `ServerSettingsPage.tsx`. Capture a failing hit test and keyboard check before changing the portal. Use the existing `ModalPortalHostContext`, viewport clamping, focus return and Escape isolation. Test bottom and top rows, inner menu scrolling, outside click and menu dismissal without closing Settings. |
| 2. Verify assignments and status · test writer and frontend developer | 1 | Check `permissionStore` POST/DELETE, member refresh, duplicate input, protected badges, error and stale response behavior. In the sidebar and settings, share a presence resolver using selective subscriptions to `memberStore`. Verify the original missing glyph and constant Offline profile before the fix. Test Online, DND, Invisible, Offline, self, reconnect and profile updates. |
| 3. Member navigation, profile quick view, and table · frontend developer | 2 | Update `ServerContextMenu.tsx`, `ServerActionBar.tsx`, their settings callbacks and section guards. Clicking a name or avatar opens the shared `MemberProfileCard`, warms friend-request eligibility, and sends a direct message only through the Settings discard guard. Test accepted and declined discard flows. Test Kick-only and Assign-only navigation without exposing other settings. Add settings-local `memberRosterFilters.ts`, table and toolbar styles in `ServerSettingsPage.css`. Preserve member context actions, timeouts, voice enforcement and verification return. Verify the sticky header inside the actual Settings scroll container, direct column sorting, Last Server Activity wording, responsive labeled dates and absence of duplicate details. Test first-character, middle substring, handle, ID, role, status, date windows, ties, unknowns, both directions, empty results and clear. |
| 4. Metadata and permission support · frontend developer | 3 and agreed server contract | Extend server capability parsing and the role catalogue in `utils/policy/permissions.ts`, `channelManagement.ts` and `RoleEditorPanel.tsx`. Preserve unsupported bits on edits and exclude this grant from channel overrides. Use existing server-scoped store actions, `apiPath`, strict response validation and lifecycle guards for one bulk read. Match server, user and exact membership before merging. Clear management fields on reset, rejoin, permission loss and server change. |
| 5. Prune dialog · frontend developer and test writer | 4 and server preview/receipt fixtures | Add `MemberPruneDialog.tsx` beside the panel. Keep criteria and selection in memory. Test both bases and seven periods, date clamping, zero selected by default, mixed and unsupported capabilities, preview replacement, expiry, subset and batch limits, confirmation, lost response lookup, partial completion, count reconciliation and focus return. No automatic retries of destructive operations. |
| 6. Documentation and verification · docs writer and independent reviewers | 1–5 | Update the member management guide, privacy and access descriptions, permission catalogue, applicable threat model and tests with the change. Review user-facing privacy wording before release. Confirm all state transitions and legacy behavior. |

## User ID checks for task 3

Use `desktop/src/renderer/utils/ui/clipboard.ts` and its `copyText` result for both copy buttons. Verify the action receives exactly the chosen member's `user_id` before and after a sort. Test that hover, focus, hidden copy, denial and feedback never expose the UUID. Activate reveal by mouse and keyboard and check single-row visibility, manual selection, focus return and automatic concealment after 15 seconds, Escape, scrolling, lost focus, list changes and server switches. Confirm that the Member List and prune views never print an ID by default.

## Evidence to collect

- Run targeted Vitest and React Testing Library suites for MemberListPanel, ServerSettingsPage, permissions, member store, navigation, roster filtering and prune behavior. Include denial, refresh failures and unmount during a request. Then run the repository type, lint, test, coverage and quality checks.
- In the actual desktop runtime, use a test server and synthetic accounts. Add a unique permission, reload, use X, reload and observe the effective permission before and after. Repeat with a second granting role. Test a refused operation. A DOM node without a working pointer and keyboard target is a failure.
- Capture all shipped themes, keyboard focus and zoom including approximately 920, 700 and 440 CSS pixels of panel width. Exercise long names, multiple badges, missing dates, a full roster and live status updates while a menu is open. Prevent reordering underneath a pending pointer action.
- Verify a current client against old and updated servers, then existing supported clients against the updated server. Check missing and malformed capabilities independently. Record service and client versions. Local fixture evidence does not establish released behavior.
- Obtain frontend, code, documentation, scope and independent defensive reviews. Retain the design approval, final review and merge checkpoints. Treat source publication, deployment and operational verification as separate results.

## Design record and dependencies

The design review selected sticky headers and one display per value. Wide tables use direct header sorting. Narrow layouts keep labeled dates and a compact sort control. A server supplement plus local ordering avoids a second source of live presence. The public capability is a discovery signal only.

The baseline Chrome test mounted the existing dropdown and styles in a native dialog. It reported an expanded menu with failed hit testing and focus. The nonmodal control passed both. This needs a permanent native-host regression alongside the component tests.

- React DOM 19.3.1 · Context7 `/reactjs/react.dev` · [Portals, context and event propagation](https://react.dev/reference/react-dom/createPortal).
- Zustand 5.1.0 · Context7 `/pmndrs/zustand` · [Selectors and equality](https://github.com/pmndrs/zustand/blob/main/README.md). Keep map replacements observable and test the installed build.
- Electron 45.8.1 · [Native modal behavior](https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/showModal) and [dialog keyboard behavior](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog). The React and Zustand references describe current APIs without confirming those exact patches. Browser documentation does not replace the Electron check.

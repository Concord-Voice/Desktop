# Complete collection reads, atomic group moves and reaction details

[Desktop #578](https://github.com/Concord-Voice/Desktop/issues/578) · [Implementation plan](../plans/2026-12-26-578-collection-pagination.md) · 26 December 2026

Design for review against [650c39365](https://github.com/Concord-Voice/Desktop/commit/650c3936522d8f88794e689bd7569780dbd4d12f) and the [collection API at 132db660a](https://github.com/Concord-Voice/Self-Hosted/blob/132db660a1a02ec44c7f2f4e51157f0da0df252b/docs/superpowers/specs/2026-12-26-181-collection-pagination-design.md).

## Outcome

Users can see every authorized conversation, channel, group and permission target. One drag submits one conditional move on a capable server. Message chips still toggle a reaction. A visible **View reactions** action shows who used a particular emoji on demand. Ship the same behavior in the Electron and web renderers.

The existing stores treat their arrays as authoritative. Publishing page one could delete a later channel’s local state, resolve a pending expiration-policy read incorrectly or let someone edit a partial permission list. Stage these collections privately, then replace the store once. The reaction viewer is different. A short list has an explicit **Load more** control and makes no permission decisions, so it can append pages on demand.

## Capability and request lifetime

Use `GET /api/v1/server/capabilities` through the existing [client config service](../../../desktop/src/renderer/services/system/clientConfigService.ts). Extend the feature schema with optional `collectionPagesV1`. Discovery describes reads and conditional moves. It does not announce whether write limits are enabled.

- Bind one traversal to its API origin, login lifecycle, active server where applicable, parent, filters and request generation. Reuse `apiFetchInContext(path, init, context, query)` with structured query values and cancellation. Never log opaque cursors or user data.
- Confirmed missing or false capability uses the existing complete response and legacy request shape. Preserve startup behavior while discovery is in flight. Once a mode is chosen, finish in that mode or abandon the traversal. A newer fetch supersedes an older one. A same-login token refresh alone does not change the user.
- On a capable server use `page=v1` and then the opaque `cursor`, keeping route and filters fixed. General pages default to 50 and allow 100. The 256 KiB serialized response bound can yield short pages. Finish only on explicit `next_cursor: null`. Check each envelope and reject missing fields, blank or repeated continuations and inconsistent metadata. Do not use totals, page length or a guessed page count.
- Keep one event journal across the traversal. Deduplicate by stable ID and apply newer confirmed events once. Cancel and discard staged data on scope change. Purge revoked data immediately. A late page must never restore it.

| Condition | Client action |
| --- | --- |
| Network failure or 429 | Retain the last still-authorized snapshot. Offer retry at the failed continuation while its generation is valid. Honor server backoff. Do not label incomplete data current. |
| `400 invalid_page` on a continuation | Discard staged pages and restart from the beginning once. If it repeats, stop and offer explicit retry. |
| Mixed response, malformed page or capability change | Cancel, rediscover and start a fresh read only in a confirmed mode. Never concatenate legacy and paged results. |
| Sign-out, changed server, deleted parent or revoked access | Invalidate in-flight work and clear affected data and viewer state immediately. Do not fall back to a less restrictive request. |
| `409 collection_limit` | Use the returned collection and limit. Keep unrelated actions, reductions and existing-symbol toggles available. Do not retry a refused mutation automatically. |

## Authoritative consumers

**Channels and groups.** The [channel store](../../../desktop/src/renderer/stores/chat/channelStore.ts) fetches `/servers/{id}/channels`. The first page supplies `channels`, `next_cursor`, `channel_groups`, `channel_groups_next_cursor` and `channel_groups_order_revision`. Advance the channel cursor on that route. Advance the group cursor on `/servers/{id}/channel-groups` with its own `next_cursor` and `order_revision`. Later channel responses need no group fields. Stage both streams under one scope, preserving server order and all invalid expiration-policy IDs. Resolve group references and run missing-access cleanup only after both finish. On structural changes invalidate the order baseline and coalesce a fresh read. Apply genuine channel revocations immediately.

**Group drag.** Preserve current behavior on old servers. On a capable server require the complete group order and one consistent revision. Map the displayed drop to the zero-based full order, including collapsed and empty groups. A filtered view with an ambiguous destination cannot move a group. Disable repeat drops during a pending write. Send a single PATCH to `/servers/{id}/channel-groups/{groupId}` with `destination_rank` and `order_revision`, omitting `position`. Skip no-ops. A revision of `over-limit` permits reading and authorized reductions, never a new move.

The [response](https://github.com/Concord-Voice/Self-Hosted/blob/132db660a1a02ec44c7f2f4e51157f0da0df252b/services/control-plane/internal/channels/groups.go#L529-L535) carries the moved `channel_group` and the new revision. Apply the accepted move to the known order and reconcile committed rank events by ID. Refresh when competing changes or missing events leave the order uncertain. On `409 order_changed`, reload before another drag. On uncertain transport outcome, reread before offering another mutation. Keep the last committed order visible, explain refusals and return focus to the moved group.

**Overrides.** One read ticket spans every page of `/channels/{id}/overrides` or `/categories/{id}/overrides`. Preserve `capabilities`, `overridable_permissions` and the category-specific `overridable_permissions_by_type`. A write confirmation, changed catalog or changed access invalidates an older traversal. Keep editing disabled until a complete, current snapshot is available. A failed read is never an empty editor.

**Conversations.** Wrap the entire `/dm/conversations` traversal in one [DM journal](../../../desktop/src/renderer/stores/chat/dmStore.ts). Respect visibility, participants, unread state, expiration readers and newer activity. Keep server order when `last_message_deferred` is true. A missing preview then means content is available through authorized history. Do not treat the thread as empty, sort by creation time or fetch history for every row. Coalesce a refresh when live updates make the relative order unknown.

## Reaction details

Request `reaction_summary=v1` independently of history pagination on applicable channel and DM history, pins and toggle calls. Preserve `before` and other existing query fields. Keep `emoji`, `count`, `me`, optional `custom_emoji` and per-message `reactions_next_cursor`. Legacy summaries can include `users`. Never require that field for a negotiated summary or use it for a chip tooltip.

| User action | Result |
| --- | --- |
| Click a chip or add through the picker | PUT `/messages/{id}/reactions` with the exact stored emoji. Read `action` and optional `reaction`. At the 20-symbol ceiling, allow existing symbols. If capacity is uncertain, use server feedback. Never block removal. |
| Choose **View reactions** beside the chips or in the context menu | Open a message-anchored popover with counts, own state and “Select an emoji to see who reacted”. Opening and hovering load no people. |
| Select one emoji | GET `/messages/{id}/reactions` with `page=v1`, `view=users` and the exact encoded `emoji`. Render display name with username fallback. On old servers use the authorized legacy data. Selection never toggles. |
| **More emoji** or **Load more** | Use the summary cursor on the same GET without a people filter, up to 20 symbols per page. Page `users` separately using the selected emoji and its own cursor. |
| Switch, dismiss or lose access | Cancel obsolete requests. Guard results by session, message, selection and request generation. Keep people in memory only for the open viewer. Clear immediately on lost access. |

Keep the existing [socket handler](../../../desktop/src/renderer/hooks/messaging/useWebSocketMessages.ts) compatible with full summaries. Shared `reaction_summary.me` belongs to the sender context. Preserve the viewer’s own state unless the actor is the viewer or an authoritative viewer-specific read supersedes it. Use absolute counts where available. Avoid double-counting the local response and its socket echo. If a summary is missing or order is ambiguous, reconcile with a bounded read before another toggle. Invalidate an affected open list and offer refresh. Avoid a request per incoming event.

Use native buttons, visible focus, an accessible name including count, pressed state on chips and distinct selection state inside the popover. Support Enter, Space, Escape, outside dismissal, focus return, assistive announcements, reduced motion and shipped themes using existing tokens. Keep previously loaded authorized people visible on a failed continuation with an inline retry. Respect the reaction GET allowance of 30 requests per minute.

## Mandatory acceptance criteria

- [ ] Complete static fixtures have exactly the authorized identities, including independent cursor endings and ties. Failed or superseded reads cannot purge later-page state, overwrite a newer write or reopen revoked access.
- [ ] One move at 500 groups emits one conditional write. Exercise changed revisions, committed neighbor events, historical overflow, refusal and ambiguous completion.
- [ ] Channel and DM history, pins, quick toggles and live updates work with both summary shapes. No people request precedes selection. Historical overflow, retry and keyboard operation work in both renderers.
- [ ] Record source checks, UI tests, compiled-build evidence and first/full traversal measurements separately. Confirm old and new server pairings on supported builds before compatibility retirement.

No new ban-list, audit or administration screen is proposed. Recheck the consumer inventory before shipping. Server activation, changing group participant limits and release policy remain separate.

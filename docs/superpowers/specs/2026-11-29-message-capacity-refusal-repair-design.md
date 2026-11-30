# Message capacity refusal

Validate the additive capacity correlation fields at WebSocket dispatch. Match one temporary optimistic row by scope and nonce and use its existing failure presentation. Preserve delivered and unrelated rows. Legacy code-only refusals keep the existing diagnostic fallback.

For a matching DM, clear and refresh the current same-nonce conversation preview. Keep unrelated in-flight optimistic previews, list order, and conversation updates made during the refresh.

## Acceptance

Add a regression for the changed message contract, observe it fail, then implement the narrow handler change. Verify the existing related tests, a correlated refusal alongside a successful send where applicable, and the legacy response. Record the exact-head tests and review in the PR. Verify the current refused DM preview is refreshed and that a newer preview, unrelated pending preview, and in-flight unread update survive.

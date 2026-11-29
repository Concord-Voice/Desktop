# Message capacity refusal

Validate the additive capacity correlation fields at WebSocket dispatch. Match one temporary optimistic row by scope and nonce and use its existing failure presentation. Preserve delivered and unrelated rows. Legacy code-only refusals keep the existing diagnostic fallback.

## Acceptance

Add a regression for the changed message contract, observe it fail, then implement the narrow handler change. Verify the existing related tests, a correlated refusal alongside a successful send where applicable, and the legacy response. Record the exact-head tests and review in the PR.

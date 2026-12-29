# Service Identity & Client Compatibility Negotiation — Implementation Plan (Issue #112)

**Spec:** [2026-12-28-112-service-identity-compatibility-design.md](../specs/2026-12-28-112-service-identity-compatibility-design.md)
**Issue:** `Concord-Voice/Self-Hosted#112` (parent `Self-Hosted#59`)

1. Shared pure modules: `selfHostedEndpoint.ts`, `serviceDescriptor.ts`, `serviceCompatibility.ts` + unit tests.
2. Main process: `selfHostedApprovals.ts` (v2), `selfHostedProfile.ts`, `selfHostedProbe.ts` (descriptor + `404`/`405`/`501` legacy fallback), `connectionRegistry.ts` (`ServiceRecord.capabilities.media` + `descriptor`), `updater.ts` (`allowDowngrade = false`).
3. IPC contract v43 (`SPA_MIN_CONTRACT = 19`): `ipcContract.ts`, `channelClassification.ts`, `ipc/connection.ts`, `main.ts`, `preload/preload.ts`.
4. Renderer: `ServerInput.tsx` (optional Port 443, conflict/mismatch/incompatible UX), `clientConfigService.ts` / `clientConfigStore.ts`, `ForceUpdateOverlay.tsx`.
5. Tests, docs (`docs/self-hosted-client.md`, `docs/architecture.md`), typecheck, lint, and Phase 4 independent `security-reviewer`.

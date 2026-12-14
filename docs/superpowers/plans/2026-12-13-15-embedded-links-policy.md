# Embedded Links Policy & Generic Link Previews — Implementation Plan (PR 1 of 2, Issue #15)

**Spec:** `docs/superpowers/specs/2026-12-13-15-embedded-links-policy-design.md`
**PR scope:** PR 1 of 2 (`Part of #15`). PR 2 of 2 (rich media adapters) and uBlock filter lists are out of scope.

## Tasks

1. **Shared pure policy & domain engine**
   - Files: `desktop/src/shared/linkPreview.ts`, `desktop/tests/unit/shared/linkPreview.test.ts`
   - Zero imports (preload-bundleable). Normalization, punycode, IP/public-suffix rejection, 4-state evaluation, trust-domain transitions, coarse boolean derivation.
2. **Main-process HTML parser & guarded direct-device fetcher**
   - Files: `desktop/src/main/linkPreviewHtml.ts`, `desktop/src/main/linkPreviewFetcher.ts`, `desktop/tests/unit/main/linkPreviewHtml.test.ts`, `desktop/tests/unit/main/linkPreviewFetcher.test.ts`
   - Linear-time `<head>` metadata scanner, magic-byte image sniffing, `egressPolicy` public-only IP check, 2-slot DNS semaphore, DNS pinning, manual redirects with per-hop policy re-eval, byte/timeout caps, zero URL logging.
3. **IPC Contract `v40 → v41` & Preload bridge**
   - Files: `desktop/src/main/ipc/linkPreview.ts`, `desktop/src/main/ipcContract.ts`, `desktop/src/main/ipc/channelClassification.ts`, `desktop/src/main/main.ts`, `desktop/src/preload/preload.ts`, `desktop/tests/unit/main/ipc/linkPreview.test.ts`, `desktop/tests/unit/main/ipcContract.test.ts`
   - `app-global-mutate` foreground gating, post-await generation/foreground fences, token buckets, per-connection LRU cache + eviction hooks, optional preload bridge.
4. **Non-lossy Layer 1/2 vs Layer 3 refactor & URL extractor**
   - Files: `desktop/src/renderer/types/chat.ts`, `desktop/src/renderer/utils/messaging/messageSanitizer.ts`, `desktop/src/renderer/stores/chat/chatStore.ts`, `desktop/src/renderer/hooks/messaging/useWebSocketMessages.ts`, `desktop/src/renderer/hooks/messaging/useMessageFetch.ts`, `desktop/src/renderer/utils/messaging/linkUrlExtractor.ts`, plus unit tests.
5. **Renderer `useLinkPreviewStore`, E2EE `preferencesSync` & `resetService`**
   - Files: `desktop/src/renderer/stores/ui/linkPreviewStore.ts`, `desktop/src/renderer/services/system/preferencesSync.ts`, `desktop/src/renderer/services/system/postLoginHydration.ts`, `desktop/src/renderer/services/system/resetService.ts`, `desktop/tests/helpers/store-helpers.ts`, `docs/architecture.md`, plus unit tests.
6. **Settings UI, Chat preview components & Privacy docs**
   - Files: `desktop/src/renderer/components/Settings/EmbeddedLinksPolicyControls.tsx`, `EmbeddedLinksPolicyControls.css`, `ContentSafetyControls.tsx`, `desktop/src/renderer/hooks/messaging/useLinkPreview.ts`, `desktop/src/renderer/components/Chat/LinkPreviewCard.tsx`, `LinkPreviewCard.css`, `LinkPreviewList.tsx`, `Message.tsx`, `docs/privacy-settings.md`, plus component tests.
7. **Validation & independent reviews**
   - `npm run lint`, `npm run typecheck`, `npm run build:main`, `npm run build:preload`, `npx vitest run tests/unit`, `tests/integration/preload-sandbox-contract.test.ts`, Semgrep check on changed files, and independent `security-reviewer`, `code-reviewer`, and `docs-reviewer` passes.

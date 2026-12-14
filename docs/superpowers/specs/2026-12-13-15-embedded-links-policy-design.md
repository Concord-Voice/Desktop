# Embedded Links Policy, Direct-Device Guarded Fetcher & Generic Previews — PR 1 of 2 (Issue #15)

**Issue:** `Concord-Voice/Desktop#15`
**Scope:** PR 1 of 2 — 4-state embedded-links policy, domain exception lists, E2EE preferences sync, main-process guarded direct-device fetcher (IPC `v40 → v41`), non-lossy Layer 1/2 vs Layer 3 refactor + live WS ratchet bugfix, generic link preview cards, per-link "Preview link" + "Trust all links from [domain]", and explicit direct-device privacy disclosure.
**Out of scope:**
- **PR 2 of 2** (separate design session & PR): rich media provider adapters (YouTube, Spotify, Apple Music, TikTok, Instagram, interactive media players).
- **Deferred follow-up issue:** uBlock-style subscribable tracker/domain filter lists.

---

## 1. 4-State Policy & Domain Normalization (`desktop/src/shared/linkPreview.ts`)

- **Modes:**
  - `deny_all` *(default, fail-closed)*: blocks all automatic link previews.
  - `allow_exceptions`: blocks by default; auto-previews domains matching `allowDomains`.
  - `deny_exceptions`: auto-previews by default; blocks domains matching `denyDomains`.
  - `allow_all`: auto-previews all public `https:` links.
- **Zero-import shared module:** `desktop/src/shared/linkPreview.ts` has zero imports so `scripts/build-preload.mjs` can inline it into `dist/preload/preload.js` without violating `tests/integration/preload-sandbox-contract.test.ts`.
- **Domain normalization (`normalizeDomainEntry`):**
  - Trims ASCII whitespace, rejects empty, control chars, or embedded whitespace.
  - Parses `http(s)://` URLs or bare/wildcard hostnames (`*.example.com`, `.example.com`) via `new URL(...)` for WHATWG UTS #46 punycode canonicalization and ASCII lowercasing.
  - Rejects IP literals (IPv4 dotted-quad, IPv6, numeric/hex/octal single-token IPv4), single-label hostnames (`com`, `localhost`), invalid DNS labels, hostnames > 253 chars, and curated multi-label public suffixes (`co.uk`, `com.au`, etc.).
  - Caps lists at `200` unique sorted entries (`LINK_PREVIEW_LIMITS.maxDomainsPerList`).
- **Matching:** Label-boundary subdomain match (`hostname === rule || hostname.endsWith('.' + rule)`).
- **"Trust all links from [domain]":** Strips a single leading `www.` if valid (`deriveTrustDomain`); transitions `deny_all` → `allow_exceptions` + adds domain, `allow_exceptions` → adds domain, `deny_exceptions` → removes matching deny rules, `allow_all` → unchanged.

## 2. E2EE Persistence & `INVARIANT #2765`

- **No server schema migration:** `privacy_settings.allow_embedded_content` remains the sole server-side boolean column (`INVARIANT #2765` in `privacyStore.ts`). Domain lists never touch `/api/v1/users/me/privacy` or any plaintext server endpoint.
- **Cross-device E2EE sync (`preferencesSync.ts`):**
  - Adds optional `linkPreviews?: LinkPreviewPolicy` to `PreferencesBlob` while keeping `v: 1` for mixed-version compatibility.
  - Explicit policy mutations flush immediately (`flushPush()`).
- **Encrypted per-account local backup (`linkPreviewStore.ts`):**
  - Stores only `e2eeService.encryptPreferences(policy)` ciphertext in `localStorage` under `concord:link-preview-policy:${serviceId}:${accountKey}` (via `connection:preferenceScope`). Zero plaintext domain lists on disk.
  - Protects against pre-PR-1 devices overwriting `PreferencesBlob` without `linkPreviews`.
- **Coarse sync & migration:**
  - Coarse `allowEmbeddedContent = mode === 'allow_all' || mode === 'deny_exceptions' || (mode === 'allow_exceptions' && allowDomains.length > 0)` syncs to `privacyStore` only when changed.
  - Existing opted-in users (`allowEmbeddedContent === true` with no `linkPreviews` in remote blob or local backup) initialize to `allow_all`.
- **Reset hygiene (`resetService.ts`):** `gracefulReset()` resets `useLinkPreviewStore` and invokes `linkPreview:clearCache` (`useLinkPreview.ts` revokes held `blob:` URLs on unmount/disable).

## 3. Main-Process Guarded Direct-Device Fetcher & IPC `v40 → v41`

- **Sole egress boundary:** Main process (`desktop/src/main/linkPreviewFetcher.ts`, `desktop/src/main/ipc/linkPreview.ts`) performs all third-party fetches. Renderer CSP (`desktop/index.html`) and self-hosted SOCKS5 egress lock (`connectionSession.ts`) require zero loosening.
- **URL & SSRF invariants:**
  - `https:` ONLY, port `443` only, no userinfo, no IP literals.
  - Reuses `classifyAddress` / `isDialPermitted(d, false)` from `egressPolicy.ts` (public IPs ONLY — blocks all Tier 1 and Tier 2 addresses).
  - Dedicated `MAX_CONCURRENT_DNS_LOOKUPS = 2` semaphore protecting libuv's 4-thread pool.
  - Single-resolution DNS pinning per hop (pinned `lookup` closure passed to `https.request` with real hostname for SNI/`Host` verification); per-hop `https.Agent({ keepAlive: false, maxCachedSessions: 0 })`.
  - Zero `Cookie`, `Authorization`, `Referer`, or `Origin`; fixed neutral `User-Agent`; `Accept-Encoding: identity`.
  - Per-hop manual redirect validation (`maxHtmlRedirects = 5`, `maxThumbnailRedirects = 3`); on `'auto'` triggers, re-evaluates `evaluateLinkPreviewPolicy(next.hostname, policy)` on every hop BEFORE dialing.
- **Content caps & magic bytes:**
  - HTML: 256 KiB streaming cap (early abort on `</head>`), linear-time zero-dep `<head>` parser (`linkPreviewHtml.ts`), `title`/`description`/`siteName`/`imageUrl` caps (`200`/`400`/`100`).
  - Thumbnails: fail-closed domain policy check under `allow_exceptions`/`deny_exceptions` for `'auto'` triggers; 2 MiB hard cap; authoritative PNG/JPEG/WebP/GIF magic-byte sniffing (rejects SVG/HTML); bytes returned over IPC and rendered via renderer `blob:` URLs.
  - Timeouts: 5 s socket inactivity, 10 s total deadline.
  - **Zero PII / URL logging:** Never logs fetched URLs, hostnames, IPs, titles, or descriptions.
- **IPC Contract `v40 → v41` (`SPA_MIN_CONTRACT = 19`):**
  - `linkPreview:fetch` (`app-global-mutate` — foreground primary only) with post-await foreground/generation fences, separate `auto` (cap 6, 2/s) and `on-demand` (cap 4, 1/s) token buckets, global/per-connection inflight caps (4 / 3), single-flight dedup, and per-connection isolated LRU cache (64 entries / 16 MiB per connection, 32 MiB process-wide; evicted on `credential-start`/`credential-end`/`disposed`/`renderer-gone`; foreground exit aborts in-flight `'auto'` fetches; cache hits re-check hop/thumbnail domains against updated policy).
  - `linkPreview:clearCache` (`connection-bound`).

## 4. Non-Lossy Layer 1/2 vs Layer 3 Refactor & UI

- **Layer 1/2 ratchet (`messageSanitizer.ts`, `chatStore.ts`, `useWebSocketMessages.ts`, `useMessageFetch.ts`):**
  - `chatStore` no longer overwrites `embeds_suppressed = true` from local preferences; instead `applyEmbedSuppressionRatchet` preserves server/moderator suppression monotonically.
  - Fixes pre-existing bug in `useWebSocketMessages.ts` where live `message` events dropped `data.embeds_suppressed`.
  - Render-time `evaluateMessageLinkPreview` ensures `embeds_suppressed === true` unconditionally hides auto-embeds, "Preview link", and "Trust [domain]" (and unmounts/revokes open on-demand previews).
- **URL extraction (`linkUrlExtractor.ts`):** Linear-time scanner skipping fenced/inline code and canonical `invite.concordvoice.chat` invite links; `https:` port-443 non-IP URLs only; max 3 per message.
- **UI & privacy disclosure:**
  - Settings (`EmbeddedLinksPolicyControls.tsx` in `ContentSafetyControls.tsx`): 4-tier selector, domain allow/deny list editor, and explicit copy explaining direct-device fetching (vs KLIPY proxy).
  - Chat (`LinkPreviewList.tsx`, `LinkPreviewCard.tsx`, `useLinkPreview.ts`, `Message.tsx`): `IntersectionObserver` gating for `'auto'`, per-link "Preview link" + "Trust all links from [domain]" with direct-device IP disclosure, redirect destination indicator (`finalDomain`), and `blob:` thumbnail lifecycle management.

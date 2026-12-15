# Rich Media Provider Adapters, Direct Media Previews & Tracking-Parameter Stripping — PR 2 of 2 (Issue #15)

**Issue:** `Concord-Voice/Desktop#15`
**Scope:** PR 2 of 2 (closes `#15`) — Zero-iframe rich media provider adapters (YouTube, Spotify, Apple Music, TikTok, Instagram), direct HTTPS image/audio/video previews via magic-byte-verified `blob:` URLs, optional E2EE-synced tracking-parameter stripping (`stripTrackingParams`, default ON), and IPC Contract `v41 → v42` (`SPA_MIN_CONTRACT = 19` unchanged).

---

## 1. Zero-Iframe Architecture & Privacy Invariants

- **Zero third-party iframes / zero third-party JS:** All provider metadata, thumbnails, audio previews, and direct media assets are fetched in the main process (`desktop/src/main/linkPreviewFetcher.ts`) and rendered via local `blob:` URLs. `desktop/index.html` CSP requires zero loosening (`frame-src` is never added) and Self-Hosted SOCKS5 egress isolation (`connectionSession.ts`) remains intact.
- **Secondary-host policy enforcement (`auto` trigger):** On `'auto'` triggers, every secondary API/oEmbed/CDN/audio host (e.g., `i.ytimg.com`, `itunes.apple.com`, `audio-ssl.itunes.apple.com`, `i.scdn.co`, `is1-ssl.mzstatic.com`) is evaluated against `evaluateLinkPreviewPolicy(host, policy)` BEFORE dialing. Unapproved secondary hosts are never contacted silently; adapters fall back cleanly and mark `thumbnailSkippedByPolicy` / `mediaSkippedByPolicy`.
- **Tracking-parameter stripping (`stripTrackingParams`, default `true`):**
  - Stored in `LinkPreviewPolicy`. The [independent encrypted policy sync design](2026-12-14-link-preview-policy-sync-design.md) supersedes the original `PreferencesBlob` storage plan.
  - Strips sharer-identifying query parameters (`si`, `igsh`, `igshid`, `utm_*`, `fbclid`, `gclid`, `_t`, `_r`, `sender_device`, `feature`, `pp`, etc.) via `stripUrlTrackingParams()` before cache lookup and network requests, while preserving functional parameters (`v`, `t`, `list`, `i`, etc.).
  - Configurable in Settings → Privacy & Security → Embedded Links.

## 2. Shared Contract (`IPC_CONTRACT_VERSION`: `41 → 42`)

- `desktop/src/shared/linkPreview.ts` remains 100% import-free for preload bundling.
- Additive fields on `LinkPreviewData`:
  - `kind?: 'link' | 'rich_media' | 'image' | 'audio' | 'video'`
  - `mediaMeta?: { provider?, mediaType?, authorName?, collectionName?, durationSeconds?, aspectRatio? }`
  - `media?: { bytes: Uint8Array; mimeType: LinkPreviewMediaMime; kind: 'image' | 'audio' | 'video' } | null`
- Additive field on `LinkPreviewFetchRequest` & `LinkPreviewPolicy`: `stripTrackingParams?: boolean`.
- Limits: `maxDirectImageBytes = 4 MiB`, `maxDirectAudioBytes = 8 MiB`, `maxDirectVideoBytes = 12 MiB`, `maxOembedJsonBytes = 64 KiB`, `maxAuthorChars = 120`.
- `SPA_MIN_CONTRACT` remains `19` (additive fields only).

## 3. Main-Process Media Sniffing & Provider Adapters

- `desktop/src/main/linkPreviewMedia.ts`: authoritative magic-byte sniffing for PNG/JPEG/WebP/GIF images, MP3/OGG/MP4(M4A)/WAV/WebM audio, and MP4/WebM video (rejects SVG/HTML/unknown payloads).
- `desktop/src/main/linkPreviewProviders.ts`:
  - **YouTube** (`youtube.com`, `youtu.be`, `music.youtube.com`): official `/oembed` JSON (`16:9` / `9:16` Shorts), HTML OG fallback.
  - **Spotify** (`open.spotify.com`): official `/oembed` JSON + HTML `<head>` `og:audio` preview clip when available and policy-permitted.
  - **Apple Music** (`music.apple.com`): iTunes Lookup JSON (track/artist/album/duration, 600×600 artwork, and 30s M4A `previewUrl`), HTML OG fallback.
  - **TikTok** (`tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`): official `/oembed` JSON (`9:16`), HTML OG fallback.
  - **Instagram** (`instagram.com`, `instagr.am`): HTML OG extraction with login-wall boilerplate detection (`Log in • Instagram`) and author/caption cleanup.
- `desktop/src/main/ipc/linkPreview.ts`: includes `media.bytes.byteLength` in per-connection (16 MiB) and global (32 MiB) LRU accounting, enforces `mediaDomains` policy on `'auto'` cache hits, and bypasses cache on `mediaSkippedByPolicy` when policy expands.

## 4. Renderer Hook & Rich Media Card UI

- `desktop/src/renderer/hooks/messaging/useLinkPreview.ts`: strips both `thumbnail` and `media` bytes from React state; manages ref-counted, content-hashed `blob:` URLs for both `thumbnailUrl` and `mediaUrl`.
- `desktop/src/renderer/components/Chat/LinkPreviewCard.tsx`: renders bounded inline `<img>`, native `<audio controls>`, native `<video controls playsInline>`, and structured rich-media provider cards (provider badge, media type pill, aspect-ratio poster, author/collection/duration metadata, inline audio preview when available, and provider CTA), while preserving all PR 1 safety disclosures and Layer 1/2 suppression.

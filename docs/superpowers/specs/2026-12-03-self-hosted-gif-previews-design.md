# GIF previews on approved custom Self-Hosted servers

The packaged Desktop document admits the selected API for fetch and WebSocket requests. With KLIPY configured, preview images and videos are served by the same API proxy, but Chromium checks those direct requests against `img-src` and `media-src`.

Add the canonical API origin from the active session route to the two existing document directives. Keep the configured signaling endpoint in `connect-src` and leave the other bundled directives as shipped. The independently enforced request guard, connection broker, and KLIPY credential injection continue to use the selected service's origin and current authority.

The packaged document must contain one CSP tag and one of each directive it updates. A missing or duplicate target directive prevents the session from serving the document. Unprepared and retired routes still refuse the document. SaaS and development paths keep their existing policy.

The packaged-index regression must cover exact origin and port, per-profile isolation, preservation of bundled sources, and exclusion of the separate signaling origin from image and media sources.

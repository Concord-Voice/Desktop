// The only source of the web client's CSP and cache rules. vite.web.config.ts writes this text to
// dist/web/_headers, and verify-web-build.ts compares the two. The reason for each directive is in
// docs/superpowers/specs/2026-12-23-493-web-build-target-design.md.

const API = 'https://api.concordvoice.chat';
const API_WS = 'wss://api.concordvoice.chat';
const MEDIA = 'https://media.concordvoice.chat';
const MEDIA_WS = 'wss://media.concordvoice.chat';

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'", // Argon2id is WebAssembly
  "style-src 'self' 'unsafe-inline'",
  `connect-src 'self' ${API} ${API_WS} ${MEDIA} ${MEDIA_WS}`,
  `img-src 'self' data: blob: ${API}`,
  `media-src 'self' blob: ${API}`,
  "font-src 'self'",
  "worker-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'", // forms are handled in script; never post credentials natively
  "frame-ancestors 'none'",
].join('; ');

/**
 * The `_headers` file for the hosted web client. Cloudflare joins the values when two matching
 * rules set the same header, so no path may get Cache-Control from two rules.
 */
export function renderHostedHeaders(): string {
  return `# Generated from desktop/scripts/web-headers.ts. Do not edit.
/*
  Content-Security-Policy: ${CSP}
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()
  Referrer-Policy: strict-origin-when-cross-origin
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
/
  Cache-Control: no-cache
/index.html
  Cache-Control: no-cache
/version.json
  Cache-Control: no-store
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
}

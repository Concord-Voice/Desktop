# Authorize the selected server in packaged Desktop

The combined Desktop and web renderer uses a static content security policy. This makes sense for the Hosted browser delivery, but in the packaged application the policy prevents a reviewed Self-Hosted connection from reaching its own configured API and signaling origins.

Use the existing per-service Electron Session and bundled document handler for both new and restored sessions. Produce a session-scoped policy for the packaged Self-Hosted document before Chromium parses it. Scope network connections to the canonical main-owned API and the exact configured media origin, with only the corresponding HTTP(S) and WS(S) schemes. Preserve the other directives, trusted app navigation, session storage, Electron sandbox and Hosted document. Leave file assets unchanged and prevent reused responses from sharing another profile's policy.

Discover media through the bounded, origin-pinned main-process request to the approved API's client-config endpoint. Self-Hosted room placement preserves the advertised media origin and adds a query parameter. A missing or unverified advertisement leaves only the selected API available for sign-in. Keep one policy snapshot for the live session. Refresh discovery when opening the connection or when a foreground call asks to authorize a newly advertised endpoint.

## Acceptance

- A packaged Self-Hosted connection reaches its selected API and media origins over the expected schemes. An unrelated origin stays denied. Two profiles do not share authority.
- Invalid or missing media discovery leaves the selected API usable. Hosted rendering is unchanged.
- After source review and native packaging, verify sign-in with the exact reviewed Desktop build and record a two-participant call and a v6 join receipt on the approved Self-Hosted public acceptance host.

## Enforce the policy at the socket boundary

The first implementation checked media DNS during document generation. Chromium resolves again when it opens a connection, so that check cannot enforce the approved address class. Use the ordinary Electron network stack through a per-service fixed loopback broker. The Electron 45.4.1 spike verified HTTPS, WSS, HTTP and WS routing through a SOCKS5 TCP tunnel, with Chromium's implicit loopback bypass removed and no direct fallback. Chromium retains origin TLS validation and its HTTP/WebSocket behavior.

The main process starts one purpose-limited loopback listener for the service. It accepts only bounded TCP connections to an exact immutable API or media authority for its current grant. Apply the existing address-class rule on each new connection and dial only the checked numeric peer. Bind only to loopback. Bound parsing, timeouts and concurrent tunnels, close pending and active tunnels when the service or its authority is retired, and never authenticate a caller to the remote server. Hosted retains its existing session. Packaged setup completes before any renderer navigation can use a new grant.

A distinct media origin is approved through the native connection flow. Consent is tied to the exact approved API origin, media origin and approved address class. Its record is separate from credentials and API admission. Refusing optional media permission leaves API sign-in available. A foreground call can authorize a newly advertised endpoint and reload the connection so its document receives the new policy. Background reconnects use the installed grant. Check that the authenticated join URL matches the selected media origin before Socket.IO sees the bearer token. Pass the original placement query through to Socket.IO.

# Phone verification in Desktop

[Desktop #390](https://github.com/Concord-Voice/Desktop/issues/390) · [Parent #615](https://github.com/Concord-Voice/Self-Hosted/issues/615) · Design approved · December 14, 2026

A user can add a phone in Security, select a permitted delivery route and prove possession. At sign-in, users can choose a route for their enrolled phone without entering a phone number. Existing installations keep their email flow. The server owns eligibility, consent and attempt budgets.

## Approved scope

1. **Sign-in contract.** Request a separate Self-Hosted change for challenge-specific eligible routes, a masked destination and retry information. Keep #390 open until the contract is verified in password and SSO sign-in. Current public capabilities describe the deployment. A person who consented only to text may be unable to use WhatsApp even when both routes are advertised. Generic wording alone cannot resolve this. The work below defines the client dependency without authorizing a server change.
2. **Recovery.** Include eligible phone recovery in the Desktop release. The current `AccountRecovery.tsx` parser accepts only `totp` and `webauthn`. A hardened account may need phone proof after email verification. Verify the recovery task in #390 before enabling enrollment for affected users. Do not ship an enrollment path that leaves those users without a working recovery flow.

[Implementation plan](../plans/2026-12-14-390-phone-mfa.md) separates these decisions from the existing settings contract. No provider configuration, Hosted pilot, email migration, or server implementation belongs to this Desktop branch.

## Compatibility and authority

Parse optional `auth.phoneMfa` independently inside `ServerCapabilitiesSchema`. Accept an explicit true flag, a nonempty list of supported routes, a consent version, retention period, valid public HTTPS terms and privacy links, and the recovery support indicator. Normalize recognized routes once, drop duplicates and ignore unknown choices. A malformed disclosure or empty usable set disables phone. Preserve unrelated valid capabilities, including OAuth. Retain the existing runtime-server generation and reset handling in `clientConfigService`. Do not persist phone eligibility across servers.

| State | Settings | Password login and SSO |
| --- | --- | --- |
| Loading, stale, missing, invalid or disabled capability | No phone action, status read or delivery request | Suppress phone. Keep other eligible factors and email behavior |
| Valid capability, no phone enrolled | Allow setup once an existing Standard or stronger factor is enabled | No enrollment or number input during login |
| Valid capability, active phone | Show server mask, replacement and withdrawal where allowed | Require eligible `sms` and the challenge-specific information below |
| Missing challenge details, wrong issuer, refresh, upgrade or recovery-only phone | Settings remains independent of login | No phone send. Keep eligible alternatives. If none remain, offer restart or help |
| Explicit recovery challenge | Outside settings | Only the approved recovery path may consume it |

The server permits withdrawal even with delivery disabled. #390 explicitly prohibits phone actions and requests on disabled servers. Omit the entire phone surface there. Explain how to contact the operator for withdrawal in the user guide. Do not infer phone availability from the legacy SMS flag or an email setup response.

## Security settings

Mount a separate `PhoneMfaSetup` alongside the email action in `MFATierSelector` through `SecuritySection`. Keep the email wizard independent. Replace the SMS placeholder on compatible servers. [The combined disable endpoint](https://github.com/Concord-Voice/Self-Hosted/blob/874dc19f69972bc5d9191f4fd9eedb479430f770/services/control-plane/internal/mfa/handlers.go#L3963-L3993) also withdraws the phone. Label this action explicitly and keep phone-only withdrawal separate. Independent email removal while retaining an enrolled phone needs a server change. Keep stronger methods prominent. If prerequisites are missing on a supporting server, explain how to enable a Standard method first.

1. Read authenticated `GET /api/v1/mfa/phone` for this account and issuer. An empty mask with `enabled: false` is a normal first enrollment. A failed read is an unknown state. Offer a status retry without starting a replacement. Use only server-provided masks for enrolled or pending numbers.
2. Collect the number with country code. Offer **WhatsApp** and **Text message (RCS when available)** in that order when supported. Use a named radio group and an explicit Send code button even for a single available route. A selection alone sends nothing.
3. Before send, explain the purpose, operator retention period, withdrawal path and linked Terms and Privacy policy. Use the existing external-link confirmation path. Suggested copy reads “We’ll use this number for verification. You may receive an SMS on the first attempt, even if you choose WhatsApp. Message and data rates may apply.” Require an unchecked, route-specific consent box. Clear consent when the destination, disclosure or route changes. Explain that a separate email code may also be required.
4. Use existing password and current MFA step-up with `mfa_settings.phone_enrollment`. Respect the available credential paths and existing refusal guidance. An SSO login alone cannot satisfy settings step-up. Never use the phone being enrolled as its own proof.
5. After a confirmed send, focus the phone-code input. When `requires_email_code` is true, label a separate email-code input and submit both together. The server sends the email. Desktop must not start a second email flow. Preserve leading zeroes and support the documented 4–10 character enrollment code. Never reuse an old email proof after a resend.
6. On activation, clear operation data, refresh phone and MFA status, and return focus to the originating control. Replacement keeps the previous factor active until successful verification. On withdrawal use `mfa_settings.phone_disable`, a confirmation and the phone-specific endpoint. Preserve email and unrelated factors.

### Authenticated requests

All paths below are relative to `/api/v1/mfa/phone`. Bind calls to the same captured request context. Parse structured fields before updating UI.

| Request | Inputs | Expected result |
| --- | --- | --- |
| POST `/setup` | `phone`, `route`, `consent_version`, `consented: true`, existing step-up fields | 201 with an enrollment operation |
| POST `/retry` | Same `enrollment_id`, chosen `route`, fresh consent and version on a change | 202 with the updated operation. A change consumes the same send budget |
| POST `/verify` | `enrollment_id`, `code` and conditional `email_code` | 200 and `enabled: true`. A recoverable activation failure allows a user-initiated retry of verification on the same live enrollment |
| POST `/disable` | Removal step-up fields | 204, then refresh |

An operation has an opaque `enrollment_id`, `masked_destination`, `route`, absolute `retry_after` and `expires_at` times, and `requires_email_code`. Validate shape, time bounds and expected route. A structured 503 after phone dispatch may contain just the ID and two timestamps alongside an error. Preserve that limited operation in memory, explain that email could not be sent and allow a bounded retry of the same enrollment. Never display its ID. A generic 503 conveys no such authority. The existing `mapMfaStepUpResponse` classifies errors and discards this data, so a phone-specific response parser must handle this case before generic classification.

## Sign-in and SSO

Keep `MFAMethodPicker` as the factor selector and use native radio choices for phone routes. Split the combined email/SMS category at the two sign-in consumers. Preserve stronger defaults, recovery-only exclusions and existing backup eligibility. Email-only challenges retain their existing send behavior. Mixed email and phone challenges require deliberate selection before sending either. Selecting a phone route never invokes `useSignInEmailCode`.

**Dependency on Self-Hosted.** The current [login response](https://github.com/Concord-Voice/Self-Hosted/blob/6f60e53249f5743a465f3c2c5459206a3d012718/services/control-plane/internal/auth/handlers.go#L1843-L1857) lists methods. The [server checks consent per route](https://github.com/Concord-Voice/Self-Hosted/blob/6f60e53249f5743a465f3c2c5459206a3d012718/services/control-plane/internal/mfa/phone_dispatch.go#L192-L209). The [send response](https://github.com/Concord-Voice/Self-Hosted/blob/6f60e53249f5743a465f3c2c5459206a3d012718/services/control-plane/internal/mfa/phone_login.go#L24-L89) acknowledges the request with `202 {sent:true}`. None supplies the mask or consented route set.

The proposed additive contract supplies a server mask and eligible routes on each eligible password or SSO challenge, plus a retry deadline after an accepted send and an indication when no sends remain. Agree wire names and fixtures with Self-Hosted first. Require the intersection of current deployment routes and the eligible challenge routes. No guessing from a previous session, signed-token contents or a pre-login lookup of authenticated settings. A challenge with no valid intersection cannot start phone delivery.

For an eligible selection, show the mask and first-attempt SMS disclosure. Explicitly submit only `mfa_challenge_token` and `route` to `POST /api/v1/auth/mfa/phone/send` at the issuing server. Acknowledgement means the request was accepted. Avoid claims about actual delivery or transport. Submit either route’s code as method `sms` through the existing verification path. Bind password completion to the current login attempt. For SSO preserve the initiating provider, issuer and reserved credential owner through `sso:completeMFA`. Keep refresh credentials in main. Do not enable phone on suspicious refresh or session upgrade.

## Retry, cancellation and accessible feedback

| Event | Behavior |
| --- | --- |
| Send in progress | Lock duplicate sends and route switches. Allow cancel. Preserve one pending request per operation or challenge across rerenders |
| Accepted | Allow verification immediately. Show time to retry. Reveal **Didn’t receive a code?** only when permitted. Never send automatically at zero |
| Retry or switch | Recheck issuer, capability, operation, consent, allowed routes, expiry and budget. Use one deadline across routes and Back navigation. Require explicit send |
| 429 | Apply the server’s `Retry-After` seconds to the affected action. Do not shorten an existing delay. Without valid timing, avoid a retry loop and offer an alternative |
| Wrong code, expired challenge or exhausted budget | Keep a correctable error near its field. End expired or exhausted operations and offer an eligible alternative or restart |
| Conflict, provider outage or uncertain result | Explain that the request could not be confirmed. Never silently switch routes or replay a send. Preserve a still-valid verification option when safe |
| Cancel, logout, account or server change, capability loss, new challenge | Invalidate pending work before clearing its view. Ignore late success, errors, timers, focus changes and completion callbacks |

The current [server limits](https://github.com/Concord-Voice/Self-Hosted/blob/6f60e53249f5743a465f3c2c5459206a3d012718/services/control-plane/internal/mfa/phone_operations.go#L16-L24) are 30 seconds between sends, three sends and five checks per operation. They are useful fixture values. The server may enforce tighter limits. Do not make a timer an authorization decision. Use absolute deadlines, recheck after wake, and keep resend throttling separate from verification.

Reuse the existing request-context and challenge-issuer checks. Capture an operation generation and selection at dispatch and recheck after every asynchronous boundary, including parsing and before completion. Canceling a view cannot recall an accepted message. Clear raw phone input, credentials and codes promptly. Keep transient values out of persistence, logs, telemetry, URLs, screenshots and raw error banners.

Keep controls in the current settings or native dialog subtree. Use visible labels, existing focus and error styles, and textual states. Announce send results and retry availability once, without per-second live updates. Return focus on Back or Cancel. Verify keyboard use, Escape, reduced motion, zoom and both light and dark palettes including System resolution.

## Acceptance evidence

- **A1** Older, missing, disabled and malformed capabilities preserve email with zero phone-specific network calls.
- **A2** A first enrollment and replacement exercise consent, step-up, optional paired proof, partial email failure and mask display. Withdrawal leaves email intact.
- **A3** Password and SSO exercise both eligible routes, including single-route consent, mixed email and phone, masked sign-in and stronger-method defaults. Real server contract evidence is required for closure.
- **A4** Cooldown, deadlines, manual retry, switching, exhausted budgets, expiry, cancellation and stale results are tested with deterministic time and delayed responses.
- **A5** Keyboard and theme captures cover normal settings and login, SSO, errors and retry states. The changelog and user guide describe the behavior actually delivered.
- **A6** Record the recovery decision and verify affected accounts have a usable recovery path before rollout. Attach the Desktop validation and independent review results to the exact implementation revision.

### Design references

The [capability contract](https://github.com/Concord-Voice/Self-Hosted/blob/6f60e53249f5743a465f3c2c5459206a3d012718/docs/api/server-capabilities.md), [settings API](https://github.com/Concord-Voice/Self-Hosted/blob/6f60e53249f5743a465f3c2c5459206a3d012718/docs/api/openapi.yaml#L12238-L12585) and [operator disclosure requirements](https://github.com/Concord-Voice/Self-Hosted/blob/6f60e53249f5743a465f3c2c5459206a3d012718/docs/runbooks/phone-mfa.md) govern this integration. Desktop has no direct provider client.

The UI and UX review favored explicit route controls and one shared retry model. The server contract resolves proof ordering and the partial-email case. Keep the shared elements presentational because enrollment and sign-in have different credentials and completion rules. For implementation, see [React response cleanup](https://react.dev/reference/react/useEffect), [Zod validation](https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/basics.mdx), [Zustand selectors](https://github.com/pmndrs/zustand/blob/main/README.md) and [Vitest timers](https://github.com/vitest-dev/vitest/blob/v5.0.3/docs/api/vi.md). React and Zustand references used current documentation because the exact requested versions were unavailable in Context7.

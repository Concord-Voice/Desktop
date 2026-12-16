# Phone MFA enrollment eligibility in Desktop

[Desktop #416](https://github.com/Concord-Voice/Desktop/issues/416) · [Parent #615](https://github.com/Concord-Voice/Self-Hosted/issues/615) · Proposed December 15, 2026 · [Implementation plan](../plans/2026-12-15-416-phone-mfa-eligibility.md)

## User outcome

In Settings → Security, a person can add or replace a phone only when the server permits it for their account. An enrolled person can still see their masked number and remove it when the server permits withdrawal. An eligible person with no enrolled routes can add their first phone.

The existing Settings screen uses the server-wide phone capability and the enrolled flag. The [merged server contract](https://github.com/Concord-Voice/Self-Hosted/pull/663) adds a separate account decision. Sign-in, SSO and recovery keep using the offers issued with their own challenges. No server change, provider configuration, rollout or new permission store is needed.

## Compatibility

Keep the existing core capability validation, including routes and disclosure. With no valid enabled core capability, omit the phone controls and make no phone status or enrollment request. Preserve the existing Standard-or-stronger prerequisite and its no-read behavior. When those prerequisites hold, read authenticated `GET /mfa/phone` in the current request context.

| Public `auth.phoneMfa.enrollmentPolicyVersion` | Authenticated `enrollment_allowed` | Setup or replacement |
| --- | --- | --- |
| Number 1 | Boolean true | Offer the action for the enrolled state, even if enrolled routes are empty |
| Number 1 | Boolean false | Withhold the action and discard any pending enrollment |
| Number 1 | Absent, invalid or unavailable | Withhold the action. Offer a status retry when a read can help |
| Absent | Absent on an otherwise valid legacy response | Keep the established #390 behavior |
| Absent | Present | Withhold the action until the responses agree |
| Invalid or unsupported revision | Any | Withhold the action. Never fall back to legacy behavior |

Parse both fields explicitly. Preserve the distinction between an omitted property and a present malformed value, including null, strings and numbers in place of booleans. Keep the validated base capability and status usable when only a policy field is invalid. A malformed base status grants no actions. Never substitute a route count, an enrolled flag or an inferred membership for the decision.

## Settings behavior

Use the existing Phone verification section in Last Resort. Preserve the current buttons, disclosure, explicit send, route consent, step-up, manual resend cooldown and combined phone and email proof flow. Display “Loading phone verification…” during a read. For denial, show “Phone setup is unavailable right now.” Keep the valid masked number and authenticated removal when `enabled` and `withdrawal_available` are true. Removal uses its own confirmation and step-up. Keep other factors available.

A recoverable read failure shows “We couldn’t check phone verification status.” and **Retry phone status**. That button only reads status. Never replay a mutation on load, retry or restored eligibility. Use a polite status announcement and the existing error banner without duplicate announcements. If a focused control disappears, focus the phone heading with `tabIndex={-1}`. Avoid moving focus from another setting. Preserve keyboard navigation, existing focus styles, light, dark and both high-contrast themes. No new theme tokens or motion.

## Ownership and requests

- Bind the child wizard and the parent’s `phoneEnrolled` observation to the current account, auth generation, runtime server selection epoch and capability. Include the prerequisite in the reset boundary. Use the existing runtime selection subscription and a stable primitive epoch. A token refresh alone must not reset the flow.
- On the first render after a switch, report unknown enrollment to `MFATierSelector`. A stale false can incorrectly select legacy SMS removal. Guard callbacks, status responses and mutation completions using the captured request context and operation generation, including after step-up and response parsing. Invalidate old work on unmount or cancellation.
- For version 1, refresh authenticated status after step-up before setup or replacement and immediately before an explicit retry or verification submission. Prevent overlapping actions. Recheck ownership, current permission, operation identity, expiry, cooldown and applicable consent after the read. A changed factor state requires a fresh choice. A status read costs one extra round trip per attempted mutation and catches revocation while the wizard is open. No polling. The server remains authoritative across the final race. Handle a refused mutation without automatically repeating it or inferring membership from a generic error.
- Explicit denial, owner change, incompatible capability or expiry clears the pending action and its sensitive inputs. A transient status failure may retain only the same owner’s unexpired operation receipt, original timing limits and owner binding in memory. Clear sensitive drafts and proofs. A successful manual read can return to that operation for an explicit next action. Preserve the partial email receipt and avoid a competing setup. Never show or log credentials, codes, raw numbers, account identifiers, provider references or enrollment IDs.
- Scope the extra reads to enrollment. A denial must never suppress valid withdrawal, make email unavailable, or change issuer-bound login and recovery offers. No real delivery is necessary for validation.

## Acceptance evidence

1. Exercise the compatibility table at both parser and renderer boundaries. Check actual requests, including zero enrollment writes on mount, denial, stale response, read failure and manual status retry.
2. Prove same-server account switches, same-capability server switches, a switch away and back, cancellation during step-up, late responses, revocation before each write, and an expired receipt cannot restore an action. Retain withdrawal and the original retry deadline through permitted transitions.
3. Exercise first enrollment, replacement, removal, combined proof, partial email, cooldown and changed-route consent with stubbed responses. Verify keyboard focus and announcements in the renderer. Record visual and assistive-technology evidence separately.
4. Run repository checks and the required reviews. Target at least 80% new-code coverage, zero new blocker or critical issues and zero new high-confidence hotspots. Record any unverified behavior. Update the Desktop guide, compatibility notes and changelog with the change.

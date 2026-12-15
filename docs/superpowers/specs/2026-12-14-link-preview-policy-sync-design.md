# Keep link-preview policy independent of appearance and layout

Proposed on 2026-12-14 against Desktop `f21696b6b`. This supersedes the persistence and coarse-flag migration rules in the [Embedded Links design](2026-12-13-15-embedded-links-policy-design.md). See the [implementation plan](../plans/2026-12-14-link-preview-policy-sync-desktop.md).

## Why a separate record

Desktop v0.4.3 (`f0d080f7b`) builds a complete version-1 preferences document from settings and layout. Its next save replaces any extra fields. Desktop #397 put `linkPreviews` in that document. Both exception modes can project to the same true privacy flag as Allow All. After a replacement, the old migration could turn that flag into unrestricted consent and even encrypt the inferred value as a backup.

A separate encrypted record survives an older general save once the new record exists. Client-side merging cannot constrain older writers. Local backup alone cannot recover another device's choices. If every copy was already lost, the domain list cannot be reconstructed.

## Shared protocol

The server advertises `features.linkPreviewPolicySync: true` on `GET /api/v1/server/capabilities` only when it supports the complete contract, including password rotation. The authenticated endpoint is `/api/v1/users/me/link-preview-policy`. Identity comes from the session. No request or event carries plaintext policy fields.

| Operation | Contract |
| --- | --- |
| GET | 200 with `{"link_preview_policy":null}` for confirmed absence, or an object under that key containing `encrypted_data`, positive integer `version` and RFC 3339 `updated_at` |
| PUT | Require base64 `encrypted_data` and integer `expected_version`. Zero creates only if absent. A positive value updates only the matching row. First version is 1. Success returns 200 with `{"version":n}`. |
| Import from general preferences | Also supply positive integer `expected_preferences_version` with `expected_version:0`. Check both versions in the same transaction. |
| Conflict | 409 with `code: "version_conflict"` and `current_version` for the policy (0 if absent). Re-read both sources after an import conflict. No unconditional retry. |
| Notification | After an ordinary write commits, send `link_preview_policy_updated` to the owner with only `{"version":n}`. Clients fetch the record. |
| Password change | Add `sync_domains.link_preview_policy` and return `sync_domain_versions.link_preview_policy` for clients sending it. If omitted while a policy row exists, return 409 with `code: "client_update_required"` and a readable update message. |

The new domain alone allows **196,608 base64 characters** (192 KiB), including during rotation. The existing 65,536-character ceiling cannot fit two 200-entry lists of 253-character ASCII names. Compact JSON for the proposed longest mode and both full lists takes 102,534 bytes. The existing 12-byte IV, 16-byte tag and base64 encoding bring that example to 136,752 characters. Pin the bound with actual encrypted fixtures. Leave other domain limits unchanged.

## Policy authority

Use the existing preferences encryption API with a purpose-tagged, versioned document. Only the encrypted payload contains the following data.

```json
{"v":1,"kind":"link_preview_policy","policy":{"mode":"allow_exceptions","allowDomains":["example.org"],"denyDomains":[],"stripTrackingParams":true}}
```

Require the exact supported envelope, a known mode, two arrays of valid canonical domains within the shared limits, and a boolean tracking choice. Reject the entire policy on invalid or truncated lists. Dropping an invalid deny entry can widen access. The legacy reader accepts a missing tracking field as true for pre-#398 records. Never use a partial policy as authority.

| Evidence at login | Effective behavior and writes |
| --- | --- |
| Valid dedicated record | Apply the exact mode, both lists and tracking choice. Ignore all legacy sources, including later general-preference events. |
| Dedicated GET explicitly null, valid legacy restriction in decrypted v1 preferences | Import `deny_all`, `allow_exceptions`, or `deny_exceptions` with a nonempty deny list using both version checks. Activate only after acknowledgement or a verified winning read. |
| Null with no candidate, ambiguous legacy `allow_all`, or unrestricted empty deny list | Use `deny_all` with empty lists and tracking removal on. Require an explicit selection to enable unrestricted previews. Never write an inferred default. |
| Unsupported server confirmed by a valid capabilities response | Use a verified account-scoped encrypted local choice made by this client, otherwise deny. Explain that changes stay on this device. Never write policy to general preferences. |
| Unknown capability, failed request, invalid data or failed decryption | Deny automatic previews, show retry and preserve any source ciphertext. A 404 from an advertised endpoint is a failure. Never bootstrap on error. |

Keep the old encrypted backup scoped by service and account. A stale backup cannot override a dedicated row or silently become authoritative on a new server. When the server confirms absence, offer any valid restricted local recovery candidate for explicit review and restore. Require a new selection for legacy unrestricted values. Keep new local-only choices distinguishable from old backups. An explicit restore uses the same create-only write as a new choice. A failed local save must never be described as durable.

## Ordering and user intent

- Start with Deny All. Capture the old preferences document and version before any general save can discard its policy. Hold general writes until the legacy read is settled and any recoverable policy is migrated or retained in scoped encrypted storage. Keep failed reads retryable and avoid erasing the only legacy copy. Let independent general sync continue when there is no migration dependency. Keep the version-1 settings and layout format.
- Remove policy subscriptions, serialization, and edit-triggered flushes from general sync. A validated general read can provide a migration candidate only. Keep the coarse boolean as a one-way compatibility projection of deliberate choices. It never authorizes previews. Preserve direct-device disclosure, on-demand previews, message suppression and existing fetch rules.
- Fence all reads, encryption, writes, retries and local backup completions by service, account, session generation and edit sequence. Cancel pending work on reset. Serialize saves and coalesce edits to the last complete snapshot. Ignore stale responses and defer newer notification versions while saving. An explicit selection during hydration takes effect for this session. Late reads must preserve it. Never overwrite an unseen existing row to save an edit made before its version was known.
- On a write conflict, retain the draft separately and refetch. For competing imports, accept the winner. For competing explicit edits, block automatic previews until the user reviews the current choice and re-applies or discards the draft. Never merge exception lists or blindly retry against a newer version. A retry after a lost acknowledgement may accept an identical verified record.
- Keep the existing selector and show the effective mode. Display inline status only while checking, pending, local-only, in conflict or recovering. Explain “We couldn’t verify your previous setting. Automatic previews are blocked.” Offer **Try again** for failed reads. Allow an explicit mode choice during loading. Keep domain edits tied to a complete choice. Use existing tokens, keyboard-accessible controls, live status for progress and an alert for failure. No permanent success banner.

## Password changes and release

Refresh capability support before changing the password. For a supporting server, pause policy writes and use its authoritative row in the existing rotation flow. Submit version zero for absence, version plus new ciphertext for a readable record, or version alone for an already unreadable record. Abort on failed reads. Check the returned fourth version when submitted. A missing acknowledgement cannot trigger an unconditional policy repair. Rehydrate under the adopted key and refresh scoped backups. Clear transient work on logout and key loss. A confirmed older server continues using the existing three-domain flow.

Release the server contract first. Confirm support separately on each target service before claiming cross-device persistence. An older client can still save general preferences. Once a dedicated row exists, it must upgrade to change the password. Previously shipped clients cannot be made to enforce the new policy by changing storage alone.

## Acceptance criteria

1. After either restricted mode is saved, an inert v0.4.3 general save and clean login preserve the exact lists, mode and tracking choice without local backup. No automatic preview occurs outside that policy.
2. Missing or invalid evidence, even with the legacy flag true, never grants automatic access or triggers a default write. Explicit new Allow All still round-trips.
3. Competing edits, account switches, retries, migration and password changes meet the ordering rules above. No plaintext domain appears in server payloads, logs or persistent local storage.
4. Verify accessibility and all shipped themes, focused tests, repository checks and independent reviews before publication. Record any unavailable evidence.

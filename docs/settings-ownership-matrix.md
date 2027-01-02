# Settings Field & Persistence Ownership Matrix

Canonical ownership table for **Concord-Voice/Self-Hosted#113** (DoR §14;
status update lands in companion Self-Hosted PR), enforced in code by
[`desktop/src/shared/settingsOwnershipRegistry.ts`](../desktop/src/shared/settingsOwnershipRegistry.ts)
and unit-tested by `desktop/tests/unit/shared/settingsOwnershipRegistry.test.ts`.

## Ownership Scopes

| Scope | Meaning | Persistence / Authority |
| --- | --- | --- |
| `client-global` | Shared across CVNet and all self-hosted connections on this device | Non-privileged fields stored in `<userData>/client-global-preferences.json` (monotonic trusted-client `revision`), broadcast via `preferences:globalUpdated`; privileged controls stay device-local and are never broadcast |
| `service-account` | Scoped independently to one `(serviceId, accountKey)` connection | `<userData>/profiles/<dirKey>/prefs/<accountKey>/service-preferences.json` via `prefsDirFor`, plus owning service API / encrypted sync (composite-owner volume maps stay `device-local`) |
| `authoritative-account` | Identity, credentials, security, subscriptions, or trust grants | Owning service's authorized API or device-local trust store; **never** copyable |

## Modal Summary

| Settings Modal | Modal Scope | Connection Dropdown (≥2 connections) |
| --- | --- | --- |
| **Appearance** | Mixed (`client-global` app theme/layout + `service-account` `accountColorScheme`, `serverFolders`, `serverOrder`) | Shown |
| **Privacy** | Mixed (`client-global` `contentProtection` + `service-account` privacy/presence/link-preview controls) | Shown |
| **Account** | Authoritative service/account data (`Subscription` is **CVNet-only**) | Shown |
| **Security** | Authoritative service/account data (password, MFA, SSO, sessions) | Shown |
| **Connections** | Device-local trust & vault mode (`awaiting_choice` / `restore_sync` / `start_fresh`) | Not shown (manages all connections directly) |
| **Notifications** | Mixed (`client-global` sound/desktop/quiet-hours + `service-account` per-resource mutes) | Shown |
| **Voice & Video** | `client-global` (with `perParticipantVolume`, `previousParticipantVolume`, and `perScreenShareVolume` composite-owner namespaced) | Shared-device notice |
| **Accessibility** | `client-global` (TTS settings) | Shared-device notice |
| **About & Updates** | `client-global`, privileged (update channel, auto-update, developer mode, OS permissions) | Shared-device notice |

## Copy Eligibility Rules

- **Eligible (`copyEligible: true`):** Non-secret, non-entity-ID `service-account` preferences only:
  - `servicePreferences.accountColorScheme`
  - All 14 `privacyStore.settings` fields (with explicit resolution required if `searchableByEmail` or `nsfwAccessEnabled` conflicts with the target server's policy)
  - Rich presence policy tiers/toggles (`masterEnabled`, `serverVoiceTier`, `serverVoiceShowDetails`, `privateCallTier`, `privateCallShowDetails`, `customTextTier`)
  - Link preview policy (`mode`, `stripTrackingParams`, `allowDomains`, `denyDomains`)
- **Never copied:** Passwords, refresh tokens, cookies, live sessions, E2EE keys, recovery/SSO identities, CVNet subscriptions/entitlements, machine IDs, endpoint/private-address approvals, TLS exceptions, connection directory, vault Restore/Start Fresh mode, privileged global controls (`updateChannel`, `autoUpdate`, `developerMode`, `systemPermissions`, `contentProtection`), custom status text/emoji (`richPresenceStore.settings.customText`, `customTextEmoji`), activity history consent (`activityHistory.activityHistoryEnabled`), and entity-ID maps (`serverFolders`, `serverOrder`, `mutedServers`, `mutedChannels`, `mutedDMs`, `excludedUserIds`, `perParticipantVolume`, `previousParticipantVolume`, `perScreenShareVolume`).

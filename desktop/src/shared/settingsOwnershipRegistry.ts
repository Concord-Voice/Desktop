// Pure Settings Field Ownership Registry & Transferable Preferences Schema
// (Self-Hosted#113, DoR §14).
//
// Declares the ownership scope, persistence/hydration authority, copy eligibility,
// and privileged effect for EVERY Settings field across all 9 Settings sections.
// Imports only the pure zero-import `servicePreferencesTypes` module so
// `scripts/build-preload.mjs` can bundle it safely.

import {
  DEFAULT_SERVICE_PREFERENCES_V1,
  type ServicePreferencesValuesV1,
} from './servicePreferencesTypes';

export {
  DEFAULT_SERVICE_PREFERENCES_V1,
  type ServicePreferencesDocumentV1,
  type ServicePreferencesValuesV1,
} from './servicePreferencesTypes';

export type SettingOwnershipScope = 'client-global' | 'service-account' | 'authoritative-account';

export type SettingHydrationAuthority =
  | 'client-global-file'
  | 'service-prefs-file'
  | 'service-encrypted-sync'
  | 'service-api'
  | 'device-local';

export type SettingsSectionId =
  | 'appearance'
  | 'privacy'
  | 'account'
  | 'security'
  | 'connections'
  | 'notifications'
  | 'voice'
  | 'accessibility'
  | 'about';

export type SectionScopeSummary =
  'client-global' | 'mixed' | 'service-account' | 'connections-manager';

export interface SettingOwnershipEntry {
  readonly id: string;
  readonly section: SettingsSectionId;
  readonly subsection: string;
  readonly store: string;
  readonly field: string;
  readonly scope: SettingOwnershipScope;
  readonly copyEligible: boolean;
  readonly hydrationAuthority: SettingHydrationAuthority;
  readonly privilegedEffect: boolean;
  readonly schemaVersion: 1;
  readonly description: string;
}

export const SECTION_SCOPE_SUMMARY: Readonly<Record<SettingsSectionId, SectionScopeSummary>> =
  Object.freeze({
    appearance: 'mixed',
    privacy: 'mixed',
    account: 'service-account',
    security: 'service-account',
    connections: 'connections-manager',
    notifications: 'mixed',
    voice: 'client-global',
    accessibility: 'client-global',
    about: 'client-global',
  });

export const COPY_EXCLUDED_CATEGORIES: readonly string[] = Object.freeze([
  'Passwords, refresh tokens, session cookies, and live sessions',
  'E2EE identity keys, recovery keys, and key backups',
  'Account, email, phone, and SSO identities',
  'Subscriptions, billing records, and entitlement claims (CVNet only)',
  'Machine IDs, endpoint/private-address approvals, and TLS exceptions',
  'Connection directory and per-device Restore / Start Fresh vault mode',
  'Server-specific entity IDs (folders, mutes, exclusions, participant volumes)',
]);

type EntryMeta = Omit<SettingOwnershipEntry, 'id' | 'schemaVersion' | 'field' | 'description'>;

function entry(spec: Omit<SettingOwnershipEntry, 'id' | 'schemaVersion'>): SettingOwnershipEntry {
  return Object.freeze({
    id: `${spec.store}.${spec.field}`,
    ...spec,
    schemaVersion: 1 as const,
  });
}

function scopedFields(
  meta: EntryMeta,
  fields: readonly (readonly [string, string])[]
): SettingOwnershipEntry[] {
  return fields.map(([field, description]) => entry({ ...meta, field, description }));
}

function clientGlobalFields(
  section: SettingsSectionId,
  subsection: string,
  store: string,
  fields: readonly (readonly [string, string])[],
  privilegedEffect = false
): SettingOwnershipEntry[] {
  return scopedFields(
    {
      section,
      subsection,
      store,
      scope: 'client-global',
      copyEligible: false,
      hydrationAuthority: 'client-global-file',
      privilegedEffect,
    },
    fields
  );
}

export const SETTINGS_OWNERSHIP_REGISTRY: readonly SettingOwnershipEntry[] = Object.freeze([
  // ── Appearance (mixed) ─────────────────────────────────────────────────────
  ...clientGlobalFields('appearance', 'theme', 'settingsStore.appearance', [
    ['theme', 'Global light/dark/system theme mode'],
    ['colorScheme', 'Global application color scheme preset'],
    ['customColors', 'Global custom theme palette'],
    ['fontSize', 'Discrete application font size step'],
    ['compactMode', 'Compact message density toggle'],
    ['reduceAnimations', 'Reduce motion/animations preference'],
    ['uiScale', 'Continuous UI zoom/scale factor'],
    ['highContrast', 'High-contrast accessibility theme layer'],
    ['appFont', 'Primary application typeface'],
    ['dyslexicSupport', 'Dyslexia-support font overlay'],
    ['gifPlayback', 'GIF playback animation policy'],
    ['fontMode', 'Single vs per-area font assignment mode'],
    ['fontHeadings', 'Heading typeface in area font mode'],
    ['fontNavigation', 'Navigation typeface in area font mode'],
    ['fontMessages', 'Message typeface in area font mode'],
    ['trayIconStyle', 'OS tray/menu-bar icon style'],
    ['backgroundAtmosphere', 'Decorative grain and accent glow layer'],
  ]),
  ...clientGlobalFields('appearance', 'client-behavior', 'settingsStore.clientBehavior', [
    ['toTray', 'Close/minimize to system tray behavior'],
    ['toToolbar', 'Window toolbar minimize/close action'],
  ]),
  ...clientGlobalFields('appearance', 'layout', 'layoutStore', [
    ['interfaceLocked', 'Lock panel resizing and toggling on this device'],
    ['sidebarProfiles', 'DM and server sidebar pin/width profiles'],
    ['sidebarLayoutsDecoupled', 'Decouple DM and server sidebar layouts'],
    ['serverBarHeight', 'Server bar vertical height'],
    ['folderBarHeight', 'Folder bar vertical height'],
  ]),
  entry({
    section: 'appearance',
    subsection: 'color-scheme',
    store: 'servicePreferences',
    field: 'accountColorScheme',
    scope: 'service-account',
    copyEligible: true,
    hydrationAuthority: 'service-prefs-file',
    privilegedEffect: false,
    description: 'Per-account profile decoration color_scheme (decoupled from global app theme)',
  }),
  ...scopedFields(
    {
      section: 'appearance',
      subsection: 'layout',
      store: 'layoutStore',
      scope: 'service-account',
      copyEligible: false,
      hydrationAuthority: 'service-encrypted-sync',
      privilegedEffect: false,
    },
    [
      ['serverFolders', 'Service-scoped server folder groupings referencing service entity IDs'],
      ['serverOrder', 'Service-scoped server ordering referencing service entity IDs'],
    ]
  ),

  // ── Privacy (mixed) ────────────────────────────────────────────────────────
  entry({
    section: 'privacy',
    subsection: 'privacy-settings',
    store: 'draftSettingsStore',
    field: 'contentProtection',
    scope: 'client-global',
    copyEligible: false,
    hydrationAuthority: 'device-local',
    privilegedEffect: true,
    description: 'OS window screen-capture protection (privileged device-local control)',
  }),
  ...scopedFields(
    {
      section: 'privacy',
      subsection: 'privacy-settings',
      store: 'privacyStore.settings',
      scope: 'service-account',
      copyEligible: true,
      hydrationAuthority: 'service-api',
      privilegedEffect: false,
    },
    [
      ['messagesFriendsOnly', 'Allow DMs from friends'],
      ['messagesServerMembers', 'Allow DMs from mutual server members'],
      ['dmPrivacyLevel', 'Coarse DM privacy level (0–3)'],
      ['dmFriendsOfFriends', 'Allow DMs from friends of friends'],
      ['autoAcceptFriendCodes', 'Automatically accept valid friend codes'],
      ['searchableByUsername', 'Allow username search discovery'],
      ['searchableByEmail', 'Allow email search discovery (requires email policy)'],
      ['searchableByPhone', 'Allow phone search discovery'],
      ['allowEmbeddedContent', 'Allow coarse embedded content previews'],
      ['loadGifsAutomatically', 'Automatically load GIF media'],
      ['sharePersonalizationWithGifProvider', 'Share personalization hints with GIF provider'],
      ['requireAuthBeforePurge', 'Require step-up auth before DM/group purge'],
      ['allowFriendRequestsFrom', 'Who may send friend requests'],
      ['nsfwAccessEnabled', 'Opt-in for NSFW channels/listings (requires age eligibility)'],
    ]
  ),
  ...scopedFields(
    {
      section: 'privacy',
      subsection: 'presence-settings',
      store: 'richPresenceStore.settings',
      scope: 'service-account',
      copyEligible: true,
      hydrationAuthority: 'service-api',
      privilegedEffect: false,
    },
    [
      ['masterEnabled', 'Master rich presence broadcast toggle'],
      ['serverVoiceTier', 'Voice channel presence visibility tier'],
      ['serverVoiceShowDetails', 'Include server/channel details in voice presence'],
      ['privateCallTier', 'Private call presence visibility tier'],
      ['privateCallShowDetails', 'Include details in private call presence'],
      ['customTextTier', 'Custom status text visibility tier'],
    ]
  ),
  ...scopedFields(
    {
      section: 'privacy',
      subsection: 'presence-settings',
      store: 'richPresenceStore.settings',
      scope: 'service-account',
      copyEligible: false,
      hydrationAuthority: 'service-api',
      privilegedEffect: false,
    },
    [
      ['customText', 'Account-authored custom status text (not copied across profiles)'],
      ['customTextEmoji', 'Account-authored custom status emoji (not copied across profiles)'],
    ]
  ),
  entry({
    section: 'privacy',
    subsection: 'presence-settings',
    store: 'presenceOverrideStore',
    field: 'excludedUserIds',
    scope: 'service-account',
    copyEligible: false,
    hydrationAuthority: 'service-encrypted-sync',
    privilegedEffect: false,
    description: 'Per-service user IDs excluded from presence updates',
  }),
  ...scopedFields(
    {
      section: 'privacy',
      subsection: 'privacy-settings',
      store: 'linkPreviewStore.policy',
      scope: 'service-account',
      copyEligible: true,
      hydrationAuthority: 'service-encrypted-sync',
      privilegedEffect: false,
    },
    [
      ['mode', 'Link preview fetching mode'],
      ['stripTrackingParams', 'Strip tracking query parameters from link previews'],
      ['allowDomains', 'Explicit link preview allowlist domains'],
      ['denyDomains', 'Explicit link preview denylist domains'],
    ]
  ),
  entry({
    section: 'privacy',
    subsection: 'presence-history',
    store: 'activityHistory',
    field: 'activityHistoryEnabled',
    scope: 'service-account',
    copyEligible: false,
    hydrationAuthority: 'service-api',
    privilegedEffect: false,
    description: 'Server-owned activity history retention consent',
  }),

  // ── Account (authoritative service/account data) ───────────────────────────
  ...(
    [
      ['profile', 'username', 'Account username on the owning service'],
      ['profile', 'displayName', 'Account display name on the owning service'],
      ['profile', 'bio', 'Account bio on the owning service'],
      ['profile', 'avatarUrl', 'Account avatar URL on the owning service'],
      ['profile', 'headerImageUrl', 'Account header image URL on the owning service'],
      ['profile', 'email', 'Primary email address on the owning service'],
      ['subscription', 'cvnetSubscription', 'CVNet subscription and entitlements (CVNet only)'],
      ['nsfw-content', 'ageVerification', 'Service-specific age assurance status'],
      ['account-erasure', 'accountErasure', 'Destructive account erasure on the owning service'],
    ] as const
  ).map(([subsection, field, description]) =>
    entry({
      section: 'account',
      subsection,
      store: 'accountAuthority',
      field,
      scope: 'authoritative-account',
      copyEligible: false,
      hydrationAuthority: 'service-api',
      privilegedEffect: field === 'accountErasure' || field === 'cvnetSubscription',
      description,
    })
  ),

  // ── Security (authoritative service/account data) ──────────────────────────
  ...(
    [
      ['password', 'password', 'Account password / split-credential rotation'],
      ['mfa', 'mfa', 'Enrolled MFA factors and recovery codes'],
      ['sso-security', 'ssoSecurity', 'Linked SSO identities and sign-in policy'],
      ['active-sessions', 'activeSessions', 'Active device sessions on the owning service'],
      ['past-sessions', 'pastSessions', 'Historical revoked sessions on the owning service'],
      ['active-sessions', 'revocationMode', 'Simple vs secure session revocation policy'],
    ] as const
  ).map(([subsection, field, description]) =>
    entry({
      section: 'security',
      subsection,
      store: 'securityAuthority',
      field,
      scope: 'authoritative-account',
      copyEligible: false,
      hydrationAuthority: 'service-api',
      privilegedEffect: true,
      description,
    })
  ),

  // ── Connections (device-local / authoritative trust state) ─────────────────
  ...scopedFields(
    {
      section: 'connections',
      subsection: 'self-hosted-connections',
      store: 'connectionTrust',
      scope: 'authoritative-account',
      copyEligible: false,
      hydrationAuthority: 'device-local',
      privilegedEffect: true,
    },
    [
      ['connectionVaultDeviceMode', 'Per-(CVNet, account) Restore / Start Fresh mode'],
      ['credentialsAndTokens', 'OS keychain refresh tokens and session secrets'],
      ['e2eeKeys', 'Identity keys, wrapped private keys, and backup keys'],
      ['machineId', 'Per-service device machine identifier'],
      ['endpointApprovals', 'Device-local endpoint and private-address approvals'],
      ['tlsExceptions', 'Device-local TLS trust state'],
      ['connectionDirectory', 'Approved self-hosted connection catalog'],
    ]
  ),

  // ── Notifications (mixed) ──────────────────────────────────────────────────
  ...clientGlobalFields('notifications', 'desktop-notifications', 'notificationStore', [
    ['enabled', 'Master notification sound toggle'],
    ['volume', 'Master notification sound volume'],
    ['messageSound', 'Channel message notification sound toggle'],
    ['messageVolume', 'Channel message notification volume'],
    ['mentionSound', '@mention notification sound toggle'],
    ['mentionVolume', '@mention notification volume'],
    ['dmSound', 'DM notification sound toggle'],
    ['dmVolume', 'DM notification volume'],
    ['friendRequestSound', 'Friend request notification sound toggle'],
    ['friendRequestVolume', 'Friend request notification volume'],
    ['voiceEventSounds', 'Voice event sound toggle'],
    ['voiceEventVolume', 'Voice event sound volume'],
    ['suppressWhenFocused', 'Suppress sounds when focused on active channel'],
    ['desktopNotificationsEnabled', 'Master OS desktop notifications toggle'],
    ['desktopNotifyDMs', 'OS notification toggle for DMs'],
    ['desktopNotifyMentions', 'OS notification toggle for @mentions'],
    ['desktopNotifyAllMessages', 'OS notification toggle for all channel messages'],
    ['notificationContent', 'OS notification detail/privacy level'],
    ['doNotDisturb', 'Pause notifications locally on this device'],
    ['quietHoursEnabled', 'Enable scheduled quiet hours on this device'],
    ['quietHoursStart', 'Quiet hours start time (HH:MM)'],
    ['quietHoursEnd', 'Quiet hours end time (HH:MM)'],
  ]),
  ...scopedFields(
    {
      section: 'notifications',
      subsection: 'desktop-notifications',
      store: 'notificationPrefsStore',
      scope: 'service-account',
      copyEligible: false,
      hydrationAuthority: 'service-api',
      privilegedEffect: false,
    },
    [
      ['mutedServers', 'Per-service server mute map keyed by service entity ID'],
      ['mutedChannels', 'Per-service channel mute map keyed by service entity ID'],
      ['mutedDMs', 'Per-service DM mute map keyed by service entity ID'],
    ]
  ),

  // ── Voice & Video (client/device-wide + composite-owner volumes) ───────────
  ...clientGlobalFields('voice', 'audio-config', 'audioSettingsStore', [
    ['advancedMode', 'Audio advanced mode toggle'],
    ['noiseCancellation', 'Microphone noise suppression'],
    ['echoCancellation', 'Microphone echo cancellation'],
    ['autoGainControl', 'Microphone automatic gain control'],
    ['noiseGateMode', 'Noise gate mode'],
    ['noiseGateLevel', 'Manual/calibrated noise gate threshold'],
    ['musicMode', 'High-fidelity music mode'],
    ['frameSize', 'Opus frame size (ptime)'],
    ['silenceDetection', 'Opus DTX silence detection override'],
    ['stereoOverride', 'Opus stereo encoding override'],
    ['inlineFec', 'Opus in-band FEC toggle'],
    ['fecHeadroom', 'Opus FEC bitrate headroom toggle'],
    ['opusNack', 'Opus NACK packet retransmission'],
    ['adaptivePtime', 'Adaptive frame size based on network'],
    ['audioPriority', 'Audio DSCP network priority'],
    ['inputVolume', 'Master microphone input gain'],
    ['outputVolume', 'Master playback output gain'],
    ['quietBoost', 'Receiver-side quiet boost compressor'],
    ['quietBoostThreshold', 'Quiet boost dBFS threshold'],
    ['networkType', 'Network type hint for voice pipeline'],
    ['packetLossWarningThreshold', 'Packet loss warning threshold'],
  ]),
  ...scopedFields(
    {
      section: 'voice',
      subsection: 'audio-config',
      store: 'audioSettingsStore',
      scope: 'service-account',
      copyEligible: false,
      hydrationAuthority: 'device-local',
      privilegedEffect: false,
    },
    [
      [
        'perParticipantVolume',
        'Composite-owner namespaced per-participant output volume overrides',
      ],
      [
        'previousParticipantVolume',
        'Composite-owner namespaced pre-mute participant volume restore hints',
      ],
      [
        'perScreenShareVolume',
        'Composite-owner namespaced per-sharer screen-share audio volume overrides',
      ],
    ]
  ),
  ...clientGlobalFields('voice', 'video-screen', 'videoSettingsStore', [
    ['videoAdvancedMode', 'Video advanced mode toggle'],
    ['cameraPreset', 'Camera quality preset'],
    ['cameraBitrate', 'Camera bitrate cap'],
    ['preferredVideoCodec', 'Preferred camera video codec'],
    ['cameraPriority', 'Camera DSCP network priority'],
    ['screenResolution', 'Screen share target resolution'],
    ['screenFrameRate', 'Screen share target frame rate'],
    ['screenContentType', 'Screen share content optimization hint'],
    ['screenStreamAudio', 'Default screen share audio capture toggle'],
    ['screenSharePriority', 'Screen share DSCP network priority'],
    ['screenShareBitrate', 'Screen share bitrate cap'],
    ['degradationPreference', 'Congestion degradation preference'],
    ['scalabilityMode', 'SVC scalability mode'],
    ['supportSvc', 'Allow AV1/VP9 layered SVC'],
    ['supportSimulcast', 'Allow H264/VP8 simulcast'],
    ['autoTuneInScreenShares', 'Auto tune-in to voice screen shares'],
    ['hardwareAcceleration', 'Hardware video encoding/decoding preference'],
    ['hdrEncoding', 'Enable HDR video encoding targets'],
    ['prioritizeHdrCodecs', 'Prioritize HDR software targets over SDR hardware'],
  ]),
  ...clientGlobalFields('voice', 'audio-config', 'voiceStore.device', [
    ['audioInputDeviceId', 'Selected microphone hardware device ID'],
    ['audioOutputDeviceId', 'Selected speaker/headset hardware device ID'],
    ['videoDeviceId', 'Selected camera hardware device ID'],
    ['qualityTier', 'Audio quality tier preset'],
  ]),

  // ── Accessibility (client/device-wide) ─────────────────────────────────────
  ...clientGlobalFields('accessibility', 'tts', 'ttsSettingsStore', [
    ['ttsEnabled', 'Enable incoming text-to-speech playback'],
    ['ttsSendEnabled', 'Enable sending TTS messages'],
    ['ttsVoice', 'Selected TTS voice identifier'],
    ['ttsRate', 'TTS speech rate'],
    ['ttsVolume', 'TTS playback volume'],
  ]),

  // ── About / Update / System (client-global, privileged) ────────────────────
  ...clientGlobalFields(
    'about',
    'update-settings',
    'appUpdateAuthority',
    [
      ['updateChannel', 'Official client update channel (never service-controlled)'],
      ['autoUpdate', 'Automatic desktop update download toggle'],
      ['developerMode', 'Local developer mode flag'],
      ['systemPermissions', 'OS-granted microphone/camera/screen permissions'],
    ],
    true
  ),
]);

/**
 * Verifies every supplied store field is classified in SETTINGS_OWNERSHIP_REGISTRY
 * and that no authoritative, client-global, or privileged field is marked copyEligible.
 */
export function assertRegistryCompleteness(
  storeFieldSets: Record<string, readonly string[]>
): void {
  const byStoreField = new Map<string, SettingOwnershipEntry>();
  for (const item of SETTINGS_OWNERSHIP_REGISTRY) {
    const key = `${item.store}.${item.field}`;
    if (byStoreField.has(key)) {
      throw new Error(`Duplicate registry entry for ${key}`);
    }
    if (item.copyEligible && (item.scope !== 'service-account' || item.privilegedEffect)) {
      throw new Error(`Forbidden copyEligible flag on ${key} (scope=${item.scope})`);
    }
    byStoreField.set(key, item);
  }
  for (const [store, fields] of Object.entries(storeFieldSets)) {
    for (const field of fields) {
      if (!byStoreField.has(`${store}.${field}`)) {
        throw new Error(`Unclassified settings field: ${store}.${field}`);
      }
    }
  }
}

// ── Strict schemas for client-global & per-service preference files ──────────

export interface ClientGlobalPreferencesV1 {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly updatedAt: string | null;
  readonly patch: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

const CLIENT_GLOBAL_ALLOWED_STORES = new Map<string, ReadonlySet<string>>();
for (const item of SETTINGS_OWNERSHIP_REGISTRY) {
  if (item.scope !== 'client-global' || item.privilegedEffect) continue;
  let fields = CLIENT_GLOBAL_ALLOWED_STORES.get(item.store);
  if (!fields) {
    fields = new Set<string>();
    CLIENT_GLOBAL_ALLOWED_STORES.set(item.store, fields);
  }
  (fields as Set<string>).add(item.field);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const MAX_GLOBAL_STRING_LENGTH = 2048;
const MAX_GLOBAL_ARRAY_LENGTH = 256;
const MAX_GLOBAL_OBJECT_KEYS = 64;
const MAX_GLOBAL_DEPTH = 4;

function isSafeGlobalFieldValue(value: unknown, depth = 0): boolean {
  if (depth > MAX_GLOBAL_DEPTH) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= MAX_GLOBAL_STRING_LENGTH;
  if (Array.isArray(value)) {
    if (value.length > MAX_GLOBAL_ARRAY_LENGTH) return false;
    return value.every((item) => isSafeGlobalFieldValue(item, depth + 1));
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length > MAX_GLOBAL_OBJECT_KEYS) return false;
    return keys.every((k) => isSafeGlobalFieldValue(value[k], depth + 1));
  }
  return false;
}

/**
 * Accepts only non-privileged `client-global` store/field entries with safe
 * bounded JSON values. Rejects unknown keys, service-account fields,
 * authoritative fields, and privileged keys (update channel, capture policy,
 * vault mode, etc.).
 */
export function validateClientGlobalPatch(
  raw: unknown
): Record<string, Record<string, unknown>> | null {
  if (!isPlainRecord(raw)) return null;
  const out: Record<string, Record<string, unknown>> = {};
  for (const [storeName, storeVal] of Object.entries(raw)) {
    const allowedFields = CLIENT_GLOBAL_ALLOWED_STORES.get(storeName);
    if (!allowedFields || !isPlainRecord(storeVal)) return null;
    const storeOut: Record<string, unknown> = {};
    for (const [field, val] of Object.entries(storeVal)) {
      if (!allowedFields.has(field)) return null;
      if (!isSafeGlobalFieldValue(val)) return null;
      storeOut[field] = val;
    }
    if (Object.keys(storeOut).length > 0) {
      out[storeName] = storeOut;
    }
  }
  return out;
}

const FRIEND_REQUEST_MODES = new Set(['everyone', 'mutual_servers', 'nobody']);
const LINK_PREVIEW_MODES = new Set([
  'deny_all',
  'allow_exceptions',
  'deny_exceptions',
  'allow_all',
]);
const PRIVACY_ALLOWED_KEYS = new Set(Object.keys(DEFAULT_SERVICE_PREFERENCES_V1.privacy));
const PRESENCE_ALLOWED_KEYS = new Set(Object.keys(DEFAULT_SERVICE_PREFERENCES_V1.presence));
const LINK_PREVIEW_ALLOWED_KEYS = new Set(Object.keys(DEFAULT_SERVICE_PREFERENCES_V1.linkPreview));
const TOP_LEVEL_SERVICE_KEYS = new Set([
  'accountColorScheme',
  'privacy',
  'presence',
  'linkPreview',
]);

function isBool(v: unknown): v is boolean {
  return typeof v === 'boolean';
}

const DOMAIN_ENTRY_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;

function isDomainArray(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length <= 200 &&
    v.every(
      (item) =>
        typeof item === 'string' &&
        item.length > 0 &&
        item.length <= 253 &&
        !item.includes('..') &&
        DOMAIN_ENTRY_PATTERN.test(item)
    )
  );
}

function validatePrivacyPatch(raw: unknown): Partial<ServicePreferencesValuesV1['privacy']> | null {
  if (!isPlainRecord(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!PRIVACY_ALLOWED_KEYS.has(k)) return null;
    if (k === 'dmPrivacyLevel') {
      if (v !== 0 && v !== 1 && v !== 2 && v !== 3) return null;
    } else if (k === 'allowFriendRequestsFrom') {
      if (typeof v !== 'string' || !FRIEND_REQUEST_MODES.has(v)) return null;
    } else if (!isBool(v)) {
      return null;
    }
    out[k] = v;
  }
  return out as Partial<ServicePreferencesValuesV1['privacy']>;
}

function validatePresencePatch(
  raw: unknown
): Partial<ServicePreferencesValuesV1['presence']> | null {
  if (!isPlainRecord(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!PRESENCE_ALLOWED_KEYS.has(k)) return null;
    if (k === 'serverVoiceTier' || k === 'privateCallTier' || k === 'customTextTier') {
      if (v !== 0 && v !== 1 && v !== 2) return null;
    } else if (!isBool(v)) {
      return null;
    }
    out[k] = v;
  }
  return out as Partial<ServicePreferencesValuesV1['presence']>;
}

function validateLinkPreviewPatch(
  raw: unknown
): Partial<ServicePreferencesValuesV1['linkPreview']> | null {
  if (!isPlainRecord(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!LINK_PREVIEW_ALLOWED_KEYS.has(k)) return null;
    if (k === 'mode') {
      if (typeof v !== 'string' || !LINK_PREVIEW_MODES.has(v)) return null;
    } else if (k === 'stripTrackingParams') {
      if (!isBool(v)) return null;
    } else if (!isDomainArray(v)) {
      return null;
    }
    out[k] = v;
  }
  return out as Partial<ServicePreferencesValuesV1['linkPreview']>;
}

export function mergeServicePreferences(
  base: ServicePreferencesValuesV1,
  rawPatch: unknown
): ServicePreferencesValuesV1 | null {
  if (!isPlainRecord(rawPatch)) return null;
  if (!Object.keys(rawPatch).every((k) => TOP_LEVEL_SERVICE_KEYS.has(k))) return null;

  let accountColorScheme = base.accountColorScheme;
  if ('accountColorScheme' in rawPatch) {
    const val = rawPatch.accountColorScheme;
    if (val !== null && (typeof val !== 'string' || val.length > 200)) return null;
    accountColorScheme = val;
  }

  let privacy = base.privacy;
  if ('privacy' in rawPatch) {
    const p = validatePrivacyPatch(rawPatch.privacy);
    if (!p) return null;
    privacy = { ...base.privacy, ...p };
  }

  let presence = base.presence;
  if ('presence' in rawPatch) {
    const p = validatePresencePatch(rawPatch.presence);
    if (!p) return null;
    presence = { ...base.presence, ...p };
  }

  let linkPreview = base.linkPreview;
  if ('linkPreview' in rawPatch) {
    const lp = validateLinkPreviewPatch(rawPatch.linkPreview);
    if (!lp) return null;
    linkPreview = { ...base.linkPreview, ...lp };
  }

  return { accountColorScheme, privacy, presence, linkPreview };
}

// ── Explicit one-time read-only copy preview & resolution ────────────────────

export interface TargetPolicyConstraints {
  readonly emailPolicy?: 'required' | 'optional' | 'disabled';
  readonly agePolicy?: 'enabled' | 'disabled';
}

export type CopyResolution = 'use-default' | 'skip';

export interface CopyIncompatibility {
  readonly fieldPath: string;
  readonly reason: string;
  readonly sourceValue: unknown;
  readonly targetDefault: unknown;
}

export interface ServicePreferenceCopyPreview {
  readonly direction: string;
  readonly sourceSchemaVersion: number;
  readonly compatiblePatch: Record<string, unknown>;
  readonly incompatibleFields: readonly CopyIncompatibility[];
  readonly excludedCategories: readonly string[];
}

export function computePreferenceCopyPreview(
  source: ServicePreferencesValuesV1,
  targetConstraints: TargetPolicyConstraints,
  sourceLabel: string,
  targetLabel: string
): ServicePreferenceCopyPreview {
  const privacy: Record<string, unknown> = { ...source.privacy };
  const incompatibleFields: CopyIncompatibility[] = [];

  if (targetConstraints.emailPolicy === 'disabled' && source.privacy.searchableByEmail) {
    delete privacy.searchableByEmail;
    incompatibleFields.push({
      fieldPath: 'privacy.searchableByEmail',
      reason: 'Target server disables email addresses.',
      sourceValue: true,
      targetDefault: DEFAULT_SERVICE_PREFERENCES_V1.privacy.searchableByEmail,
    });
  }

  if (targetConstraints.agePolicy === 'disabled' && source.privacy.nsfwAccessEnabled) {
    delete privacy.nsfwAccessEnabled;
    incompatibleFields.push({
      fieldPath: 'privacy.nsfwAccessEnabled',
      reason: 'Target server disables age policy; NSFW opt-in cannot be copied automatically.',
      sourceValue: true,
      targetDefault: DEFAULT_SERVICE_PREFERENCES_V1.privacy.nsfwAccessEnabled,
    });
  }

  return {
    direction: `${sourceLabel} → ${targetLabel}`,
    sourceSchemaVersion: 1,
    compatiblePatch: {
      accountColorScheme: source.accountColorScheme,
      privacy,
      presence: { ...source.presence },
      linkPreview: {
        mode: source.linkPreview.mode,
        stripTrackingParams: source.linkPreview.stripTrackingParams,
        allowDomains: [...source.linkPreview.allowDomains],
        denyDomains: [...source.linkPreview.denyDomains],
      },
    },
    incompatibleFields,
    excludedCategories: COPY_EXCLUDED_CATEGORIES,
  };
}

/**
 * Applies a copy preview onto `currentTarget`, refusing unless EVERY incompatible
 * field has an explicit `'use-default' | 'skip'` user resolution (no silent coercion).
 */
export function applyCopyResolutions(
  currentTarget: ServicePreferencesValuesV1,
  preview: ServicePreferenceCopyPreview,
  resolutions: Readonly<Record<string, CopyResolution>>
):
  | { readonly ok: true; readonly value: ServicePreferencesValuesV1 }
  | { readonly ok: false; readonly reason: string } {
  for (const item of preview.incompatibleFields) {
    const choice = resolutions[item.fieldPath];
    if (choice !== 'use-default' && choice !== 'skip') {
      return { ok: false, reason: `Missing explicit resolution for ${item.fieldPath}` };
    }
  }

  const merged = mergeServicePreferences(currentTarget, preview.compatiblePatch);
  if (!merged) {
    return { ok: false, reason: 'Invalid transferable preferences snapshot' };
  }

  const privacy = { ...merged.privacy };
  for (const item of preview.incompatibleFields) {
    const choice = resolutions[item.fieldPath];
    if (choice === 'use-default') {
      if (item.fieldPath === 'privacy.searchableByEmail') {
        privacy.searchableByEmail = DEFAULT_SERVICE_PREFERENCES_V1.privacy.searchableByEmail;
      } else if (item.fieldPath === 'privacy.nsfwAccessEnabled') {
        privacy.nsfwAccessEnabled = DEFAULT_SERVICE_PREFERENCES_V1.privacy.nsfwAccessEnabled;
      }
    }
  }

  return { ok: true, value: { ...merged, privacy } };
}

// Pure, zero-import schema types and default values for per-(serviceId, accountKey)
// preferences (Self-Hosted#113).
//
// Kept separate from `settingsOwnershipRegistry.ts` so `servicePreferencesStore.ts`
// (statically imported by `resetService.ts`) never pulls the full Settings ownership
// metadata registry into the initial web bundle.

export type PresenceTier = 0 | 1 | 2;

export interface ServicePreferencesValuesV1 {
  readonly accountColorScheme: string | null;
  readonly privacy: {
    readonly messagesFriendsOnly: boolean;
    readonly messagesServerMembers: boolean;
    readonly dmPrivacyLevel: 0 | 1 | 2 | 3;
    readonly dmFriendsOfFriends: boolean;
    readonly autoAcceptFriendCodes: boolean;
    readonly searchableByUsername: boolean;
    readonly searchableByEmail: boolean;
    readonly searchableByPhone: boolean;
    readonly allowEmbeddedContent: boolean;
    readonly loadGifsAutomatically: boolean;
    readonly sharePersonalizationWithGifProvider: boolean;
    readonly requireAuthBeforePurge: boolean;
    readonly allowFriendRequestsFrom: 'everyone' | 'mutual_servers' | 'nobody';
    readonly nsfwAccessEnabled: boolean;
  };
  readonly presence: {
    readonly masterEnabled: boolean;
    readonly serverVoiceTier: PresenceTier;
    readonly serverVoiceShowDetails: boolean;
    readonly privateCallTier: PresenceTier;
    readonly privateCallShowDetails: boolean;
    readonly customTextTier: PresenceTier;
  };
  readonly linkPreview: {
    readonly mode: 'deny_all' | 'allow_exceptions' | 'deny_exceptions' | 'allow_all';
    readonly stripTrackingParams: boolean;
    readonly allowDomains: readonly string[];
    readonly denyDomains: readonly string[];
  };
}

export interface ServicePreferencesDocumentV1 {
  readonly schemaVersion: 1;
  readonly serviceId: string;
  readonly accountKey: string;
  readonly revision: number;
  readonly updatedAt: string | null;
  readonly preferences: ServicePreferencesValuesV1;
}

export const DEFAULT_SERVICE_PREFERENCES_V1: ServicePreferencesValuesV1 = Object.freeze({
  accountColorScheme: null,
  privacy: Object.freeze({
    messagesFriendsOnly: true,
    messagesServerMembers: true,
    dmPrivacyLevel: 2 as const,
    dmFriendsOfFriends: true,
    autoAcceptFriendCodes: false,
    searchableByUsername: true,
    searchableByEmail: false,
    searchableByPhone: false,
    allowEmbeddedContent: false,
    loadGifsAutomatically: false,
    sharePersonalizationWithGifProvider: false,
    requireAuthBeforePurge: true,
    allowFriendRequestsFrom: 'mutual_servers' as const,
    nsfwAccessEnabled: false,
  }),
  presence: Object.freeze({
    masterEnabled: true,
    serverVoiceTier: 1 as const,
    serverVoiceShowDetails: false,
    privateCallTier: 1 as const,
    privateCallShowDetails: false,
    customTextTier: 1 as const,
  }),
  linkPreview: Object.freeze({
    mode: 'deny_all' as const,
    stripTrackingParams: true,
    allowDomains: Object.freeze([]),
    denyDomains: Object.freeze([]),
  }),
});

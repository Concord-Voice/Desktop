import { z } from 'zod';
import { createStore } from '../../utils/runtime/createStore';
import {
  AgePolicySchema,
  defaultLocalRecoveryModes,
  EmailPolicySchema,
  LocalRecoveryModeSchema,
  type AgePolicy,
  type EmailPolicy,
  type LocalRecoveryMode,
  type ServiceDescriptorSnapshot,
} from '../../../shared/serviceDescriptor';

export type { AgePolicy, EmailPolicy, LocalRecoveryMode };

// Mirrors the backend ClientConfigResponse from services/control-plane/internal/clientconfig/handlers.go

interface FeatureFlags {
  // Server-side flag: true when the control-plane has a KLIPY app key configured
  // and the GIF proxy routes are mounted. The key itself is NEVER sent to the
  // client — all KLIPY traffic goes through /api/v1/klipy/* on the control-plane.
  gifsEnabled?: boolean;
}

// Backend uses omitempty on host/realm (may send `turn: {}`), but the
// clientConfigService always defaults missing fields to '' before calling
// setConfig, so these are guaranteed strings in the store.
interface TURNConfig {
  host: string;
  realm: string;
}

const disclosureUrl = z.string().refine((raw) => {
  if (!/^https:\/\/[^/\s]/i.test(raw) || /[\s\\#]/.test(raw) || !URL.canParse(raw)) return false;
  const url = new URL(raw);
  const host = url.hostname.replace(/\.$/, '');
  return (
    !url.username &&
    !url.password &&
    host.includes('.') &&
    !host.endsWith('.localhost') &&
    !host.endsWith('.local') &&
    !/^[\d.]+$/.test(host)
  );
});

const phoneRoutes = ['whatsapp', 'text'] as const;
export type PhoneRoute = (typeof phoneRoutes)[number];

// A policy revision is additive to the deployment-wide capability. Preserve an
// omitted field for compatible servers, while treating every present value
// outside the only understood revision as invalid. Keeping this parsing local
// prevents malformed policy metadata from suppressing unrelated capabilities.
const enrollmentPolicyVersion = z
  .unknown()
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined;
    return value === 1 ? 1 : null;
  });

const phoneMfaSchema = z.object({
  enabled: z.literal(true),
  routes: z
    .array(z.string())
    .transform((routes) => phoneRoutes.filter((route) => routes.includes(route)))
    .refine((routes) => routes.length > 0),
  consentVersion: z
    .string()
    .min(1)
    .refine((value) => value.trim() === value),
  consentRetentionDays: z.number().int().min(1).max(3650),
  termsUrl: disclosureUrl,
  privacyUrl: disclosureUrl,
  mobilePolicyUrl: disclosureUrl.optional(),
  recoverySupported: z.boolean(),
  enrollmentPolicyVersion,
});

export type PhoneMfaCapability = z.infer<typeof phoneMfaSchema>;

/**
 * The parser IS the type. Not a hand-written interface alongside a zod schema:
 * that pair silently diverged and made this feature unreachable in production.
 * `chunkedAttachmentUpload` was declared here and omitted from the schema, and
 * because zod strips unknown keys, the parsed value was ALWAYS undefined --
 * so the capability read `confirmed-unsupported` no matter what the server
 * said, and every upload took the legacy path this PR exists to replace.
 * tsc could not see it (the interface promised the field) and no test caught it
 * (the tests set the store directly, never going through the parser).
 *
 * Adding a field here now adds it to both at once. Declared in the store rather
 * than in clientConfigService because the service already imports the store,
 * and the reverse edge would be a cycle.
 */
export const ServerCapabilitiesSchema = z.object({
  auth: z.object({
    oauthProviders: z.array(z.string()),
    // A bad optional disclosure must disable only phone, preserving email and OAuth.
    phoneMfa: phoneMfaSchema.optional().catch(undefined),
    emailVerificationRequired: z.boolean().optional(),
    serviceInviteRequired: z.boolean().optional(),
    emailPolicy: EmailPolicySchema.optional().catch(undefined),
    agePolicy: AgePolicySchema.optional().catch(undefined),
    localRecoveryModes: z
      .array(z.string().max(32))
      .max(8)
      .transform((modes) =>
        modes.filter((m): m is LocalRecoveryMode => LocalRecoveryModeSchema.safeParse(m).success)
      )
      .optional()
      .catch(undefined),
    mfaRequiredAtSignup: z.boolean().optional(),
    passkeysSupported: z.boolean().optional(),
    termsUrl: disclosureUrl.optional(),
    privacyPolicyUrl: disclosureUrl.optional(),
  }),
  features: z.object({
    activityHistorySupported: z.boolean().optional(),
    /** Whether this control plane exposes the chunked attachment upload
     *  session (#2157 PR 2). Absent on any server predating it, and absence
     *  must read as false — the client then keeps the legacy single-shot path
     *  and its renderer-memory ceiling. */
    chunkedAttachmentUpload: z.boolean().optional(),
    /** Versions whose init-session geometry this control plane understands.
     *  Missing on older servers; callers must select v2 in that case. */
    attachmentEnvelopeVersions: z.array(z.union([z.literal(2), z.literal(3)])).optional(),
    /** Whether this control plane gates dangerous actions on MFA for a server
     *  that enforces it (#3454). The server always sends it; absent means a
     *  server that predates it, and zod STRIPS a key it does not declare, so
     *  this line is what makes the capability readable at all (#3456 X16). */
    mfaEnforcedDangerousActions: z.boolean().optional(),
    /** Whether purges keep pinned messages by default and honour
     *  `include_pinned` (#3458). Absent on older servers, which delete pins;
     *  the purge dialogs then hide the option and say nothing about pins. */
    purgeKeepsPinned: z.boolean().optional(),
    /** Whether message-expiration policies carry `include_pinned` (#3459). The
     *  server always sends it; absent means a server that predates it, which
     *  400s the field under its closed request schema and mutates nothing. A UX
     *  gate for the "Include pinned messages" option, not a safety gate. */
    expirationPinnedPolicySupported: z.boolean().optional(),
    /** Whether this control plane supports Mach 2+ server tags and opt-in
     *  user-worn badges (#2477). Absent on older self-hosted servers. */
    serverTagsSupported: z.boolean().optional(),
    /** Whether this control plane supports Mach 2+ custom vanity invite links.
     *  Absent on older self-hosted servers. */
    vanityInvitesSupported: z.boolean().optional(),
    /** Whether this control plane serves the Airspace public server directory.
     *  Absent on older self-hosted servers, which have no directory routes. */
    airspaceSupported: z.boolean().optional(),
    /** Whether this control plane supports Concord Voice Network content
     *  reporting (#605). Absent or false on standalone self-hosted servers;
     *  callers must fail closed. */
    contentReportingSupported: z.boolean().optional(),
    /** Versioned member-management supplement and pruning contract. Unsupported
     *  versions still parse so they cannot discard unrelated capabilities. */
    memberManagement: z.number().int().nonnegative().optional(),
    /** Whether this server implements the complete independent encrypted
     *  link-preview policy contract, including password rotation. */
    linkPreviewPolicySync: z.boolean().optional(),
    /** Whether this CVNet deployment supports the opt-in encrypted connection
     *  descriptor vault and atomic password rotation (Desktop#91). */
    connectionVaultSync: z.boolean().optional(),
    /** Most participants one group DM may hold, the creator included. Absent on
     *  older servers, which hold 10: read it through `selectMaxGroupDMMembers`. */
    maxGroupDMMembers: z.number().int().positive().optional().catch(undefined),
    /** Versioned collection envelopes and cursor traversal. Only an explicit
     *  true opts the renderer into `page=v1`; absent or false keeps the legacy
     *  one-shot reads for older control planes. */
    collectionPagesV1: z.boolean().optional(),
  }),
  /** User-visible settings a self-hosted operator changed from their defaults.
   *  Absent when there are none. An entry this build cannot read becomes null, so
   *  a newer server's setting never hides one it does know. The server enforces
   *  every setting, so this only drives limits and copy. */
  customizedSettings: z
    .array(
      z
        .object({
          setting: z.string(),
          value: z.number().int().positive(),
          default: z.number().int().positive(),
        })
        .nullable()
        .catch(null)
    )
    .optional()
    .catch(undefined),
});

export type ServerCapabilities = z.infer<typeof ServerCapabilitiesSchema>;

/** Whether the chunked upload session is available, as THREE states.
 *
 *  Reading `serverCapabilities?.features?.chunkedAttachmentUpload === true`
 *  collapsed three distinct facts into one `false`: the server said no, the
 *  server predates the field, and WE COULD NOT ASK. A transient blip on
 *  /server/capabilities nulls the whole object, and the consequences cascaded
 *  silently -- the premium 256 MiB limit clamped to 128 MiB, the upload reverted
 *  to the whole-file legacy path this feature exists to replace, and a queued
 *  200 MiB file was refused with "exceeds the 128 MB limit": a number that is
 *  not the user's limit, blamed on nothing, for a reason unrelated to limits.
 *
 *  Failing closed on `error` is right and unchanged. What was wrong is that the
 *  failure was unobservable and the copy misattributed it. Mirrors
 *  ActivityHistoryCapabilityState below, which got this right first. */
export type ChunkedUploadCapabilityState =
  | { status: 'loading' }
  | { status: 'supported' }
  | { status: 'confirmed-unsupported' }
  | { status: 'error' };

export type ActivityHistoryCapabilityState =
  | { status: 'loading' }
  | { status: 'supported' }
  | { status: 'confirmed-unsupported' }
  | { status: 'error'; lastConfirmedSupported: boolean };

/** Whether dangerous actions are gated on MFA, as the same FOUR states
 *  (#3456 X16). Only `confirmed-unsupported` is a fact about the server: a
 *  payload that parsed and does not carry the key. `loading` and `error` say we
 *  have not been told, so a caller must not claim the server is too old on
 *  either; the server stays the authority on every request. */
export type MfaEnforcementCapabilityState =
  | { status: 'loading' }
  | { status: 'supported' }
  | { status: 'confirmed-unsupported' }
  | { status: 'error' };

/** The capability a parsed capabilities payload states. A failed fetch is
 *  `error`, set by `clientConfigService.setCapabilityError`, never this. */
export function mfaEnforcementCapabilityOf(
  capabilities: ServerCapabilities
): MfaEnforcementCapabilityState {
  return capabilities.features.mfaEnforcedDangerousActions === true
    ? { status: 'supported' }
    : { status: 'confirmed-unsupported' };
}

/** Group DM limit of a server that does not state one. */
const LEGACY_MAX_GROUP_DM_MEMBERS = 10;

/** Returns true only when the connected server explicitly advertises
 *  Concord Voice Network content reporting support. Fails closed on null,
 *  absent, or false. */
export function isContentReportingSupported(capabilities: ServerCapabilities | null): boolean {
  return capabilities?.features.contentReportingSupported === true;
}

/** Most participants a group DM may hold on this server, the creator included. */
export const selectMaxGroupDMMembers = (state: { maxGroupDMMembers?: number }): number =>
  state.maxGroupDMMembers ?? LEGACY_MAX_GROUP_DM_MEMBERS;

interface ClientConfig {
  minVersion: string;
  featureFlags: FeatureFlags;
  mediaPlaneUrl: string;
  turn: TURNConfig;
  spaUrl: string;
  spaIpcContract: number;
}

interface ClientConfigState extends ClientConfig {
  serverCapabilities: ServerCapabilities | null;
  serviceDescriptor: ServiceDescriptorSnapshot | null;
  descriptorMinDesktopVersion: string;
  descriptorFetchedAt: number | null;
  minIpcContract: number;
  minSpaVersion: string;
  protocolIncompatible: boolean;
  /** From the last payload that parsed. A failed poll nulls `serverCapabilities`
   *  but the operator's limit still holds, so only a server switch clears this. */
  customizedSettings: ServerCapabilities['customizedSettings'];
  /** Kept through a failed poll like `customizedSettings`. Read it through
   *  `selectMaxGroupDMMembers`. */
  maxGroupDMMembers: number | undefined;
  activityHistoryCapability: ActivityHistoryCapabilityState;
  chunkedUploadCapability: ChunkedUploadCapabilityState;
  /** Set by the capabilities fetch on both paths, like the two above. */
  mfaEnforcementCapability: MfaEnforcementCapabilityState;
  lastFetchedAt: number | null;
  configRequestRevision: number;
  acceptedConfigRevision: number;
  beginConfigRequest: () => number;
  setConfig: (config: ClientConfig, requestRevision: number) => void;
  applyDescriptorFallbackConfig: (fallback: {
    featureFlags: FeatureFlags;
    mediaPlaneUrl: string;
    turn: TURNConfig;
  }) => void;
  setServiceDescriptor: (descriptor: ServiceDescriptorSnapshot | null) => void;
  setCompatibilityFloors: (floors: {
    minDesktopVersion?: string;
    minIpcContract: number;
    minSpaVersion: string;
    protocolIncompatible: boolean;
  }) => void;
  setServerCapabilities: (capabilities: ServerCapabilities | null) => void;
  setActivityHistoryCapability: (capability: ActivityHistoryCapabilityState) => void;
  setChunkedUploadCapability: (capability: ChunkedUploadCapabilityState) => void;
  setMfaEnforcementCapability: (capability: MfaEnforcementCapabilityState) => void;
  resetForRuntimeServer: () => void;
}

export const useClientConfigStore = createStore<ClientConfigState>()((set, get) => ({
  minVersion: '',
  featureFlags: {},
  mediaPlaneUrl: '',
  turn: { host: '', realm: '' },
  spaUrl: '',
  spaIpcContract: 0,
  serverCapabilities: null,
  serviceDescriptor: null,
  descriptorMinDesktopVersion: '',
  descriptorFetchedAt: null,
  minIpcContract: 0,
  minSpaVersion: '',
  protocolIncompatible: false,
  customizedSettings: undefined,
  maxGroupDMMembers: undefined,
  activityHistoryCapability: { status: 'loading' },
  chunkedUploadCapability: { status: 'loading' },
  mfaEnforcementCapability: { status: 'loading' },
  lastFetchedAt: null,
  configRequestRevision: 0,
  acceptedConfigRevision: 0,
  beginConfigRequest: () => {
    const revision = get().configRequestRevision + 1;
    set({ configRequestRevision: revision });
    return revision;
  },
  setConfig: (config, requestRevision) =>
    set({ ...config, lastFetchedAt: Date.now(), acceptedConfigRevision: requestRevision }),
  applyDescriptorFallbackConfig: (fallback) => {
    const cur = get();
    if (cur.lastFetchedAt !== null) return;
    set({
      featureFlags:
        Object.keys(cur.featureFlags).length === 0 ? fallback.featureFlags : cur.featureFlags,
      mediaPlaneUrl: cur.mediaPlaneUrl || fallback.mediaPlaneUrl,
      turn: cur.turn.host || cur.turn.realm ? cur.turn : fallback.turn,
    });
  },
  setServiceDescriptor: (serviceDescriptor) => set({ serviceDescriptor }),
  setCompatibilityFloors: (floors) =>
    set({
      descriptorMinDesktopVersion: floors.minDesktopVersion ?? '',
      minIpcContract: floors.minIpcContract,
      minSpaVersion: floors.minSpaVersion,
      protocolIncompatible: floors.protocolIncompatible,
      descriptorFetchedAt: Date.now(),
    }),
  setServerCapabilities: (serverCapabilities) =>
    set(
      serverCapabilities
        ? {
            serverCapabilities,
            customizedSettings: serverCapabilities.customizedSettings,
            maxGroupDMMembers: serverCapabilities.features.maxGroupDMMembers,
          }
        : { serverCapabilities }
    ),
  setActivityHistoryCapability: (activityHistoryCapability) => set({ activityHistoryCapability }),
  setChunkedUploadCapability: (chunkedUploadCapability) => set({ chunkedUploadCapability }),
  setMfaEnforcementCapability: (mfaEnforcementCapability) => set({ mfaEnforcementCapability }),
  resetForRuntimeServer: () =>
    set({
      minVersion: '',
      featureFlags: {},
      mediaPlaneUrl: '',
      turn: { host: '', realm: '' },
      spaUrl: '',
      spaIpcContract: 0,
      serverCapabilities: null,
      serviceDescriptor: null,
      descriptorMinDesktopVersion: '',
      descriptorFetchedAt: null,
      minIpcContract: 0,
      minSpaVersion: '',
      protocolIncompatible: false,
      customizedSettings: undefined,
      maxGroupDMMembers: undefined,
      activityHistoryCapability: { status: 'loading' },
      chunkedUploadCapability: { status: 'loading' },
      mfaEnforcementCapability: { status: 'loading' },
      lastFetchedAt: null,
      acceptedConfigRevision: 0,
    }),
}));

/** Whether the connected server keeps pinned messages through a purge
 *  (#3458). Subscribed, so a dialog sees the value the moment it lands; each
 *  dialog samples it once on open. Anything but an explicit true (an older
 *  server, a failed fetch, not yet loaded) reads false. */
export function usePurgeKeepsPinned(): boolean {
  return useClientConfigStore((s) => s.serverCapabilities?.features.purgeKeepsPinned === true);
}

/** Whether the selected server explicitly negotiated cursor-based collection
 * pages. Unknown, absent, and false deliberately retain the legacy endpoint
 * behavior until the server advertises this version. */
export function isCollectionPagesV1Enabled(
  capabilities: ServerCapabilities | null | undefined
): boolean {
  return capabilities?.features.collectionPagesV1 === true;
}

export function useCollectionPagesV1Enabled(): boolean {
  return useClientConfigStore((s) => isCollectionPagesV1Enabled(s.serverCapabilities));
}

/** Whether the connected server is CONFIRMED not to take `include_pinned` on a
 *  message-expiration policy (#3459): a capabilities payload that parsed and does
 *  not state `expirationPinnedPolicySupported: true`.
 *
 *  Named for the unsafe-to-guess state, not the safe one, and it fails OPEN: a
 *  capabilities fetch still in flight or failed leaves `serverCapabilities`
 *  null, which is "we have not been told", so this reads false and the option
 *  stays available. Reading it the other way (`=== true` to show) would hide a
 *  safe control behind a transient /server/capabilities blip. It is a UX gate
 *  only: an older server refuses the field and mutates nothing, and the option
 *  also needs the policy itself to carry `include_pinned`. Follows the
 *  `mfaEnforcementCapability` precedent without adding store state. */
export function isExpirationPinnedPolicyUnsupported(
  capabilities: ServerCapabilities | null
): boolean {
  return capabilities !== null && capabilities.features.expirationPinnedPolicySupported !== true;
}

export function useExpirationPinnedPolicyUnsupported(): boolean {
  return useClientConfigStore((s) => isExpirationPinnedPolicyUnsupported(s.serverCapabilities));
}

/** Whether the connected server is CONFIRMED not to support server tags (#2477):
 *  a capabilities payload that parsed without `serverTagsSupported: true`.
 *  Fails open while capabilities are loading or transiently unavailable so UX
 *  controls do not flicker; the server remains authoritative on every write. */
export function isServerTagsUnsupported(capabilities: ServerCapabilities | null): boolean {
  return capabilities !== null && capabilities.features.serverTagsSupported !== true;
}

export function useServerTagsUnsupported(): boolean {
  return useClientConfigStore((s) => isServerTagsUnsupported(s.serverCapabilities));
}

/** Whether the connected server is CONFIRMED not to support custom vanity
 *  invite links: a capabilities payload that parsed without
 *  `vanityInvitesSupported: true`. Fails open while capabilities are loading
 *  so UX controls do not flicker; the server remains authoritative. */
export function isVanityInvitesUnsupported(capabilities: ServerCapabilities | null): boolean {
  return capabilities !== null && capabilities.features.vanityInvitesSupported !== true;
}

export function useVanityInvitesUnsupported(): boolean {
  return useClientConfigStore((s) => isVanityInvitesUnsupported(s.serverCapabilities));
}

/** Whether the connected server is CONFIRMED not to serve Airspace. Fails open
 *  while capabilities are loading, like `isVanityInvitesUnsupported`. */
export function isAirspaceUnsupported(capabilities: ServerCapabilities | null): boolean {
  return capabilities !== null && capabilities.features.airspaceSupported !== true;
}

export function useAirspaceUnsupported(): boolean {
  return useClientConfigStore((s) => isAirspaceUnsupported(s.serverCapabilities));
}

export function usePhoneMfa(): PhoneMfaCapability | undefined {
  return useClientConfigStore((s) => s.serverCapabilities?.auth.phoneMfa);
}

export const DEFAULT_TERMS_URL = 'https://concordvoice.com/terms';
export const DEFAULT_PRIVACY_POLICY_URL = 'https://concordvoice.com/privacy-policy';
export const DEFAULT_MOBILE_POLICY_URL = 'https://concordvoice.com/mobile-terms';

export function useMfaRequiredAtSignup(): boolean {
  return useClientConfigStore((s) => s.serverCapabilities?.auth.mfaRequiredAtSignup === true);
}

export function usePasskeysSupported(): boolean {
  return useClientConfigStore((s) => s.serverCapabilities?.auth.passkeysSupported === true);
}

export function useLegalUrls(): {
  termsUrl: string;
  privacyPolicyUrl: string;
  mobilePolicyUrl: string;
} {
  const termsUrl = useClientConfigStore((s) => s.serverCapabilities?.auth.termsUrl);
  const privacyPolicyUrl = useClientConfigStore((s) => s.serverCapabilities?.auth.privacyPolicyUrl);
  const mobilePolicyUrl = useClientConfigStore(
    (s) => s.serverCapabilities?.auth.phoneMfa?.mobilePolicyUrl
  );
  return {
    termsUrl: termsUrl ?? DEFAULT_TERMS_URL,
    privacyPolicyUrl: privacyPolicyUrl ?? DEFAULT_PRIVACY_POLICY_URL,
    mobilePolicyUrl: mobilePolicyUrl ?? DEFAULT_MOBILE_POLICY_URL,
  };
}

export interface EffectiveRegistrationPolicy {
  emailPolicy: EmailPolicy;
  agePolicy: AgePolicy;
  serviceInviteRequired: boolean;
  localRecoveryModes: readonly LocalRecoveryMode[];
  isSelfHosted: boolean;
  hasServerTermsUrl: boolean;
  hasServerPrivacyPolicyUrl: boolean;
}

export function selectEffectiveRegistrationPolicy(state: {
  serverCapabilities: ServerCapabilities | null;
  serviceDescriptor: ServiceDescriptorSnapshot | null;
}): EffectiveRegistrationPolicy {
  const capAuth = state.serverCapabilities?.auth;
  const reg = state.serviceDescriptor?.registration;
  const isSelfHosted =
    state.serviceDescriptor?.service.instanceType === 'self-hosted' ||
    state.serviceDescriptor?.capabilities.entitlementMode === 'self-hosted-unlocked';
  const emailVerificationRequired =
    capAuth?.emailVerificationRequired ?? reg?.emailVerificationRequired ?? true;
  const fallbackEmailPolicy: EmailPolicy = emailVerificationRequired ? 'required' : 'optional';
  const emailPolicy: EmailPolicy = isSelfHosted
    ? (capAuth?.emailPolicy ?? reg?.emailPolicy ?? fallbackEmailPolicy)
    : 'required';
  const agePolicy: AgePolicy = isSelfHosted
    ? (capAuth?.agePolicy ?? reg?.agePolicy ?? 'enabled')
    : 'enabled';
  const serviceInviteRequired =
    capAuth?.serviceInviteRequired ?? reg?.serviceInviteRequired ?? false;
  const rawModes = capAuth?.localRecoveryModes;
  const resolvedModes =
    rawModes !== undefined
      ? rawModes
      : (reg?.localRecoveryModes ?? defaultLocalRecoveryModes(emailPolicy, isSelfHosted));
  const localRecoveryModes = isSelfHosted
    ? resolvedModes
    : resolvedModes.filter((m) => m !== 'admin_token');
  const hasServerTermsUrl = Boolean(capAuth?.termsUrl || reg?.termsUrl);
  const hasServerPrivacyPolicyUrl = Boolean(capAuth?.privacyPolicyUrl || reg?.privacyPolicyUrl);
  return {
    emailPolicy,
    agePolicy,
    serviceInviteRequired,
    localRecoveryModes,
    isSelfHosted,
    hasServerTermsUrl,
    hasServerPrivacyPolicyUrl,
  };
}

export function useRegistrationPolicy(): EffectiveRegistrationPolicy {
  const serverCapabilities = useClientConfigStore((s) => s.serverCapabilities);
  const serviceDescriptor = useClientConfigStore((s) => s.serviceDescriptor);
  return selectEffectiveRegistrationPolicy({ serverCapabilities, serviceDescriptor });
}

export function isEmailVerificationGateSatisfied(
  user: { email_verified?: boolean; has_email?: boolean; email?: string } | null | undefined,
  emailPolicy: EmailPolicy
): boolean {
  if (!user) return false;
  if (emailPolicy === 'disabled') return true;
  const userHasEmail =
    typeof user.has_email === 'boolean'
      ? user.has_email
      : Boolean(typeof user.email === 'string' && user.email.trim());
  if (emailPolicy === 'optional' && !userHasEmail) return true;
  return user.email_verified !== false;
}

/** The per-file attachment limit a self-hosted operator set for everyone, or
 *  undefined when the server uses the default. */
export function useAttachmentLimitSetting(): { value: number; default: number } | undefined {
  return (
    useClientConfigStore((s) =>
      s.customizedSettings?.find((c) => c?.setting === 'attachmentMaxBytes')
    ) ?? undefined
  );
}

/** Selective hook returning true only when the server advertises content
 *  reporting support (#605). Fails closed when null, absent, or false. */
export function useContentReportingSupported(): boolean {
  return useClientConfigStore((s) => isContentReportingSupported(s.serverCapabilities));
}

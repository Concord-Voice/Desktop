/**
 * Bounded Service Descriptor schema, strict parser, and legacy fallback adapter
 * (Self-Hosted#112).
 *
 * Pure, zero-Node-import module. Uses Zod v4 (`z.object()` strips unknown keys by
 * default). Prototype-pollution keys (`__proto__`, `constructor`, `prototype`) are
 * stripped recursively before parsing.
 *
 * SECURITY INVARIANT: Every field returned here is untrusted compatibility/display
 * data — never a trust grant, never a ServiceId, never an update feed, and never
 * executable code.
 */

import { z } from 'zod';

const MAX_JSON_KEYS = 200;
const MAX_ARRAY_LEN = 32;
const MAX_STRING_LEN = 256;
const MAX_DISPLAY_NAME_LEN = 64;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

export const SUPPORTED_DESCRIPTOR_SCHEMA_VERSION = 1;
export const SUPPORTED_PROTOCOL_VERSION = 1;

export type EmailPolicy = 'required' | 'optional' | 'disabled';
export type AgePolicy = 'enabled' | 'disabled';
export type LocalRecoveryMode = 'email' | 'recovery_key' | 'trusted_device' | 'admin_token';

export const EmailPolicySchema = z.enum(['required', 'optional', 'disabled']);
export const AgePolicySchema = z.enum(['enabled', 'disabled']);
export const LocalRecoveryModeSchema = z.enum([
  'email',
  'recovery_key',
  'trusted_device',
  'admin_token',
]);

export function defaultLocalRecoveryModes(
  emailPolicy: EmailPolicy,
  isSelfHosted: boolean
): LocalRecoveryMode[] {
  if (emailPolicy === 'disabled') {
    return isSelfHosted
      ? ['recovery_key', 'trusted_device', 'admin_token']
      : ['recovery_key', 'trusted_device'];
  }
  if (emailPolicy === 'optional' && isSelfHosted) {
    return ['email', 'recovery_key', 'trusted_device', 'admin_token'];
  }
  return ['email', 'recovery_key', 'trusted_device'];
}

function resolveEmailPolicy(
  raw: unknown,
  emailVerificationRequired: boolean,
  isSelfHosted: boolean
): EmailPolicy {
  if (!isSelfHosted) return 'required';
  const parsed = EmailPolicySchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  return emailVerificationRequired ? 'required' : 'optional';
}

function resolveAgePolicy(raw: unknown, isSelfHosted: boolean): AgePolicy {
  if (!isSelfHosted) return 'enabled';
  const parsed = AgePolicySchema.safeParse(raw);
  return parsed.success ? parsed.data : 'enabled';
}

function resolveLocalRecoveryModes(
  raw: unknown,
  emailPolicy: EmailPolicy,
  isSelfHosted: boolean
): LocalRecoveryMode[] {
  if (Array.isArray(raw)) {
    const valid = raw
      .slice(0, 8)
      .filter((m): m is LocalRecoveryMode => LocalRecoveryModeSchema.safeParse(m).success);
    if (raw.length === 0 || valid.length > 0) {
      return isSelfHosted ? valid : valid.filter((m) => m !== 'admin_token');
    }
  }
  return defaultLocalRecoveryModes(emailPolicy, isSelfHosted);
}

function parseOptionalHttpUrl(raw: unknown): string | null {
  const parsed = OptionalHttpUrl.safeParse(raw);
  return parsed.success && parsed.data ? parsed.data : null;
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_LEN) return undefined;
    return value.map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value !== 'object') return undefined;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length > MAX_JSON_KEYS) return undefined;
  const safe: Record<string, unknown> = {};
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    safe[key] = sanitizeJsonValue(obj[key], depth + 1);
  }
  return safe;
}

const BoundedText = z.string().min(1).max(MAX_STRING_LEN);
const OptionalHttpUrl = z
  .string()
  .max(512)
  .refine((v) => {
    if (v === '') return true;
    if (!/^https?:\/\/[^/?#]/i.test(v) || /[\s\\]/u.test(v)) return false;
    try {
      const u = new URL(v);
      return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password;
    } catch {
      return false;
    }
  });
const DisplayNameSchema = z
  .string()
  .min(1)
  .max(MAX_DISPLAY_NAME_LEN)
  .refine((v) => !CONTROL_OR_BIDI_RE.test(v));

const ServiceDescriptorPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  protocolVersion: z.number().int().min(1).max(1000),
  service: z.object({
    id: z.string().refine((v) => UUID_RE.test(v)),
    displayName: DisplayNameSchema,
    version: BoundedText,
    instanceType: z.enum(['saas', 'self-hosted']),
  }),
  compatibility: z.object({
    protocolVersion: z.number().int().min(1).max(1000),
    supportedProtocolVersions: z.array(z.number().int().min(1).max(1000)).min(1).max(16),
    minDesktopVersion: z.string().max(32).optional(),
    minIpcContract: z.number().int().min(0).max(1_000_000).optional(),
    minSpaVersion: z.string().max(32).optional(),
  }),
  registration: z.object({
    mode: z.string().min(1).max(32),
    emailVerificationRequired: z.boolean(),
    serviceInviteRequired: z.boolean().optional(),
    emailPolicy: EmailPolicySchema.optional().catch(undefined),
    agePolicy: AgePolicySchema.optional().catch(undefined),
    localRecoveryModes: z.array(z.string().max(32)).max(8).optional(),
    mfaRequiredAtSignup: z.boolean(),
    termsUrl: OptionalHttpUrl.optional(),
    privacyPolicyUrl: OptionalHttpUrl.optional(),
  }),
  auth: z.object({
    mfaMethods: z.array(z.string().max(32)).max(16),
    passkeysSupported: z.boolean(),
    oauthProviders: z.array(z.string().max(32)).max(16),
    phoneMfa: z.unknown().optional(),
  }),
  capabilities: z.object({
    media: z.boolean(),
    gifsEnabled: z.boolean(),
    e2eeEnforcedEverywhere: z.boolean(),
    voiceTiersSupported: z.boolean(),
    entitlementMode: z.enum(['saas', 'self-hosted-unlocked']),
    chunkedAttachmentUpload: z.boolean(),
    attachmentEnvelopeVersions: z.array(z.number().int().min(1).max(16)).max(8).optional(),
    mfaEnforcedDangerousActions: z.boolean(),
    purgeKeepsPinned: z.boolean(),
    expirationPinnedPolicySupported: z.boolean(),
    serverTagsSupported: z.boolean(),
    vanityInvitesSupported: z.boolean(),
    airspaceSupported: z.boolean(),
    linkPreviewPolicySync: z.boolean(),
    connectionVaultSync: z.boolean().optional(),
    activityHistorySupported: z.boolean().optional(),
  }),
  media: z.object({
    signalingUrl: OptionalHttpUrl.optional(),
    turn: z.object({
      host: z.string().max(253).optional(),
      realm: z.string().max(253).optional(),
    }),
  }),
});

export interface ServiceDescriptorSnapshot {
  readonly source: 'descriptor' | 'legacy-adapter';
  readonly schemaVersion: 1;
  readonly protocolVersion: number;
  readonly service: {
    readonly id: string | null;
    readonly displayName: string;
    readonly version: string;
    readonly instanceType: 'saas' | 'self-hosted';
  };
  readonly compatibility: {
    readonly protocolVersion: number;
    readonly supportedProtocolVersions: readonly number[];
    readonly minDesktopVersion: string | null;
    readonly minIpcContract: number | null;
    readonly minSpaVersion: string | null;
  };
  readonly registration: {
    readonly mode: string;
    readonly emailVerificationRequired: boolean;
    readonly serviceInviteRequired: boolean;
    readonly emailPolicy: EmailPolicy;
    readonly agePolicy: AgePolicy;
    readonly localRecoveryModes: readonly LocalRecoveryMode[];
    readonly mfaRequiredAtSignup: boolean;
    readonly termsUrl?: string | null;
    readonly privacyPolicyUrl?: string | null;
  };
  readonly auth: {
    readonly oauthProviders: readonly string[];
    readonly passkeysSupported?: boolean;
    readonly phoneMfa?: unknown;
  };
  readonly capabilities: {
    readonly media: boolean;
    readonly gifsEnabled: boolean;
    readonly e2eeEnforcedEverywhere: boolean;
    readonly voiceTiersSupported: boolean;
    readonly entitlementMode: 'saas' | 'self-hosted-unlocked';
    readonly chunkedAttachmentUpload: boolean;
    readonly attachmentEnvelopeVersions?: readonly (2 | 3)[];
    readonly mfaEnforcedDangerousActions: boolean;
    readonly purgeKeepsPinned: boolean;
    readonly expirationPinnedPolicySupported: boolean;
    readonly serverTagsSupported: boolean;
    readonly vanityInvitesSupported: boolean;
    readonly airspaceSupported: boolean;
    readonly linkPreviewPolicySync: boolean;
    readonly connectionVaultSync?: boolean;
    readonly activityHistorySupported?: boolean;
  };
  readonly media: {
    readonly signalingUrl: string | null;
    readonly turn: {
      readonly host: string;
      readonly realm: string;
    };
  };
}

export type ParseServiceDescriptorResult =
  | { readonly ok: true; readonly descriptor: ServiceDescriptorSnapshot }
  | { readonly ok: false; readonly reason: 'unsupported_descriptor' | 'descriptor_invalid' };

export function parseServiceDescriptor(raw: unknown): ParseServiceDescriptorResult {
  const sanitized = sanitizeJsonValue(raw);
  if (typeof sanitized !== 'object' || sanitized === null || Array.isArray(sanitized)) {
    return { ok: false, reason: 'descriptor_invalid' };
  }
  const obj = sanitized as Record<string, unknown>;
  if (
    typeof obj.schemaVersion === 'number' &&
    obj.schemaVersion !== SUPPORTED_DESCRIPTOR_SCHEMA_VERSION
  ) {
    return { ok: false, reason: 'unsupported_descriptor' };
  }

  const parsed = ServiceDescriptorPayloadSchema.safeParse(sanitized);
  if (!parsed.success) {
    return { ok: false, reason: 'descriptor_invalid' };
  }
  const d = parsed.data;
  return {
    ok: true,
    descriptor: {
      source: 'descriptor',
      schemaVersion: 1,
      protocolVersion: d.protocolVersion,
      service: {
        id: d.service.id,
        displayName: d.service.displayName,
        version: d.service.version,
        instanceType: d.service.instanceType,
      },
      compatibility: {
        protocolVersion: d.compatibility.protocolVersion,
        supportedProtocolVersions: [...d.compatibility.supportedProtocolVersions],
        minDesktopVersion: d.compatibility.minDesktopVersion || null,
        minIpcContract:
          d.compatibility.minIpcContract && d.compatibility.minIpcContract > 0
            ? d.compatibility.minIpcContract
            : null,
        minSpaVersion: d.compatibility.minSpaVersion || null,
      },
      registration: (() => {
        const isSelfHosted = d.service.instanceType === 'self-hosted';
        const emailPolicy = resolveEmailPolicy(
          d.registration.emailPolicy,
          d.registration.emailVerificationRequired,
          isSelfHosted
        );
        return {
          mode: d.registration.mode,
          emailVerificationRequired: d.registration.emailVerificationRequired,
          serviceInviteRequired:
            d.registration.serviceInviteRequired ?? d.registration.mode === 'invite_only',
          emailPolicy,
          agePolicy: resolveAgePolicy(d.registration.agePolicy, isSelfHosted),
          localRecoveryModes: resolveLocalRecoveryModes(
            d.registration.localRecoveryModes,
            emailPolicy,
            isSelfHosted
          ),
          mfaRequiredAtSignup: d.registration.mfaRequiredAtSignup,
          termsUrl: d.registration.termsUrl || null,
          privacyPolicyUrl: d.registration.privacyPolicyUrl || null,
        };
      })(),
      auth: {
        oauthProviders: [...d.auth.oauthProviders],
        passkeysSupported: d.auth.passkeysSupported,
        ...(d.auth.phoneMfa !== undefined ? { phoneMfa: d.auth.phoneMfa } : {}),
      },
      capabilities: {
        media: d.capabilities.media,
        gifsEnabled: d.capabilities.gifsEnabled,
        e2eeEnforcedEverywhere: d.capabilities.e2eeEnforcedEverywhere,
        voiceTiersSupported: d.capabilities.voiceTiersSupported,
        entitlementMode: d.capabilities.entitlementMode,
        chunkedAttachmentUpload: d.capabilities.chunkedAttachmentUpload,
        ...(d.capabilities.attachmentEnvelopeVersions !== undefined
          ? {
              attachmentEnvelopeVersions: d.capabilities.attachmentEnvelopeVersions.filter(
                (v): v is 2 | 3 => v === 2 || v === 3
              ),
            }
          : {}),
        mfaEnforcedDangerousActions: d.capabilities.mfaEnforcedDangerousActions,
        purgeKeepsPinned: d.capabilities.purgeKeepsPinned,
        expirationPinnedPolicySupported: d.capabilities.expirationPinnedPolicySupported,
        serverTagsSupported: d.capabilities.serverTagsSupported,
        vanityInvitesSupported: d.capabilities.vanityInvitesSupported,
        airspaceSupported: d.capabilities.airspaceSupported,
        linkPreviewPolicySync: d.capabilities.linkPreviewPolicySync,
        ...(d.capabilities.connectionVaultSync !== undefined
          ? { connectionVaultSync: d.capabilities.connectionVaultSync }
          : {}),
        ...(d.capabilities.activityHistorySupported !== undefined
          ? { activityHistorySupported: d.capabilities.activityHistorySupported }
          : {}),
      },
      media: {
        signalingUrl: d.media.signalingUrl?.trim() || null,
        turn: {
          host: d.media.turn.host ?? '',
          realm: d.media.turn.realm ?? '',
        },
      },
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function extractLegacyDisplayName(server: Record<string, unknown>): string {
  const rawName = typeof server.name === 'string' ? server.name.trim() : '';
  if (rawName && rawName.length <= MAX_DISPLAY_NAME_LEN && !CONTROL_OR_BIDI_RE.test(rawName)) {
    return rawName;
  }
  return 'Concord Voice';
}

function extractLegacyEnvelopeVersions(features: Record<string, unknown>): (2 | 3)[] | undefined {
  if (!Array.isArray(features.attachmentEnvelopeVersions)) return undefined;
  return features.attachmentEnvelopeVersions.filter((v): v is 2 | 3 => v === 2 || v === 3);
}

function extractLegacyAuth(auth: Record<string, unknown>): ServiceDescriptorSnapshot['auth'] {
  const oauthProviders = Array.isArray(auth.oauthProviders)
    ? auth.oauthProviders.filter((p): p is string => typeof p === 'string').slice(0, 16)
    : [];
  return {
    oauthProviders,
    ...(typeof auth.passkeysSupported === 'boolean'
      ? { passkeysSupported: auth.passkeysSupported }
      : {}),
    ...(auth.phoneMfa !== undefined ? { phoneMfa: auth.phoneMfa } : {}),
  };
}

/**
 * Legacy Discovery Adapter: synthesizes a bounded descriptor from an older
 * server's `/api/v1/client/config` and `/api/v1/server/capabilities` payloads.
 * NEVER copies `spaIpcContract` into `minIpcContract` (different contracts).
 */
export function synthesizeLegacyServiceDescriptor(
  clientConfig: Record<string, unknown>,
  capabilities: Record<string, unknown>,
  hasMediaPlaneUrl: boolean
): ServiceDescriptorSnapshot {
  const server = asRecord(capabilities.server);
  const auth = asRecord(capabilities.auth);
  const features = asRecord(capabilities.features);
  const featureFlags = asRecord(clientConfig.featureFlags);

  const rawMinVersion =
    typeof clientConfig.minVersion === 'string' ? clientConfig.minVersion.trim() : '';
  const displayName = extractLegacyDisplayName(server);
  const rawVersion =
    typeof server.version === 'string' && server.version.trim()
      ? server.version.trim().slice(0, MAX_STRING_LEN)
      : 'dev';
  const instanceType = server.instanceType === 'self-hosted' ? 'self-hosted' : 'saas';
  const entitlementMode =
    features.entitlementMode === 'self-hosted-unlocked' ? 'self-hosted-unlocked' : 'saas';
  const envelopeVersions = extractLegacyEnvelopeVersions(features);

  return {
    source: 'legacy-adapter',
    schemaVersion: 1,
    protocolVersion: 1,
    service: {
      id: null,
      displayName,
      version: rawVersion,
      instanceType,
    },
    compatibility: {
      protocolVersion: 1,
      supportedProtocolVersions: [1],
      minDesktopVersion: rawMinVersion || null,
      minIpcContract: null,
      minSpaVersion: null,
    },
    registration: (() => {
      const isSelfHosted = instanceType === 'self-hosted';
      const emailVerificationRequired = auth.emailVerificationRequired !== false;
      const emailPolicy = resolveEmailPolicy(
        auth.emailPolicy,
        emailVerificationRequired,
        isSelfHosted
      );
      return {
        mode: isSelfHosted ? 'invite_only' : 'open',
        emailVerificationRequired,
        serviceInviteRequired:
          typeof auth.serviceInviteRequired === 'boolean'
            ? auth.serviceInviteRequired
            : isSelfHosted,
        emailPolicy,
        agePolicy: resolveAgePolicy(auth.agePolicy, isSelfHosted),
        localRecoveryModes: resolveLocalRecoveryModes(
          auth.localRecoveryModes,
          emailPolicy,
          isSelfHosted
        ),
        mfaRequiredAtSignup: auth.mfaRequiredAtSignup === true,
        termsUrl: parseOptionalHttpUrl(auth.termsUrl),
        privacyPolicyUrl: parseOptionalHttpUrl(auth.privacyPolicyUrl),
      };
    })(),
    auth: extractLegacyAuth(auth),
    capabilities: {
      media: hasMediaPlaneUrl,
      gifsEnabled: featureFlags.gifsEnabled === true,
      e2eeEnforcedEverywhere: features.e2eeEnforcedEverywhere === true,
      voiceTiersSupported: features.voiceTiersSupported === true,
      entitlementMode,
      chunkedAttachmentUpload: features.chunkedAttachmentUpload === true,
      ...(envelopeVersions ? { attachmentEnvelopeVersions: envelopeVersions } : {}),
      mfaEnforcedDangerousActions: features.mfaEnforcedDangerousActions === true,
      purgeKeepsPinned: features.purgeKeepsPinned === true,
      expirationPinnedPolicySupported: features.expirationPinnedPolicySupported === true,
      serverTagsSupported: features.serverTagsSupported === true,
      vanityInvitesSupported: features.vanityInvitesSupported === true,
      airspaceSupported: features.airspaceSupported === true,
      linkPreviewPolicySync: features.linkPreviewPolicySync === true,
      ...(typeof features.connectionVaultSync === 'boolean'
        ? { connectionVaultSync: features.connectionVaultSync }
        : {}),
      ...(typeof features.activityHistorySupported === 'boolean'
        ? { activityHistorySupported: features.activityHistorySupported }
        : {}),
    },
    media: {
      signalingUrl:
        typeof clientConfig.mediaPlaneUrl === 'string' && clientConfig.mediaPlaneUrl.trim()
          ? clientConfig.mediaPlaneUrl.trim()
          : null,
      turn: {
        host:
          typeof clientConfig.turn === 'object' &&
          clientConfig.turn !== null &&
          typeof (clientConfig.turn as Record<string, unknown>).host === 'string'
            ? ((clientConfig.turn as Record<string, unknown>).host as string)
            : '',
        realm:
          typeof clientConfig.turn === 'object' &&
          clientConfig.turn !== null &&
          typeof (clientConfig.turn as Record<string, unknown>).realm === 'string'
            ? ((clientConfig.turn as Record<string, unknown>).realm as string)
            : '',
      },
    },
  };
}

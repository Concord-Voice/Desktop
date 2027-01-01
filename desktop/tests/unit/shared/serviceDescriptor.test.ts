import { describe, expect, it } from 'vitest';
import {
  parseServiceDescriptor,
  synthesizeLegacyServiceDescriptor,
} from '../../../src/shared/serviceDescriptor';

const VALID_DESCRIPTOR = {
  schemaVersion: 1,
  protocolVersion: 1,
  service: {
    id: '8f3c2b1a-4d5e-4f60-9a1b-2c3d4e5f6071',
    displayName: 'Home Voice',
    version: '0.5.1',
    instanceType: 'self-hosted',
  },
  compatibility: {
    protocolVersion: 1,
    supportedProtocolVersions: [1],
    minDesktopVersion: '0.5.0',
    minIpcContract: 43,
    minSpaVersion: '0.5.0',
  },
  registration: {
    mode: 'open',
    emailVerificationRequired: true,
    mfaRequiredAtSignup: false,
  },
  auth: {
    mfaMethods: ['totp'],
    passkeysSupported: false,
    oauthProviders: [],
  },
  capabilities: {
    media: true,
    gifsEnabled: false,
    e2eeEnforcedEverywhere: true,
    voiceTiersSupported: false,
    entitlementMode: 'self-hosted-unlocked',
    chunkedAttachmentUpload: true,
    mfaEnforcedDangerousActions: true,
    purgeKeepsPinned: true,
    expirationPinnedPolicySupported: true,
    serverTagsSupported: true,
    vanityInvitesSupported: true,
    airspaceSupported: true,
    linkPreviewPolicySync: true,
  },
  media: {
    signalingUrl: 'https://media.example.com',
    turn: { host: 'turn.example.com', realm: 'example.com' },
  },
};

describe('serviceDescriptor', () => {
  it('parses a valid v1 descriptor and strips prototype-pollution keys', () => {
    const raw = JSON.parse(
      `{"__proto__":{"polluted":true},${JSON.stringify({ ...VALID_DESCRIPTOR, extraField: 'ignored' }).slice(1)}`
    );
    const result = parseServiceDescriptor(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.descriptor.source).toBe('descriptor');
    expect(result.descriptor.service.id).toBe('8f3c2b1a-4d5e-4f60-9a1b-2c3d4e5f6071');
    expect(result.descriptor.capabilities.media).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects unsupported schemaVersion separately from malformed payloads', () => {
    expect(parseServiceDescriptor({ ...VALID_DESCRIPTOR, schemaVersion: 2 })).toEqual({
      ok: false,
      reason: 'unsupported_descriptor',
    });
    expect(
      parseServiceDescriptor({
        ...VALID_DESCRIPTOR,
        service: { ...VALID_DESCRIPTOR.service, id: 'not-a-uuid' },
      })
    ).toEqual({
      ok: false,
      reason: 'descriptor_invalid',
    });
    expect(parseServiceDescriptor(null)).toEqual({ ok: false, reason: 'descriptor_invalid' });
    expect(parseServiceDescriptor([])).toEqual({ ok: false, reason: 'descriptor_invalid' });
  });

  it('synthesizes legacy descriptor without copying spaIpcContract into minIpcContract', () => {
    const legacy = synthesizeLegacyServiceDescriptor(
      { minVersion: '0.4.0', spaIpcContract: 19, featureFlags: { gifsEnabled: true } },
      {
        server: { name: 'Legacy', version: '0.4.1', instanceType: 'self-hosted' },
        features: { entitlementMode: 'self-hosted-unlocked' },
      },
      true
    );
    expect(legacy.source).toBe('legacy-adapter');
    expect(legacy.service.id).toBeNull();
    expect(legacy.compatibility.minDesktopVersion).toBe('0.4.0');
    expect(legacy.compatibility.minIpcContract).toBeNull();
    expect(legacy.compatibility.minSpaVersion).toBeNull();
    expect(legacy.capabilities.media).toBe(true);
    expect(legacy.capabilities.gifsEnabled).toBe(true);
    expect(legacy.auth.oauthProviders).toEqual([]);
    expect(legacy.auth.passkeysSupported).toBeUndefined();
    expect(legacy.media.turn).toEqual({ host: '', realm: '' });
  });

  it('preserves auth.passkeysSupported on parsed and legacy descriptors', () => {
    const enabled = parseServiceDescriptor({
      ...VALID_DESCRIPTOR,
      auth: { ...VALID_DESCRIPTOR.auth, passkeysSupported: true },
    });
    expect(enabled.ok).toBe(true);
    if (enabled.ok) {
      expect(enabled.descriptor.auth.passkeysSupported).toBe(true);
    }

    const disabled = parseServiceDescriptor({
      ...VALID_DESCRIPTOR,
      auth: { ...VALID_DESCRIPTOR.auth, passkeysSupported: false },
    });
    expect(disabled.ok).toBe(true);
    if (disabled.ok) {
      expect(disabled.descriptor.auth.passkeysSupported).toBe(false);
    }

    const legacy = synthesizeLegacyServiceDescriptor(
      { minVersion: '0.4.0' },
      { auth: { passkeysSupported: true } },
      false
    );
    expect(legacy.auth.passkeysSupported).toBe(true);

    const legacyFalse = synthesizeLegacyServiceDescriptor(
      { minVersion: '0.4.0' },
      { auth: { passkeysSupported: false } },
      false
    );
    expect(legacyFalse.auth.passkeysSupported).toBe(false);
  });

  it('preserves auth.oauthProviders and media.turn on parsed descriptors', () => {
    const res = parseServiceDescriptor({
      ...VALID_DESCRIPTOR,
      auth: { ...VALID_DESCRIPTOR.auth, oauthProviders: ['google', 'apple'] },
      media: {
        signalingUrl: 'https://media.example.com',
        turn: { host: 'turn.example.com', realm: 'example' },
      },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.descriptor.auth.oauthProviders).toEqual(['google', 'apple']);
      expect(res.descriptor.media.turn).toEqual({ host: 'turn.example.com', realm: 'example' });
    }
  });

  it('rejects U+061C, U+200E, and U+200F bidi control characters in displayName', () => {
    for (const ch of ['\u061c', '\u200e', '\u200f']) {
      expect(
        parseServiceDescriptor({
          ...VALID_DESCRIPTOR,
          service: { ...VALID_DESCRIPTOR.service, displayName: `bad${ch}name` },
        })
      ).toEqual({ ok: false, reason: 'descriptor_invalid' });
    }
  });
});

describe('serviceDescriptor policy parsing and SaaS clamping', () => {
  it('parses self-hosted email/age/invite/recovery policies and honors explicit empty modes', () => {
    const parsed = parseServiceDescriptor({
      schemaVersion: 1,
      protocolVersion: 1,
      service: {
        id: '00000000-0000-0000-0000-000000000001',
        displayName: 'Local Test',
        version: '1.0.0',
        instanceType: 'self-hosted',
      },
      compatibility: { protocolVersion: 1, supportedProtocolVersions: [1] },
      registration: {
        mode: 'invite_only',
        emailVerificationRequired: false,
        serviceInviteRequired: true,
        emailPolicy: 'disabled',
        agePolicy: 'disabled',
        localRecoveryModes: [],
        mfaRequiredAtSignup: false,
      },
      auth: { mfaMethods: ['totp'], passkeysSupported: false, oauthProviders: [] },
      capabilities: {
        media: true,
        gifsEnabled: false,
        e2eeEnforcedEverywhere: true,
        voiceTiersSupported: false,
        entitlementMode: 'self-hosted-unlocked',
        chunkedAttachmentUpload: false,
        mfaEnforcedDangerousActions: false,
        purgeKeepsPinned: true,
        expirationPinnedPolicySupported: true,
        serverTagsSupported: false,
        vanityInvitesSupported: false,
        airspaceSupported: false,
        linkPreviewPolicySync: false,
      },
      media: { turn: {} },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.descriptor.registration.emailPolicy).toBe('disabled');
      expect(parsed.descriptor.registration.agePolicy).toBe('disabled');
      expect(parsed.descriptor.registration.serviceInviteRequired).toBe(true);
      expect(parsed.descriptor.registration.localRecoveryModes).toEqual([]);
    }
  });

  it('clamps SaaS policies and strips non-HTTP legal URLs in legacy adapter', () => {
    const legacy = synthesizeLegacyServiceDescriptor(
      {},
      {
        server: { name: 'CVNet', version: '1.0.0', instanceType: 'saas' },
        auth: {
          emailVerificationRequired: false,
          emailPolicy: 'disabled',
          agePolicy: 'disabled',
          localRecoveryModes: ['email', 'admin_token'],
          termsUrl: 'javascript:alert(1)',
          privacyPolicyUrl: 'https://concordvoice.com/privacy',
        },
        features: { entitlementMode: 'saas' },
      },
      true
    );
    expect(legacy.registration.emailPolicy).toBe('required');
    expect(legacy.registration.agePolicy).toBe('enabled');
    expect(legacy.registration.localRecoveryModes).toEqual(['email']);
    expect(legacy.registration.termsUrl).toBeNull();
    expect(legacy.registration.privacyPolicyUrl).toBe('https://concordvoice.com/privacy');
  });
});

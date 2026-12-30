import { describe, expect, it } from 'vitest';
import {
  evaluateServiceCompatibility,
  extractStableDesktopBase,
} from '../../../src/shared/serviceCompatibility';
import type { ServiceDescriptorSnapshot } from '../../../src/shared/serviceDescriptor';

function makeDescriptor(
  overrides?: Partial<ServiceDescriptorSnapshot['compatibility']>
): ServiceDescriptorSnapshot {
  return {
    source: 'descriptor',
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
      ...overrides,
    },
    registration: {
      mode: 'open',
      emailVerificationRequired: true,
      mfaRequiredAtSignup: false,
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
      signalingUrl: null,
    },
  };
}

describe('serviceCompatibility', () => {
  it('accepts compatible stable and pilot desktop clients', () => {
    expect(
      evaluateServiceCompatibility(makeDescriptor(), {
        desktopVersion: '0.5.0',
        ipcContractVersion: 43,
      })
    ).toEqual({
      compatible: true,
      reasons: [],
      required: { minDesktopVersion: '0.5.0', minIpcContract: 43, minSpaVersion: '0.5.0' },
    });

    expect(
      evaluateServiceCompatibility(makeDescriptor(), {
        desktopVersion: '0.5.0-pilot.2',
        ipcContractVersion: 43,
      }).compatible
    ).toBe(true);
  });

  it('refuses future desktop, IPC, SPA, and protocol floors', () => {
    const res = evaluateServiceCompatibility(
      makeDescriptor({
        supportedProtocolVersions: [2],
        protocolVersion: 2,
        minDesktopVersion: '99.0.0',
        minIpcContract: 999,
        minSpaVersion: '99.0.0',
      }),
      { desktopVersion: '0.5.0', ipcContractVersion: 43 }
    );
    expect(res.compatible).toBe(false);
    expect(res.reasons).toEqual([
      'protocol_unsupported',
      'desktop_version_too_old',
      'ipc_contract_too_old',
      'spa_version_too_old',
    ]);
  });

  it('flags server_too_old when server max protocol is below client minimum', () => {
    const res = evaluateServiceCompatibility(
      makeDescriptor({ supportedProtocolVersions: [0], protocolVersion: 0 }),
      { desktopVersion: '0.5.0', ipcContractVersion: 43 }
    );
    expect(res.compatible).toBe(false);
    expect(res.reasons).toContain('server_too_old');
  });

  it('fails closed on malformed floors and extracts stable base', () => {
    expect(extractStableDesktopBase('0.5.0-pilot.3')).toBe('0.5.0');
    expect(extractStableDesktopBase('0.5.1-pilot.3')).toBeNull();
    expect(extractStableDesktopBase('0.5.0-alpha.1')).toBeNull();
    expect(extractStableDesktopBase('dev')).toBeNull();
    const res = evaluateServiceCompatibility(
      makeDescriptor({ minDesktopVersion: 'next', minSpaVersion: 'bad' }),
      { desktopVersion: '0.5.0', ipcContractVersion: 43 }
    );
    expect(res.compatible).toBe(false);
    expect(res.reasons).toContain('invalid_compatibility_floor');
  });
});

import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '../../../test-utils';
import NsfwContentGate from '@/renderer/components/Settings/NsfwContentGate';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { useAgeStatusStore } from '@/renderer/stores/auth/ageStatusStore';
import { usePrivacyStore } from '@/renderer/stores/ui/privacyStore';
import { resetAllStores } from '../../../helpers/store-helpers';

describe('NsfwContentGate self-hosted agePolicy', () => {
  beforeEach(() => {
    resetAllStores();
    useAgeStatusStore.getState().reset();
    usePrivacyStore.setState({ loaded: true });
  });

  it('hides DOB inputs and displays notice when agePolicy is disabled on self-hosted', () => {
    useClientConfigStore.getState().setServiceDescriptor({
      source: 'descriptor',
      schemaVersion: 1,
      protocolVersion: 1,
      service: {
        id: '00000000-0000-0000-0000-000000000001',
        displayName: 'Local Test',
        version: '1.0.0',
        instanceType: 'self-hosted',
      },
      compatibility: {
        protocolVersion: 1,
        supportedProtocolVersions: [1],
        minDesktopVersion: null,
        minIpcContract: null,
        minSpaVersion: null,
      },
      registration: {
        mode: 'invite_only',
        emailVerificationRequired: false,
        serviceInviteRequired: true,
        emailPolicy: 'disabled',
        agePolicy: 'disabled',
        localRecoveryModes: ['recovery_key', 'trusted_device', 'admin_token'],
        mfaRequiredAtSignup: false,
        termsUrl: null,
        privacyPolicyUrl: null,
      },
      auth: { oauthProviders: [] },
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
      media: { signalingUrl: null, turn: { host: '', realm: '' } },
    });
    useAgeStatusStore.setState({ status: { state: 'unverified' }, fetched: true });

    render(<NsfwContentGate />);

    expect(
      screen.getByText(/age verification is disabled on this self-hosted server/i)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/year/i)).not.toBeInTheDocument();
  });
});

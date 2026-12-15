import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllStores } from '../../helpers/store-helpers';

const mocks = vi.hoisted(() => {
  const linkPreviewState = {
    applyRemotePolicy: vi.fn(() => true),
    applyFailClosedPolicy: vi.fn(() => true),
    editSequence: 0,
    applyLocalOnlyPolicy: vi.fn(),
    setSyncError: vi.fn(),
    setSyncState: vi.fn(),
    setRecoveryDraft: vi.fn(),
    recoveryDraft: null as unknown,
    reset: vi.fn(),
  };
  return {
    apiFetch: vi.fn(),
    decryptPreferences: vi.fn(),
    encryptPreferences: vi.fn(),
    linkPreviewState,
    readEncryptedLocalBackup: vi.fn(),
    capabilities: { features: { linkPreviewPolicySync: true as boolean | undefined } },
  };
});

vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    isInitialized: true,
    decryptPreferences: mocks.decryptPreferences,
    encryptPreferences: mocks.encryptPreferences,
  },
}));
vi.mock('@/renderer/services/system/apiClient', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('@/renderer/stores/ui/clientConfigStore', () => ({
  useClientConfigStore: { getState: () => ({ serverCapabilities: mocks.capabilities }) },
}));
vi.mock('@/renderer/stores/ui/linkPreviewStore', () => ({
  useLinkPreviewStore: { getState: () => mocks.linkPreviewState },
  readEncryptedLocalBackup: mocks.readEncryptedLocalBackup,
}));

import {
  LINK_PREVIEW_POLICY_ENDPOINT,
  linkPreviewPolicySyncService,
} from '@/renderer/services/system/linkPreviewPolicySync';

const policy = {
  mode: 'allow_exceptions' as const,
  allowDomains: ['docs.example.test'],
  denyDomains: [],
  stripTrackingParams: false,
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as Response;
}

describe('linkPreviewPolicySyncService', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    mocks.capabilities.features.linkPreviewPolicySync = true;
    mocks.linkPreviewState.recoveryDraft = null;
    mocks.readEncryptedLocalBackup.mockResolvedValue(null);
    mocks.encryptPreferences.mockResolvedValue('encrypted-policy');
    linkPreviewPolicySyncService.reset();
  });

  it('hydrates a valid dedicated encrypted record without sending plaintext policy fields', async () => {
    mocks.apiFetch.mockResolvedValue(
      jsonResponse({
        link_preview_policy: {
          encrypted_data: 'ciphertext',
          version: 3,
          updated_at: '2026-12-14T00:00:00Z',
        },
      })
    );
    mocks.decryptPreferences.mockResolvedValue({ v: 1, kind: 'link_preview_policy', policy });

    await linkPreviewPolicySyncService.hydrate();

    expect(mocks.apiFetch).toHaveBeenCalledWith(
      LINK_PREVIEW_POLICY_ENDPOINT,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      { authoritative: false }
    );
    expect(mocks.linkPreviewState.applyRemotePolicy).toHaveBeenCalledWith(policy, 0);
    expect(mocks.linkPreviewState.setSyncState).toHaveBeenLastCalledWith(null);
    expect(JSON.stringify(mocks.apiFetch.mock.calls)).not.toContain('docs.example.test');
  });

  it('imports only a restrictive legacy candidate using both version preconditions', async () => {
    mocks.apiFetch.mockResolvedValueOnce(jsonResponse({ link_preview_policy: null }));
    mocks.apiFetch.mockResolvedValueOnce(jsonResponse({ version: 1 }));

    await linkPreviewPolicySyncService.hydrate({
      legacyCandidate: policy,
      expectedPreferencesVersion: 7,
    });

    const [, request] = mocks.apiFetch.mock.calls[1] as [string, RequestInit];
    expect(request.method).toBe('PUT');
    expect(JSON.parse(request.body as string)).toEqual({
      encrypted_data: 'encrypted-policy',
      expected_version: 0,
      expected_preferences_version: 7,
    });
    expect(mocks.linkPreviewState.applyRemotePolicy).toHaveBeenCalledWith(policy, 0);
  });

  it('does not infer or upload an ambiguous legacy Allow All candidate', async () => {
    mocks.apiFetch.mockResolvedValue(jsonResponse({ link_preview_policy: null }));

    await linkPreviewPolicySyncService.hydrate({
      legacyCandidate: { mode: 'allow_all', allowDomains: [], denyDomains: [] },
      expectedPreferencesVersion: 7,
    });

    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    expect(mocks.linkPreviewState.applyFailClosedPolicy).toHaveBeenCalledWith(0);
  });

  it('fails closed for malformed or undecryptable dedicated evidence', async () => {
    mocks.apiFetch.mockResolvedValue(
      jsonResponse({
        link_preview_policy: { encrypted_data: 'ciphertext', version: 2, updated_at: 'not-a-date' },
      })
    );

    await linkPreviewPolicySyncService.hydrate();

    expect(mocks.linkPreviewState.applyFailClosedPolicy).toHaveBeenCalledWith(0);
    expect(mocks.linkPreviewState.setSyncError).toHaveBeenCalledWith(
      expect.stringMatching(/blocked/i)
    );
  });

  it('uses only a verified local encrypted backup when the server explicitly lacks support', async () => {
    mocks.capabilities.features.linkPreviewPolicySync = false;
    mocks.readEncryptedLocalBackup.mockResolvedValue({ source: 'verified-local', policy });

    await linkPreviewPolicySyncService.hydrate();

    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(mocks.linkPreviewState.applyLocalOnlyPolicy).toHaveBeenCalledWith(policy);
  });
});

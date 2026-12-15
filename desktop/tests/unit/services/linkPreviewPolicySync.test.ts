import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllStores } from '../../helpers/store-helpers';

const mocks = vi.hoisted(() => {
  const linkPreviewState = {
    applyRemotePolicy: vi.fn(() => true),
    applyFailClosedPolicy: vi.fn(() => true),
    editSequence: 0,
    policy: null as unknown,
    syncStatus: 'checking' as string | null,
    applyLocalOnlyPolicy: vi.fn(),
    setSyncError: vi.fn(),
    setSyncState: vi.fn(),
    setRecoveryDraft: vi.fn(),
    setConflictResult: vi.fn(),
    recoveryDraft: null as unknown,
    reset: vi.fn(),
  };
  linkPreviewState.setSyncState.mockImplementation((status) => {
    linkPreviewState.syncStatus = status;
  });
  linkPreviewState.setRecoveryDraft.mockImplementation((draft) => {
    linkPreviewState.recoveryDraft = draft;
  });
  return {
    apiFetch: vi.fn(),
    decryptPreferences: vi.fn(),
    encryptPreferences: vi.fn(),
    linkPreviewState,
    readEncryptedLocalBackup: vi.fn(),
    serverCapabilities: { features: { linkPreviewPolicySync: true as boolean | undefined } } as {
      features: { linkPreviewPolicySync: boolean | undefined };
    } | null,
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
  useClientConfigStore: { getState: () => ({ serverCapabilities: mocks.serverCapabilities }) },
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
    mocks.serverCapabilities = { features: { linkPreviewPolicySync: true } };
    mocks.linkPreviewState.recoveryDraft = null;
    mocks.linkPreviewState.policy = null;
    mocks.linkPreviewState.syncStatus = 'checking';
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

  it('fails closed after rotation when an unverified server cannot confirm local-only policy', async () => {
    const permissive = { mode: 'allow_all', allowDomains: [], denyDomains: [] };
    mocks.linkPreviewState.policy = permissive;
    mocks.linkPreviewState.syncStatus = 'local-only';

    linkPreviewPolicySyncService.pauseForRotation();
    mocks.serverCapabilities = null;
    await linkPreviewPolicySyncService.resumeAfterRotation();

    expect(mocks.linkPreviewState.applyLocalOnlyPolicy).not.toHaveBeenCalled();
    expect(mocks.linkPreviewState.applyFailClosedPolicy).toHaveBeenCalledWith(0);
    expect(mocks.linkPreviewState.setSyncError).toHaveBeenCalledWith(
      expect.stringMatching(/sync support.*blocked/i)
    );
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(mocks.encryptPreferences).not.toHaveBeenCalled();
  });

  it('retains local-only policy after rotation only when an older server explicitly lacks support', async () => {
    const permissive = { mode: 'allow_all', allowDomains: [], denyDomains: [] };
    mocks.linkPreviewState.policy = permissive;
    mocks.linkPreviewState.syncStatus = 'local-only';

    linkPreviewPolicySyncService.pauseForRotation();
    mocks.serverCapabilities = { features: { linkPreviewPolicySync: false } };
    await linkPreviewPolicySyncService.resumeAfterRotation();

    expect(mocks.linkPreviewState.applyLocalOnlyPolicy).toHaveBeenCalledWith(permissive);
    expect(mocks.linkPreviewState.applyFailClosedPolicy).not.toHaveBeenCalled();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(mocks.encryptPreferences).not.toHaveBeenCalled();
  });

  it('blocks and retains the pending draft when a 409 conflict refresh fails', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(jsonResponse({ link_preview_policy: null }))
      .mockResolvedValueOnce(jsonResponse({ error: 'conflict' }, 409))
      .mockResolvedValueOnce(jsonResponse({ error: 'temporary failure' }, 503));

    linkPreviewPolicySyncService.queueExplicitPolicy(policy);

    await vi.waitFor(() =>
      expect(mocks.linkPreviewState.setConflictResult).toHaveBeenLastCalledWith(
        null,
        expect.stringMatching(/saved setting.*blocked/i)
      )
    );

    expect(mocks.linkPreviewState.applyFailClosedPolicy).toHaveBeenCalledWith();
    expect(mocks.linkPreviewState.setRecoveryDraft).toHaveBeenCalledWith(policy);
    expect(mocks.linkPreviewState.setSyncState).toHaveBeenLastCalledWith('conflict');
    expect(mocks.linkPreviewState.applyRemotePolicy).not.toHaveBeenCalled();
    expect(
      mocks.apiFetch.mock.calls.filter(
        ([url, init]) => url === LINK_PREVIEW_POLICY_ENDPOINT && init?.method === 'PUT'
      )
    ).toHaveLength(1);
  });

  it('uses only a verified local encrypted backup when the server explicitly lacks support', async () => {
    mocks.serverCapabilities = { features: { linkPreviewPolicySync: false } };
    mocks.readEncryptedLocalBackup.mockResolvedValue({ source: 'verified-local', policy });

    await linkPreviewPolicySyncService.hydrate();

    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(mocks.linkPreviewState.applyLocalOnlyPolicy).toHaveBeenCalledWith(policy);
  });
});

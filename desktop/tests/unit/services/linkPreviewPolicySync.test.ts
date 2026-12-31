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
    fetchPreferences: vi.fn(),
    resumeAfterPolicySync: vi.fn(),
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
vi.mock('@/renderer/services/system/preferencesSync', () => ({
  preferencesSyncService: {
    fetchAndApply: mocks.fetchPreferences,
    resumeAfterPolicySync: mocks.resumeAfterPolicySync,
  },
}));
vi.mock('@/renderer/stores/ui/clientConfigStore', () => ({
  useClientConfigStore: {
    getState: () => ({ serverCapabilities: mocks.serverCapabilities }),
    subscribe: vi.fn(),
  },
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
    mocks.fetchPreferences.mockResolvedValue({
      legacyLinkPreviewCandidate: undefined,
      expectedPreferencesVersion: undefined,
    });
    linkPreviewPolicySyncService.reset();
  });

  it('skips a superseded draft when encryption finishes before dispatch', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(jsonResponse({ link_preview_policy: null }))
      .mockResolvedValueOnce(jsonResponse({ version: 1 }));
    let finish!: (value: string) => void;
    mocks.encryptPreferences.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        })
    );
    linkPreviewPolicySyncService.queueExplicitPolicy(policy);
    await vi.waitFor(() => expect(mocks.encryptPreferences).toHaveBeenCalledOnce());
    const newer = { ...policy, mode: 'deny_all' as const };
    linkPreviewPolicySyncService.queueExplicitPolicy(newer);
    finish('obsolete');
    await vi.waitFor(() => expect(mocks.linkPreviewState.syncStatus).toBeNull());
    expect(mocks.apiFetch).toHaveBeenCalledTimes(2);
    expect(mocks.encryptPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ policy: newer })
    );
    expect(JSON.parse(mocks.apiFetch.mock.calls[1][1].body)).toEqual({
      encrypted_data: 'encrypted-policy',
      expected_version: 0,
    });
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

  it('keeps a pending choice until sync support is confirmed, then only uses local storage on older servers', async () => {
    mocks.serverCapabilities = null;
    linkPreviewPolicySyncService.queueExplicitPolicy(policy);
    expect(mocks.linkPreviewState.setSyncError).toHaveBeenCalledWith(
      expect.stringMatching(/not synced/i)
    );
    await linkPreviewPolicySyncService.hydrate();
    expect(mocks.linkPreviewState.applyLocalOnlyPolicy).not.toHaveBeenCalled();

    mocks.serverCapabilities = { features: { linkPreviewPolicySync: false } };
    await linkPreviewPolicySyncService.hydrate();
    expect(mocks.linkPreviewState.applyLocalOnlyPolicy).toHaveBeenCalledWith(policy);
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('coalesces notifications during a save and reads the newer version once after acknowledgement', async () => {
    let finish!: (response: Response) => void;
    const saving = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    mocks.apiFetch
      .mockResolvedValueOnce(jsonResponse({ link_preview_policy: null }))
      .mockReturnValueOnce(saving)
      .mockResolvedValueOnce(
        jsonResponse({
          link_preview_policy: {
            encrypted_data: 'updated',
            version: 3,
            updated_at: '2026-12-14T00:00:00Z',
          },
        })
      );
    const newer = { ...policy, mode: 'deny_all' as const };
    mocks.decryptPreferences.mockResolvedValueOnce({
      v: 1,
      kind: 'link_preview_policy',
      policy: newer,
    });
    linkPreviewPolicySyncService.queueExplicitPolicy(policy);
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    await linkPreviewPolicySyncService.handleRemoteUpdate(3);
    await linkPreviewPolicySyncService.handleRemoteUpdate(2);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(2);
    finish(jsonResponse({ version: 1 }));
    await vi.waitFor(() =>
      expect(mocks.linkPreviewState.applyRemotePolicy).toHaveBeenCalledWith(newer, 0)
    );
    await linkPreviewPolicySyncService.handleRemoteUpdate(3);
    await linkPreviewPolicySyncService.handleRemoteUpdate(0);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(3);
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

  it('fails closed when decrypting an otherwise valid dedicated row fails', async () => {
    mocks.apiFetch.mockResolvedValue(
      jsonResponse({
        link_preview_policy: {
          encrypted_data: 'ciphertext',
          version: 2,
          updated_at: '2026-12-15T00:00:00Z',
        },
      })
    );
    mocks.decryptPreferences.mockRejectedValueOnce(new Error('wrong key'));

    await linkPreviewPolicySyncService.hydrate();

    expect(mocks.linkPreviewState.applyFailClosedPolicy).toHaveBeenCalledWith(0);
    expect(mocks.linkPreviewState.setSyncError).toHaveBeenCalledWith(
      expect.stringMatching(/previous link-preview setting.*blocked/i)
    );
    expect(mocks.linkPreviewState.applyRemotePolicy).not.toHaveBeenCalled();
  });

  it('re-fetches the legacy source once after an import conflict and retries its current candidate', async () => {
    const refreshed = {
      mode: 'deny_exceptions' as const,
      allowDomains: [],
      denyDomains: ['blocked.example.test'],
      stripTrackingParams: true,
    };
    mocks.apiFetch
      .mockResolvedValueOnce(jsonResponse({ link_preview_policy: null }))
      .mockResolvedValueOnce(jsonResponse({ error: 'conflict' }, 409))
      .mockResolvedValueOnce(jsonResponse({ link_preview_policy: null }))
      .mockResolvedValueOnce(jsonResponse({ version: 1 }));
    mocks.fetchPreferences.mockResolvedValueOnce({
      legacyLinkPreviewCandidate: refreshed,
      expectedPreferencesVersion: 9,
    });

    await linkPreviewPolicySyncService.hydrate({
      legacyCandidate: policy,
      expectedPreferencesVersion: 7,
    });

    expect(mocks.fetchPreferences).toHaveBeenCalledOnce();
    const puts = mocks.apiFetch.mock.calls.filter(
      ([url, init]) => url === LINK_PREVIEW_POLICY_ENDPOINT && init?.method === 'PUT'
    );
    expect(puts).toHaveLength(2);
    expect(JSON.parse(String(puts[0][1]?.body))).toMatchObject({
      expected_version: 0,
      expected_preferences_version: 7,
    });
    expect(JSON.parse(String(puts[1][1]?.body))).toMatchObject({
      expected_version: 0,
      expected_preferences_version: 9,
    });
    expect(mocks.linkPreviewState.applyRemotePolicy).toHaveBeenLastCalledWith(refreshed, 0);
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

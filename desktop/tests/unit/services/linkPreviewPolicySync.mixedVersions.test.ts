import { beforeEach, describe, expect, it, vi } from 'vitest';
import { evaluateLinkPreviewPolicy, type LinkPreviewPolicy } from '@/shared/linkPreview';
import { resetAllStores } from '../../helpers/store-helpers';

const fixture = vi.hoisted(() => {
  type PolicyRow = { encrypted_data: string; version: number; updated_at: string };
  type GeneralRow = { encrypted_data: string; version: number };

  let sequence = 0;
  let policy: PolicyRow | null = null;
  let general: GeneralRow | null = null;
  let loseNextPolicyAcknowledgement = false;
  let replacementAfterLostAcknowledgement: string | null = null;
  const values = new Map<string, unknown>();
  const deferredPolicyReads: Array<() => Promise<Response>> = [];
  const queuedPolicyReads: Response[] = [];
  const queuedGeneralReads: Response[] = [];

  const response = (body: unknown, status = 200): Response =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

  return {
    encode: async (value: unknown) => {
      const token = `cipher-${++sequence}`;
      values.set(token, value);
      return token;
    },
    decrypt: vi.fn(async (token: string) => values.get(token)),
    reset: () => {
      sequence = 0;
      policy = null;
      general = null;
      loseNextPolicyAcknowledgement = false;
      replacementAfterLostAcknowledgement = null;
      values.clear();
      deferredPolicyReads.splice(0);
      queuedPolicyReads.splice(0);
      queuedGeneralReads.splice(0);
    },
    deferNextPolicyRead: (read: () => Promise<Response>) => deferredPolicyReads.push(read),
    queuePolicyRead: (next: Response) => queuedPolicyReads.push(next),
    queueGeneralRead: (next: Response) => queuedGeneralReads.push(next),
    response,
    setGeneral: (next: GeneralRow | null) => {
      general = next;
    },
    loseNextPolicyWriteAcknowledgement: (replacement?: string) => {
      loseNextPolicyAcknowledgement = true;
      replacementAfterLostAcknowledgement = replacement ?? null;
    },
    policy: () => policy,
    general: () => general,
    apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/link-preview-policy')) {
        if (!init?.method) {
          const deferred = deferredPolicyReads.shift();
          if (deferred) return deferred();
          return queuedPolicyReads.shift() ?? response({ link_preview_policy: policy });
        }

        const body = JSON.parse(String(init.body)) as { encrypted_data: string };
        policy = {
          encrypted_data: body.encrypted_data,
          version: (policy?.version ?? 0) + 1,
          updated_at: '2026-12-14T00:00:00Z',
        };
        if (loseNextPolicyAcknowledgement) {
          loseNextPolicyAcknowledgement = false;
          if (replacementAfterLostAcknowledgement) {
            policy = {
              encrypted_data: replacementAfterLostAcknowledgement,
              version: policy.version,
              updated_at: policy.updated_at,
            };
            replacementAfterLostAcknowledgement = null;
          }
          return response({ error: 'lost acknowledgement' }, 500);
        }
        return response({ version: policy.version });
      }

      if (!init?.method) return queuedGeneralReads.shift() ?? response({ preferences: general });
      const body = JSON.parse(String(init.body)) as { encrypted_data: string };
      general = { encrypted_data: body.encrypted_data, version: (general?.version ?? 0) + 1 };
      return response({ version: general.version });
    }),
  };
});

vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    isInitialized: true,
    encryptPreferences: fixture.encode,
    decryptPreferences: fixture.decrypt,
  },
}));
vi.mock('@/renderer/services/system/apiClient', () => ({ apiFetch: fixture.apiFetch }));

import { linkPreviewPolicySyncService } from '@/renderer/services/system/linkPreviewPolicySync';
import { preferencesSyncService } from '@/renderer/services/system/preferencesSync';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { useLinkPreviewStore } from '@/renderer/stores/ui/linkPreviewStore';

const baseLayout = {
  serverBarHeight: 40,
  folderBarHeight: 30,
  serverFolders: [],
  serverOrder: [],
} as never;
const allowExceptions: LinkPreviewPolicy = {
  mode: 'allow_exceptions',
  allowDomains: ['active-allow.example.test'],
  denyDomains: ['inactive-deny.example.test'],
  stripTrackingParams: false,
};
const denyExceptions: LinkPreviewPolicy = {
  mode: 'deny_exceptions',
  allowDomains: ['inactive-allow.example.test'],
  denyDomains: ['active-deny.example.test'],
  stripTrackingParams: false,
};
const explicitAllowAll: LinkPreviewPolicy = {
  mode: 'allow_all',
  allowDomains: ['saved-allow.example.test'],
  denyDomains: ['saved-deny.example.test'],
  stripTrackingParams: false,
};

function policyPuts(): unknown[][] {
  return fixture.apiFetch.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith('/link-preview-policy') &&
      (init as RequestInit | undefined)?.method === 'PUT'
  );
}

beforeEach(() => {
  preferencesSyncService.stopWatching();
  resetAllStores();
  vi.clearAllMocks();
  fixture.reset();
  useClientConfigStore.getState().setServerCapabilities({
    auth: { oauthProviders: [] },
    features: { linkPreviewPolicySync: true },
  });
  (preferencesSyncService as unknown as { deps: unknown }).deps = null;
  preferencesSyncService.init({
    getAppearance: () => ({ theme: 'dark' }) as never,
    setAppearance: () => {},
    getLayout: () => baseLayout,
    setLayout: () => {},
    applySidebarPreferences: () => {},
  });
  linkPreviewPolicySyncService.reset();
});

describe('link preview policy mixed-version two-resource sync', () => {
  it.each([allowExceptions, denyExceptions])(
    'preserves $mode after an old general PUT and a reset with no local backup',
    async (policy) => {
      await linkPreviewPolicySyncService.hydrate({
        legacyCandidate: policy,
        expectedPreferencesVersion: 1,
      });
      await preferencesSyncService.pushPreferences();

      expect(await fixture.decrypt(fixture.general()!.encrypted_data)).not.toHaveProperty(
        'linkPreviews'
      );
      expect(fixture.policy()).toMatchObject({ version: 1 });

      linkPreviewPolicySyncService.reset();
      useLinkPreviewStore.getState().reset();
      localStorage.clear();
      await linkPreviewPolicySyncService.hydrate();

      const hydrated = useLinkPreviewStore.getState().policy;
      expect(hydrated).toEqual(policy);
      expect(evaluateLinkPreviewPolicy(policy.allowDomains[0]!, hydrated)).toBe('allow');
      expect(evaluateLinkPreviewPolicy(policy.denyDomains[0]!, hydrated)).toBe('deny');
      expect(policyPuts()).toHaveLength(1);
    }
  );

  it('round-trips a new explicit allow_all policy through the dedicated resource without a backup', async () => {
    useLinkPreviewStore.getState().applyExplicitPolicy(explicitAllowAll);
    await vi.waitFor(() => expect(useLinkPreviewStore.getState().syncStatus).toBeNull());
    expect(policyPuts()).toHaveLength(1);
    expect(
      fixture.apiFetch.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith('/preferences') &&
          (init as RequestInit | undefined)?.method === 'PUT'
      )
    ).toHaveLength(0);

    linkPreviewPolicySyncService.reset();
    useLinkPreviewStore.getState().reset();
    localStorage.clear();
    await linkPreviewPolicySyncService.hydrate();

    expect(useLinkPreviewStore.getState().policy).toEqual(explicitAllowAll);
    expect(
      evaluateLinkPreviewPolicy('anywhere.example.test', useLinkPreviewStore.getState().policy)
    ).toBe('allow');
  });

  it('keeps an explicit draft when an unseen positive dedicated row already exists', async () => {
    await linkPreviewPolicySyncService.hydrate({
      legacyCandidate: allowExceptions,
      expectedPreferencesVersion: 1,
    });
    const explicit = { ...denyExceptions, denyDomains: ['draft.example.test'] };

    linkPreviewPolicySyncService.reset();
    useLinkPreviewStore.getState().reset();
    localStorage.clear();
    linkPreviewPolicySyncService.queueExplicitPolicy(explicit);

    await vi.waitFor(() => expect(useLinkPreviewStore.getState().syncStatus).toBe('conflict'));
    expect(policyPuts()).toHaveLength(1);
    expect(useLinkPreviewStore.getState().recoveryDraft).toEqual(explicit);
    await vi.waitFor(() =>
      expect(useLinkPreviewStore.getState().conflictPolicy).toEqual(allowExceptions)
    );
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');
    useLinkPreviewStore.getState().restoreRecoveryDraft();
    await vi.waitFor(() => expect(policyPuts()).toHaveLength(2));
    expect(useLinkPreviewStore.getState().conflictPolicy).toBeNull();
    expect(useLinkPreviewStore.getState().policy).toEqual(explicit);
  });

  it('retries only the read after a conflict and requires explicit re-application', async () => {
    await linkPreviewPolicySyncService.hydrate();
    fixture.apiFetch.mockResolvedValueOnce(fixture.response({ code: 'version_conflict' }, 409));
    fixture.queuePolicyRead(fixture.response({}, 503));
    useLinkPreviewStore.getState().applyExplicitPolicy(explicitAllowAll);
    await vi.waitFor(() => expect(useLinkPreviewStore.getState().error).toMatch(/saved setting/i));
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');
    useLinkPreviewStore.getState().restoreRecoveryDraft();
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');
    expect(useLinkPreviewStore.getState().recoveryDraft).toEqual(explicitAllowAll);

    const encrypted = await fixture.encode({
      v: 1,
      kind: 'link_preview_policy',
      policy: denyExceptions,
    });
    fixture.queuePolicyRead(
      fixture.response({
        link_preview_policy: {
          encrypted_data: encrypted,
          version: 1,
          updated_at: '2026-12-14T00:00:00Z',
        },
      })
    );
    await linkPreviewPolicySyncService.retry();
    expect(useLinkPreviewStore.getState().conflictPolicy).toEqual(denyExceptions);
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');
    expect(useLinkPreviewStore.getState().error).toBeNull();
    expect(policyPuts()).toHaveLength(1);
  });

  it('ignores a late old GET after reset and applies the current session row', async () => {
    let resolveOldRead!: (response: Response) => void;
    const oldRead = new Promise<Response>((resolve) => {
      resolveOldRead = resolve;
    });
    fixture.deferNextPolicyRead(() => oldRead);

    const firstHydration = linkPreviewPolicySyncService.hydrate();
    await vi.waitFor(() => expect(fixture.apiFetch).toHaveBeenCalledTimes(1));

    linkPreviewPolicySyncService.reset();
    useLinkPreviewStore.getState().reset();
    localStorage.clear();
    await linkPreviewPolicySyncService.hydrate({
      legacyCandidate: denyExceptions,
      expectedPreferencesVersion: 1,
    });
    const currentRow = fixture.policy();
    expect(currentRow).not.toBeNull();

    resolveOldRead({
      ok: true,
      status: 200,
      json: async () => ({
        link_preview_policy: {
          encrypted_data: await fixture.encode({
            v: 1,
            kind: 'link_preview_policy',
            policy: allowExceptions,
          }),
          version: 99,
          updated_at: '2026-12-14T00:00:00Z',
        },
      }),
    } as Response);
    await firstHydration;

    expect(fixture.policy()).toEqual(currentRow);
    expect(useLinkPreviewStore.getState().policy).toEqual(denyExceptions);
  });

  it('retries a failed dedicated read with the exact v1 general-policy candidate', async () => {
    const generalCiphertext = await fixture.encode({
      v: 1,
      linkPreviews: allowExceptions,
    });
    fixture.setGeneral({ encrypted_data: generalCiphertext, version: 1 });
    fixture.queuePolicyRead(fixture.response({ error: 'temporary failure' }, 503));

    const source = await preferencesSyncService.fetchAndApply(undefined, 0, true);
    await linkPreviewPolicySyncService.hydrate({
      legacyCandidate: source.legacyLinkPreviewCandidate,
      expectedPreferencesVersion: source.expectedPreferencesVersion,
    });
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');

    await linkPreviewPolicySyncService.retry();

    expect(policyPuts()).toHaveLength(1);
    const put = JSON.parse(String((policyPuts()[0][1] as RequestInit).body));
    expect(put).toMatchObject({ expected_version: 0, expected_preferences_version: 1 });
    expect(await fixture.decrypt(put.encrypted_data)).toEqual({
      v: 1,
      kind: 'link_preview_policy',
      policy: allowExceptions,
    });
  });

  it('re-reads a failed initial general source and migrates its policy before the local general PUT', async () => {
    const generalCiphertext = await fixture.encode({
      v: 1,
      linkPreviews: denyExceptions,
    });
    fixture.queueGeneralRead(fixture.response({ error: 'temporary failure' }, 503));
    fixture.setGeneral({ encrypted_data: generalCiphertext, version: 1 });

    preferencesSyncService.startWatching(true);
    await preferencesSyncService.fetchAndApply();
    await preferencesSyncService.pushPreferences();

    const policyPut = fixture.apiFetch.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith('/link-preview-policy') &&
        (init as RequestInit | undefined)?.method === 'PUT'
    );
    const generalPut = fixture.apiFetch.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith('/preferences') && (init as RequestInit | undefined)?.method === 'PUT'
    );
    expect(policyPut).toBeDefined();
    expect(generalPut).toBeDefined();
    expect(fixture.apiFetch.mock.calls.indexOf(policyPut!)).toBeLessThan(
      fixture.apiFetch.mock.calls.indexOf(generalPut!)
    );

    preferencesSyncService.stopWatching();
  });

  it('does not PUT general preferences when the re-read dedicated policy source fails', async () => {
    const generalCiphertext = await fixture.encode({
      v: 1,
      linkPreviews: denyExceptions,
    });
    fixture.queueGeneralRead(fixture.response({ error: 'temporary failure' }, 503));
    fixture.setGeneral({ encrypted_data: generalCiphertext, version: 1 });
    fixture.queuePolicyRead(fixture.response({ error: 'temporary failure' }, 503));

    preferencesSyncService.startWatching(true);
    await preferencesSyncService.fetchAndApply();
    await preferencesSyncService.pushPreferences();

    expect(
      fixture.apiFetch.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith('/preferences') &&
          (init as RequestInit | undefined)?.method === 'PUT'
      )
    ).toHaveLength(0);
    preferencesSyncService.stopWatching();
  });

  it('keeps a write pending when a lost acknowledgement reveals a different remote policy', async () => {
    const otherCiphertext = await fixture.encode({
      v: 1,
      kind: 'link_preview_policy',
      policy: allowExceptions,
    });
    fixture.loseNextPolicyWriteAcknowledgement(otherCiphertext);
    linkPreviewPolicySyncService.queueExplicitPolicy(denyExceptions);

    await vi.waitFor(() => expect(useLinkPreviewStore.getState().error).toMatch(/has not synced/i));

    expect(policyPuts()).toHaveLength(1);
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');
    expect(await fixture.decrypt(fixture.policy()!.encrypted_data)).toEqual({
      v: 1,
      kind: 'link_preview_policy',
      policy: allowExceptions,
    });
  });

  it('drains a newer explicit edit after the in-flight write finishes', async () => {
    let resolveRead!: (response: Response) => void;
    fixture.deferNextPolicyRead(
      () =>
        new Promise<Response>((resolve) => {
          resolveRead = resolve;
        })
    );

    useLinkPreviewStore.getState().applyExplicitPolicy(allowExceptions);
    await vi.waitFor(() => expect(fixture.apiFetch).toHaveBeenCalledTimes(1));
    useLinkPreviewStore.getState().applyExplicitPolicy(denyExceptions);
    resolveRead(fixture.response({ link_preview_policy: null }));

    await vi.waitFor(() => expect(policyPuts()).toHaveLength(2));
    expect(
      await fixture.decrypt(
        JSON.parse(String((policyPuts()[1][1] as RequestInit).body)).encrypted_data
      )
    ).toEqual({
      v: 1,
      kind: 'link_preview_policy',
      policy: denyExceptions,
    });
    expect(useLinkPreviewStore.getState().policy).toEqual(denyExceptions);
  });

  it('reconciles a lost acknowledgement without a duplicate retry write', async () => {
    fixture.loseNextPolicyWriteAcknowledgement();
    linkPreviewPolicySyncService.queueExplicitPolicy(denyExceptions);

    await vi.waitFor(() => expect(useLinkPreviewStore.getState().syncStatus).toBeNull());
    expect(fixture.policy()).toMatchObject({ version: 1 });
    expect(policyPuts()).toHaveLength(1);

    await linkPreviewPolicySyncService.retry();
    expect(policyPuts()).toHaveLength(1);
    expect(useLinkPreviewStore.getState().policy).toEqual(denyExceptions);
  });
});

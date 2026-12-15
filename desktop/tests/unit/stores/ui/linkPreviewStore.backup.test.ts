import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readEncryptedLocalBackup,
  retainLegacyPolicy,
  useLinkPreviewStore,
} from '@/renderer/stores/ui/linkPreviewStore';
import { DEFAULT_LINK_PREVIEW_POLICY } from '@/shared/linkPreview';
import { resetAllStores } from '../../../helpers/store-helpers';

const crypto = vi.hoisted(() => ({
  isInitialized: true,
  encryptPreferences: vi.fn(),
  decryptPreferences: vi.fn(),
}));
const retry = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({ e2eeService: crypto }));
vi.mock('@/renderer/services/system/linkPreviewPolicySync', () => ({
  linkPreviewPolicySyncService: { retry, reset: vi.fn() },
}));

const scopedKey = 'concord:link-preview-policy:service-a:account-a';
const local = { ...DEFAULT_LINK_PREVIEW_POLICY, mode: 'allow_all' as const };
const restricted = {
  ...DEFAULT_LINK_PREVIEW_POLICY,
  mode: 'allow_exceptions' as const,
  allowDomains: ['docs.example.test'],
};
const preferenceScope = vi.fn();
const originalConnection = window.electron.connection;

describe('encrypted link-preview recovery', () => {
  beforeEach(() => {
    resetAllStores();
    vi.resetAllMocks();
    localStorage.clear();
    preferenceScope.mockResolvedValue({ serviceId: 'service-a', accountKey: 'account-a' });
    Object.assign(window.electron, { connection: { ...originalConnection, preferenceScope } });
    const documents = new Map<string, unknown>();
    crypto.encryptPreferences.mockImplementation(async (value: unknown) => {
      const id = 'encrypted-' + documents.size;
      documents.set(id, value);
      return id;
    });
    crypto.decryptPreferences.mockImplementation(async (key: string) => documents.get(key));
  });

  afterEach(() => {
    Object.assign(window.electron, { connection: originalConnection });
    localStorage.clear();
  });

  it('keeps an explicit device choice separate from legacy recovery and scopes both to one account and service', async () => {
    expect(await retainLegacyPolicy(restricted)).toBe(true);
    expect(localStorage.getItem(scopedKey + ':legacy')).toBe('encrypted-0');
    expect(await readEncryptedLocalBackup()).toEqual({
      policy: restricted,
      source: 'legacy-recovery',
    });
    useLinkPreviewStore.getState().applyLocalOnlyPolicy(local);
    await vi.waitFor(() => expect(localStorage.getItem(scopedKey)).toBe('encrypted-1'));
    expect(await readEncryptedLocalBackup()).toEqual({ policy: local, source: 'verified-local' });
    expect(localStorage.getItem(scopedKey + ':legacy')).toBe('encrypted-0');
    preferenceScope.mockResolvedValueOnce({ serviceId: 'service-b', accountKey: 'account-a' });
    expect(await readEncryptedLocalBackup()).toBeNull();
    preferenceScope.mockResolvedValueOnce({ serviceId: 'service-a', accountKey: 'account-b' });
    expect(await readEncryptedLocalBackup()).toBeNull();
  });

  it('rejects legacy unrestricted values and leaves unreadable ciphertext in place', async () => {
    localStorage.setItem(scopedKey, 'older-value');
    crypto.decryptPreferences
      .mockResolvedValueOnce(local)
      .mockRejectedValueOnce(new Error('unreadable'));
    expect(await readEncryptedLocalBackup()).toBeNull();
    expect(await readEncryptedLocalBackup()).toBeNull();
    expect(localStorage.getItem(scopedKey)).toBe('older-value');
  });

  it('never treats a device choice in the recovery slot as consent', async () => {
    useLinkPreviewStore.getState().applyLocalOnlyPolicy(local);
    await vi.waitFor(() => expect(localStorage.getItem(scopedKey)).toBe('encrypted-0'));
    localStorage.setItem(scopedKey + ':legacy', 'encrypted-0');
    localStorage.setItem(scopedKey, 'unreadable');
    expect(await readEncryptedLocalBackup()).toBeNull();
    expect(localStorage.getItem(scopedKey)).toBe('unreadable');
  });

  it('does not persist a late encryption result across an account reset', async () => {
    let finish!: (value: string) => void;
    crypto.encryptPreferences.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finish = resolve;
      })
    );
    const saving = retainLegacyPolicy(restricted);
    await vi.waitFor(() => expect(crypto.encryptPreferences).toHaveBeenCalledOnce());
    useLinkPreviewStore.getState().reset();
    finish('obsolete');
    expect(await saving).toBe(false);
    expect(localStorage.getItem(scopedKey + ':legacy')).toBeNull();
    expect(useLinkPreviewStore.getState().policy).toEqual(DEFAULT_LINK_PREVIEW_POLICY);
  });

  it('reports a failed backup without claiming that the legacy source can be replaced', async () => {
    crypto.encryptPreferences.mockRejectedValue(new Error('unavailable'));
    expect(await retainLegacyPolicy(restricted)).toBe(false);
    useLinkPreviewStore.getState().applyLocalOnlyPolicy(restricted);
    await vi.waitFor(() => expect(useLinkPreviewStore.getState().localBackupWarning).toBe(true));
    expect(localStorage.getItem(scopedKey)).toBeNull();
    expect(localStorage.getItem(scopedKey + ':legacy')).toBeNull();
  });

  it('refuses to save without a scoped key', async () => {
    preferenceScope.mockRejectedValue(new Error('closed'));
    expect(await retainLegacyPolicy(restricted)).toBe(false);
    expect(await readEncryptedLocalBackup()).toBeNull();
    expect(crypto.encryptPreferences).not.toHaveBeenCalled();
  });

  it('discards a conflict by reloading the account choice without applying the local draft', async () => {
    const store = useLinkPreviewStore.getState();
    store.setRecoveryDraft(local);
    store.setSyncState('conflict');
    store.setConflictResult(restricted, null);
    retry.mockRejectedValueOnce(new Error('offline'));
    store.discardRecoveryDraft();
    await vi.waitFor(() => expect(useLinkPreviewStore.getState().error).toMatch(/try again/i));
    expect(retry).toHaveBeenCalledOnce();
    expect(useLinkPreviewStore.getState()).toMatchObject({
      recoveryDraft: null,
      conflictPolicy: null,
      policy: DEFAULT_LINK_PREVIEW_POLICY,
    });
    expect(crypto.encryptPreferences).not.toHaveBeenCalled();
  });
});

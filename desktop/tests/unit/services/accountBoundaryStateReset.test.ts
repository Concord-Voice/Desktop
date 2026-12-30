import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { gracefulReset, nuclearReset } from '@/renderer/services/system/resetService';
import { klipyClient } from '@/renderer/services/messaging/gifProvider/klipyClient';
import { useInviteStore } from '@/renderer/stores/chat/inviteStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import {
  useDraftMessageStore,
  flushDraftPersistence,
  rehydrateEncryptedDrafts,
} from '@/renderer/stores/chat/draftMessageStore';
import { e2eeService } from '@/renderer/services/e2ee/e2eeService';
import { clearAttachmentBlobCache } from '@/renderer/components/Chat/AttachmentDisplay';
import {
  resetRuntimeServerBase,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import { getWebSocketService } from '@/renderer/services/messaging/websocketService';
import { API_BASE } from '@/renderer/config';
import { generateRegistrationKeys } from '@/renderer/utils/crypto/crypto';
import fs from 'node:fs';
import path from 'node:path';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('account-boundary renderer state cleanup and encryption', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRuntimeServerBase();
    localStorage.clear();
    e2eeService.clearKeys();
    useDraftMessageStore.getState().clearAllDrafts();
    useInviteStore.getState().clearInvites();
    klipyClient.resetSession();
    clearAttachmentBlobCache();
    useAuthStore.getState().beginAuthLifecycle('token-a', 'sess-a', API_BASE);
    useUserStore.setState({ user: { id: 'user-a', username: 'alice' } as never, error: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetRuntimeServerBase();
    e2eeService.clearKeys();
    localStorage.clear();
  });

  describe('KLIPY customer id reset across accounts', () => {
    it('removes concord:klipy-customer-id and resets in-memory id on nuclearReset', async () => {
      const accountAId = 'acctAcustomerid0001';
      localStorage.setItem('concord:klipy-customer-id', accountAId);
      localStorage.setItem('concord:dm-store', '{"x":1}');

      nuclearReset();

      expect(localStorage.getItem('concord:dm-store')).toBeNull();
      expect(localStorage.getItem('concord:klipy-customer-id')).toBeNull();

      const fetchMock = vi.fn(async () => jsonResponse({ customer_id: 'acctBcustomerid0002' }));
      vi.stubGlobal('fetch', fetchMock);
      klipyClient.setPersonalizationEnabled(true);
      const idForB = await (
        klipyClient as unknown as { _getStableId: () => Promise<string | null> }
      )._getStableId();
      expect(idForB).not.toBe(accountAId);
      expect(idForB).toBe('acctBcustomerid0002');
    });
  });

  describe('invite cache reset and session fencing', () => {
    it('clears cached invites on gracefulReset and drops server invites on fetch failure', async () => {
      const aInvites = [
        { id: 'inv-1', code: 'ADMIN-A-SECRET', created_by: 'alice', uses: 3 },
      ] as never;
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ invites: aInvites }, 200))
        .mockResolvedValueOnce(jsonResponse({ error: 'forbidden' }, 403));
      vi.stubGlobal('fetch', fetchMock);

      await useInviteStore.getState().fetchInvites('srv-1');
      expect(useInviteStore.getState().invites['srv-1']).toEqual(aInvites);

      gracefulReset();
      expect(useInviteStore.getState().invites['srv-1']).toBeUndefined();

      // Re-populate and then fail refetch with 403 — stale entry must be dropped.
      fetchMock.mockReset();
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ invites: aInvites }, 200))
        .mockResolvedValueOnce(jsonResponse({ error: 'forbidden' }, 403));
      await useInviteStore.getState().fetchInvites('srv-1');
      expect(useInviteStore.getState().invites['srv-1']).toEqual(aInvites);

      await useInviteStore.getState().fetchInvites('srv-1');
      expect(useInviteStore.getState().invites['srv-1']).toBeUndefined();
      expect(useInviteStore.getState().error).toBe('forbidden');
    });

    it('drops stale in-flight fetchInvites, createInvite, and revokeInvite responses after session switch', async () => {
      let releaseFetch!: (r: Response) => void;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              releaseFetch = resolve;
            })
        )
      );

      const pendingFetch = useInviteStore.getState().fetchInvites('srv-1');
      await vi.waitFor(() => expect(releaseFetch).toBeTypeOf('function'));
      useAuthStore.getState().beginAuthLifecycle('token-b', 'sess-b', API_BASE);
      releaseFetch(jsonResponse({ invites: [{ id: 'stale', code: 'STALE' }] }, 200));
      await pendingFetch;
      expect(useInviteStore.getState().invites['srv-1']).toBeUndefined();

      let releaseCreate!: (r: Response) => void;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              releaseCreate = resolve;
            })
        )
      );
      const pendingCreate = useInviteStore.getState().createInvite('srv-1');
      await vi.waitFor(() => expect(releaseCreate).toBeTypeOf('function'));
      useAuthStore.getState().beginAuthLifecycle('token-c', 'sess-c', API_BASE);
      releaseCreate(jsonResponse({ invite: { id: 'stale-create', code: 'STALE-C' } }, 200));
      await expect(pendingCreate).resolves.toBeNull();
      expect(useInviteStore.getState().invites['srv-1']).toBeUndefined();

      let releaseRevoke!: (r: Response) => void;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              releaseRevoke = resolve;
            })
        )
      );
      const pendingRevoke = useInviteStore.getState().revokeInvite('srv-1', 'inv-1');
      await vi.waitFor(() => expect(releaseRevoke).toBeTypeOf('function'));
      useAuthStore.getState().beginAuthLifecycle('token-d', 'sess-d', API_BASE);
      releaseRevoke(jsonResponse({}, 200));
      await expect(pendingRevoke).resolves.toBe(false);
    });
  });

  describe('updateProfile cross-session fencing', () => {
    it('ignores a held 401 from server A after switching to server B', async () => {
      let release!: (r: Response) => void;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              release = resolve;
            })
        )
      );

      const pending = useUserStore.getState().updateProfile({ display_name: 'x' } as never);
      await vi.waitFor(() => expect(release).toBeTypeOf('function'));

      setRuntimeServerBase('https://server-b.example.org');
      useAuthStore
        .getState()
        .beginAuthLifecycle('token-b', 'sess-b', 'https://server-b.example.org');
      useUserStore.setState({ user: { id: 'user-b', username: 'bob' } as never });

      release(jsonResponse({}, 401));
      await expect(pending).resolves.toBeUndefined();
      expect(useAuthStore.getState().accessToken).toBe('token-b');
      expect(useUserStore.getState().user?.id).toBe('user-b');
    });

    it('ignores a held 200 from server A after switching to server C and does not broadcast', async () => {
      let release!: (r: Response) => void;
      const sendProfileUpdateSpy = vi
        .spyOn(getWebSocketService(), 'sendProfileUpdate')
        .mockImplementation(() => undefined);
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              release = resolve;
            })
        )
      );

      const pending = useUserStore.getState().updateProfile({ display_name: 'x' } as never);
      await vi.waitFor(() => expect(release).toBeTypeOf('function'));

      setRuntimeServerBase('https://server-c.example.org');
      useAuthStore
        .getState()
        .beginAuthLifecycle('token-c', 'sess-c', 'https://server-c.example.org');
      useUserStore.setState({ user: { id: 'user-c', username: 'carol' } as never });

      release(jsonResponse({ user: { id: 'attacker-chosen', username: 'evil' } }, 200));
      await expect(pending).resolves.toBeUndefined();
      expect(useUserStore.getState().user?.id).toBe('user-c');
      expect(sendProfileUpdateSpy).not.toHaveBeenCalled();
    });

    it('updates user and broadcasts when session is unchanged', async () => {
      const sendProfileUpdateSpy = vi
        .spyOn(getWebSocketService(), 'sendProfileUpdate')
        .mockImplementation(() => undefined);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ user: { id: 'user-a', username: 'alice-new' } }, 200))
      );

      await useUserStore.getState().updateProfile({ display_name: 'Alice New' } as never);
      expect(useUserStore.getState().user?.username).toBe('alice-new');
      expect(sendProfileUpdateSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('encrypted drafts at rest', () => {
    it('keeps drafts memory-only while E2EE is locked', async () => {
      const secret = 'E2EE-ONLY: meet at 22:00'; // pragma: allowlist secret
      useDraftMessageStore.getState().setDraft('dm-1', { text: secret, updatedAt: Date.now() });
      await flushDraftPersistence();

      expect(useDraftMessageStore.getState().getDraft('dm-1')?.text).toBe(secret);
      expect(localStorage.getItem('concord:draft-messages')).toBeNull();
    });

    it('encrypts drafts when E2EE is unlocked and restores them for the same unlocked account', async () => {
      const password = 'DraftTestPassword123!@#'; // pragma: allowlist secret
      const regKeys = await generateRegistrationKeys(password);
      await e2eeService.initialize(password, regKeys.wrappedPrivateKey, regKeys.keyDerivationSalt);

      const secret = 'E2EE-ONLY: meet at the safehouse 22:00'; // pragma: allowlist secret
      const now = Date.now();
      useDraftMessageStore.getState().setDraft('dm-1', { text: secret, updatedAt: now });
      useDraftMessageStore
        .getState()
        .setDraft('stale-1', { text: 'old', updatedAt: now - 31 * 24 * 60 * 60 * 1000 });
      await flushDraftPersistence();

      const raw = localStorage.getItem('concord:draft-messages');
      expect(raw).not.toBeNull();
      expect(raw).not.toContain(secret);
      const envelope = JSON.parse(raw!) as { v: number; ciphertext: string };
      expect(envelope.v).toBe(1);
      expect(typeof envelope.ciphertext).toBe('string');

      // Simulate reload with the same unlocked account key.
      useDraftMessageStore.setState({ drafts: {} });
      await rehydrateEncryptedDrafts();
      expect(useDraftMessageStore.getState().getDraft('dm-1')?.text).toBe(secret);
      expect(useDraftMessageStore.getState().getDraft('stale-1')).toBeUndefined();
    });

    it('purges legacy plaintext draft payloads and unreadable wrong-account ciphertext on rehydrate', async () => {
      localStorage.setItem(
        'concord:draft-messages',
        JSON.stringify({
          state: { drafts: { 'dm-1': { text: 'legacy plaintext', updatedAt: Date.now() } } },
        })
      );
      await rehydrateEncryptedDrafts();
      expect(localStorage.getItem('concord:draft-messages')).toBeNull();

      // Encrypt under account A, try to rehydrate under account B.
      const keysA = await generateRegistrationKeys('PasswordA123!@#');
      await e2eeService.initialize(
        'PasswordA123!@#',
        keysA.wrappedPrivateKey,
        keysA.keyDerivationSalt
      );
      useDraftMessageStore.getState().setDraft('dm-1', { text: 'secret-a', updatedAt: Date.now() });
      await flushDraftPersistence();
      const ciphertextFromA = localStorage.getItem('concord:draft-messages');
      expect(ciphertextFromA).not.toBeNull();

      e2eeService.clearKeys();
      useDraftMessageStore.setState({ drafts: {} });
      const keysB = await generateRegistrationKeys('PasswordB123!@#');
      await e2eeService.initialize(
        'PasswordB123!@#',
        keysB.wrappedPrivateKey,
        keysB.keyDerivationSalt
      );
      await rehydrateEncryptedDrafts();

      expect(useDraftMessageStore.getState().getDraft('dm-1')).toBeUndefined();
      expect(localStorage.getItem('concord:draft-messages')).toBeNull();
    });

    it('fences an in-flight draft encryption write when gracefulReset runs before completion', async () => {
      let resolveEncrypt!: (value: string) => void;
      const encryptPromise = new Promise<string>((resolve) => {
        resolveEncrypt = resolve;
      });
      vi.spyOn(e2eeService, 'isInitialized', 'get').mockReturnValue(true);
      vi.spyOn(e2eeService, 'encryptPreferences').mockReturnValue(encryptPromise);

      useDraftMessageStore
        .getState()
        .setDraft('dm-1', { text: 'in-flight', updatedAt: Date.now() });
      gracefulReset();
      resolveEncrypt('stale-ciphertext');
      await encryptPromise;
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));

      expect(localStorage.getItem('concord:draft-messages')).toBeNull();
    });

    it('merges restored drafts with a draft typed while rehydration is awaiting decryption', async () => {
      const password = 'DraftMergePassword123!@#'; // pragma: allowlist secret
      const regKeys = await generateRegistrationKeys(password);
      await e2eeService.initialize(password, regKeys.wrappedPrivateKey, regKeys.keyDerivationSalt);

      const now = Date.now();
      useDraftMessageStore.getState().setDraft('old-ch', { text: 'persisted', updatedAt: now });
      await flushDraftPersistence();

      useDraftMessageStore.setState({ drafts: {} });
      let releaseDecrypt!: (val: {
        v: 1;
        drafts: Record<string, { text: string; updatedAt: number }>;
      }) => void;
      vi.spyOn(e2eeService, 'decryptPreferences').mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseDecrypt = resolve;
          })
      );

      const rehydratePromise = rehydrateEncryptedDrafts();
      await vi.waitFor(() => expect(releaseDecrypt).toBeTypeOf('function'));
      useDraftMessageStore
        .getState()
        .setDraft('new-ch', { text: 'typed-live', updatedAt: now + 1 });
      releaseDecrypt({ v: 1, drafts: { 'old-ch': { text: 'persisted', updatedAt: now } } });
      await rehydratePromise;

      expect(useDraftMessageStore.getState().getDraft('old-ch')?.text).toBe('persisted');
      expect(useDraftMessageStore.getState().getDraft('new-ch')?.text).toBe('typed-live');
    });

    describe('draft changes before the stored drafts are loaded', () => {
      const STORAGE_KEY = 'concord:draft-messages';
      const savedAt = Date.now();

      // Earlier tests leave the encryption service mocked. These need the real one.
      beforeEach(() => {
        vi.restoreAllMocks();
      });

      /** Save drafts, then start a new unlocked session with empty memory and the same stored entry. */
      async function startNextSessionWithSavedDrafts(...ids: string[]): Promise<void> {
        const password = 'DraftUnlockPassword123!@#'; // pragma: allowlist secret
        const regKeys = await generateRegistrationKeys(password);
        await e2eeService.initialize(
          password,
          regKeys.wrappedPrivateKey,
          regKeys.keyDerivationSalt
        );
        for (const id of ids) {
          useDraftMessageStore.getState().setDraft(id, { text: `saved ${id}`, updatedAt: savedAt });
        }
        await flushDraftPersistence();
        const stored = localStorage.getItem(STORAGE_KEY);
        expect(stored).not.toBeNull();
        useDraftMessageStore.getState().clearAllDrafts();
        localStorage.setItem(STORAGE_KEY, stored!);
      }

      async function readStoredDrafts(): Promise<Record<string, { text: string }>> {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return {};
        const { ciphertext } = JSON.parse(raw) as { ciphertext: string };
        const payload = await e2eeService.decryptPreferences<{
          drafts: Record<string, { text: string }>;
        }>(ciphertext);
        return payload.drafts;
      }

      it('keeps saved drafts when setDraft runs first', async () => {
        await startNextSessionWithSavedDrafts('old-ch');

        useDraftMessageStore.getState().setDraft('new-ch', { text: 'typed', updatedAt: savedAt });
        await flushDraftPersistence();
        expect(Object.keys(await readStoredDrafts()).sort()).toEqual(['new-ch', 'old-ch']);

        await rehydrateEncryptedDrafts();
        expect(useDraftMessageStore.getState().getDraft('old-ch')?.text).toBe('saved old-ch');
        expect(useDraftMessageStore.getState().getDraft('new-ch')?.text).toBe('typed');
      });

      it('keeps saved drafts when clearDraft for another channel runs first', async () => {
        await startNextSessionWithSavedDrafts('old-ch');

        useDraftMessageStore.getState().clearDraft('other-ch');
        await flushDraftPersistence();
        expect(Object.keys(await readStoredDrafts())).toEqual(['old-ch']);

        await rehydrateEncryptedDrafts();
        expect(useDraftMessageStore.getState().getDraft('old-ch')?.text).toBe('saved old-ch');
      });

      it('does not bring back a draft that was cleared before or during the load', async () => {
        await startNextSessionWithSavedDrafts('before', 'during', 'kept');

        useDraftMessageStore.getState().clearDraft('before');
        const load = rehydrateEncryptedDrafts();
        useDraftMessageStore.getState().clearDraft('during');
        await load;
        await flushDraftPersistence();

        expect(Object.keys(useDraftMessageStore.getState().drafts)).toEqual(['kept']);
        expect(Object.keys(await readStoredDrafts())).toEqual(['kept']);
      });

      it('saves drafts typed while locked, together with the stored ones, after the load', async () => {
        await startNextSessionWithSavedDrafts('old-ch');
        const unlocked = vi.spyOn(e2eeService, 'isInitialized', 'get').mockReturnValue(false);
        useDraftMessageStore.getState().setDraft('locked', { text: 'typed', updatedAt: savedAt });
        unlocked.mockRestore();

        await rehydrateEncryptedDrafts();
        await flushDraftPersistence();

        expect(Object.keys(await readStoredDrafts()).sort()).toEqual(['locked', 'old-ch']);
      });

      it('leaves the stored entry alone when it cannot be read', async () => {
        await startNextSessionWithSavedDrafts('old-ch');
        const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
          throw new Error('storage unavailable');
        });
        useDraftMessageStore.getState().setDraft('new-ch', { text: 'typed', updatedAt: savedAt });
        await flushDraftPersistence();
        getItem.mockRestore();

        expect(Object.keys(await readStoredDrafts())).toEqual(['old-ch']);
      });

      it('drops a load that finishes after an account reset', async () => {
        await startNextSessionWithSavedDrafts('old-ch');

        useDraftMessageStore.getState().setDraft('new-ch', { text: 'typed', updatedAt: savedAt });
        const pending = flushDraftPersistence();
        // Keep the keys, so that only the reset check can reject the load.
        useDraftMessageStore.getState().clearAllDrafts();
        await pending;

        expect(useDraftMessageStore.getState().drafts).toEqual({});
        expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
      });
    });
  });

  describe('attachment blob cache reset wiring', () => {
    it('exports clearAttachmentBlobCache and invokes it from gracefulReset', () => {
      const rendererRoot = path.resolve(__dirname, '../../../src/renderer');
      const resetSource = fs.readFileSync(
        path.join(rendererRoot, 'services/system/resetService.ts'),
        'utf8'
      );
      const attachmentSource = fs.readFileSync(
        path.join(rendererRoot, 'components/Chat/AttachmentDisplay.tsx'),
        'utf8'
      );
      expect(attachmentSource).toMatch(/export function clearAttachmentBlobCache\(\): void/);
      expect(resetSource).toMatch(/clearAttachmentBlobCache\(\)/);
    });
  });
});

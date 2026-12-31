// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiFetchInContext: vi.fn(async () => new Response('{}')),
  current: vi.fn(() => true),
  keys: vi.fn((): { credentialDescriptor?: string } | null => null),
}));
vi.mock('@/renderer/services/system/requestContext', () => ({
  apiFetchInContext: mocks.apiFetchInContext,
  apiRequestContextIsCurrent: mocks.current,
  captureApiRequestContext: vi.fn(),
}));
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: { getSessionKeys: mocks.keys },
}));
vi.mock('@/renderer/stores/auth/userStore', () => ({
  useUserStore: { getState: () => ({ user: { id: 'user-1', email: 'me@example.com' } }) },
}));

import {
  SIGN_IN_AGAIN,
  currentPasswordProof,
  fetchWithPassword,
  stoppedMessage,
} from '@/renderer/services/auth/confirmPassword';
import type { ApiRequestContext } from '@/renderer/services/system/requestContext';
import {
  captureRuntimeServerSelection,
  setRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import {
  deriveSplitCredential,
  formatDescriptor,
  newDescriptor,
} from '@/renderer/utils/crypto/splitCredential';
import { SERVER_TOO_OLD } from '@/renderer/services/auth/credentialSettings';
import { credentialBridge, json, PASSWORD, REALM } from '../../../helpers/splitServer';

const descriptor = newDescriptor(REALM, 3);
const DESCRIPTOR = formatDescriptor(descriptor);

describe('confirmPassword', () => {
  let bridge: ReturnType<typeof credentialBridge>;
  let context: ApiRequestContext;
  const send = (password = PASSWORD) =>
    fetchWithPassword('/api/v1/x', 'POST', { kept: 1 }, 'current_password', password, context);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.current.mockReturnValue(true);
    mocks.keys.mockReturnValue({ credentialDescriptor: DESCRIPTOR });
    bridge = credentialBridge();
    vi.stubGlobal('electron', { credential: bridge });
    setRuntimeServerBase('https://chat.example');
    context = { serverSelection: captureRuntimeServerSelection() } as ApiRequestContext;
  });

  it('sends the login secret of the session, never the password', async () => {
    await send();
    const { auth } = await deriveSplitCredential(PASSWORD, descriptor);
    const [path, init, sentIn] = mocks.apiFetchInContext.mock.calls[0] as unknown as [
      string,
      RequestInit,
      unknown,
    ];
    expect([path, init.method, sentIn]).toEqual(['/api/v1/x', 'POST', context]);
    expect(JSON.parse(String(init.body))).toEqual({ kept: 1, current_password: auth });
    expect(bridge.claimRealm).toHaveBeenCalledWith(REALM, 'https://chat.example');
  });

  it('leaves the field out for an account that confirms with MFA alone', async () => {
    mocks.keys.mockReturnValue(null);
    await send('');
    const [, init] = mocks.apiFetchInContext.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ kept: 1 });
  });

  it.each([
    ['an old server', () => json({}, 404), SERVER_TOO_OLD],
    [
      'a new server',
      () =>
        json({
          credential_descriptor: DESCRIPTOR,
          legacy_salt: Buffer.alloc(16).toString('base64'),
          legacy_kdf: { alg: 'argon2id', memory_kib: 65536, iterations: 3, parallelism: 4 },
          nonce: Buffer.alloc(32).toString('base64'),
        }),
      SIGN_IN_AGAIN,
    ],
  ])('stops a session from before the update on %s', async (_case, answer, message) => {
    mocks.keys.mockReturnValue({});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer())
    );
    const response = await send();
    expect(response.status).toBe(422);
    expect(stoppedMessage(response)).toBe(message);
    expect(await response.json()).toEqual({ error: message });
    expect(mocks.apiFetchInContext).not.toHaveBeenCalled();
  });

  it('stops when the server is refused, or the descriptor is damaged', async () => {
    bridge.claimRealm.mockResolvedValueOnce({ status: 'rejected', reason: 'refused' });
    expect(stoppedMessage(await send())).toBeTruthy();
    mocks.keys.mockReturnValue({ credentialDescriptor: 'damaged' });
    expect(stoppedMessage(await send())).toBeTruthy();
    expect(mocks.apiFetchInContext).not.toHaveBeenCalled();
  });

  it('aborts when another account took over before or while it derived', async () => {
    mocks.current.mockReturnValue(false);
    await expect(currentPasswordProof(PASSWORD, context)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(send()).rejects.toMatchObject({ name: 'AbortError' });
    expect(bridge.claimRealm, 'nothing of the new account is used').not.toHaveBeenCalled();
    mocks.current.mockReturnValueOnce(true);
    await expect(send()).rejects.toMatchObject({ name: 'AbortError' });
    expect(bridge.claimRealm).toHaveBeenCalledOnce();
    expect(mocks.apiFetchInContext).not.toHaveBeenCalled();
  });
});

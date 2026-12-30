import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepSessionAfterEmailChange } from '@/renderer/utils/auth/adoptContinuation';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import type { ApiRequestContext } from '@/renderer/services/system/requestContext';

const mockNuclearReset = vi.hoisted(() => vi.fn());
const mockSelectionIsCurrent = vi.hoisted(() => vi.fn());

vi.mock('@/renderer/services/system/resetService', () => ({ nuclearReset: mockNuclearReset }));
vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: { getSessionKeys: () => ({ wrappingKey: 'k' }) },
}));
vi.mock('@/renderer/services/system/runtimeServerBase', () => ({
  getApiBase: () => 'https://a.test',
  runtimeServerSelectionIsCurrent: mockSelectionIsCurrent,
}));

const PAIR = { accessToken: 'new-at', refreshToken: 'new-rt', sessionId: 'new-sid' };
const CONTEXT = {
  serverSelection: { apiBase: 'https://a.test' },
  authLifecycle: { authGeneration: 4 },
} as unknown as ApiRequestContext;

const originalElectron: unknown = globalThis.electron;

function stubElectron(value: unknown): void {
  (globalThis as unknown as { electron: unknown }).electron = value;
}

function expectSignedOutWithReason(): void {
  expect(mockNuclearReset).toHaveBeenCalledTimes(1);
  expect(useAuthStore.getState().loginNotice).toMatch(/primary email was changed/i);
}

describe('keepSessionAfterEmailChange', () => {
  const storeRefreshToken = vi.fn();
  const storeE2EEKeysIfOwner = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockSelectionIsCurrent.mockReturnValue(true);
    storeRefreshToken.mockResolvedValue(7);
    storeE2EEKeysIfOwner.mockResolvedValue(true);
    stubElectron({ storeRefreshToken, storeE2EEKeysIfOwner });
    useAuthStore.setState({
      accessToken: 'old-at',
      sessionId: 'old-sid',
      authGeneration: 4,
      rememberMe: false,
      loginNotice: null,
    });
  });

  afterEach(() => stubElectron(originalElectron));

  it('installs the new session and republishes the tokens and keys', async () => {
    await expect(keepSessionAfterEmailChange(PAIR, CONTEXT, 'u1')).resolves.toBe(true);

    expect(useAuthStore.getState()).toMatchObject({
      accessToken: 'new-at',
      sessionId: 'new-sid',
      authGeneration: 5,
    });
    expect(storeRefreshToken).toHaveBeenCalledWith({
      refreshToken: 'new-rt',
      accessToken: 'new-at',
      rememberMe: false,
      apiBase: 'https://a.test',
      serverUserId: 'u1',
    });
    expect(storeE2EEKeysIfOwner).toHaveBeenCalledWith({ wrappingKey: 'k' }, 7);
    expect(mockNuclearReset).not.toHaveBeenCalled();
  });

  it('installs the new session without a bridge', async () => {
    stubElectron(undefined);
    await expect(keepSessionAfterEmailChange(PAIR, CONTEXT, 'u1')).resolves.toBe(true);
    expect(useAuthStore.getState().accessToken).toBe('new-at');
  });

  it('signs out with a reason when the server sent no pair', async () => {
    await expect(keepSessionAfterEmailChange(null, CONTEXT, 'u1')).resolves.toBe(false);
    expectSignedOutWithReason();
    expect(storeRefreshToken).not.toHaveBeenCalled();
  });

  it.each([
    ['the bridge method is missing', () => stubElectron({})],
    ['the server selection changed', () => mockSelectionIsCurrent.mockReturnValue(false)],
    ['the main process refuses', () => storeRefreshToken.mockResolvedValue(undefined)],
    ['the main process rejects', () => storeRefreshToken.mockRejectedValue(new Error('gone'))],
  ])('signs out with a reason when %s', async (_name, arrange) => {
    arrange();
    await expect(keepSessionAfterEmailChange(PAIR, CONTEXT, 'u1')).resolves.toBe(false);
    expectSignedOutWithReason();
  });

  it('leaves alone a session that arrives while the new tokens are being stored', async () => {
    storeRefreshToken.mockImplementationOnce(async () => {
      useAuthStore.setState({ accessToken: 'successor-at', authGeneration: 6 });
      throw new Error('gone');
    });
    await expect(keepSessionAfterEmailChange(PAIR, CONTEXT, 'u1')).resolves.toBe(false);
    expect(mockNuclearReset).not.toHaveBeenCalled();
    expect(useAuthStore.getState().loginNotice).toBeNull();
  });

  it('leaves a successor session alone', async () => {
    useAuthStore.setState({ accessToken: 'successor-at', authGeneration: 9 });
    await expect(keepSessionAfterEmailChange(PAIR, CONTEXT, 'u1')).resolves.toBe(false);
    await expect(keepSessionAfterEmailChange(null, CONTEXT, 'u1')).resolves.toBe(false);
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: 'successor-at',
      loginNotice: null,
    });
    expect(mockNuclearReset).not.toHaveBeenCalled();
    expect(storeRefreshToken).not.toHaveBeenCalled();
  });
});
